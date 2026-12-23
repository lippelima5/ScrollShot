import {beginJob,saveTile,deleteJob,transact,getJob,cleanStorage} from './db.js';
import {readSettings} from './settings.js';
import {compose} from './imaging.js';
import {captureFull} from './capture.js';
import {registerEditorSaves} from './annotations.js';

const local=path=>chrome.runtime.getURL(path);
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const modes=['full','visible','region','panel'];
let running=null,lastShot=0;

async function status(value) {
  const current={mode:running?.mode,...value};
  if(value.state==='capturing' && !value.assembling) {
    current.canFinish=['panel','full'].includes(current.mode) && value.progress>0;
    current.progress=Math.round((value.progress||0)*.9);
  }
  await chrome.storage.session.set({captureStatus:current});
  if(value.state==='capturing') {
    await chrome.action.setBadgeText({text:current.progress?current.progress+'%':'…'});
    await chrome.action.setTitle({title:value.text});
  }
}
async function clearBadge() {
  await Promise.all([chrome.action.setBadgeText({text:''}),chrome.action.setTitle({title:'Capturar página inteira • ScrollShot'})]);
}

function checkCapture(result) {
  if(running?.cancelled || result?.cancelled) throw new Error(running?.reason || 'Captura cancelada.');
  return result;
}

// Pin every operation to the injected document, even on a same-tab navigation.
async function page(tabId,action,args={},documentId=running?.documentId) {
  if(!documentId) throw new Error('A página mudou durante a captura.');
  const [result]=await chrome.scripting.executeScript({
    target:{tabId,documentIds:[documentId]},world:'ISOLATED',
    func:async (action,args)=>{
      try {return await globalThis.__fullPageCapture[action](args);}
      catch(error) {return {captureError:error.message};}
    },args:[action,args]
  });
  if(result?.result?.captureError) throw new Error(result.result.captureError);
  if(!result || result.result===undefined && action!=='restore') throw new Error('A página mudou durante a captura. Tente novamente.');
  return result.result;
}
async function assertSource(tab) {
  const [active]=await chrome.tabs.query({active:true,windowId:tab.windowId});
  checkCapture();
  if(active?.id!==tab.id || active.url!==tab.url) throw new Error('A aba ou a página de origem mudou. Tente novamente.');
}
async function screenshot(tab,verify,requested) {
  await pause(Math.max(0,530-(Date.now()-lastShot)));
  checkCapture();
  if(verify && verify(await page(tab.id,'beforeCapture',requested))===false) return null;
  await assertSource(tab);
  lastShot=Date.now();
  const data=await chrome.tabs.captureVisibleTab(tab.windowId,{format:'png'});
  await assertSource(tab);
  const encoded=data.slice(data.indexOf(',')+1);
  if(Uint8Array.fromBase64) return new Blob([Uint8Array.fromBase64(encoded)],{type:'image/png'});
  const binary=atob(encoded),bytes=new Uint8Array(binary.length);
  for(let i=0;i<binary.length;i++) bytes[i]=binary.charCodeAt(i);
  return new Blob([bytes],{type:'image/png'});
}

