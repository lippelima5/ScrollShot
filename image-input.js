// Bound the compressed file, metadata scan and decoded bitmap independently.
const MAX_BYTES = 96 * 1024 * 1024;
const MAX_HEADER = 4 * 1024 * 1024;
const MAX_PIXELS = 96_000_000;
const invalid = () => new Error('Escolha um arquivo PNG, JPEG ou WebP válido.');

function jpegSize(view) {
  let offset = 2;
  while (offset + 9 <= view.byteLength) {
    if (view.getUint8(offset++) !== 0xff) break;
    while (offset < view.byteLength && view.getUint8(offset) === 0xff) offset++;
    if (offset + 8 > view.byteLength) break;
    const marker = view.getUint8(offset++);
    if (marker === 0xda || marker === 0xd9) break;
    const length = view.getUint16(offset);
    if (length < 2 || offset + length > view.byteLength) break;
    if ([0xc0, 0xc1, 0xc2].includes(marker) && length >= 8) {
      return [view.getUint16(offset+5), view.getUint16(offset+3)];
    }
    offset += length;
  }
  throw invalid();
}

function webpSize(view, fileSize) {
  let extended;
  const u32 = offset => view.getUint32(offset, true);
  if (u32(4) + 8 !== fileSize) throw invalid();
  for (let offset = 12; offset + 18 <= view.byteLength;) {
    const kind = view.getUint32(offset);
    const length = u32(offset + 4);
    offset += 8;
    if (offset + length > fileSize) break;
    if (kind === 0x56503858) { // VP8X canvas
      if (length !== 10 || extended) break;
      if (view.getUint8(offset) & 2) throw new Error('Use uma imagem WebP sem animação.');
      extended = [(u32(offset+4) & 0xffffff)+1, (u32(offset+6) >>> 8)+1];
    }
    let dimensions;
    if (kind === 0x5650384c && length >= 5 && view.getUint8(offset) === 0x2f) { // VP8L
      const bits = u32(offset+1);
      dimensions = [(bits & 0x3fff)+1, ((bits >>> 14) & 0x3fff)+1];
    }
    if (kind === 0x56503820 && length >= 10 && (view.getUint32(offset+2) & 0xffffff) === 0x9d012a) {
      dimensions = [view.getUint16(offset+6, true) & 0x3fff, view.getUint16(offset+8, true) & 0x3fff];
    }
    if (dimensions) {
      if (extended && dimensions.some((n, i) => n !== extended[i])) throw invalid();
      return dimensions;
    }
    offset += length + (length % 2);
  }
  throw invalid();
}

export async function inspectImage(file) {
  if (file.size < 24) throw invalid();
  if (file.size > MAX_BYTES) throw new Error('A imagem ultrapassa o limite de 96 MB por arquivo.');
  const view = new DataView(await file.slice(0, MAX_HEADER).arrayBuffer());
  let mime, size;
  if (view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a &&
      view.getUint32(8) === 13 && view.getUint32(12) === 0x49484452) {
    mime = 'image/png';
    size = [view.getUint32(16), view.getUint32(20)];
  } else if (view.getUint16(0) === 0xffd8) {
    mime = 'image/jpeg';
    size = jpegSize(view);
  } else if (view.getUint32(0) === 0x52494646 && view.getUint32(8) === 0x57454250) {
    mime = 'image/webp';
    size = webpSize(view, file.size);
  } else throw invalid();
  if (file.type && file.type !== mime && file.type !== 'application/octet-stream') throw invalid();
  const [width, height] = size;
  if (!width || !height) throw invalid();
  if (width > 65535 || height > 65535 || width * height > MAX_PIXELS) {
    throw new Error('Reduza a imagem para até 96 megapixels e 65.535 pixels por lado.');
  }
  return {width, height, mime};
}

export async function decodeImage(file) {
  const {width, height, mime} = await inspectImage(file);
  const bitmap = await createImageBitmap(file.slice(0, file.size, mime)).catch(() => {throw invalid();});
  // EXIF orientation may interchange width and height.
  if (!(bitmap.width === width && bitmap.height === height) &&
      !(bitmap.width === height && bitmap.height === width)) {
    bitmap.close();
    throw invalid();
  }
  return bitmap;
}
