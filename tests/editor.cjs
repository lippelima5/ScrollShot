const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {chromium,expect}=require('@playwright/test');
const root=path.resolve(process.env.EXTENSION_DIR || path.join(__dirname,'..'));
const artifacts=path.resolve(__dirname,'../test-results/editor');
fs.mkdirSync(artifacts,{recursive:true});

async function fixture(page,mime,width=420,height=300) {
  const base64=await page.evaluate(async ({mime,width,height})=>{
    const c=document.createElement('canvas');c.width=width;c.height=height;
    const ctx=c.getContext('2d');
    ctx.fillStyle='#36aa82';ctx.fillRect(0,0,width,height);
    ctx.clearRect(0,0,80,80);
    ctx.fillStyle='#aa364a';ctx.fillRect(0,12000,width,1000);
    return c.toDataURL(mime,.98).split(',')[1];
  },{mime,width,height});
  return {name:'teste.'+mime.split('/')[1],mimeType:mime,buffer:Buffer.from(base64,'base64')};
}
const ready=page=>page.waitForFunction(()=>!document.querySelector('#canvasWrap').hidden && !document.querySelector('#export').disabled);
const saved=page=>page.waitForFunction(()=>document.querySelector('#saveState').textContent==='Salvo localmente');
const jobId=page=>new URL(page.url()).searchParams.get('id');
const jobData=page=>page.evaluate(async id=>(await import('./db.js')).getJob(id),jobId(page));
async function openFile(page,file) {
  const previous=jobId(page);
  await page.locator('#file').setInputFiles(file);
  await page.waitForFunction(previous=>new URL(location.href).searchParams.get('id')!==previous || document.querySelector('#toast.error:not([hidden])'),previous);
  assert.notEqual(jobId(page),previous,await page.locator('#message').innerText());
  await ready(page);
}
async function drag(page,tool,x,y,dx,dy) {
  await page.locator('[data-tool="'+tool+'"]').click();
  const r=await page.locator('#canvas').boundingBox();
  await page.mouse.move(r.x+x,r.y+y);
  await page.mouse.down();
  await page.mouse.move(r.x+x+dx,r.y+y+dy,{steps:5});
  await page.mouse.up();
}
async function exportTo(page,format,count=1) {
  await page.locator('#format').selectOption(format);
  const files=[];
  const record=download=>files.push(download);
  page.on('download',record);
  try {
    await page.locator('#export').click();
    await page.locator('#export:enabled').waitFor();
    const until=Date.now()+10000;
    while(files.length<count && Date.now()<until) await new Promise(resolve=>setTimeout(resolve,50));
    assert.equal(files.length,count,await page.locator('#message').innerText());
    return await Promise.all(files.map(async file=>{
      const destination=path.join(artifacts,path.basename(file.suggestedFilename()));
      await file.saveAs(destination);
      return {name:file.suggestedFilename(),bytes:fs.readFileSync(destination)};
    }));
  } finally {page.off('download',record);}
}
async function pixels(page,bytes) {
  return page.evaluate(async base64=>{
    const data=Uint8Array.from(atob(base64),c=>c.charCodeAt(0));
    const image=await createImageBitmap(new Blob([data]));
    const c=document.createElement('canvas');c.width=image.width;c.height=image.height;
    const ctx=c.getContext('2d');ctx.drawImage(image,0,0);image.close();
    const read=(x,y)=>Array.from(ctx.getImageData(x,y,1,1).data);
    return {width:c.width,height:c.height,corner:read(20,20),center:read(c.width>>1,c.height>>1)};
  },bytes.toString('base64'));
}
function near(actual,expected) {
  assert.ok(actual.every((n,i)=>Math.abs(n-expected[i])<=4),actual+' versus '+expected);
}
function inspectPdf(bytes) {
  const pdf=bytes.toString('latin1'),offset=Number(/startxref\n(\d+)\n%%EOF/.exec(pdf)[1]);
  const refs=pdf.slice(offset).split('\n');
  assert.equal(refs[0],'xref');
  const count=Number(refs[1].split(' ')[1]);
  for(let i=1;i<count;i++) assert.ok(pdf.startsWith(i+' 0 obj\n',Number(refs[i+2].slice(0,10))));
  const pages=[...pdf.matchAll(/\/Type \/Page \/Parent [^\n]+\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/g)];
  assert.equal(Number(/\/Type \/Pages \/Count (\d+)/.exec(pdf)[1]),pages.length);
  const images=[...pdf.matchAll(/\/Filter \/DCTDecode \/Length (\d+) >>\nstream\n/g)].map(match=>{
    const start=match.index+match[0].length;
    return bytes.subarray(start,start+Number(match[1]));
  });
  assert.equal(images.length,pages.length);
  return {sizes:pages.map(p=>p.slice(1).map(Number)),images};
}