function source(url,saveSource) {
  const parsed=new URL(url);
  if(parsed.protocol==='file:') return '';
  return saveSource?parsed.origin+parsed.pathname:parsed.hostname;
}
async function capture(tab,current) {
  const {mode,id}=current;
  let committed=false,temporary=false,restored=false;
  try {
    const settings=await readSettings();
    const job={id,mode,title:(tab.title || 'Captura').slice(0,150),url:source(tab.url,settings.saveSource),
      created:Date.now(),count:0,ephemeral:settings.keepHistory===false};
    const progress=(text,value=0)=>status({state:'capturing',id,progress:value,text});
    for(let i=(settings.timer||0)*10;i>0;i--) {
      checkCapture();
      if(i%10===0) await progress('Captura em '+i/10+' s…');
      await pause(100);
    }
    await assertSource(tab);
    const [injection]=await chrome.scripting.executeScript({target:{tabId:tab.id},world:'ISOLATED',files:['content.js']});
    current.documentId=injection.documentId;
    await chrome.storage.session.set({captureSource:{tabId:tab.id,documentId:current.documentId}});
    checkCapture();
    await beginJob(job);
    temporary=true;
    let sourceBlob;
    if(mode==='full' || mode==='panel') {
      await captureFull(tab,job,{...settings,manualPanel:mode==='panel'},{
        page,checkCapture,screenshot,status,saveTile,transact,shouldFinish:()=>current.finish
      });
      checkCapture();
      if(job.partial) throw new Error('O painel mudou ou interrompeu a rolagem. Captura descartada. Tente selecionar o painel novamente.');
    } else {
      const initial=await page(tab.id,'viewport');
      if(mode==='region') {
        await progress('Selecione uma região na página. Esc cancela.');
        job.region=await page(tab.id,'select');
        if(!job.region) throw new Error('Seleção cancelada.');
        await pause(80);
      }
      checkCapture();
      sourceBlob=await screenshot(tab);
      const info=await page(tab.id,'viewport');
      if(info.width!==initial.width || info.height!==initial.height || info.dpr!==initial.dpr)
        throw new Error('A janela ou o zoom mudou durante a captura.');
      Object.assign(job,info,{count:1});
    }
    checkCapture();
    await page(tab.id,'restore');
    restored=true;
    const assembling=(progress,text)=>status({state:'capturing',assembling:true,id,progress,text});
    await assembling(90,'Montando a imagem…');
    await compose(job,(n,total)=>assembling(90+Math.round(9*n/total),'Montando parte '+n+' de '+total+'…'),checkCapture,sourceBlob);
    checkCapture();
    committed=current.completed=true;
    let text=job.finishedEarly?'Trecho salvo.':job.limited?'Limite do feed atingido. Trecho salvo.':'Captura salva no histórico.';
    if(settings.openEditor!==false || job.ephemeral) {
      try {
        await chrome.tabs.create({url:local('editor.html?id='+id)});
        text='Captura pronta no editor.';
      } catch {
        if(job.ephemeral) {
          committed=false;
          throw new Error('Não foi possível abrir o editor. A captura temporária foi descartada.');
        }
        text='Não foi possível abrir o editor. A captura está no histórico.';
      }
    }
    return {state:'done',text,id};
  } finally {
    if(current.documentId && !restored) await page(tab.id,'restore',{interrupted:true}).catch(()=>{});
    if(current.documentId) await chrome.storage.session.remove('captureSource').catch(report);
    if(temporary && !committed) await deleteJob(id);
  }
}

async function run(tab,current) {
  let result;
  try {
    result=await navigator.locks.request('job:'+current.id,()=>capture(tab,current));
  } catch(error) {
    result={state:'error',id:current.id,text:current.reason || error.message || 'Não foi possível capturar esta página.'};
  }
  running=null;
  await Promise.allSettled([status(result),clearBadge(),updateMenus()]);
}

async function startCapture(mode='full',suppliedTab) {
  if(running) return {ok:true,id:running.id,resumed:true};
  const current=running={mode,id:crypto.randomUUID()};
  try {
    await startup;
    const tab=suppliedTab || (await chrome.tabs.query({active:true,lastFocusedWindow:true}))[0];
    const url=tab?.url?new URL(tab.url):null;
    if(!tab?.id || !url || !['http:','https:','file:'].includes(url.protocol) ||
      url.hostname==='chromewebstore.google.com' || url.hostname==='chrome.google.com' && url.pathname.startsWith('/webstore')) {
      throw new Error('O Chrome protege esta página. Abra um site comum para capturar. Para arquivos locais, habilite o acesso a URLs de arquivo nos detalhes da extensão.');
    }
    Object.assign(current,{tabId:tab.id,windowId:tab.windowId});
    await chrome.action.setBadgeBackgroundColor({color:'#007f85'});
    await status({state:'capturing',id:current.id,progress:0,text:'Preparando captura…'});
    void updateMenus();
    void run(tab,current);
    return {ok:true,id:current.id};
  } catch(e) {
    running=null;
    await status({state:'error',text:e.message});
    return {error:e.message};
  }
}
function cancelCapture(reason='Captura cancelada.') {
  if(!running || running.cancelled || running.completed) return;
  running.cancelled=true;
  running.reason=reason;
  if(running.documentId) void page(running.tabId,'restore',{interrupted:true}).catch(()=>{});
}

