import {registerPlugin} from '@capacitor/core';
import {createElement,ChevronRight,Palette,Bell,BatteryCharging,ShieldCheck,Database,SlidersHorizontal,Info,
  Check,ArrowUpFromLine,ArrowDownToLine,Trash2,MessagesSquare,Clapperboard,Activity,CalendarDays,Trophy,LockKeyhole,
  RefreshCw,Sparkles,FileText,Cpu,FolderOpen,UserRound,Lightbulb,Bug} from 'lucide';
import {choices,prefs,setPref,onDevice,Device} from './system-preferences.js';
import {WORK_MODES,workMode,setWorkMode,loadWorkspaceContext,loadPersonalize,savePersonalize,writeMemory,REPLY_STYLES,readSkill,readWorkspaceFile,DevTools,DEFAULT_PERSONALIZE} from './agent-kit.js';
import {listInstalledSkills,removeSkill} from './skill-market.js';
import {listProjects,removeProject,storageStatus,openAllFilesSettings} from './projects.js';
import {clearRecentTools} from './tool-usage.js';
import {librarySummary} from './library.js';
import {attachmentSummary} from './chat-files.js';
import {confirmAction,bindChoices} from './tool-dialogs.js';
import {exportData,restoreData} from './settings-backup.js';
import {APP_VERSION,showChangelogModal} from './release-notes.js';
import {AGENT_CAPABILITY_GROUPS,FEEDBACK_EMAILS,capabilityStats} from './agent-capabilities.js';
import {checkForOtaUpdate,readOtaConfig,saveOtaConfig} from './ota-updater.js';
import {probeHttp} from './net-bridge.js';

const PhoneAgent = registerPlugin('PhoneAgent');
const ScheduledTask = registerPlugin('ScheduledTask');
const WAKE_WORD_KEY = 'pocket.voice.wake_word.v1';
const getWakeWordCfg = () => {
  try {
    const raw = JSON.parse(localStorage.getItem(WAKE_WORD_KEY) || 'null');
    if (raw && typeof raw === 'object') return { enabled: Boolean(raw.enabled), phrase: String(raw.phrase || '').trim() || '小袋小袋' };
  } catch { /* ignore */ }
  return { enabled: false, phrase: '小袋小袋' };
};
const setWakeWordCfg = async cfg => {
  const next = { enabled: Boolean(cfg?.enabled), phrase: String(cfg?.phrase || '').trim() || '小袋小袋' };
  if (!window.Capacitor?.PluginHeaders?.some(p => p.name === 'PhoneAgent')) return null;
  try {
    if (next.enabled) {
      const st = await PhoneAgent.getStatus();
      if (!st.micGranted && !(await PhoneAgent.requestMicPermission())?.granted) return { micGranted: false };
    }
    const res = await PhoneAgent.setWakeWordConfig(next);
    if (!res?.ok || (next.enabled && res.micGranted === false)) return null;
    localStorage.setItem(WAKE_WORD_KEY, JSON.stringify(next));
    return { ...next, micGranted: res.micGranted, listening: Boolean(res.listening) };
  } catch { return null; }
};

const REPO_SLUG = 'cc-catch-org/pocket-tools';
const bundledLogins = ['cc-pocket','wodeshijie1234'];
const contributorKey = 'pocket.contributors.profiles.v1';
let syncingContributors;
const validLogins = list => Array.isArray(list) && list.length && list.length<=12 &&
  list.every(login=>typeof login==='string' && /^[a-z0-9-]{1,39}$/i.test(login));
function readContributors() {
  try {
    const data = JSON.parse(localStorage.getItem(contributorKey));
    if (validLogins(data?.logins) && Number.isFinite(data.at) && data.at<=Date.now()) return data;
  } catch { /* Use bundled profiles when storage is unavailable. */ }
  return {logins:bundledLogins,at:0};
}
let contributors = readContributors();

