// Jobs and their pixels live in the same local database, including legacy v1 captures.
let connection;
export function openDB() {
  return connection ??= new Promise((resolve,reject)=>{
    const request=indexedDB.open('scrollshot',1);
    request.onupgradeneeded=()=>{
      request.result.createObjectStore('jobs',{keyPath:'id'});
      request.result.createObjectStore('tiles',{keyPath:['jobId','index']});
    };
    request.onsuccess=()=>{
      const db=request.result;
      db.onclose=()=>{connection=undefined;};
      db.onversionchange=()=>{db.close();connection=undefined;};
      resolve(db);
    };
    request.onerror=()=>{connection=undefined;reject(request.error);};
  });
}

function read(request) {
  return new Promise((resolve,reject)=>{
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(request.error);
  });
}

// Only await requests in this transaction. Anything else may let IndexedDB commit early.
async function transaction(names,mode,action) {
  const db=await openDB();
  const tx=db.transaction(names,mode);
  const done=new Promise((resolve,reject)=>{
    tx.oncomplete=resolve;
    tx.onabort=()=>reject(tx.error || new Error('Operação de armazenamento interrompida.'));
  });
  try {
    const result=await action(tx);
    await done;
    return result;
  } catch(error) {
    try {tx.abort();} catch {}
    await done.catch(()=>{});
    if(error.name==='QuotaExceededError' || tx.error?.name==='QuotaExceededError')
      throw new Error('Espaço insuficiente. Libere espaço no histórico e tente de novo.');
    throw error;
  }
}
export const transact=(store,mode,action)=>transaction(store,mode,tx=>read(action(tx.objectStore(store))));
export const getJob=id=>transact('jobs','readonly',s=>s.get(id));
export const getTile=(id,index)=>transact('tiles','readonly',s=>s.get([id,index]));
const allTiles=id=>IDBKeyRange.bound([id],[id,[]]);
const originals=id=>IDBKeyRange.bound([id,0],[id,Number.MAX_SAFE_INTEGER]);
const missing=()=>new Error('Captura excluída ou indisponível.');
const conflict=()=>new Error('A captura foi editada em outra aba. Reabra a imagem antes de continuar.');

export async function beginJob(job) {
  job.state='capturing';
  job.revision=0;
  await transact('jobs','readwrite',s=>s.add(job));
}
export function saveTile(tile,{ifMissing=false}={}) {
  return transaction(['jobs','tiles'],'readwrite',async tx=>{
    const jobs=tx.objectStore('jobs'),tiles=tx.objectStore('tiles');
    const job=await read(jobs.get(tile.jobId));
    if(!job) {
      if(ifMissing) return false;
      throw missing();
    }
    const key=[tile.jobId,tile.index];
    if(ifMissing && await read(tiles.getKey(key))) return false;
    if(job.state==='ready' && job.parts?.length) {
      if(tile.index!=='thumb') throw conflict();
      const old=await read(tiles.get(key));
      job.bytes=(job.bytes||0)+tile.blob.size-(old?.blob.size||0);
      jobs.put(job);
    }
    tiles.put(tile);
    return true;
  });
}

// Never add a missing job on autosave. Compare the revision in the same write
// transaction as the edits, so two editors cannot silently overwrite each other.
export function updateJob(id,patch,expectedRevision) {
  return transaction('jobs','readwrite',async tx=>{
    const jobs=tx.objectStore('jobs');
    const job=await read(jobs.get(id));
    if(job?.state!=='ready') throw missing();
    if(expectedRevision!==undefined && (job.revision||0)!==expectedRevision) throw conflict();
    if(typeof patch.filename==='string') job.filename=patch.filename.slice(0,150);
    if(typeof patch.favorite==='boolean') job.favorite=patch.favorite;
    if(patch.edits) {
      job.edits=patch.edits;
      job.revision=(job.revision||0)+1;
    }
    jobs.put(job);
    return job;
  });
}

async function measureParts(tiles,job) {
  let bytes=0;
  for(const part of job.parts) {
    const tile=await read(tiles.get([job.id,part.index]));
    if(!tile?.blob?.size) throw new Error('Uma parte da imagem está incompleta.');
    bytes+=tile.blob.size;
  }
  return bytes+((await read(tiles.get([job.id,'thumb'])))?.blob.size||0);
}

