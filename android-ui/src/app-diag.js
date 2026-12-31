// App 自诊断：收集前端运行时报错（JS 异常 / Promise 未捕获 / console.error），
// 并统一写入「设置 → 日志诊断」的本地诊断库（TaskDiagnosticLogStore，经 PhoneAgent 插件），
// 让助手在用户说「定位这个错误 / 排查 App 问题」时能直接读到失败链路，而不是只看到 WebView 的帧率日志。

import { registerPlugin } from '@capacitor/core';

const PhoneAgent = registerPlugin('PhoneAgent');

const JS_ERROR_LIMIT = 40;
const jsErrors = [];

function hasPhoneAgent() {
  const headers = window.Capacitor?.PluginHeaders;
  return Array.isArray(headers) && headers.some(p => p.name === 'PhoneAgent');
}

function safeStr(v, max = 500) {
  let s = '';
  try { s = typeof v === 'string' ? v : (v && v.message ? String(v.message) : String(v)); } catch { s = ''; }
  return s.replace(/\s+/g, ' ').trim().slice(0, max);
}

export function recordJsError(kind, message, detail = '') {
  const item = {
    ts: Date.now(),
    kind: String(kind || 'error').slice(0, 20),
    message: safeStr(message, 300),
    detail: safeStr(detail, 500)
  };
  if (!item.message && !item.detail) return;
  jsErrors.push(item);
  if (jsErrors.length > JS_ERROR_LIMIT) jsErrors.shift();
  // 前端报错也进诊断库（低频，一条即可），让日志诊断页能看到
  try {
    if (hasPhoneAgent() && typeof PhoneAgent.appendTaskDiagnosticLog === 'function') {
      const t = new Date(item.ts);
      const hh = String(t.getHours()).padStart(2, '0');
      const mm = String(t.getMinutes()).padStart(2, '0');
      const ss = String(t.getSeconds()).padStart(2, '0');
      PhoneAgent.appendTaskDiagnosticLog({
        groupId: 'jserr_' + String(item.ts),
        replaceSteps: true,
        source: 'chat',
        goal: '前端脚本错误：' + item.message.slice(0, 60),
        ok: false,
        summary: '前端脚本错误 ' + item.kind + '：' + item.message.slice(0, 160),
        durationMs: 0,
        steps: [
          `[${hh}:${mm}:${ss}] ${item.kind}：${item.message}`,
          item.detail ? `详情：${item.detail}` : '',
          '来源：App 前端（WebView）运行时报错自动捕获'
        ].filter(Boolean)
      }).catch(() => {});
    }
  } catch { /* ignore */ }
}

export function getJsErrors(sinceMs = 0, limit = 15) {
  const list = jsErrors.filter(e => !sinceMs || e.ts >= sinceMs);
  return list.slice(-Math.max(1, limit));
}

export function formatJsErrors(sinceMs = 0, limit = 15) {
  const list = getJsErrors(sinceMs, limit);
  if (!list.length) return '';
  return list.map(e => {
    const d = new Date(e.ts);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    const ss = String(d.getSeconds()).padStart(2, '0');
    return `[${hh}:${mm}:${ss}] ${e.kind}：${e.message}${e.detail ? ' ｜ ' + e.detail : ''}`;
  }).join('\n');
}

let installed = false;
export function installDiagHooks() {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  window.addEventListener('error', ev => {
    try {
      if (ev?.message) recordJsError('js-error', ev.message, `${ev.filename || ''}:${ev.lineno || 0}:${ev.colno || 0}`);
      else if (ev?.target && ev.target !== window && (ev.target.src || ev.target.href)) recordJsError('resource-error', '资源加载失败', String(ev.target.src || ev.target.href));
    } catch { /* ignore */ }
  }, true);
  window.addEventListener('unhandledrejection', ev => {
    try {
      const r = ev?.reason;
      recordJsError('unhandled-rejection', r?.message || r || 'Promise 未捕获异常', r?.stack ? String(r.stack).split('\n').slice(0, 2).join(' ') : '');
    } catch { /* ignore */ }
  });
  try {
    const origErr = console.error;
    console.error = (...args) => {
      try { recordJsError('console.error', args.map(a => safeStr(a, 200)).join(' '), ''); } catch { /* ignore */ }
      return origErr.apply(console, args);
    };
  } catch { /* ignore */ }
}
