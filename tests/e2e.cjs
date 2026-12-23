const {chromium}=require('@playwright/test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const http=require('node:http');
const os=require('node:os');

// Tests the exact production manifest. CDP triggers the real action to grant activeTab.
const root=path.resolve(process.env.EXTENSION_DIR || path.join(__dirname,'..'));
const artifacts=path.resolve(__dirname,'../test-results');fs.mkdirSync(artifacts,{recursive:true});
const results=[],errors=[];
const colors=['#e05252','#36a878','#438bdd','#edb33f','#ab62c4','#36b5b2','#df7b38','#516bb1','#bc526f','#489653'];
const site=http.createServer((req,res)=>{
 res.setHeader('Content-Type','text/html; charset=utf-8');
 if(req.url==='/cold-thread') {
  // The dock paints its own opaque surface and has no input, exposed selector
  // or stable DOM identity. The history initially contains only its middle.
  res.end(`<!doctype html><style>
   body{margin:0}.shell{position:relative;height:100vh}.pane{height:100%;overflow:auto}
   .page{height:800px;background:repeating-linear-gradient(#444 0 8px,#bbb 8px 16px)}
   .dock{position:absolute;bottom:0;left:15%;width:70%;height:112px;background:#ad316d;z-index:4}
  </style><div class="shell"><main class="pane"><section class="page" data-n="2"></section><section class="page" data-n="3"></section><div class="dock"></div></main></div>
  <script>
  const make=n=>{const el=document.createElement('section');el.className='page';el.dataset.n=n;return el;};
  let older=false,newer=false,hydrated=false;
  function attach(pane) {
   pane.onscroll=()=>{
    const dock=pane.querySelector('.dock');dock.replaceWith(dock.cloneNode());
    if(pane.scrollTop<80 && !older) {
     older=true;pane.setAttribute('aria-busy','true');
     setTimeout(()=>{pane.prepend(make(1));pane.removeAttribute('aria-busy');pane.scrollTop=800;},650);
    }
    if(pane.scrollTop+pane.clientHeight>=pane.scrollHeight-5 && !newer) {
     newer=true;pane.setAttribute('aria-busy','true');
     setTimeout(()=>{
      const next=pane.cloneNode(true);next.removeAttribute('aria-busy');
      for(let n=4;n<=10;n++) next.insertBefore(make(n),next.querySelector('.dock'));
      const placeholder=document.createElement('div');pane.replaceWith(placeholder);
      setTimeout(()=>{placeholder.replaceWith(next);attach(next);},280);
     },1150);
    }
    if(newer && pane.scrollTop>5800 && !hydrated) {
     hydrated=true;document.querySelector('.page[data-n="1"]').style.backgroundColor='lime';
     document.querySelector('.page[data-n="1"]').style.backgroundImage='none';
    }
   };
  }
  attach(document.querySelector('.pane'));document.querySelector('.pane').scrollTop=250;
  </script>`);return;
 }
 if(req.url.startsWith('/chat-bar/')) {
  const named=req.url.endsWith('/named');
  res.end(`<!doctype html><style>
   *{box-sizing:border-box}body{margin:0}.app{display:grid;height:100vh}.pane,.dock{grid-area:1/1}
   .pane{overflow:auto}.messages{height:${named?10400:2400}px;position:relative;background:repeating-linear-gradient(#444 0 8px,#bbb 8px 16px)}
   .messages textarea{position:absolute;top:580px;left:20%;width:10%;height:40px;background:lime;border:0}
   .dock{align-self:end;position:relative;height:108px;background:linear-gradient(transparent,#222 40%);z-index:2}
   form{width:70%;height:56px;margin:32px auto 0;background:#ad316d}.jump{position:absolute;bottom:98px;left:49%;width:24px;height:24px;background:#12c8ef;border:0}
  </style><div class="app"><main class="pane"><article class="messages" data-message-author-role="user"><textarea aria-label="Campo na mensagem">Conteúdo</textarea></article></main>
  <div class="dock" ${named?'id="thread-bottom-container"':''}><form ${named?'data-type="unified-composer"':''}><div contenteditable="true" ${named?'id="prompt-textarea"':''}>Rascunho</div></form>
  ${named?'':'<button class="jump">…</button>'}</div>${named?'<button class="jump" data-testid="scroll-to-bottom">…</button>':''}</div>
  <script>document.querySelector('main').onscroll=()=>{const dock=document.querySelector('.dock');dock.replaceWith(dock.cloneNode(true));}</script>`);return;
 }
 if(req.url.startsWith('/pane/')) {
  const kind=req.url.slice(6);
  const bands=colors.slice(0,5).map(c=>`<div style="height:480px;flex-shrink:0;background:${c}"><div style="width:32px;height:100%;background:repeating-linear-gradient(#101010 0 8px,#dedede 8px 16px)"></div></div>`).join('');
  if(kind==='frame-content') {res.end(`<!doctype html><body style="margin:0">${bands}</body>`);return;}
  const flow=kind==='reverse'?'display:flex;flex-direction:column-reverse;':'';
  const pane='<main style="'+flow+'height:100%;overflow:auto;scroll-behavior:smooth;scroll-snap-type:y mandatory">'+bands+'</main>';
  const inside=['frame','opaque'].includes(kind)?`<iframe ${kind==='opaque'?'sandbox':''} src="/pane/frame-content" style="display:block;border:0;width:100%;height:100%"></iframe>`:kind==='shadow'?'<section id="host" style="display:block;height:100%"></section>':pane;
  res.end(`<!doctype html><style>*{box-sizing:border-box}body{margin:0;overflow:hidden}header,footer{position:fixed;left:0;right:0;height:48px;background:#182838}header{top:0}footer{bottom:0}aside{position:fixed;inset:48px auto 48px 0;width:200px;overflow:auto;background:#778899}article{position:fixed;inset:48px 0 48px 200px}</style><header></header><aside><div style="height:9000px"></div></aside><article>${inside}</article><footer></footer><script>
  if(document.querySelector('#host')) document.querySelector('#host').attachShadow({mode:'open'}).innerHTML=${JSON.stringify(pane)};
  if(location.pathname.endsWith('/lazy')) document.querySelector('main').addEventListener('scroll',function grow(){
    if(this.scrollTop>800){this.insertAdjacentHTML('beforeend','<div style="height:480px;background:#36b5b2"></div>');this.removeEventListener('scroll',grow);}
  });
  if(location.pathname.endsWith('/endless')) document.querySelector('main').addEventListener('scroll',function(){
   if(this.scrollTop+this.clientHeight>this.scrollHeight-700) this.insertAdjacentHTML('beforeend','<div style="height:960px;background:#36b5b2"></div>');
  });
  if(location.pathname.endsWith('/stuck')) document.querySelector('main').onscroll=function(){this.scrollTo({top:0,behavior:'instant'});};
  </script>`);return;
 }
 if(req.url.startsWith('/headers/')) {
  const kind=req.url.split('/').pop(),deep=kind==='deep'?900:0;
  const position=kind==='sticky' || kind==='deep'?'sticky':kind==='visible-child'?'fixed':'relative';
  const markup=`<header id="test-header" style="${position==='sticky'?'position:sticky !important;top:0px !important;':''}opacity:1 !important"><div style="visibility:visible !important">Cabeçalho de teste</div></header>`;
  res.end(`<!doctype html><html><head><title>Cabeçalho ${kind}</title><style>body{margin:0}header,.floating{height:64px;background:rgb(184,34,142);width:100%;z-index:5}header{position:${position};top:0}header>div{height:64px;background:rgb(184,34,142)}.slot{height:64px}.pinned,.floating{position:fixed;top:0;left:0}main{height:2400px;background:#eaf3fa}</style></head><body><div style="height:${deep}px"></div>${position==='sticky'?markup:`<div class="slot">${markup}</div>`}<main></main><script>
  const kind=${JSON.stringify(kind)};
  addEventListener('scroll',()=>{
   if(kind==='toggle') document.querySelector('header').classList.toggle('pinned',scrollY>100);
   if((kind==='insert' || kind==='delayed') && scrollY>100) setTimeout(()=>{
    if(scrollY<=100)return;
    document.querySelector('#floating')?.remove();
    const el=document.createElement('aside');el.id='floating';el.className='floating';el.innerHTML='<div style="visibility:visible !important;height:64px;background:rgb(184,34,142)">Cabeçalho recriado</div>';document.body.append(el);
   },kind==='delayed'?400:40);
  });</script></body></html>`);
  return;
 }
 const wide=req.url==='/wide';
 res.end(`<!doctype html><html><head><title>Teste local ${wide?'horizontal':'vertical'}</title><style>html{scroll-behavior:smooth}body{margin:0;width:${wide?'1800px':'100%'}}section{height:400px;font:40px system-ui;color:white;box-sizing:border-box;padding:80px}header{position:fixed;top:0;left:0;right:0;height:40px;background:#241e48;color:white;z-index:2}footer{height:0}</style></head><body><header>Cabeçalho fixo</header>${colors.map((c,i)=>`<section style="background:${c}">Seção ${i+1}</section>`).join('')}<footer></footer></body></html>`);
});
const until=async(fn,timeout=25000)=>{
 const start=Date.now();let result;
 while(Date.now()-start<timeout){result=await fn();if(result)return result;await new Promise(r=>setTimeout(r,100));}
 throw new Error('Tempo esgotado: '+String(result));
};
async function main(){
 await new Promise(r=>site.listen(0,'127.0.0.1',r));
 const url=`http://127.0.0.1:${site.address().port}`;
 const browserPath=process.env.CHROMIUM_PATH || chromium.executablePath();
 const profile=fs.mkdtempSync(path.join(os.tmpdir(),'scrollshot-e2e-'));
 const options={headless:process.env.HEADLESS!=='false',viewport:{width:1000,height:720},deviceScaleFactor:1.25,acceptDownloads:true,args:['--force-device-scale-factor=1.25','--enable-unsafe-extension-debugging',`--disable-extensions-except=${root}`,`--load-extension=${root}`]};
 if(fs.existsSync(browserPath))options.executablePath=browserPath;else options.channel='chromium';
 const context=await chromium.launchPersistentContext(profile,options);
 context.on('page',p=>p.on('pageerror',e=>errors.push(e.message)));
 try {
  const worker=context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const extensionId=new URL(worker.url()).host;
  const cdp=await context.browser().newBrowserCDPSession();
  const page=await context.newPage();await page.goto(url);await page.bringToFront();
  let controller;
  let rpcId=0;
  async function popupEval(sessionId,expression,command){
   const id=++rpcId;
   const response=new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{cdp.off('Target.receivedMessageFromTarget',handler);reject(new Error('Popup CDP timeout'));},15000);
    function handler(event){if(event.sessionId!==sessionId)return;const msg=JSON.parse(event.message);if(msg.id!==id)return;clearTimeout(timer);cdp.off('Target.receivedMessageFromTarget',handler);if(msg.error)reject(new Error(msg.error.message));else if(msg.result.exceptionDetails)reject(new Error(JSON.stringify(msg.result.exceptionDetails)));else resolve(command?msg.result:msg.result.result?.value);}
    cdp.on('Target.receivedMessageFromTarget',handler);
   });
   await cdp.send('Target.sendMessageToTarget',{sessionId,message:JSON.stringify({id,method:command?.method || 'Runtime.evaluate',params:command?.params || {expression,returnByValue:true,awaitPromise:true,userGesture:true}})});
   return response;
  }
  async function openPopup(){
   await page.bringToFront();
   const existing=await cdp.send('Target.getTargets',{filter:[{}]});
   for(const t of existing.targetInfos.filter(t=>t.url===`chrome-extension://${extensionId}/popup.html`)) await cdp.send('Target.closeTarget',{targetId:t.targetId}).catch(()=>{});
   const {targetInfos}=await cdp.send('Target.getTargets',{filter:[{type:'tab'}]});
   const target=targetInfos.find(t=>t.url===page.url());
   await cdp.send('Extensions.triggerAction',{id:extensionId,targetId:target.targetId});
   const attached=await until(async()=>{
    const {targetInfos}=await cdp.send('Target.getTargets',{filter:[{}]});const popup=targetInfos.find(t=>t.url===`chrome-extension://${extensionId}/popup.html`);if(!popup)return false;
    try{return {...await cdp.send('Target.attachToTarget',{targetId:popup.targetId,flatten:false}),targetId:popup.targetId};}catch{return false;}
   });
   const {sessionId}=attached;
   await until(()=>popupEval(sessionId,"!!document.querySelector('#cancel')"));
   return attached;
  }
  const getStatus=()=>worker.evaluate(async()=>(await chrome.storage.session.get('captureStatus')).captureStatus);
  async function startCapture(mode){
   const previous=await getStatus();
   let popup;
   if(mode==='full') popup=await openPopup();
   else {
    if(!controller) {controller=await context.newPage();await controller.goto(`chrome-extension://${extensionId}/options.html`);}
    await page.bringToFront();
    const targets=await cdp.send('Target.getTargets',{filter:[{}]});
    for(const t of targets.targetInfos.filter(t=>t.url===`chrome-extension://${extensionId}/popup.html`))await cdp.send('Target.closeTarget',{targetId:t.targetId}).catch(()=>{});
    // Native context-menu clicks are not exposed by CDP. Exercise the same
    // startCapture operation via the extension's internal message channel.
    const response=await controller.evaluate(mode=>chrome.runtime.sendMessage({type:'capture',mode}),mode);
    assert.ok(response.ok,JSON.stringify(response));
    popup={};
   }
   await until(async()=>{const s=await getStatus();return s && s.id && s.id!==previous?.id;});
   return popup;
  }
  async function assertClean(id) {
   const remains=await worker.evaluate(async id=>{
    const db=await new Promise((resolve,reject)=>{
      const request=indexedDB.open('scrollshot');
      request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
    });
    const tx=db.transaction(['jobs','tiles']);
    const job=tx.objectStore('jobs').get(id),tiles=tx.objectStore('tiles').getAllKeys(IDBKeyRange.bound([id],[id,[]]));
    await new Promise(resolve=>tx.oncomplete=resolve);
    db.close();return [!!job.result,tiles.result.length];
   },id);
   assert.deepEqual(remains,[false,0],'A captura interrompida deixou resíduos');
  }
  async function finishCapture(){
   const status=await until(async()=>{const s=await getStatus();return s && s.state!=='capturing' && s;},60000);
   assert.equal(status.state,'done',status.text);
   const editor=await until(()=>context.pages().find(p=>p.url().includes('editor.html?id='+status.id)));
   await editor.waitForFunction(()=>!document.querySelector('#canvasWrap').hidden && !document.querySelector('#export').disabled,{timeout:60000});
   return editor;
  }
  const dims=editor=>editor.locator('#canvas').evaluate(c=>({w:c.width,h:c.height}));
  const pixel=(editor,x,y)=>editor.locator('#canvas').evaluate((c,{x,y})=>Array.from(c.getContext('2d').getImageData(x,y,1,1).data),{x,y});
  const record=(name,detail)=>{results.push({name,status:'passed',detail});console.log('PASS',name,detail || '');};
  // Shrinking above the seam and a changing loader must not rewind the capture.
  await page.goto(url+'/pane/panel');await startCapture('full');
  await until(async()=>{const s=await getStatus();return s?.state==='capturing' && s.progress>0;});
  await page.locator('main').evaluate(pane=>{
   let removed=false;
   const loader=document.createElement('div');pane.append(loader);
   window.captureRewinds=0;
   pane.addEventListener('scroll',()=>{
    if(pane.style.getPropertyPriority('scroll-snap-type')!=='important') return;
    if(pane.scrollTop===0) window.captureRewinds++;
    loader.style.height=pane.scrollTop>1000?'0px':(loader.offsetHeight===48?'96px':'48px');
    if(pane.scrollTop>700 && !removed) {removed=true;pane.firstElementChild.remove();}
   });
  });
  const changing=await finishCapture();
  assert.equal(await page.evaluate(()=>window.captureRewinds),0,'A captura voltou ao topo depois de tirar a primeira foto');
  assert.equal(await page.locator('main > div').count(),5,'Uma seção foi removida e o indicador de carga foi adicionado');
  assert.deepEqual(await dims(changing),{w:1250,h:3120},'O bloco removido depois da foto deve permanecer no PNG');
  const broken=await changing.locator('#canvas').evaluate((c,colors)=>{
   const pixels=c.getContext('2d').getImageData(800,60,1,3000).data;
   for(let y=0;y<3000;y++) {
    const color=colors[Math.floor(y/600)];
    if([1,3,5].some((k,i)=>pixels[y*4+i]!==parseInt(color.slice(k,k+2),16))) return y;
   }
   return -1;
  },colors);
  assert.equal(broken,-1,'Faixa pulada ou repetida após a remoção de item em y='+broken);
  await changing.close();record('Lista que descarta itens durante as fotos','Sem retorno ao topo, cinco faixas completas preservadas por pixel');
  await page.goto(url+'/pane/panel');
  await page.locator('main').evaluate((pane,colors)=>{
   pane.setAttribute('data-virtuoso-scroller','true');
   const spacer=document.createElement('div');
   spacer.style.cssText='position:relative;height:2400px';
   pane.replaceChildren(spacer);
   let first=0;
   function render() {
    // Evict the oldest row permanently, then mount only the visible window.
    if(!first && pane.scrollTop>700) { first=1;spacer.style.height='1920px'; }
    for(let i=0;i<5;i++) {
     const top=(i-first)*480;
     const row=spacer.querySelector('[data-index="'+i+'"]');
     if(i<first || top+480<pane.scrollTop-240 || top>pane.scrollTop+pane.clientHeight+240) {row?.remove();continue;}
     const el=document.createElement('div');
     el.dataset.index=i;
     el.dataset.key='item-'+i;
     el.style.cssText='position:absolute;inset-inline:0;height:480px;top:'+top+'px;background:'+colors[i];
     if(row) row.replaceWith(el);else spacer.append(el);
    }
   }
   pane.addEventListener('scroll',render);render();
  },colors);
  await startCapture('full');const windowed=await finishCapture();
  assert.deepEqual(await dims(windowed),{w:1250,h:3120});
  for(let i=0;i<5;i++) {
   const rgb=[1,3,5].map(k=>parseInt(colors[i].slice(k,k+2),16));
   assert.deepEqual((await pixel(windowed,800,360+i*600)).slice(0,3),rgb);
  }
  await windowed.close();record('Lista virtualizada com descarte desde a primeira rolagem','Cinco seções preservadas, inclusive a que saiu do DOM');
  await page.goto(url+'/pane/panel');await startCapture('full');
  await until(async()=>{const s=await getStatus();return s?.state==='capturing' && s.progress>0;});
  await page.locator('article').evaluate(el=>el.style.left='400px');
  const interrupted=await until(async()=>{const s=await getStatus();return s?.state==='error' && s;});
  assert.match(interrupted.text,/painel mudou/);
  await assertClean(interrupted.id);
  record('Mudança incompatível de largura','Captura incompleta descartada, sem registro ou blocos temporários');
  const chatUrl='https://chatgpt.com/c/scrollshot-local-fixture';
  const coldUrl='https://chatgpt.com/c/scrollshot-cold-fixture';
  await context.route(coldUrl,async route=>route.fulfill({response:await context.request.get(url+'/cold-thread')}));
  await page.goto(coldUrl);const coldStart=await page.locator('.pane').evaluate(el=>el.scrollTop);
  await startCapture('full');const cold=await finishCapture();
  assert.deepEqual(await dims(cold),{w:1250,h:10000});
  const badRow=await cold.locator('#canvas').evaluate(c=>{
   const pixels=c.getContext('2d').getImageData(625,0,1,c.height).data;
   for(let y=0;y<c.height;y++) {
    const shade=y%20<10?68:187;
    const rgb=y<1000?[0,255,0]:[shade,shade,shade];
    if(rgb.some((v,k)=>pixels[4*y+k]!==v)) return y;
   }
   return -1;
  });
  assert.equal(badRow,-1,'Conteúdo ausente, antigo ou coberto na linha '+badRow);
  assert.equal(await page.locator('.pane').evaluate(el=>el.scrollTop),coldStart);
  await cold.close();record('Histórico sem rolagem manual','Mensagens anteriores e posteriores, painel substituído durante o carregamento, 10000 linhas até a última sem barra');
  // A prepend after a saved screenshot invalidates its document coordinates.
  await page.goto(url+'/pane/panel');await startCapture('full');
  await until(async()=>{const s=await getStatus();return s?.state==='capturing' && s.progress>0;});
  await page.locator('main').evaluate(el=>{
   const item=document.createElement('div');item.style.cssText='height:160px;background:#18cd70';el.prepend(item);
  });
  const realigned=await finishCapture();
  assert.deepEqual(await dims(realigned),{w:1250,h:3320});
  assert.deepEqual((await pixel(realigned,760,100)).slice(0,3),[24,205,112]);
  assert.deepEqual((await pixel(realigned,760,270)).slice(0,3),[224,82,82]);
  await realigned.close();record('Conteúdo inserido após a primeira foto','Abertura realinhada para incluir a nova faixa');
  await page.goto(url+'/pane/panel');
  await page.locator('main').evaluate(el=>el.scrollTop=320);
  const warming=await startCapture('full');
  assert.doesNotMatch((await getStatus()).text,/Percorrendo/);
  await popupEval(warming.sessionId,"document.querySelector('#cancel').click()");
  await until(async()=>{const s=await getStatus();return s?.state==='error' && /cancelada/.test(s.text);});
  assert.equal(await page.locator('main').evaluate(el=>el.scrollTop),320);
  await assertClean((await getStatus()).id);
  record('Cancelamento durante preparação','Posição original restaurada, sem blocos temporários');
  await context.route(chatUrl,async route=>route.fulfill({response:await context.request.get(url+'/chat-bar/named')}));
  for(const address of [chatUrl,url+'/chat-bar/generic']) {
   await page.goto(address);
   await page.locator('.pane').evaluate(el=>el.scrollTop=320);
   await startCapture('full');const chat=await finishCapture();
   assert.deepEqual((await pixel(chat,350,752)).slice(0,3),[0,255,0],'O campo dentro da mensagem deve continuar visível');
   const heights=address===chatUrl?[12000,1000]:[3000];
   assert.equal(await chat.locator('#parts option').count(),heights.length);
   for(const [index,h] of heights.entries()) {
    if(index) await chat.locator('#parts').selectOption(String(index));
    await until(async()=>(await dims(chat)).h===h);
    const firstObstruction=await chat.locator('#canvas').evaluate(c=>{
     const col=c.getContext('2d').getImageData(625,0,1,c.height).data;
     for(let y=0;y<c.height;y++) if(col[y*4]!==((y%20)<10?68:187)) return y;
     return -1;
    });
    assert.equal(firstObstruction,-1,`Barra, botão ou gradiente na parte ${index+1}, y=${firstObstruction}`);
   }
   assert.equal(await page.locator('.pane').evaluate(el=>el.scrollTop),320);
   assert.equal(await page.locator('.dock').evaluate(el=>getComputedStyle(el).opacity),'1');
   assert.equal(await page.locator('[contenteditable]').innerText(),'Rascunho');
   record(address===chatUrl?'Compositor de conversa em duas partes':'Barra sobreposta ao painel',heights.join(' + ')+' linhas verificadas, rascunho e campo da mensagem preservados');
   await chat.close();
  }
  await startCapture('visible');const chatViewport=await finishCapture();
  assert.deepEqual((await pixel(chatViewport,625,840)).slice(0,3),[173,49,109]);
  await chatViewport.close();
  const chatPopup=await startCapture('full');
  await until(async()=>{const s=await getStatus();return s?.state==='capturing' && s.progress>0;});
  await popupEval(chatPopup.sessionId,"document.querySelector('#cancel').click()");
  await until(async()=>{const s=await getStatus();return s?.state==='error' && /cancelada/.test(s.text);});
  await until(()=>page.locator('.dock').evaluate(el=>getComputedStyle(el).opacity==='1' && el.getAttributeNames().every(a=>!a.startsWith('data-scrollshot-hidden-'))));
  assert.equal(await page.locator('.pane').evaluate(el=>el.scrollTop),320);
  assert.equal(await page.locator('[contenteditable]').innerText(),'Rascunho');
  record('Barra no modo visível e no cancelamento','Área visível inclui o compositor e cancelar restaura a conversa');
  await page.goto(url);
  assert.equal(await worker.evaluate(()=>chrome.runtime.getManifest().name),'ScrollShot');
  record('Identidade ScrollShot','Nome do manifesto verificado');
  await page.evaluate(()=>scrollTo({top:347,behavior:'instant'}));
  await worker.evaluate(()=>{
   globalThis.positions=[];
   const capture=chrome.tabs.captureVisibleTab.bind(chrome.tabs);
   chrome.tabs.captureVisibleTab=async (windowId,options)=>{
    const [tab]=await chrome.tabs.query({windowId,active:true});
    const [out]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:()=>({x:scrollX,y:scrollY})});
    positions.push(out.result);
    return capture(windowId,options);
   };
  });
  await startCapture('full');
  const firstId=(await getStatus()).id;
  await until(async()=>{const s=await getStatus();return s?.progress>0 && s.state==='capturing';});
  const progressPopup=await openPopup();
  assert.equal((await getStatus()).id,firstId,'Reabrir o ícone durante a captura deve acompanhar o mesmo trabalho');
  const popupMetrics=await popupEval(progressPopup.sessionId,"({width:document.body.getBoundingClientRect().width,height:innerHeight,scrollHeight:document.documentElement.scrollHeight,animated:getComputedStyle(document.querySelector('.scan-paper')).animationName,state:document.body.dataset.state})");
  assert.equal(popupMetrics.width,350);assert.equal(popupMetrics.state,'capturing',JSON.stringify(await getStatus()));
  const reducedMotion=await popupEval(progressPopup.sessionId,"matchMedia('(prefers-reduced-motion: reduce)').matches");
  assert.equal(popupMetrics.animated,reducedMotion?'none':'paper-feed');
  const bodyHeight=await popupEval(progressPopup.sessionId,'document.body.getBoundingClientRect().height');assert.ok(bodyHeight<500);
  const popupImage=await popupEval(progressPopup.sessionId,null,{method:'Page.captureScreenshot',params:{format:'png',clip:{x:0,y:0,width:350,height:bodyHeight,scale:1},captureBeyondViewport:true}});
  fs.writeFileSync(path.join(artifacts,'popup-capturando.png'),Buffer.from(popupImage.data,'base64'));
  const encoded=await popupEval(progressPopup.sessionId,"document.querySelector('.capture-popup').outerHTML");assert.ok(encoded.includes('Botão direito'));
  const popupCDP=await popupEval(progressPopup.sessionId,"chrome.runtime.getURL('popup.html')");assert.ok(popupCDP.endsWith('popup.html'));
  record('Clique único e animação','Captura automática; popup compacto, animação ativa; reabrir acompanha o mesmo trabalho');
  const focusWindow=await worker.evaluate(async()=>{
   const [source]=await chrome.tabs.query({active:true,lastFocusedWindow:true});
   const extra=await chrome.windows.create({url:'about:blank',focused:true});
   return {id:extra.id,source:source.windowId};
  });
  // Headless Chromium does not model native OS window focus reliably.
  if(!options.headless) await until(async()=>!(await worker.evaluate(async id=>(await chrome.windows.get(id)).focused,focusWindow.source)),2000);
  let editor=await finishCapture();
  assert.equal(await editor.evaluate(async()=>{const db=await import('./db.js');return (await db.openDB()).name;}),'scrollshot');
  assert.deepEqual(await dims(editor),{w:1250,h:5000});
  for(let i=0;i<10;i++){
   const actual=await pixel(editor,1100,i*500+250),hex=colors[i];
   const expected=[1,3,5].map(k=>parseInt(hex.slice(k,k+2),16));
   expected.forEach((v,k)=>assert.ok(Math.abs(actual[k]-v)<3,`seam band ${i}: ${actual} vs ${expected}`));
  }
  assert.ok(Math.abs(await page.evaluate(()=>scrollY)-347)<1);
  const tilePositions=await worker.evaluate(()=>positions);
  const rawCount=await editor.evaluate(async()=>{
   const db=await import('./db.js'),id=new URL(location.href).searchParams.get('id');
   return db.transact('tiles','readonly',store=>store.count(IDBKeyRange.bound([id,0],[id,Number.MAX_SAFE_INTEGER])));
  });
  assert.equal(rawCount,0);
  assert.ok(tilePositions.length>1);
  assert.deepEqual(tilePositions[0],{x:0,y:0});assert.ok(tilePositions.every((p,i)=>!i || p.y>=tilePositions[i-1].y));
  record('Captura a partir do topo e outra janela','Primeiro bloco (0,0), sequência descendente; criar outra janela não interrompe');
  assert.equal(await page.locator('header').evaluate(e=>e.style.visibility),'');
  const samples=await editor.locator('#canvas').evaluate(c=>{
   const ctx=c.getContext('2d'),samples=[];for(let y=75;y<5000;y+=53)samples.push({y,rgb:Array.from(ctx.getImageData(1100,y,1,1).data).slice(0,3)});return samples;
  });
  for(const sample of samples){const hex=colors[Math.floor(sample.y/500)];[1,3,5].forEach((k,i)=>assert.ok(Math.abs(sample.rgb[i]-parseInt(hex.slice(k,k+2),16))<3,`blocos sem lacunas em y=${sample.y}`));}
  record('Captura inteira + composição em DPR 1,25 + restauração','1250 × 5000, dez faixas verificadas por pixel');
  await editor.screenshot({path:path.join(artifacts,'editor.png')});
  // Draw each real tool through pointer input, verify meaningful pixel changes and history.
  await editor.locator('#zoom').fill('50');await editor.locator('#zoom').dispatchEvent('input');
  const draw=async(tool,x=100,y=120,dx=160,dy=90)=>{
   await editor.locator(`[data-tool="${tool}"]`).click();
   const box=await editor.locator('#canvas').boundingBox();
   const p={x:box.x+x*.5,y:box.y+y*.5};
   await editor.mouse.move(p.x,p.y);await editor.mouse.down();await editor.mouse.move(p.x+dx*.5,p.y+dy*.5,{steps:10});await editor.mouse.up();
  };
  const before=await editor.locator('#canvas').evaluate(c=>c.toDataURL());
  for(const tool of ['pen','highlight','arrow','rect','ellipse'])await draw(tool);
  const drawn=await editor.locator('#canvas').evaluate(c=>c.toDataURL());assert.notEqual(drawn,before);
  for(let i=0;i<5;i++)await editor.locator('#undo').click();
  assert.equal(await editor.locator('#canvas').evaluate(c=>c.toDataURL()),before);
  for(let i=0;i<5;i++)await editor.locator('#redo').click();
  assert.equal(await editor.locator('#canvas').evaluate(c=>c.toDataURL()),drawn);
  await editor.locator('[data-tool="text"]').click();
  const box=await editor.locator('#canvas').boundingBox();await editor.mouse.click(box.x+180,box.y+160);
  await editor.locator('#annotation').fill('Anotação local\nSegunda linha');
  assert.equal(await editor.locator('dialog[open]').count(),0);
  const grip=await editor.locator('#moveText').boundingBox();
  await editor.mouse.move(grip.x+5,grip.y+5);await editor.mouse.down();await editor.mouse.move(grip.x+45,grip.y+25,{steps:5});await editor.mouse.up();
  await editor.locator('#annotation').press('Control+Enter');
  await until(async()=>(await editor.locator('#canvas').evaluate(c=>c.toDataURL()))!==drawn);
  const withText=await editor.locator('#canvas').evaluate(c=>c.toDataURL());
  await editor.mouse.move(box.x+225,box.y+187);await editor.mouse.down();await editor.mouse.move(box.x+285,box.y+207,{steps:5});await editor.mouse.up();
  assert.notEqual(await editor.locator('#canvas').evaluate(c=>c.toDataURL()),withText);
  await editor.locator('#undo').click();assert.equal(await editor.locator('#canvas').evaluate(c=>c.toDataURL()),withText);
  await editor.locator('#redo').click();
  await editor.mouse.click(box.x+285,box.y+207);assert.equal(await editor.locator('#annotation').inputValue(),'Anotação local\nSegunda linha');
  await editor.locator('#annotation').fill('Descartar');await editor.locator('#annotation').press('Escape');
  record('Texto direto na imagem','Multilinha, arraste antes e depois de aplicar, reedição, cancelamento e histórico');
  record('Editor: cinco ferramentas, texto multilinha, desfazer/refazer','Pixel idêntico ao original após 5 undo; idêntico ao desenho após 5 redo');
  await draw('crop',80,80,600,400);assert.deepEqual(await dims(editor),{w:600,h:400});
  await editor.locator('#undo').click();assert.deepEqual(await dims(editor),{w:1250,h:5000});
  await editor.locator('#redo').click();assert.deepEqual(await dims(editor),{w:600,h:400});
  const cropped=await editor.locator('#canvas').evaluate(c=>c.toDataURL());await editor.reload();await editor.waitForFunction(()=>!document.querySelector('#canvasWrap').hidden);
  assert.deepEqual(await dims(editor),{w:600,h:400});assert.equal(await editor.locator('#canvas').evaluate(c=>c.toDataURL()),cropped);
  record('Recorte e persistência','Recorte, undo/redo e restauração de edições após recarregar');
  for(const format of ['png','jpg','pdf']){
   await editor.locator('#format').selectOption(format);
   const event=editor.waitForEvent('download');await editor.locator('#export').click();const download=await event;
   const destination=path.join(artifacts,'captura.'+format);await download.saveAs(destination);const bytes=fs.readFileSync(destination);
   if(format==='png')assert.equal(bytes.subarray(1,4).toString(),'PNG');
   if(format==='jpg')assert.equal(bytes.subarray(0,2).toString('hex'),'ffd8');
   if(format==='pdf')assert.equal(bytes.subarray(0,8).toString(),'%PDF-1.4');
   record('Exportação '+format.toUpperCase(),`${bytes.length} bytes`);
  }
  await editor.bringToFront();await editor.locator('#copy').click();
  await until(async()=>/copiada/.test(await editor.locator('#toast').innerText()));
  record('Área de transferência','ClipboardItem PNG aceito pelo navegador');
  await editor.screenshot({path:path.join(artifacts,'editor-editado.png')});
  await editor.close();
  await worker.evaluate(id=>chrome.windows.remove(id),focusWindow.id);
  await page.bringToFront();await startCapture('visible');editor=await finishCapture();assert.deepEqual(await dims(editor),{w:1250,h:900});record('Área visível','1250 × 900');await editor.close();
  await page.bringToFront();await startCapture('region');
  await until(()=>page.locator('div').evaluateAll(nodes=>nodes.some(n=>n.style.zIndex==='2147483647')));
  await page.mouse.move(50,100);await page.mouse.down();await page.mouse.move(350,300,{steps:10});await page.mouse.up();
  editor=await finishCapture();assert.deepEqual(await dims(editor),{w:375,h:250});assert.deepEqual(await editor.evaluate(async()=>{
   const {getJob,transact}=await import('./db.js'),id=new URL(location.href).searchParams.get('id');
   const records=await transact('tiles','readonly',s=>s.getAll(IDBKeyRange.bound([id],[id,[]])));
   const sizes=[];
   for(const record of records) {
    const bmp=await createImageBitmap(record.blob);sizes.push([record.index,bmp.width,bmp.height]);bmp.close();
   }
   return [(await getJob(id)).url,sizes];
  }),['127.0.0.1',[['part-0',375,250],['thumb',320,200]]]);
  record('Seleção de região','Somente o recorte de 375 × 250 e sua miniatura foram persistidos');await editor.close();
  await page.goto(url+'/wide');await page.evaluate(()=>scrollTo({left:145,top:279,behavior:'instant'}));await startCapture('full');editor=await finishCapture();assert.deepEqual(await dims(editor),{w:2250,h:5000});const restored=await page.evaluate(()=>({x:scrollX,y:scrollY}));assert.ok(Math.abs(restored.x-145)<1 && Math.abs(restored.y-279)<1);record('Rolagem horizontal e vertical','2250 × 5000, posição horizontal/vertical restaurada');await editor.close();
  await page.goto(url);await page.evaluate(()=>scrollTo({top:333,behavior:'instant'}));
  const popup=await startCapture('full');
  await until(async()=>{const s=await getStatus();return s?.progress>0 && s.state==='capturing';});
  await popupEval(popup.sessionId,"document.querySelector('#cancel').click()");
  const cancelled=await until(async()=>{const s=await getStatus();return s?.state==='error' && s;});assert.match(cancelled.text,/cancelada/);await assertClean(cancelled.id);
  await until(()=>page.evaluate(()=>Math.abs(scrollY-333)<1));
  record('Cancelamento','Sem captura parcial, posição original restaurada');
  await startCapture('region');
  await until(()=>page.locator('div').evaluateAll(nodes=>nodes.some(n=>n.style.zIndex==='2147483647')));
  await page.keyboard.press('Escape');
  await until(async()=>{const s=await getStatus();return s?.state==='error' && /cancelada/.test(s.text);});
  assert.equal(await page.locator('div').evaluateAll(nodes=>nodes.filter(n=>n.style.zIndex==='2147483647').length),0);
  record('Escape na seleção','Overlay removido, captura cancelada');
  const fullPopup=await startCapture('full');
  await until(async()=>{const s=await getStatus();return s?.state==='capturing' && s.progress>0;});
  await cdp.send('Target.closeTarget',{targetId:fullPopup.targetId}).catch(()=>{});await page.keyboard.press('Escape');
  await until(async()=>{const s=await getStatus();return s?.state==='error' && /cancelada/.test(s.text);});
  assert.ok(Math.abs(await page.evaluate(()=>scrollY)-333)<1);
  record('Escape durante rolagem','Cancelamento comunicado ao service worker e posição restaurada');
  await page.goto('chrome://extensions/');const protectedPopup=await openPopup();
  await until(()=>popupEval(protectedPopup.sessionId,"document.querySelector('#status').textContent.includes('protege esta página')"));
  record('Página interna protegida','Mensagem em português, sem tentar contornar a proteção');
  await cdp.send('Target.closeTarget',{targetId:protectedPopup.targetId}).catch(()=>{});
  for(const kind of ['sticky','deep','toggle','insert','delayed','visible-child']) {
   await page.goto(url+'/headers/'+kind);await page.bringToFront();
   const original=await page.locator('#test-header').evaluate(el=>el.style.cssText);
   await startCapture('full');const headerEditor=await finishCapture();
   const bands=await headerEditor.locator('#canvas').evaluate(c=>{
    const pixels=c.getContext('2d').getImageData(Math.floor(c.width*.9),0,1,c.height).data,ys=[];
    for(let y=0;y<c.height;y++){const p=y*4;if(Math.abs(pixels[p]-184)<=1 && Math.abs(pixels[p+1]-34)<=1 && Math.abs(pixels[p+2]-142)<=1) ys.push(y);}return ys;
   });
   assert.ok(bands.length>=79 && bands.length<=81,`${kind}: esperado um cabeçalho de 80 px; encontrados ${bands.length} px`);
   assert.ok(bands.every((y,i)=>!i || y===bands[i-1]+1),`${kind}: cabeçalho fragmentado ou repetido`);
   assert.ok(Math.abs(bands[0]-(kind==='deep'?1125:0))<=1,`${kind}: posição natural incorreta: ${bands[0]}`);
   assert.equal(await page.locator('#test-header').evaluate(el=>el.style.cssText),original,`${kind}: estilos inline restaurados`);
   if(kind==='delayed') await headerEditor.screenshot({path:path.join(artifacts,'scrollshot-header-dinamico.png')});
   record('Cabeçalho sem repetição: '+kind,`Uma única faixa de ${bands.length} px; estilos e prioridades originais restaurados`);
   await headerEditor.close();
  }
  for(const kind of ['panel','shadow','frame','lazy','reverse']) {
   await page.goto(url+'/pane/'+kind);
   const position=top=>page.evaluate(top=>{
    const frame=document.querySelector('iframe');
    const el=frame?.contentDocument.scrollingElement || document.querySelector('#host')?.shadowRoot.querySelector('main') || document.querySelector('main');
    if(top!==null) el.scrollTo({top,behavior:'instant'});
    return el.scrollTop;
   },top);
   const initial=await position(kind==='reverse'?-317:317);
   await startCapture('full');const e=await finishCapture();
   const count=kind==='lazy'?6:5;
   assert.deepEqual(await dims(e),{w:1250,h:(count*480+96)*1.25});
   for(let i=0;i<count;i++) {
    const rgb=await pixel(e,800,(48+i*480+240)*1.25);
    const color=colors[kind==='reverse'?count-1-i:i];
    assert.deepEqual(rgb.slice(0,3),[1,3,5].map(k=>parseInt(color.slice(k,k+2),16)),kind+' band '+i);
   }
   assert.deepEqual((await pixel(e,800,20)).slice(0,3),[24,40,56]);
   assert.deepEqual((await pixel(e,800,(count*480+70)*1.25)).slice(0,3),[24,40,56]);
   assert.deepEqual((await pixel(e,100,1700)).slice(0,3),[119,136,153]);
   const mismatchedRow=await e.locator('#canvas').evaluate(c=>{
    const stripe=c.getContext('2d').getImageData(260,60,1,3000).data;
    for(let y=0;y<3000;y++) if(stripe[y*4]!==((y%20)<10?16:222)) return y;
    return -1;
   });
   assert.equal(mismatchedRow,-1,kind+' linha ausente ou duplicada');
   assert.equal(await position(null),initial);
   record('Painel '+kind,'Topo, conteúdo completo, rodapé e posição original conferidos no Chromium');
   await e.close();
  }
  await page.goto(url+'/pane/stuck');await startCapture('full');
  const stuck=await until(async()=>{const s=await getStatus();return s?.state==='error' && s;});
  assert.match(stuck.text,/interrompeu a rolagem/);
  record('Rolagem bloqueada','O trabalho sinaliza a falha em vez de salvar blocos duplicados');
  await page.goto(url+'/pane/endless');await startCapture('full');editor=await finishCapture();
  assert.match(await editor.locator('#message').innerText(),/continuou crescendo/);
  const feed=await dims(editor);
  assert.equal(feed.w,1250);assert.ok(feed.h>3000 && feed.h<20000,'O feed deve parar após sucessivas extensões');
  await editor.close();record('Feed contínuo','Crescimento limitado com indicação do trecho capturado');
  await page.goto(url+'/pane/opaque');await startCapture('full');editor=await finishCapture();
  assert.match(await editor.locator('#message').innerText(),/área visível do quadro/);
  assert.deepEqual(await dims(editor),{w:1250,h:900});
  await editor.close();record('Quadro isolado','Área visível preservada com indicação no editor');
  // Settings page uses real controls and persists preferences across reloads.
  const settingsPage=await context.newPage();await settingsPage.goto(`chrome-extension://${extensionId}/options.html`);
  await settingsPage.locator('#settleDelay').selectOption('600');await settingsPage.locator('#hideFixed').uncheck();await settingsPage.locator('#restorePosition').uncheck();
  await until(async()=>{
   const v=await worker.evaluate(async()=>(await chrome.storage.local.get('captureSettings')).captureSettings);
   return v?.settleDelay===600 && v.hideFixed===false && v.restorePosition===false;
  });
  await settingsPage.reload();await until(async()=>(await settingsPage.locator('#settleDelay').inputValue())==='600');assert.equal(await settingsPage.locator('#hideFixed').isChecked(),false);
  await settingsPage.locator('#reset').click();await until(async()=>{const v=await worker.evaluate(async()=>(await chrome.storage.local.get('captureSettings')).captureSettings);return v?.settleDelay===0 && v.hideFixed && v.restorePosition;});
  await settingsPage.screenshot({path:path.join(artifacts,'opcoes.png'),fullPage:true});
  await settingsPage.setViewportSize({width:390,height:844});assert.ok(await settingsPage.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await settingsPage.screenshot({path:path.join(artifacts,'opcoes-mobile.png'),fullPage:true});
  record('Opções e responsividade','Preferências persistem; restaurar padrão funciona; sem overflow a 390 px');await settingsPage.close();
  const registered=await worker.evaluate(async()=>{
   const ids=['capture-full','capture-visible','capture-region','capture-panel','capture-history','capture-last','capture-options','capture-cancel'];
   return await Promise.all(ids.map(id=>new Promise(resolve=>chrome.contextMenus.update(id,{},()=>resolve({id,error:chrome.runtime.lastError?.message || null})))));
  });
  assert.ok(registered.every(item=>!item.error),JSON.stringify(registered));
  record('Menu de contexto do ícone','Oito entradas registradas; região e área visível verificadas pela operação compartilhada');
  // Import a tall image, exercising the split-canvas path without a 40-second scrolling fixture.
  editor=await context.newPage();await editor.goto(`chrome-extension://${extensionId}/editor.html`);
  const tall=await editor.evaluate(async()=>{const c=document.createElement('canvas');c.width=400;c.height=13000;const ctx=c.getContext('2d');ctx.fillStyle='#33aa77';ctx.fillRect(0,0,400,13000);return Array.from(new Uint8Array(await (await new Promise(r=>c.toBlob(r))).arrayBuffer()));});
  await editor.locator('#file').setInputFiles({name:'imagem-longa.png',mimeType:'image/png',buffer:Buffer.from(tall)});
  await editor.waitForFunction(()=>!document.querySelector('#canvasWrap').hidden);
  assert.equal(await editor.locator('#parts option').count(),2);await editor.locator('#parts').selectOption('1');await until(async()=>(await dims(editor)).h===1000);
  await editor.locator('#format').selectOption('pdf');const pdfEvent=editor.waitForEvent('download');await editor.locator('#export').click();await (await pdfEvent).saveAs(path.join(artifacts,'multipagina.pdf'));
  record('Imagem longa, partes e PDF multipágina','400 × 13000, duas partes, exportação de todas as partes');
  const deletedId=new URL(editor.url()).searchParams.get('id');
  await editor.locator('#delete').click();await editor.locator('#deleteDialog button[value=delete]').click();await until(()=>editor.locator('#canvasWrap').isHidden());
  assert.ok(await editor.evaluate(async id=>{
    const {getJob,getTile}=await import('./db.js');
    return !await getJob(id) && !await getTile(id,'part-0') && !await getTile(id,'part-1');
  },deletedId));
  record('Exclusão local','Imagem, partes compostas e edições removidas do IndexedDB');
  assert.deepEqual(errors,[],'Erros JavaScript');record('Execução sem erros JavaScript');
  const report={date:new Date().toISOString(),browser:context.browser().version(),manifest:'produção, sem alterações',deviceScaleFactor:1.25,results,errors};fs.writeFileSync(path.join(artifacts,'results.json'),JSON.stringify(report,null,2));
 } finally {await context.close();site.close();fs.rmSync(profile,{recursive:true,force:true});}
}
main().catch(e=>{fs.writeFileSync(path.join(artifacts,'failure.txt'),e.stack);console.error(e);site.close();process.exitCode=1});
