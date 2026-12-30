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

function bindWheel(container) {
  if (!container) return;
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

export function createScheduledTaskController({ showToast }) {
  const state = { tasks: [], loading: false, formOpen: false, editing: null };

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

  function html(root) {
    const rows = state.tasks.map(t => {
      const editing = state.editing === t.id;
      const d = new Date(Number(t.triggerAt));
      if (editing) {
        return `
      <section class="tool-card sched-row editing" data-id="${esc(t.id)}">
        <label class="sched-field"><span>目标</span>
          <textarea class="edit-goal" rows="2">${esc(t.goal)}</textarea>
        </label>
        <div class="sched-field"><span>触发时间</span>
          ${buildWheelHtml('edit-' + t.id, d)}
        </div>
        <div class="sched-inline">
          <div class="sched-field"><span>类型</span>
            ${segHtml('edit-type', [['agent','执行任务'],['notify','提醒通知']], t.type === 'notify' ? 'notify' : 'agent')}
          </div>
          <div class="sched-field"><span>重复</span>
            ${segHtml('edit-repeat', [['once','单次'],['daily','每天']], t.repeat === 'daily' ? 'daily' : 'once')}
          </div>
        </div>
        <div class="ocr-actions">
          <button type="button" class="accent-sm" data-save="${esc(t.id)}">保存</button>
          <button type="button" class="glass-btn" data-canceledit="${esc(t.id)}">取消</button>
        </div>
      </section>`;
      }
      const logs = Array.isArray(t.lastLogs) ? t.lastLogs.filter(Boolean) : [];
      const hasRunInfo = Boolean(t.lastSummary || t.lastRunAt || logs.length || t.status === 'failed' || t.lastFailed);
      const isFail = t.status === 'failed' || t.lastFailed || t.lastOk === false;
      const durTxt = Number(t.lastDurationMs) > 0 ? ` · 耗时 ${(Number(t.lastDurationMs)/1000).toFixed(1)}s` : '';
      const runAtTxt = Number(t.lastRunAt) > 0 ? ` · ${fmtTime(t.lastRunAt)}` : '';
      const summaryTxt = t.lastSummary || (isFail ? '上次执行失败（旧版未记录详情，点下方「试跑」可查看完整日志）' : '执行成功');
      return `
      <section class="tool-card sched-row ${t.status==='paused'?'is-paused':''}" data-id="${esc(t.id)}">
        <header class="sched-row-head">
          <strong>${esc(fmtTime(t.triggerAt))}</strong>
          <span class="sched-tag ${t.type}">${t.type==='notify'?'提醒':'执行'}</span>
          ${t.repeat==='daily'?'<span class="sched-tag daily">每天</span>':''}
          ${t.status==='paused'?'<span class="sched-tag paused">已暂停</span>':''}
          ${t.status==='done'?'<span class="sched-tag done">已执行</span>':''}
          ${t.status==='failed'?'<span class="sched-tag failed">执行失败</span>':t.lastFailed?'<span class="sched-tag failed">上次失败</span>':''}
          ${t.status==='executing'?'<span class="sched-tag">执行中</span>':''}
        </header>
        <p class="sched-goal">${esc(t.goal)}</p>
        ${hasRunInfo ? `
        <div class="sched-run-log ${isFail?'is-err':'is-ok'}">
          <div class="sched-run-summary">${isFail?'⚠':'✓'} ${esc(summaryTxt)}${esc(runAtTxt)}${esc(durTxt)}</div>
          ${logs.length ? `<details class="sched-log-details"><summary>查看执行日志（${logs.length} 条）</summary><pre>${esc(logs.join('\n'))}</pre></details>` : ''}
        </div>` : ''}
        <div class="sched-row-actions">
          <button type="button" class="sched-run" data-run-now="${esc(t.id)}" ${t.status==='executing'?'disabled':''}>试跑</button>
          ${t.status==='paused'
            ? `<button type="button" class="sched-pause is-resume" data-resume="${esc(t.id)}">恢复</button>`
            : (t.status==='pending' ? `<button type="button" class="sched-pause" data-pause="${esc(t.id)}">暂停</button>` : '')}
          <button type="button" class="sched-edit" data-edit="${esc(t.id)}">编辑</button>
          <button type="button" class="sched-del" data-del="${esc(t.id)}">删除</button>
        </div>
      </section>`;
    }).join('');

    const defaultDate = new Date(Date.now() + 10 * 60 * 1000);

    root.innerHTML = `
      <div class="tool-pane sched-tool">
        <p class="page-description">到点自动执行手机操作（打开App/整理信息/导出文件）或发提醒通知；App 被清理后台后闹钟照常触发。</p>
        ${state.formOpen ? `
        <div class="tool-card sched-form">
          <h3>新建定时任务</h3>
          <label class="sched-field"><span>到点做什么</span>
            <textarea id="sched-goal" rows="2" placeholder="例如：打开淘票票看今晚电影场次（留空则为纯提醒）"></textarea>
          </label>
          <div class="sched-field"><span>触发时间</span>
            ${buildWheelHtml('new', defaultDate)}
          </div>
          <div class="sched-inline">
            <div class="sched-field"><span>类型</span>
              ${segHtml('new-type', [['agent','执行任务'],['notify','提醒通知']], 'agent')}
            </div>
            <div class="sched-field"><span>重复</span>
              ${segHtml('new-repeat', [['once','单次'],['daily','每天']], 'once')}
            </div>
          </div>
          <div class="ocr-actions">
            <button type="button" class="accent-sm" id="sched-save">保存</button>
            <button type="button" class="glass-btn" id="sched-cancel">取消</button>
          </div>
        </div>` : `
        <div class="ocr-import">
          <button type="button" class="accent-sm" id="sched-new-btn">新建定时任务</button>
        </div>`}
        <div class="ocr-results">${rows || `
          <div class="tool-card"><h3>还没有定时任务</h3>
          <p class="muted-note">两种方式创建：① 在「智能体」对话里直接说，例如「2分钟后打开计算器」；② 点上方「新建定时任务」手动添加。</p></div>`}</div>
      </div>`;
    bind(root);
  }

  function bind(root) {
    for (const w of root.querySelectorAll('.sched-wheel-wrap')) bindWheel(w);
    bindSegs(root);

    root.querySelector('#sched-new-btn')?.addEventListener('click', () => {
      state.formOpen = true;
      render(root);
    });
    root.querySelector('#sched-cancel')?.addEventListener('click', () => {
      state.formOpen = false;
      render(root);
    });
    root.querySelector('#sched-save')?.addEventListener('click', async () => {
      if (!hasScheduled()) return showToast('定时任务需要在本 App 内使用', true);
      try {
        const st = await ScheduledTask.exactAlarmStatus();
        if (st?.needsUserGrant && !localStorage.getItem('pocket.sched_exact_prompted')) {
          localStorage.setItem('pocket.sched_exact_prompted', '1');
          const go = await confirmAction('需要「闹钟和提醒」权限', '到点准时执行需要精确闹钟权限', '未授权时任务可能延迟几分钟触发。现在去授权吗？', '去授权');
          if (go) { await ScheduledTask.openExactAlarmSettings(); showToast('授权后回到本页保存任务即可'); return; }
        }
      } catch { /* ignore */ }
      const goal = root.querySelector('#sched-goal')?.value.trim() || '';
      const triggerAt = readWheelTs(root.querySelector('[data-wheel-root="new"]'));
      const type = root.querySelector('[data-seg-group="new-type"]')?.dataset.segVal || 'agent';
      const repeat = root.querySelector('[data-seg-group="new-repeat"]')?.dataset.segVal || 'once';
      if (!triggerAt || triggerAt <= Date.now()) return showToast('触发时间必须晚于现在', true);
      const finalGoal = goal.trim() || (type === 'notify' ? '时间到了，请注意查看' : '执行定时任务');
      try {
        const res = await ScheduledTask.schedule({ goal: finalGoal, type, triggerAt, repeat, source: 'manual' });
        if (!res?.ok) throw new Error(res?.error || '创建失败');
        state.formOpen = false;
        signalChange();
        await render(root);
        const when = fmtTime(res.triggerAt);
        showToast(`已创建：${when} ${type==='notify'?'提醒':'执行'}`);
      } catch (err) {
        showToast(err?.message || '创建失败', true);
      }
    });
    for (const btn of root.querySelectorAll('[data-run-now]')) {
      btn.onclick = async () => {
        btn.disabled = true;
        try {
          const res = await ScheduledTask.runNow({ id: btn.dataset.runNow });
          if (!res?.ok) throw new Error(res?.error || '试跑失败');
          signalChange();
          await render(root);
          showToast('已触发试跑，正在执行');
        } catch (err) {
          btn.disabled = false;
          showToast(err?.message || '试跑失败', true);
        }
      };
    }
    for (const btn of root.querySelectorAll('[data-pause]')) {
      btn.onclick = async () => {
        btn.disabled = true;
        try {
          const res = await ScheduledTask.pause({ id: btn.dataset.pause });
          if (!res?.ok) throw new Error('暂停失败');
          signalChange();
          await render(root);
          showToast('已暂停该任务');
        } catch (err) {
          btn.disabled = false;
          showToast(err?.message || '暂停失败', true);
        }
      };
    }
    for (const btn of root.querySelectorAll('[data-resume]')) {
      btn.onclick = async () => {
        btn.disabled = true;
        try {
          const res = await ScheduledTask.resume({ id: btn.dataset.resume });
          if (!res?.ok) throw new Error('恢复失败');
          signalChange();
          await render(root);
          showToast('已恢复该任务');
        } catch (err) {
          btn.disabled = false;
          showToast(err?.message || '恢复失败', true);
        }
      };
    }
    for (const btn of root.querySelectorAll('[data-del]')) {
      btn.onclick = async () => {
        btn.disabled = true;
        try {
          const res = await ScheduledTask.cancel({id:btn.dataset.del});
          if (!res?.ok) throw new Error('任务已不存在或正在执行');
          signalChange();
          await render(root);
          showToast('已删除该任务');
        } catch (err) {
          btn.disabled = false;
          showToast(err?.message || '删除失败，请重试', true);
        }
      };
    }
    for (const btn of root.querySelectorAll('[data-edit]')) {
      btn.onclick = () => {
        state.editing = btn.dataset.edit;
        render(root);
      };
    }
    for (const btn of root.querySelectorAll('[data-canceledit]')) {
      btn.onclick = () => {
        state.editing = null;
        render(root);
      };
    }
    for (const btn of root.querySelectorAll('[data-save]')) {
      btn.onclick = async () => {
        const row = root.querySelector(`.sched-row[data-id="${CSS.escape(btn.dataset.save)}"]`);
        if (!row) return;
        const goal = row.querySelector('.edit-goal')?.value.trim() || '';
        const triggerAt = readWheelTs(row.querySelector('.sched-wheel-wrap'));
        const type = row.querySelector('[data-seg-group="edit-type"]')?.dataset.segVal || 'agent';
        const repeat = row.querySelector('[data-seg-group="edit-repeat"]')?.dataset.segVal || 'once';
        if (!goal) return showToast('目标不能为空', true);
        if (!triggerAt || triggerAt <= Date.now()) return showToast('触发时间必须晚于现在', true);
        try {
          const res = await ScheduledTask.schedule({ goal, type, triggerAt, repeat, source: 'manual', replaceId: btn.dataset.save });
          if (!res?.ok) throw new Error(res?.error || '保存失败');
          state.editing = null;
          signalChange();
          await render(root);
          showToast('已保存修改');
        } catch (err) {
          showToast(err?.message || '保存失败', true);
        }
      };
    }
  }

  async function render(root) {
    await refresh();
    html(root);
  }

  /** 仅渲染并编辑指定的单条定时任务（用于对话内卡片点击，不弹出全部任务列表）。 */
  async function renderSingleTask(root, { taskId = '', goal = '' } = {}, onClose = null) {
    await refresh();
    let target = taskId ? state.tasks.find(t => String(t.id) === String(taskId)) : null;
    if (!target && goal) {
      const g = String(goal).trim();
      target = state.tasks.find(t => String(t.goal || '').trim() === g)
        || state.tasks.find(t => String(t.goal || '').includes(g.slice(0, 16)));
    }
    if (!target) {
      root.innerHTML = `<div class="tool-pane sched-tool"><div class="tool-card"><h3>该定时任务已删除或不存在</h3><p class="muted-note">你可以在左侧边栏「定时任务」中查看或新建任务。</p></div></div>`;
      return;
    }
    const d = new Date(Number(target.triggerAt));
    const logs = Array.isArray(target.lastLogs) ? target.lastLogs.filter(Boolean) : [];
    const hasRunInfo = Boolean(target.lastSummary || target.lastRunAt || logs.length || target.status === 'failed' || target.lastFailed);
    const isFail = target.status === 'failed' || target.lastFailed || target.lastOk === false;
    const durTxt = Number(target.lastDurationMs) > 0 ? ` · 耗时 ${(Number(target.lastDurationMs)/1000).toFixed(1)}s` : '';
    const runAtTxt = Number(target.lastRunAt) > 0 ? ` · ${fmtTime(target.lastRunAt)}` : '';
    const summaryTxt = target.lastSummary || (isFail ? '上次执行失败' : '执行成功');
    root.innerHTML = `
      <div class="tool-pane sched-tool">
        <section class="tool-card sched-row editing" data-id="${esc(target.id)}">
          ${hasRunInfo ? `
          <div class="sched-run-log ${isFail?'is-err':'is-ok'}" style="margin-bottom:10px">
            <div class="sched-run-summary">${isFail?'⚠':'✓'} ${esc(summaryTxt)}${esc(runAtTxt)}${esc(durTxt)}</div>
            ${logs.length ? `<details class="sched-log-details" open><summary>执行日志（${logs.length} 条）</summary><pre>${esc(logs.join('\n'))}</pre></details>` : ''}
          </div>` : ''}
          <label class="sched-field"><span>目标</span>
            <textarea class="edit-goal" rows="3">${esc(target.goal)}</textarea>
          </label>
          <div class="sched-field"><span>触发时间</span>
            ${buildWheelHtml('edit-single-' + target.id, d)}
          </div>
          <div class="sched-inline">
            <div class="sched-field"><span>类型</span>
              ${segHtml('edit-type', [['agent','执行任务'],['notify','提醒通知']], target.type === 'notify' ? 'notify' : 'agent')}
            </div>
            <div class="sched-field"><span>重复</span>
              ${segHtml('edit-repeat', [['once','单次'],['daily','每天']], target.repeat === 'daily' ? 'daily' : 'once')}
            </div>
          </div>
          <div class="ocr-actions">
            <button type="button" class="accent-sm" data-single-save="${esc(target.id)}">保存</button>
            <button type="button" class="glass-btn" data-single-cancel>取消</button>
            <button type="button" class="sched-del" data-single-del="${esc(target.id)}" style="margin-left:auto">删除</button>
          </div>
        </section>
      </div>`;
    for (const w of root.querySelectorAll('.sched-wheel-wrap')) bindWheel(w);
    bindSegs(root);
    root.querySelector('[data-single-cancel]')?.addEventListener('click', () => {
      if (typeof onClose === 'function') onClose();
    });
    root.querySelector('[data-single-save]')?.addEventListener('click', async () => {
      const row = root.querySelector('.sched-row');
      const newGoal = row?.querySelector('.edit-goal')?.value.trim() || '';
      const triggerAt = readWheelTs(row?.querySelector('.sched-wheel-wrap'));
      const type = row?.querySelector('[data-seg-group="edit-type"]')?.dataset.segVal || 'agent';
      const repeat = row?.querySelector('[data-seg-group="edit-repeat"]')?.dataset.segVal || 'once';
      if (!newGoal) return showToast('目标不能为空', true);
      if (!triggerAt || triggerAt <= Date.now()) return showToast('触发时间必须晚于现在', true);
      try {
        const res = await ScheduledTask.schedule({ goal: newGoal, type, triggerAt, repeat, source: 'manual', replaceId: target.id });
        if (!res?.ok) throw new Error(res?.error || '保存失败');
        signalChange();
        showToast('已保存修改');
        if (typeof onClose === 'function') onClose();
      } catch (err) {
        showToast(err?.message || '保存失败', true);
      }
    });
    root.querySelector('[data-single-del]')?.addEventListener('click', async btnEv => {
      const btn = btnEv.currentTarget;
      btn.disabled = true;
      try {
        const res = await ScheduledTask.cancel({ id: target.id });
        if (!res?.ok) throw new Error('任务已不存在或正在执行');
        signalChange();
        showToast('已删除该定时任务');
        if (typeof onClose === 'function') onClose();
      } catch (err) {
        btn.disabled = false;
        showToast(err?.message || '删除失败，请重试', true);
      }
    });
  }

  return { renderScheduled: render, renderSingleTask };
}
