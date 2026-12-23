import {beginJob,finishJob,getJob,getTile,saveTile,deleteJob} from './db.js';
import {canvas,toBlob,compose,drawAnnotation,render,renderInto,resolvedOps,thumbnail,layoutParts} from './imaging.js';
import {readSettings} from './settings.js';
import {decodeImage} from './image-input.js';
import {replaceRedactedPart} from './annotations.js';
import {makePDF} from './pdf.js';

const $=s=>document.querySelector(s),view=$('#canvas'),preview=$('#preview');
let job,part=0,base=null,tool='pen',gesture=null,zoom=1,busy=false,toastTimer;
let settings,saveFailed=false,pending=0,selection=null,frame=0,pan=null,fitToWidth=true;
const workspace=$('#workspace'),events=new BroadcastChannel('scrollshot-jobs');
let draft=null,textDrag=null;
const annotation=$('#annotation'),inlineText=$('#inlineText');
const history=()=>job.edits[part] ??= {ops:[],cursor:0};
function notify(text,error=false) {
  $('#message').textContent=text;$('#toast').textContent=text;$('#toast').className='toast'+(error?' error':'');$('#toast').hidden=false;
  clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('#toast').hidden=true,4500);
}
function saveState() {
  $('#saveState').toggleAttribute('data-error',saveFailed);
  $('#saveState').textContent=saveFailed?'Falha ao salvar':pending?'Salvando…':!job?'Editor local':job.ephemeral?'Temporária':'Salvo localmente';
}
async function change(id,action,fields={}) {
  const response=await chrome.runtime.sendMessage({type:'editorChange',id,action,...fields});
  if(!response || response.error) throw new Error(response?.error || 'O armazenamento não respondeu.');
  return response;
}
async function persist(action,fields={}) {
  if(saveFailed) return;
  const current=job;
  pending++;saveState();
  try {
    const {revision}=await change(current.id,action,{part,revision:current.revision,...fields});
    if(revision!==undefined) current.revision=Math.max(current.revision,revision);
    else if(action==='rename') events.postMessage({type:'renamed',id:current.id,filename:fields.filename});
  } catch(error) {
    if(current===job) {
      saveFailed=true;
      notify('Alteração não salva. '+error.message,true);
      controls();
    }
  } finally {pending--;saveState();}
}
async function flush() {
  if(job && pending) await change(job.id,'flush');
  if(saveFailed) throw new Error('Exporte suas alterações antes de recarregar o editor.');
}
function controls() {
  const h=job?history():null;
  $('#undo').disabled=!h?.cursor || busy || saveFailed;
  $('#redo').disabled=!h || h.cursor>=h.ops.length || busy || saveFailed;
  for(const id of ['copy','export','delete']) $('#'+id).disabled=!job || busy;
  for(const id of ['parts','filename','duplicate']) $('#'+id).disabled=!job || busy || saveFailed;
  if(job?.ephemeral) $('#duplicate').disabled=true;
  $('#duplicate').title=job?.ephemeral?'Ative o histórico para manter cópias':'Criar uma cópia editável';
  $('#open').disabled=busy || saveFailed;
  $('#format').disabled=busy;
  document.querySelectorAll('[data-tool]').forEach(b=>b.disabled=!job || busy || saveFailed);
}
function scale() {
  const w=Math.max(1,Math.round(view.width*zoom)),h=Math.max(1,Math.round(view.height*zoom));
  for(const c of [view,preview]) {c.style.width=w+'px';c.style.height=h+'px';}
  $('#zoom').value=Math.round(zoom*100);$('#zoomValue').textContent=Math.round(zoom*100)+'%';
  layoutText();
}
function fit() {
  if(!job) return;
  fitToWidth=true;
  const padding=2*parseFloat(getComputedStyle(workspace).paddingLeft);
  zoom=Math.min(1,Math.max(.05,(workspace.clientWidth-padding-2)/view.width));
  scale();
}
new ResizeObserver(()=>{if(fitToWidth && job && !busy) fit();}).observe(workspace);
function clearPreview() {
  cancelAnimationFrame(frame);frame=0;
  preview.getContext('2d').clearRect(0,0,view.width,view.height);
}
function repaint(omit=draft?.target) {
  if(!base) return;
  renderInto(base,history(),view,omit);
  // A bounded preview is sufficient during a gesture. Commit at full resolution.
  const factor=Math.min(1,Math.sqrt(4_000_000/(view.width*view.height)));
  const w=Math.max(1,Math.ceil(view.width*factor)),h=Math.max(1,Math.ceil(view.height*factor));
  if(preview.width!==w || preview.height!==h) {
    preview.width=w;preview.height=h;
  }
  preview.getContext('2d').setTransform(w/view.width,0,0,h/view.height,0,0);
  clearPreview();
  $('#dimensions').textContent=`${view.width.toLocaleString('pt-BR')} × ${view.height.toLocaleString('pt-BR')} px`;
  controls();scale();
}
async function selectPart(index) {
  if(busy) return;
  finishText();
  cancelGesture();
  busy=true;controls();
  try {
    const current=job;
    const image=await createImageBitmap((await getTile(job.id,job.parts[index].index)).blob);
    if(job!==current) {image.close();return;}
    base?.close();base=image;part=index;$('#parts').value=String(index);repaint();fit();
    $('#canvasWrap').hidden=false;$('#empty').hidden=true;
    let message='Tudo é processado neste navegador.';
    if(job.parts.length>1) message=`Parte ${part+1} de ${job.parts.length}. PNG/JPG e PDF exportam todas as partes.`;
    if(job.limited) message='O feed continuou crescendo. A captura inclui o trecho percorrido.';
    if(job.dynamic) message='A lista mudou durante a captura. Confira as emendas entre os trechos.';
    if(job.frameVisibleOnly) message='A captura inclui a área visível do quadro incorporado. Para percorrê-lo, abra seu conteúdo em uma aba própria.';
    if(job.partial) message='Captura parcial. O painel mudou e a imagem inclui o trecho contínuo já fotografado.';
    if(job.finishedEarly) message='Você finalizou a captura antes do fim da página.';
    $('#message').textContent=message;
  } catch(error) {
    $('#parts').value=String(part);
    throw error;
  } finally {busy=false;controls();}
}
async function activate(newJob) {
  busy=true;
  base?.close();base=null;part=0;
  view.width=view.height=preview.width=preview.height=1;
  $('#canvasWrap').hidden=true;
  job=newJob;job.edits ??= {};job.revision ??= 0;saveFailed=false;saveState();
  clearTimeout(toastTimer);$('#toast').hidden=true;
  $('#filename').value=job.filename || job.title || 'Minha captura';
  $('#source').textContent=job.url || 'Imagem local • sem envio para servidores';
  document.title=(job.title || 'Editor')+' • ScrollShot';
  $('#parts').replaceChildren(...job.parts.map((p,i)=>new Option(`${i+1} / ${job.parts.length}`,String(i))));
  $('#partsLabel').hidden=job.parts.length===1;
  try {
    await chrome.runtime.sendMessage({type:'editorReady',id:job.id,ephemeral:!!job.ephemeral});
    busy=false;
    if(job===newJob) await selectPart(0);
  } catch(error) {
    resetEditor();
    throw error;
  }
}
function commit(op) {
  const h=history();h.ops.splice(h.cursor);h.ops.push(op);h.cursor++;
  void persist('commit',{op});
  if(['crop','editText','editAnnotation'].includes(op.type)) repaint();
  else {drawAnnotation(view.getContext('2d'),op);controls();}
  if(op.type==='crop') fit();
}
function undo() {if(!job || busy || gesture || saveFailed) return;const h=history();if(h.cursor) {selection=null;h.cursor--;void persist('undo');repaint();}}
function redo() {if(!job || busy || gesture || saveFailed) return;const h=history();if(h.cursor<h.ops.length) {selection=null;h.cursor++;void persist('redo');repaint();}}
function point(e) {
  const r=view.getBoundingClientRect();
  return {x:Math.max(0,Math.min(view.width,(e.clientX-r.left)*view.width/r.width)),y:Math.max(0,Math.min(view.height,(e.clientY-r.top)*view.height/r.height))};
}
function textSize(text,size) {
  const ctx=preview.getContext('2d');
  ctx.font=`600 ${size}px system-ui, sans-serif`;
  const lines=text.split('\n');
  return {width:lines.reduce((w,line)=>Math.max(w,ctx.measureText(line).width),0),height:lines.length*size*1.3};
}
function hitText(p) {
  const ops=resolvedOps(history());
  let offset={x:0,y:0};
  for(let i=ops.length-1;i>=0;i--) {
    const op=ops[i];
    if(op.type==='crop') {offset={x:offset.x+op.x,y:offset.y+op.y};continue;}
    if(op.type!=='text' || !op.text) continue;
    const a={x:op.a.x-offset.x,y:op.a.y-offset.y};
    const size=textSize(op.text,op.fontSize),pad=3/zoom;
    if(p.x>=a.x-pad && p.y>=a.y-pad && p.x<=a.x+size.width+pad && p.y<=a.y+size.height+pad)
      return {target:i,offset,a,original:op};
  }
  return null;
}

