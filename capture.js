function alignedLength(length,dpr) {
  // Chromium may snap a half-device-pixel scroll offset differently from a
  // canvas edge. Prefer strides that are integral in both coordinate systems.
  for(let n=Math.floor(length);n>=Math.max(1,length-32);n--) {
    if(Math.abs(n*dpr-Math.round(n*dpr))<.0001) return n;
  }
  return Math.max(0,Math.floor(length));
}
// One pass. Movement, stabilization and storage are interleaved, so virtual
// lists can release a row as soon as it has been photographed.
export async function captureFull(tab,job,settings,services) {
  const {page,checkCapture,screenshot,status,saveTile,transact,shouldFinish}=services;
  const inspect=async (action,args)=>{
    checkCapture();
    return checkCapture(await page(tab.id,action,args));
  };
  if(settings.manualPanel)
    await status({state:'capturing',id:job.id,progress:0,text:'Clique no painel a capturar. Esc cancela.'});
  const initial=await inspect('prepare',{...settings,captureId:job.id});
  if(!initial.clip.width || !initial.clip.height) throw new Error('O painel selecionado não está visível.');
  const guard=(fraction,h)=>settings.hideFixed?alignedLength(h*fraction,initial.dpr):0;
  const {viewWidth,viewHeight,clip}=initial,columns=Math.ceil(initial.width/clip.width);
  const feedLimit=settings.feedLimit ?? 8;
  let info=initial,height=initial.height,longest=0,covered=0,y=0;
  let growths=0,correctedFirst=false,highWater=0;
  Object.assign(job,{viewWidth,viewHeight,clip,surround:initial.surround,frameVisibleOnly:initial.frameVisibleOnly,
    width:viewWidth+info.width-clip.width,positions:[]});

  async function photograph(x,y,allowCorrection=false) {
    let actual,redoFirst=false;
    const blob=await screenshot(tab,result=>{
      actual=checkCapture(result);
      if(actual.unavailable) return false;
      if(actual.viewWidth!==viewWidth || actual.viewHeight!==viewHeight || actual.dpr!==initial.dpr)
        throw new Error('O tamanho ou o zoom da janela mudou. Capture novamente.');
      // The app may prepend a batch while the browser's capture interval is
      // running. Use the final measurements, before consuming a screenshot.
      if(allowCorrection && actual.matched && actual.offset>1) {
        redoFirst=true;
        return false;
      }
    },{x,y});
    checkCapture();
    return {actual,blob,redoFirst};
  }

  while(covered<height-0.01) {
    if(covered && shouldFinish()) {job.finishedEarly=true;break;}
    const rowStart=job.count;
    let rowEnd=Infinity,redoFirst=false;
    for(let col=0;col<columns;col++) {
      checkCapture();
      const x=Math.min(col*clip.width,job.width-viewWidth);
      const moved=await inspect('move',{x,y,first:job.count===0,tailSize:guard(.28,info.clip.height)});
      if(moved.unavailable) {job.partial=true;break;}
      if(moved.headLimited) job.limited=true;
      const photo=await photograph(x,y,!correctedFirst && columns===1 && job.count===1);
      if(photo.redoFirst) {correctedFirst=true;redoFirst=true;break;}
      const {actual,blob}=photo;
      if(!blob) {job.partial=true;break;}

      const dest=actual.y-actual.offset;
      const available=actual.height-actual.offset;
      // Count new records only. A loader shrinking and expanding repeatedly
      // must not exhaust the feed budget or leave an infinite feed unbounded.
      if(covered && available>longest+1) growths++;
      longest=Math.max(longest,available);
      height=available;
      if(!actual.matched && covered && (Math.abs(actual.height-info.height)>1 || actual.generation!==info.generation))
        job.dynamic=true;
      const bottomGuard=guard(.28,actual.clip.height);
      const tailRoom=Math.min(bottomGuard,actual.tailRoom);
      const last=dest+actual.clip.height>=height+tailRoom-1;
      const fullBottom=dest+actual.clip.height;
      const end=last?Math.min(fullBottom+1,height):fullBottom-bottomGuard;

      if(covered && (dest>covered+1 || Math.abs(actual.x-x)>1 || actual.clip.width!==clip.width ||
        actual.width!==job.width-viewWidth+clip.width || end<=covered+.01)) {
        // Inform the worker of the lost continuity before publishing anything.
        job.partial=true;break;
      }
      if(actual.clip.width!==clip.width || Math.abs(actual.x-x)>1 || dest>covered+1 || actual.clip.height<=0)
        throw new Error('Não foi possível localizar a área inicial da captura.');
      const top=Math.max(0,-dest,Math.min(guard(.10,actual.clip.height),covered-dest));
      const position={x:actual.x,y:dest,clip:actual.clip,trimTop:top,trimBottom:Math.max(0,fullBottom-end)};
      await saveTile({jobId:job.id,index:job.count,...position,blob});
      job.positions.push(position);
      job.count++;
      highWater=Math.max(highWater,job.count);
      rowEnd=Math.min(rowEnd,end);
      info=actual;
      const progress=Math.max(job.progress || 1,Math.min(99,Math.round(100*rowEnd/Math.max(1,height))));
      job.progress=progress;
      await status({state:'capturing',id:job.id,progress,text:`Capturando bloco ${job.count}…`});
    }
    if(redoFirst) {job.count=0;job.positions.length=0;covered=0;y=0;continue;}
    if(job.partial) {job.count=rowStart;job.positions.length=rowStart;break;}
    covered=rowEnd;
    if(covered<height-.01 && (shouldFinish() || growths>=feedLimit)) {
      if(shouldFinish()) job.finishedEarly=true;
      else job.limited=true;
      break;
    }
    y=alignedLength(Math.max(0,covered-guard(.10,info.clip.height)),initial.dpr);
  }
  if(!covered) throw new Error('A área de captura desapareceu antes da primeira foto.');
  if(highWater>job.count) await transact('tiles','readwrite',s=>s.delete(IDBKeyRange.bound([job.id,job.count],[job.id,highWater-1])));
  delete job.progress;
  job.height=viewHeight+covered-clip.height;
  // Some apps hydrate earlier messages only after swapping the entire pane
  // near its end. Refresh only the first affected tiles, never the whole page.
  if(!info.hasOpeningChanges || columns!==1 || initial.windowed || job.partial || job.limited || job.finishedEarly || info.offset) return;
  const changed=await inspect('openingChanges');
  if(!changed.length) return;
  for(let index=0;index<3;index++) {
    const position=job.positions[index];
    if(!position || shouldFinish()) break;
    const start=position.y+position.trimTop,end=position.y+position.clip.height-position.trimBottom;
    if(!changed.some(range=>range.top<end && range.bottom>start)) continue;
    const {x,y}=position;
    const moved=await inspect('move',{x,y,first:index===0,repair:true});
    if(moved.unavailable) {job.dynamic=true;break;}
    const {actual,blob}=await photograph(x,y);
    if(!blob || Math.abs(actual.y-y)>1 || actual.height!==info.height || actual.clip.width!==clip.width ||
      actual.clip.height!==position.clip.height || actual.clip.x!==position.clip.x || actual.clip.y!==position.clip.y) {
      job.dynamic=true;
      break;
    }
    await saveTile({jobId:job.id,index,...position,blob});
  }
}
