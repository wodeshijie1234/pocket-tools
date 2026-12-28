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
import {checkForOtaUpdate,readOtaConfig,saveOtaConfig} from './ota-updater.js';
import {probeHttp} from './net-bridge.js';

const PhoneAgent = registerPlugin('PhoneAgent');
const ScheduledTask = registerPlugin('ScheduledTask');
const NO_A11Y_PREF_KEY = 'pocket.voice.no_a11y_mode.v1';
const WAKE_WORD_KEY = 'pocket.voice.wake_word.v1';
const getNoA11yPref = () => { try { return localStorage.getItem(NO_A11Y_PREF_KEY) === '1'; } catch { return false; } };
const setNoA11yPref = on => { try { localStorage.setItem(NO_A11Y_PREF_KEY, on ? '1' : '0'); } catch { /* ignore */ } };
const getWakeWordCfg = () => {
  try {
    const raw = JSON.parse(localStorage.getItem(WAKE_WORD_KEY) || 'null');
    if (raw && typeof raw === 'object') return { enabled: Boolean(raw.enabled), phrase: String(raw.phrase || '').trim() || '小袋小袋' };
  } catch { /* ignore */ }
  return { enabled: false, phrase: '小袋小袋' };
};
const setWakeWordCfg = async cfg => {
  const next = { enabled: Boolean(cfg?.enabled), phrase: String(cfg?.phrase || '').trim() || '小袋小袋' };
  try { localStorage.setItem(WAKE_WORD_KEY, JSON.stringify(next)); } catch { /* ignore */ }
  let res = null;
  try {
    if (Array.isArray(window.Capacitor?.PluginHeaders) && window.Capacitor.PluginHeaders.some(p => p.name === 'PhoneAgent')) {
      if (next.enabled) {
        const st = await PhoneAgent.getStatus?.().catch?.(() => null);
        if (st && !st.micGranted) {
          await PhoneAgent.requestMicPermission?.().catch?.(() => null);
        }
      }
      res = await PhoneAgent.setWakeWordConfig?.(next).catch?.(() => null);
    }
  } catch { /* ignore */ }
  return { ...next, micGranted: res?.micGranted !== false, listening: Boolean(res?.listening) };
};

const REPO_SLUG = 'cc-catch-org/pocket-tools';
const FALLBACK_CONTRIBUTORS = [
  { login: 'cc-pocket', contributions: 0, avatar_url: 'https://github.com/cc-pocket.png?size=80', html_url: 'https://github.com/cc-pocket' },
  { login: 'wodeshijie1234', contributions: 0, avatar_url: 'https://github.com/wodeshijie1234.png?size=80', html_url: 'https://github.com/wodeshijie1234' }
];
let cachedContributors = null;
let cachedContributorsAt = 0;