function bounds(op,offset) {
  let x=op.a.x,y=op.a.y,right=x,bottom=y;
  if(op.type==='text') {
    const size=textSize(op.text,op.fontSize);
    right+=size.width;bottom+=size.height;
  } else if(op.type==='number') {
    x-=op.radius;y-=op.radius;right+=op.radius;bottom+=op.radius;
  } else {
    for(const p of op.points?.length>1?op.points:[op.b]) {
      x=Math.min(x,p.x);y=Math.min(y,p.y);right=Math.max(right,p.x);bottom=Math.max(bottom,p.y);
    }
  }
  return {x:x-offset.x,y:y-offset.y,w:right-x,h:bottom-y};
}
function hitAnnotation(p) {
  const ops=resolvedOps(history()),offset={x:0,y:0};
  for(let i=ops.length-1;i>=0;i--) {
    const op=ops[i];
    if(op.type==='crop') {offset.x+=op.x;offset.y+=op.y;continue;}
    if(!op.a || op.type==='text' && !op.text) continue;
    const box=bounds(op,offset),pad=6/zoom;
    if(p.x>=box.x-pad && p.x<=box.x+box.w+pad && p.y>=box.y-pad && p.y<=box.y+box.h+pad)
      return {target:i,original:op,offset,box};
  }
  return null;
}
function transformSelection(p) {
  const {a,resize}=gesture,{original,box,offset}=selection;
  const dx=p.x-a.x,dy=p.y-a.y;
  const ox=box.x+offset.x,oy=box.y+offset.y;
  const ratio=(delta,size)=>size?Math.max(.02,1+delta/size):1;
  const transform=point=>resize
    ? {x:ox+(point.x-ox)*ratio(dx,box.w),y:oy+(point.y-oy)*ratio(dy,box.h)}
    : {x:point.x+dx,y:point.y+dy};
  const result={...original,a:transform(original.a)};
  if(original.b) result.b=transform(original.b);
  if(original.points) result.points=original.points.map(transform);
  if(resize && original.type==='text') result.fontSize=Math.max(8,Math.min(300,Math.round(original.fontSize*ratio(dy,box.h))));
  if(resize && original.type==='number') result.radius=Math.max(5,Math.min(300,original.radius*ratio(dy,box.h)));
  return result;
}
function selectionBox(ctx,box) {
  const side=9/zoom;
  ctx.save();
  ctx.strokeStyle='#007f85';ctx.lineWidth=1.5/zoom;
  ctx.setLineDash([4/zoom,4/zoom]);
  ctx.strokeRect(box.x,box.y,box.w,box.h);
  ctx.fillStyle='#007f85';
  ctx.fillRect(box.x+box.w-side/2,box.y+box.h-side/2,side,side);
  ctx.restore();
}
function layoutText() {
  if(!draft) return;
  const {a,fontSize,color}=draft;
  const rect=view.getBoundingClientRect(),sx=rect.width/view.width,sy=rect.height/view.height;
  const size=textSize(annotation.value || annotation.placeholder,fontSize);
  Object.assign(inlineText.style,{left:(a.x*sx)+'px',top:(a.y*sy)+'px'});
  Object.assign(annotation.style,{font:`600 ${fontSize*sy}px/${fontSize*1.3*sy}px system-ui, sans-serif`,color,
    width:Math.max(12,Math.min((view.width-a.x)*sx,Math.max(65,size.width*sx+4)))+'px',
    height:Math.max(12,Math.min((view.height-a.y)*sy,size.height*sy+2))+'px'});
}
function openText(p,hit) {
  draft=hit || {a:p,target:-1,offset:{x:0,y:0}};
  draft.color=hit?.original.color || $('#color').value;
  draft.fontSize=hit?.original.fontSize || Math.max(8,Math.min(300,Number($('#fontSize').value)||28));
  annotation.value=hit?.original.text || '';
  $('#color').value=draft.color;$('#fontSize').value=draft.fontSize;
  inlineText.hidden=false;
  if(hit) repaint();else layoutText();
  annotation.focus({preventScroll:true});
}
function finishText(apply=true) {
  if(!draft) return;
  const {target,a,offset,color,fontSize,original}=draft;
  draft=null;textDrag=null;inlineText.hidden=true;
  const text=annotation.value;
  const anchor={x:a.x+offset.x,y:a.y+offset.y};
  const value={type:'text',a:anchor,color,fontSize,text};
  if(apply && target<0 && text.trim()) commit(value);
  else if(apply && original && (anchor.x!==original.a.x || anchor.y!==original.a.y || color!==original.color || fontSize!==original.fontSize || text!==original.text))
    commit({type:'editText',target,value});
  else if(original) repaint();
}
function positionText(x,y) {
  const size=textSize(annotation.value || annotation.placeholder,draft.fontSize);
  draft.a={x:Math.max(0,Math.min(x,Math.max(0,view.width-size.width))),y:Math.max(0,Math.min(y,Math.max(0,view.height-size.height)))};
  layoutText();
}
function startTextDrag(e) {
  const p=point(e);
  textDrag={id:e.pointerId,start:p,anchor:{...draft.a},moved:false};
  e.currentTarget.setPointerCapture(e.pointerId);
}
function dragText(e) {
  if(!textDrag || e.pointerId!==textDrag.id) return;
  const p=point(e),dx=p.x-textDrag.start.x,dy=p.y-textDrag.start.y;
  if(!textDrag.moved && Math.hypot(dx,dy)*zoom<3) return;
  textDrag.moved=true;
  positionText(textDrag.anchor.x+dx,textDrag.anchor.y+dy);
}
annotation.oninput=layoutText;
$('#moveText').onpointerdown=e=>{if(e.button===0) {e.preventDefault();startTextDrag(e);}};
$('#moveText').onpointermove=dragText;
$('#moveText').onpointerup=()=>{textDrag=null;annotation.focus({preventScroll:true});};
$('#moveText').onpointercancel=()=>{if(textDrag) positionText(textDrag.anchor.x,textDrag.anchor.y);textDrag=null;};
$('#moveText').onkeydown=e=>{
  const direction={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];
  if(direction) {e.preventDefault();positionText(draft.a.x+direction[0],draft.a.y+direction[1]);}
};
$('#applyText').onclick=()=>finishText();
for(const id of ['color','fontSize']) $('#'+id).addEventListener('input',()=>{
  if(!draft) return;
  draft.color=$('#color').value;draft.fontSize=Math.max(8,Math.min(300,Number($('#fontSize').value)||28));layoutText();
});
function outsideText(e) {
  if(draft && !inlineText.contains(e.target) && !e.target.closest('label:has(#color),label:has(#fontSize),label:has(#zoom),#fit')) finishText();
}
document.addEventListener('pointerdown',outsideText,true);
document.addEventListener('focusin',outsideText);
document.addEventListener('keydown',e=>{
  if(!draft || e.isComposing) return;
  if(e.key==='Escape' || ((e.ctrlKey || e.metaKey) && e.key==='Enter')) {
    e.preventDefault();finishText(e.key!=='Escape');$('[data-tool="text"]').focus();
  }
});
function previewGesture() {
  frame=0;
  if(!gesture) return;
  const ctx=preview.getContext('2d');clearPreview();
  if(['crop','area','redact'].includes(gesture.type)) {
    const {a,b}=gesture,x=Math.min(a.x,b.x),y=Math.min(a.y,b.y),w=Math.abs(a.x-b.x),h=Math.abs(a.y-b.y);
    ctx.save();
    if(gesture.type==='redact') {
      ctx.fillStyle='#000';ctx.fillRect(x,y,w,h);
    } else {
      ctx.fillStyle='#19364a77';ctx.fillRect(0,0,view.width,view.height);ctx.clearRect(x,y,w,h);
    }
    ctx.strokeStyle='#007f85';ctx.lineWidth=2/zoom;ctx.setLineDash([6/zoom,4/zoom]);ctx.strokeRect(x,y,w,h);
    ctx.restore();
  } else if(gesture.type==='move') {
    const op=transformSelection(gesture.b);
    ctx.save();ctx.translate(-selection.offset.x,-selection.offset.y);
    drawAnnotation(ctx,op);ctx.restore();
    selectionBox(ctx,bounds(op,selection.offset));
  } else drawAnnotation(ctx,gesture);
}
view.onpointerdown=e=>{
  if(!job || busy || gesture || pan || !e.isPrimary) return;
  workspace.focus({preventScroll:true});
  if(e.button===1 || (e.button===0 && workspace.hasAttribute('data-hold'))) {
    e.preventDefault();
    pan={x:e.clientX,y:e.clientY,left:workspace.scrollLeft,top:workspace.scrollTop};
    workspace.setAttribute('data-pan','');
    view.setPointerCapture(e.pointerId);
    return;
  }
  if(e.button!==0 || saveFailed) return;
  e.preventDefault();
  const a=point(e);
  if(tool==='move') {
    clearPreview();
    selection=hitAnnotation(a);
    if(!selection) return;
    const {box}=selection;
    gesture={type:tool,a,b:a,resize:Math.hypot(box.x+box.w-a.x,box.y+box.h-a.y)<9/zoom};
    repaint(selection.target);
    view.setPointerCapture(e.pointerId);previewGesture();
    return;
  }
  if(tool==='number') {
    const label=resolvedOps(history()).reduce((max,op)=>op.type==='number'?Math.max(max,op.label):max,0)+1;
    commit({type:tool,a,color:$('#color').value,radius:Math.max(12,Number($('#stroke').value)*4),label});
    return;
  }
  if(tool==='text') {
    const hit=hitText(a);
    openText(a,hit);
    if(hit) startTextDrag(e);
    return;
  }
  gesture={type:tool,a,b:a,color:$('#color').value,width:Number($('#stroke').value),points:[a]};
  view.setPointerCapture(e.pointerId);previewGesture();
};
view.onpointermove=e=>{
  if(!e.isPrimary) return;
  if(pan) {
    workspace.scrollTo(pan.left+pan.x-e.clientX,pan.top+pan.y-e.clientY);
    return;
  }
  if(textDrag) {dragText(e);return;}
  if(!gesture) return;
  gesture.b=point(e);
  if(gesture.type==='pen' || gesture.type==='highlight') {
    const events=e.getCoalescedEvents?.();
    for(const event of events?.length?events:[e]) if(gesture.points.length<100000) gesture.points.push(point(event));
  }
  if(!frame) frame=requestAnimationFrame(previewGesture);
};
view.onpointerup=e=>{
  if(!e.isPrimary) return;
  if(pan) {pan=null;workspace.removeAttribute('data-pan');return;}
  if(textDrag) {dragText(e);const moved=textDrag.moved;textDrag=null;if(moved) finishText();return;}
  if(!gesture) return;
  const op=gesture;op.b=point(e);
  clearPreview();
  if(op.type==='move') {
    const value=transformSelection(op.b);
    gesture=null;
    if(Math.hypot(op.a.x-op.b.x,op.a.y-op.b.y)>1/zoom) {
      commit({type:'editAnnotation',target:selection.target,value});
      selection.original=value;selection.box=bounds(value,selection.offset);
    } else repaint();
    selectionBox(preview.getContext('2d'),selection.box);
    return;
  }
  gesture=null;
  if(['crop','redact','area'].includes(op.type)) {
    const x=Math.floor(Math.min(op.a.x,op.b.x)),y=Math.floor(Math.min(op.a.y,op.b.y));
    const w=Math.min(view.width-x,Math.round(Math.abs(op.b.x-op.a.x))),h=Math.min(view.height-y,Math.round(Math.abs(op.b.y-op.a.y)));
    if(op.type==='redact') {
      const right=Math.ceil(Math.max(op.a.x,op.b.x)),bottom=Math.ceil(Math.max(op.a.y,op.b.y));
      if(right>x && bottom>y) confirmRedaction({x,y,w:right-x,h:bottom-y});
    } else if(w>=2 && h>=2) {
      if(op.type==='area') void exportImage({x,y,w,h});
      else {commit({type:'crop',x,y,w,h});notify('Recorte aplicado. Ctrl+Z para desfazer.');}
    }
  } else commit(op);
};
function cancelGesture() {
  if(textDrag) finishText(false);
  if(gesture?.type==='move') repaint();
  gesture=null;pan=null;selection=null;
  workspace.removeAttribute('data-pan');clearPreview();
}
view.onpointercancel=cancelGesture;
const toolMessage={
  crop:'Arraste a área que deseja manter.',
  text:'Clique para escrever ou editar. Arraste o texto para movê-lo. Esc cancela.',
  move:'Arraste uma anotação ou redimensione pelo canto. Delete remove a seleção.',
  number:'Clique na imagem para numerar. Ajuste o tamanho em Traço.',
  area:'Arraste para exportar uma área no formato escolhido.',
  redact:'Arraste para cobrir uma área com preto. Confirme para tornar a alteração permanente.'
};
document.querySelectorAll('[data-tool]').forEach(b=>b.onclick=()=>{
  cancelGesture();
  tool=b.dataset.tool;
  $('#canvasWrap').toggleAttribute('data-text-tool',tool==='text');
  $('#canvasWrap').toggleAttribute('data-move',tool==='move');
  document.querySelectorAll('[data-tool]').forEach(x=>x.setAttribute('aria-pressed',String(x===b)));
  $('#message').textContent=toolMessage[tool] || 'Arraste na imagem para desenhar.';
});
for(const b of document.querySelectorAll('[data-tool]')) b.setAttribute('aria-label',b.querySelector('small').textContent);
$('#undo').onclick=undo;$('#redo').onclick=redo;
document.addEventListener('keydown',e=>{
  if(['INPUT','TEXTAREA','SELECT'].includes(e.target.tagName) || document.querySelector('dialog[open]')) return;
  if((e.ctrlKey || e.metaKey) && e.key.toLowerCase()==='z') {e.preventDefault();e.shiftKey?redo():undo();}
  if((e.ctrlKey || e.metaKey) && e.key.toLowerCase()==='y') {e.preventDefault();redo();}
  if(e.key==='Escape' && (gesture || selection || pan)) cancelGesture();
  if(e.code==='Space' && !e.ctrlKey && !e.metaKey && !e.target.closest('button,a')) {
    e.preventDefault();workspace.setAttribute('data-hold','');
  }
  if((e.key==='Delete' || e.key==='Backspace') && selection && !gesture && !busy && !saveFailed) {
    e.preventDefault();
    commit({type:'editAnnotation',target:selection.target,value:{type:'removed'}});
    selection=null;
  }
});
document.addEventListener('keyup',e=>{if(e.code==='Space') workspace.removeAttribute('data-hold');});
window.addEventListener('blur',()=>workspace.removeAttribute('data-hold'));
workspace.addEventListener('wheel',e=>{
  if(!job || !(e.ctrlKey || e.metaKey)) return;
  e.preventDefault();
  const p=point(e);
  fitToWidth=false;
  zoom=Math.max(.05,Math.min(2,zoom*(e.deltaY>0?1/1.1:1.1)));
  scale();
  const rect=view.getBoundingClientRect();
  workspace.scrollBy(rect.left+p.x*rect.width/view.width-e.clientX,rect.top+p.y*rect.height/view.height-e.clientY);
},{passive:false});
$('#zoom').oninput=e=>{fitToWidth=false;zoom=Number(e.target.value)/100;scale();};$('#fit').onclick=fit;
$('#parts').onchange=e=>selectPart(Number(e.target.value)).catch(e=>notify(e.message,true));
$('#filename').onchange=()=>{
  if(job) {
    job.filename=$('#filename').value.trim().slice(0,150) || 'Captura';
    $('#filename').value=job.filename;void persist('rename',{filename:job.filename});
  }
};
function fileName() {return ($('#filename').value || 'Captura').replace(/[<>:"/\\|?*\x00-\x1f]/g,'-').replace(/[. ]+$/,'').slice(0,130) || 'Captura';}
function download(blob,name) {
  const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),60000);
}
async function renderPart(i,area,format) {
  if(area) {
    const c=canvas(area.w,area.h);
    c.getContext('2d').drawImage(view,area.x,area.y,area.w,area.h,0,0,area.w,area.h);
    return c;
  }
  if(i===part && format!=='jpg') return view;
  if(i===part) return render(base,history());
  const image=await createImageBitmap((await getTile(job.id,job.parts[i].index)).blob);
  if(format==='pdf' && !job.edits[i]?.cursor) return image;
  try {return render(image,job.edits[i] || {ops:[],cursor:0});}
  finally {image.close();}
}
async function exportImage(area) {
  if(!job || busy || gesture) return;
  finishText();
  const source=job,format=$('#format').value;
  const count=area?1:source.parts.length;
  const next=i=>renderPart(i,area,format);
  const name=fileName()+(area?'-area':'');
  busy=true;controls();
  try {
    settings=await readSettings();
    if(format==='pdf') {
      const pdf=await makePDF(count,next,n=>$('#message').textContent='Gerando PDF, página '+n+'…',settings);
      if(job===source) download(pdf,name+'.pdf');
    } else for(let i=0;i<count;i++) {
      if(job!==source) return;
      $('#message').textContent='Exportando '+(i+1)+' de '+count+'…';
      const filename=name+(count>1?'-'+String(i+1).padStart(2,'0'):'')+'.'+format;
      // Captured and imported parts are stored as PNG. Reuse unchanged parts
      // without decoding and re-encoding every page of a long screenshot.
      if(!area && format==='png' && !source.edits[i]?.cursor) {
        const tile=await getTile(source.id,source.parts[i].index);
        if(tile?.blob.type==='image/png') {
          if(job===source) download(tile.blob,filename);
          continue;
        }
      }
      const image=await next(i);
      try {
        if(format==='jpg') {
          const ctx=image.getContext('2d');
          ctx.save();ctx.globalCompositeOperation='destination-over';ctx.fillStyle='white';
          ctx.fillRect(0,0,image.width,image.height);ctx.restore();
        }
        const blob=await toBlob(image,format==='jpg'?'image/jpeg':'image/png',settings.jpegQuality);
        if(job===source) download(blob,filename);
      } finally {if(image!==view) image.width=image.height=1;}
    }
    if(job===source) notify(count>1 && format!=='pdf'?'Arquivos enviados ao Chrome. Autorize vários downloads se solicitado.':'Arquivo pronto. Confira os downloads do Chrome.');
  } catch(e) {notify('Falha ao exportar. '+e.message,true);}
  finally {busy=false;controls();}
}
$('#export').onclick=()=>void exportImage();
$('#copy').onclick=async()=>{
  if(!job || busy || gesture) return;
  finishText();
  try {
    // Pass a Promise to ClipboardItem immediately to preserve the click activation.
    const blob=toBlob(view);
    await navigator.clipboard.write([new ClipboardItem({'image/png':blob})]);
    notify('Imagem copiada'+(job.parts.length>1?' (parte atual).':'.'));
  } catch(e) {notify('Não foi possível copiar. Mantenha o editor em foco e tente novamente. '+e.message,true);}
};

async function importParts(data,file) {
  const image=await decodeImage(file);
  try {
    data.parts=layoutParts(image.width,image.height);
    for(const p of data.parts) {
      const c=canvas(p.width,p.height);
      try {
        c.getContext('2d').drawImage(image,p.left,p.top,p.width,p.height,0,0,p.width,p.height);
        await saveTile({jobId:data.id,index:p.index,blob:await toBlob(c)});
        if(p.index==='part-0') await saveTile({jobId:data.id,index:'thumb',blob:await thumbnail(c)});
      } finally {c.width=c.height=1;}
    }
  } finally {image.close();}
}

async function duplicateParts(data,original) {
  data.parts=structuredClone(original.parts);
  data.edits=structuredClone(original.edits);
  for(const p of [...data.parts,{index:'thumb'}]) {
    const tile=await getTile(original.id,p.index);
    if(!tile && p.index==='thumb') continue;
    await saveTile({jobId:data.id,index:p.index,blob:tile.blob});
  }
  const source=await getJob(original.id);
  if(!source || (source.revision ?? 0)!==original.revision) throw new Error('A captura mudou em outra aba. Recarregue para duplicar.');
}

async function createImage(file,original=null) {
  if(busy || gesture || (!file && !original) || document.querySelector('dialog[open]')) return;
  finishText();busy=true;controls();
  const id=crypto.randomUUID();
  try {
    await flush();
    settings=await readSettings();
    const title=original?'Cópia de '+fileName():file.name.replace(/\.[^.]+$/,'') || 'Imagem';
    const data={id,title:title.slice(0,150),created:Date.now(),mode:'import',count:0,parts:[],edits:{},ephemeral:!settings.keepHistory};
    $('#message').textContent='Preparando imagem…';
    await navigator.locks.request('job:'+id,async()=>{
      await beginJob(data);
      try {
        await chrome.runtime.sendMessage({type:'beginImport',id});
        if(original) await duplicateParts(data,original);
        else await importParts(data,file);
        await finishJob(data);
      } catch(error) {
        await deleteJob(id).catch(()=>{});
        await chrome.runtime.sendMessage({type:'abortImport',id}).catch(()=>{});
        throw error;
      }
      window.history.replaceState(null,'','editor.html?id='+id);
      busy=false;
      await activate(data);
    });
  } catch(e) {notify('Não foi possível abrir a imagem. '+e.message,true);}
  finally {busy=false;controls();$('#file').value='';}
}
$('#duplicate').onclick=()=>void createImage(null,job);
$('#open').onclick=()=>$('#file').click();
$('#file').onchange=e=>void createImage(e.target.files[0]);
document.addEventListener('paste',e=>{
  if(e.target.closest('input,textarea') || !e.clipboardData.files.length) return;
  e.preventDefault();void createImage(e.clipboardData.files[0]);
});
document.addEventListener('dragover',e=>{
  if(!e.dataTransfer.types.includes('Files')) return;
  e.preventDefault();workspace.setAttribute('data-drop','');
});
document.addEventListener('dragleave',e=>{if(!e.relatedTarget) workspace.removeAttribute('data-drop');});
document.addEventListener('drop',e=>{
  e.preventDefault();workspace.removeAttribute('data-drop');void createImage(e.dataTransfer.files[0]);
});

function confirmRedaction(area) {
  const dialog=$('#redactDialog');
  const ctx=preview.getContext('2d');
  ctx.fillStyle='#000';ctx.fillRect(area.x,area.y,area.w,area.h);
  dialog.returnValue='';
  dialog.onclose=async()=>{
    clearPreview();
    if(dialog.returnValue!=='redact' || !job || busy) return;
    busy=true;controls();
    const source=job;
    let replacement;
    try {
      await flush();
      const ctx=view.getContext('2d');
      ctx.save();ctx.fillStyle='#000';ctx.fillRect(area.x,area.y,area.w,area.h);ctx.restore();
      const blob=await toBlob(view),thumb=part===0?await thumbnail(view):null;
      replacement=await createImageBitmap(blob);
      const updated=await replaceRedactedPart(source.id,source.revision,part,blob,view.width,view.height,thumb);
      events.postMessage({type:'redacted',id:source.id});
      if(source!==job) return;
      base.close();base=replacement;replacement=null;
      job=updated;job.edits ??= {};saveState();repaint();
      notify('Área ocultada definitivamente nesta captura.');
    } catch(e) {
      if(job===source) repaint();
      notify('Não foi possível ocultar a área. '+e.message,true);
    } finally {replacement?.close();busy=false;controls();}
  };
  dialog.showModal();
}

function resetEditor() {
  if(!job) return;
  document.querySelector('dialog[open]')?.close('cancel');
  draft=null;textDrag=null;cancelGesture();
  inlineText.hidden=true;annotation.value='';
  base?.close();base=null;job=null;saveFailed=false;
  view.width=view.height=preview.width=preview.height=1;
  window.history.replaceState(null,'','editor.html');
  $('#canvasWrap').hidden=true;$('#empty').hidden=false;$('#partsLabel').hidden=true;
  $('#dimensions').textContent='Nenhuma imagem';
  $('#filename').value='Minha captura';$('#source').textContent='Editor de imagens • 100% local';
  document.title='Editor • ScrollShot';saveState();controls();
}
$('#delete').onclick=()=>{
  $('#deleteDialog').returnValue='';
  $('#deleteDialog').showModal();
};
$('#deleteDialog').onclose=async()=>{
  if($('#deleteDialog').returnValue!=='delete' || !job || busy) return;
  busy=true;controls();
  try {
    await deleteJob(job.id);
    resetEditor();notify('Captura excluída deste navegador.');
  } catch(e) {notify(e.message,true);}
  finally {busy=false;controls();}
};
events.onmessage=({data})=>{
  if(!job || data.id!==job.id) return;
  if(data.type==='deleted') {resetEditor();notify('Captura excluída deste navegador.');}
  if(data.type==='redacted') {
    const url=location.href;
    resetEditor();
    location.replace(url);
  }
  if(data.type==='renamed' && document.activeElement!==$('#filename')) {
    job.filename=data.filename;
    $('#filename').value=data.filename;
  }
};
window.addEventListener('beforeunload',event=>{
  if(!saveFailed && (!draft || annotation.value===(draft.original?.text || ''))) return;
  event.preventDefault();
  event.returnValue=true;
});
async function init() {
  busy=true;controls();
  try {
    settings=await readSettings();
    $('#format').value=settings.defaultFormat;
    const id=new URL(location.href).searchParams.get('id');if(!id) return;
    await change(id,'flush');
    const data=await getJob(id);
    if(!data || data.state!=='ready') throw new Error('Captura não encontrada. Crie uma nova captura pelo ícone da extensão.');
    if(!data.parts?.length) {
      $('#message').textContent='Montando imagem…';
      await navigator.locks.request('job:'+id,()=>compose(data,n=>$('#message').textContent='Montando parte '+n+'…'));
    }
    busy=false;
    await activate(data);
  } finally {busy=false;controls();}
}
init().catch(e=>notify(e.message,true));
