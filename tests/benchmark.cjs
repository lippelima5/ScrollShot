// Run the same Chromium workload against any unpacked version. No page data leaves loopback.
const { chromium } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { setTimeout: wait } = require('node:timers/promises');
const assert = require('node:assert/strict');
const root = path.resolve(process.argv[2] || '.');
const version = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'))).version;
const scenarios = [
  ['curta', 600], ['10k', 10000], ['dom', 10000], ['conversa', 10000],
  ['feed', 3600], ['alta', 4200, 2], ['50k', 50000], ['100k', 100000]
];
const server = http.createServer((req,res) => {
  const [,name,raw] = req.url.split('/');
  const height = Number(raw) || 600;
  const pane = name === 'conversa';
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.end(`<!doctype html><title>ScrollShot</title><style>
    body{margin:0}main{overflow:${pane?'auto':'visible'};height:${pane?'100vh':'auto'}}
    article{height:${height}px;background:repeating-linear-gradient(#619376 0 37px,#604882 37px 71px)}
    span{display:inline-block;width:6px;height:18px;border-right:1px solid white}
    footer{position:fixed;bottom:0;background:#111;width:100%}
    </style><main><article>${name==='dom'?'<span></span>'.repeat(15000):''}</article></main>
    ${pane?'<footer><textarea>Mensagem</textarea></footer>':''}
    ${name==='feed'?'<script>let n=0;onscroll=()=>{if(scrollY+innerHeight>=document.body.scrollHeight-400 && n++<4)document.querySelector("article").style.height=(3600+n*1600)+"px"}</script>':''}`);
});
// Sum working sets of this isolated Chromium instance only (includes shared pages).
function memorySampler(cdp) {
  if(process.platform!=='win32') return async()=>null;
  const ps=spawn('powershell.exe',['-NoProfile','-NonInteractive','-Command',
    'while (($line=[Console]::ReadLine()) -ne $null) { $ids=[int[]]($line.Split(",")); $mem=(Get-Process -Id $ids -ErrorAction SilentlyContinue | Measure-Object WorkingSet64 -Sum).Sum; [Console]::WriteLine($mem) }'],
    {windowsHide:true});
  let peak=0, pending=false;
  ps.stdout.on('data',d=>{peak=Math.max(peak,Number(d.toString().trim())||0);pending=false;});
  const interval=setInterval(async()=>{
    if(pending) return;
    pending=true;
    try {
      const {processInfo}=await cdp.send('SystemInfo.getProcessInfo');
      ps.stdin.write(processInfo.map(p=>p.id).join(',')+'\n');
    } catch {pending=false;}
  },300);
  return async()=>{clearInterval(interval);ps.stdin.end();return peak?Math.round(peak/1048576):null;};
}
async function run([name,height,dpr=1]) {
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'scrollshot-bench-'));
  const context=await chromium.launchPersistentContext(profile,{
    headless:true,executablePath:process.env.CHROMIUM_PATH || chromium.executablePath(),
    viewport:{width:800,height:1400},deviceScaleFactor:dpr,acceptDownloads:true,
    args:['--force-device-scale-factor='+dpr,'--enable-unsafe-extension-debugging',
      '--disable-extensions-except='+root,'--load-extension='+root]
  });
  const cdp=await context.browser().newBrowserCDPSession();
  const stop=memorySampler(cdp);
  try {
    const worker=context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const id=new URL(worker.url()).host;
    const page=context.pages()[0];
    await page.goto('http://127.0.0.1:'+server.address().port+'/'+name+'/'+height);
    await page.bringToFront();
    await worker.evaluate(()=>{
      globalThis.timing={};
      const capture=chrome.tabs.captureVisibleTab.bind(chrome.tabs);
      chrome.tabs.captureVisibleTab=async(...args)=>{
        const image=await capture(...args);
        timing.first??=Date.now(); timing.last=Date.now();timing.count=(timing.count||0)+1;
        return image;
      };
    });
    const {targetInfos}=await cdp.send('Target.getTargets',{filter:[{type:'tab'}]});
    const result=context.waitForEvent('page',{predicate:p=>p.url().includes('/editor.html?'),timeout:300000});
    const start=Date.now();
    await cdp.send('Extensions.triggerAction',{id,targetId:targetInfos.find(t=>t.url===page.url()).targetId});
    const editor=await result;
    await editor.waitForFunction(()=>!document.querySelector('#canvasWrap').hidden && !document.querySelector('#export').disabled);
    const ready=Date.now();
    const times=await worker.evaluate(()=>timing);
    const storage=await editor.evaluate(async()=>{
      const {getJob,transact}=await import('./db.js');
      const job=await getJob(new URL(location.href).searchParams.get('id'));
      const tiles=await transact('tiles','readonly',s=>s.getAll());
      return {width:job.pixelWidth,height:job.pixelHeight,parts:job.parts.length,
        bytes:tiles.reduce((v,t)=>v+t.blob.size,0),raw:tiles.filter(t=>typeof t.index==='number').length};
    });
    assert.equal(storage.height,(name==='feed'?10000:Math.max(1400,height))*dpr);
    await editor.locator('[data-tool="rect"]').click();
    const box=await editor.locator('#canvas').boundingBox();
    await editor.mouse.move(box.x+20,box.y+20);
    await editor.mouse.down();
    await editor.mouse.move(box.x+120,box.y+120);
    await editor.mouse.up();
    const edit=await editor.evaluate(async()=>{
      if(document.querySelector('#undo').disabled) throw new Error('A edição não foi aplicada');
      const now=performance.now();
      document.querySelector('#undo').click();
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      if(document.querySelector('#redo').disabled) throw new Error('Falha ao desfazer');
      return Math.round(performance.now()-now);
    });
    const download=editor.waitForEvent('download',{timeout:60000});
    await editor.selectOption('#format','pdf');
    const exporting=Date.now();
    await editor.evaluate(()=>document.querySelector('#export').click());
    const pdf=await download;
    assert.equal(await pdf.failure(),null);
    const pdfMs=Date.now()-exporting;
    await wait(350);
    return {name,version,browser:context.browser().version(),dpr,firstMs:times.first-start,
      captureMs:times.last-start,assemblyAndOpenMs:ready-times.last,totalMs:ready-start,
      editMs:edit,pdfMs,count:times.count,...storage};
  } finally {
    run.peak=await stop();
    await context.close();
    fs.rmSync(profile,{recursive:true,force:true});
  }
}
(async()=>{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const results=[];
  fs.mkdirSync('test-results',{recursive:true});
  for(const scenario of scenarios) {
    if(process.argv[3] && !process.argv[3].split(',').includes(scenario[0]))continue;
    const row=await run(scenario);
    row.peakWorkingSetMiB=run.peak;
    results.push(row);console.log(JSON.stringify(row));
    fs.writeFileSync('test-results/benchmark-'+version+(process.argv[3]?'-subset':'')+'.json',JSON.stringify(results,null,2));
  }
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>server.close());
