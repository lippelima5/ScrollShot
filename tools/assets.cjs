// Generate only public, synthetic previews from a fresh browser profile.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium,expect}=require('@playwright/test');

const root=path.resolve(__dirname,'..');
const dist=path.join(root,'dist');
const extension=path.resolve(process.env.EXTENSION_DIR || root);
const manifest=require(path.join(extension,'manifest.json'));
const editorPrint=path.join(dist,'ScrollShot.png');
const historyPrint=path.join(dist,'Historico.png');
const sample=path.join(__dirname,'demo.html');

async function capture(context,cdp,source,origin,route) {
  await source.goto('https://trilhas.example/'+route);
  await source.bringToFront();
  const {targetInfos}=await cdp.send('Target.getTargets',{filter:[{type:'tab'}]});
  const tab=targetInfos.find(t=>t.url===source.url());
  const [editor]=await Promise.all([
    context.waitForEvent('page',{predicate:p=>p.url().startsWith(origin+'editor.html?id=')}),
    cdp.send('Extensions.triggerAction',{id:new URL(origin).hostname,targetId:tab.targetId})
  ]);
  await expect(editor.locator('#canvasWrap')).toBeVisible();
  const image=await editor.locator('#canvas').evaluate(c=>({width:c.width,height:c.height}));
  assert.equal(image.width,1120);
  assert.equal(image.height,await source.evaluate(()=>document.documentElement.scrollHeight));
  assert.ok(image.height>source.viewportSize().height,'A demonstração deve exigir rolagem');
  return editor;
}

async function annotate(editor) {
  await editor.setViewportSize({width:1260,height:806});
  await editor.locator('#fit').click();
  const canvas=editor.locator('#canvas');
  const box=await canvas.boundingBox();
  assert.equal(box.width,1120);
  async function draw(tool,x,y,endX,endY) {
    await editor.locator('[data-tool="'+tool+'"]').click();
    await editor.mouse.move(box.x+x,box.y+y);
    await editor.mouse.down();
    if(endX!==undefined) await editor.mouse.move(box.x+endX,box.y+endY,{steps:6});
    await editor.mouse.up();
  }
  await editor.locator('#color').fill('#d63148');
  await draw('ellipse',392,445,575,542);
  await draw('arrow',703,491,592,496);
  await draw('text',722,477);
  await editor.locator('#annotation').fill('Chegar às 6h45');
  await editor.locator('#annotation').press('Control+Enter');
  await expect(editor.locator('#saveState')).toHaveText('Salvo localmente');
  // Reopen to verify the marks were stored with the actual capture.
  await editor.reload();
  await expect(editor.locator('#canvasWrap')).toBeVisible();
  assert.deepEqual(await editor.evaluate(async()=>{
    const {getJob}=await import('./db.js');
    const job=await getJob(new URL(location.href).searchParams.get('id'));
    return job.edits[0].ops.map(op=>op.type);
  }),['ellipse','arrow','text']);
  await editor.locator('[data-tool="arrow"]').click();
  await editor.mouse.move(5,5);
  await editor.screenshot({path:editorPrint,animations:'disabled'});
}

async function main() {
  const errors=[];
  fs.mkdirSync(dist,{recursive:true});
  const context=await chromium.launchPersistentContext('',{
    headless:true,locale:'pt-BR',viewport:{width:1120,height:660},deviceScaleFactor:1,
    executablePath:process.env.CHROMIUM_PATH || chromium.executablePath(),
    args:['--enable-unsafe-extension-debugging','--disable-extensions-except='+extension,'--load-extension='+extension]
  });
  try {
    context.on('page',page=>page.on('pageerror',e=>errors.push(e.message)));
    // Never capture a live site, a signed-in session or the developer's downloads.
    await context.route(/^https?:/,route=>{
      if(/^https:\/\/trilhas\.example\/[012]$/.test(route.request().url()))
        return route.fulfill({path:sample,contentType:'text/html; charset=utf-8'});
      return route.abort();
    });
    const worker=context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const origin='chrome-extension://'+new URL(worker.url()).hostname+'/';
    const cdp=await context.browser().newBrowserCDPSession();
    const source=await context.newPage();
    for(const route of [2,1,0]) {
      const editor=await capture(context,cdp,source,origin,route);
      if(route===0) await annotate(editor);
      await editor.close();
    }
    const history=await context.newPage();
    await history.setViewportSize({width:1040,height:708});
    await history.goto(origin+'history.html');
    await expect(history.locator('#captures li')).toHaveCount(3);
    await expect(history.locator('#captures img:visible')).toHaveCount(3);
    await history.screenshot({path:historyPrint,animations:'disabled'});
    assert.deepEqual(errors,[]);
  } finally {await context.close();}
  if(process.argv.includes('--readme')) {
    const target=path.join(root,'docs','assets');
    fs.mkdirSync(target,{recursive:true});
    fs.copyFileSync(editorPrint,path.join(target,'scrollshot.png'));
  }
  console.log('ScrollShot '+manifest.version+' • '+editorPrint+' • '+historyPrint);
}

main().catch(error=>{console.error(error);process.exitCode=1;});
