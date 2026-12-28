import {registerPlugin} from '@capacitor/core';
import {playMonitorAlert} from './sound-engine.js';

const Alerts = registerPlugin('MonitorAlerts');
const native = () => window.Capacitor?.PluginHeaders?.some(p=>p.name==='MonitorAlerts');

export function onMonitorNotification(open) {
  if (native()) Alerts.addListener('openMonitor',open).catch(()=>{});
}

export function createMonitorAlerts(showToast) {
  let status = null;
  let checking = null;
  function update() {
    const bar = document.querySelector('#notification-panel');
    if (!bar) return;
    const text = bar.querySelector('span');
    const settings = bar.querySelector('[data-notice-settings]');
    const test = bar.parentElement.querySelector('[data-notice-test]');
    const enabled = status?.enabled;
    text.textContent = !native() ? '网页预览仅显示应用内提醒' :
      !status ? '正在检查通知权限' : !enabled ? '系统通知未开启' :
      status.headsUp ? '红色状态会发系统通知' : '已允许通知，悬浮提醒未开启';
    settings.hidden=!native() || !status;
    settings.textContent=status?.canRequest ? '允许通知' : '通知设置';
    test.hidden=bar.hidden || (!!native() && !enabled);
  }

  function check(ask=false) {
    if (!native()) {update(); return Promise.resolve();}
    if (checking) return checking;
    checking = (async()=>{
      try {
        status=await Alerts.status();
        if (ask && status.canRequest) status=await Alerts.authorize();
      } catch { status={enabled:false}; }
      finally { checking=null; update(); }
    })();
    return checking;
  }

  async function send(summary,test=false,quiet=false) {
    let sent=false;
    if (native()) {
      try {
        if (checking) await checking;
        sent=(await Alerts.post({summary,test})).sent;
      } catch { /* The in-app warning remains available if notifications are blocked. */ }
      if (!sent) check();
    }
    if (!sent && !quiet) {
      try { playMonitorAlert(); } catch { /* A muted device may disallow audio. */ }
    }
    if (test) showToast(sent ? '已发送测试通知' : native() ? '请在通知设置里允许提醒' : '测试提醒 · 服务状态异常',!sent);
    return sent || !native();
  }

  function bind(container,enabled) {
    const panel=container.querySelector('#notification-panel');
    panel.hidden=!enabled;
    panel.querySelector('[data-notice-settings]').onclick=async()=>{
      if (status?.canRequest) return check(true);
      try { await Alerts.settings(); }
      catch { showToast('请在手机设置里允许应用通知',true); }
    };
    container.querySelector('[data-notice-test]').onclick=()=>send('提醒功能测试，点此查看服务状态监控。',true);
    update();
    if (enabled && !status) check(true);
  }

  function warn(items,{quiet=false}={}) {
    const summary=items.length===1 ? items[0] : items.length+' 项服务异常\n'+items.slice(0,5).join('\n')+(items.length>5?'\n…':'');
    if (!quiet) showToast('告警 · '+items[0]+(items.length>1?' 等 '+items.length+' 项':''),true);
    return send(summary,false,quiet);
  }

  return {
    bind,check,warn,native,
    async status(){await check();return status;},
    async permission(application) {
      await check();
      if (status?.canRequest) await check(true);
      else await Alerts.settings({application});
    },
    test:()=>send('提醒功能测试，点此查看服务状态监控。',true)
  };
}
