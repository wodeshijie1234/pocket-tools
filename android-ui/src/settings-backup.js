import {encryptVaultPayload,decryptVaultPayload} from './crypto-vault.js';
import {prefKey,prefs,normalizePrefs,applyTheme,Device,onDevice} from './system-preferences.js';
import {confirmAction} from './tool-dialogs.js';

const format='pocket-portable-v1',limit=12*1024*1024;
const daysKey='frame_days_v1',scoreKey='frame_score_v1';
const read=(key,legacy)=>JSON.parse(localStorage.getItem(key) ?? localStorage.getItem(legacy) ?? 'null');
function validate(data) {
  const fail=()=>{throw new Error('备份格式无效，未更改本机数据');};
  const id=v=>typeof v==='string' && /^[a-zA-Z0-9_-]{1,100}$/.test(v);
  const string=v=>typeof v==='string';
  if(data?.format!==format || !data.preferences || typeof data.preferences!=='object' || Array.isArray(data.preferences)) fail();
  const result={[prefKey]:normalizePrefs(data.preferences)};
  if(data.days!==null){
    if(!Array.isArray(data.days))fail();
    result[daysKey]=data.days.map(d=>{
      const tone = d?.tone == null ? 'champagne' : d.tone;
      if(!id(d?.id)||!string(d.title)||!string(d.date)||!/^\d{4}-\d\d-\d\d$/.test(d.date)
        ||!Number.isFinite(Date.parse(d.date))||!['yearly','monthly','none'].includes(d.repeat)
        ||!['champagne','iris','coral','emerald'].includes(tone))fail();
      return {id:d.id,title:d.title,date:d.date,repeat:d.repeat,tone,pinned:!!d.pinned};
    });
  }
  if(data.score!==null){
    const score=data.score;
    if(!Array.isArray(score?.players)||score.players.length<2||score.players.length>8||!Array.isArray(score.logs))fail();
    const players=score.players.map(p=>{
      if(!id(p?.id)||!string(p.name)||!Number.isFinite(p.score))fail();
      return {id:p.id,name:p.name,score:p.score};
    });
    const logs=score.logs.map(l=>{
      if(!Array.isArray(l?.deltas)||!string(l.summary)||!string(l.time))fail();
      return {summary:l.summary,time:l.time,deltas:l.deltas.map(d=>{
        if(!id(d?.id)||!Number.isFinite(d.delta))fail();
        return {id:d.id,delta:d.delta};
      })};
    });
    result[scoreKey]={players,logs};
  }
  return result;
}
function passwordDialog(restore) {
  const dialog=document.createElement('dialog');
  dialog.className='tool-dialog backup-dialog';
  dialog.innerHTML=`<form>
    <h2>${restore?'输入备份密码':'设置备份密码'}</h2>
    <p>${restore?'解密后可以先核对内容，再决定是否恢复。':'请记住密码，忘记后无法恢复备份。'}</p>
    <input type="password" aria-label="备份密码" autocomplete="off" placeholder="至少 8 个字符" maxlength="128" autofocus>
    ${restore?'':'<input type="password" aria-label="再次输入密码" autocomplete="off" placeholder="再次输入密码" maxlength="128">'}
    <small role="alert"></small>
    <div class="dialog-actions"><button type="button" data-dismiss>取消</button><button type="submit" data-accept>${restore?'核对备份':'加密导出'}</button></div>
  </form>`;
  document.querySelector('#tool-stage').append(dialog);
  return new Promise(resolve=>{
    const [one,two]=dialog.querySelectorAll('input');
    dialog.querySelector('form').onsubmit=e=>{
      e.preventDefault();
      const value=one.value;
      const error=value.trim().length<8?'密码至少需要 8 个字符':two && two.value!==value?'两次密码不一致':'';
      dialog.querySelector('small').textContent=error;
      if(error)return;
      resolve(value);dialog.close();
    };
    dialog.querySelector('[data-dismiss]').onclick=()=>dialog.close();
    dialog.onclose=()=>{
      const toast=dialog.querySelector('#toast');
      if(toast)document.querySelector('#app').append(toast);
      dialog.remove();resolve(null);
    };
    dialog.showModal();
  });
}
export async function exportData(showToast) {
  const password=await passwordDialog(false);
  if(!password)return;
  const data={format,preferences:prefs(),days:read(daysKey,'frame_days_cards_v1'),score:read(scoreKey,'frame_scoreboard_v1')};
  validate(data);
  const content=JSON.stringify({format,envelope:await encryptVaultPayload(password,[data])});
  if(content.length>limit)throw new Error('备份超过 12 MB，无法导出');
  if(onDevice()) {
    await Device.exportBackup({content});
    showToast('已保存加密备份');
  } else {
    const a=document.createElement('a');
    a.href=URL.createObjectURL(new Blob([content],{type:'application/json'}));
    a.download='口袋妖怪-'+Date.now()+'.json';
    a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),30000);
    showToast('已生成加密备份，请查看下载文件');
  }
}
export function commitBackup(entries,store=localStorage) {
  const rows=Object.entries(entries).map(([key,v])=>({key,old:store.getItem(key),next:JSON.stringify(v)}));
  // Apply smaller replacements first so a quota error can be rolled back in reverse.
  rows.sort((a,b)=>(a.next.length-(a.old?.length||0))-(b.next.length-(b.old?.length||0)));
  const changed=[];
  try {
    for(const row of rows){store.setItem(row.key,row.next);changed.push(row);}
  } catch {
    for(const {key,old} of changed.reverse()) old===null?store.removeItem(key):store.setItem(key,old);
    throw new Error('保存失败，已保留原数据。请检查存储空间');
  }
}
export async function restoreData(file,life,showToast,active) {
  if(!file)return;
  if(file.size>limit)throw new Error('文件超过 12 MB');
  let backup;
  try{backup=JSON.parse(await file.text());}catch{}
  if(backup?.format!==format || !backup.envelope?.ct)throw new Error('请选择口袋妖怪导出的加密备份');
  if(!active())return;
  const password=await passwordDialog(true);
  if(!password)return;
  let decoded;
  try{[decoded]=await decryptVaultPayload(password,backup.envelope);}
  catch{throw new Error('备份密码错误或文件已损坏');}
  const entries=validate(decoded);
  const descriptions=['应用偏好'];
  if(entries[daysKey])descriptions.push(entries[daysKey].length+' 个日子');
  if(entries[scoreKey])descriptions.push(entries[scoreKey].logs.length+' 条牌局流水');
  if(!active() || !await confirmAction('恢复备份？',descriptions.join(' · '),'这些类别会替换本机对应数据，其他内容保持不变。','恢复'))return;
  if(!active())return;
  commitBackup(entries);
  applyTheme();
  life.reloadSavedTools();
  showToast('备份已恢复');
}
