import {buildRelayEndpoint, listRelayModels, normalizeRelayBase} from './net-bridge.js';
import {showChoices} from './tool-dialogs.js';

// Keep the model list private to this form. Only an explicit pick or refresh
// may send a key to the endpoint. A changed form invalidates in-flight results.
export function bindMonitorModel(form,service,station,showToast) {
  const field=id=>form.querySelector('#svc-'+id);
  const address=field('url'),key=field('apikey'),name=field('name');
  const select=field('model'),pick=field('pick-model'),refresh=field('refresh-models');
  const manual=field('manual-model'),toggle=field('switch-model'),note=field('model-note');
  let version=0, hasList=false, keyOrigin='', autoName='';
  const apiKey=()=>key.value.trim().replace(/^Bearer(?:\s+|$)/i,'').trim();
  const endpoint=()=>buildRelayEndpoint(address.value,'/models');
  function target() {
    const raw=address.value.trim();
    if (!raw || (/^[a-z]+:\/\//i.test(raw) && !/^https?:\/\//i.test(raw))) return null;
    try {
      const url=new URL(normalizeRelayBase(raw));
      return url.hostname && !url.username && !url.password && !url.search && !url.hash ? url : null;
    } catch {return null;}
  }
  const matchesStation=()=>station?.baseUrl && endpoint()===buildRelayEndpoint(station.baseUrl,'/models') &&
    apiKey() && apiKey()===station.apiKey?.trim();
  const selected=()=>manual.hidden ? select.value : manual.value.trim();
  function updateName() {
    const site=(matchesStation() && station.name) || target()?.hostname;
    const model=selected();
    const next=site && model ? site+' · '+model : '';
    if (!name.value.trim() || name.value===autoName) name.value=next;
    autoName=next;
  }
  function setNote(message='',error=false) {
    note.textContent=message;
    note.classList.toggle('is-error',error);
  }
  function display() {
    const label=select.value || (hasList ? '选择模型' : '获取并选择模型');
    pick.querySelector('span').textContent=label;
    pick.setAttribute('aria-label','检测模型，'+label);
    pick.hidden=!manual.hidden;
    refresh.hidden=!manual.hidden || (!hasList && !select.value);
    toggle.textContent=manual.hidden ? '手动输入' : '从列表选择';
    toggle.setAttribute('aria-pressed',String(!manual.hidden));
    updateName();
  }
  function setOptions(models=[],value='') {
    const ids=[...new Set(models.filter(id=>typeof id==='string' && id.trim()))];
    hasList=ids.length>0;
    if (value && !ids.includes(value)) ids.unshift(value);
    const empty=new Option('选择模型','');
    empty.disabled=true;
    select.replaceChildren(empty);
    const fragment=document.createDocumentFragment();
    for (const id of ids) fragment.append(new Option(id,id));
    select.append(fragment);
    select.value=value;
    display();
  }
  function stopLoading() {
    ++version;
    pick.disabled=refresh.disabled=false;
    pick.removeAttribute('aria-busy');
    setNote();
  }
  function reset(value='') {
    stopLoading();
    manual.hidden=true;
    manual.value='';
    setOptions(matchesStation() ? station.models || [] : [],value);
  }
  function setKey(value,message) {
    key.value=value || '';
    keyOrigin=key.value ? target()?.origin || '' : '';
    field('key-note').textContent=message;
  }
  function clearIfMoved() {
    if (!key.value || !keyOrigin || keyOrigin===target()?.origin) return false;
    setKey('','地址已变更，请重新填写 API Key。');
    return true;
  }
  function credentials() {
    if (clearIfMoved()) reset();
    if (!target()) {
      address.focus();
      showToast('请填写有效的接口地址，不含账号、参数或锚点',true);
      return null;
    }
    if (!apiKey()) {
      key.focus();
      showToast('请先填写 API Key',true);
      return null;
    }
    return {url:endpoint(),token:apiKey()};
  }
  async function openList(force=false) {
    if (pick.disabled) return;
    const auth=credentials();
    if (!auth) return;
    if (!force && hasList) {
      showChoices(select,'选择检测模型');
      return;
    }
    const current=++version;
    pick.disabled=refresh.disabled=true;
    pick.setAttribute('aria-busy','true');
    setNote('正在获取可用模型…');
    const result=await listRelayModels(address.value,auth.token);
    if (version!==current || !form.isConnected) return;
    stopLoading();
    if (auth.url!==endpoint() || auth.token!==apiKey()) {reset();return;}
    if (result.error) {
      setNote(result.error+'。可重试或手动输入。',true);
      if (!select.value && !hasList) pick.querySelector('span').textContent='重新获取模型';
      return;
    }
    const models=result.models;
    setOptions(models,models.includes(select.value) ? select.value : '');
    setNote('已获取 '+models.length+' 个模型');
    showChoices(select,'选择检测模型');
  }

  pick.onclick=()=>openList();
  refresh.onclick=()=>openList(true);
  select.onchange=()=>{setNote();display();};
  manual.oninput=updateName;
  toggle.onclick=()=>{
    stopLoading();
    if (manual.hidden) {
      manual.value=select.value || manual.value;
      manual.hidden=false;
      manual.focus();
    } else {
      if (Array.from(select.options).some(o=>o.value===manual.value.trim())) select.value=manual.value.trim();
      manual.hidden=true;
    }
    display();
    if (manual.hidden) pick.focus();
  };
  function invalidateList() {
    const typing=!manual.hidden;
    const draft=manual.value;
    reset();
    if (typing) {
      manual.hidden=false;
      manual.value=draft;
      display();
    }
  }
  address.oninput=()=>{clearIfMoved();invalidateList();};
  key.oninput=()=>{
    keyOrigin=target()?.origin || '';
    field('key-note').textContent='';
    invalidateList();
  };
  field('fill-relay')?.addEventListener('click',()=>{
    address.value=station.baseUrl;
    setKey(station.apiKey,station.apiKey?'已填入当前站点的 API Key，可直接替换。':'当前站点还没有密钥，请填写 API Key。');
    reset(station.activeModel || '');
  });
  if (service) {
    setKey(service.apiKey,service.apiKey?'已保存密钥，可直接替换。':'');
    const oldSuffix=' · '+service.model;
    if (name.value===target()?.hostname+oldSuffix || (matchesStation() && name.value===station.name+oldSuffix)) {
      autoName=name.value;
    }
  }
  reset(service?.model || '');
  return ()=>{
    const auth=credentials();
    if (!auth) return null;
    if (!selected()) {
      (manual.hidden?pick:manual).focus();
      showToast(manual.hidden?'请先选择要检测的模型':'请填写模型 ID',true);
      return null;
    }
    updateName();
    return {model:selected(),apiKey:auth.token};
  };
}
