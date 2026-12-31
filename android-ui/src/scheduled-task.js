import { registerPlugin } from '@capacitor/core';
import { confirmAction } from './tool-dialogs.js';

// 定时任务管理：列表（时间/目标/类型/状态/删除）+ 自定义滚轮时间选择器与分段胶囊表单。
// 到点由系统 AlarmManager 拉起：agent 类型启动手机助手执行，notify 类型发提醒通知。
const ScheduledTask = registerPlugin('ScheduledTask');
const hasScheduled = () => Array.isArray(window.Capacitor?.PluginHeaders) && window.Capacitor.PluginHeaders.some(p=>p.name==='ScheduledTask');

function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

const pad2 = n => String(n).padStart(2, '0');
const daysInMonth = (y, m) => new Date(y, m, 0).getDate();

function fmtTime(ts) {
  const d = new Date(Number(ts));
  const today = new Date().toDateString() === d.toDateString();
  const time = d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  return today ? `今天 ${time}` : `${d.getMonth()+1}月${d.getDate()}日 ${time}`;
}

function buildWheelHtml(prefix, dateObj) {
  const d = dateObj instanceof Date && !isNaN(dateObj.getTime()) ? dateObj : new Date(Date.now() + 10 * 60 * 1000);
  const nowY = new Date().getFullYear();
  const years = [nowY, nowY + 1, nowY + 2];
  const y = years.includes(d.getFullYear()) ? d.getFullYear() : nowY;
  const m = d.getMonth() + 1;
  const maxD = daysInMonth(y, m);
  const day = Math.min(d.getDate(), maxD);
  const hr = d.getHours();
  const min = d.getMinutes();

  const col = (part, vals, unit, selected) => `
    <div class="wheel-col" data-wheel-part="${part}">
      <div class="wheel-pad"></div>
      ${vals.map(v => `<div class="wheel-item${v===selected?' is-active':''}" data-val="${v}">${part==='y'?v:pad2(v)}<small>${unit}</small></div>`).join('')}
      <div class="wheel-pad"></div>
    </div>`;

  return `
    <div class="sched-wheel-wrap" data-wheel-root="${prefix}"
      data-y="${y}" data-m="${m}" data-d="${day}" data-h="${hr}" data-min="${min}">
      <div class="sched-quick-row">
        <button type="button" class="sched-qchip" data-qadd="5">5分钟后</button>
        <button type="button" class="sched-qchip" data-qadd="30">30分钟后</button>
        <button type="button" class="sched-qchip" data-qadd="60">1小时后</button>
        <button type="button" class="sched-qchip" data-qtom="8">明天 08:00</button>
      </div>
      <div class="wheel-picker">
        <div class="wheel-highlight" aria-hidden="true"></div>
        ${col('y', years, '年', y)}
        ${col('m', Array.from({length:12},(_,i)=>i+1), '月', m)}
        ${col('d', Array.from({length:maxD},(_,i)=>i+1), '日', day)}
        ${col('h', Array.from({length:24},(_,i)=>i), '时', hr)}
        ${col('min', Array.from({length:60},(_,i)=>i), '分', min)}
      </div>
    </div>`;
}

