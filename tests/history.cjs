// Exercise local history and settings in a fresh Chromium profile.
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const {chromium,expect}=require('@playwright/test');
const root=path.resolve(process.env.EXTENSION_DIR || path.join(__dirname,'..'));
const artifacts=path.resolve(__dirname,'../test-results');
fs.mkdirSync(artifacts,{recursive:true});

async function run() {
  const context=await chromium.launchPersistentContext('',{
    headless:true,executablePath:process.env.CHROMIUM_PATH || chromium.executablePath(),
    viewport:{width:1280,height:900},
    args:['--disable-extensions-except='+root,'--load-extension='+root]
  });
  try {
    const errors=[],downloads=[];
    const watch=p=>{
      p.on('pageerror',e=>errors.push(e.message));
      p.on('download',d=>downloads.push(d.suggestedFilename()));
    };
    context.on('page',watch);
    const worker=context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const origin='chrome-extension://'+new URL(worker.url()).host+'/';
    const page=await context.newPage();
    const el=selector=>page.locator(selector);
    const responsive=async(name,width)=>{
      await page.setViewportSize({width,height:900});
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),name);
      await page.screenshot({path:path.join(artifacts,name+'.png')});
    };
    await page.goto(origin+'history.html');
    await expect(el('#empty')).toBeVisible();
    await page.evaluate(async()=>{
      const {beginJob,saveTile,finishJob}=await import('./db.js');
      const c=document.createElement('canvas');
      c.width=640;c.height=480;
      const ctx=c.getContext('2d');
      for(let i=0;i<26;i++) {
        const created=new Date();
        created.setHours(12,0,0,0);
        created.setDate(created.getDate()-Math.floor(i/8));
        created.setMinutes(-i);
        const job={
          id:'item-'+i,mode:i===0?'panel':['full','region','visible','import'][i%4],title:'Relatório '+(i+1),
          url:'https://site'+i+'.example.org/privado',created:created.getTime(),finishedEarly:i===0,
          parts:[{index:'part-0',left:0,top:0,width:c.width,height:c.height}]
        };
        ctx.fillStyle='#fff';ctx.fillRect(0,0,640,480);
        ctx.fillStyle=['#124b65','#a95627','#00756e','#644892'][i%4];ctx.fillRect(0,0,640,194);
        ctx.fillStyle='#fff';ctx.font='500 38px sans-serif';ctx.fillText(job.title,40,120);
        ctx.fillStyle='#dde6ea';
        for(let row=0;row<7;row++) ctx.fillRect(40,230+row*30,450-(row%3)*20,12);
        const blob=await new Promise(resolve=>c.toBlob(resolve));
        await beginJob(job);
        await saveTile({jobId:job.id,index:'part-0',blob});
        await finishJob(job);
      }
    });
    await page.reload();
    await expect(el('#captures li')).toHaveCount(24);
    await expect(el('#captures img').nth(7)).toBeVisible();
    await expect(el('#captures img').last()).toBeHidden();
    await expect(el('#captures a').first()).toHaveAttribute('href','editor.html?id=item-0');
    await expect(el('#captures h2')).toHaveText(['Hoje','Ontem',/^\d{2}\/\d{2}\/\d{4}$/]);
    await expect(el('#captures .partial').first()).toHaveText('Parcial');
    await expect(page.getByRole('list',{name:'Hoje'}).locator('li')).toHaveCount(8);
    await responsive('historico',1280);
    await el('#next').click();
    await expect(el('#captures li')).toHaveCount(2);
    await el('#previous').click();
    await el('#period').selectOption('1');
    await expect(el('#captures li')).toHaveCount(8);
    await el('#all').check();
    await el('#deleteSelected').click();
    await expect(el('#deleteInfo')).toContainText('Hoje');
    await el('#deleteDialog button[type=button]').click();
    await el('#period').selectOption('0');
    await el('#order').selectOption('name');
    await expect(el('#captures h2')).toHaveCount(0);
    await el('#order').selectOption('old');
    await expect(el('#captures strong').first()).toHaveText('Relatório 26');
    await expect(el('#captures h2').last()).toHaveText('Hoje');
    await el('#mode').selectOption('panel');
    await expect(el('#captures .source')).toContainText('Painel rolável');
    await el('#mode').selectOption('region');
    await expect(el('#captures li')).toHaveCount(7);
    await el('#query').fill('relatorio 2');
    await expect(el('#captures li')).toHaveCount(3);
    await el('#query').fill('site1.example');
    await expect(el('#captures li')).toHaveCount(1);
    await el('.favorite').click();
    await expect(el('.favorite')).toHaveAttribute('aria-pressed','true');
    await el('.rename').click();
    const renamed='Revisão <b>local</b>';
    await el('#newName').fill(renamed);
    await el('#newName').press('Enter');
    await expect(el('#captures strong')).toHaveText(renamed);
    await expect(el('#captures strong b')).toHaveCount(0);
    await el('#query').fill('');
    await el('#mode').selectOption('');
    await el('#favorites').click();
    await expect(el('#captures strong')).toHaveText(renamed);
    await el('#favorites').click();
    await el('#view [data-view=list]').click();
    await expect(el('#captures')).toHaveAttribute('data-view','list');
    await responsive('historico-lista',1280);
    await responsive('historico-lista-mobile',390);
    await responsive('historico-lista-estreita',320);
    await el('#view [data-view=grid]').click();
    await responsive('historico-grade-mobile',390);
    await el('#mode').selectOption('visible');
    await el('#all').check();
    await el('#deleteSelected').click();
    await el('#deleteDialog button[type=button]').click();
    await expect(el('#captures li')).toHaveCount(6);
    await el('#deleteSelected').click();
    await el('#deleteDialog button[type=submit]').click();
    await expect(el('#empty')).toBeVisible();
    await el('#clear').click();
    await expect(el('#captures li')).toHaveCount(20);
    await el('#favorites').click();
    await el('.remove').click();
    await el('#deleteDialog button[type=submit]').click();
    await expect(el('#empty')).toBeVisible();
    assert.ok(await page.evaluate(async()=>{
      const {getJob,getTile}=await import('./db.js');
      for(const id of ['item-1','item-2','item-22']) {
        if(await getJob(id) || await getTile(id,'part-0') || await getTile(id,'thumb')) return false;
      }
      return true;
    }));
    // A failed final write must roll back deletion of the original tiles.
    // This injects a quota error into the isolated editor origin, without filling the disk.
    const checks=await page.evaluate(async()=>{
      const {beginJob,saveTile,finishJob,getJob,getTile,deleteJob,listJobs,cleanStorage,updateJob,transact}=await import('./db.js');
      const data={id:'quota',created:Date.now(),parts:[{index:'part-0',width:1,height:1,left:0,top:0}]};
      await beginJob(data);
      for(const index of [0,'part-0']) await saveTile({jobId:data.id,index,blob:new Blob(['pending'])});
      const original=IDBObjectStore.prototype.put;
      let message='';
      try {
        IDBObjectStore.prototype.put=function(record,...args) {
          if(this.name==='jobs' && record.id==='quota') throw new DOMException('Sem espaço','QuotaExceededError');
          return original.call(this,record,...args);
        };
        await finishJob(data);
      } catch(e) {message=e.message;}
      finally {IDBObjectStore.prototype.put=original;}
      const temporary=(await getJob('quota')).state==='capturing' && !!await getTile('quota',0);
      const hidden=!(await listJobs()).some(j=>j.id==='quota');
      await deleteJob('quota');
      // Retention skips protected and active items, then expires them once unprotected.
      for(const id of ['item-23','item-24','item-25']) {
        const old=await getJob(id);
        await transact('jobs','readwrite',s=>s.put({...old,created:Date.now()-10*86400000}));
      }
      await updateJob('item-25',{favorite:true});
      await cleanStorage({retentionDays:7,expiredOnly:true,openIds:new Set(['item-23'])});
      const retained=(await listJobs()).map(j=>j.id);
      await updateJob('item-25',{favorite:false});
      await cleanStorage({retentionDays:7,expiredOnly:true});
      const expired=!(await getJob('item-25')) && !(await getTile('item-23','part-0'));
      return {message,temporary,hidden,retained,expired};
    });
    assert.match(checks.message,/espaço insuficiente/i);
    assert.ok(checks.temporary && checks.hidden && checks.expired,JSON.stringify(checks));
    assert.ok(checks.retained.includes('item-25') && checks.retained.includes('item-23') && !checks.retained.includes('item-24'));
    console.log('PASS Falha de gravação mantém atomicidade e retenção preserva favoritas e itens abertos');
    await page.goto(origin+'options.html#history');
    await page.evaluate(async()=>{
      const {beginJob,saveTile}=await import('./db.js');
      for(const id of ['abandoned','active']) {
        await beginJob({id,created:Date.now()});
        await saveTile({jobId:id,index:0,blob:new Blob(['pending'])});
      }
      await new Promise(locked=>{
        navigator.locks.request('job:active',()=>new Promise(release=>{
          window.releaseCapture=release;
          locked();
        }));
      });
    });
    await el('#cleanStorage').click();
    await expect(el('#cleanupStatus')).toHaveText('Limpeza concluída.');
    assert.ok(await page.evaluate(async()=>{
      const {getJob,getTile}=await import('./db.js');
      const valid=!await getJob('abandoned') && !await getTile('abandoned',0) &&
        await getJob('active') && await getTile('active',0) && await getJob('item-0') && await getTile('item-0','part-0');
      window.releaseCapture();
      return !!valid;
    }));
    await el('#cleanStorage').click();
    await expect.poll(()=>page.evaluate(async()=>{
      const {getJob,getTile}=await import('./db.js');
      return !await getJob('active') && !await getTile('active',0);
    })).toBe(true);
    await responsive('opcoes-limpeza-mobile',390);
    assert.ok(await page.evaluate(async()=>{
      const {defaults,normalizeSettings}=await import('./settings.js');
      const s=normalizeSettings({retentionDays:true,timer:[5],jpegQuality:1.2,defaultFormat:'gif',openEditor:false,keepHistory:false});
      return s.retentionDays===0 && s.timer===0 && s.jpegQuality===defaults.jpegQuality && s.defaultFormat==='png' && s.openEditor;
    }));
    await expect(el('#settleDelay')).toHaveValue('0');
    await el('#retentionDays').selectOption('7');
    await el('#retentionDialog button[type=button]').click();
    await expect(el('#retentionDays')).toHaveValue('0');
    await el('#retentionDays').selectOption('90');
    await el('#retentionDialog button[type=submit]').click();
    await el('#defaultFormat').selectOption('jpg');
    await el('#timer').selectOption('5');
    await el('#openEditor').uncheck();
    await el('#keepHistory').uncheck();
    await expect(el('#openEditor')).toBeChecked();
    await expect(el('#openEditor')).toBeDisabled();
    const saved=()=>worker.evaluate(async()=>(await chrome.storage.local.get('captureSettings')).captureSettings);
    await expect.poll(saved).toMatchObject({timer:5,defaultFormat:'jpg',retentionDays:90,keepHistory:false,openEditor:true});
    await page.reload();
    await expect(el('#timer')).toHaveValue('5');
    await expect(el('#openEditor')).toBeDisabled();
    await el('#reset').click();
    await expect.poll(saved).toMatchObject({keepHistory:true,timer:0,retentionDays:0,saveSource:false,defaultFormat:'png'});
    await page.evaluate(()=>window.scrollTo(0,0));
    await responsive('opcoes-historico',1280);
    await responsive('opcoes-historico-mobile',390);
    await responsive('opcoes-historico-estreitas',320);
    assert.deepEqual(downloads,[]);
    assert.deepEqual(errors,[]);
    console.log('PASS Histórico local, miniaturas, filtros, ações, exclusões e preferências sem downloads.');
  } finally { await context.close(); }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
