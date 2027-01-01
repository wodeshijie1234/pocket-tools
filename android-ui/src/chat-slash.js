// 智能体输入框：placeholder 文案与「/ 加载技能」面板
// 已安装 skills 直接在面板顶部列出；指令只保留 App 已有能力：新对话 / 开启计划模式 / 开启开发工具 / 查看已有的 MCP 服务。
// 选中技能或指令后：技能与文本类指令填入输入框由用户补完再发送；动作类指令直接执行。
import { listWorkspaceSkills } from './agent-kit.js';

export const CHAT_PLACEHOLDER = '+添加文件或设置项目路径，@带上其他会话，/加载技能';

// run: 动作标识（new-thread 在本模块内处理，其余交给 chat.js 的 onRun）
// keys: 英文 / 拼音别名，方便 /jh、/kf、/mcp、/jn 这类快速筛选
export const SLASH_COMMANDS = [
  { name: '新对话', desc: '新建一个空白会话，开始新话题', icon: 'new', run: 'new-thread', keys: ['new', 'xdh', 'xinduihua', 'xinhuati', '新会话'] },
  { name: '开启计划模式', desc: '先只读调研出方案，回复「批准执行」后再动手', icon: 'plan', run: 'plan-mode', keys: ['plan', 'jh', 'jihua', 'jihuamoshi', '计划', '计划模式'] },
  { name: '开启开发工具', desc: '读写工作副本、抓日志截屏、打包轻应用', icon: 'dev', run: 'dev-tools', keys: ['dev', 'kf', 'kaifa', 'kaifagongju', '开发', '开发工具'] },
  { name: '查看已有的 MCP 服务', desc: '列出当前站点已配置的远程 MCP 服务', icon: 'mcp', run: 'mcp-list', keys: ['mcp', 'mcpfw', 'fw', 'fuwu', '服务'] }
];

