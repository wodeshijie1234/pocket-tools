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
  const state = { tasks: [], loading: false, formOpen: false };

  async function refresh() {
    if (!hasScheduled()) { state.tasks = []; return; }
    try {
      const res = await ScheduledTask.list();
      state.tasks = (res?.tasks || []).filter(t => t.status === 'pending')
        .sort((a, b) => a.triggerAt - b.triggerAt);
    } catch { state.tasks = []; }
  }

  function html(root) {
    const rows = state.tasks.map(t => `
      <section class="tool-card sched-row" data-id="${esc(t.id)}">
        <header class="sched-row-head">
          <strong>${esc(fmtTime(t.triggerAt))}</strong>
          <span class="sched-tag ${t.type}">${t.type==='notify'?'提醒':'执行'}</span>
          ${t.repeat==='daily'?'<span class="sched-tag daily">每天</span>':''}
          <button type="button" class="sched-del" data-del="${esc(t.id)}">删除</button>
        </header>
        <p class="sched-goal">${esc(t.goal)}</p>
      </section>`).join('');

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
  }

  async function render(root) {
    await refresh();
    html(root);
  }
  return { renderScheduled: render };
}
