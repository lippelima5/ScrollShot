// Drive the production extension in a temporary Chromium profile. All pages
// are synthetic and the loopback URL is fulfilled in memory by Playwright.
const {chromium,expect}=require('@playwright/test');
const assert=require('node:assert/strict');
const path=require('node:path');
const root=path.resolve(process.env.EXTENSION_DIR || process.argv[2] || path.join(__dirname,'..'));

const fixture=`<!doctype html><style>
  body{margin:0;display:flex}aside,main{height:100vh;overflow:auto}
  aside{width:20%}main{width:80%}
  aside div{height:1152px;background:#236a73}
  main div{height:1920px;background:repeating-linear-gradient(#445 0 8px,#bee 8px 16px)}
</style><aside><div></div></aside><main><div></div></main>
<script>
  const panel=document.querySelector('main');
  window.path=[];
  panel.onscroll=()=>{
    path.push(panel.scrollTop);
    if(window.feed && panel.scrollTop>0) {
      panel.firstChild.style.height=panel.scrollHeight+300+'px';
      window.loads++;
    }
  };
</script>`;

async function run() {
  const context=await chromium.launchPersistentContext('',{
    executablePath:process.env.CHROMIUM_PATH || chromium.executablePath(),
    headless:process.env.HEADLESS!=='false',viewport:{width:800,height:480},deviceScaleFactor:1.25,
    args:['--force-device-scale-factor=1.25','--enable-unsafe-extension-debugging',
      '--disable-extensions-except='+root,'--load-extension='+root]
  });
  try {
    const worker=context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const id=new URL(worker.url()).host;
    const origin='chrome-extension://'+id+'/';
    const cdp=await context.browser().newBrowserCDPSession();
    const controller=await context.newPage();
    await controller.goto(origin+'options.html');
    const page=await context.newPage();
    const url='http://127.0.0.1/scrollshot-panel';
    await page.route(url,route=>route.fulfill({contentType:'text/html',body:fixture}));
    await page.goto(url);
    await page.bringToFront();
    const targets=async(type={})=>(await cdp.send('Target.getTargets',{filter:[type]})).targetInfos;
    const {targetId}=(await targets({type:'tab'})).find(t=>t.url===url);
    const popup=async()=>(await targets()).find(t=>t.url===origin+'popup.html');
    const settings=extra=>worker.evaluate(extra=>chrome.storage.local.set({
      captureSettings:{openEditor:false,settleDelay:0,feedLimit:8,...extra}
    }),extra);
    const status=()=>worker.evaluate(async()=>(await chrome.storage.session.get('captureStatus')).captureStatus);
    async function trigger() {
      const previous=await status();
      await cdp.send('Extensions.triggerAction',{id,targetId});
      await expect.poll(async()=>(await status())?.id).not.toBe(previous?.id);
      return (await status()).id;
    }
    const capture=async(mode='full')=>{
      const result=await controller.evaluate(mode=>chrome.runtime.sendMessage({type:'capture',mode}),mode);
      assert.ok(result.ok,result.error);
      return result.id;
    };
    async function complete(id) {
      await expect.poll(async()=>{
        const current=await status();
        return current?.id===id && current.state!=='capturing';
      },{timeout:30000}).toBe(true);
      const result=await status();
      assert.equal(result.state,'done',result.text);
      const job=await controller.evaluate(async id=>(await import('./db.js')).getJob(id),id);
      assert.equal(job.state,'ready');
      return job;
    }
    // A real toolbar action grants activeTab. All later jobs reuse this same document.
    await settings({});
    const full=await complete(await trigger());
    const firstPopup=await popup();
    if(firstPopup) await cdp.send('Target.closeTarget',{targetId:firstPopup.targetId});
    assert.equal(full.pixelHeight,2400);
    await page.waitForFunction(()=>window.path.at(-1)===0);
    const moves=await page.evaluate(()=>window.path.slice(0,-1));
    assert.equal(moves.length,full.count-1,'Cada avanço deve resultar em uma foto');
    assert.ok(moves.every((y,i)=>y>(moves[i-1] || 0)),'A captura voltou ao topo antes de terminar');
    console.log('PASS Uma passagem, sem rolagem de teste ou percurso anterior às fotos');

    await page.locator('aside').evaluate(el=>{el.scrollTop=304;});
    const manual=await capture('panel');
    await page.waitForFunction(()=>[...document.querySelectorAll('div')].some(el=>el.style.zIndex==='2147483647'));
    await page.mouse.click(80,256);
    const side=await complete(manual);
    assert.equal(side.mode,'panel');
    assert.equal(side.pixelHeight,1440);
    assert.equal(await page.locator('aside').evaluate(el=>el.scrollTop),304);
    console.log('PASS Seleção do painel lateral e restauração da posição');

    await page.evaluate(()=>{window.feed=true;window.loads=0;});
    const limited=await complete(await capture());
    assert.equal(limited.limited,true);
    assert.equal(await page.evaluate(()=>window.loads),8);
    console.log('PASS Feed encerrado após oito expansões');

    // A real popup owns the finish command. Request it during the first row
    // of a two-column capture and ensure no half-row is published.
    await page.evaluate(()=>{window.feed=false;document.querySelector('main div').style.width='1180px';});
    const wide=await trigger();
    const {sessionId}=await cdp.send('Target.attachToTarget',{targetId:(await popup()).targetId,flatten:false});
    await expect.poll(async()=>(await status()).canFinish).toBe(true);
    await cdp.send('Target.sendMessageToTarget',{sessionId,message:JSON.stringify({
      id:1,method:'Runtime.evaluate',params:{expression:'document.querySelector("#finish").click()',userGesture:true}
    })});
    const early=await complete(wide);
    assert.equal(early.finishedEarly,true);
    assert.equal(early.count%2,0);
    assert.equal(early.pixelWidth,1675);
    assert.ok(early.pixelHeight>0 && early.pixelHeight<2400);
    console.log('PASS Finalizar aqui preserva a largura da linha inteira');

    await settings({restorePosition:false});
    await page.locator('main').evaluate(el=>{el.scrollTop=320;});
    const cancelled=await capture();
    await expect.poll(async()=>(await status()).canFinish).toBe(true);
    await controller.bringToFront();
    await expect.poll(async()=>(await status()).state).toBe('error');
    const residue=await controller.evaluate(async id=>{
      const {getJob,transact}=await import('./db.js');
      const tiles=await transact('tiles','readonly',s=>s.getAllKeys());
      const {lastJob}=await chrome.storage.local.get('lastJob');
      return {exists:!!await getJob(id),pixels:tiles.some(key=>key[0]===id),lastJob};
    },cancelled);
    assert.deepEqual(residue,{exists:false,pixels:false,lastJob:wide});
    assert.equal(await page.locator('main').evaluate(el=>el.scrollTop),320);
    assert.equal(await page.evaluate(()=>document.adoptedStyleSheets.length),0);
    assert.equal(await page.locator('main').getAttribute('style'),null);
    assert.equal(await page.locator('html').getAttribute('style'),null);
    console.log('PASS Troca de aba restaura a página e descarta o trabalho incompleto');
  } finally {await context.close();}
}

run().catch(error=>{console.error(error);process.exitCode=1;});