async function checkInterruptions(context,monitor,editor) {
  const open=async()=>{
    const tab=await context.newPage();
    await tab.goto(editor);
    await tab.locator('#open:enabled').waitFor();
    return tab;
  };
  const absent=async id=>{
    assert.match(id,/^[a-f0-9-]{36}$/);
    await expect.poll(()=>monitor.evaluate(async id=>{
      const {getJob,transact}=await import('./db.js');
      const count=await transact('tiles','readonly',s=>s.count(IDBKeyRange.bound([id],[id,[]])));
      return count===0 && !await getJob(id);
    },id),{timeout:12000}).toBe(true);
  };
  const tab=await open();
  await openFile(tab,await fixture(tab,'image/png'));
  const original=jobId(tab);
  await drag(tab,'pen',55,70,100,75);
  await tab.close();
  await monitor.goto(editor+'?id='+original);
  await ready(monitor);
  assert.equal((await jobData(monitor)).edits[0].ops.length,1);
  console.log('PASS fechamento e reabertura imediatamente após desenhar');

  await monitor.evaluate(()=>chrome.storage.local.set({captureSettings:{keepHistory:false}}));
  const temporary=await open();
  await openFile(temporary,await fixture(temporary,'image/png'));
  const first=jobId(temporary);
  assert.ok((await jobData(temporary)).ephemeral);
  await temporary.reload();await ready(temporary);
  await openFile(temporary,await fixture(temporary,'image/webp'));
  const second=jobId(temporary);
  await temporary.close();
  await absent(first);await absent(second);
  console.log('PASS substituição e descarte de importações temporárias');

  const interrupted=await open();
  // Stop the import after registration and before decoding the first pixels.
  await interrupted.evaluate(()=>{
    window.createImageBitmap=()=>{
      window.decodeStarted=true;
      return new Promise(()=>{});
    };
  });
  await interrupted.locator('#file').setInputFiles(await fixture(interrupted,'image/png'));
  await interrupted.waitForFunction(()=>window.decodeStarted);
  const unfinished=await monitor.evaluate(async()=>{
    const {transact}=await import('./db.js');
    return (await transact('jobs','readonly',s=>s.getAll())).filter(job=>job.state==='capturing').map(job=>job.id);
  });
  assert.equal(unfinished.length,1);
  await interrupted.close();
  await absent(unfinished[0]);
  assert.equal((await jobData(monitor)).id,original);
  console.log('PASS interrupção durante a importação sem afetar o histórico anterior');
}

