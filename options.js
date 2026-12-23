import {defaults,readSettings,normalizeSettings} from './settings.js';

const $=selector=>document.querySelector(selector);
const form=$('#settings-form');
const dialog=$('#retentionDialog');
let current=defaults,pending=0;
function showQuality() {
  $('#quality').value=Math.round(Number($('#jpegQuality').value)*100)+'%';
}
function display(settings) {
  current=settings;
  for(const [key,value] of Object.entries(settings)) {
    const field=form.elements.namedItem(key);
    if(field.type==='checkbox') field.checked=value;
    else field.value=String(value);
  }
  $('#openEditor').disabled=!settings.keepHistory;
  $('#temporaryNote').hidden=settings.keepHistory;
  showQuality();
}

async function save(patch) {
  pending++;
  $('#save-status').textContent='Salvando…';
  try {
    // Merge just this control with the most recent settings, including changes
    // confirmed in another options tab. Never silently re-enable retention.
    const settings=await navigator.locks.request('captureSettings',async()=>{
      const value=normalizeSettings({...await readSettings(),...patch});
      await chrome.storage.local.set({captureSettings:value});
      return value;
    });
    if(pending===1) {
      display(settings);
      $('#save-status').textContent='Preferências salvas neste navegador.';
    }
  } catch {
    if(pending===1) {
      display(current);
      $('#save-status').textContent='Não foi possível salvar. Tente novamente.';
    }
  } finally { pending--; }
}

$('#jpegQuality').oninput=showQuality;
form.onchange=({target})=>{
  const value=target.type==='checkbox'?target.checked:target.value;
  if(target.id==='retentionDays' && Number(value)) {
    dialog.dataset.days=value;
    target.value=String(current.retentionDays);
    $('#retentionMessage').textContent='Capturas com mais de '+value+' dias serão excluídas de forma permanente, inclusive as que já estão no histórico. As favoritas serão preservadas.';
    dialog.showModal();
    return;
  }
  if(target.id==='keepHistory') {
    $('#openEditor').disabled=!value;
    if(!value) $('#openEditor').checked=true;
    $('#temporaryNote').hidden=value;
  }
  void save({[target.name]:value});
};
dialog.querySelector('form').onsubmit=e=>{
  e.preventDefault();
  dialog.close();
  void save({retentionDays:dialog.dataset.days});
};
dialog.querySelector('button[type=button]').onclick=()=>dialog.close();
form.onsubmit=e=>e.preventDefault();
$('#reset').onclick=()=>{display(defaults);void save(defaults);};
$('#cleanStorage').onclick=async({currentTarget:button})=>{
  const status=$('#cleanupStatus');
  button.disabled=true;
  status.removeAttribute('data-error');
  status.textContent='Limpando arquivos temporários…';
  try {
    const result=await chrome.runtime.sendMessage({type:'cleanStorage'});
    if(!result?.ok) throw new Error(result?.error);
    status.textContent='Limpeza concluída.';
  } catch(error) {
    status.setAttribute('data-error','');
    status.textContent='Não foi possível concluir a limpeza. '+(error.message || 'Tente novamente.');
  } finally { button.disabled=false; }
};
$('#editor').onclick=async()=>{
  const {lastJob}=await chrome.storage.local.get('lastJob');
  await chrome.tabs.create({url:chrome.runtime.getURL(lastJob?'editor.html?id='+encodeURIComponent(lastJob):'editor.html')});
};
chrome.storage.onChanged.addListener((changes,area)=>{
  if(area==='local' && changes.captureSettings && !pending) {
    display(normalizeSettings(changes.captureSettings.newValue));
  }
});
readSettings().then(settings=>{
  display(settings);
  form.inert=false;
}).catch(()=>$('#save-status').textContent='Não foi possível carregar as preferências. Recarregue esta página.');
