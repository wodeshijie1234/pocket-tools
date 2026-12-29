import {registerPlugin} from '@capacitor/core';
import {createElement,ChevronRight,Palette,Bell,BatteryCharging,ShieldCheck,Database,SlidersHorizontal,Info,
  Check,ArrowUpFromLine,ArrowDownToLine,Trash2,MessagesSquare,Clapperboard,Activity,CalendarDays,Trophy,LockKeyhole,
  RefreshCw,Sparkles,FileText,Cpu} from 'lucide';
import {choices,prefs,setPref,onDevice,Device} from './system-preferences.js';
import {clearRecentTools} from './tool-usage.js';
import {librarySummary} from './library.js';
import {attachmentSummary} from './chat-files.js';
import {confirmAction} from './tool-dialogs.js';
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

export const settingsTitles={settings:'设置',auth:'系统与授权管理',appearance:'外观与显示',notices:'通知管理',background:'后台与巡检',
  privacy:'隐私与安全',storage:'存储与备份',capabilities:'Agent 能力与反馈',diagnostics:'日志诊断',general:'通用设置',about:'Contributions 与关于'};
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
function showVoiceHelpDialog(topic) {
  const wake = getWakeWordCfg();
  const map = {
    wakeWord: {
      title: '语音唤醒词模式',
      body: `在线识别唤醒词，外放时暂停识别。安静后喊「${wake.phrase}」即可唤醒。`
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
  const info = map[topic];
  if (!info) return;
  const dlg = document.createElement('dialog');
  dlg.className = 'sys-help-dialog';
  dlg.innerHTML = `<div class="sys-help-card">
    <header><h3>${escAttr(info.title)}</h3><button type="button" data-help-close aria-label="关闭">×</button></header>
    <p>${escAttr(info.body)}</p>
    <div class="sys-help-foot"><button type="button" class="sys-hero-btn is-primary" data-help-close>知道了</button></div>
  </div>`;
  dlg.addEventListener('click', e => {
    if (e.target === dlg || e.target.closest('[data-help-close]')) dlg.close();
  });
  dlg.onclose = () => dlg.remove();
  document.body.appendChild(dlg);
  dlg.showModal();
}
const appOnly='请在手机 App 内设置';
const deviceOnly=(title,note='')=>row(title,'手机端', '',note);
const home=(p,alerts)=>{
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
    section('语音与唤醒',
      `<div class="sys-item sys-item-split">${voiceHelpBtn('wakeWord','语音唤醒词模式')}<button type="button" role="switch" aria-checked="${wake.enabled}" data-switch="wakeWord" class="sys-toggle-hit" aria-label="语音唤醒词模式"><i class="sys-toggle"></i></button></div>`+
      `<div class="sys-item sys-item-split">${voiceHelpBtn('wakePhrase','自定义唤醒词')}<button type="button" class="sys-row-hit" data-sys="wake-phrase"><span class="sys-value">${escAttr(wake.phrase)}</span>${icon(ChevronRight)}</button></div>`+
      `<div class="sys-option">${voiceHelpBtn('voiceLevel','语音灵敏度')}
      <div class="sys-pick" role="group" aria-label="语音灵敏度">${voiceLevels.map((name,i)=>
        `<button type="button" data-voice-level="${i}" aria-pressed="${i===voiceLevel}">${name}</button>`).join('')}</div></div>`),
    section('系统与外观',
      categories('auth',ShieldCheck,'teal','全部权限授权、防杀自启动、版本更新与系统偏好')+
      categories('appearance',Palette,'violet',`${choices.theme[p.theme]}配色 · ${choices.mode[p.mode]} · ${choices.font[p.font]}字号`)+
      categories('notices',Bell,'ochre',`模型${state(alerts.ai)} · 站点${state(alerts.http)}`)),
    section('安全、数据与关于',
      categories('capabilities',Sparkles,'blue','查看已实现与规划中的 Agent 能力 · 功能建议与 Bug 反馈')+
      categories('diagnostics',FileText,'teal','记录每次任务完整操作日志，支持一键导出与分享排障')+
      categories('privacy',ShieldCheck,'blue','应用锁、防截屏与首页预览保护')+
      categories('storage',Database,'rose','空间统计、清缓存与加密备份')+
      categories('about',Info,'violet','Contributions 贡献者 · 应用信息与使用说明'))
  ].join('');
};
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
    ),
    section('应用更新与版本',
      row('检查更新', `当前 v${version}`, 'ota-check', '检测并一键在线升级到最新版本', RefreshCw, 'teal') +
      toggle('otaAuto', '启动时自动检查更新', otaAuto, '发现新版本时弹窗提醒一键升级') +
      row('版本更新日志', '查看', 'changelog', '查看历史版本新增功能与修复记录', FileText, 'blue')
    ),
    section('系统交互与启动偏好',
      choice(pref, 'start', '启动后默认进入') +
      choice(pref, 'scope', '监控默认打开') +
      toggle('haptics', '触觉反馈', pref.haptics, '点击、切换标签与唤醒时轻柔振动') +
      toggle('history', '记录最近使用的工具', pref.history, '关闭后停止记录并隐藏首页快捷入口')
    )
  ].join('');
}
function appearance(p) {
  return section('主题配色',`<div class="theme-options">${Object.entries(choices.theme).map(([id,name])=>`<button data-pref-choice="theme" data-value="${id}" aria-pressed="${p.theme===id}"><span class="theme-card"><i></i><i></i><i></i></span><span>${name}${p.theme===id?icon(Check):''}</span></button>`).join('')}</div>`)+
    section('显示',choice(p,'mode','深色模式')+choice(p,'font','字体大小'))+
    `<div class="sys-sample"><strong>文字预览</strong><p>调整配色或字号后，可在这里查看效果。</p></div>`;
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
    section('系统权限',onDevice()?row('权限管理','应用详情','permissions')+row('锁屏凭据','安全设置','security'):deviceOnly('权限管理',appOnly),
      '仅在你选择文件、相册或拍照时访问相应内容。应用锁使用系统验证，应用不保存锁屏密码。')+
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
    '后台任务由系统调度，最短周期为 15 分钟，省电或锁屏时可能延迟。前台周期在各自的监控页设置。')+
    section('系统设置',onDevice()?row('无障碍权限','前往开启','accessibility','语音控机与手机操作模式所需')+
      row('自启动','前往设置','startup','允许应用在需要时启动')+row('电池优化',!d?'查看':d.batteryExempt?'不受优化':'受优化','battery')+
      row('应用详情','','permissions'):deviceOnly('自启动',appOnly)+deviceOnly('电池优化',appOnly),
      '部分系统将自启动放在应用管理中，授权状态请以手机设置为准。强行停止应用后需重新打开。');
}
function about() {
  return `<header class="chengkong-profile"><img src="/app-icon.svg" alt=""><div><h2>口袋妖怪</h2><p>版本 ${version}</p></div></header>`+
    section('',row('当前版本','v'+version)+
      row('检查更新','在线检测新版','ota-check')+
      row('更新日志','查看新功能','changelog'),
      '发现新版本时将自动校验安装包完整性并安全覆盖升级，保留所有数据。')+
    section('Contributions','<div id="about-contributors"></div>')+
    section('使用说明',[
      ['AI 对话与工具链','进入「首页 → 对话」即可全能对话；底部「🔧」开关一键切换全能模式（自动联网、去水印、影院搜片、生图、倒计时、控手机与生成 Excel / Word 文档）或纯聊天模式。'],
      ['语音控机与助手','点语音球，看到「正在聆听」后说出指令，每次最长 30 秒。外放时会暂停识别，点波形或「语音」可尝试暂停播放。开启唤醒后，待命时检测到的人声片段会送到在线识别服务核对唤醒词。'],
      ['影院与创作工具','「工具」页内置口袋影院（无广播放、弹幕、AI 找片）、全网去水印、文档扫描转换、AI 表情包与动图工坊。'],
      ['监控与后台保活','「监控」页支持模型首字耗时与站点巡检；如需防系统杀后台或保活无障碍，请在「后台与权限」中放行电池优化与自启动。'],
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
    `<dialog class="tool-dialog cap-fb-dialog" id="cap-fb-dialog" aria-label="意见与 Bug 反馈">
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
    </dialog>`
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
        <button type="button" data-diag-filter="voice" aria-pressed="false">语音控机</button>
        <button type="button" data-diag-filter="wake" aria-pressed="false">语音唤醒</button>
        <button type="button" data-diag-filter="chat" aria-pressed="false">对话控机</button>
        <button type="button" data-diag-filter="sched" aria-pressed="false">定时任务</button>
        <button type="button" data-diag-filter="stt" aria-pressed="false">语音识别</button>
        <button type="button" data-diag-filter="fail" aria-pressed="false">仅看失败</button>
      </div>
    </section>`,
    `<section class="diag-wake-card" id="diag-wake-health" hidden></section>`,
    `<div class="diag-list" id="diag-list"><div class="diag-empty">正在加载日志…</div></div>`
  ].join('');
}
export function createSettings({net,life,showToast,navigate,refresh,openGallery}) {
  const pages={};
  const render=(root,name,keep=false)=>{
    const lastScroll=keep?root.scrollTop:0;
    const p=prefs(),data=net.getHomeData(),mobile=onDevice();
    const draw=(d,status)=>({
      settings:()=>home(p,data.alerts),auth:()=>authPage(d,p),appearance:()=>appearance(p),general:()=>general(p),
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
    if(name==='settings' && nativeVoice()) {
      const revision=voiceRevision;
      PhoneAgent.getWakeWordConfig().then(cfg=>{
        if(active() && revision===voiceRevision) displayVoiceLevel(pane,cfg?.antiInterferenceLevel);
      }).catch(()=>{});
    }
    if (name === 'capabilities') {
      let filter = 'all';
      let fbKind = 'bug';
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
          if (filter !== 'all') return it.source === filter;
          return true;
        });
      };
      const srcLabel = s => s === 'chat' ? '对话控机' : s === 'sched' ? '定时任务' : s === 'stt' ? '语音识别' : s === 'wake' ? '语音唤醒' : '语音控机';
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
      const {sys:action,switch:key,prefChoice,value,qTool}=button.dataset;
      button.disabled=true;
      try{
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
          } else {setPref(key,enable);refresh();}
          redraw();return;
        }
        switch(action) {
          case 'navigate': navigate(qTool,button);break;
          case 'model-cfg': navigate('relay',button,'config');break;
          case 'chats': navigate('relay',button,'chat');document.querySelector('#chat-list-btn')?.click();break;
          case 'days': case 'score': case 'vault': navigate(action,button);break;
          case 'gallery': openGallery();break;
          case 'test': await net.notices.test();break;
          case 'permission': case 'channel': await net.notices.permission(action==='permission');redraw();break;
          case 'sync': await net.syncSchedules();redraw();break;
          case 'auth-refresh': await refreshAuth();showToast('已刷新权限状态');break;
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
  return {pages,resume(root,name){if(['notices','background','privacy'].includes(name))render(root,name,true);}};
}
