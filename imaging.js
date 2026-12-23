import {getTile,saveTile,finishJob} from './db.js';
export function canvas(w,h) {
  if(!Number.isSafeInteger(w) || !Number.isSafeInteger(h) || w<=0 || h<=0 || w>12000 || h>12000 || w*h>48000000)
    throw new Error('Dimensões da imagem fora do limite por parte.');
  const c=typeof document==='undefined'?new OffscreenCanvas(w,h):document.createElement('canvas');
  if(c.width!==w) c.width=w;
  if(c.height!==h) c.height=h;
  // The worker reads every composition back for PNG encoding. Avoid a GPU
  // backing surface and its extra readback copy for these large canvases.
  if(!c.getContext('2d',{willReadFrequently:typeof document==='undefined'})) throw new Error('Não foi possível criar a imagem. Memória insuficiente.');
  return c;
}
export function toBlob(c,type='image/png',quality=.94) {
  if(c.convertToBlob) return c.convertToBlob({type,quality});
  return new Promise((resolve,reject)=>c.toBlob(b=>b?resolve(b):reject(new Error('Imagem grande demais para a memória disponível.')),type,quality));
}
// Keep the surrounding app chrome once. Only the pane's client rectangle
// moves between shots; its footer and right edge follow the expanded pane.
function tileSlices(job,tile) {
  const {viewWidth:w,viewHeight:h}=job;
  const c=job.clip || {x:0,y:0,width:w,height:h};
  const source=tile.clip || c;
  const top=tile.trimTop || 0,bottomTrim=tile.trimBottom || 0;
  const slices=[[source.x,source.y+top,source.width,source.height-top-bottomTrim,c.x+tile.x,c.y+tile.y+top]];
  if(tile.index===0 && job.clip) {
    const right=c.x+c.width,bottom=c.y+c.height;
    const extraX=job.width-w,extraY=job.height-h;
    for(const [x,width,dx] of [[0,c.x,0],[c.x,c.width,c.x],[right,w-right,right+extraX]]) {
      slices.push([x,0,width,c.y,dx,0],[x,bottom,width,h-bottom,dx,bottom+extraY]);
    }
    slices.push([0,c.y,c.x,c.height,0,c.y],[right,c.y,w-right,c.height,right+extraX,c.y]);
  }
  return slices.filter(s=>s[2]>0 && s[3]>0);
}
export async function thumbnail(source) {
  const w=Math.min(source.width,320),h=Math.min(200,Math.max(1,Math.round(source.height*w/source.width)));
  const c=canvas(w,h);
  try {
    const ctx=c.getContext('2d');
    ctx.imageSmoothingQuality='high';
    ctx.drawImage(source,0,0,w,Math.round(source.height*w/source.width));
    return await toBlob(c,'image/webp',.8);
  } finally {c.width=c.height=1;}
}

export function layoutParts(width,height) {
  if(![width,height].every(n=>Number.isSafeInteger(n) && n>0) || width*height>48000000*2048)
    throw new Error('Área de captura inválida ou grande demais.');
  const parts=[];
  for(let left=0;left<width;left+=12000) {
    const w=Math.min(12000,width-left),stride=Math.min(12000,Math.floor(48000000/w));
    for(let top=0;top<height;top+=stride) {
      parts.push({index:'part-'+parts.length,width:w,height:Math.min(stride,height-top),left,top});
    }
  }
  return parts;
}

// Partition once in device pixels. Round the absolute edges before subtraction
// so both sides of every seam use exactly the same boundary, including at 125%.
export function groupSlices(job,parts,sx,sy) {
  const columns=[];
  for(const p of parts) (columns[p.left/12000]??=[]).push(p);
  const groups=new Map(parts.map(p=>[p,[]]));
  const r=job.region || {x:0,y:0};
  for(let i=job.count-1;i>=0;i--) {
    const t=job.positions[i];
    for(const [x,y,sw,sh,tx,ty] of tileSlices(job,{...t,index:i})) {
      const dx=Math.round((tx-r.x)*sx),dy=Math.round((ty-r.y)*sy);
      const endX=Math.round((tx+sw-r.x)*sx),endY=Math.round((ty+sh-r.y)*sy);
      const px=Math.round(x*sx),py=Math.round(y*sy);
      if(endX<=dx || endY<=dy) continue;
      for(let col=Math.max(0,Math.floor(dx/12000));col<columns.length && col*12000<endX;col++) {
        const rows=columns[col],stride=rows[0].height;
        for(let row=Math.max(0,Math.floor(dy/stride));row<rows.length && rows[row].top<endY;row++) {
          const part=rows[row];
          groups.get(part).push({i,args:[px,py,Math.round((x+sw)*sx)-px,Math.round((y+sh)*sy)-py,
            dx-part.left,dy-part.top,endX-dx,endY-dy]});
        }
      }
    }
  }
  return groups;
}

function backdrop(job,ctx,p,sx,sy) {
  ctx.fillStyle='white';ctx.fillRect(0,0,p.width,p.height);
  if(!job.surround) return;
  const c=job.clip,right=job.viewWidth-c.x-c.width,bottom=job.viewHeight-c.y-c.height;
  ctx.save();ctx.translate(-p.left,-p.top);ctx.scale(sx,sy);
  ctx.fillStyle=job.surround.left;ctx.fillRect(0,0,c.x,job.height);
  ctx.fillStyle=job.surround.right;ctx.fillRect(job.width-right,0,right,job.height);
  ctx.fillStyle=job.surround.top;ctx.fillRect(0,0,job.width,c.y);
  ctx.fillStyle=job.surround.bottom;ctx.fillRect(0,job.height-bottom,job.width,bottom);
  ctx.restore();
}

