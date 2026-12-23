import {listJobs,updateJob,deleteJob,getTile,saveTile} from './db.js';
import {thumbnail} from './imaging.js';
import {readSettings} from './settings.js';

const $=selector=>document.querySelector(selector);
const dates=new Intl.DateTimeFormat('pt-BR',{dateStyle:'short',timeStyle:'short'});
const dayFormat=new Intl.DateTimeFormat('pt-BR',{dateStyle:'short'});
const hourFormat=new Intl.DateTimeFormat('pt-BR',{timeStyle:'short'});
const names=new Intl.Collator('pt-BR',{numeric:true,sensitivity:'base'});
const modes=Object.fromEntries(Array.from($('#mode').options,o=>[o.value,o.text]));
const channel=new BroadcastChannel('scrollshot-jobs');
const pageSize=24;
const selected=new Set();
const items=new Map();
let jobs=[],results=[],page=0,loading=0,deleting=false;
let refreshTimer,toastTimer;

function notice(text,error=false) {
  clearTimeout(toastTimer);
  $('#toast').classList.toggle('error',error);
  $('#toast').hidden=false;
  $('#toast').textContent=text;
  toastTimer=setTimeout(()=>$('#toast').hidden=true,4500);
}
function size(bytes) {
  if(!Number.isFinite(bytes)) return '';
  const unit=bytes>=1e9?3:bytes>=1e6?2:bytes>=1e3?1:0;
  return (bytes/1000**unit).toLocaleString('pt-BR',{maximumFractionDigits:1})+' '+['B','kB','MB','GB'][unit];
}
function domain(url) {
  if(!url) return '';
  try { return new URL(url.includes('://')?url:'https://'+url).hostname; }
  catch { return ''; }
}
const nameOf=job=>job.filename || job.title || 'Captura';
const searchable=text=>text.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase();
const description=(n)=>n===1?'1 captura':n+' capturas';
function usage() {
  const total=jobs.reduce((sum,job)=>sum+(job.bytes || 0),0);
  $('#usage').textContent=description(jobs.length)+' · '+size(total)+' em imagens neste navegador';
}

// Old captures have no preview. Process one visible image at a time to cap
// peak memory and never replace a newer thumbnail saved by another tab.
async function preview(id) {
  const stored=await getTile(id,'thumb');
  if(stored?.blob) return stored.blob;
  const part=await getTile(id,'part-0');
  if(!part?.blob) return;
  const bitmap=await createImageBitmap(part.blob);
  let blob;
  try { blob=await thumbnail(bitmap); }
  finally { bitmap.close(); }
  if(await saveTile({jobId:id,index:'thumb',blob},{ifMissing:true})) {
    const job=jobs.find(item=>item.id===id);
    if(job && Number.isFinite(job.bytes)) {
      job.bytes+=blob.size;
      const li=items.get(id);
      if(li) li.querySelector('.size').textContent=size(job.bytes);
      usage();
    }
    return blob;
  }
  return (await getTile(id,'thumb'))?.blob;
}
const pending=new Set();
let decoding=false;
async function showPreviews() {
  if(decoding) return;
  decoding=true;
  for(const img of pending) {
    pending.delete(img);
    if(!img.isConnected) continue;
    observer.unobserve(img.parentElement);
    try {
      const blob=await preview(img.dataset.id);
      if(!blob || !img.isConnected) continue;
      const url=URL.createObjectURL(blob);
      try {
        img.src=url;
        await img.decode();
        img.hidden=false;
      } finally { URL.revokeObjectURL(url); }
    } catch {
      // A missing or unreadable preview must not block the editor or the list.
      img.parentElement.title='Prévia indisponível. Abra a captura no editor.';
    }
  }
  decoding=false;
}
const observer=new IntersectionObserver(entries=>{
  for(const entry of entries) {
    const img=entry.target.querySelector('img');
    if(entry.isIntersecting) pending.add(img);
    else pending.delete(img);
  }
  void showPreviews();
},{rootMargin:'120px'});

