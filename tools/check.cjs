const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
let count=0;
for(const dir of ['.','tools','tests']) {
  for(const file of fs.readdirSync(dir)) {
    if(!/\.c?js$/.test(file)) continue;
    execFileSync(process.execPath,['--check',path.join(dir,file)],{stdio:'inherit'});
    count++;
  }
}
console.log(count+' arquivos JavaScript verificados.');
