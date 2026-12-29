import {registerPlugin} from '@capacitor/core';
import {buildRelayEndpoint} from './net-bridge.js';

const Background = registerPlugin('MonitorBackground');
const native = () => window.Capacitor?.PluginHeaders?.some(p=>p.name==='MonitorBackground');

// Only monitoring targets cross this bridge. Chat history and station settings do not.
function target(service) {
  return {
    id:service.id, kind:service.kind, name:service.name || '',
    url:service.kind==='ai' ? buildRelayEndpoint(service.baseUrl || service.url,'/chat/completions') : service.url,
    apiKey:service.kind==='ai' ? service.apiKey || '' : '',
    model:service.kind==='ai' ? service.model || '' : '',
    method:service.kind==='ai' ? 'POST' : service.method || 'GET',
    keyword:service.kind==='ai' ? '' : service.keyword || '',
    stationId:service.stationId || '',
    timeoutMs:Number(service.timeoutMs) || (service.kind==='ai' ? 20000 : 12000),
    enabled:service.enabled!==false
  };
}

export function createBackgroundMonitor({getState,persist,onChanged}) {
  let queue=Promise.resolve(), ready=!native(), status=null;

  function sync() {
    if (!native()) return Promise.resolve();
    queue=queue.catch(()=>{}).then(async()=>{
      const state=getState();
      const services=state.services.map(service=>({...target(service),history:service.history || [],
        alertedRed:!!service.alertedRed,lastCheckAt:service.lastCheckAt || 0}));
      try {
        const result=await Background.sync({state:{services,intervals:{...state.intervals},alerts:{...state.alerts},alertDeliveryVersion:2}});
        let changed=false;
        for (const saved of result.services || []) {
          const current=getState().services.find(service=>service.id===saved.id);
          const sent=services.find(service=>service.id===saved.id);
          if (!current || !sent || JSON.stringify(target(current))!==JSON.stringify(target(sent))) continue;
          const latest=current.history?.at(-1)?.ts || 0;
          const incoming=saved.history?.at(-1)?.ts || 0;
          if (incoming<latest) continue;
          const history=(saved.history || []).slice(-30);
          // Keep an acknowledgement that arrived after this request was sent.
          const alertedRed=incoming===latest && !!current.alertedRed!==!!sent.alertedRed
            ? !!current.alertedRed : !!saved.alertedRed;
          if (JSON.stringify(current.history || [])!==JSON.stringify(history) || !!current.alertedRed!==alertedRed) {
            current.history=history;
            current.lastCheckAt=incoming;
            current.alertedRed=alertedRed;
            changed=true;
          }
        }
        const statusChanged=JSON.stringify(status)!==JSON.stringify(result.schedules);
        status=result.schedules;
        if (changed) persist();
        if (changed || statusChanged) onChanged();
      } catch {
        const changed=status!==false;
        status=false;
        if (changed) onChanged();
      } finally { ready=true; }
    });
    return queue;
  }

  function description(kind,interval,active) {
    if (!native()) return '网页预览仅在页面打开时自动巡检。';
    if (!interval || !active) return '后台巡检已关闭。';
    if (status===false || status?.[kind]?.scheduled===false) return '后台巡检尚未安排成功，请重新打开应用后重试。';
    if (!status) return '正在安排后台巡检…';
    return `后台约每 ${Math.max(15,Math.round(interval/60))} 分钟巡检，由系统安排，省电模式可能延后。`;
  }

  return {sync,description,isNative:native,get ready(){return ready;}};
}