const ICONS = {
  new: '<path d="M21 11.5a8.4 8.4 0 0 1-8.5 8.3 8.6 8.6 0 0 1-3.8-.9L3 20.5l1.7-4.9A8.2 8.2 0 0 1 4 11.5 8.4 8.4 0 0 1 12.5 3 8.4 8.4 0 0 1 21 11.5z"/><path d="M12 8.5v6M9 11.5h6"/>',
  plan: '<path d="M9 4.5h6a1 1 0 0 1 1 1v1H8v-1a1 1 0 0 1 1-1z"/><path d="M5 6.5h14a1.5 1.5 0 0 1 1.5 1.5v11a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 19V8A1.5 1.5 0 0 1 5 6.5z"/><path d="M8 11.5l2.2 2.2L15.5 8.5"/><path d="M8 17h8"/>',
  dev: '<path d="M8.5 8L4 12l4.5 4"/><path d="M15.5 8L20 12l-4.5 4"/><path d="M13.5 6l-3 12"/>',
  mcp: '<path d="M9 3v6M15 3v6"/><path d="M6.5 9h11v3.5a5.5 5.5 0 0 1-11 0z"/><path d="M12 18v3"/>',
  skill: '<path d="M12 3l1.8 4.8L18.6 9l-4.8 1.8L12 15.6l-1.8-4.8L5.4 9l4.8-1.2L12 3z"/><path d="M18.5 15.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8.8-2z"/>',
  chevron: '<path d="M9 6l6 6-6 6"/>'
};

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const svgIcon = name => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ICONS.skill}</svg>`;

/** 通用指令说明弹窗：标题 + 说明 + 分组列表（供 MCP / skills 列表复用） */
export function showSlashDialog({ title, hint = '', sections = [] }) {
  const dlg = document.createElement('dialog');
  dlg.className = 'tool-dialog slash-help';
  const itemHtml = it =>
    `<li><span class="slash-ico slash-ico-sm${it.skill ? ' is-skill' : ''}" aria-hidden="true">${svgIcon(it.icon || 'skill')}</span>` +
    `<div><b>${esc(it.title)}</b><span>${esc(it.desc || '')}</span></div></li>`;
  const body = sections.map(sec => {
    const items = sec.items || [];
    const count = items.length ? `<em>共 ${items.length} 个</em>` : '';
    const inner = items.length ? items.map(itemHtml).join('') : `<li class="slash-help-empty">${esc(sec.empty || '暂无内容')}</li>`;
    return `<div class="slash-sec slash-help-sec"><span>${esc(sec.label)}</span>${count}</div><ul class="slash-help-list">${inner}</ul>`;
  }).join('');
  dlg.innerHTML = `<header><h2>${esc(title)}</h2><button type="button" class="slash-help-close" aria-label="关闭">×</button></header>` +
    `<div class="slash-help-body">${hint ? `<p class="slash-help-hint">${hint}</p>` : ''}${body}</div>`;
  document.body.appendChild(dlg);
  const closeDlg = () => { if (dlg.open) dlg.close(); };
  dlg.querySelector('.slash-help-close').onclick = closeDlg;
  dlg.onclick = e => { if (e.target === dlg) closeDlg(); };
  dlg.onclose = () => dlg.remove();
  dlg.tabIndex = -1;
  dlg.showModal();
  // 打开时把焦点放在弹窗本身，避免关闭按钮一出现就带上焦点描边
  try { dlg.focus({ preventScroll: true }); } catch { /* ignore */ }
  return dlg;
}

export function bindChatSlash({ input, form, pane, getProjectDir, onNewThread, onRun } = {}) {
  if (!input || !form || input.dataset.slashBound === '1') return;
  input.dataset.slashBound = '1';

  const panel = document.createElement('div');
  panel.className = 'slash-panel';
  panel.id = 'chat-slash-panel';
  panel.hidden = true;
  panel.setAttribute('role', 'listbox');
  panel.setAttribute('aria-label', '调用技能与指令');
  form.insertBefore(panel, form.firstChild);

  let opened = false;
  let items = [];
  let active = 0;
  let skills = null;
  let loading = false;

  const query = () => {
    const v = String(input.value || '');
    if (!v.startsWith('/') || /\s/.test(v)) return null;
    return v.slice(1);
  };

  function setInput(v) {
    input.value = v;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    try { input.focus(); input.setSelectionRange(v.length, v.length); } catch { /* ignore */ }
  }

  const matchCmd = (c, q) => !q || c.name.toLowerCase().includes(q) || c.desc.toLowerCase().includes(q) || (c.keys || []).some(k => k.includes(q));
  const matchSkill = (s, q) => !q || s.name.toLowerCase().includes(q) || String(s.description || '').toLowerCase().includes(q);

  function itemHtml(it, i) {
    const isSkill = it.kind === 'skill';
    const tail = isSkill
      ? '<span class="slash-kind">技能</span>'
      : (it.chevron ? `<span class="slash-chev" aria-hidden="true">${svgIcon('chevron')}</span>` : '');
    return `<button type="button" class="slash-item${i === active ? ' is-active' : ''}${it.danger ? ' is-danger' : ''}" data-slash-index="${i}" role="option" aria-selected="${i === active}" tabindex="-1">` +
      `<span class="slash-ico${isSkill ? ' is-skill' : ''}" aria-hidden="true">${svgIcon(isSkill ? 'skill' : it.icon)}</span>` +
      `<span class="slash-main"><strong>${esc(it.name)}</strong><small>${esc(it.desc || '')}</small></span>` +
      tail + '</button>';
  }

  function renderPanel() {
    const q = String(query() || '').trim().toLowerCase();
    const cmds = SLASH_COMMANDS.filter(c => matchCmd(c, q));
    const sk = (skills || []).filter(s => matchSkill(s, q)).slice(0, 20);
    // 已安装 skills 置顶，其次才是指令
    items = [
      ...sk.map(s => ({ kind: 'skill', name: s.name, desc: s.description || '' })),
      ...cmds.map(c => ({ kind: 'cmd', ...c }))
    ];
    if (active >= items.length) active = Math.max(0, items.length - 1);
    if (active < 0) active = 0;

    const secSkills = `<div class="slash-sec slash-sec-top"><span>已安装技能</span>${skills && skills.length > 20 ? `<em>共 ${skills.length} 个</em>` : ''}</div>`;
    const secCmds = '<div class="slash-sec"><span>指令</span></div>';
    const skillsMore = loading && !q
      ? '<div class="slash-empty">正在读取已安装技能…</div>'
      : (skills && !skills.length && !q ? '<div class="slash-empty">还没有安装技能：把技能文件夹放进工作区 skills/ 就会出现在这里</div>' : '');

    let html = '';
    let idx = 0;
    if (q) {
      if (sk.length) html += secSkills + sk.map(s => itemHtml({ kind: 'skill', name: s.name, desc: s.description || '' }, idx++)).join('');
      if (cmds.length) html += secCmds + cmds.map(c => itemHtml({ kind: 'cmd', ...c }, idx++)).join('');
      if (!items.length) html += `<div class="slash-empty">没有匹配「${esc(q)}」的技能或指令</div>`;
    } else {
      html += secSkills + (sk.length ? sk.map(s => itemHtml({ kind: 'skill', name: s.name, desc: s.description || '' }, idx++)).join('') : skillsMore);
      if (cmds.length) html += secCmds + cmds.map(c => itemHtml({ kind: 'cmd', ...c }, idx++)).join('');
    }
    panel.innerHTML = html;
  }

  async function loadSkills() {
    if (skills !== null || loading) return;
    loading = true;
    try { skills = await listWorkspaceSkills(getProjectDir?.() || ''); } catch { skills = []; }
    loading = false;
    if (opened) renderPanel();
  }

  function onDocKey(e) {
    if (!opened) return;
    if (!input.isConnected) { close(); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!items.length) return;
      e.preventDefault();
      e.stopPropagation();
      active = (active + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length;
      renderPanel();
      panel.querySelector('.slash-item.is-active')?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      if (!items.length) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      pick(items[active]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      close();
    }
  }

  function onDocOutside(e) {
    if (!opened) return;
    if (panel.contains(e.target) || e.target === input) return;
    close();
  }

  function open() {
    if (!opened) {
      opened = true;
      panel.hidden = false;
      pane?.classList.add('has-slash');
      document.addEventListener('keydown', onDocKey, true);
      document.addEventListener('pointerdown', onDocOutside, true);
    }
    void loadSkills();
    renderPanel();
  }

  function close() {
    if (!opened) return;
    opened = false;
    panel.hidden = true;
    pane?.classList.remove('has-slash');
    document.removeEventListener('keydown', onDocKey, true);
    document.removeEventListener('pointerdown', onDocOutside, true);
  }

  function resetSlashText() {
    if (String(input.value || '').startsWith('/')) setInput('');
  }

  function pick(it) {
    if (!it) return;
    if (it.kind === 'skill') {
      close();
      setInput(`使用技能「${it.name}」：`);
      return;
    }
    if (it.run === 'new-thread') {
      close();
      resetSlashText();
      onNewThread?.();
      return;
    }
    if (it.run) {
      close();
      resetSlashText();
      onRun?.(it.run, it);
    }
  }

  input.addEventListener('input', () => {
    if (query() === null) { close(); return; }
    active = 0;
    if (!opened) open(); else renderPanel();
  });
  panel.addEventListener('mousedown', e => e.preventDefault());
  panel.addEventListener('click', e => {
    const b = e.target.closest('[data-slash-index]');
    if (!b) return;
    e.preventDefault();
    pick(items[Number(b.dataset.slashIndex)]);
  });
}