async function run(context) {
  const worker=context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const editor='chrome-extension://'+new URL(worker.url()).host+'/editor.html';
  const page=await context.newPage();
  const errors=[];
  context.on('page',tab=>tab.on('pageerror',err=>errors.push(err.message)));
  page.on('pageerror',err=>errors.push(err.message));
  await page.goto(editor);
  await page.locator('#open:enabled').waitFor();
  for(const mime of ['image/webp','image/jpeg','image/png']) {
    await openFile(page,await fixture(page,mime));
    assert.equal((await jobData(page)).pixelWidth,420);
  }
  await page.screenshot({path:path.join(artifacts,'editor-desktop.png')});
  await page.setViewportSize({width:390,height:844});
  await page.screenshot({path:path.join(artifacts,'editor-mobile.png')});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth===innerWidth && document.querySelector('.workspace').clientHeight>250));
  await page.setViewportSize({width:1280,height:850});
  await page.locator('#file').setInputFiles({name:'quebrada.png',mimeType:'image/png',buffer:Buffer.from('Inválida')});
  await page.locator('#toast.error:not([hidden])').waitFor();
  assert.equal(await page.evaluate(async()=>{
    const {transact}=await import('./db.js');
    return (await transact('jobs','readonly',s=>s.getAllKeys())).length;
  }),3);
  for(const event of ['drop','paste']) {
    const prior=jobId(page);
    await page.evaluate(async type=>{
      const transfer=new DataTransfer();
      const blob=await new Promise(resolve=>document.querySelector('#canvas').toBlob(resolve));
      transfer.items.add(new File([blob],'teste.png',{type:'image/png'}));
      document.body.dispatchEvent(type==='drop'
        ? new DragEvent('drop',{bubbles:true,dataTransfer:transfer})
        : new ClipboardEvent('paste',{bubbles:true,clipboardData:transfer}));
    },event);
    await page.waitForFunction(id=>new URL(location.href).searchParams.get('id')!==id,prior);
    await ready(page);
  }
  console.log('PASS PNG, JPEG, WebP e limpeza após falha de importação');
  await page.locator('#fit').click();
  const selected=page.waitForEvent('download');
  await drag(page,'area',100,100,130,80);
  const region=await pixels(page,fs.readFileSync(await (await selected).path()));
  assert.deepEqual([region.width,region.height],[130,80]);
  assert.equal(await page.locator('#canvas').evaluate(c=>c.width),420);
  console.log('PASS abertura por arraste e colagem, exportação de área sem recortar');
  const png=await pixels(page,(await exportTo(page,'png'))[0].bytes);
  assert.deepEqual(png,{width:420,height:300,corner:[0,0,0,0],center:[54,170,130,255]});
  const jpg=await pixels(page,(await exportTo(page,'jpg'))[0].bytes);
  assert.equal(jpg.width,420);assert.equal(jpg.height,300);
  near(jpg.corner,[255,255,255,255]);near(jpg.center,png.center);
  const pdf=inspectPdf((await exportTo(page,'pdf'))[0].bytes);
  assert.deepEqual(pdf.sizes,[[595.28,841.89]]);
  near((await pixels(page,pdf.images[0])).center,png.center);
  console.log('PASS pixels PNG, fundo JPG e PDF A4 com referências de objetos válidas');
  const original=jobId(page);
  await page.locator('#duplicate').click();
  await page.waitForFunction(id=>new URL(location.href).searchParams.get('id')!==id,original);
  await ready(page);
  await drag(page,'rect',75,80,120,75);
  await drag(page,'move',195,155,10,20);
  await saved(page);
  const resized=(await jobData(page)).edits[0].ops[1];
  assert.equal(resized.value.b.x-resized.value.a.x,130);
  assert.equal(resized.value.b.y-resized.value.a.y,95);
  await drag(page,'move',85,90,50,20);
  await page.keyboard.press('Delete');
  await saved(page);
  assert.equal((await jobData(page)).edits[0].ops[3].value.type,'removed');
  await page.locator('#undo').click();
  await page.locator('[data-tool="number"]').click();
  await page.locator('#canvas').click({position:{x:150,y:150}});
  await page.locator('[data-tool="text"]').click();
  await page.locator('#canvas').click({position:{x:115,y:145}});
  await page.locator('#annotation').fill('Texto');
  await page.locator('#annotation').press('Control+Enter');
  await drag(page,'crop',10,10,390,270);
  await drag(page,'crop',10,10,350,230);
  await page.locator('#undo').click();
  await page.locator('#redo').click();
  await page.reload();await ready(page);
  assert.equal(await page.locator('#canvas').evaluate(c=>c.width),350);
  await page.locator('[data-tool="text"]').click();
  await page.locator('#canvas').click({position:{x:100,y:135}});
  assert.equal(await page.locator('#annotation').inputValue(),'Texto');
  await page.locator('#annotation').fill('Editado');
  await page.locator('#annotation').press('Control+Enter');
  await saved(page);
  console.log('PASS duplicação, movimento, exclusão, numeração, recortes, texto e reload imediato');
  await drag(page,'redact',75,95,140,85);
  await page.locator('#redactDialog button[value=redact]').click();
  await page.waitForFunction(()=>document.querySelector('#message').textContent.includes('definitivamente'));
  await page.reload();await ready(page);
  assert.equal((await jobData(page)).edits[0],undefined);
  assert.equal(await page.locator('#undo').isDisabled(),true);
  const redacted=await page.evaluate(async id=>{
    const {getTile}=await import('./db.js');
    const result=[];
    for(const index of ['part-0','thumb']) {
      const bmp=await createImageBitmap((await getTile(id,index)).blob);
      const ctx=document.createElement('canvas').getContext('2d');
      const factor=bmp.width/350;
      ctx.drawImage(bmp,-Math.round(115*factor),-Math.round(130*factor));bmp.close();
      result.push([...ctx.getImageData(0,0,1,1).data]);
    }
    return result;
  },jobId(page));
  redacted.forEach(color=>near(color,[0,0,0,255]));
  console.log('PASS ocultação definitiva nos pixels e na miniatura, sem histórico reversível');
  const stale=await context.newPage();
  await stale.goto(page.url());await ready(stale);
  await page.bringToFront();await drag(page,'pen',30,70,100,100);await saved(page);
  await stale.bringToFront();await drag(stale,'arrow',40,100,200,20);
  await stale.locator('#saveState[data-error]').waitFor();
  assert.equal((await jobData(page)).edits[0].ops[0].type,'pen');
  await page.bringToFront();
  await page.locator('#delete').click();
  await page.locator('#deleteDialog button[value=delete]').click();
  await stale.locator('#canvasWrap').waitFor({state:'hidden'});
  await stale.close();
  console.log('PASS conflito de gravação e exclusão em duas abas');
  await page.evaluate(()=>chrome.storage.local.set({captureSettings:{pdfSize:'letter',pdfLandscape:true,jpegQuality:.88}}));
  await openFile(page,await fixture(page,'image/png',400,13000));
  const large=inspectPdf((await exportTo(page,'pdf'))[0].bytes);
  assert.ok(large.sizes.length>2 && large.sizes.every(([w,h])=>w===792 && h===612));
  const parts=await Promise.all(large.images.map(bytes=>pixels(page,bytes)));
  assert.equal(parts.reduce((sum,img)=>sum+img.height,0),13000);
  let row=0;
  for(const img of parts) {
    near(img.center,row<12000?[54,170,130,255]:[170,54,74,255]);
    row+=img.height;
  }
  const exported=await exportTo(page,'png',2);
  assert.deepEqual(exported.map(f=>f.name).sort(),['teste-01.png','teste-02.png']);
  for(const file of exported) assert.equal((await pixels(page,file.bytes)).height,file.name.includes('-01')?12000:1000);
  const jpgParts=await exportTo(page,'jpg',2);
  assert.deepEqual(jpgParts.map(f=>f.name).sort(),['teste-01.jpg','teste-02.jpg']);
  for(const file of jpgParts) near((await pixels(page,file.bytes)).center,file.name.includes('-01')?[54,170,130,255]:[170,54,74,255]);
  console.log('PASS numeração PNG e continuidade de '+parts.length+' páginas PDF Carta em paisagem');
  await page.locator('#parts').selectOption('1');
  await page.waitForFunction(()=>document.querySelector('#canvas').height===1000);
  await drag(page,'ellipse',30,40,200,120);
  await page.locator('#parts').selectOption('0');
  await page.waitForFunction(()=>document.querySelector('#canvas').height===12000);
  await saved(page);
  const edits=(await jobData(page)).edits;
  assert.equal(edits[0],undefined);
  assert.equal(edits[1].ops[0].type,'ellipse');
  await page.locator('#canvas').hover({position:{x:200,y:180}});
  await page.keyboard.down('Control');
  await page.mouse.wheel(0,-65);
  await page.keyboard.up('Control');
  await page.waitForFunction(()=>Number(document.querySelector('#zoom').value)>100);
  const box=await page.locator('#workspace').boundingBox();
  await page.locator('#workspace').focus();
  await page.keyboard.down('Space');
  await page.mouse.move(box.x+box.width/2,box.y+200);
  await page.mouse.down();await page.mouse.move(box.x+box.width/2,box.y+75);await page.mouse.up();
  await page.keyboard.up('Space');
  assert.ok(await page.locator('#workspace').evaluate(el=>el.scrollTop>=120));
  console.log('PASS JPG numerado, edição independente por parte, zoom e arraste');
  await checkInterruptions(context,page,editor);
  assert.deepEqual(errors,[]);
}
async function main() {
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'scrollshot-editor-'));
  const launch={headless:true,acceptDownloads:true,viewport:{width:1280,height:850},args:['--disable-extensions-except='+root,'--load-extension='+root]};
  const executable=process.env.CHROMIUM_PATH || chromium.executablePath();
  if(fs.existsSync(executable)) launch.executablePath=executable;else launch.channel='chromium';
  const context=await chromium.launchPersistentContext(profile,launch);
  context.setDefaultTimeout(12000);
  try {await run(context);}
  catch(err) {
    const page=context.pages().at(-1);
    if(page && !page.isClosed()) console.error(await page.locator('body').innerText());
    throw err;
  } finally {
    await context.close();
    fs.rmSync(profile,{recursive:true,force:true});
  }
}
main().catch(err=>{console.error(err);process.exitCode=1;});
