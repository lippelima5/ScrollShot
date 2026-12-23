import {getJob, openDB, updateJob} from './db.js';

const validPart = n => Number.isSafeInteger(n) && n >= 0;
const coordinate = n => Number.isFinite(n) && Math.abs(n) <= 65535;
const point = p => p && coordinate(p.x) && coordinate(p.y);

function validAnnotation(op, history) {
  if (!op || typeof op !== 'object') return false;
  if (op.type === 'crop') {
    return [op.x, op.y, op.w, op.h].every(n => validPart(n) && n <= 12000) &&
      op.w > 0 && op.h > 0 && op.w * op.h <= 48_000_000;
  }
  if (op.type === 'editText' || op.type === 'editAnnotation') {
    if (!history || !validPart(op.target) || op.target >= history.cursor) return false;
    const original = history.ops[op.target];
    if (!original || ['editText','editAnnotation','crop'].includes(original.type)) return false;
    return op.value?.type === 'removed' || (op.value?.type === original.type && validAnnotation(op.value));
  }
  if (!point(op.a) || !/^#[0-9a-f]{6}$/i.test(op.color)) return false;
  if (op.type === 'text') {
    return typeof op.text === 'string' && op.text.length <= 20000 &&
      Number.isFinite(op.fontSize) && op.fontSize >= 8 && op.fontSize <= 300;
  }
  if (op.type === 'number') return validPart(op.label) && Number.isFinite(op.radius) && op.radius > 0 && op.radius <= 300;
  if (!point(op.b) || !Number.isFinite(op.width) || op.width < 1 || op.width > 40) return false;
  if (op.type === 'pen' || op.type === 'highlight') {
    return Array.isArray(op.points) && op.points.length > 0 && op.points.length <= 100000 && op.points.every(point);
  }
  return ['arrow','rect','ellipse'].includes(op.type);
}

function applyChange(history, change) {
  if (change.action === 'undo' && history.cursor > 0) history.cursor--;
  else if (change.action === 'redo' && history.cursor < history.ops.length) history.cursor++;
  else if (change.action === 'commit' && validAnnotation(change.op, history)) {
    history.ops.splice(history.cursor);
    history.ops.push(change.op);
    history.cursor++;
  } else throw new Error('Não foi possível aplicar a alteração. Recarregue o editor.');
}

// Persist only changes sent by the editing document. A tab can be closed after
// sending the message without aborting an IndexedDB transaction in the worker.
export function registerEditorSaves() {
  const pending = new Map(), lastWriter = new Map();
  const editorURL = chrome.runtime.getURL('editor.html');

  async function apply(id, documentId, changes) {
    const [change]=changes;
    const current = await getJob(id);
    if (current?.state !== 'ready') throw new Error('A captura já foi excluída.');
    if (change.action === 'rename' && typeof change.filename === 'string' && change.filename.length <= 150) {
      await updateJob(id,{filename:change.filename});
      return {};
    }
    const last = lastWriter.get(id);
    // Rapid keystrokes can arrive before the editor has the previous reply.
    const revision = last?.documentId === documentId ? Math.max(change.revision,last.revision) : change.revision;
    if ((current.revision ?? 0) !== revision) {
      throw new Error('Outra aba alterou esta captura. Exporte sua versão antes de recarregar.');
    }
    const edits = current.edits ?? {};
    const wasEdited = Object.values(edits).some(h=>h.cursor>0);
    for (const item of changes) {
      if (!validPart(item.part) || !current.parts[item.part]) throw new Error('Parte da imagem não encontrada.');
      const history = edits[item.part] ??= {ops:[],cursor:0};
      applyChange(history,item);
    }
    const saved = await updateJob(id,{edits},revision);
    lastWriter.delete(id);
    lastWriter.set(id,{documentId,revision:saved.revision});
    if (lastWriter.size > 64) lastWriter.delete(lastWriter.keys().next().value);
    if (wasEdited !== Object.values(saved.edits).some(h=>h.cursor>0)) {
      const events=new BroadcastChannel('scrollshot-jobs');
      events.postMessage({type:'edited',id});
      events.close();
    }
    return {revision:saved.revision};
  }

  async function drain(id, queue) {
    while (queue.length) {
      const batch=queue.shift();
      let response;
      try {
        response=batch.action==='flush' ? {} : await apply(id,batch.documentId,batch.changes);
      } catch(error) {response={error:error.message};}
      for(const reply of batch.replies) {
        // A reload may have closed this message port while the write completed.
        try {reply(response);} catch {}
      }
    }
    pending.delete(id);
  }

  chrome.runtime.onMessage.addListener((message,sender,reply)=>{
    if (message?.type !== 'editorChange' || sender.id !== chrome.runtime.id ||
        !sender.documentId || sender.url?.split('?')[0] !== editorURL || sender.frameId !== 0) return;
    // replaceState selects a new import without changing the document URL that
    // Chrome reports as sender.url. The top-level tab carries the updated URL.
    const url = sender.tab?.url || sender.url;
    if (!url.startsWith(editorURL+'?')) return;
    const id = new URL(url).searchParams.get('id');
    if (!id || message.id !== id) return;
    const queue=pending.get(id) || [];
    const batch=queue.at(-1);
    const edit=['commit','undo','redo'].includes(message.action);
    // Combine backlogged changes from one document. Never cross a flush,
    // rename or document boundary; those events must observe the prior write.
    if(edit && batch?.edit && batch.documentId===sender.documentId) {
      batch.changes.push(message);
      batch.replies.push(reply);
    } else {
      queue.push({action:message.action,documentId:sender.documentId,changes:[message],replies:[reply],edit});
    }
    if(!pending.has(id)) {
      pending.set(id,queue);
      void drain(id,queue);
    }
    return true;
  });
}

// A redaction replaces the rendered part and its thumbnail atomically. Keeping a
// reversible rectangle in the annotation history would leave the source intact.
export async function replaceRedactedPart(id, revision, part, blob, width, height, thumbnail) {
  const db = await openDB();
  return new Promise((resolve,reject)=>{
    const tx = db.transaction(['jobs','tiles'],'readwrite');
    const jobs = tx.objectStore('jobs'), tiles = tx.objectStore('tiles');
    const read = jobs.get(id);
    let updated, error;
    tx.oncomplete = () => resolve(updated);
    tx.onabort = () => reject(error || tx.error || new Error('Falha ao proteger a imagem.'));
    read.onsuccess = ()=>{
      updated = read.result;
      if (updated?.state !== 'ready' || (updated.revision ?? 0) !== revision || !updated.parts[part]) {
        error = new Error('A captura mudou em outra aba. Recarregue antes de ocultar.');
        tx.abort();
        return;
      }
      const target = updated.parts[part];
      Object.assign(target,{width,height});
      if (updated.parts.length === 1) Object.assign(updated,{pixelWidth:width,pixelHeight:height});
      if (updated.edits) delete updated.edits[part];
      updated.revision = revision + 1;
      tiles.delete(IDBKeyRange.bound([id,0],[id,Number.MAX_SAFE_INTEGER]));
      const replacements = [[target.index,blob]];
      if (thumbnail) replacements.push(['thumb',thumbnail]);
      let remaining=replacements.length;
      for (const [index,image] of replacements) {
        const original = tiles.get([id,index]);
        original.onsuccess = () => {
          updated.bytes = Math.max(0,(updated.bytes ?? 0) - (original.result?.blob.size ?? 0)) + image.size;
          tiles.put({jobId:id,index,blob:image});
          if(!--remaining) jobs.put(updated);
        };
      }
    };
  });
}