function bindWheel(container, opts = {}) {
  if (!container) return null;
  const notify = () => {
    try {
      if (typeof opts.onChange === 'function') opts.onChange({ y: Number(container.dataset.y), m: Number(container.dataset.m), d: Number(container.dataset.d), h: Number(container.dataset.h), min: Number(container.dataset.min) });
    } catch { /* ignore */ }
  };
  const ITEM_H = 38;
  const syncCol = (col, val, smooth = false) => {
    const items = [...col.querySelectorAll('.wheel-item')];
    const idx = Math.max(0, items.findIndex(el => Number(el.dataset.val) === Number(val)));
    col.scrollTo({ top: idx * ITEM_H, behavior: smooth ? 'smooth' : 'instant' });
    items.forEach((el, i) => el.classList.toggle('is-active', i === idx));
  };
  const rebuildDays = (y, m, keepDay) => {
    const dCol = container.querySelector('[data-wheel-part="d"]');
    if (!dCol) return;
    const maxD = daysInMonth(y, m);
    const curCount = dCol.querySelectorAll('.wheel-item').length;
    if (curCount !== maxD) {
      const clamped = Math.min(keepDay, maxD);
      dCol.innerHTML = `<div class="wheel-pad"></div>${
        Array.from({length:maxD},(_,i)=>i+1).map(v => `<div class="wheel-item${v===clamped?' is-active':''}" data-val="${v}">${pad2(v)}<small>日</small></div>`).join('')
      }<div class="wheel-pad"></div>`;
      container.dataset.d = String(clamped);
      syncCol(dCol, clamped, false);
    }
  };
  const setAll = (dateObj, smooth = true) => {
    const y = dateObj.getFullYear(), m = dateObj.getMonth() + 1, d = dateObj.getDate(), h = dateObj.getHours(), min = dateObj.getMinutes();
    container.dataset.y = String(y);
    container.dataset.m = String(m);
    container.dataset.d = String(d);
    container.dataset.h = String(h);
    container.dataset.min = String(min);
    rebuildDays(y, m, d);
    for (const part of ['y','m','d','h','min']) {
      const col = container.querySelector(`[data-wheel-part="${part}"]`);
      if (col) syncCol(col, container.dataset[part], smooth);
    }
    notify();
  };

  for (const col of container.querySelectorAll('.wheel-col')) {
    const part = col.dataset.wheelPart;
    syncCol(col, container.dataset[part], false);
    let tmr = null;
    col.addEventListener('scroll', () => {
      clearTimeout(tmr);
      tmr = setTimeout(() => {
        const items = [...col.querySelectorAll('.wheel-item')];
        if (!items.length) return;
        const idx = Math.max(0, Math.min(items.length - 1, Math.round(col.scrollTop / ITEM_H)));
        const val = Number(items[idx].dataset.val);
        container.dataset[part] = String(val);
        items.forEach((el, i) => el.classList.toggle('is-active', i === idx));
        if (part === 'y' || part === 'm') {
          rebuildDays(Number(container.dataset.y), Number(container.dataset.m), Number(container.dataset.d));
        }
        notify();
      }, 65);
    }, { passive: true });
    col.addEventListener('click', e => {
      const it = e.target.closest('.wheel-item');
      if (!it) return;
      const val = Number(it.dataset.val);
      container.dataset[part] = String(val);
      syncCol(col, val, true);
      if (part === 'y' || part === 'm') {
        rebuildDays(Number(container.dataset.y), Number(container.dataset.m), Number(container.dataset.d));
      }
      notify();
    });
  }

  for (const qbtn of container.querySelectorAll('[data-qadd]')) {
    qbtn.onclick = () => {
      const mins = Number(qbtn.dataset.qadd || 5);
      setAll(new Date(Date.now() + mins * 60 * 1000), true);
    };
  }
  for (const tbtn of container.querySelectorAll('[data-qtom]')) {
    tbtn.onclick = () => {
      const d = new Date(Date.now() + 24 * 3600 * 1000);
      d.setHours(Number(tbtn.dataset.qtom || 8), 0, 0, 0);
      setAll(d, true);
    };
  }
  const setDate = (y, m, d) => {
    const cur = { h: Number(container.dataset.h) || 0, min: Number(container.dataset.min) || 0 };
    const day = Math.max(1, Math.min(daysInMonth(y, m), d || 1));
    setAll(new Date(y, m - 1, day, cur.h, cur.min, 0, 0), false);
  };
  return { setAll, setDate };
}

function readWheelTs(container) {
  if (!container) return 0;
  const ITEM_H = 38;
  const readPart = part => {
    const col = container.querySelector(`[data-wheel-part="${part}"]`);
    if (col) {
      const items = col.querySelectorAll('.wheel-item');
      if (items.length) {
        const idx = Math.max(0, Math.min(items.length - 1, Math.round(col.scrollTop / ITEM_H)));
        const v = Number(items[idx].dataset.val);
        if (Number.isFinite(v)) return v;
      }
    }
    return Number(container.dataset[part]);
  };
  const y = readPart('y');
  const m = readPart('m');
  const d = Math.min(readPart('d'), daysInMonth(y, m));
  const h = readPart('h');
  const min = readPart('min');
  if (!y || !m || !d) return 0;
  return new Date(y, m - 1, d, h || 0, min || 0, 0, 0).getTime();
}

function segHtml(groupName, options, current) {
  return `<div class="sched-seg" data-seg-group="${groupName}" data-seg-val="${esc(current)}" role="group">
    ${options.map(([val, label]) => `<button type="button" data-seg-opt="${esc(val)}" aria-pressed="${val===current}">${esc(label)}</button>`).join('')}
  </div>`;
}

