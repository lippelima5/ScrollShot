// Each scenario uses the real extension. All fixtures and the Chromium profile are local.
const {chromium,expect}=require('@playwright/test');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
const assert=require('node:assert/strict');
const {setTimeout:wait}=require('node:timers/promises');
const root=path.resolve(process.env.EXTENSION_DIR || path.join(__dirname,'..'));
const profile=fs.mkdtempSync(path.join(os.tmpdir(),'scrollshot-recovery-'));
const server=http.createServer((req,res)=>{
  res.setHeader('Content-Type','text/html; charset=utf-8');
  res.end('<title>Teste local</title><style>body{height:5200px;margin:0;background:linear-gradient(#345,#58f)}header{position:fixed}</style><header>Teste</header>');
});
const launch=()=>chromium.launchPersistentContext(profile,{
  headless:true,executablePath:process.env.CHROMIUM_PATH || chromium.executablePath(),viewport:{width:800,height:640},
  args:['--enable-unsafe-extension-debugging','--load-extension='+root,'--disable-extensions-except='+root]
});
async function until(fn,description) {
  const end=Date.now()+12000;
  while(Date.now()<end) {
    const result=await fn();
    if(result) return result;
    await wait(40);
  }
  throw new Error('Tempo esgotado em '+description);
}

async function test() {
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url='http://127.0.0.1:'+server.address().port+'/teste?session=oculto#privado';
  let context=await launch();
  try {
    const worker=context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const id=new URL(worker.url()).host;
    const extension='chrome-extension://'+id+'/';
    const cdp=await context.browser().newBrowserCDPSession();
    let controller=await context.newPage();
    await controller.goto(extension+'options.html');
    const settings=s=>controller.evaluate(captureSettings=>chrome.storage.local.set({captureSettings}),s);
    const status=()=>controller.evaluate(async()=>(await chrome.storage.session.get('captureStatus')).captureStatus);
    const inspect=jobId=>controller.evaluate(async id=>{
      const {getJob,transact}=await import('./db.js');
      const job=await getJob(id);
      const keys=await transact('tiles','readonly',s=>s.getAllKeys(IDBKeyRange.bound([id],[id,[]])));
      return {state:job?.state || null,tiles:keys.map(k=>k[1])};
    },jobId);
    const absent=async id=>assert.deepEqual(await inspect(id),{state:null,tiles:[]});
    let page=context.pages()[0];
    async function start() {
      if(page.isClosed()) page=await context.newPage();
      await page.goto(url);
      await page.bringToFront();
      await page.evaluate(()=>scrollTo(0,274));
      const previous=await status();
      const targets=await cdp.send('Target.getTargets',{filter:[{}]});
      for(const t of targets.targetInfos.filter(t=>t.url===extension+'popup.html'))
        await cdp.send('Target.closeTarget',{targetId:t.targetId}).catch(()=>{});
      const {targetInfos}=await cdp.send('Target.getTargets',{filter:[{type:'tab'}]});
      await cdp.send('Extensions.triggerAction',{id,targetId:targetInfos.find(t=>t.url===url).targetId});
      return until(async()=>{const s=await status();return s?.id && s.id!==previous?.id && s.id;},'início da captura');
    }
    async function completed(jobId,state) {
      const result=await until(async()=>{const s=await status();return s?.id===jobId && s.state!=='capturing' && s;},'fim da captura');
      assert.equal(result.state,state,result.text);
      return result;
    }
    await settings({openEditor:false});
    const saved=await start();
    await completed(saved,'done');
    assert.deepEqual(await inspect(saved),{state:'ready',tiles:['part-0','thumb']});
    assert.equal(context.pages().filter(p=>p.url().includes('/editor.html')).length,0);
    assert.equal(await controller.evaluate(async id=>(await (await import('./db.js')).getJob(id)).url,saved),'127.0.0.1');
    console.log('PASS Captura sem abrir o editor, sem download e sem dados da URL além do domínio');

    for(const [name,interrupt] of [
      ['troca de aba',()=>controller.bringToFront()],
      ['navegação',()=>page.goto(url.replace('/teste','/outra'))],
      ['recarregamento',()=>page.reload()],
      ['redimensionamento',()=>page.setViewportSize({width:840,height:650})],
      ['zoom',()=>worker.evaluate(async()=>{const [t]=await chrome.tabs.query({active:true,lastFocusedWindow:true});await chrome.tabs.setZoom(t.id,1.25);})],
      ['fechamento',()=>page.close()]
    ]) {
      const current=await start();
      await until(async()=>(await status()).progress>0,'primeiro bloco');
      const concurrent=await controller.evaluate(()=>chrome.runtime.sendMessage({type:'capture',mode:'full'}));
      assert.equal(concurrent.resumed,true);
      assert.equal(concurrent.id,current);
      await interrupt();
      await completed(current,'error');
      await absent(current);
      assert.equal((await inspect(saved)).state,'ready');
      if(!page.isClosed() && !['navegação','recarregamento'].includes(name)) {
        assert.equal(await page.locator('header').evaluate(e=>e.style.cssText),'');
        assert.ok(Math.abs(await page.evaluate(()=>scrollY)-274)<=1);
      }
      if(name==='zoom') await worker.evaluate(async()=>{const [t]=await chrome.tabs.query({active:true,lastFocusedWindow:true});await chrome.tabs.setZoom(t.id,1);});
      console.log('PASS Interrupção por '+name+', sem resíduos nem duplicação');
    }
    // Inject a write failure during assembly, after the page has been restored.
    await worker.evaluate(()=>{
      const original=OffscreenCanvas.prototype.convertToBlob;
      OffscreenCanvas.prototype.convertToBlob=function(){
        OffscreenCanvas.prototype.convertToBlob=original;
        throw new DOMException('Falha de montagem simulada','QuotaExceededError');
      };
    });
    const failed=await start();
    assert.match((await completed(failed,'error')).text,/montagem simulada/);
    await absent(failed);
    console.log('PASS Falha ao codificar durante a montagem descarta todos os blocos');
    await settings({keepHistory:false});
    const ephemeral=await start();
    await completed(ephemeral,'done');
    const edit=await until(()=>context.pages().find(p=>p.url().includes('/editor.html?id='+ephemeral)),'editor temporário');
    await expect(edit.locator('#canvasWrap')).toBeVisible();
    await edit.close();
    await until(async()=>!(await inspect(ephemeral)).state,'limpeza da captura temporária');
    await absent(ephemeral);
    console.log('PASS Histórico desligado remove a captura quando o editor fecha');

    // A real worker shutdown drops its in-memory capture state and Web Lock.
    // Reactivation must still restore the document and reclaim its temporary data.
    const service=await context.newCDPSession(controller);
    let versionId;
    service.on('ServiceWorker.workerVersionUpdated',({versions})=>{
      const current=versions.find(v=>v.scriptURL===extension+'background.js' && v.runningStatus==='running');
      if(current) versionId=current.versionId;
    });
    await service.send('ServiceWorker.enable');
    await until(()=>versionId,'registro do service worker');
    const killed=await start();
    await until(async()=>(await status()).progress>0,'foto antes do encerramento');
    const shutdown=new Promise(resolve=>worker.once('close',resolve));
    await service.send('ServiceWorker.stopWorker',{versionId});
    await Promise.race([shutdown,wait(3000)]);
    await controller.evaluate(()=>chrome.runtime.sendMessage({type:'cleanStorage'}));
    await until(async()=>!(await inspect(killed)).state,'limpeza após reativar worker');
    await absent(killed);
    await until(async()=>Math.abs(await page.evaluate(()=>scrollY)-274)<1,'restauração após reativar worker');
    await service.detach();
    console.log('PASS Reativação após interrupção real do service worker durante uma captura');

    // Simulate a legacy ready capture, a partial import and an orphaned tile.
    await controller.evaluate(async saved=>{
      const {getJob,getTile,beginJob,saveTile,transact}=await import('./db.js');
      const legacy=await getJob(saved);
      delete legacy.bytes;
      await transact('jobs','readwrite',s=>s.put(legacy));
      const {blob}=await getTile(saved,'part-0');
      await transact('tiles','readwrite',s=>s.put({jobId:saved,index:0,blob}));
      await transact('tiles','readwrite',s=>s.put({jobId:'orphan',index:'part-0',blob}));
      await beginJob({id:'stale',mode:'import',created:Date.now()});
      await saveTile({jobId:'stale',index:'part-0',blob});
    },saved);
    await context.close();
    context=await launch();
    controller=await context.newPage();
    await controller.goto(extension+'history.html');
    await expect(controller.locator('#captures li')).toHaveCount(1);
    await until(async()=>!(await inspect('stale')).state,'recuperação ao iniciar');
    await absent('stale');await absent('orphan');
    assert.deepEqual(await inspect(saved),{state:'ready',tiles:['part-0','thumb']});
    console.log('PASS Reinício recupera o histórico, preserva a captura antiga e elimina temporários');
    const staleSave=await controller.evaluate(async id=>{
      const {deleteJob,updateJob}=await import('./db.js');
      await deleteJob(id);
      try {await updateJob(id,{edits:{}},0);return false;} catch {return true;}
    },saved);
    assert.ok(staleSave);await absent(saved);
    console.log('PASS Gravação atrasada não recria capturas excluídas');
  } finally {await context.close();}
}
test().catch(err=>{console.error(err);process.exitCode=1;}).finally(()=>{
  server.close();
  fs.rmSync(profile,{recursive:true,force:true});
});