const menuItems=[
  {id:'capture-full',title:'Capturar página inteira'},
  {id:'capture-visible',title:'Capturar área visível'},
  {id:'capture-region',title:'Selecionar região'},
  {id:'capture-panel',title:'Escolher painel rolável'},
  {id:'capture-history',title:'Histórico de capturas'},
  {id:'capture-last',title:'Reabrir última captura'},
  {id:'capture-options',title:'Opções de captura…'},
  {id:'capture-cancel',title:'Cancelar captura',enabled:false}
];
async function updateMenus() {
  const {lastJob}=await chrome.storage.local.get('lastJob');
  await Promise.all(menuItems.map(item=>new Promise(resolve=>{
    const enabled=item.id==='capture-cancel'?!!running:!running && (item.id!=='capture-last' || !!lastJob);
    chrome.contextMenus.update(item.id,{enabled},()=>{void chrome.runtime.lastError;resolve();});
  })));
}
async function installMenus() {
  await new Promise(resolve=>chrome.contextMenus.removeAll(resolve));
  for(const item of menuItems) await new Promise(resolve=>chrome.contextMenus.create({...item,contexts:['action']},resolve));
  await updateMenus();
}
async function handleMenu(id,tab) {
  if(id==='capture-cancel') return cancelCapture();
  if(running) return;
  if(id==='capture-history') return chrome.tabs.create({url:local('history.html')});
  if(id==='capture-options') return chrome.runtime.openOptionsPage();
  if(id==='capture-last') {
    const {lastJob}=await chrome.storage.local.get('lastJob');
    const job=lastJob && await getJob(lastJob);
    return chrome.tabs.create({url:local(job?.state==='ready'?'editor.html?id='+job.id:'history.html')});
  }
  const mode=id.replace('capture-','');
  if(modes.includes(mode)) return startCapture(mode,tab);
}
const report=error=>console.warn('ScrollShot:',error.message);
const editorJobs=new Map();
function abandonEditor(tabId,keepId) {
  const pending=editorJobs.get(tabId);
  if(!pending) return;
  editorJobs.delete(tabId);
  for(const id of pending) {
    if(id===keepId) continue;
    void navigator.locks.request('job:'+id,async()=>{
      const job=await getJob(id);
      if(job && (job.state!=='ready' || job.ephemeral) && !(await openEditors()).has(id)) await deleteJob(id);
    }).catch(report);
  }
}
async function editorTabs() {
  // history.replaceState changes the visible URL when importing into an existing editor.
  const tabs=await chrome.tabs.query({});
  return tabs.filter(t=>t.url?.startsWith(local('editor.html?'))).map(t=>({
    tabId:t.id,id:new URL(t.url).searchParams.get('id')
  }));
}
async function openEditors() {
  return new Set((await editorTabs()).map(t=>t.id));
}
async function maintain(expiredOnly=false) {
  const {retentionDays}=await readSettings();
  if(expiredOnly && !retentionDays) return;
  await cleanStorage({retentionDays,openIds:await openEditors(),expiredOnly});
}
async function recover() {
  await chrome.storage.local.setAccessLevel({accessLevel:'TRUSTED_CONTEXTS'});
  const {captureStatus,captureSource}=await chrome.storage.session.get(['captureStatus','captureSource']);
  if(captureSource) {
    await page(captureSource.tabId,'restore',{interrupted:true},captureSource.documentId).catch(()=>{});
    await chrome.storage.session.remove('captureSource');
  }
  if(captureStatus?.state==='capturing') {
    await status({state:'error',text:'Captura interrompida. Inicie uma nova captura.'});
    await clearBadge();
  }
  // A long history must not delay the first photo. Active captures and imports
  // hold a Web Lock and are ignored by maintenance.
  void maintain().catch(report);
  for(const {id,tabId} of await editorTabs()) {
    if(id && (await getJob(id))?.ephemeral && !editorJobs.has(tabId)) editorJobs.set(tabId,new Set([id]));
  }
  await updateMenus();
}
const startup=recover().catch(report);
registerEditorSaves();
chrome.runtime.onInstalled.addListener(()=>{void installMenus().catch(report);});
chrome.runtime.onStartup.addListener(()=>{void installMenus().catch(report);});
chrome.contextMenus.onClicked.addListener((info,tab)=>{void handleMenu(info.menuItemId,tab).catch(report);});
chrome.commands.onCommand.addListener((command,tab)=>{void handleMenu(command,tab).catch(report);});
chrome.storage.onChanged.addListener((changes,area)=>{
  if(area!=='local') return;
  if(changes.lastJob) void updateMenus().catch(report);
  const settings=changes.captureSettings;
  if(settings?.newValue?.retentionDays && settings.newValue.retentionDays!==settings.oldValue?.retentionDays)
    void maintain(true).catch(report);
});
chrome.tabs.onActivated.addListener(({tabId,windowId})=>{
  if(running?.windowId===windowId && running.tabId!==tabId) cancelCapture('A aba de origem mudou. Captura descartada.');
});
chrome.tabs.onUpdated.addListener((id,changes)=>{
  if(editorJobs.has(id) && changes.url && !changes.url.startsWith(local('editor.html'))) abandonEditor(id);
  if(id===running?.tabId && (changes.status==='loading' || changes.url)) cancelCapture('A página mudou. Captura descartada.');
});
chrome.tabs.onRemoved.addListener(id=>{
  abandonEditor(id);
  if(id===running?.tabId) cancelCapture('A aba de origem foi fechada. Captura descartada.');
});
chrome.tabs.onZoomChange.addListener(({tabId,oldZoomFactor,newZoomFactor})=>{
  if(tabId===running?.tabId && Math.abs(newZoomFactor-oldZoomFactor)>1e-6) cancelCapture('O zoom mudou. Captura descartada.');
});

