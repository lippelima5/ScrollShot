// Small independent PDF 1.4 writer. JPEG streams are generated locally by canvas.
// No third-party runtime, network, print dialog, or external conversion service.
import {canvas,toBlob} from './imaging.js';
export async function makePDF(partCount,renderPart,onProgress=()=>{},settings={}) {
  const enc=new TextEncoder(),chunks=[],offsets=[0];let length=0;
  // Keep the JPEG blobs intact instead of copying every page into the JS heap.
  const add=data=>{const b=typeof data==='string'?enc.encode(data):data;chunks.push(b);length+=b.size ?? b.length;};
  const pageSize=settings.pdfSize==='letter'?[612,792]:[595.28,841.89];
  const [pageWidth,pageHeight]=settings.pdfLandscape?pageSize.reverse():pageSize;
  const margin=24;
  const obj=(id,body)=>{offsets[id]=length;add(`${id} 0 obj\n${body}\nendobj\n`);};
  add('%PDF-1.4\n%local-image-document\n');
  // Pages root is written last, after the number of image slices is known.
  obj(1,'<< /Type /Catalog /Pages 2 0 R >>');
  const kids=[];let next=3;
  for(let part=0;part<partCount;part++) {
    const image=await renderPart(part);
    try {
      // Prevent narrow imports from producing a separate PDF page for each pixel.
      const drawWidth=Math.min(pageWidth-margin*2,image.width*2);
      const sliceHeight=Math.max(1,Math.floor(image.width*(pageHeight-margin*2)/drawWidth));
      for(let y=0;y<image.height;y+=sliceHeight) {
        const h=Math.min(sliceHeight,image.height-y),slice=canvas(image.width,h),ctx=slice.getContext('2d');
        let jpeg;
        try {
          ctx.fillStyle='white';ctx.fillRect(0,0,slice.width,h);ctx.drawImage(image,0,y,image.width,h,0,0,image.width,h);
          jpeg=await toBlob(slice,'image/jpeg',settings.jpegQuality ?? .94);
        } finally {slice.width=slice.height=1;}
        const pageId=next++,contentId=next++,imageId=next++;kids.push(`${pageId} 0 R`);
        const drawHeight=h*drawWidth/image.width;
        obj(pageId,`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Resources << /XObject << /Im0 ${imageId} 0 R >> >> /Contents ${contentId} 0 R >>`);
        const commands=`q\n${drawWidth} 0 0 ${drawHeight} ${(pageWidth-drawWidth)/2} ${pageHeight-margin-drawHeight} cm\n/Im0 Do\nQ\n`;
        obj(contentId,`<< /Length ${enc.encode(commands).length} >>\nstream\n${commands}endstream`);
        offsets[imageId]=length;
        add(`${imageId} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${image.width} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.size} >>\nstream\n`);
        add(jpeg);add('\nendstream\nendobj\n');
        onProgress(kids.length);
      }
    } finally {
      if (image.close) image.close();
      else if (!image.isConnected) image.width=image.height=1;
    }
  }
  obj(2,`<< /Type /Pages /Count ${kids.length} /Kids [${kids.join(' ')}] >>`);
  const xref=length;add(`xref\n0 ${next}\n0000000000 65535 f \n`);
  for(let i=1;i<next;i++) add(`${String(offsets[i]).padStart(10,'0')} 00000 n \n`);
  add(`trailer\n<< /Size ${next} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(chunks,{type:'application/pdf'});
}
