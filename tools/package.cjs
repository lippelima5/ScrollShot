const fs=require('node:fs');
const path=require('node:path');
const zlib=require('node:zlib');
const {createHash}=require('node:crypto');
const root=path.resolve(__dirname,'..');
const files=[
  'manifest.json','background.js','capture.js','content.js','db.js','settings.js',
  'editor.html','editor.js','editor-extra.css','annotations.js','image-input.js','imaging.js','pdf.js',
  'history.html','history.js','history.css','popup.html','popup.js','styles.css','capture-ui.css',
  'options.html','options.js','options-extra.css','ui-icons.svg','icons/16.png','icons/48.png','icons/128.png',
  'README.md','LICENSE'
];
const manifest=require('../manifest.json');
if(manifest.version!==require('../package.json').version || manifest.version!==require('../package-lock.json').version)
  throw new Error('Versões do pacote e manifesto divergentes.');
for(const file of files.filter(name=>/\.(html|js)$/.test(name))) {
  const source=fs.readFileSync(path.join(root,file),'utf8');
  const references=source.matchAll(/(?:from\s*|(?:src|href)=)["'](?:\.\/)?([\w./-]+\.(?:js|css|svg|html|png))/g);
  for(const [,name] of references) if(!files.includes(name)) throw new Error(file+' faz referência a um arquivo fora do ZIP: '+name);
}
function crc32(bytes){let crc=-1;for(const byte of bytes){crc^=byte;for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}return (crc^-1)>>>0;}
const local=[],central=[];let offset=0;
// Use a fixed DOS timestamp so rebuilding the same files gives the same checksum.
const date=(1<<5)|1,time=0;
for(const file of files){
 // The public card links to the repository. Ship the self-contained manual to users.
 const source=file==='README.md'?'docs/guia.md':file;
 // Match .gitattributes even when a local editor has written CRLF.
 const raw=fs.readFileSync(path.join(root,source));
 const isText=source==='LICENSE'||/\.(js|css|html|svg|json|md)$/.test(source);
 const data=isText?Buffer.from(raw.toString('utf8').replace(/\r\n/g,'\n')):raw;
 const name=Buffer.from(file),compressed=zlib.deflateRawSync(data),crc=crc32(data);
 const header=Buffer.alloc(30);header.writeUInt32LE(0x04034b50);header.writeUInt16LE(20,4);header.writeUInt16LE(0x800,6);header.writeUInt16LE(8,8);header.writeUInt16LE(time,10);header.writeUInt16LE(date,12);header.writeUInt32LE(crc,14);header.writeUInt32LE(compressed.length,18);header.writeUInt32LE(data.length,22);header.writeUInt16LE(name.length,26);
 local.push(header,name,compressed);
 const item=Buffer.alloc(46);item.writeUInt32LE(0x02014b50);item.writeUInt16LE(20,4);item.writeUInt16LE(20,6);item.writeUInt16LE(0x800,8);item.writeUInt16LE(8,10);item.writeUInt16LE(time,12);item.writeUInt16LE(date,14);item.writeUInt32LE(crc,16);item.writeUInt32LE(compressed.length,20);item.writeUInt32LE(data.length,24);item.writeUInt16LE(name.length,28);item.writeUInt32LE(offset,42);central.push(item,name);offset+=header.length+name.length+compressed.length;
}
const dir=Buffer.concat(central),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(files.length,8);end.writeUInt16LE(files.length,10);end.writeUInt32LE(dir.length,12);end.writeUInt32LE(offset,16);
fs.mkdirSync(path.join(root,'dist'),{recursive:true});const destination=path.join(root,'dist/ScrollShot.zip');const archive=Buffer.concat([...local,dir,end]);
fs.writeFileSync(destination,archive);
const checksum=createHash('sha256').update(archive).digest('hex');
fs.writeFileSync(destination+'.sha256',checksum+'  ScrollShot.zip\n');
console.log(destination+' ('+files.length+' arquivos, '+fs.statSync(destination).size+' bytes)');