// Only the injected document may cancel on Escape. Only bundled UI can start a job.
chrome.runtime.onMessage.addListener((msg,sender,reply)=>{
  if(sender.id!==chrome.runtime.id || !msg || typeof msg!=='object') return;
  if(['beginImport','abortImport','editorReady'].includes(msg.type) && sender.tab?.id && sender.frameId===0 &&
      sender.url?.split('?')[0]===local('editor.html') && typeof msg.id==='string' && /^[a-f0-9-]{36}$/.test(msg.id)) {
    const tabId=sender.tab.id;
    if(msg.type==='beginImport') {
      const pending=editorJobs.get(tabId) || new Set();
      pending.add(msg.id);
      editorJobs.set(tabId,pending);
    } else if(msg.type==='abortImport') editorJobs.get(tabId)?.delete(msg.id);
    else {
      abandonEditor(tabId,msg.id);
      if(msg.ephemeral) editorJobs.set(tabId,new Set([msg.id]));
    }
    reply({ok:true});
    return;
  }
  if(msg.type==='cleanStorage' && sender.url?.split('#')[0]===local('options.html')) {
    openEditors().then(openIds=>cleanStorage({openIds})).then(()=>reply({ok:true}),error=>reply({error:error.message}));
    return true;
  }
  const popup=sender.url===local('popup.html');
  if(msg.type==='cancel' && (popup || sender.documentId && sender.documentId===running?.documentId)) {
    if(!msg.id || msg.id===running?.id) cancelCapture();
    reply({ok:true});return;
  }
  if(msg.type==='finish' && popup && msg.id===running?.id && running) {
    running.finish=true;reply({ok:true});return;
  }
  if(msg.type!=='capture' || !(popup || sender.url===local('options.html')) || !modes.includes(msg.mode)) return;
  startCapture(msg.mode).then(reply).catch(e=>reply({error:e.message}));
  return true;
});