function selection() {
  $('#all').disabled=!results.length;
  $('#all').checked=!!results.length && selected.size===results.length;
  $('#all').indeterminate=!!selected.size && selected.size<results.length;
  const selectLabel=$('#period').value==='0'?'Selecionar todas':'Selecionar no período';
  $('#count').textContent=selected.size?selected.size+' de '+results.length+' selecionadas':selectLabel+' ('+results.length+')';
  $('#deleteSelected').hidden=!selected.size;
  $('#deleteSelected span').textContent='Excluir ('+selected.size+')';
  for(const [id,li] of items) li.querySelector('.choose').checked=selected.has(id);
}
function createItem(id) {
  const li=$('#item').content.firstElementChild.cloneNode(true);
  li.querySelector('.open').href='editor.html?id='+encodeURIComponent(id);
  li.querySelector('.preview img').dataset.id=id;
  li.querySelector('.choose').onchange=e=>{
    if(e.target.checked) selected.add(id);
    else selected.delete(id);
    selection();
  };
  li.querySelector('.favorite').onclick=async e=>{
    const button=e.currentTarget;
    const favorite=button.getAttribute('aria-pressed')!=='true';
    button.disabled=true;
    await change(id,{favorite},'favorite');
    button.disabled=false;
  };
  li.querySelector('.rename').onclick=()=>{
    $('#newName').value=li.querySelector('strong').textContent.slice(0,150);
    $('#renameDialog').dataset.id=id;
    $('#renameDialog').showModal();
    $('#newName').select();
  };
  li.querySelector('.remove').onclick=()=>confirmDelete([id]);
  return li;
}
function updateItem(li,job,grouped) {
  const title=nameOf(job);
  const link=li.querySelector('.open');
  const dimensions=job.pixelWidth && job.pixelHeight?job.pixelWidth+' × '+job.pixelHeight+' px. ':'';
  link.title=dimensions+'Abrir no editor para editar, copiar ou exportar.';
  link.setAttribute('aria-label','Abrir no editor em nova aba, '+title);
  li.querySelector('strong').textContent=title;
  li.querySelector('strong').title=title;
  const source=[modes[job.mode],domain(job.url)].filter(Boolean).join(' · ');
  li.querySelector('.source').textContent=source;
  li.querySelector('.source').title=source;
  const badge=li.querySelector('.partial');
  const partial=job.partial || job.limited || job.finishedEarly;
  badge.hidden=!partial && !job.edited;
  badge.textContent=partial?'Parcial':'Editada';
  badge.classList.toggle('edited',!partial);
  const time=li.querySelector('time');
  time.title=dates.format(job.created);
  time.textContent=grouped?hourFormat.format(job.created):time.title;
  time.dateTime=new Date(job.created).toISOString();
  li.querySelector('.size').textContent=size(job.bytes);
  li.querySelector('.choose').setAttribute('aria-label','Selecionar '+title);
  li.querySelector('.favorite').setAttribute('aria-pressed',String(!!job.favorite));
  const actions={favorite:job.favorite?'Remover das favoritas':'Adicionar às favoritas',rename:'Renomear',remove:'Excluir'};
  for(const [action,label] of Object.entries(actions)) {
    const button=li.querySelector('.'+action);
    button.title=label;
    button.setAttribute('aria-label',label+', '+title);
  }
}
function removeItem(id) {
  const li=items.get(id);
  if(!li) return;
  observer.unobserve(li.querySelector('.preview'));
  pending.delete(li.querySelector('img'));
  li.remove();
  items.delete(id);
}
function render() {
  const totalPages=Math.ceil(results.length/pageSize);
  page=Math.max(0,Math.min(page,totalPages-1));
  const visible=results.slice(page*pageSize,(page+1)*pageSize);
  for(const id of items.keys()) {
    if(!visible.some(job=>job.id===id)) removeItem(id);
  }
  const grouped=['new','old'].includes($('#order').value);
  const now=new Date(),today=dayFormat.format(now);
  now.setDate(now.getDate()-1);
  const yesterday=dayFormat.format(now);
  const fragment=document.createDocumentFragment();
  const focused=document.activeElement;
  let list,previousDay;
  visible.forEach((job,index)=>{
    const day=grouped?dayFormat.format(job.created):'';
    if(day!==previousDay) {
      list=document.createElement('ul');
      if(grouped) {
        const heading=document.createElement('h2');
        heading.id='day-'+index;
        heading.textContent=day===today?'Hoje':day===yesterday?'Ontem':day;
        list.setAttribute('aria-labelledby',heading.id);
        fragment.append(heading);
      }
      fragment.append(list);
      previousDay=day;
    }
    const li=items.get(job.id) || createItem(job.id);
    updateItem(li,job,grouped);
    list.append(li);
    if(!items.has(job.id)) observer.observe(li.querySelector('.preview'));
    items.set(job.id,li);
  });
  $('#captures').replaceChildren(fragment);
  if($('#captures').contains(focused)) focused.focus({preventScroll:true});
  selection();
  $('#pagination').hidden=totalPages<2;
  $('#pagination span').textContent='Página '+(page+1)+' de '+totalPages;
  $('#previous').disabled=!page;
  $('#next').disabled=page+1>=totalPages;
  $('#empty').hidden=!!results.length;
  $('#empty h2').textContent=jobs.length?'Nenhuma captura encontrada':'Seu histórico está vazio';
  $('#empty p').textContent=jobs.length?'Tente outro nome ou ajuste os filtros.':'Clique no ícone do ScrollShot em um site ou abra uma imagem local no editor.';
  $('#clear').hidden=!jobs.length;
}
function filter(reset=true) {
  const query=searchable($('#query').value.trim());
  const mode=$('#mode').value;
  const favorites=$('#favorites').getAttribute('aria-pressed')==='true';
  const days=Number($('#period').value);
  const since=new Date();
  since.setHours(0,0,0,0);
  since.setDate(since.getDate()-days+1);
  results=jobs.filter(job=>
    (!mode || job.mode===mode) && (!favorites || job.favorite) &&
    (!days || job.created>=since) && (!query || job.search.includes(query)));
  const sorts={
    new:(a,b)=>b.created-a.created,
    old:(a,b)=>a.created-b.created,
    name:(a,b)=>names.compare(nameOf(a),nameOf(b)),
    size:(a,b)=>(b.bytes || 0)-(a.bytes || 0)
  };
  results.sort(sorts[$('#order').value]);
  if(reset) { page=0;selected.clear(); }
  else if(selected.size) {
    const ids=new Set(results.map(job=>job.id));
    for(const id of selected) if(!ids.has(id)) selected.delete(id);
  }
  render();
}
async function refresh() {
  if(deleting) return;
  const version=++loading;
  try {
    const [records,settings]=await Promise.all([listJobs(),readSettings()]);
    if(version!==loading) return;
    jobs=records;
    for(const job of jobs) job.search=searchable(nameOf(job)+' '+domain(job.url));
    usage();
    $('#storageNotice').hidden=settings.keepHistory!==false;
    filter(false);
  } catch {
    $('#usage').textContent='Não foi possível atualizar o histórico. Recarregue esta página para tentar de novo.';
  }
}
function scheduleRefresh() {
  clearTimeout(refreshTimer);
  if(!document.hidden && !deleting) refreshTimer=setTimeout(refresh,100);
}
async function change(id,patch,type) {
  try {
    await updateJob(id,patch);
    channel.postMessage({type,id,...patch});
  } catch { notice('Não foi possível atualizar a captura. Tente novamente.',true); }
  await refresh();
}
$('#renameDialog form').onsubmit=e=>{
  e.preventDefault();
  const dialog=$('#renameDialog');
  const filename=$('#newName').value.trim();
  if(!filename) return;
  dialog.close();
  void change(dialog.dataset.id,{filename},'renamed');
};
for(const dialog of document.querySelectorAll('dialog')) {
  dialog.querySelector('button[type=button]').onclick=()=>dialog.close();
}
function confirmDelete(ids) {
  const dialog=$('#deleteDialog');
  const one=ids.length===1;
  const job=one && jobs.find(j=>j.id===ids[0]);
  const requested=new Set(ids);
  // listJobs returns newest first. Delete that item last so the fallback for
  // "Reabrir última captura" doesn't have to rescan the history after every row.
  const oldestFirst=jobs.filter(item=>requested.has(item.id)).reverse();
  $('#deleteTitle').textContent=one?'Excluir esta captura?':'Excluir '+description(ids.length)+'?';
  const period=$('#period').selectedOptions[0];
  const context=period.value==='0'?'':' no período “'+period.text+'”';
  $('#deleteInfo').textContent=(job?'“'+nameOf(job)+'” e suas edições serão removidas. ':'As imagens selecionadas'+context+' e suas edições serão removidas, inclusive as favoritas. ')+'A exclusão é permanente e não afeta arquivos exportados.';
  dialog.querySelector('form').onsubmit=async e=>{
    e.preventDefault();
    dialog.close();
    deleting=true;
    loading++;
    $('main').inert=true;
    let failed=0;
    for(const {id} of oldestFirst) {
      try { await deleteJob(id); }
      catch { failed++; }
    }
    deleting=false;
    await refresh();
    $('main').inert=false;
    ($('#captures .open') || $('#query')).focus();
    if(failed) notice('Falha ao excluir '+description(failed)+'. Tente novamente.',true);
    else notice(one?'Captura excluída.':description(ids.length)+' excluídas.');
  };
  dialog.showModal();
}
$('#deleteSelected').onclick=()=>confirmDelete([...selected]);
$('#all').onchange=e=>{
  selected.clear();
  if(e.target.checked) for(const job of results) selected.add(job.id);
  selection();
};
$('#query').oninput=()=>filter();
for(const select of document.querySelectorAll('select')) select.onchange=()=>filter();
$('#favorites').onclick=e=>{
  const button=e.currentTarget;
  button.setAttribute('aria-pressed',String(button.getAttribute('aria-pressed')!=='true'));
  filter();
};
$('#clear').onclick=()=>{
  $('#query').value=$('#mode').value='';
  $('#period').value='0';
  $('#favorites').setAttribute('aria-pressed','false');
  filter();
};
function setView(view) {
  $('#captures').dataset.view=view;
  for(const button of document.querySelectorAll('#view button')) {
    button.setAttribute('aria-pressed',String(button.dataset.view===view));
  }
}
for(const button of document.querySelectorAll('#view button')) {
  button.onclick=()=>{
    setView(button.dataset.view);
    void chrome.storage.local.set({historyView:button.dataset.view}).catch(()=>{});
  };
}
for(const button of document.querySelectorAll('#pagination button')) {
  button.onclick=()=>{
    page+=button.id==='next'?1:-1;
    render();
    $('.controls').scrollIntoView({block:'start'});
    $('#all').focus({preventScroll:true});
  };
}
channel.onmessage=({data})=>{
  if(data.type==='redacted' || data.type==='deleted') removeItem(data.id);
  scheduleRefresh();
};
document.addEventListener('visibilitychange',scheduleRefresh);
chrome.storage.onChanged.addListener((changes,area)=>{
  if(area==='local' && (changes.captureSettings || changes.lastJob)) scheduleRefresh();
});
chrome.storage.local.get('historyView').then(({historyView})=>{
  if(historyView==='list') setView('list');
}).catch(()=>{});
void refresh();