function bindSegs(scope) {
  for (const grp of scope.querySelectorAll('.sched-seg')) {
    grp.onclick = e => {
      const btn = e.target.closest('[data-seg-opt]');
      if (!btn) return;
      grp.dataset.segVal = btn.dataset.segOpt;
      for (const b of grp.querySelectorAll('[data-seg-opt]')) {
        b.setAttribute('aria-pressed', String(b === btn));
      }
    };
  }
}

const REPEAT_OPTS = [['once', '单次'], ['daily', '每天'], ['workdays', '工作日'], ['weekly', '每周'], ['monthly', '每月']];
const WD_NAMES = ['一', '二', '三', '四', '五', '六', '日'];

function isoDowJs(ts) {
  const g = new Date(Number(ts) || Date.now()).getDay();
  return g === 0 ? 7 : g;
}

function fmtFull(ts) {
  const d = new Date(Number(ts) || Date.now());
  const time = d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const tm = new Date(now.getTime() + 24 * 3600 * 1000);
  const tomorrow = d.toDateString() === tm.toDateString();
  return `${sameDay ? '今天' : todayOrDate(d, tomorrow)} ${time}`;
}
function todayOrDate(d, tomorrow) {
  if (tomorrow) return '明天';
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

function repeatLabel(t) {
  const r = String(t?.repeat || 'once');
  if (r === 'daily') return '每天';
  if (r === 'workdays') return '工作日';
  if (r === 'weekly') {
    let raw = String(t?.weekdays || '').split(',').map(Number).filter(n => n >= 1 && n <= 7);
    if (!raw.length) raw = [isoDowJs(t?.triggerAt)];
    raw = [...new Set(raw)].sort((a, b) => a - b);
    return '每周' + raw.map(n => WD_NAMES[n - 1]).join('、');
  }
  if (r === 'monthly') {
    const md = Number(t?.monthday) > 0 ? Number(t.monthday) : new Date(Number(t?.triggerAt || Date.now())).getDate();
    return `每月${md}号`;
  }
  return '单次';
}

function taskFormHtml(task, prefix) {
  const rawTs = Number(task?.triggerAt) || 0;
  const isPast = rawTs > 0 && rawTs <= Date.now() + 60000;
  // 旧任务的触发时间已过时，默认落在「现在 +10 分钟」，避免保存被「必须晚于现在」拦住
  const ts0 = rawTs > Date.now() + 60000 ? rawTs : (Date.now() + 10 * 60 * 1000);
  const base = new Date(ts0);
  const repeat = ['daily', 'workdays', 'weekly', 'monthly'].includes(String(task?.repeat || '')) ? task.repeat : 'once';
  const wdRaw = String(task?.weekdays || '').split(',').map(Number).filter(n => n >= 1 && n <= 7);
  const wd = wdRaw.length ? wdRaw : [isoDowJs(base.getTime())];
  const md = Number(task?.monthday) > 0 ? Number(task.monthday) : base.getDate();
  return `
    ${isPast ? '<p class="sched-past-note">原定时间已过，时间选择器已默认调到「现在 +10 分钟」，请确认新的触发时间后再保存。</p>' : ''}
    <label class="sched-field"><span>到点做什么（目标）</span>
      <textarea class="edit-goal" rows="2" placeholder="例如：打开淘票票看今晚电影场次（留空则为纯提醒）">${esc(task?.goal || '')}</textarea>
    </label>
    <div class="sched-field">
      <span>触发时间</span>
      <div class="sched-when-box">
        <b class="sched-when-val" data-when-label>${esc(fmtFull(ts0))}</b>
        <div class="sched-when-chips">
          <button type="button" class="sched-qchip" data-qadd="5">5分钟后</button>
          <button type="button" class="sched-qchip" data-qadd="30">30分钟后</button>
          <button type="button" class="sched-qchip" data-qadd="60">1小时后</button>
          <button type="button" class="sched-qchip" data-qtom="8">明天 08:00</button>
          <button type="button" class="sched-qchip sched-custom-btn" data-custom-time>自定义…</button>
        </div>
      </div>
      <input type="hidden" class="sched-when-ts" value="${ts0}">
    </div>
    <div class="sched-field"><span>重复频率</span>
      ${segHtml('repeat', REPEAT_OPTS, repeat)}
    </div>
    <div class="sched-repeat-extra" data-repeat-weekly ${repeat === 'weekly' ? '' : 'hidden'}>
      <span class="sched-sub-lbl">每周哪几天（可多选）</span>
      <div class="sched-weekdays">${WD_NAMES.map((nm, i) => `<button type="button" class="sched-wd${wd.includes(i + 1) ? ' is-on' : ''}" data-weekday="${i + 1}" aria-label="周${nm}" title="周${nm}">${nm}</button>`).join('')}</div>
    </div>
    <div class="sched-repeat-extra" data-repeat-monthly ${repeat === 'monthly' ? '' : 'hidden'}>
      <span class="sched-sub-lbl">每月几号（遇小月按当月最后一天）</span>
      <select class="sched-monthday">${Array.from({ length: 31 }, (_, i) => `<option value="${i + 1}"${i + 1 === md ? ' selected' : ''}>${i + 1} 号</option>`).join('')}</select>
    </div>
    <div class="sched-inline">
      <div class="sched-field"><span>类型</span>
        ${segHtml('type', [['agent', '执行任务'], ['notify', '提醒通知']], task?.type === 'notify' ? 'notify' : 'agent')}
      </div>
    </div>`;
}

function syncRepeatGroups(scope) {
  const r = scope.querySelector('[data-seg-group="repeat"]')?.dataset.segVal || 'once';
  for (const el of scope.querySelectorAll('[data-repeat-weekly]')) el.hidden = r !== 'weekly';
  for (const el of scope.querySelectorAll('[data-repeat-monthly]')) el.hidden = r !== 'monthly';
}

function setFormTrigger(scope, ts) {
  const inp = scope.querySelector('.sched-when-ts');
  const lbl = scope.querySelector('[data-when-label]');
  if (inp) inp.value = String(ts);
  if (lbl) lbl.textContent = fmtFull(ts);
}

// 日历（选择触发日期；点日期同步滚轮的年/月/日，时分仍用滚轮）
function calendarHtml(y, m, sel) {
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const first = new Date(y, m - 1, 1);
  const startDow = (first.getDay() + 6) % 7; // 周一为一周起点
  const maxDay = daysInMonth(y, m);
  let cells = '';
  for (let i = 0; i < startDow; i++) cells += '<span class="sched-cal-pad"></span>';
  for (let d = 1; d <= maxDay; d++) {
    const isPast = new Date(y, m - 1, d).getTime() < todayStart;
    const isToday = y === now.getFullYear() && m === now.getMonth() + 1 && d === now.getDate();
    const isSel = sel && sel.y === y && sel.m === m && sel.d === d;
    cells += `<button type="button" class="sched-cal-day${isSel ? ' is-sel' : ''}${isToday ? ' is-today' : ''}" data-cal-day="${d}" ${isPast ? 'disabled' : ''}>${d}</button>`;
  }
  return `<div class="sched-cal-head">
      <button type="button" class="sched-cal-nav" data-cal-prev aria-label="上个月">‹</button>
      <b class="sched-cal-title">${y}年${m}月</b>
      <button type="button" class="sched-cal-nav" data-cal-next aria-label="下个月">›</button>
    </div>
    <div class="sched-cal-week">${WD_NAMES.map(w => `<span>${w}</span>`).join('')}</div>
    <div class="sched-cal-grid">${cells}</div>`;
}

// 自定义时间弹窗（顶部日历 + 下方滚轮）
function openTimePopup(scope) {
  const tsNow = Number(scope.querySelector('.sched-when-ts')?.value || (Date.now() + 600000));
  const dlg = document.createElement('dialog');
  dlg.className = 'html-fullscreen-modal sched-time-modal';
  dlg.innerHTML = `<header class="html-fs-head"><strong>选择触发时间</strong>
      <div class="html-fs-acts"><button type="button" class="html-fs-close">关闭</button></div></header>
    <div class="sched-time-body"><div class="sched-cal" data-cal></div>${buildWheelHtml('pick', new Date(tsNow))}</div>
    <footer class="sched-detail-foot">
      <button type="button" class="glass-btn" data-time-cancel>取消</button>
      <button type="button" class="accent-sm" data-time-ok>确定</button>
    </footer>`;
  document.body.appendChild(dlg);
  if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
  const close = () => { dlg.close(); dlg.remove(); };
  dlg.querySelector('.html-fs-close').onclick = close;
  dlg.onclick = (e) => { if (e.target === dlg) close(); };
  const wheel = dlg.querySelector('.sched-wheel-wrap');
  const calBox = dlg.querySelector('[data-cal]');
  const curWH = () => ({ y: Number(wheel.dataset.y), m: Number(wheel.dataset.m), d: Number(wheel.dataset.d) });
  const renderCal = () => {
    const c = curWH();
    calBox.dataset.y = String(c.y); calBox.dataset.m = String(c.m); calBox.dataset.d = String(c.d);
    calBox.innerHTML = calendarHtml(c.y, c.m, c);
  };
  const wheelApi = bindWheel(wheel, {
    onChange: () => {
      const c = curWH();
      if (calBox.dataset.y !== String(c.y) || calBox.dataset.m !== String(c.m) || calBox.dataset.d !== String(c.d)) renderCal();
    }
  });
  renderCal();
  // 日历交互：点日期 → 滚轮同步到该日期（时分不变）；‹ › 切月
  calBox.addEventListener('click', (e) => {
    const c = curWH();
    const dayBtn = e.target.closest('[data-cal-day]');
    if (dayBtn && !dayBtn.disabled) {
      const day = Number(dayBtn.dataset.calDay);
      wheelApi && wheelApi.setDate(c.y, c.m, day);
      renderCal();
      return;
    }
    const nowY = new Date().getFullYear();
    let ty = c.y, tm = c.m, td = c.d;
    if (e.target.closest('[data-cal-prev]')) { tm -= 1; if (tm < 1) { tm = 12; ty -= 1; } }
    else if (e.target.closest('[data-cal-next]')) { tm += 1; if (tm > 12) { tm = 1; ty += 1; } }
    else return;
    if (ty < nowY || ty > nowY + 2) return; // 与滚轮可选年份一致
    wheelApi && wheelApi.setDate(ty, tm, td);
    renderCal();
  });
  dlg.querySelector('[data-time-cancel]').onclick = close;
  dlg.querySelector('[data-time-ok]').onclick = () => {
    const ts = readWheelTs(wheel);
    if (!ts || ts <= Date.now()) { showToastSafe('触发时间必须晚于现在'); return; }
    setFormTrigger(scope, ts);
    close();
  };
}
let _showToastSafe = null;
function showToastSafe(msg) { try { if (typeof _showToastSafe === 'function') _showToastSafe(msg, true); } catch { /* ignore */ } }

function bindTaskForm(scope) {
  if (!scope) return;
  for (const b of scope.querySelectorAll('.sched-qchip[data-qadd]')) {
    b.onclick = () => setFormTrigger(scope, Date.now() + Number(b.dataset.qadd || 5) * 60000);
  }
  for (const b of scope.querySelectorAll('.sched-qchip[data-qtom]')) {
    b.onclick = () => {
      const d = new Date(Date.now() + 24 * 3600 * 1000);
      d.setHours(Number(b.dataset.qtom || 8), 0, 0, 0);
      setFormTrigger(scope, d.getTime());
    };
  }
  const customBtn = scope.querySelector('[data-custom-time]');
  if (customBtn) customBtn.onclick = () => openTimePopup(scope);
  for (const grp of scope.querySelectorAll('.sched-seg')) {
    grp.onclick = (e) => {
      const btn = e.target.closest('[data-seg-opt]');
      if (!btn) return;
      grp.dataset.segVal = btn.dataset.segOpt;
      for (const b of grp.querySelectorAll('[data-seg-opt]')) b.setAttribute('aria-pressed', String(b === btn));
      if (grp.dataset.segGroup === 'repeat') syncRepeatGroups(scope);
    };
  }
  for (const b of scope.querySelectorAll('.sched-wd')) b.onclick = () => b.classList.toggle('is-on');
  syncRepeatGroups(scope);
}

function readTaskForm(scope) {
  const goal = scope.querySelector('.edit-goal')?.value.trim() || '';
  const triggerAt = Number(scope.querySelector('.sched-when-ts')?.value || 0);
  const type = scope.querySelector('[data-seg-group="type"]')?.dataset.segVal || 'agent';
  const repeat = scope.querySelector('[data-seg-group="repeat"]')?.dataset.segVal || 'once';
  let weekdays = '', monthday = 0;
  if (repeat === 'weekly') {
    const days = [...scope.querySelectorAll('.sched-weekdays .sched-wd.is-on')]
      .map(b => Number(b.dataset.weekday)).filter(n => n >= 1 && n <= 7).sort((a, b) => a - b);
    if (!days.length) return { error: '每周请至少选一天' };
    weekdays = days.join(',');
  }
  if (repeat === 'monthly') monthday = Math.max(1, Math.min(31, Number(scope.querySelector('.sched-monthday')?.value || 1)));
  return { goal, triggerAt, type, repeat, weekdays, monthday };
}

export function createScheduledTaskController({ showToast }) {
  _showToastSafe = showToast;
  const state = { tasks: [], rootEl: null, pageOpen: false };

  async function refresh() {
    if (!hasScheduled()) { state.tasks = []; return; }
    try {
      const res = await ScheduledTask.list();
      state.tasks = (res?.tasks || []).filter(t => t.status !== 'cancelled')
        .sort((a, b) => a.triggerAt - b.triggerAt);
    } catch { showToast('任务列表读取失败，请稍后重试', true); }
  }

  function signalChange() {
    window.dispatchEvent(new window.Event('pocket-schedule-changed'));
  }

  function statusText(t) {
    if (t.status === 'paused') return '已暂停';
    if (t.status === 'executing') return '执行中';
    if (t.status === 'done') return '已执行';
    if (t.status === 'failed') return '执行失败';
    if (t.lastFailed) return '上次失败';
    return '等待执行';
  }

  function statusTagsHtml(t) {
    const out = [];
    if (t.status === 'paused') out.push('<span class="sched-tag paused">已暂停</span>');
    if (t.status === 'done') out.push('<span class="sched-tag done">已执行</span>');
    if (t.status === 'failed') out.push('<span class="sched-tag failed">执行失败</span>');
    else if (t.lastFailed) out.push('<span class="sched-tag failed">上次失败</span>');
    if (t.status === 'executing') out.push('<span class="sched-tag">执行中</span>');
    return out.join('');
  }

  function runInfoOf(t) {
    const logs = Array.isArray(t.lastLogs) ? t.lastLogs.filter(Boolean) : [];
    const hasRunInfo = Boolean(t.lastSummary || t.lastRunAt || logs.length || t.status === 'failed' || t.lastFailed);
    const isFail = t.status === 'failed' || t.lastFailed || t.lastOk === false;
    const durTxt = Number(t.lastDurationMs) > 0 ? ` · 耗时 ${(Number(t.lastDurationMs) / 1000).toFixed(1)}s` : '';
    const runAtTxt = Number(t.lastRunAt) > 0 ? ` · ${fmtTime(t.lastRunAt)}` : '';
    const summaryTxt = t.lastSummary || (isFail ? '上次执行失败' : '执行成功');
    const footTxt = hasRunInfo ? `${isFail ? '⚠' : '✓'} ${summaryTxt}${runAtTxt}${durTxt}` : '尚未执行 · 点卡片查看详情';
    return { logs, hasRunInfo, isFail, durTxt, runAtTxt, summaryTxt, footTxt };
  }

  function cardHtml(t) {
    const info = runInfoOf(t);
    return `<button type="button" class="sched-card${t.status === 'paused' ? ' is-paused' : ''}${t.status === 'failed' || t.lastFailed ? ' is-failed' : ''}" data-card="${esc(t.id)}">
      <span class="sched-card-top"><strong class="sched-card-time">${esc(fmtTime(t.triggerAt))}</strong><span class="sched-tag ${t.type === 'notify' ? 'notify' : 'agent'}">${t.type === 'notify' ? '提醒' : '执行'}</span></span>
      <span class="sched-card-tags"><span class="sched-tag rep">${esc(repeatLabel(t))}</span>${statusTagsHtml(t)}</span>
      <span class="sched-card-goal">${esc(t.goal || '')}</span>
      <span class="sched-card-foot${info.isFail ? ' is-err' : ''}">${esc(info.footTxt)}</span>
    </button>`;
  }

  function html(root) {
    state.rootEl = root;
    const cards = state.tasks.map(cardHtml).join('');
    root.innerHTML = `
      <div class="tool-pane sched-tool sched-page">
        <div class="sched-page-head">
          <div>
            <p class="page-description">到点自动执行手机操作或发提醒通知；App 被清理后台后闹钟照常触发。点按任务卡片可查看详情并编辑。</p>
          </div>
          <button type="button" class="accent-sm" id="sched-new-btn">新建</button>
        </div>
        <div class="sched-grid">${cards || `
          <div class="tool-card sched-empty"><h3>还没有定时任务</h3>
            <p class="muted-note">点右上「新建」手动添加，或直接在对话里说「每天 8 点提醒我喝水」「工作日 9 点打开计算器」。</p></div>`}</div>
      </div>`;
    bindPage(root);
  }

  function bindPage(root) {
    root.querySelector('#sched-new-btn')?.addEventListener('click', () => openDetail());
    for (const btn of root.querySelectorAll('[data-card]')) {
      btn.onclick = () => openDetail(btn.dataset.card);
    }
  }

  async function ensureAlarmPermission() {
    try {
      const st = await ScheduledTask.exactAlarmStatus();
      if (st?.needsUserGrant && !localStorage.getItem('pocket.sched_exact_prompted')) {
        localStorage.setItem('pocket.sched_exact_prompted', '1');
        const go = await confirmAction('需要「闹钟和提醒」权限', '到点准时执行需要精确闹钟权限', '未授权时任务可能延迟几分钟触发。现在去授权吗？', '去授权');
        if (go) { await ScheduledTask.openExactAlarmSettings(); showToast('授权后回到本页保存任务即可'); return false; }
      }
    } catch { /* ignore */ }
    return true;
  }

  async function refreshPage() {
    const root = state.rootEl;
    if (root && root.isConnected) {
      await refresh();
      html(root);
    }
  }

  // 详情弹窗：查看 + 编辑（新建也走这里）
  async function openDetail(taskId = '', goalKey = '') {
    await refresh();
    let t = null;
    if (taskId) t = state.tasks.find(x => String(x.id) === String(taskId)) || null;
    else if (goalKey) {
      const g = String(goalKey).trim();
      t = state.tasks.find(x => String(x.goal || '').trim() === g) || state.tasks.find(x => String(x.goal || '').includes(g.slice(0, 16))) || null;
    }
    if ((taskId || goalKey) && !t) { showToast('该定时任务已删除或不存在', true); return; }
    const dlg = document.createElement('dialog');
    dlg.className = 'html-fullscreen-modal sched-detail-modal';
    const info = t ? runInfoOf(t) : null;
    dlg.innerHTML = `<header class="html-fs-head"><strong>${t ? '定时任务详情' : '新建定时任务'}</strong>
        <div class="html-fs-acts"><button type="button" class="html-fs-close">关闭</button></div></header>
      <div class="sched-detail-body">
        ${t ? `<div class="sched-detail-meta"><div class="sched-meta-line">
          <span>下次触发</span><b>${esc(fmtTime(t.triggerAt))}</b>
          <i>·</i><span>重复</span><b class="sched-meta-rep">${esc(repeatLabel(t))}</b>
          <i>·</i><span>状态</span><b>${esc(statusText(t))}</b>
        </div></div>` : ''}
        ${t && info.hasRunInfo ? `<div class="sched-run-log ${info.isFail ? 'is-err' : 'is-ok'}">
          <div class="sched-run-summary">${info.isFail ? '⚠' : '✓'} ${esc(info.summaryTxt)}${esc(info.runAtTxt)}${esc(info.durTxt)}</div>
          ${info.logs.length ? `<details class="sched-log-details"><summary>执行日志（${info.logs.length} 条）</summary><pre>${esc(info.logs.join('\n'))}</pre></details>` : ''}
        </div>` : ''}
        <div class="sched-detail-form">${taskFormHtml(t, 'detail-' + (t ? t.id : 'new'))}</div>
      </div>
      <footer class="sched-detail-foot">
        ${t ? `<button type="button" class="sched-del" data-detail-del>删除</button>` : ''}
        ${t ? `<button type="button" class="glass-btn" data-detail-run ${t.status === 'executing' ? 'disabled' : ''}>试跑</button>` : ''}
        ${t && t.status === 'paused' ? `<button type="button" class="glass-btn" data-detail-resume>恢复</button>` : (t && t.status === 'pending' ? `<button type="button" class="glass-btn" data-detail-pause>暂停</button>` : '')}
        <button type="button" class="glass-btn" data-detail-cancel>取消</button>
        <button type="button" class="accent-sm" data-detail-save>${t ? '保存修改' : '创建'}</button>
      </footer>`;
    document.body.appendChild(dlg);
    dlg.querySelector('.html-fs-close').onclick = () => dlg.close();
    dlg.querySelector('[data-detail-cancel]').onclick = () => dlg.close();
    dlg.onclick = (e) => { if (e.target === dlg) dlg.close(); };
    dlg.onclose = () => dlg.remove();
    if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
    bindTaskForm(dlg.querySelector('.sched-detail-form'));

    const closeAndRefresh = async () => { dlg.close(); await refreshPage(); };
    dlg.querySelector('[data-detail-save]').onclick = async () => {
      if (!hasScheduled()) return showToast('定时任务需要在本 App 内使用', true);
      const form = readTaskForm(dlg.querySelector('.sched-detail-form'));
      if (form.error) return showToast(form.error, true);
      if (!form.triggerAt || form.triggerAt <= Date.now()) return showToast('触发时间必须晚于现在', true);
      if (form.goal && form.goal.length > 600) return showToast('目标内容太长（最多 600 字）', true);
      if (!(await ensureAlarmPermission())) return;
      const finalGoal = form.goal || (form.type === 'notify' ? '时间到了，请注意查看' : '执行定时任务');
      try {
        const res = await ScheduledTask.schedule({
          goal: finalGoal, type: form.type, triggerAt: form.triggerAt, repeat: form.repeat,
          weekdays: form.weekdays, monthday: form.monthday,
          source: 'manual', replaceId: t ? t.id : ''
        });
        if (!res?.ok) throw new Error(res?.error || '保存失败');
        signalChange();
        showToast(`${t ? '已保存修改' : '已创建'}：${fmtTime(res.triggerAt)} · ${repeatLabel({ repeat: form.repeat, weekdays: form.weekdays, monthday: form.monthday, triggerAt: res.triggerAt })}`);
        await closeAndRefresh();
      } catch (err) {
        showToast(err?.message || '保存失败', true);
      }
    };
    dlg.querySelector('[data-detail-run]')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        const res = await ScheduledTask.runNow({ id: t.id });
        if (!res?.ok) throw new Error(res?.error || '试跑失败');
        signalChange();
        showToast('已触发试跑，正在执行');
        await closeAndRefresh();
      } catch (err) { btn.disabled = false; showToast(err?.message || '试跑失败', true); }
    });
    dlg.querySelector('[data-detail-pause]')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        const res = await ScheduledTask.pause({ id: t.id });
        if (!res?.ok) throw new Error('暂停失败');
        signalChange(); showToast('已暂停该任务'); await closeAndRefresh();
      } catch (err) { btn.disabled = false; showToast(err?.message || '暂停失败', true); }
    });
    dlg.querySelector('[data-detail-resume]')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        const res = await ScheduledTask.resume({ id: t.id });
        if (!res?.ok) throw new Error('恢复失败');
        signalChange(); showToast('已恢复该任务'); await closeAndRefresh();
      } catch (err) { btn.disabled = false; showToast(err?.message || '恢复失败', true); }
    });
    dlg.querySelector('[data-detail-del]')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      const ok = await confirmAction('删除这个定时任务？', t.goal || '定时任务', '删除后到点不再执行，无法恢复。', '删除');
      if (!ok) { btn.disabled = false; return; }
      try {
        const res = await ScheduledTask.cancel({ id: t.id });
        if (!res?.ok) throw new Error('任务已不存在或正在执行');
        signalChange(); showToast('已删除该任务'); await closeAndRefresh();
      } catch (err) { btn.disabled = false; showToast(err?.message || '删除失败，请重试', true); }
    });
  }

  async function render(root) {
    state.rootEl = root;
    await refresh();
    html(root);
  }

  /** 兼容旧入口：打开页面并弹出该任务详情（对话内卡片点击）。 */
  async function renderSingleTask(root, { taskId = '', goal = '' } = {}, onClose = null) {
    if (root) await render(root);
    await openDetail(taskId, goal);
    if (typeof onClose === 'function') {
      const d = document.querySelector('.sched-detail-modal');
      d?.addEventListener('close', () => { try { onClose(); } catch { /* ignore */ } }, { once: true });
    }
  }

  return { renderScheduled: render, openDetail, renderSingleTask };
}
