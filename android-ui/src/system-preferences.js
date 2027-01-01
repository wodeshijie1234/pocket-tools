import {registerPlugin,Capacitor,SystemBars} from '@capacitor/core';

export const Device=registerPlugin('PocketSettings');
export const onDevice=()=>!!window.Capacitor?.PluginHeaders?.some(p=>p.name==='PocketSettings');
export const prefKey='pocket.settings.v1';
export const choices={
  theme:{sky:'澄空',lake:'湖蓝',honey:'琥珀'},
  mode:{light:'浅色',dark:'深色',auto:'跟随系统'},
  font:{small:'紧凑',normal:'标准',large:'宽松',larger:'宽适'},
  replyFont:{small:'小',normal:'标准',large:'大',larger:'特大'},
  start:{home:'首页',monitor:'监控',chat:'对话',tools:'工具'},
  scope:{ai:'模型监控',http:'站点监控'}
};
const defaults={theme:'sky',mode:'light',font:'normal',replyFont:'normal',start:'home',scope:'ai',haptics:true,history:true,preview:true,sound:true,vibration:true,vdBackend:true,starters:true};
export function normalizePrefs(input) {
  const prefs={...defaults};
  for(const key of Object.keys(prefs)) {
    const v=input?.[key];
    if(choices[key] ? typeof v==='string' && Object.hasOwn(choices[key],v) : typeof v==='boolean') prefs[key]=v;
  }
  return prefs;
}
export function prefs() {
  try{return normalizePrefs(JSON.parse(localStorage.getItem(prefKey)));}catch{return {...defaults};}
}
export function setPref(key,value) {
  localStorage.setItem(prefKey,JSON.stringify(normalizePrefs({...prefs(),[key]:value})));
  applyTheme();
}
export function applyTheme() {
  const p=prefs(),root=document.documentElement;
  const dark=p.mode==='dark' || (p.mode==='auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  root.dataset.theme=p.theme;
  root.dataset.font=p.font;
  root.dataset.replyFont=p.replyFont;
  root.dataset.mode=dark?'dark':'light';
  if(root.classList.contains('launching'))return;
  document.querySelector('meta[name="theme-color"]').content=getComputedStyle(root).getPropertyValue('--bg').trim();
  if(Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('SystemBars'))
    SystemBars.setStyle({style:dark?'DARK':'LIGHT'}).catch(()=>{});
}
export function initPreferences(){
  applyTheme();
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change',applyTheme);
  document.addEventListener('click',e=>{
    if (!e.isTrusted || !e.target.closest('[data-pocket],[role=switch],[data-pref-choice]') || !prefs().haptics) return;
    if(onDevice()) Device.haptic().catch(()=>{});
    else navigator.vibrate?.(10);
  });
}
