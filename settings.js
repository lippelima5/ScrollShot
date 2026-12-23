export const defaults=Object.freeze({
  settleDelay:0, hideFixed:true, restorePosition:true, feedLimit:8, timer:0,
  openEditor:true, keepHistory:true, retentionDays:0, saveSource:false,
  defaultFormat:'png', jpegQuality:.94, pdfSize:'a4', pdfLandscape:false
});

export function normalizeSettings(value={}) {
  const settings={...defaults};
  if(!value || typeof value!=='object') return settings;
  for(const key of ['hideFixed','restorePosition','keepHistory','openEditor','saveSource','pdfLandscape']) {
    if(typeof value[key]==='boolean') settings[key]=value[key];
  }
  const number=n=>typeof n==='string' && n.trim()?Number(n):n;
  const choices={
    settleDelay:[0,300,600,1000],timer:[0,3,5,10],feedLimit:[8,16,32],retentionDays:[0,7,30,90],
    defaultFormat:['png','jpg','pdf'],pdfSize:['a4','letter']
  };
  for(const [key,allowed] of Object.entries(choices)) {
    const option=typeof defaults[key]==='number'?number(value[key]):value[key];
    if(allowed.includes(option)) settings[key]=option;
  }
  const quality=number(value.jpegQuality);
  if(Number.isFinite(quality) && quality>=.7 && quality<=1) settings.jpegQuality=quality;
  if(!settings.keepHistory) settings.openEditor=true;
  return settings;
}

export async function readSettings() {
  return normalizeSettings((await chrome.storage.local.get('captureSettings')).captureSettings);
}
