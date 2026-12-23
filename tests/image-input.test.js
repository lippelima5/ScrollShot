import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectImage} from '../image-input.js';

const png = Buffer.from('89504e470d0a1a0a0000000d494844520000001000000020', 'hex');
const image = (data, type) => new Blob([data], {type});

test('identifica as dimensões antes da decodificação de PNG, JPEG e WebP', async () => {
  const jpeg = Buffer.from('ffd8ffe000046162ffc20011080020001003012200021101031101ffd9', 'hex');
  const webp = Buffer.from('524946461600000057454250565038200a0000000000009d012a10002000','hex');
  const lossless = Buffer.from('5249464616000000574542505650384c0a0000002f0fc007000000000000','hex');
  for (const [data,mime] of [[png,'image/png'],[jpeg,'image/jpeg'],[webp,'image/webp'],[lossless,'image/webp']]) {
    assert.deepEqual(await inspectImage(image(data, mime)), {width:16,height:32,mime});
  }
});

test('rejeita tipos inconsistentes, cabeçalhos inválidos e arquivos muito grandes', async () => {
  await assert.rejects(inspectImage(image(png,'image/jpeg')));
  await assert.rejects(inspectImage(image('<svg xmlns="http://www.w3.org/2000/svg"/>','image/png')));
  await assert.rejects(inspectImage(image(new Uint8Array(12),'image/webp')));
  await assert.rejects(inspectImage({size:97*1024*1024}), /96 MB/);
  for (const [width, height] of [[0,3],[90000,4],[12000,9000]]) {
    const bytes = Buffer.from(png);
    bytes.writeUInt32BE(width,16);
    bytes.writeUInt32BE(height,20);
    await assert.rejects(inspectImage(image(bytes,'image/png')));
  }
});

test('rejeita cabeçalhos WebP com dimensões divergentes ou animação', async () => {
  const bytes = Buffer.from('524946462800000057454250565038580a000000000000000f00001f0000565038200a0000000000009d012a10002000','hex');
  assert.equal((await inspectImage(image(bytes,'image/webp'))).width,16);
  bytes[20] = 2;
  await assert.rejects(inspectImage(image(bytes,'image/webp')), /animação/);
  bytes[20] = 0;
  bytes[24] = 0x7f;
  await assert.rejects(inspectImage(image(bytes,'image/webp')));
});