// Publish and remove raw shots atomically. A restart sees either a complete
// capture, or a temporary job it can safely discard.
export async function finishJob(job,check=()=>{}) {
  if(!job.parts?.length) throw new Error('A captura ficou vazia.');
  await transaction(['jobs','tiles'],'readwrite',async tx=>{
    const jobs=tx.objectStore('jobs'),tiles=tx.objectStore('tiles');
    const stored=await read(jobs.get(job.id));
    if(!stored) throw missing();
    if(stored.state==='ready' && stored.parts?.length) throw conflict();
    job.bytes=await measureParts(tiles,job);
    check();
    job.state='ready';
    job.revision??=0;
    job.pixelWidth??=Math.max(...job.parts.map(p=>p.left+p.width));
    job.pixelHeight??=Math.max(...job.parts.map(p=>p.top+p.height));
    delete job.positions;
    tiles.delete(originals(job.id));
    jobs.put(job);
  });
  if(!job.ephemeral) await chrome.storage.local.set({lastJob:job.id}).catch(()=>{});
  notify('created',job.id);
}

function notify(type,id) {
  const channel=new BroadcastChannel('scrollshot-jobs');
  channel.postMessage({type,id});
  channel.close();
}

export async function deleteJob(id) {
  await transaction(['jobs','tiles'],'readwrite',tx=>{
    tx.objectStore('tiles').delete(allTiles(id));
    tx.objectStore('jobs').delete(id);
  });
  notify('deleted',id);
  const {lastJob}=await chrome.storage.local.get('lastJob');
  if(lastJob===id) await refreshLast();
}

export async function listJobs() {
  return transaction('jobs','readonly',async tx=>{
    const jobs=tx.objectStore('jobs'),result=[];
    // Discard the potentially long undo history of each item before reading the next one.
    const cursor=jobs.openCursor();
    let entry=await read(cursor);
    while(entry) {
      const job=entry.value;
      if(job.state==='ready' && !job.ephemeral) {
        const {edits,positions,parts,...metadata}=job;
        result.push({...metadata,edited:Object.values(edits||{}).some(h=>h.cursor>0),partCount:parts?.length||0});
      }
      entry.continue();
      entry=await read(cursor);
    }
    return result.sort((a,b)=>b.created-a.created);
  });
}

export async function refreshLast() {
  const first=(await listJobs())[0];
  if(first) await chrome.storage.local.set({lastJob:first.id});
  else await chrome.storage.local.remove('lastJob');
}

// Web Locks span the worker and extension tabs, and are released by the browser on a crash.
export async function cleanStorage({retentionDays=0,openIds=new Set(),expiredOnly=false}={}) {
  const cutoff=retentionDays?Date.now()-retentionDays*86400000:0;
  const keys=await transact('jobs','readonly',s=>s.getAllKeys());
  const ids=new Set(keys);
  if(!expiredOnly) {
    for(const [id] of await transact('tiles','readonly',s=>s.getAllKeys())) ids.add(id);
  }
  for(const id of ids) {
    await navigator.locks.request('job:'+id,{ifAvailable:true},async lock=>{
      if(!lock) return;
      const removed=await transaction(['jobs','tiles'],'readwrite',async tx=>{
        const jobs=tx.objectStore('jobs'),tiles=tx.objectStore('tiles');
        const job=await read(jobs.get(id));
        const expired=job && !job.favorite && job.created<cutoff;
        if(!openIds.has(id) && (expired || !expiredOnly && (job?.state!=='ready' || job.ephemeral))) {
          tiles.delete(allTiles(id));
          jobs.delete(id);
          return true;
        }
        // Upgrade completed v1 captures in place. Never drop their original pixels
        // before verifying that every composed part exists.
        if(!expiredOnly && job?.state==='ready' && job.parts?.length && job.bytes===undefined) {
          job.bytes=await measureParts(tiles,job);
          job.revision??=0;
          tiles.delete(originals(id));
          jobs.put(job);
        }
      });
      if(removed) notify('deleted',id);
    }).catch(error=>console.warn('Limpeza pendente:',error.message));
  }
  await refreshLast();
}
