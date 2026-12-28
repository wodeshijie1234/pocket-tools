import { registerPlugin } from '@capacitor/core';

// 定时任务管理：列表（时间/目标/类型/状态/删除）+ 手动新建表单。
// 到点由系统 AlarmManager 拉起：agent 类型启动手机助手执行，notify 类型发提醒通知。
const ScheduledTask = registerPlugin('ScheduledTask');
const hasScheduled = () => Array.isArray(window.Capacitor?.PluginHeaders) && window.Capacitor.PluginHeaders.some(p=>p.name==='ScheduledTask');

function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

function fmtTime(ts) {
  const d = new Date(Number(ts));
  const today = new Date().toDateString() === d.toDateString();
  const time = d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  return today ? `今天 ${time}` : `${d.getMonth()+1}月${d.getDate()}日 ${time}`;
}

export function createScheduledTaskController({ showToast }) {
  const state = { tasks: [], loading: false, formOpen: false, editing: null };

  async function refresh() {
    if (!hasScheduled()) { state.tasks = []; return; }
    try {
      const res = await ScheduledTask.list();
      // 已执行（done）的任务也保留在列表里，只有用户主动删除/让大模型删除才消失；取消态（cancelled）不显示
      state.tasks = (res?.tasks || []).filter(t => t.status !== 'cancelled')
        .sort((a, b) => a.triggerAt - b.triggerAt);
    } catch { state.tasks = []; }
  }

  function html(root) {
    const rows = state.tasks.map(t => {
      const editing = state.editing === t.id;
      const d = new Date(Number(t.triggerAt));
      const pad = n => String(n).padStart(2,'0');
      const dtVal = `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
      if (editing) {
        return `
      <section class="tool-card sched-row editing" data-id="${esc(t.id)}">
        <label class="sched-field"><span>目标</span>
          <textarea class="edit-goal" rows="2">${esc(t.goal)}</textarea>
        </label>
        <label class="sched-field"><span>触发时间</span>
          <input class="edit-dt" type="datetime-local" value="${dtVal}" />
        </label>
        <div class="sched-inline">
          <label class="sched-field"><span>类型</span>
            <select class="edit-type">
              <option value="agent" ${t.type==='agent'?'selected':''}>执行任务</option>
              <option value="notify" ${t.type==='notify'?'selected':''}>提醒通知</option>
            </select>
          </label>
          <label class="sched-field"><span>重复</span>
            <select class="edit-repeat">
              <option value="once" ${t.repeat==='once'?'selected':''}>单次</option>
              <option value="daily" ${t.repeat==='daily'?'selected':''}>每天</option>
            </select>
          </label>
        </div>
        <div class="ocr-actions">
          <button type="button" class="accent-sm" data-save="${esc(t.id)}">保存</button>
          <button type="button" class="glass-btn" data-canceledit="${esc(t.id)}">取消</button>
        </div>
      </section>`;
      }
      return `
      <section class="tool-card sched-row" data-id="${esc(t.id)}">
        <header class="sched-row-head">
          <strong>${esc(fmtTime(t.triggerAt))}</strong>
          <span class="sched-tag ${t.type}">${t.type==='notify'?'提醒':'执行'}</span>
          ${t.repeat==='daily'?'<span class="sched-tag daily">每天</span>':''}
          ${t.status==='done'?'<span class="sched-tag done">已执行</span>':''}
          <button type="button" class="sched-edit" data-edit="${esc(t.id)}">编辑</button>
          <button type="button" class="sched-del" data-del="${esc(t.id)}">删除</button>
        </header>
        <p class="sched-goal">${esc(t.goal)}</p>
      </section>`;
    }).join('');

    const now = new Date(Date.now() + 10 * 60 * 1000);
    const pad = n => String(n).padStart(2, '0');
    const defaultDt = `${now.getFullYear()}-${pad(now.getMonth()+1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`;

    root.innerHTML = `
      <div class="tool-pane sched-tool">
        <p class="page-description">到点自动执行手机操作（打开App/整理信息/导出文件）或发提醒通知；App 被清理后台后闹钟照常触发。</p>
        ${state.formOpen ? `
        <div class="tool-card sched-form">
          <h3>新建定时任务</h3>
          <label class="sched-field"><span>到点做什么</span>
            <textarea id="sched-goal" rows="2" placeholder="例如：打开淘票票看今晚电影场次（留空则为纯提醒）">${''}</textarea>
          </label>
          <label class="sched-field"><span>触发时间</span>
            <input id="sched-dt" type="datetime-local" value="${defaultDt}" />
          </label>
          <div class="sched-inline">
            <label class="sched-field"><span>类型</span>
              <select id="sched-type">
                <option value="agent">执行任务</option>
                <option value="notify">提醒通知</option>
              </select>
            </label>
            <label class="sched-field"><span>重复</span>
              <select id="sched-repeat">
                <option value="once">单次</option>
                <option value="daily">每天</option>
              </select>
            </label>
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
          <p class="muted-note">两种方式创建：① 在「流式对话」里直接说，例如「2分钟后打开淘票票看今晚电影」；② 点上方「新建定时任务」手动添加。</p></div>`}</div>
      </div>`;
    bind(root);
  }

  function bind(root) {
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
      // 精确闹钟权限：未授权时到点可能延迟几分钟。首次保存引导授权一次。
      try {
        const st = await ScheduledTask.exactAlarmStatus();
        if (st?.needsUserGrant && !localStorage.getItem('pocket.sched_exact_prompted')) {
          localStorage.setItem('pocket.sched_exact_prompted', '1');
          const go = await confirmAction('需要「闹钟和提醒」权限', '到点准时执行需要精确闹钟权限', '未授权时任务可能延迟几分钟触发。现在去授权吗？', '去授权');
          if (go) { await ScheduledTask.openExactAlarmSettings(); showToast('授权后回到本页保存任务即可'); }
        }
      } catch { /* ignore */ }
      const goal = root.querySelector('#sched-goal')?.value.trim() || '';
      const dt = root.querySelector('#sched-dt')?.value || '';
      const type = root.querySelector('#sched-type')?.value || 'agent';
      const repeat = root.querySelector('#sched-repeat')?.value || 'once';
      if (!dt) return showToast('请选择触发时间', true);
      const triggerAt = new Date(dt).getTime();
      if (!triggerAt || triggerAt <= Date.now()) return showToast('触发时间必须晚于现在', true);
      const finalGoal = goal.trim() || (type === 'notify' ? '时间到了，请注意查看' : '执行定时任务');
      try {
        const res = await ScheduledTask.schedule({ goal: finalGoal, type, triggerAt, repeat, source: 'manual' });
        if (!res?.ok) throw new Error(res?.error || '创建失败');
        state.formOpen = false;
        await refresh();
        render(root);
        const when = fmtTime(res.triggerAt);
        showToast(`已创建：${when} ${type==='notify'?'提醒':'执行'}`);
      } catch (err) {
        showToast(err?.message || '创建失败', true);
      }
    });
    for (const btn of root.querySelectorAll('[data-del]')) {
      btn.onclick = async () => {
        try { await ScheduledTask.cancel({ id: btn.dataset.del }); } catch { /* ignore */ }
        await refresh();
        render(root);
        showToast('已取消该任务');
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
        const dt = row.querySelector('.edit-dt')?.value || '';
        const type = row.querySelector('.edit-type')?.value || 'agent';
        const repeat = row.querySelector('.edit-repeat')?.value || 'once';
        const triggerAt = new Date(dt).getTime();
        if (!goal) return showToast('目标不能为空', true);
        if (!triggerAt || triggerAt <= Date.now()) return showToast('触发时间必须晚于现在', true);
        try { await ScheduledTask.cancel({ id: btn.dataset.save }); } catch { /* ignore */ }
        try {
          await ScheduledTask.schedule({ goal, type, triggerAt, repeat, source: 'manual' });
          state.editing = null;
          await refresh();
          render(root);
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
  return { renderScheduled: render };
}
