const $=s=>document.querySelector(s);
$('#version').textContent='v'+chrome.runtime.getManifest().version;
let currentId;
function show(value) {
  if(!value || (currentId && value.id && value.id!==currentId)) return;
  const state=value.state, busy=state==='capturing';
  document.body.dataset.state=state;
  $('#heading').textContent=state==='error'?'Não foi possível capturar':state==='done'?'Captura pronta':value.assembling?'Montando imagem':({visible:'Capturando área visível',region:'Capturando região',panel:'Capturando painel'})[value.mode] || 'Capturando página inteira';
  $('#status').textContent=value.text;
  const progress=state==='done'?100:value.progress || 0;
  $('#percent').textContent=progress+'%';$('#percent').hidden=state==='error';
  $('#progress').value=progress;$('#progress').hidden=state==='error';
  document.body.style.setProperty('--capture-progress',progress+'%');
  $('#finish').hidden=!busy || !value.canFinish;
  $('#history').hidden=busy;
  $('#cancel').hidden=!busy;$('#retry').hidden=state!=='error';
  $('#error-help').hidden=state!=='error' || !/protege|permiss|acesso/i.test(value.text);
  $('#options').disabled=busy;
}
async function begin() {
  try {
    currentId=undefined;
    $('#finish').disabled=false;
    const result=await chrome.runtime.sendMessage({type:'capture',mode:'full'});
    if(result.error) {show({state:'error',text:result.error});return;}
    currentId=result.id;
    const {captureStatus}=await chrome.storage.session.get('captureStatus');
    show(captureStatus);
  } catch(e) {show({state:'error',text:e.message});}
}
chrome.storage.onChanged.addListener((changes,area)=>{if(area==='session' && changes.captureStatus) show(changes.captureStatus.newValue);});
$('#cancel').onclick=()=>{
  $('#cancel').disabled=true;$('#status').textContent='Cancelando e restaurando a página…';
  void chrome.runtime.sendMessage({type:'cancel',id:currentId});
};
$('#finish').onclick=()=>{
  $('#finish').disabled=true;
  void chrome.runtime.sendMessage({type:'finish',id:currentId});
};
$('#history').onclick=()=>chrome.tabs.create({url:chrome.runtime.getURL('history.html')});
$('#retry').onclick=()=>{$('#cancel').disabled=false;show({state:'capturing',progress:0,text:'Preparando captura…'});void begin();};
$('#options').onclick=()=>chrome.runtime.openOptionsPage();
void begin();
