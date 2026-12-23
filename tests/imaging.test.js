import {test} from 'node:test';
import assert from 'node:assert/strict';
import {groupSlices,layoutParts,resolvedOps} from '../imaging.js';

test('a divisão cobre todos os pixels, com limites de área e ordem por coluna',()=>{
  const parts=layoutParts(13234,17250);
  assert.equal(parts.reduce((sum,p)=>sum+p.width*p.height,0),13234*17250);
  assert.ok(parts.every(p=>p.width*p.height<=48000000 && p.height<=12000 && p.width<=12000));
  assert.deepEqual(parts.map(p=>[p.left,p.top]),[[0,0],[0,4000],[0,8000],[0,12000],[0,16000],[12000,0],[12000,12000]]);
  for(const n of [0,NaN,-1,Infinity,1.5]) assert.throws(()=>layoutParts(n,1));
});
for(const scale of [1,1.1,1.25,1.5,1.75,2]) {
  test('emendas e última linha inteiras em escala '+scale,()=>{
    const w=1001,h=793,count=32;
    const job={viewWidth:w,viewHeight:h,count,positions:Array.from({length:count},(_,i)=>({x:0,y:i*h}))};
    const parts=layoutParts(Math.round(w*scale),Math.round(h*count*scale));
    const groups=groupSlices(job,parts,scale,scale);
    for(const part of parts) {
      let line=0;
      for(const {args} of groups.get(part).reverse()) {
        assert.equal(Math.max(0,args[5]),line);
        line=Math.min(part.height,args[5]+args[7]);
      }
      assert.equal(line,part.height);
    }
  });
}
test('operações posteriores ao cursor não reaparecem antes do refazer',()=>{
  const original={type:'rect'},updated={type:'removed'};
  const ops=[original,{type:'editAnnotation',target:0,value:updated}];
  assert.equal(resolvedOps({ops,cursor:1})[0],original);
  assert.equal(resolvedOps({ops,cursor:2})[0],updated);
  assert.equal(ops[0],original);
});