function escAttr(v) {
  return String(v ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function renderContributorRows(box) {
  box.innerHTML = contributors.logins.map(login=>
    `<a class="sys-item sys-contrib-item" href="https://github.com/${login}" target="_blank" rel="noopener noreferrer">
      <span class="sys-contrib-avatar" aria-hidden="true">${login[0].toUpperCase()}<img alt=""></span>
      <span class="sys-label"><strong>${login}</strong></span>
      <span class="sys-value">GitHub</span>${icon(ChevronRight)}</a>`).join('');
  box.querySelectorAll('img').forEach((img,i)=>{
    const login=contributors.logins[i];
    img.onerror=()=>img.remove();
    img.src=bundledLogins.includes(login) ? '/contributors/'+login+'.webp' : 'https://github.com/'+login+'.png?size=96';
  });
}

async function syncContributors() {
  const res=await probeHttp({
    url:`https://api.github.com/repos/${REPO_SLUG}/contributors?per_page=12`,
    headers:{Accept:'application/vnd.github+json','User-Agent':'PocketTools/'+APP_VERSION},timeoutMs:8000
  });
  if (!res?.ok) return;
  const logins=JSON.parse(res.body).map(user=>user.login);
  if (!validLogins(logins)) return;
  contributors={at:Date.now(),logins};
  try {localStorage.setItem(contributorKey,JSON.stringify(contributors));} catch { /* in-memory only */ }
}

async function loadRepoContributors(pane) {
  const box=pane.querySelector('#about-contributors');
  renderContributorRows(box);
  if (Date.now()-contributors.at < 300000) return;
  syncingContributors ??= syncContributors().catch(()=>{}).finally(()=>{syncingContributors=null;});
  await syncingContributors;
  if (box.isConnected && contributors.at) renderContributorRows(box);
}

const voiceKey='pocket.voice.sensitivity.v1';
const voiceLevels=['灵敏','均衡','强抗干扰'];
const nativeVoice=()=>window.Capacitor?.PluginHeaders?.some(p=>p.name==='PhoneAgent');
let voiceLevel=1,voiceRevision=0;
try {
  const saved=localStorage.getItem(voiceKey);
  if (/^[012]$/.test(saved)) voiceLevel=Number(saved);
} catch { /* default */ }
function displayVoiceLevel(pane,level) {
  if (!Number.isInteger(level) || !voiceLevels[level]) return;
  voiceLevel=level;
  try {localStorage.setItem(voiceKey,String(level));} catch { /* native preferences still apply */ }
  for(const b of pane.querySelectorAll('[data-voice-level]')) b.setAttribute('aria-pressed',String(Number(b.dataset.voiceLevel)===level));
}

export const settingsTitles={settings:'设置',agent:'Agent 中心',workspace:'技能、规则与记忆',personalize:'个性化',brain:'控机大脑方案',auth:'系统与授权管理',appearance:'外观与偏好',notices:'通知管理',background:'后台与巡检',
  privacy:'隐私与安全',storage:'存储与备份',capabilities:'Agent 能力与反馈',diagnostics:'日志诊断',general:'通用设置',about:'关于与更新'};
const version=APP_VERSION;
const icon=shape=>createElement(shape,{'aria-hidden':'true','stroke-width':1.7}).outerHTML;
const bytes=n=>n>=1048576?(n/1048576).toFixed(1)+' MB':n>=1024?(n/1024).toFixed(1)+' KB':n+' B';
const size=(key,legacy)=>((localStorage.getItem(key)??(legacy?localStorage.getItem(legacy):''))||'').length*2;
const state=flag=>flag?'已开启':'已关闭';
const section=(title,content,note='')=>`<section class="sys-section">${title?`<h3 class="chengkong-section">${title}</h3>`:''}<div class="chengkong-group">${content}</div>${note?`<p class="sys-note">${note}</p>`:''}</section>`;
const glyph=(symbol,color='blue')=>symbol?`<span class="chengkong-symbol ${color}">${icon(symbol)}</span>`:'';
const label=(title,note='')=>`<span class="sys-label"><strong>${title}</strong>${note?`<small>${note}</small>`:''}</span>`;
const row=(title,value='',action='',note='',symbol,color,extra='')=>{
  const tag=action?'button':'div';
  return `<${tag} class="sys-item" ${action?`type="button" data-sys="${action}"`:''} ${extra}>${glyph(symbol,color)}${label(title,note)}<span class="sys-value">${value}</span>${action?icon(ChevronRight):''}</${tag}>`;
};
const toggle=(key,title,checked,note='',disabled=false)=>`<button type="button" role="switch" aria-checked="${checked}" data-switch="${key}" class="sys-item" ${disabled?'disabled':''}>${label(title,note)}<i class="sys-toggle"></i></button>`;
const choice=(p,key,title)=>`<div class="sys-option"><strong>${title}</strong><div class="sys-pick" role="group" aria-label="${title}">${Object.entries(choices[key]).map(([id,name])=>`<button type="button" aria-pressed="${p[key]===id}" data-pref-choice="${key}" data-value="${id}">${name}</button>`).join('')}</div></div>`;
const categories=(name,symbol,color,note)=>row(settingsTitles[name],'','navigate',note,symbol,color,'data-q-tool="'+name+'"');
const voiceHelpBtn=(id,title)=>`<button type="button" class="sys-help-title" data-sys-help="${id}"><span>${title}</span><i class="sys-help-dot" aria-hidden="true">?</i></button>`;
// Agent 中心各设置项的「?」说明（收起长说明，点问号再展开看）
const AGENT_HELP = {
  personalize: { title: '个性化', body: '设置助手怎么称呼你、怎么称呼它、回复风格，以及给助手的长期指令、人设和长期记忆。点进去逐项修改。' },
  workMode: { title: '工作模式', body: '默认：直接执行并调用工具。\n计划：先只读调研、出方案，等你回复「批准执行」后再动手。\n问答：只回答，不调用任何工具。\n对话输入框旁也能随时切换。' },
  devTools: { title: '开发工具', body: '开启后，助手可读写 App 私有目录里的「工作副本」（代码/配置/工作区文件），可抓本机日志、截屏，并在工作副本里打包 HTML/JS 轻应用。\n工作副本根目录的 AGENTS.md（项目规则）、skills/<名称>/SKILL.md（技能包）、MEMORY.md（长期记忆）会自动带入对话；改写前自动创建检查点，可在对话里要求回退。\n开关按站点分别保存。' },
  projects: { title: '本地项目文件夹', body: '在侧边栏「对话」里新建项目并指定手机上的任意文件夹作为项目根。\n项目组下的话题，其文件读写、生图保存、检查点与轻应用打包都以该文件夹为根。\n需先在系统设置里打开「所有文件访问权限」。' },
  mcp: { title: 'MCP 服务器（远程工具）', body: '每行填一个，两种写法都行：\n· 名称=https://example.com/mcp\n· 名称=https://example.com/mcp | Authorization=Bearer 你的令牌（需要鉴权的服务，竖线后接请求头 key=value，多个用竖线隔开）\n保存后对话时会自动读取对方工具列表并由助手按需调用（支持 JSON 与 SSE 响应）。\n未填写或连不上时静默跳过，不影响正常对话。只填写你信任的服务器。' },
  workspace: { title: '技能、规则与记忆', body: '这三项都放在工作副本根目录里，助手可读写：\n· AGENTS.md / CLAUDE.md：项目规则（自动带入对话）\n· skills/<名称>/SKILL.md：技能包（按需加载）\n· MEMORY.md：长期记忆（跨会话保留）' },
  capabilities: { title: '能力与反馈', body: '查看已实现与规划中的 Agent 能力清单，提交功能建议或 Bug 反馈。' },
  persName: { title: '称呼与名字', body: '「助手对你的称呼」：对话里助手怎么称呼你。\n「助手的名字」：你想怎么叫这个助手。\n改完立刻生效，之后的回复与任务都会用新的称呼。' },
  persStyle: { title: '回复风格', body: '选择助手回复的默认语气（如务实直接、轻松活泼等）。\n只影响表达方式，不影响助手能做什么事；在对话里临时提出「说得简短点/详细点」也随时覆盖它。' },
  persStarters: { title: '首页任务推荐', body: '开启后，对话首页欢迎区会展示 4 张任务示例卡片（查短信汇总、画动画、设定时提醒、AI 热榜），点一下即可填入输入框。\n关闭后首页只保留问候语，保持清爽。' },
  persInstructions: { title: '给助手的指令', body: '写下你希望助手一直遵守的要求——每次对话和任务都会默认生效，相当于长期的「工作要求」。\n已预置一份适合手机智能体的默认内容，可直接修改或清空；个人偏好（语气、格式、业务约定）都可以写在这里。\n内容存在本机，不会上传到除了对话模型以外的任何地方。' },
  persPersona: { title: '人设设定', body: '设定助手的身份、性格与表达风格，对所有回复生效。\n已预置一份适合手机智能体的默认内容，可直接修改或清空；人设与「给助手的指令」叠加生效，冲突时指令优先。' },
  persMemory: { title: '长期记忆', body: '跨会话保存的重要信息与结论，助手在对话中会参考这些记忆。\n每条记忆一行、以「- [日期]」开头；可随时查看、编辑或删除。清空即遗忘。' }
};
const helpDot = (key) => `<button type="button" class="sys-help-dot is-btn" data-sys-help="${escAttr(key)}" aria-label="说明">?</button>`;
function showVoiceHelpDialog(topic) {
  const wake = getWakeWordCfg();
  const map = {
    wakeWord: {
      title: '语音唤醒词模式',
      body: `采用本地离线 Sherpa-ONNX 引擎监听（0 流量、0 API 费用），外放时自动隔离。安静后喊「${wake.phrase}」即可秒唤醒。`
    },
    wakePhrase: {
      title: '自定义唤醒词',
      body: '支持用逗号分隔多个唤醒词（如「小袋小袋,你好口袋」）。喊醒后可持续对话，说「退下」可回到静默待命。'
    },
    voiceLevel: {
      title: '语音灵敏度',
      body: '安静时选「灵敏」，日常选「均衡」，嘈杂环境选「强抗干扰」。所有档位都会隔离外放声音；播放时点波形或悬浮条的「语音」，等显示「正在聆听」后再说。'
    }
  };
  const info = AGENT_HELP[topic] || map[topic];
  if (!info) return;
  const dlg = document.createElement('dialog');
  dlg.className = 'sys-help-dialog';
  dlg.innerHTML = `<div class="sys-help-card">
    <header><h3>${escAttr(info.title)}</h3><button type="button" data-help-close aria-label="关闭">×</button></header>
    <p style="white-space:pre-line">${escAttr(info.body)}</p>
    <div class="sys-help-foot"><button type="button" class="sys-hero-btn is-primary" data-help-close>知道了</button></div>
  </div>`;
  dlg.addEventListener('click', e => {
    if (e.target === dlg || e.target.closest('[data-help-close]')) dlg.close();
  });
  dlg.onclose = () => dlg.remove();
  document.body.appendChild(dlg);
  dlg.showModal();
}
function showAgentProjectsDialog(onChanged, toast) {
  const projects = listProjects();
  if (!projects.length) return;
  const dlg = document.createElement('dialog');
  dlg.className = 'sys-help-dialog agent-proj-dialog';
  dlg.innerHTML = `<div class="sys-help-card agent-proj-card">
    <header><h3>本地项目文件夹（${projects.length}）</h3><button type="button" data-proj-close aria-label="关闭">×</button></header>
    <div class="agent-proj-list">${projects.map(p =>
      `<div class="sys-item agent-proj" data-agent-proj-row="${escAttr(p.id)}">${glyph(FolderOpen,'teal')}<span class="sys-label agent-ellip"><strong>${escAttr(p.name)}</strong><small>${escAttr(p.dir)}</small></span><button type="button" class="agent-link-btn" data-sys="agent-project-remove" data-agent-project="${escAttr(p.id)}">移除</button></div>`
    ).join('')}</div>
    <div class="sys-help-foot"><button type="button" class="sys-hero-btn is-primary" data-proj-close>关闭</button></div>
  </div>`;
  dlg.addEventListener('click', e => {
    if (e.target === dlg || e.target.closest('[data-proj-close]')) { dlg.close(); return; }
    const rm = e.target.closest('[data-sys="agent-project-remove"]');
    if (rm) {
      const id = rm.dataset.agentProject || '';
      const p = listProjects().find(x => x.id === id);
      if (!p) return;
      (async () => {
        if (!await confirmAction('移除这个项目分组？', p.name, '只移除侧边栏里的项目分组，不会删除手机文件夹里的文件；该组下的话题会回到「未分组对话」。', '移除')) return;
        const r = await removeProject(id);
        if (!r.ok) { if (typeof toast === 'function') toast(r.error || '移除失败', true); return; }
        const row = dlg.querySelector(`[data-agent-proj-row="${id}"]`);
        if (row) row.remove();
        const rest = listProjects();
        const h = dlg.querySelector('.agent-proj-card h3');
        if (h) h.textContent = `本地项目文件夹（${rest.length}）`;
        if (!rest.length) dlg.close();
      })();
    }
  });
  dlg.onclose = () => { dlg.remove(); try { onChanged?.(); } catch {} };
  document.body.appendChild(dlg);
  dlg.showModal();
}
const appOnly='请在手机 App 内设置';
const deviceOnly=(title,note='')=>row(title,'手机端', '',note);
function home(p,alerts,net){
  const wake=getWakeWordCfg();
  return [
    `<section class="sys-hero-card">
      <div class="sys-hero-top">
        <img class="sys-hero-icon" src="/app-icon.svg" alt="" />
        <div class="sys-hero-meta">
          <div class="sys-hero-title"><strong>口袋妖怪</strong><span class="sys-ver-pill">v${version}</span></div>
          <small>全能 AI 助手 · 本地存储隐私安全</small>
        </div>
      </div>
    </section>`,
    section('Agent',
      categories('agent',Sparkles,'blue','')),
    section('语音与唤醒',
      `<div class="sys-item sys-item-split">${voiceHelpBtn('wakeWord','语音唤醒词模式')}<button type="button" role="switch" aria-checked="${wake.enabled}" data-switch="wakeWord" class="sys-toggle-hit" aria-label="语音唤醒词模式"><i class="sys-toggle"></i></button></div>`+
      `<div class="sys-item sys-item-split">${voiceHelpBtn('wakePhrase','自定义唤醒词')}<button type="button" class="sys-row-hit" data-sys="wake-phrase"><span class="sys-value">${escAttr(wake.phrase)}</span>${icon(ChevronRight)}</button></div>`+
      `<div class="sys-option">${voiceHelpBtn('voiceLevel','语音灵敏度')}
      <div class="sys-pick" role="group" aria-label="语音灵敏度">${voiceLevels.map((name,i)=>
        `<button type="button" data-voice-level="${i}" aria-pressed="${i===voiceLevel}">${name}</button>`).join('')}</div></div>`),
    (() => {
      const brain = readBrainStore();
      const activeProf = brainProfile(brain);
      const currentName = activeProf ? activeProf.name : '内置智谱（默认）';
      return section('控机大脑',
        toggle('customBrain', '自定义控机大脑', brain.enabled,
          brain.enabled ? `已启用 · 当前方案：${currentName}` : '关闭时使用内置默认控机大脑') +
        (brain.enabled ? row('控机大脑方案', currentName, 'brain-open', '', Cpu, 'violet') : ''));
    })() +
    section('系统与偏好',
      categories('auth',ShieldCheck,'teal','5 项核心权限、Shizuku 后台虚拟屏与防杀保活')+
      categories('appearance',Palette,'violet',`${choices.theme[p.theme]}配色 · ${choices.mode[p.mode]} · 界面密度${choices.font[p.font]} · 回复文字${choices.replyFont[p.replyFont]}`)+
      categories('notices',Bell,'ochre',`模型${state(alerts.ai)} · 站点${state(alerts.http)}`)),
    section('反馈与建议',
      `<button type="button" class="sys-item" data-cap-fb="feature">${glyph(Lightbulb,'ochre')}${label('功能建议','希望新增或优化的功能，直接告诉开发者')}<span class="sys-value">去填写</span>${icon(ChevronRight)}</button>`+
      `<button type="button" class="sys-item" data-cap-fb="bug">${glyph(Bug,'rose')}${label('Bug 反馈','遇到问题可附带诊断日志一起发送')}<span class="sys-value">去反馈</span>${icon(ChevronRight)}</button>`),
    section('日志、安全与关于',
      categories('diagnostics',FileText,'teal','每次任务完整链路日志，支持一键导出排障')+
      categories('privacy',ShieldCheck,'blue','应用锁、防截屏与首页预览保护')+
      categories('storage',Database,'rose','空间统计、清缓存与加密备份')+
      categories('about',Info,'violet',`检查更新（当前 v${version}）、更新日志与贡献者`)),
    feedbackDialogHtml()
  ].join('');
};
const CUSTOM_BRAIN_KEY = 'pocket.custom_brain.v1';
const BRAIN_DEFAULT = 'default';
// 添加方案时的一键推荐：只预填接口地址与模型，Key 由用户自己填
const BRAIN_PRESETS = [
  { id: 'deepseek', name: 'DeepSeek · 最快', textUrl: 'https://api.deepseek.com', textModel: 'deepseek-chat', visionUrl: '', visionModel: '' },
  { id: 'qwen', name: '通义千问', textUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', textModel: 'qwen-plus', visionUrl: '', visionModel: 'qwen-vl-plus' },
  { id: 'zhipu', name: '智谱 BigModel', textUrl: 'https://open.bigmodel.cn/api/paas/v4', textModel: 'glm-4-flash', visionUrl: '', visionModel: 'glm-4v-flash' },
  { id: 'custom', name: '自定义', textUrl: '', textModel: '', visionUrl: '', visionModel: '' }
];
function readBrainStore() {
  let raw = null;
  try { raw = JSON.parse(localStorage.getItem(CUSTOM_BRAIN_KEY) || 'null'); } catch { /* ignore */ }
  const store = {
    enabled: Boolean(raw?.enabled),
    activeId: typeof raw?.activeId === 'string' && raw.activeId ? raw.activeId : BRAIN_DEFAULT,
    profiles: []
  };
  if (Array.isArray(raw?.profiles)) {
    store.profiles = raw.profiles.filter(x => x && typeof x === 'object' && x.id).map(x => ({
      id: String(x.id), name: String(x.name || '未命名方案'),
      textUrl: String(x.textUrl || ''), textKey: String(x.textKey || ''), textModel: String(x.textModel || ''),
      visionUrl: String(x.visionUrl || ''), visionKey: String(x.visionKey || ''), visionModel: String(x.visionModel || '')
    }));
  } else if (raw && (raw.textUrl || raw.textKey || raw.textModel || raw.visionModel)) {
    // 旧版单套配置 → 迁移为一个自定义方案，不丢已有配置
    store.profiles = [{
      id: 'legacy', name: '我的自定义方案',
      textUrl: String(raw.textUrl || ''), textKey: String(raw.textKey || ''), textModel: String(raw.textModel || ''),
      visionUrl: String(raw.visionUrl || ''), visionKey: String(raw.visionKey || ''), visionModel: String(raw.visionModel || '')
    }];
    store.activeId = 'legacy';
  }
  if (store.activeId !== BRAIN_DEFAULT && !store.profiles.some(x => x.id === store.activeId)) store.activeId = BRAIN_DEFAULT;
  return store;
}
const brainProfile = store => store.profiles.find(x => x.id === store.activeId) || null;
// 实际生效给原生控机的配置：总开关关闭、或选中默认方案（内置智谱）时 enabled=false
function brainEffective(store) {
  const p = brainProfile(store);
  const on = store.enabled && !!p;
  return {
    enabled: on,
    textUrl: on ? p.textUrl : '', textKey: on ? p.textKey : '', textModel: on ? p.textModel : '',
    visionUrl: on ? p.visionUrl : '', visionKey: on ? p.visionKey : '', visionModel: on ? p.visionModel : ''
  };
}
async function saveBrainStore(store) {
  const eff = brainEffective(store);
  try { localStorage.setItem(CUSTOM_BRAIN_KEY, JSON.stringify({ enabled: store.enabled, activeId: store.activeId, profiles: store.profiles, textUrl: eff.textUrl, textKey: eff.textKey, textModel: eff.textModel, visionUrl: eff.visionUrl, visionKey: eff.visionKey, visionModel: eff.visionModel })); } catch { /* ignore */ }
  try { await PhoneAgent.setCustomBrainConfig?.(eff); } catch { /* 非原生环境忽略 */ }
}

function brainPanelHtml() {
  const brain = readBrainStore();
  const opt = (id, name, sub, tag = '') => `<button type="button" role="radio" aria-checked="${brain.activeId === id}" data-sys="brain-pick" data-brain-id="${escAttr(id)}" class="brain-opt${brain.activeId === id ? ' is-active' : ''}"><span class="brain-radio" aria-hidden="true"></span><span class="brain-main"><strong>${escAttr(name)}${tag ? ` <em class="brain-tag">${escAttr(tag)}</em>` : ''}</strong><small>${escAttr(sub)}</small></span></button>`;
  const rows = opt(BRAIN_DEFAULT, '内置智谱', '内置默认模型 · 开箱即用，无需配置', '默认') + brain.profiles.map(p => `<div class="brain-row">${opt(p.id, p.name, (p.textModel || '未填模型') + (p.textUrl ? ' · ' + p.textUrl.replace(/^https?:\/\//, '') : ''))}<span class="brain-row-acts"><button type="button" data-sys="brain-edit" data-brain-id="${escAttr(p.id)}" aria-label="编辑方案 ${escAttr(p.name)}">编辑</button><button type="button" data-sys="brain-del" data-brain-id="${escAttr(p.id)}" aria-label="删除方案 ${escAttr(p.name)}">删除</button></span></div>`).join('');
  return `<div class="brain-panel"><div class="brain-list" role="radiogroup" aria-label="控机大脑方案">${rows}</div><div class="brain-foot"><button type="button" class="accent-sm" data-sys="brain-add">＋ 添加自定义方案</button><span class="brain-note">可添加多个方案并随时切换，默认方案始终是内置智谱</span></div></div>`;
}
function brainPage() {
  const brain = readBrainStore();
  const activeProf = brainProfile(brain);
  return `<section class="sys-hero-card brain-hero">
      <div class="brain-hero-head">
        <div>
          <strong>自定义控机大脑</strong>
          <small>${brain.enabled ? `已启用 · 当前方案：${escAttr(activeProf ? activeProf.name : '内置智谱（默认）')}` : '当前未启用 · 可在「设置」打开自定义控机大脑开关'}</small>
        </div>
      </div>
    </section>` +
    section('控机大脑方案', brainPanelHtml());
}

function personalizePage() {
  const per = loadPersonalize();
  const starters = prefs().starters !== false;
  const helps = key => helpDot(key);
  const textBlock = (key, title, helpKey, placeholder, value) => `
    <section class="sys-section pers-section">
      <h3 class="chengkong-section">${title}</h3>
      <div class="chengkong-group pers-card" data-pers-card="${key}">
        <div class="pers-row pers-row-head">
          <span class="pers-label"><strong>${title}${helps(helpKey)}</strong></span>
          <button type="button" class="pers-edit-btn" data-pers-edit="${key}">编辑</button>
        </div>
        <textarea class="pers-textarea" id="pers-${key}" rows="5" maxlength="4000" readonly placeholder="${escAttr(placeholder)}">${escAttr(value)}</textarea>
        <div class="pers-edit-acts" data-pers-acts="${key}" hidden>
          <button type="button" class="sys-hero-btn" data-pers-cancel="${key}">取消</button>
          <button type="button" class="sys-hero-btn is-primary" data-pers-save="${key}">保存</button>
        </div>
      </div>
    </section>`;
  return [
    `<section class="sys-section pers-section"><div class="chengkong-group pers-card">
      <div class="pers-row">
        <span class="pers-label"><strong>助手对你的称呼${helps('persName')}</strong></span>
        <input type="text" class="pers-input" id="pers-user-name" maxlength="20" placeholder="例如：大支佬" value="${escAttr(per.userName)}" autocomplete="off" aria-label="助手对你的称呼" />
      </div>
      <div class="pers-row">
        <span class="pers-label"><strong>助手的名字${helps('persName')}</strong></span>
        <input type="text" class="pers-input" id="pers-assistant-name" maxlength="20" placeholder="例如：口袋" value="${escAttr(per.assistantName)}" autocomplete="off" aria-label="助手的名字" />
      </div>
    </div></section>`,
    `<section class="sys-section pers-section"><div class="chengkong-group pers-card">
      <div class="pers-row">
        <span class="pers-label"><strong>回复风格${helps('persStyle')}</strong></span>
        <select class="pers-select" id="pers-style" aria-label="回复风格">${REPLY_STYLES.map(([id, name]) =>
          `<option value="${id}" ${per.replyStyle === id ? 'selected' : ''}>${name}</option>`).join('')}</select>
      </div>
    </div></section>`,
    `<section class="sys-section pers-section"><div class="chengkong-group pers-card">
      <div class="pers-row">
        <span class="pers-label"><strong>首页任务推荐${helps('persStarters')}</strong></span>
        <button type="button" role="switch" aria-checked="${starters}" data-switch="starters" class="sys-toggle-hit" aria-label="首页任务推荐"><i class="sys-toggle"></i></button>
      </div>
    </div></section>`,
    textBlock('instructions', '给助手的指令', 'persInstructions',
      '例如：回答先给结论再给理由；不要用感叹号；代码注释用中文；涉及金额一律用人民币。', per.instructions),
    textBlock('persona', '人设设定', 'persPersona',
      '例如：你叫「口袋」，是一名务实、直接的手机助手，说话简短，不确定的事会直说不知道。', per.persona),
    `<section class="sys-section pers-section"><div class="chengkong-group pers-card">
      <div class="pers-row">
        <span class="pers-label"><strong>恢复默认内容</strong><small>把「人设设定」和「给助手的指令」恢复为随应用预置的默认内容；称呼与回复风格不受影响。</small></span>
        <button type="button" class="sys-hero-btn" data-pers-restore="1">恢复默认</button>
      </div>
    </div></section>`,
    textBlock('memory', '长期记忆', 'persMemory',
      '例如：\n- [2026-12-30] 用户希望文档默认朴素格式，不要花哨装饰', '')
  ].join('');
}
function agentPage(net) {
  const cfg = net?.getAgentConfig?.() || {};
  const mode = workMode();
  const projects = listProjects();
  const stats = capabilityStats();
  const PROJ_PREVIEW = 3;
  const projItem = p => `<div class="sys-item agent-proj">${glyph(FolderOpen,'teal')}<span class="sys-label agent-ellip"><strong>${escAttr(p.name)}</strong><small>${escAttr(p.dir)}</small></span><button type="button" class="agent-link-btn" data-sys="agent-project-remove" data-agent-project="${escAttr(p.id)}">移除</button></div>`;
  const projRows = projects.length
    ? projects.slice(0, PROJ_PREVIEW).map(projItem).join('') +
      (projects.length > PROJ_PREVIEW
        ? `<button type="button" class="sys-item agent-proj-more" data-sys="agent-projects-more"><span class="sys-label"><strong>更多</strong><small>另有 ${projects.length - PROJ_PREVIEW} 个文件夹，点开查看全部</small></span>${icon(ChevronRight)}</button>`
        : '')
    : `<div class="sys-item"><span class="sys-label"><small>还没有项目：到侧边栏「对话」点「＋ 新建项目」创建。</small></span></div>`;
  const help = key => helpDot(key);
  return [
    // 个性化
    section('个性化',
      row('个性化', '', 'navigate', '', UserRound, 'violet', 'data-q-tool="personalize"')),
    // 工作模式
    section('工作模式',
      `<div class="sys-option"><div class="agent-field-head"><strong>助手处理每轮对话的方式</strong>${help('workMode')}</div>
        <div class="sys-pick" role="group" aria-label="工作模式">${WORK_MODES.map(([id,name]) =>
          `<button type="button" data-agent-mode="${id}" aria-pressed="${mode===id}">${name}</button>`).join('')}</div>
      </div>`),
    // 对话展示
    section('对话展示',
      `<button type="button" role="switch" aria-checked="${cfg.chatImagesEnabled !== false}" data-agent-toggle="chatImages" class="sys-item">${label('对话展示图片', '回复里可联网配图/显示照片；关闭后不搜图、回复不显示图片（表格与图形照常）')}<i class="sys-toggle"></i></button>`),
    // 开发工具
    section('开发工具',
      `<button type="button" role="switch" aria-checked="${Boolean(cfg.devToolsEnabled)}" data-agent-toggle="devTools" class="sys-item">${label('启用开发工具', '读写工作副本、抓日志截屏、打包轻应用')}<i class="sys-toggle"></i></button>`),
    // 本地项目文件夹
    section('本地项目文件夹',
      `<div class="agent-field"><div class="agent-field-head"><span class="agent-field-title">所有文件访问权限</span>${help('projects')}</div><p class="sys-note" id="agent-allfiles-status">正在检查…</p><div class="agent-actions is-single"><button type="button" class="sys-hero-btn" id="agent-open-allfiles" data-sys="agent-open-allfiles">开启所有文件访问权限</button></div></div>` +
      projRows),
    // MCP 服务器
    section('MCP 服务器',
      `<div class="agent-field"><div class="agent-field-head"><span class="agent-field-title">远程工具（Streamable HTTP）</span>${help('mcp')}</div>
        <textarea id="agent-mcp" rows="2" placeholder="每行一个：名称=https://example.com/mcp&#10;需要鉴权：名称=https://example.com/mcp | Authorization=Bearer 你的令牌" autocapitalize="off" spellcheck="false">${escAttr(cfg.mcpServers || '')}</textarea>
        <div class="agent-actions is-single"><button type="button" class="sys-hero-btn is-primary" data-sys="agent-save-mcp">保存 MCP 配置</button></div>
      </div>`),
    // 技能、规则与记忆
    section('技能、规则与记忆',
      `<button type="button" class="sys-item agent-ws-row" data-sys="open-workspace" data-ws-go="rules">${glyph(FileText,'blue')}<span class="sys-label"><strong>项目规则</strong><small>AGENTS.md / CLAUDE.md</small></span><span class="sys-value" id="agent-ws-rules">读取中…</span>${icon(ChevronRight)}</button>` +
      `<button type="button" class="sys-item agent-ws-row" data-sys="open-workspace" data-ws-go="skills">${glyph(Sparkles,'violet')}<span class="sys-label"><strong>技能包</strong><small>skills/</small></span><span class="sys-value" id="agent-ws-skills">读取中…</span>${icon(ChevronRight)}</button>` +
      `<button type="button" class="sys-item agent-ws-row" data-sys="goto-memory">${glyph(Database,'teal')}<span class="sys-label"><strong>长期记忆</strong><small>MEMORY.md</small></span><span class="sys-value" id="agent-ws-memory">读取中…</span>${icon(ChevronRight)}</button>` +
      `<p class="sys-note agent-ws-note">点开可查看、编辑或删除<span class="agent-ws-help">${help('workspace')}</span></p>`),
    // 能力与反馈
    section('能力与反馈',
      row('Agent 能力清单与反馈', `已实现 ${stats.ready} 项`, 'navigate', '', ShieldCheck, 'blue', 'data-q-tool="capabilities"'))
  ].join('');
}
// ============================================================
// Agent 中心 → 「技能、规则与记忆」子页面
// ============================================================
function _miniEsc(s) { return String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

function wsRulesCard(ctx) {
  return `<section class="sys-section"><h3 class="chengkong-section">项目规则</h3><div class="chengkong-group ws-card">
    <div class="ws-meta"><span>${ctx.rulesFile ? _miniEsc(ctx.rulesFile) : '未设置'}</span><span>${ctx.rules ? ctx.rules.split('\n').length + ' 行' : ''}</span></div>
    <textarea id="ws-rules-text" class="ws-textarea" rows="8" placeholder="这里可以写项目规则（会写进工作副本的 AGENTS.md）">${_miniEsc(ctx.rules || '')}</textarea>
    <div class="ws-actions"><button type="button" class="sys-hero-btn is-primary" data-ws="save-rules">保存规则</button></div>
  </div></section>`;
}

function wsSkillItem(it) {
  const desc = it.description || '（无说明）';
  const short = desc.length > 46 ? desc.slice(0, 46) + '…' : desc;
  return `<details class="ck detail-item skill-item" data-skill-dir="${_miniEsc(it.dir)}">
    <summary><span class="ck-main"><strong>${_miniEsc(it.name)}</strong><small>${_miniEsc(short)}</small></span>${icon(ChevronRight)}</summary>
    <div class="ck-body">
      <div class="skill-sec"><span class="skill-sec-t">中文说明</span><p class="skill-zh" data-skill-zh>${_miniEsc(it.zh || '')}</p></div>
      <div class="skill-sec"><span class="skill-sec-t">原 skill 提示词</span><pre class="skill-raw">${_miniEsc(it.raw && it.raw.length > 4000 ? it.raw.slice(0, 4000) + '\n…（已截断）' : (it.raw || ''))}</pre></div>
      <div class="skill-ops"><button type="button" class="ws-btn" data-ws="skill-zh" data-dir="${_miniEsc(it.dir)}">生成中文说明</button><button type="button" class="ws-btn is-danger" data-ws="skill-del" data-dir="${_miniEsc(it.dir)}">删除技能</button></div>
    </div>
  </details>`;
}

function wsSkillsCard(items) {
  if (!items.length) return `<section class="sys-section"><h3 class="chengkong-section">技能包</h3><div class="chengkong-group ws-card"><p class="sys-note">还没有技能包。到对话里说「找个技能装上」即可。</p></div></section>`;
  return `<section class="sys-section"><h3 class="chengkong-section">技能包（${items.length}）</h3>${items.map(wsSkillItem).join('')}</section>`;
}

function wsMemoryCard(ctx) {
  const n = (ctx.memory || '').split('\n').filter(l => /^- \[/.test(l.trim())).length;
  return `<section class="sys-section"><h3 class="chengkong-section">长期记忆</h3><div class="chengkong-group ws-card">
    <p class="ws-meta"><span>共 ${n} 条记忆</span></p>
    <p class="sys-note">长期记忆在「个性化 → 长期记忆」里查看或编辑。</p>
    <div class="ws-actions"><button type="button" class="sys-hero-btn is-primary" data-ws="goto-memory">打开长期记忆</button></div>
  </div></section>`;
}

function workspacePage(mode = 'rules') {
  const m = (mode === 'skills' || mode === 'memory') ? mode : 'rules';
  return `<div class="ws-page" data-ws-mode="${m}">
    ${m === 'rules' ? `<div id="ws-rules-host">${wsRulesCard({ rules: '', rulesFile: '' })}</div>` : ''}
    ${m === 'skills' ? `<div id="ws-skills-host">${wsSkillsCard([])}</div>` : ''}
  </div>`;
}

const SKILL_ZH_KEY = 'pocket.skill.zh.v1';
function readSkillZh() { try { return JSON.parse(localStorage.getItem(SKILL_ZH_KEY) || '{}') || {}; } catch { return {}; } }
function saveSkillZh(map) { try { localStorage.setItem(SKILL_ZH_KEY, JSON.stringify(map)); } catch {} }

async function genSkillZh(name, raw) {
  const cache = readSkillZh();
  const key = `${name}@${raw.length}`;
  if (cache[key]?.zh) return cache[key].zh;
  try {
    const relay = JSON.parse(localStorage.getItem('frame_relay_v1') || 'null');
    const stations = Array.isArray(relay?.stations) ? relay.stations : [];
    const st = stations.find(s => s.id === relay?.activeStationId) || stations[0];
    const base = String(st?.baseUrl || '').replace(/\/+$/, '');
    if (!base || !st?.apiKey) return '';
    const endpoint = /\/v\d+(?:beta)?(?:\/openai)?$/i.test(base) ? base + '/chat/completions' : base + '/v1/chat/completions';
    const res = await probeHttp({
      url: endpoint, method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + st.apiKey },
      body: JSON.stringify({
        model: st.activeModel, temperature: 0.2, max_tokens: 600, stream: false,
        messages: [
          { role: 'system', content: '你是中文技术编辑。用 2-4 句简洁中文说明这个技能是干什么的、什么时候用、需要什么环境或前提；不要逐句翻译，不要 markdown 标题，不要英文长句。' },
          { role: 'user', content: `技能名称：${name}\n原文：\n${String(raw || '').slice(0, 3000)}` }
        ]
      }),
      timeoutMs: 45000, maxBodyBytes: 512 * 1024
    });
    if (!res?.ok) return '';
    const j = JSON.parse(res.body || '{}');
    const zh = String(j?.choices?.[0]?.message?.content || '').trim();
    if (zh) { cache[key] = { zh, at: Date.now() }; saveSkillZh(cache); }
    return zh;
  } catch { return ''; }
}

async function loadSkillItems() {
  const installed = await listInstalledSkills();
  const out = [];
  for (const it of installed) {
    if (it.scope === 'project') continue;
    const raw = await readWorkspaceFile(it.path);
    const sk = raw ? await readSkill(it.path) : null;
    const desc = sk?.description || '';
    const zh = (readSkillZh()[`${it.name}@${raw.length}`] || {}).zh || '';
    out.push({ dir: it.name, name: sk?.name || it.name, description: desc, raw, zh });
  }
  return out;
}

function authPage(st, p) {
  const s = st || {};
  const pref = p || prefs();
  const otaAuto = readOtaConfig().autoCheck;
  const loaded = Boolean(s._loaded);
  const items = [
    { key: 'auth-a11y', title: '无障碍服务权限', ok: Boolean(s.accessibilityEnabled), note: s.a11yPathHint || '跨应用语音控机、悬浮胶囊与自动操作核心权限' },
    { key: 'auth-mic', title: '麦克风录音权限', ok: Boolean(s.micGranted), note: '语音控机、连续对话与常驻唤醒词监听必需' },
    { key: 'auth-alarm', title: '精确闹钟权限', ok: Boolean(s.exactAlarmGranted), note: '确保定时任务到点准时拉起执行与提醒' },
    { key: 'auth-noti', title: '系统通知权限', ok: Boolean(s.notificationsEnabled), note: '常驻唤醒保活状态栏、定时提醒与服务异常告警' },
    { key: 'auth-battery', title: '电池无限制（防杀后台）', ok: Boolean(s.batteryIgnored), note: '防止锁屏或切后台时被系统省电策略杀掉进程' }
  ];
  const readyCount = items.filter(it => it.ok).length;
  const allReady = loaded && readyCount === items.length;
  const pct = loaded ? Math.round((readyCount / items.length) * 100) : 0;
  const badge = ok => !loaded
    ? '<span class="auth-badge is-wait">检测中…</span>'
    : (ok ? '<span class="auth-badge is-ok">✓ 已开启</span>' : '<span class="auth-badge is-off">去开启</span>');
  return [
    `<section class="auth-hero ${allReady ? 'is-ready' : ''}">
      <div class="auth-hero-top">
        <div>
          <strong>${!loaded ? '正在检测全部权限…' : (allReady ? '全部 5 项权限已就绪' : `已开启 ${readyCount} / ${items.length} 项权限`)}</strong>
          <small>${allReady ? '已完成所需授权。' : '点「去开启」可逐项设置权限。'}</small>
        </div>
        <button type="button" class="auth-refresh-btn" data-sys="auth-refresh">${icon(RefreshCw)}<span>刷新</span></button>
      </div>
      <div class="auth-progress"><i style="width:${pct}%"></i></div>
    </section>`,
    section('核心权限授权（全部开启即可满血使用）',
      items.map(it =>
        `<button type="button" class="sys-item auth-row" data-sys="${it.key}">${label(it.title, it.note)}${badge(it.ok)}${icon(ChevronRight)}</button>`
      ).join('')
    ),
    section('后台虚拟屏执行（Shizuku）',
      `<button type="button" class="sys-item auth-row" data-sys="shizuku-auth">${label('Shizuku 授权',
        s.shizukuRunning
          ? (s.shizukuGranted ? '已授权，后台任务直接执行不弹窗' : 'Shizuku 已运行但未授权，点此提前授权')
          : (s.shizukuInstalled === false ? '未安装 Shizuku（点下方「启动 Shizuku 应用」一键安装）' : 'Shizuku 未运行：请先用 ADB/无线调试启动 Shizuku'))}` +
        (!loaded ? '<span class="auth-badge is-wait">检测中…</span>'
          : s.shizukuGranted ? '<span class="auth-badge is-ok">✓ 已授权</span>'
          : '<span class="auth-badge is-off">去授权</span>') + icon(ChevronRight) + `</button>` +
      row('启动 Shizuku 应用', s.shizukuInstalled === false ? '安装' : '打开', 'shizuku-open', s.shizukuInstalled === false ? '未安装 Shizuku：点此自动安装（安装包已内置在 App 内，无需联网），装好后点此启动' : 'Shizuku 需先通过 ADB 或无线调试启动后才能授权') +
      toggle('vdBackend', '启用后台虚拟屏执行', pref.vdBackend !== false, '开启后带「（后台）」的指令在虚拟屏里执行，不占用主屏；失败自动切回前台重试'),
      '提前在设置页授权后，后台任务执行时不会再弹系统授权框（不会打断任务）。手机重启后需重新启动 Shizuku。'
    ),
    section('后台保活与系统入口',
      row('自启动管理', '前往开启', 'startup', '建议打开自启动，避免重启或久放后唤醒失效') +
      row('应用信息详情页', '打开', 'permissions', '若某项系统设置被拦截，可在此页面手动逐项授权') +
      categories('background', BatteryCharging, 'teal', '后台巡检调度状态与重新检测')
    )
  ].join('');
}
function appearance(p) {
  return section('主题配色',`<div class="theme-options">${Object.entries(choices.theme).map(([id,name])=>`<button data-pref-choice="theme" data-value="${id}" aria-pressed="${p.theme===id}"><span class="theme-card"><i></i><i></i><i></i></span><span>${name}${p.theme===id?icon(Check):''}</span></button>`).join('')}</div>`)+
    section('显示',choice(p,'mode','深色模式')+choice(p,'font','界面密度')+choice(p,'replyFont','回复文字大小'),'界面密度调整整个界面的松紧与字号；回复文字大小只调整对话里回复正文的文字大小。')+
    `<div class="sys-sample"><strong>文字预览</strong><p>调整配色或界面密度后，可在这里查看效果。</p><div class="sys-sample-reply">调整「回复文字大小」后，对话里的回复正文会像这样变化。</div></div>`+
    section('启动与交互偏好',
      choice(p, 'start', '启动后默认进入') +
      choice(p, 'scope', '监控默认打开') +
      toggle('haptics', '触觉反馈', p.haptics, '点击、切换标签与唤醒时轻柔振动') +
      toggle('history', '记录最近使用的工具', p.history, '关闭后停止记录并隐藏首页快捷入口'));
}
function general(p) {
  const otaAuto=readOtaConfig().autoCheck;
  return section('启动偏好',choice(p,'start','启动后进入')+choice(p,'scope','监控默认打开'),'点开异常通知时，将优先跳转到对应监控页。')+
    section('操作与更新',toggle('otaAuto','启动时自动检查更新',otaAuto,'发现新版本时自动弹窗提醒升级')+
      toggle('haptics','触觉反馈',p.haptics,'切换标签、调整设置和计分时轻振')+
      toggle('history','记录最近使用的工具',p.history,'关闭后停止记录并隐藏首页快捷入口'));
}
function privacy(p,d) {
  const loading=onDevice()?'正在读取系统状态':appOnly;
  return section('访问保护',(d?toggle('lock','应用锁',d.lock,'启动或从后台返回时验证手机锁屏凭据'):row('应用锁',loading))+
    (d?toggle('secure','禁止截图与录屏',d.secure||d.lock,d.lock?'开启应用锁后自动保护屏幕':'同时隐藏最近任务中的画面',d.lock):row('禁止截图与录屏',loading))+
    toggle('preview','首页显示最近对话',p.preview,'关闭后隐藏会话标题和消息摘要'))+
    (onDevice()?section('安全设置',row('锁屏凭据','安全设置','security'),
      '应用锁使用系统锁屏验证，本应用不保存锁屏密码；权限总览请前往「系统与授权管理」。'):'')+
    section('隐私保护',`<div class="sys-copy"><p>会话、附件和工具记录保存在本机。发送消息时，所选对话服务会收到相关上下文和你附加的内容。</p><p>自动巡检会访问你配置的地址。仅模型请求使用对应密钥，站点检测无需密钥。</p></div>`);
}
function notices(p,alerts,status,native) {
  const channel=native?section('手机通知',row('通知权限',!status?'读取中':status.enabled?'已允许':'未开启','permission')+
      row('声音',status?.sound==null?'系统设置':state(status.sound),'channel')+
      row('振动',status?.vibration==null?'系统设置':state(status.vibration),'channel'),
      '点按声音或振动，在系统的「服务异常提醒」中调整。'):'';
  return channel+section('异常提醒',toggle('ai','模型异常提醒',alerts.ai,'首字超过 10 秒、检测失败或超时')+
    toggle('http','站点异常提醒',alerts.http,'站点检测失败或超时')+row('发送测试提醒','','test'),
    '同一项持续异常只提醒一次，恢复后再出现异常会重新提醒。')+
    section('应用内提醒',toggle('sound','提示音',p.sound)+toggle('vibration','振动反馈',p.vibration),
      native?'仅在应用处于前台且系统通知未能送达时使用。':'网页预览仅提供应用内提醒，手机通知权限请在 App 内管理。');
}
function background(groups,d) {
  const explain=kind=>{
    const group=groups[kind];
    if(!group.intervalSec)return '手动检测';
    if(!group.activeCount)return '无启用项目';
    if(!onDevice())return '仅当前页面';
    return !d?'正在读取':d[kind]?'已安排 · 约 '+d[kind]+' 分钟':'未安排';
  };
  return section('后台运行状态',row('系统限制',!onDevice()?'网页预览':!d?'正在读取':d.restricted?'后台受限':d.saver?'省电模式中':'未检测到限制')+
    row('模型巡检',explain('ai'))+row('站点巡检',explain('http'))+
    (onDevice()?row('重新检查','','sync'):''),
    '后台任务由系统调度，最短周期为 15 分钟，省电或锁屏时可能延迟。权限与防杀自启动请在「系统与授权管理」统一配置。');
}
function about() {
  const otaAuto = readOtaConfig().autoCheck;
  return `<header class="chengkong-profile"><img src="/app-icon.svg" alt=""><div><h2>口袋妖怪</h2><p>版本 ${version}</p></div></header>`+
    section('应用更新与版本',row('当前版本','v'+version)+
      row('检查更新','在线检测新版','ota-check','',RefreshCw,'teal')+
      toggle('otaAuto','启动时自动检查更新',otaAuto,'发现新版本时弹窗提醒一键升级')+
      row('版本更新日志','查看历史记录','changelog','',FileText,'blue'),
      '发现新版本时将自动校验安装包完整性并安全覆盖升级，保留所有数据。')+
    section('Contributions','<div id="about-contributors"></div>')+
    section('使用说明',[
      ['AI 对话与执行方式','进入「智能体」即可流式对话；底部工具图标可切换「全工具 / 前台执行 / 后台执行（需 Shizuku 授权）」。'],
      ['语音唤醒与控机','采用本地离线 Sherpa-ONNX 唤醒（0 流量），唤醒后自动聆听并执行指令；支持定时任务与跨应用自动化。'],
      ['影院与创作工具','「工具」页内置口袋影院、全网去水印、文档转换、AI 表情包、GitHub AI 热榜与动图工坊。'],
      ['监控与后台保活','「首页」支持模型首字耗时与站点巡检；所有权限、Shizuku 与自启动保活统一在「系统与授权管理」中配置。'],
      ['隐私与数据备份','聊天记录、密钥与作品均保存在本机；进入「存储与备份」可一键清理缓存或导出加密备份文件。']
    ].map(([q,a])=>`<details><summary>${q}${icon(ChevronRight)}</summary><p>${a}</p></details>`).join(''));
}
function storage() {
  return '<div id="storage-details"><p class="sys-note">正在统计本机数据…</p></div>'+
    section('备份与恢复',row('导出加密备份','','export','',ArrowUpFromLine,'teal')+
      row('从文件恢复','','restore','',ArrowDownToLine,'blue'),
      '包含应用偏好、纪念与倒数日、牌局记录。不含密钥、服务配置、巡检、会话、附件、动图或暗盒。恢复前会请你核对内容。')+
    '<input type="file" hidden id="backup-file" accept=".json,application/json">'+
    section('清理',onDevice()?row('清理缓存','统计中','cache','清理分享副本、拍照临时文件与旧版更新包',Trash2,'rose'):
      row('清理缓存','手机端','','网页预览不保存手机临时文件') )+
    '<button type="button" class="storage-clear" data-sys="recents" id="clear-tool-recents">'+icon(Trash2)+'清空最近工具记录</button>';
}
async function storageSummary(container,data) {
  const [gif,files,cache]=await Promise.allSettled([librarySummary(),attachmentSummary(),onDevice()?Device.cache({clear:false}):null]);
  if(!container.isConnected)return;
  const g=gif.value,f=files.value;
  const days=size('frame_days_v1','frame_days_cards_v1'),score=size('frame_score_v1','frame_scoreboard_v1'),vault=size('frame_aes_vault_v1');
  const monitors=size('frame_monitor_v1','frame_service_monitor_v1');
  const mediaTools=size('pocket.douyin.history.v1')+size('pocket.stickerai.history.v1')+size('pocket.docstudio.history.v1')+size('pocket.cinema.v1');
  const total=(f?.bytes||0)+data.conversationBytes+(g?.bytes||0)+days+score+vault+monitors+mediaTools;
  container.querySelector('#storage-details').innerHTML=section('本机数据 · '+(g&&f?'约 ':'已统计 ')+bytes(total),
    row('会话与附件',bytes(data.conversationBytes+(f?.bytes||0)),'chats',data.conversations+' 个会话 · '+(f?f.count+' 个附件':'附件统计失败'),MessagesSquare,'blue','data-manage-chats')+
    row('动图作品',g?bytes(g.bytes):'统计失败','gallery',g?g.count+' 张':'',Clapperboard,'ochre')+
    row('影音与创作记录',bytes(mediaTools),'','口袋影院追剧/历史、去水印、表情包与文档历史',Activity,'rose')+
    row('巡检记录',bytes(monitors),'',data.samples+' 条记录 · 模型与站点合计',Activity,'teal')+
    row('纪念与倒数日',bytes(days),'days','',CalendarDays,'rose')+
    row('牌局记录',bytes(score),'score','',Trophy,'violet')+
    row('加密暗盒',bytes(vault),'vault','',LockKeyhole,'teal'),
    '大小为已列内容的估算值，不含系统缓存。删除会话会同时清理关联附件。');
  const target=container.querySelector('[data-sys=cache] .sys-value');
  if(target)target.textContent=cache.value?bytes(cache.value.bytes):'重新统计';
}
function capabilitiesPage() {
  const stats = capabilityStats();
  return [
    `<section class="cap-hero">
      <div class="cap-hero-head">
        <div>
          <strong>Agent 能力清单</strong>
          <small>已实现 ${stats.ready} 项核心能力 · 规划中 ${stats.planned} 项（随版本自动同步）</small>
        </div>
      </div>
      <div class="cap-fb-btns">
        <button type="button" class="sys-hero-btn is-primary" data-cap-fb="feature">💡 功能建议</button>
        <button type="button" class="sys-hero-btn is-primary" data-cap-fb="bug">🐛 Bug 反馈（带日志）</button>
      </div>
      <div class="diag-filters" role="group" aria-label="能力筛选">
        <button type="button" data-cap-filter="all" aria-pressed="true">全部 (${stats.total})</button>
        <button type="button" data-cap-filter="ready" aria-pressed="false">已实现 (${stats.ready})</button>
        <button type="button" data-cap-filter="planned" aria-pressed="false">暂未实现 (${stats.planned})</button>
      </div>
    </section>`,
    `<div class="cap-groups" id="cap-groups"></div>`,
    feedbackDialogHtml()
  ].join('');
}
function diagnosticsPage() {
  return [
    `<section class="diag-toolbar">
      <div class="diag-toolbar-top">
        <div>
          <strong>任务操作日志诊断</strong>
          <small id="diag-count">正在读取本地日志…</small>
        </div>
        <button type="button" class="auth-refresh-btn" data-diag-refresh>${icon(RefreshCw)}<span>刷新</span></button>
      </div>
      <div class="diag-actions">
        <button type="button" class="sys-hero-btn is-primary" data-diag-export>${icon(ArrowUpFromLine)}<span>导出分享</span></button>
        <button type="button" class="sys-hero-btn" data-diag-copy-all>${icon(FileText)}<span>复制全部</span></button>
        <button type="button" class="sys-hero-btn" data-diag-clear>${icon(Trash2)}<span>清空</span></button>
      </div>
      <div class="diag-filters" role="group" aria-label="时间段筛选">
        <button type="button" data-diag-range="15m" aria-pressed="false">近15分钟</button>
        <button type="button" data-diag-range="1h" aria-pressed="true">近1小时</button>
        <button type="button" data-diag-range="today" aria-pressed="false">今天</button>
        <button type="button" data-diag-range="24h" aria-pressed="false">近24小时</button>
        <button type="button" data-diag-range="all" aria-pressed="false">全部</button>
      </div>
      <div class="diag-filters" role="group" aria-label="日志筛选">
        <button type="button" data-diag-filter="all" aria-pressed="true">全部</button>
        <button type="button" data-diag-filter="chat" aria-pressed="false">对话链路</button>
        <button type="button" data-diag-filter="voice" aria-pressed="false">语音唤醒链路</button>
        <button type="button" data-diag-filter="sched" aria-pressed="false">定时任务</button>
        <button type="button" data-diag-filter="fail" aria-pressed="false">仅看失败</button>
      </div>
    </section>`,
    `<section class="diag-wake-card" id="diag-wake-health" hidden></section>`,
    `<div class="diag-list" id="diag-list"><div class="diag-empty">正在加载日志…</div></div>`
  ].join('');
}
function feedbackDialogHtml() {
  return `<dialog class="tool-dialog cap-fb-dialog" id="cap-fb-dialog" aria-label="意见与 Bug 反馈">
      <header><h2 id="cap-fb-title">Bug 反馈</h2><button type="button" data-cap-fb-close aria-label="关闭">×</button></header>
      <p class="cap-fb-note" id="cap-fb-note"></p>
      <textarea id="cap-fb-input" rows="5" placeholder="请描述你遇到的问题或想要的新功能…"></textarea>
      <label class="cap-fb-check" id="cap-fb-attach-wrap">
        <input type="checkbox" id="cap-fb-attach" checked />
        <span>自动附带诊断日志（默认近1小时，避免整包导出）</span>
      </label>
      <div class="diag-filters" id="cap-fb-range-wrap" role="group" aria-label="附件日志时间段" style="margin-top:8px">
        <button type="button" data-fb-range="15m" aria-pressed="false">近15分钟</button>
        <button type="button" data-fb-range="1h" aria-pressed="true">近1小时</button>
        <button type="button" data-fb-range="today" aria-pressed="false">今天</button>
        <button type="button" data-fb-range="24h" aria-pressed="false">近24小时</button>
      </div>
      <div class="cap-fb-foot">
        <button type="button" class="diag-act-btn" data-cap-fb-close>取消</button>
        <button type="button" class="diag-act-btn is-primary" id="cap-fb-submit">发送至开发者邮箱</button>
      </div>
    </dialog>`;
}
// 绑定「功能建议 / Bug 反馈」按钮与弹窗（设置首页与能力与反馈页共用）
function bindFeedback(pane, { showToast, fail }) {
  let fbKind = 'bug';
  const dlg = pane.querySelector('#cap-fb-dialog');
      const titleEl = pane.querySelector('#cap-fb-title');
      const noteEl = pane.querySelector('#cap-fb-note');
      const inpEl = pane.querySelector('#cap-fb-input');
      const attachWrap = pane.querySelector('#cap-fb-attach-wrap');
      const rangeWrap = pane.querySelector('#cap-fb-range-wrap');
      const attachChk = pane.querySelector('#cap-fb-attach');
      let fbRange = '1h';
      const fbRangeSince = r => {
        const now = Date.now();
        if (r === '15m') return now - 15 * 60000;
        if (r === '1h') return now - 60 * 60000;
        if (r === 'today') { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); }
        if (r === '24h') return now - 24 * 3600000;
        return now - 60 * 60000;
      };
      for (const b of pane.querySelectorAll('[data-fb-range]')) {
        b.onclick = () => {
          fbRange = b.dataset.fbRange;
          for (const x of pane.querySelectorAll('[data-fb-range]')) x.setAttribute('aria-pressed', String(x.dataset.fbRange === fbRange));
        };
      }
      const openFb = kind => {
        fbKind = kind;
        const isBug = kind === 'bug';
        if (titleEl) titleEl.textContent = isBug ? '🐛 Bug 反馈' : '💡 功能建议';
        if (noteEl) noteEl.textContent = `收件邮箱：${FEEDBACK_EMAILS.join('、')}`;
        if (inpEl) {
          inpEl.value = '';
          inpEl.placeholder = isBug
            ? '请描述复现步骤或异常现象（例如：发短信定时任务提示未创建…）'
            : '请写下你希望 Agent 新增什么能力或优化哪块体验…';
        }
        if (attachWrap) attachWrap.hidden = !isBug;
        if (rangeWrap) rangeWrap.hidden = !isBug;
        if (attachChk) attachChk.checked = isBug;
        dlg?.showModal();
      };
      for (const b of pane.querySelectorAll('[data-cap-fb]')) {
        b.onclick = () => openFb(b.dataset.capFb);
      }
      if (dlg) {
        dlg.onclick = e => { if (e.target === dlg) dlg.close(); };
        for (const c of dlg.querySelectorAll('[data-cap-fb-close]')) c.onclick = () => dlg.close();
        pane.querySelector('#cap-fb-submit')?.addEventListener('click', async () => {
          const content = String(inpEl?.value || '').trim();
          if (!content && fbKind === 'feature') { showToast('请先写下你的功能建议', true); return; }
          const attachLogs = fbKind === 'bug' && Boolean(attachChk?.checked);
          const sinceMs = attachLogs ? fbRangeSince(fbRange) : 0;
          dlg.close();
          if (nativeVoice() && typeof PhoneAgent.sendFeedbackEmail === 'function') {
            try {
              const res = await PhoneAgent.sendFeedbackEmail({ kind: fbKind, content, attachLogs, sinceMs });
              showToast(res?.ok ? (res.logFile ? `已附带 ${res.logFile} 调起邮件发送` : '已调起邮件发送') : '未找到邮件应用，请手动发送');
            } catch (e) { fail(e); }
          } else {
            const subject = encodeURIComponent(fbKind === 'bug' ? `[口袋妖怪·Bug反馈] v${version}` : `[口袋妖怪·功能建议] v${version}`);
            const body = encodeURIComponent(content || '请在此补充描述');
            try { await navigator.clipboard.writeText(`收件人：${FEEDBACK_EMAILS.join(', ')}\n\n${content}`); } catch {}
            window.open(`mailto:${FEEDBACK_EMAILS.join(',')}?subject=${subject}&body=${body}`, '_blank');
            showToast('已复制反馈内容并尝试调起邮箱（手机端会自动附带诊断日志文件）');
          }
        });
      }
}
export function createSettings({net,life,showToast,navigate,refresh,openGallery}) {
  const pages={};
  const render=(root,name,keep=false)=>{
    const lastScroll=keep?root.scrollTop:0;
    const p=prefs(),data=net.getHomeData(),mobile=onDevice();
    const draw=(d,status)=>({
      settings:()=>home(p,data.alerts,net),agent:()=>agentPage(net),workspace:()=>workspacePage(window.__wsGo || 'rules'),personalize:()=>personalizePage(),brain:()=>brainPage(),auth:()=>authPage(d,p),appearance:()=>appearance(p),general:()=>general(p),
      privacy:()=>privacy(p,d),notices:()=>notices(p,data.alerts,status,net.notices.native()),
      background:()=>background(net.getBentoSummaries().groups,d),capabilities:()=>capabilitiesPage(),diagnostics:()=>diagnosticsPage(d),about,storage
    })[name]();
    const pane=document.createElement('div');
    pane.className='tool-pane sys-pane sys-'+name;
    pane.innerHTML=draw();
    root.replaceChildren(pane);
    const active=()=>pane.isConnected;
    const redraw=()=>{if(active())render(root,name,true);};
    const fail=e=>showToast(e?.message || '未能完成操作，请重试',true);
    const openBrainDialog = editingId => {
      const store = readBrainStore();
      const editing = editingId ? store.profiles.find(p => p.id === editingId) : null;
      if (editingId && !editing) { showToast('方案不存在', true); return; }
      const init = editing || { name: '', textUrl: '', textKey: '', textModel: '', visionUrl: '', visionKey: '', visionModel: '' };
      // 关联现有对话配置列表：从「对话服务配置」已有站点里选一项，自动带入地址、密钥与模型
      let linkStations = [];
      try {
        const relay = JSON.parse(localStorage.getItem('frame_relay_v1') || 'null');
        linkStations = (Array.isArray(relay?.stations) ? relay.stations : [])
          .filter(s => s && (s.baseUrl || s.apiKey || (Array.isArray(s.models) && s.models.length)));
      } catch { linkStations = []; }
      const dlg = document.createElement('dialog');
      dlg.className = 'tool-dialog brain-dialog';
      dlg.innerHTML = `<form class="brain-form">
        <header><h2>${editing ? '编辑控机方案' : '添加自定义控机方案'}</h2><button type="button" data-brain-close aria-label="关闭">×</button></header>
        <div class="brain-form-body">
          ${editing ? '' : `<div class="brain-presets" role="group" aria-label="推荐方案">${BRAIN_PRESETS.map(p => `<button type="button" data-brain-preset="${escAttr(p.id)}" aria-pressed="false">${escAttr(p.name)}</button>`).join('')}</div>
          <p class="brain-form-tip">点推荐方案自动填入接口地址与模型，只需要再填你自己的 API Key。</p>`}
          ${linkStations.length ? `<div class="brain-link">
            <label class="field-group"><span>关联现有对话配置（可选）</span>
              <select id="brain-link-station"><option value="">不关联，手动填写</option>${linkStations.map((s, i) => `<option value="${i}">${escAttr(s.name || '站点 ' + (i + 1))}</option>`).join('')}</select>
            </label>
            <label class="field-group" id="brain-link-model-wrap" hidden><span>该配置里的模型</span>
              <select id="brain-link-model"></select>
            </label>
            <p class="brain-form-tip">选一个已有的对话配置，自动带入接口地址、API Key 与模型；带入后仍可手动修改。</p>
          </div>` : ''}
          <label class="field-group"><span>方案名称</span><input type="text" id="brain-name" maxlength="24" value="${escAttr(init.name)}" placeholder="例如：DeepSeek 主力" autocapitalize="off" /></label>
          <label class="field-group"><span>控机接口地址 (Base URL)</span><input type="url" id="brain-text-url" value="${escAttr(init.textUrl)}" placeholder="https://api.deepseek.com" autocapitalize="off" spellcheck="false" /></label>
          <label class="field-group"><span>控机 API Key</span><input type="password" id="brain-text-key" value="${escAttr(init.textKey)}" placeholder="sk-..." autocapitalize="off" spellcheck="false" autocomplete="off" /></label>
          <label class="field-group"><span>纯文本控机模型</span><input type="text" id="brain-text-model" value="${escAttr(init.textModel)}" placeholder="deepseek-chat" autocapitalize="off" /></label>
          <label class="field-group"><span>看图视觉模型（可选，留空复用上方模型）</span><input type="text" id="brain-vision-model" value="${escAttr(init.visionModel)}" placeholder="填写视觉模型 ID" autocapitalize="off" /></label>
          <label class="field-group"><span>看图接口地址（可选，留空复用上方地址）</span><input type="url" id="brain-vision-url" value="${escAttr(init.visionUrl)}" placeholder="留空复用上方接口地址" autocapitalize="off" spellcheck="false" /></label>
          <label class="field-group"><span>看图 API Key（可选，留空复用上方密钥）</span><input type="password" id="brain-vision-key" value="${escAttr(init.visionKey)}" placeholder="留空复用上方密钥" autocapitalize="off" spellcheck="false" autocomplete="off" /></label>
        </div>
        <footer class="brain-form-foot"><button type="button" data-brain-cancel>取消</button><button type="submit" class="accent-sm">${editing ? '保存修改' : '保存并切换'}</button></footer>
      </form>`;
      document.body.appendChild(dlg);
      const q = s => dlg.querySelector(s);
      const cleanKey = v => String(v || '').replace(/[\u200B-\u200D\uFEFF\s]+/g, '').replace(/^Bearer/i, '');
      let activePreset = '';
      const linkStationSel = q('#brain-link-station');
      const linkModelSel = q('#brain-link-model');
      const linkModelWrap = q('#brain-link-model-wrap');
      const linkedModels = s => [...new Set([...(Array.isArray(s?.models) ? s.models : []), s?.activeModel].filter(Boolean).map(String))];
      const applyLinkedStation = () => {
        if (!linkStationSel) return;
        const raw = linkStationSel.value;
        if (raw === '') { if (linkModelWrap) linkModelWrap.hidden = true; return; }
        const s = linkStations[Number(raw)];
        if (!s) return;
        const models = linkedModels(s);
        q('#brain-name').value = String(s.name || '').trim();
        q('#brain-text-url').value = String(s.baseUrl || '').trim();
        q('#brain-text-key').value = String(s.apiKey || '').trim();
        q('#brain-text-model').value = s.activeModel || models[0] || '';
        // 看图配置留空即复用上方地址 / 密钥 / 模型
        q('#brain-vision-url').value = '';
        q('#brain-vision-model').value = '';
        q('#brain-vision-key').value = '';
        activePreset = '';
        for (const x of dlg.querySelectorAll('[data-brain-preset]')) x.setAttribute('aria-pressed', 'false');
        if (linkModelSel && linkModelWrap) {
          if (!models.length) linkModelWrap.hidden = true;
          else {
            linkModelSel.innerHTML = models.map(m => `<option value="${escAttr(m)}">${escAttr(m)}</option>`).join('');
            linkModelSel.value = q('#brain-text-model').value;
            linkModelWrap.hidden = false;
          }
        }
      };
      if (linkStationSel) linkStationSel.onchange = applyLinkedStation;
      if (linkModelSel) linkModelSel.onchange = () => { q('#brain-text-model').value = linkModelSel.value; };
      for (const b of dlg.querySelectorAll('[data-brain-preset]')) {
        b.onclick = () => {
          const ps = BRAIN_PRESETS.find(x => x.id === b.dataset.brainPreset);
          if (!ps) return;
          // 切换推荐方案时，接口地址 / 模型 / 看图配置始终跟随所选方案刷新（自定义则清空手动填写）
          const preset = ps.id === 'custom' ? { name: '', textUrl: '', textModel: '', visionUrl: '', visionModel: '' } : ps;
          q('#brain-name').value = preset.name ? preset.name.split(' · ')[0] : '';
          q('#brain-text-url').value = preset.textUrl || '';
          q('#brain-text-model').value = preset.textModel || '';
          q('#brain-vision-url').value = preset.visionUrl || '';
          q('#brain-vision-model').value = preset.visionModel || '';
          // 不同服务商的 API Key 不通用，切换方案时清空密钥避免误用上一家的 Key
          if (activePreset !== ps.id) {
            q('#brain-text-key').value = '';
            q('#brain-vision-key').value = '';
          }
          if (linkStationSel) { linkStationSel.value = ''; }
          if (linkModelWrap) linkModelWrap.hidden = true;
          activePreset = ps.id;
          for (const x of dlg.querySelectorAll('[data-brain-preset]')) x.setAttribute('aria-pressed', String(x === b));
        };
      }
      const closeDlg = () => { if (dlg.open) dlg.close(); };
      q('[data-brain-close]').onclick = closeDlg;
      q('[data-brain-cancel]').onclick = closeDlg;
      dlg.onclick = e => { if (e.target === dlg) closeDlg(); };
      dlg.onclose = () => dlg.remove();
      q('form').onsubmit = async e => {
        e.preventDefault();
        const cur = readBrainStore();
        const profile = {
          id: editing ? editing.id : 'bp-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
          name: String(q('#brain-name').value || '').trim() || '自定义方案',
          textUrl: String(q('#brain-text-url').value || '').trim(),
          textKey: cleanKey(q('#brain-text-key').value),
          textModel: String(q('#brain-text-model').value || '').trim(),
          visionUrl: String(q('#brain-vision-url').value || '').trim(),
          visionKey: cleanKey(q('#brain-vision-key').value),
          visionModel: String(q('#brain-vision-model').value || '').trim()
        };
        if (!profile.textUrl || !profile.textKey || !profile.textModel) {
          showToast('请填写控机接口地址、API Key 和纯文本控机模型', true);
          return;
        }
        if (editing) cur.profiles = cur.profiles.map(x => x.id === editing.id ? profile : x);
        else cur.profiles.push(profile);
        cur.activeId = profile.id;
        await saveBrainStore(cur);
        showToast(editing ? `已保存方案「${profile.name}」` : `已添加并切换到方案「${profile.name}」`);
        closeDlg();
        redraw();
      };
      dlg.showModal();
      setTimeout(() => { try { q('#brain-name').focus(); } catch { /* ignore */ } }, 60);
    };
    if (name === 'settings') bindFeedback(pane, { showToast, fail });
    if(name==='settings' && nativeVoice()) {
      const revision=voiceRevision;
      PhoneAgent.getWakeWordConfig().then(cfg=>{
        if(active() && revision===voiceRevision) displayVoiceLevel(pane,cfg?.antiInterferenceLevel);
      }).catch(()=>{});
    }
    if (name === 'agent') {
      void (async () => {
        const stEl = pane.querySelector('#agent-allfiles-status');
        const permBtn = pane.querySelector('#agent-open-allfiles');
        try {
          const r = await storageStatus();
          if (!active()) return;
          if (stEl) stEl.textContent = r.allFiles ? '已开启' : '未开启 · 点下方按钮去系统设置打开';
          if (permBtn) permBtn.hidden = !!r.allFiles;
        } catch {
          if (stEl) stEl.textContent = '无法读取权限状态（仅手机 App 内可用）';
        }
        if (!active()) return;
        try {
          const ctx = await loadWorkspaceContext();
          if (!active()) return;
          const setVal = (id, text, meta='') => { const el = pane.querySelector('#' + id.replace(/^#/, '')) || pane.querySelector(id + ' .sys-value'); if (el) el.textContent = text; if (meta) { const row = el?.closest('[data-ws-go]') || el?.closest('button'); if (row) row.title = meta; } };
          setVal('#agent-ws-rules', ctx.rulesFile ? `已加载 ${ctx.rules.split('\n').length} 行` : '未设置', ctx.rulesFile || '');
          const skillNames = ctx.skills.map(s => s.name).filter(Boolean);
          setVal('#agent-ws-skills', skillNames.length ? `${skillNames.length} 个` : '暂无', skillNames.join('、'));
          const memCount = (ctx.memory || '').split('\n').filter(l => /^- \[/.test(l.trim())).length;
          setVal('#agent-ws-memory', ctx.memory ? `${memCount} 条` : '暂无', '');
        } catch {
          if (!active()) return;
          for (const sel of ['#agent-ws-rules', '#agent-ws-skills', '#agent-ws-memory']) {
            const el = pane.querySelector(sel + ' .sys-value'); if (el) el.textContent = '读取失败';
          }
        }
      })();
    }
    if (name === 'workspace') {
      const wsMode = pane.querySelector('.ws-page')?.dataset.wsMode || 'rules';
      window.__wsGo = '';
      try {
        const tt = document.querySelector('#tool-title');
        if (tt) tt.textContent = wsMode === 'skills' ? '技能包' : '项目规则';
      } catch { /* ignore */ }
      void (async () => {
        try {
          if (wsMode === 'rules') {
            const ctx = await loadWorkspaceContext();
            if (!active()) return;
            const rulesHost = pane.querySelector('#ws-rules-host');
            if (rulesHost) rulesHost.innerHTML = wsRulesCard({ rules: ctx.rules || '', rulesFile: ctx.rulesFile || '' });
          } else if (wsMode === 'skills') {
            const skillsHost = pane.querySelector('#ws-skills-host');
            if (!skillsHost) return;
            const items = await loadSkillItems();
            if (!active()) return;
            skillsHost.innerHTML = wsSkillsCard(items);
            const todo = items.filter(it => !it.zh && it.raw);
            (async () => {
              for (const it of todo) {
                if (!active()) break;
                const zh = await genSkillZh(it.name, it.raw);
                if (!active()) break;
                if (zh) {
                  const el = pane.querySelector(`.skill-item[data-skill-dir="${CSS.escape(it.dir)}"] [data-skill-zh]`);
                  if (el) el.textContent = zh;
                }
              }
            })();
          }
        } catch (e) { showToast('读取技能/规则失败：' + (e?.message || '未知错误'), true); }
      })();
    }
    if (name === 'personalize') {
      // 回复风格下拉改用应用内统一的选择弹窗（与大模型/对话服务里的下拉同款），不用系统原生单选框
      bindChoices(pane);
      // 从「技能、规则与记忆 → 长期记忆」跳过来时，定位到长期记忆并高亮
      if (window.__pendingPersFocus === 'memory') {
        window.__pendingPersFocus = '';
        setTimeout(() => {
          const card = pane.querySelector('[data-pers-card="memory"]');
          if (!card) return;
          try { card.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch { /* ignore */ }
          card.classList.add('ws-flash');
          setTimeout(() => card.classList.remove('ws-flash'), 1800);
        }, 200);
      }
      void (async () => {
        const memEl = pane.querySelector('#pers-memory');
        try {
          const ctx = await loadWorkspaceContext();
          if (!active() || !memEl) return;
          memEl.value = ctx.memory || '';
        } catch {
          if (memEl) memEl.placeholder = '读取长期记忆失败，可稍后重试';
        }
      })();
      pane.addEventListener('change', event => {
        const el = event.target;
        if (!active() || !el || !el.id) return;
        if (el.id === 'pers-user-name' || el.id === 'pers-assistant-name') {
          const patch = el.id === 'pers-user-name' ? { userName: el.value } : { assistantName: el.value };
          if (!savePersonalize(patch)) { showToast('保存失败，请检查存储空间后重试', true); return; }
          const v = el.value.trim();
          showToast(el.id === 'pers-user-name' ? (v ? `已保存称呼：${v}` : '已清空称呼') : (v ? `已保存助手名字：${v}` : '已清空助手名字'));
        } else if (el.id === 'pers-style') {
          if (!savePersonalize({ replyStyle: el.value })) { showToast('保存失败，请检查存储空间后重试', true); return; }
          const st = REPLY_STYLES.find(([k]) => k === el.value) || REPLY_STYLES[0];
          showToast(`回复风格已设为「${st[1]}」`);
        }
      });
    }
    if (name === 'capabilities') {
      let filter = 'all';
      const groupsEl = pane.querySelector('#cap-groups');
      const paintCaps = () => {
        if (!groupsEl) return;
        for (const b of pane.querySelectorAll('[data-cap-filter]')) {
          b.setAttribute('aria-pressed', String(b.dataset.capFilter === filter));
        }
        const blocks = AGENT_CAPABILITY_GROUPS.map(g => {
          const items = g.items.filter(it => filter === 'all' || it.status === filter);
          if (!items.length) return '';
          return `<section class="sys-section">
            <h3 class="chengkong-section">${escAttr(g.title)}</h3>
            <div class="chengkong-group cap-group-box">${items.map(it => `
              <div class="cap-row">
                <div class="cap-row-top">
                  <strong>${escAttr(it.name)}</strong>
                  <span class="cap-badge ${it.status === 'ready' ? 'is-ready' : 'is-plan'}">${it.status === 'ready' ? '已实现' : '暂未实现'}</span>
                </div>
                <small>${escAttr(it.desc)}</small>
                ${it.example ? `<span class="cap-ex">${escAttr(it.example)}</span>` : ''}
              </div>`).join('')}
            </div>
          </section>`;
        }).filter(Boolean).join('');
        groupsEl.innerHTML = blocks || '<div class="diag-empty">暂无匹配的能力项</div>';
      };
      for (const b of pane.querySelectorAll('[data-cap-filter]')) {
        b.onclick = () => { filter = b.dataset.capFilter; paintCaps(); };
      }
      bindFeedback(pane, { showToast, fail });
      paintCaps();
    }
    if (name === 'diagnostics') {
      let allLogs = [];
      let filter = 'all';
      let range = '1h';
      const rangeSinceMs = r => {
        const now = Date.now();
        if (r === '15m') return now - 15 * 60000;
        if (r === '1h') return now - 60 * 60000;
        if (r === 'today') { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); }
        if (r === '24h') return now - 24 * 3600000;
        return 0;
      };
      const rangeLabel = r => ({ '15m': '近15分钟', '1h': '近1小时', today: '今天', '24h': '近24小时', all: '全部' }[r] || '全部');
      const getVisibleLogs = () => {
        const since = rangeSinceMs(range);
        return allLogs.filter(it => {
          if (since > 0 && Number(it.startedAt || 0) < since) return false;
          if (filter === 'fail') return !it.ok;
          if (filter === 'voice') return it.source === 'voice' || it.source === 'wake' || it.source === 'stt';
          if (filter !== 'all') return it.source === filter;
          return true;
        });
      };
      const srcLabel = s => s === 'chat' ? '对话链路' : s === 'sched' ? '定时任务' : '语音唤醒链路';
      const fmtTime = ts => {
        if (!ts) return '';
        const dt = new Date(ts);
        const pad = n => String(n).padStart(2, '0');
        return `${dt.getMonth()+1}/${dt.getDate()} ${pad(dt.getHours())}:${pad(dt.getMinutes())}:${pad(dt.getSeconds())}`;
      };
      const fmtDur = ms => ms >= 1000 ? `${(ms/1000).toFixed(2)}s` : `${Math.max(0, Math.round(ms||0))}ms`;
      const formatOneText = it => {
        const steps = Array.isArray(it.steps) ? it.steps : [];
        return [
          `[${it.ok ? '成功' : '失败'}] [${srcLabel(it.source)}] ${it.goal || '(无标题)'}`,
          `时间：${fmtTime(it.startedAt)} · 耗时：${fmtDur(it.durationMs)}${it.appVersion ? ' · v' + it.appVersion : ''}`,
          it.device ? `设备：${it.device}` : '',
          it.summary ? `结果：${it.summary}` : '',
          steps.length ? `操作日志（${steps.length} 条）：\n` + steps.map((s, idx) => `  ${idx+1}. ${s}`).join('\n') : ''
        ].filter(Boolean).join('\n');
      };
      const paintDiag = () => {
        if (!active()) return;
        const list = getVisibleLogs();
        const listEl = pane.querySelector('#diag-list');
        const cntEl = pane.querySelector('#diag-count');
        if (cntEl) cntEl.textContent = `${rangeLabel(range)} · 显示 ${list.length} 条（本地共 ${allLogs.length} 条）`;
        for (const b of pane.querySelectorAll('[data-diag-filter]')) {
          b.setAttribute('aria-pressed', String(b.dataset.diagFilter === filter));
        }
        for (const b of pane.querySelectorAll('[data-diag-range]')) {
          b.setAttribute('aria-pressed', String(b.dataset.diagRange === range));
        }
        if (!listEl) return;
        if (!list.length) {
          listEl.innerHTML = `<div class="diag-empty">${allLogs.length ? '当前筛选条件下暂无日志' : '还没有任务操作日志。执行一次语音控机、对话控机或定时任务后会自动记录在这里。'}</div>`;
          return;
        }
        listEl.innerHTML = list.map(it => {
          const steps = Array.isArray(it.steps) ? it.steps : [];
          return `<details class="diag-card ${it.ok ? 'is-ok' : 'is-err'}">
            <summary>
              <div class="diag-head">
                <span class="diag-pill ${it.ok ? 'is-ok' : 'is-err'}">${it.ok ? '成功' : '失败'}</span>
                <span class="diag-src">${escAttr(srcLabel(it.source))}</span>
                <span class="diag-meta">${escAttr(fmtTime(it.startedAt))} · ${escAttr(fmtDur(it.durationMs))}</span>
              </div>
              <strong class="diag-goal">${escAttr(it.goal || '(无标题)')}</strong>
              ${it.summary ? `<p class="diag-sum">${escAttr(it.summary)}</p>` : ''}
            </summary>
            <div class="diag-body">
              ${steps.length ? `<pre class="diag-steps">${escAttr(steps.map((s, i) => `${i+1}. ${s}`).join('\n'))}</pre>` : '<div class="diag-no-step">（本条无分步日志）</div>'}
              <div class="diag-row-acts">
                <button type="button" class="diag-act-btn" data-diag-copy="${escAttr(it.id)}">复制此条</button>
                <button type="button" class="diag-act-btn is-primary" data-diag-share="${escAttr(it.id)}">导出分享</button>
              </div>
            </div>
          </details>`;
        }).join('');
        for (const b of listEl.querySelectorAll('[data-diag-copy]')) {
          b.onclick = async () => {
            const it = allLogs.find(x => x.id === b.dataset.diagCopy);
            if (!it) return;
            try { await navigator.clipboard.writeText(formatOneText(it)); showToast('已复制该条诊断日志'); }
            catch { showToast('复制失败', true); }
          };
        }
        for (const b of listEl.querySelectorAll('[data-diag-share]')) {
          b.onclick = async () => {
            const id = b.dataset.diagShare;
            if (nativeVoice() && typeof PhoneAgent.exportTaskDiagnosticLogs === 'function') {
              try {
                await PhoneAgent.exportTaskDiagnosticLogs({ id, share: true });
              } catch (e) { fail(e); }
            } else {
              const it = allLogs.find(x => x.id === id);
              if (it) { await navigator.clipboard.writeText(formatOneText(it)).catch(() => {}); showToast('已复制诊断日志（手机端可直接分享文件）'); }
            }
          };
        }
      };
      const paintWakeHealth = w => {
        const el = pane.querySelector('#diag-wake-health');
        if (!el) return;
        if (!w || (!w.enabled && !w.hitCount && !w.silentCount && !w.rejectCount && !w.lastEvent)) {
          el.hidden = true;
          return;
        }
        el.hidden = false;
        const ok = w.enabled && w.micGranted && w.fgsRunning && w.fgsType === 'microphone' && w.captureAlive && !w.mediaBlocked;
        const badgeTxt = !w.enabled ? '未开启'
          : !w.micGranted ? '缺麦克风权限'
          : !w.fgsRunning ? '前台服务未启动'
          : w.fgsType !== 'microphone' ? `FGS降级(${w.fgsType})`
          : w.mediaBlocked ? `外放隔离中`
          : w.captureAlive ? '待命健康' : '采集未就绪';
        const sensTxt = w.sensitivity === 0 ? '灵敏' : w.sensitivity === 2 ? '强抗干扰' : '均衡';
        const lastHitTxt = w.lastHitAt ? fmtTime(w.lastHitAt) : '暂无';
        const timeline = Array.isArray(w.timeline) ? w.timeline : [];
        el.innerHTML = `<div class="diag-wake-head">
            <strong>语音唤醒链路实时体检</strong>
            <span class="diag-pill ${ok ? 'is-ok' : 'is-err'}">${escAttr(badgeTxt)}</span>
          </div>
          <div class="diag-wake-grid">
            <span>唤醒词：<b>${escAttr(w.phrase || '小袋小袋')}</b>（${sensTxt}）</span>
            <span>前台服务：<b>${w.fgsRunning ? escAttr(w.fgsType || '运行中') : '未运行'}</b>（启动 ${Number(w.fgsStartCount || 0)} 次）</span>
            <span>采集通道：<b>${escAttr(w.audioSource || 'none')}</b> · 非零帧 <b>${Number(w.nonZeroRatio || 0)}%</b></span>
            <span>实时音量：RMS <b>${Number(w.lastRms || 0)}</b> · 底噪 <b>${Number(w.lastFloor || 0)}</b></span>
            <span>命中/过滤/无声：<b>${Number(w.hitCount || 0)}</b> / <b>${Number(w.rejectCount || 0)}</b> / <b>${Number(w.silentCount || 0)}</b></span>
            <span>最近命中：<b>${escAttr(lastHitTxt)}</b></span>
          </div>
          ${w.lastEvent || w.fgsLastError ? `<p class="diag-wake-note">最新状态：${escAttr(w.lastEvent || '')}${w.fgsLastError ? ` · FGS异常：${escAttr(w.fgsLastError)}` : ''}</p>` : ''}
          ${timeline.length ? `<details class="diag-wake-tl"><summary>查看底层链路追踪（最近 ${timeline.length} 条）</summary><pre class="diag-steps">${escAttr(timeline.join('\n'))}</pre></details>` : ''}`;
      };
      const loadDiag = async () => {
        if (!nativeVoice() || typeof PhoneAgent.getTaskDiagnosticLogs !== 'function') {
          allLogs = [];
          paintWakeHealth(null);
          paintDiag();
          return;
        }
        try {
          const [r, w] = await Promise.all([
            PhoneAgent.getTaskDiagnosticLogs().catch(() => ({ logs: [] })),
            typeof PhoneAgent.getWakeDiagnostics === 'function'
              ? PhoneAgent.getWakeDiagnostics().catch(() => null)
              : Promise.resolve(null)
          ]);
          allLogs = Array.isArray(r?.logs) ? r.logs : [];
          paintWakeHealth(w);
        } catch { allLogs = []; paintWakeHealth(null); }
        paintDiag();
      };
      for (const b of pane.querySelectorAll('[data-diag-filter]')) {
        b.onclick = () => { filter = b.dataset.diagFilter; paintDiag(); };
      }
      for (const b of pane.querySelectorAll('[data-diag-range]')) {
        b.onclick = () => { range = b.dataset.diagRange; paintDiag(); };
      }
      pane.querySelector('[data-diag-refresh]')?.addEventListener('click', () => void loadDiag());
      pane.querySelector('[data-diag-export]')?.addEventListener('click', async () => {
        const list = getVisibleLogs();
        if (!list.length) { showToast(`${rangeLabel(range)}暂无可导出的日志`); return; }
        const sinceMs = rangeSinceMs(range);
        if (nativeVoice() && typeof PhoneAgent.exportTaskDiagnosticLogs === 'function') {
          try {
            const res = await PhoneAgent.exportTaskDiagnosticLogs({ share: true, sinceMs });
            showToast(res?.filename ? `已导出 ${rangeLabel(range)}（${res.filename}）` : '已调起分享');
          } catch (e) { fail(e); }
        } else {
          const txt = list.map(formatOneText).join('\n\n---\n\n');
          await navigator.clipboard.writeText(txt).catch(() => {});
          showToast(`已复制 ${rangeLabel(range)} ${list.length} 条诊断日志`);
        }
      });
      pane.querySelector('[data-diag-copy-all]')?.addEventListener('click', async () => {
        const list = getVisibleLogs();
        if (!list.length) { showToast(`${rangeLabel(range)}暂无日志可复制`); return; }
        const txt = list.map(formatOneText).join('\n\n---\n\n');
        try { await navigator.clipboard.writeText(txt); showToast(`已复制 ${rangeLabel(range)} ${list.length} 条日志`); }
        catch { showToast('复制失败', true); }
      });
      pane.querySelector('[data-diag-clear]')?.addEventListener('click', async () => {
        if (!allLogs.length) { showToast('当前没有日志'); return; }
        if (!await confirmAction({ title: '清空所有诊断日志？', message: '清空后无法恢复，仅影响本地排障记录，不会删除对话记录。', confirmText: '清空', danger: true })) return;
        if (nativeVoice() && typeof PhoneAgent.clearTaskDiagnosticLogs === 'function') {
          await PhoneAgent.clearTaskDiagnosticLogs().catch(() => {});
        }
        allLogs = [];
        paintDiag();
        showToast('已清空诊断日志');
      });
      void loadDiag();
    }
    if(name==='about') {
      void loadRepoContributors(pane);
    }
    const refreshAuth = async () => {
      if (!active() || name !== 'auth') return;
      let curPrefs = prefs();
      if (!mobile) {
        pane.innerHTML = authPage({ _loaded: true, brandLabel: '浏览器预览', accessibilityEnabled: false, micGranted: false, overlayGranted: false, exactAlarmGranted: false, notificationsEnabled: false, batteryIgnored: false, shizukuInstalled: false, shizukuRunning: false, shizukuGranted: false }, curPrefs);
        return;
      }
      const [pa, alarm, sz] = await Promise.all([
        PhoneAgent.getStatus?.().catch?.(() => ({})) || {},
        ScheduledTask.exactAlarmStatus?.().catch?.(() => ({ exactAllowed: true, needsUserGrant: false })) || { exactAllowed: true, needsUserGrant: false },
        PhoneAgent.shizukuStatus?.().catch?.(() => ({})) || {}
      ]);
      if (!active()) return;
      // 原生侧开关是准：若本地偏好与原生不一致（如升级/清缓存后），以原生为准回写，避免 UI 与实际行为相反
      if (typeof sz?.backendEnabled === 'boolean' && prefs().vdBackend !== sz.backendEnabled) {
        setPref('vdBackend', sz.backendEnabled);
      }
      curPrefs = prefs();
      const pos = root.scrollTop;
      pane.innerHTML = authPage({
        _loaded: true,
        ...pa,
        exactAlarmGranted: alarm?.exactAllowed !== false && !alarm?.needsUserGrant,
        shizukuInstalled: sz?.shizukuInstalled,
        shizukuRunning: Boolean(sz?.running),
        shizukuGranted: Boolean(sz?.granted)
      }, curPrefs);
      root.scrollTop = pos;
    };
    if (name === 'auth') {
      void refreshAuth();
      if (typeof window.__pocketAuthResumeCleanup === 'function') window.__pocketAuthResumeCleanup();
      const onRes = () => { if (active() && name === 'auth') void refreshAuth(); };
      window.addEventListener('frame-resume', onRes);
      window.__pocketAuthResumeCleanup = () => window.removeEventListener('frame-resume', onRes);
    }
    if(name==='storage') {
      storageSummary(pane,data.storage).catch(fail);
      const input=pane.querySelector('#backup-file');
      input.onchange=async()=>{
        const file=input.files[0];input.value='';
        try{await restoreData(file,life,showToast,active);if(active())await storageSummary(pane,net.getHomeData().storage);}
        catch(e){fail(e);}
      };
    }
    if(mobile && ['privacy','background'].includes(name)) {
      Device.status().then(d=>{
        if(active()){
          const pos=root.scrollTop;
          pane.innerHTML=draw(d);
          root.scrollTop=pos;
        }
      }).catch(()=>{if(active())showToast('系统状态读取失败，请重新进入页面',true);});
    }
    if(name==='notices' && net.notices.native()) net.notices.status().then(s=>{
      if(!active())return;
      const values=pane.querySelectorAll('[data-sys=permission] .sys-value,[data-sys=channel] .sys-value');
      values[0].textContent=!s?'查看系统设置':s.enabled?'已允许':'未开启';
      if(s?.sound!=null)values[1].textContent=state(s.sound);
      if(s?.vibration!=null)values[2].textContent=state(s.vibration);
    });
    root.scrollTop=lastScroll;
    pane.onclick=async event=>{
      const button=event.target.closest('button');
      if(!button || button.disabled || !active())return;
      if(button.dataset.sysHelp) {
        showVoiceHelpDialog(button.dataset.sysHelp);
        return;
      }
      if(button.dataset.persRestore) {
        button.disabled=true;
        try {
          const ok=await confirmAction('恢复默认个性化内容？','人设设定与给助手的指令',
            '将用随应用预置的默认内容覆盖你当前修改的人设设定和给助手的指令，覆盖后无法撤回；称呼与回复风格不受影响。','恢复默认');
          if(!ok || !active()) return;
          if(!savePersonalize({instructions:DEFAULT_PERSONALIZE.instructions,persona:DEFAULT_PERSONALIZE.persona})) {
            showToast('恢复失败，请检查存储空间后重试',true);
            return;
          }
          showToast('已恢复默认内容');
          navigate('personalize',button);
        } finally { button.disabled=false; }
        return;
      }
      // 「技能、规则与记忆」子页面的操作按钮（data-ws=…）
      if (button.dataset.ws) {
        const wsAct = button.dataset.ws;
        const dir = button.dataset.dir || '';
        if (wsAct === 'save-rules') {
          const ta = pane.querySelector('#ws-rules-text');
          if (!ta) return;
          const val = String(ta.value || '').replace(/\r\n/g, '\n');
          try {
            const r = await DevTools.writeFile({ path: 'AGENTS.md', content: val, overwrite: true });
            if (!r?.ok) { showToast('保存失败：' + (r?.error || '未知错误'), true); return; }
            showToast('项目规则已保存到工作副本 AGENTS.md');
          } catch (e) { showToast('保存失败：' + (e?.message || '未知错误'), true); }
          return;
        }
        if (wsAct === 'skill-del') {
          if (!dir) return;
          if (!await confirmAction('删除这个技能？', dir, '会删除工作副本 skills/' + dir + '/SKILL.md（删除前自动备份），删掉后「可用技能」里不再出现。', '删除')) return;
          const r = await removeSkill(dir);
          if (!r?.ok) { showToast(r?.error || '删除失败', true); return; }
          showToast('已删除技能：' + dir);
          redraw();
          return;
        }
        if (wsAct === 'skill-zh') {
          if (!dir) return;
          const raw = await readWorkspaceFile('skills/' + dir + '/SKILL.md');
          if (!raw) { showToast('读取技能原文失败', true); return; }
          const zh = await genSkillZh(dir, raw);
          if (!zh) { showToast('生成中文说明失败（请检查站点模型是否可用）', true); return; }
          const el = pane.querySelector('.skill-item[data-skill-dir="' + CSS.escape(dir) + '"] [data-skill-zh]');
          if (el) el.textContent = zh;
          showToast('已生成中文说明');
          return;
        }
        if (wsAct === 'goto-memory') { window.__pendingPersFocus = 'memory'; navigate('personalize', button); return; }
        return;
      }
      const {sys:action,switch:key,prefChoice,value,qTool}=button.dataset;
      button.disabled=true;
      try{
        if(button.dataset.persEdit) {
          const key = button.dataset.persEdit;
          const card = pane.querySelector(`[data-pers-card="${key}"]`);
          const ta = pane.querySelector(`#pers-${key}`);
          if (!card || !ta) return;
          card.classList.add('is-editing');
          ta.readOnly = false;
          ta.dataset.orig = ta.value;
          const acts = pane.querySelector(`[data-pers-acts="${key}"]`);
          if (acts) acts.hidden = false;
          button.hidden = true;
          ta.focus();
          try { ta.setSelectionRange(ta.value.length, ta.value.length); } catch { /* ignore */ }
          return;
        }
        if(button.dataset.persCancel) {
          const key = button.dataset.persCancel;
          const card = pane.querySelector(`[data-pers-card="${key}"]`);
          const ta = pane.querySelector(`#pers-${key}`);
          if (card && ta) { ta.value = ta.dataset.orig || ''; ta.readOnly = true; card.classList.remove('is-editing'); }
          const acts = pane.querySelector(`[data-pers-acts="${key}"]`); if (acts) acts.hidden = true;
          const editBtn = pane.querySelector(`[data-pers-edit="${key}"]`); if (editBtn) editBtn.hidden = false;
          return;
        }
        if(button.dataset.persSave) {
          const key = button.dataset.persSave;
          const ta = pane.querySelector(`#pers-${key}`);
          if (!ta) return;
          const val = ta.value;
          if (key === 'memory') {
            const r = await writeMemory(val);
            if (!r?.ok) { showToast(`保存失败：${r?.error || '写入失败'}`, true); return; }
            ta.value = val.replace(/\r\n/g, '\n').replace(/\s+$/, '') + (val.trim() ? '\n' : '');
          } else {
            if (!savePersonalize({ [key]: val })) { showToast('保存失败，请检查存储空间后重试', true); return; }
          }
          ta.dataset.orig = ta.value;
          ta.readOnly = true;
          const card = pane.querySelector(`[data-pers-card="${key}"]`); if (card) card.classList.remove('is-editing');
          const acts = pane.querySelector(`[data-pers-acts="${key}"]`); if (acts) acts.hidden = true;
          const editBtn = pane.querySelector(`[data-pers-edit="${key}"]`); if (editBtn) editBtn.hidden = false;
          showToast(key === 'memory' ? '长期记忆已保存' : key === 'persona' ? '人设设定已保存' : '给助手的指令已保存');
          return;
        }
        if(button.dataset.agentMode) {
          const nextMode = button.dataset.agentMode;
          if (!WORK_MODES.some(([k]) => k === nextMode)) return;
          setWorkMode(nextMode);
          for (const b of pane.querySelectorAll('[data-agent-mode]')) b.setAttribute('aria-pressed', String(b.dataset.agentMode === nextMode));
          const def = WORK_MODES.find(([k]) => k === nextMode);
          showToast(`已切换为「${def ? def[1] : '默认'}」工作模式`);
          return;
        }
        if(button.dataset.agentToggle==='devTools') {
          const cfg = net.getAgentConfig?.() || {};
          const next = !cfg.devToolsEnabled;
          if (!net.setAgentConfig?.({ devToolsEnabled: next })) { showToast('保存失败，请检查存储空间后重试', true); return; }
          showToast(next ? '已开启开发工具' : '已关闭开发工具（开发类工具与检查点停止生效）');
          redraw();
          return;
        }
        if(button.dataset.agentToggle==='chatImages') {
          const cfg = net.getAgentConfig?.() || {};
          const next = !(cfg.chatImagesEnabled !== false);
          if (!net.setAgentConfig?.({ chatImagesEnabled: next })) { showToast('保存失败，请检查存储空间后重试', true); return; }
          showToast(next ? '已开启对话展示图片' : '已关闭对话展示图片（回复不再配图）');
          redraw();
          return;
        }
        if(button.dataset.voiceLevel!==undefined) {
          const level=Number(button.dataset.voiceLevel);
          const revision=++voiceRevision;
          if(nativeVoice()) {
            const result=await PhoneAgent.setAntiInterferenceLevel({level});
            if(!result?.ok || result.level!==level) throw new Error('语音灵敏度保存失败');
          }
          if(voiceRevision===revision) displayVoiceLevel(pane,level);
          return;
        }
        if(prefChoice) {
          setPref(prefChoice,value);redraw();return;
        }
        if(key) {
          const enable=button.getAttribute('aria-checked')!=='true';
          if(key==='otaAuto') {
            saveOtaConfig({ autoCheck: enable });
          } else if(key==='wakeWord') {
            const cur = getWakeWordCfg();
            const saved = await setWakeWordCfg({ enabled: enable, phrase: cur.phrase });
            if (!saved) return showToast('唤醒设置未生效，请重试',true);
            showToast(enable
              ? (saved.micGranted === false ? '请授予麦克风权限后再开启唤醒词' : !saved.listening ? '唤醒设置已保存' : `常驻语音唤醒已启动，喊「${saved.phrase}」即可唤醒`)
              : '已关闭常驻语音唤醒');
          } else if(['ai','http'].includes(key)) {
            if(!net.setAlert(key,enable))return;
          } else if(['secure','lock'].includes(key)) {
            await Device.privacy({key,value:enable});
          } else if(key==='vdBackend') {
            await PhoneAgent.setVdEnabled?.({enabled:enable}).catch?.(()=>null);
            setPref(key,enable);
          } else if(key==='customBrain') {
            const store = readBrainStore();
            store.enabled = enable;
            await saveBrainStore(store);
            const p = brainProfile(store);
            showToast(enable
              ? (p ? `已开启自定义控机大脑 · 当前方案：${p.name}` : '已开启自定义控机大脑 · 当前方案：内置智谱（默认）')
              : '已切回默认控机大脑');
            if (enable) { navigate('brain', button); return; }
            redraw();
            return;
          } else {setPref(key,enable);refresh();}
          redraw();return;
        }
        switch(action) {
          case 'navigate': navigate(qTool,button);break;
          case 'open-workspace': {
            window.__wsGo = button.dataset.wsGo || 'rules';
            navigate('workspace', button);
            break;
          }
          case 'goto-memory': {
            // 跳到「个性化」，定位到长期记忆
            window.__pendingPersFocus = 'memory';
            navigate('personalize', button);
            break;
          }
          case 'agent-goto-memory': {
            window.__pendingPersFocus = 'memory';
            navigate('personalize', button);
            break;
          }
          case 'agent-open-allfiles': await openAllFilesSettings();break;
          case 'agent-save-mcp': {
            const raw = pane.querySelector('#agent-mcp')?.value || '';
            if (!net.setAgentConfig?.({ mcpServers: raw })) { showToast('保存失败，请检查存储空间后重试', true); break; }
            showToast('MCP 配置已保存，重新进入对话生效');
            break;
          }
          case 'agent-projects-more': showAgentProjectsDialog(redraw, showToast); break;
          case 'agent-project-remove': {
            const id = button.dataset.agentProject || '';
            const p = listProjects().find(x => x.id === id);
            if (!p) break;
            if (!await confirmAction('移除这个项目分组？', p.name, '只移除侧边栏里的项目分组，不会删除手机文件夹里的文件；该组下的话题会回到「未分组对话」。', '移除')) break;
            const r = await removeProject(id);
            if (!r.ok) { showToast(r.error || '移除失败', true); break; }
            showToast('已移除项目分组：' + p.name);
            redraw();
            break;
          }
          case 'brain-open': navigate('brain',button);break;
          case 'model-cfg': navigate('relay',button,'config');break;
          case 'chats': navigate('relay',button,'chat');document.querySelector('#chat-list-btn')?.click();break;
          case 'days': case 'score': case 'vault': navigate(action,button);break;
          case 'gallery': openGallery();break;
          case 'test': await net.notices.test();break;
          case 'permission': case 'channel': await net.notices.permission(action==='permission');redraw();break;
          case 'sync': await net.syncSchedules();redraw();break;
          case 'auth-refresh': await refreshAuth();showToast('已刷新权限状态');break;
          case 'brain-pick': {
            const id = button.dataset.brainId || BRAIN_DEFAULT;
            const store = readBrainStore();
            if (id !== BRAIN_DEFAULT && !store.profiles.some(p => p.id === id)) break;
            store.activeId = id;
            await saveBrainStore(store);
            const picked = brainProfile(store);
            showToast(id === BRAIN_DEFAULT ? '已切换到内置智谱（默认方案）' : `已切换到方案「${picked ? picked.name : ''}」`);
            redraw();
            break;
          }
          case 'brain-add': openBrainDialog(''); button.disabled = false; break;
          case 'brain-edit': openBrainDialog(button.dataset.brainId || ''); button.disabled = false; break;
          case 'brain-del': {
            const id = button.dataset.brainId || '';
            const store = readBrainStore();
            const target = store.profiles.find(p => p.id === id);
            if (!target) { button.disabled = false; break; }
            if (!await confirmAction('删除这个控机方案？', target.name, '删除后不可恢复；如果它正在使用，会切回内置智谱（默认方案）。', '删除')) { button.disabled = false; break; }
            store.profiles = store.profiles.filter(p => p.id !== id);
            if (store.activeId === id) store.activeId = BRAIN_DEFAULT;
            await saveBrainStore(store);
            showToast('已删除方案：' + target.name);
            redraw();
            break;
          }
          case 'auth-a11y': await PhoneAgent.openAccessibilitySettings?.().catch?.(() => Device.open({ page: 'accessibility' }));break;
          case 'shizuku-auth': {
            const sr = await PhoneAgent.requestShizukuPermission?.().catch?.(e => ({ granted: false, error: e?.message || '' })) || {};
            if (sr.granted) showToast('Shizuku 已授权，后台任务不再弹窗');
            else showToast(sr.running === false ? 'Shizuku 未运行，请先启动 Shizuku 应用' : '未获得授权：请在弹窗中点「始终允许」', true);
            await refreshAuth();
            break;
          }
          case 'shizuku-open': {
            try {
              const r = await PhoneAgent.openShizukuApp?.() || {};
              if (r.installing) { showToast('已调起安装，请点「安装」，装完再回来点一次启动'); await refreshAuth(); }
            } catch (e) { showToast(e?.message || '无法打开 Shizuku', true); }
            break;
          }
          case 'auth-mic': {
            const mr = await PhoneAgent.requestMicPermission?.().catch?.(() => null);
            if (mr?.granted) { showToast('麦克风权限已开启'); await refreshAuth(); }
            else { await Device.open({ page: 'permissions' }); }
            break;
          }
          case 'auth-overlay': await PhoneAgent.openOverlaySettings?.().catch?.(() => Device.open({ page: 'permissions' }));break;
          case 'auth-alarm': await ScheduledTask.openExactAlarmSettings?.().catch?.(() => Device.open({ page: 'permissions' }));break;
          case 'auth-noti': await net.notices.permission(true);await refreshAuth();break;
          case 'auth-battery': await Device.open({ page: 'battery' });break;
          case 'accessibility': case 'battery': case 'permissions': case 'startup': case 'security':
            await Device.open({page:action});break;
          case 'wake-phrase': {
            const cur = getWakeWordCfg();
            const dlg = document.createElement('dialog');
            dlg.className = 'tool-dialog';
            dlg.innerHTML = `<form style="display:flex;flex-direction:column;gap:12px;padding:16px">
              <strong style="font-size:15px">自定义语音唤醒词</strong>
              <p style="margin:0;font-size:12.5px;opacity:.72">支持用逗号分隔多个唤醒词（如「小袋小袋,你好口袋」）。开启唤醒词模式后，说出唤醒词即可触发。</p>
              <input id="wake-phrase-input" type="text" maxlength="40" placeholder="例如：小袋小袋" value="${escAttr(cur.phrase)}" style="padding:10px 12px;border-radius:10px;border:1px solid rgba(15,23,42,.18);font-size:14px" />
              <div style="display:flex;flex-wrap:wrap;gap:6px">
                ${['小袋小袋','你好口袋','口袋助手','贾维斯'].map(pr=>`<button type="button" data-wake-preset="${pr}" style="border:1px solid rgba(15,23,42,.14);background:rgba(64,90,79,.08);padding:4px 10px;border-radius:999px;font-size:12px;cursor:pointer">${pr}</button>`).join('')}
              </div>
              <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:4px">
                <button type="button" data-wake-cancel style="padding:7px 14px;border-radius:9px;border:1px solid rgba(15,23,42,.14);background:transparent">取消</button>
                <button type="submit" style="padding:7px 16px;border-radius:9px;border:0;background:#2f6b56;color:#fff;font-weight:600">保存</button>
              </div>
            </form>`;
            for (const preset of dlg.querySelectorAll('[data-wake-preset]')) {
              preset.onclick = () => { dlg.querySelector('#wake-phrase-input').value = preset.dataset.wakePreset; };
            }
            dlg.querySelector('[data-wake-cancel]').onclick = () => dlg.close();
            dlg.querySelector('form').onsubmit = async e => {
              e.preventDefault();
              const val = dlg.querySelector('#wake-phrase-input').value.trim();
              if (!val) return showToast('请输入至少一个唤醒词', true);
              const saved = await setWakeWordCfg({ enabled: true, phrase: val });
              if (!saved || saved.micGranted === false) return showToast(saved ? '请先授予麦克风权限' : '唤醒设置未生效，请重试', true);
              showToast(`已保存唤醒词「${saved.phrase}」`);
              dlg.close();
              redraw();
            };
            dlg.onclose = () => dlg.remove();
            document.body.appendChild(dlg);
            dlg.showModal();
            break;
          }
          case 'changelog':
            showChangelogModal({ auto: false });break;
          case 'ota-check':
            await checkForOtaUpdate({ silent: false, showToast });break;
          case 'export': await exportData(showToast);break;
          case 'restore': pane.querySelector('#backup-file').click();break;
          case 'recents':
            if(await confirmAction('清空最近工具记录？','仅移除首页的工具使用记录','工具中的数据和内容都会保留。','清空')){
              clearRecentTools();refresh();showToast('最近工具记录已清空');
            }
            break;
          case 'cache': {
            const {bytes:count}=await Device.cache({clear:false});
            if(!count){showToast('没有可清理的缓存');break;}
            if(active() && await confirmAction('清理缓存？','可释放约 '+bytes(count),'仅移除过期的分享和拍照临时文件，保留作品、会话与附件。','清理')) {
              const cleared=await Device.cache({clear:true});
              showToast('已清理 '+bytes(cleared.bytes));redraw();
            }
            break;
          }
        }
      }catch(error){fail(error);}
      finally{button.disabled=false;}
    };
  };
  for(const name of Object.keys(settingsTitles)) pages[name]=root=>render(root,name);
  return {pages,resume(root,name){if(['notices','background','privacy','agent'].includes(name))render(root,name,true);}};
}