// For visible and region modes, the source screenshot exists only in memory.
// Only the final (cropped) parts and their small preview ever reach IndexedDB.
export async function compose(job,onProgress=()=>{},check=()=>{},sourceBlob) {
  if(job.parts?.length) return;
  const first=sourceBlob?{blob:sourceBlob,x:0,y:0}:await getTile(job.id,0);
  if(!first?.blob) throw new Error('Não foi possível ler a primeira foto.');
  if(!job.positions) {
    job.positions=[];
    for(let i=0;i<job.count;i++) {
      const {blob,...pos}=i===0?first:await getTile(job.id,i);
      job.positions.push(pos);
    }
  }
  const initial=await createImageBitmap(first.blob);
  let image,previous=-1;
  try {
    const sx=initial.width/job.viewWidth,sy=initial.height/job.viewHeight;
    const r=job.region || job;
    const width=Math.round(r.width*sx),height=Math.round(r.height*sy);
    const parts=layoutParts(width,height),groups=groupSlices(job,parts,sx,sy);
    for(const [n,p] of parts.entries()) {
      check();
      const out=canvas(p.width,p.height),ctx=out.getContext('2d');
      try {
        backdrop(job,ctx,p,sx,sy);
        for(const {i,args} of groups.get(p)) {
          check();
          if(i!==previous) {
            if(image && image!==initial) image.close();
            image=i===0?initial:await createImageBitmap((await getTile(job.id,i)).blob);
            previous=i;
          }
          ctx.drawImage(image,...args);
        }
        const blob=await toBlob(out);
        check();
        await saveTile({jobId:job.id,index:p.index,blob});
        if(n===0) await saveTile({jobId:job.id,index:'thumb',blob:await thumbnail(out)});
        await onProgress(n+1,parts.length);
      } finally {out.width=out.height=1;}
    }
    Object.assign(job,{parts,pixelWidth:width,pixelHeight:height});
    await finishJob(job,check);
  } finally {
    if(image && image!==initial) image.close();
    initial.close();
  }
}
export function drawAnnotation(ctx,op) {
  const {a,b,color,width,type}=op;
  ctx.save();ctx.strokeStyle=color;ctx.fillStyle=color;ctx.lineWidth=width;ctx.lineCap='round';ctx.lineJoin='round';
  if(type==='pen' || type==='highlight') {
    if(type==='highlight') {ctx.globalAlpha=.3;ctx.lineWidth=width*5;ctx.lineCap='butt';}
    ctx.beginPath();ctx.moveTo(op.points[0].x,op.points[0].y);
    for(let i=1;i<op.points.length;i++) ctx.lineTo(op.points[i].x,op.points[i].y);
    if(op.points.length===1) ctx.lineTo(op.points[0].x+.1,op.points[0].y);
    ctx.stroke();
  } else if(type==='number') {
    ctx.beginPath();ctx.arc(a.x,a.y,op.radius,0,2*Math.PI);ctx.fill();
    ctx.font=`bold ${op.radius}px system-ui`;ctx.textAlign='center';ctx.textBaseline='middle';
    ctx.fillStyle='white';ctx.fillText(String(op.label),a.x,a.y,op.radius*1.8);
  } else if(type==='text') {
    ctx.font=`600 ${op.fontSize}px system-ui, sans-serif`;ctx.textBaseline='top';
    op.text.split('\n').forEach((line,i)=>ctx.fillText(line,a.x,a.y+i*op.fontSize*1.3));
  } else if(type==='rect') {ctx.strokeRect(a.x,a.y,b.x-a.x,b.y-a.y);}
  else if(type==='ellipse') {ctx.beginPath();ctx.ellipse((a.x+b.x)/2,(a.y+b.y)/2,Math.abs(b.x-a.x)/2,Math.abs(b.y-a.y)/2,0,0,Math.PI*2);ctx.stroke();}
  else if(type==='arrow') {
    const angle=Math.atan2(b.y-a.y,b.x-a.x),size=Math.max(14,width*4);
    ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);ctx.stroke();
    ctx.beginPath();ctx.moveTo(b.x,b.y);ctx.lineTo(b.x-size*Math.cos(angle-.45),b.y-size*Math.sin(angle-.45));ctx.lineTo(b.x-size*Math.cos(angle+.45),b.y-size*Math.sin(angle+.45));ctx.closePath();ctx.fill();
  }
  ctx.restore();
}
export function resolvedOps(history) {
  const ops=history.ops.slice(0,history.cursor);
  for(const op of ops) {
    if(op.type==='editText' || op.type==='editAnnotation') ops[op.target]=op.value;
  }
  return ops;
}
// Render directly into the final crop. Earlier operations use their original
// coordinate systems. No full-size intermediate canvas per undo or crop.
export function renderInto(base,history,out,omitText=-1) {
  const ops=resolvedOps(history);
  let width=base.width,height=base.height,x=0,y=0;
  for(const op of ops) if(op.type==='crop') {
    x+=op.x;y+=op.y;width=op.w;height=op.h;
  }
  if(out.width!==width) out.width=width;
  if(out.height!==height) out.height=height;
  const ctx=out.getContext('2d');
  ctx.clearRect(0,0,width,height);
  ctx.drawImage(base,-x,-y);
  for(const [index,op] of ops.entries()) {
    if(op.type==='crop') {x-=op.x;y-=op.y;continue;}
    if(index===omitText || ['editText','editAnnotation','removed'].includes(op.type)) continue;
    ctx.save();ctx.translate(-x,-y);
    drawAnnotation(ctx,op);
    ctx.restore();
  }
  return out;
}
export function render(base,history,omitText=-1) {
  return renderInto(base,history,canvas(1,1),omitText);
}