function escAttr(v) {
  return String(v ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function renderContributorRows(list) {
  const items = Array.isArray(list) && list.length ? list : FALLBACK_CONTRIBUTORS;
  return items.map(c => {
    const login = escAttr(c.login || '');
    const url = escAttr(c.html_url || `https://github.com/${c.login || ''}`);
    const avatar = escAttr(c.avatar_url || `https://github.com/${c.login || ''}.png?size=80`);
    const commits = Number(c.contributions || 0);
    const meta = commits > 0 ? `${commits} commits` : 'Contributor';
    return `<a class="sys-item sys-contrib-item" href="${url}" target="_blank" rel="noopener noreferrer">` +
      `<img class="sys-contrib-avatar" src="${avatar}" alt="" loading="lazy" />` +
      `<span class="sys-label"><strong>${login}</strong><small>${meta}</small></span>` +
      `<span class="sys-value">GitHub</span>${icon(ChevronRight)}</a>`;
  }).join('');
}

async function loadRepoContributors(pane) {
  const box = pane.querySelector('#about-contributors');
  if (!box) return;
  const now = Date.now();
  if (cachedContributors && now - cachedContributorsAt < 300000) {
    box.innerHTML = renderContributorRows(cachedContributors);
    return;
  }
  try {
    const res = await probeHttp({
      url: `https://api.github.com/repos/${REPO_SLUG}/contributors?per_page=12`,
      method: 'GET',
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'PocketTools/' + APP_VERSION },
      timeoutMs: 10000
    });
    if (!pane.isConnected) return;
    if (res?.ok && res.body) {
      const arr = JSON.parse(res.body);
      if (Array.isArray(arr) && arr.length) {
        cachedContributors = arr.map(x => ({
          login: x.login,
          contributions: x.contributions,
          avatar_url: x.avatar_url,
          html_url: x.html_url
        }));
        cachedContributorsAt = Date.now();
        box.innerHTML = renderContributorRows(cachedContributors);
      }
    }
  } catch { /* keep fallback list */ }
}

export const settingsTitles={settings:'设置',auth:'授权管理',appearance:'外观与显示',notices:'通知管理',background:'后台与权限',
  privacy:'隐私与安全',storage:'存储与备份',general:'通用设置',about:'Contributions 与关于'};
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
const appOnly='请在手机 App 内设置';
const deviceOnly=(title,note='')=>row(title,'手机端', '',note);
const home=(p,alerts)=>{
  const otaAuto=readOtaConfig().autoCheck;
  const noA11y=getNoA11yPref();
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
      <div class="sys-hero-actions">
        <button type="button" class="sys-hero-btn is-primary" data-sys="ota-check">${icon(RefreshCw)}<span>检查更新</span></button>
        <button type="button" class="sys-hero-btn" data-sys="changelog">${icon(FileText)}<span>更新日志</span></button>
        <button type="button" class="sys-hero-btn" data-sys="model-cfg">${icon(Cpu)}<span>模型配置</span></button>
      </div>
    </section>`,
    section('快捷设置',
      `<div class="sys-option sys-inline-mode"><strong>外观模式</strong><div class="sys-pick" role="group" aria-label="外观模式">${Object.entries(choices.mode).map(([id,name])=>`<button type="button" aria-pressed="${p.mode===id}" data-pref-choice="mode" data-value="${id}">${name}</button>`).join('')}</div></div>`+
      toggle('noA11y','免无障碍语音模式',noA11y,'不依赖无障碍权限，直接开麦使用语音问答与全能工具')+
      toggle('wakeWord','语音唤醒词模式',wake.enabled,`开启后常驻后台待命，随时喊「${wake.phrase}」直接唤醒（不用点语音球）`)+
      row('自定义唤醒词',wake.phrase,'wake-phrase','支持逗号分隔多个唤醒词，喊醒后永久持续对话，说「退下」回静默待命')+
      toggle('otaAuto','启动自动检查更新',otaAuto,'有新版本时弹窗提醒一键升级')+
      toggle('haptics','触觉反馈',p.haptics,'点击与切换时轻柔振动')),
    section('外观与系统',
      categories('auth',ShieldCheck,'teal','全部 6 项核心权限一站式检测与开启')+
      categories('appearance',Palette,'violet',`${choices.theme[p.theme]}配色 · ${choices.font[p.font]}字号`)+
      categories('general',SlidersHorizontal,'teal',`启动进${choices.start[p.start]} · 最近工具${state(p.history)}`)+
      categories('notices',Bell,'ochre',`模型${state(alerts.ai)} · 站点${state(alerts.http)}`)+
      categories('background',BatteryCharging,'teal','无障碍权限、自启动与电池防杀')),
    section('安全与开源',
      categories('privacy',ShieldCheck,'blue','应用锁、防截屏与权限管理')+
      categories('storage',Database,'rose','空间统计、清缓存与加密备份')+
      categories('about',Sparkles,'violet','Contributions 贡献者 · 应用信息与使用说明'))
  ].join('');
};
function authPage(st) {
  const s = st || {};
  const loaded = Boolean(s._loaded);
  const items = [
    { key: 'auth-a11y', title: '无障碍服务权限', ok: Boolean(s.accessibilityEnabled), note: s.a11yPathHint || '跨应用语音控机与自动操作核心权限' },
    { key: 'auth-mic', title: '麦克风录音权限', ok: Boolean(s.micGranted), note: '语音控机、连续对话与常驻唤醒词监听必需' },
    { key: 'auth-overlay', title: '悬浮窗显示权限', ok: Boolean(s.overlayGranted), note: '跨应用展示执行胶囊、停止按钮与后台 Siri 彩球' },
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
          <strong>${!loaded ? '正在检测全部权限…' : (allReady ? '全部 6 项权限已就绪' : `已开启 ${readyCount} / ${items.length} 项权限`)}</strong>
          <small>${allReady ? '当前已解锁满血体验，所有功能均可正常使用。' : `当前机型：${escAttr(s.brandLabel || 'Android')} · 逐项点开下方「去开启」即可完成授权。`}</small>
        </div>
        <button type="button" class="auth-refresh-btn" data-sys="auth-refresh">${icon(RefreshCw)}<span>刷新</span></button>
      </div>
      <div class="auth-progress"><i style="width:${pct}%"></i></div>
    </section>`,
    section('核心权限清单（全部开启即可满血使用）',
      items.map(it =>
        `<button type="button" class="sys-item auth-row" data-sys="${it.key}">${label(it.title, it.note)}${badge(it.ok)}${icon(ChevronRight)}</button>`
      ).join('')
    ),
    section('国产机型后台防杀增强（推荐）',
      row('自启动管理', '前往开启', 'startup', '小米 / 荣耀 / OPPO / vivo 建议打开自启动，避免重启或久放后唤醒失效') +
      row('应用信息详情页', '打开', 'permissions', '若某项系统设置被拦截，可在此页面手动逐项授权')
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
    section('Contributions',`<div id="about-contributors">${renderContributorRows(cachedContributors || FALLBACK_CONTRIBUTORS)}</div>`,
      `开源仓库：github.com/${REPO_SLUG} · 实时同步 GitHub 贡献者列表`)+
    section('使用说明',[
      ['AI 对话与工具链','进入「首页 → 对话」即可全能对话；底部「🔧」开关一键切换全能模式（自动联网、去水印、影院搜片、生图、倒计时、控手机与生成 Excel / Word 文档）或纯聊天模式。'],
      ['语音控机与助手','点底部居中语音球即可免手连续对话控机（开启无障碍支持跨应用操控）；未开启无障碍时也可开启「免无障碍语音模式」，直接语音问答、联网、搜影院与调音量。'],
      ['影院与创作工具','「工具」页内置口袋影院（无广播放、弹幕、AI 找片）、全网去水印、离线中文图片识字、文档扫描转换、AI 表情包与动图工坊。'],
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
export function createSettings({net,life,showToast,navigate,refresh,openGallery}) {
  const pages={};
  const render=(root,name,keep=false)=>{
    const lastScroll=keep?root.scrollTop:0;
    const p=prefs(),data=net.getHomeData(),mobile=onDevice();
    const draw=(d,status)=>({
      settings:()=>home(p,data.alerts),auth:()=>authPage(d),appearance:()=>appearance(p),general:()=>general(p),
      privacy:()=>privacy(p,d),notices:()=>notices(p,data.alerts,status,net.notices.native()),
      background:()=>background(net.getBentoSummaries().groups,d),about,storage
    })[name]();
    const pane=document.createElement('div');
    pane.className='tool-pane sys-pane sys-'+name;
    pane.innerHTML=draw();
    root.replaceChildren(pane);
    const active=()=>pane.isConnected;
    const redraw=()=>{if(active())render(root,name,true);};
    const fail=e=>showToast(e?.message || '未能完成操作，请重试',true);
    if(name==='about') {
      void loadRepoContributors(pane);
    }
    const refreshAuth = async () => {
      if (!active() || name !== 'auth') return;
      if (!mobile) {
        pane.innerHTML = authPage({ _loaded: true, brandLabel: '浏览器预览', accessibilityEnabled: false, micGranted: false, overlayGranted: false, exactAlarmGranted: false, notificationsEnabled: false, batteryIgnored: false });
        return;
      }
      const [pa, alarm] = await Promise.all([
        PhoneAgent.getStatus?.().catch?.(() => ({})) || {},
        ScheduledTask.exactAlarmStatus?.().catch?.(() => ({ canSchedule: true })) || { canSchedule: true }
      ]);
      if (!active()) return;
      const pos = root.scrollTop;
      pane.innerHTML = authPage({
        _loaded: true,
        ...pa,
        exactAlarmGranted: alarm?.canSchedule !== false
      });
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
      const {sys:action,switch:key,prefChoice,value,qTool}=button.dataset;
      button.disabled=true;
      try{
        if(prefChoice) {
          setPref(prefChoice,value);redraw();return;
        }
        if(key) {
          const enable=button.getAttribute('aria-checked')!=='true';
          if(key==='otaAuto') {
            saveOtaConfig({ autoCheck: enable });
          } else if(key==='noA11y') {
            setNoA11yPref(enable);
            showToast(enable ? '已开启免无障碍语音模式（点底部语音球直接开麦）' : '已切换为标准无障碍控机模式');
          } else if(key==='wakeWord') {
            const cur = getWakeWordCfg();
            const saved = await setWakeWordCfg({ enabled: enable, phrase: cur.phrase });
            showToast(enable
              ? (saved.micGranted === false ? '请授予麦克风权限后再开启唤醒词' : `常驻语音唤醒已启动：随时喊「${saved.phrase}」即可唤醒`)
              : '已关闭常驻语音唤醒');
          } else if(['ai','http'].includes(key)) {
            if(!net.setAlert(key,enable))return;
          } else if(['secure','lock'].includes(key)) {
            await Device.privacy({key,value:enable});
          } else {setPref(key,enable);refresh();}
          redraw();return;
        }
        switch(action) {
          case 'navigate': navigate(qTool,button);break;
          case 'model-cfg': navigate('relay',button,'chat');setTimeout(()=>document.querySelector('#relay-settings-btn')?.click(),80);break;
          case 'chats': navigate('relay',button,'chat');document.querySelector('#chat-list-btn')?.click();break;
          case 'days': case 'score': case 'vault': navigate(action,button);break;
          case 'gallery': openGallery();break;
          case 'test': await net.notices.test();break;
          case 'permission': case 'channel': await net.notices.permission(action==='permission');redraw();break;
          case 'sync': await net.syncSchedules();redraw();break;
          case 'auth-refresh': await refreshAuth();showToast('已刷新权限状态');break;
          case 'auth-a11y': await PhoneAgent.openAccessibilitySettings?.().catch?.(() => Device.open({ page: 'accessibility' }));break;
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
              showToast(saved.micGranted === false ? `唤醒词已保存为「${saved.phrase}」，请授予麦克风权限` : `常驻唤醒已启动：随时喊「${saved.phrase}」即可唤醒`);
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
