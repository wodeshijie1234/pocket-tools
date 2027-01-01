import { buildRelayEndpoint, normalizeRelayBase, probeHttp, listRelayModels, streamRelayChat } from './net-bridge.js';
import {createElement, Pencil, Plus, Gauge, ChevronDown, Globe, Ellipsis, Bell, RefreshCw} from 'lucide';
import {bindMonitorModel} from './monitor-model.js';
import {createChatHub} from './chat.js';
import {createMonitorAlerts} from './monitor-alerts.js';
import {createBackgroundMonitor} from './monitor-background.js';
import {bindChoices,confirmAction} from './tool-dialogs.js';

const RELAY_STORE_KEY = 'frame_relay_v1';
const MONITOR_STORE_KEY = 'frame_monitor_v1';

// 内置免费的智谱对话模型：默认站点开箱即用，用户也可以改成自己的站点 API
const RUNTIME_ZHIPU_KEY = typeof window !== 'undefined' ? String(window.__POCKET_RUNTIME_ZHIPU_KEY__ || '') : '';
export const BUILTIN_MODEL = {
  name: '内置免费 API',
  baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
  model: 'glm-4-flash',
  // 正式构建用编译期常量替换；本地预览（serve）由 vite 插件注入 window.__POCKET_RUNTIME_ZHIPU_KEY__
  key: typeof __POCKET_ZHIPU_KEY__ !== 'undefined' ? String(__POCKET_ZHIPU_KEY__ || '') : RUNTIME_ZHIPU_KEY
};
const BUILTIN_MODELS = ['glm-4-flash'];

export const MONITOR_INTERVALS = [
  { sec: 0, label: '关闭自动' },
  { sec: 15, label: '15秒' },
  { sec: 30, label: '30秒' },
  { sec: 60, label: '1分钟' },
  { sec: 180, label: '3分钟' },
  { sec: 300, label: '5分钟' },
  { sec: 900, label: '15分钟' },
  { sec: 1800, label: '30分钟' }
];

function uid(prefix = 'id') {
  return prefix + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtClock(ts) {
  if (!ts) return '--:--:--';
  const d = new Date(ts);
  const p = n => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function readJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

// Model timing uses first content. Ordinary HTTP checks retain their TTFB policy.
function modelColor(ms) {
  return ms <= 5000 ? 'ok' : ms <= 10000 ? 'warn' : 'err';
}

function serviceColor(svc, sample) {
  if (!sample) return 'idle';
  if (!sample.ok) return 'err';
  if (svc.kind === 'ai') return modelColor(sample.latencyMs);
  return sample.latencyMs > 2500 ? 'warn' : 'ok';
}

function historyBar(svc, sample) {
  return {ok:'up', warn:'warn', err:'down', idle:'idle'}[serviceColor(svc, sample)];
}

function timingLabel(svc, sample) {
  if (svc.kind !== 'ai') return '首包';
  if (sample.measurement === 'response') return '响应';
  if (sample.measurement === 'ttft' && (sample.ok || sample.timingVersion===2)) {
    return sample.firstOutputKind==='reasoning' ? '思考首字' : '首字';
  }
  return '耗时';
}

function timingAverage(svc, history) {
  const samples=history.filter(item=>item?.ok && Number.isFinite(item.latencyMs) && item.latencyMs>0 &&
    (svc.kind!=='ai' || item.measurement==='response' || item.measurement==='ttft'));
  return samples.length ? Math.round(samples.reduce((sum,item)=>sum+item.latencyMs,0)/samples.length) : null;
}

function timingDetails(sample) {
  if (!sample || sample.timingVersion!==2) return '';
  const parts=[];
  if (sample.headerMs>0) parts.push(`响应头 ${sample.headerMs}ms`);
  if (sample.firstEventMs>0) parts.push(`首个数据帧 ${sample.firstEventMs}ms`);
  if (sample.firstOutputKind==='reasoning') parts.push(sample.contentMs>0 ? `正文首字 ${sample.contentMs}ms`
    : sample.probeMode==='first-output' ? '收到思考首字后结束探测' : '本次未收到正文');
  if (sample.totalMs>0) parts.push(`总耗时 ${sample.totalMs}ms`);
  return parts.join(' · ');
}

function isTimeout(result) {
  return result.status===408 || result.status===504 || /超时|timed? ?out|timeout/i.test(result.note || '');
}

// Never forward the response body, endpoint or credentials to the notification shade.
function redReason(svc,sample) {
  if (sample.ok) return timingLabel(svc,sample)+' '+Number((sample.latencyMs/1000).toFixed(3))+' 秒，超过 10 秒';
  if (isTimeout(sample)) return '巡检超时';
  return sample.status>=400 ? '巡检失败 HTTP '+sample.status : '巡检失败';
}

function modelEndpoint(raw) {
  if (!raw) return '';
  try { return new URL(buildRelayEndpoint(raw,'/chat/completions')).href; }
  catch { return ''; }
}

function matchesModel(svc,station,model) {
  if (svc.kind!=='ai' || !model || svc.model!==model) return false;
  const key=value=>String(value || '').trim().replace(/^Bearer\s+/i,'');
  if (key(svc.apiKey)!==key(station.apiKey)) return false;
  const endpoint=modelEndpoint(station.baseUrl);
  return !!endpoint && modelEndpoint(svc.baseUrl || svc.url)===endpoint;
}

function latestInspection(st,services) {
  let match;
  for (const svc of services) {
    if (!matchesModel(svc,st,st.activeModel)) continue;
    if (!match || (svc.history?.at(-1)?.ts || 0) > (match.history?.at(-1)?.ts || 0)) match=svc;
  }
  if (!match) return null;
  const last=match.history?.at(-1);
  if (!last) return {label:'等待巡检',state:'idle'};
  const label=last.ok ? '巡检'+timingLabel(match,last)+' '+last.latencyMs+' ms'
    : isTimeout(last) ? '巡检超时' : '巡检失败';
  return {label,state:serviceColor(match,last)};
}

function blankStation(overrides = {}) {
  return {
    id: uid('st'),
    name: '默认站点',
    baseUrl: '',
    apiKey: '',
    activeModel: '',
    models: [],
    probeModels: [],
    systemPrompt: '你是一个精准、简洁、实用的全能技术与生活助手。涉及开发工具时，只能改工作副本，不得修改运行中的 App；HTML/JS 轻应用可直接打包成 App 并由用户确认安装。',
    devToolsEnabled: true,
    mcpServers: '',
    temperature: 0.7,
    imageGenEnabled: false,
    imageGenUrl: '',
    imageGenKey: '',
    imageGenModel: '',
    imageGenModels: [],
    ...overrides
  };
}
function builtinStation(id = uid('st'), overrides = {}) {
  return blankStation({
    id,
    name: BUILTIN_MODEL.name,
    baseUrl: BUILTIN_MODEL.baseUrl,
    apiKey: BUILTIN_MODEL.key,
    activeModel: BUILTIN_MODEL.model,
    models: [...BUILTIN_MODELS],
    // glm-4-flash 不走推理强度参数，默认用温度即可
    efforts: { [BUILTIN_MODEL.model]: '' },
    builtin: true,
    ...overrides
  });
}
function defaultRelayState() {
  const firstId = uid('st');
  return {
    activeStationId: firstId,
    subTab: 'probe',
    stations: [builtinStation(firstId)],
    probeResults: {}
  };
}

const monitorKinds = ['ai','http'];
const groupNames = {ai:'模型健康检测',http:'站点检测'};
const groupTitles = {ai:'模型服务状态监控',http:'站点状态监控'};

// Old forms could copy the "station · model" title into an ordinary HTTP
// record. Keep custom site labels untouched when the suffix isn't a model.
function legacySiteTitle(service,stations) {
  const name=String(service.name || '').trim();
  const split=name.lastIndexOf(' · ');
  if (split<=0) return name;
  const site=name.slice(0,split).trim();
  const suffix=name.slice(split+3).trim();
  const autoLabel=suffix && (suffix===service.model ||
    stations.some(st=>st.name===site && (st.activeModel===suffix || st.models?.includes(suffix))) ||
    /^(?:gpt[-_.]|o[134](?:$|-)|claude[-_.]|deepseek[-_.]|gemini[-_.]|qwen[-_.]|grok[-_.]|glm[-_.])/i.test(suffix));
  return autoLabel ? site : name;
}

function defaultMonitorState() {
  return {
    intervals: {},
    alerts: {},
    services: []
  };
}

export function createRelayAndMonitorController({ showToast, onBentoUpdate }) {
  let relayState = Object.assign(defaultRelayState(), readJson(RELAY_STORE_KEY, readJson('frame_relay_studio_v1', {})));
  if (!Array.isArray(relayState.stations) || !relayState.stations.length) {
    relayState = defaultRelayState();
  }
  // An earlier live preview saved its sample list even on tab switches.
  if (import.meta.env.DEV) {
    for (const st of relayState.stations) {
      if (st.baseUrl || st.apiKey || st.probeModels?.length || st.activeModel !== 'gpt-4o-mini') continue;
      if (st.models?.join(',') === 'gpt-4o-mini,gpt-4o,gpt-4.1,gpt-4.1-mini,o3-mini,claude-3-7-sonnet-latest,gemini-2.5-pro,deepseek-chat') {
        st.models = [];
        st.activeModel = '';
      }
    }
  }
  let monitorState = Object.assign(defaultMonitorState(), readJson(MONITOR_STORE_KEY, readJson('frame_service_monitor_v1', {})));
  if (!Array.isArray(monitorState.services)) monitorState.services = [];

  // 内置智谱免费模型：默认站点开箱即用；旧版本的空默认站点自动升级为内置站点
  function syncBuiltinStation() {
    let changed = false;
    const stations = relayState.stations;
    for (const st of stations) {
      if (!st || !st.builtin) continue;
      if (st.baseUrl !== BUILTIN_MODEL.baseUrl) { st.baseUrl = BUILTIN_MODEL.baseUrl; changed = true; }
      if (st.activeModel !== BUILTIN_MODEL.model) { st.activeModel = BUILTIN_MODEL.model; changed = true; }
      if (BUILTIN_MODEL.key && st.apiKey !== BUILTIN_MODEL.key) { st.apiKey = BUILTIN_MODEL.key; changed = true; }
      if (!Array.isArray(st.models) || !st.models.length) { st.models = [...BUILTIN_MODELS]; changed = true; }
      if (!st.efforts || !(BUILTIN_MODEL.model in st.efforts)) {
        st.efforts = { ...(st.efforts || {}), [BUILTIN_MODEL.model]: '' };
        changed = true;
      }
    }
    if (!stations.some(st => st && st.builtin)) {
      // 旧版默认站点为空（没配过接口、没有模型）时直接升级为内置免费站点；即使已有历史会话也保留会话
      const placeholder = stations.find(st => st && !st.baseUrl && !st.apiKey && !(st.models && st.models.length));
      if (placeholder) {
        const keepName = placeholder.name && placeholder.name !== '默认站点' ? placeholder.name : BUILTIN_MODEL.name;
        const keepSystem = placeholder.systemPrompt || blankStation().systemPrompt;
        Object.assign(placeholder, builtinStation(placeholder.id), { name: keepName, systemPrompt: keepSystem });
        changed = true;
      }
    }
    if (changed) writeJson(RELAY_STORE_KEY, relayState);
  }
  syncBuiltinStation();
  // 话题记录跨站点共享：启动时把旧版分散在各个站点下的话题合并成一份共用话题池
  hydrateSharedThreads();
  // 开发工具默认打开：老版本默认关闭，升级后一次性把已有站点打开；之后用户手动关闭不再覆盖
  migrateDevToolsDefaultOn();

  for (const results of Object.values(relayState.probeResults)) {
    for (const model of Object.keys(results)) if (results[model].state === 'running') delete results[model];
  }
  const migrateTitles=monitorState.siteTitlesVersion!==1 && monitorState.services.length>0;
  const migrateAlerts=monitorState.alertDeliveryVersion!==2;
  monitorState.siteTitlesVersion=1;
  monitorState.alertDeliveryVersion=2;
  for (const service of monitorState.services) {
    service.checking=false;
    if (migrateAlerts) service.alertedRed=false;
    if (service.kind!=='ai') {
      service.kind='http';
      if (migrateTitles) service.name=legacySiteTitle(service,relayState.stations);
      delete service.apiKey;
      delete service.model;
    }
  }
  if (!Array.isArray(monitorState.dismissedStationSites)) monitorState.dismissedStationSites = [];

  function syncSiteMonitorsFromStations(forceStationId = '') {
    let changed = false;
    for (const st of (relayState.stations || [])) {
      const raw = String(st?.baseUrl || '').trim();
      if (!raw || !/^https?:\/\//i.test(raw)) continue;
      if (forceStationId === st.id) {
        monitorState.dismissedStationSites = monitorState.dismissedStationSites.filter(id => id !== st.id);
      } else if (monitorState.dismissedStationSites.includes(st.id)) {
        continue;
      }
      let origin = raw.replace(/\/+$/, '');
      let host = '';
      try {
        const u = new URL(raw);
        origin = u.origin;
        host = u.host;
      } catch { continue; }
      const title = String(st.name || host || '默认站点').trim();
      const byStation = monitorState.services.find(s => s.kind === 'http' && s.stationId === st.id);
      if (byStation) {
        if (byStation.name !== title || byStation.url !== origin) {
          if (byStation.url !== origin) byStation.history = [];
          byStation.name = title;
          byStation.url = origin;
          byStation.baseUrl = origin;
          changed = true;
        }
        continue;
      }
      const sameUrl = monitorState.services.find(s => s.kind === 'http' && String(s.url || '').replace(/\/+$/, '') === origin);
      if (sameUrl) {
        if (!sameUrl.stationId) { sameUrl.stationId = st.id; changed = true; }
        continue;
      }
      monitorState.services.push({
        id: uid('svc'),
        kind: 'http',
        stationId: st.id,
        name: title,
        url: origin,
        baseUrl: origin,
        method: 'GET',
        keyword: '',
        enabled: true,
        history: [],
        checking: false,
        alertedRed: false
      });
      changed = true;
    }
    if (changed) {
      try { localStorage.setItem(MONITOR_STORE_KEY, JSON.stringify(monitorState)); } catch {}
    }
    return changed;
  }
  syncSiteMonitorsFromStations();
  // Migrate only groups that already had targets. An empty group stays manual.
  const previous=monitorState.intervals;
  const alerts=monitorState.alerts;
  monitorState.alerts={};
  monitorState.intervals={};
  for (const kind of monitorKinds) {
    monitorState.alerts[kind]=alerts?.[kind] ?? monitorState.alertOnFail ?? true;
    const seconds=Number(previous?.[kind] ?? (servicesFor(kind).length ? monitorState.intervalSec : 0));
    monitorState.intervals[kind]=MONITOR_INTERVALS.some(item=>item.sec===seconds) ? seconds : 0;
  }
  if (migrateTitles || migrateAlerts || 'keepAwake' in monitorState || 'intervalSec' in monitorState || 'alertOnFail' in monitorState) {
    delete monitorState.alertOnFail;
    delete monitorState.intervalSec;
    delete monitorState.lastFullRunAt;
    delete monitorState.keepAwake;
    writeJson(MONITOR_STORE_KEY, monitorState);
  }
  let stationEditor = null;
  let showApiKey = false;
  let modelFilter = '';
  let relayRoot = null;
  let monitorRoot = null;

  const monitorRunning={ai:false,http:false};
  const pendingAlerts=new Set(), shownAlerts=new Set();
  let nativeActivityActive=true;
  const nextDueAt={ai:0,http:0};
  let monitorScope='all';
  let editorKind='ai';
  let editingServiceId = null;
  let showServiceEditor = false;
  let monitorListScroll = 0;
  let selectedBarDetail = null;

  function writeJson(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); return true; }
    catch {
      showToast('存储空间不足，最新修改未能保存。请释放空间后重试。', true);
      return false;
    }
  }

  function pruneOldToolCardImages() {
    let pruned = 0;
    const cardsWithData = [];
    for (const st of relayState.stations || []) {
      for (const th of st.threads || []) {
        for (const msg of th.messages || []) {
          for (const card of msg.toolCards || []) {
            if (card?.kind === 'image' && typeof card.dataUrl === 'string' && card.dataUrl.length > 2048) {
              cardsWithData.push({ ts: msg.ts || 0, card });
            }
          }
        }
      }
    }
    cardsWithData.sort((a, b) => a.ts - b.ts);
    const dropCount = Math.max(0, cardsWithData.length - 4);
    for (let i = 0; i < dropCount; i++) {
      delete cardsWithData[i].card.dataUrl;
      pruned++;
    }
    return pruned;
  }

  // 所有站点共用同一份话题记录：内存里每个站点都指向同一个 threads 数组与同一个 chatId，
  // 这样切换模型供应商时看到的是同一批话题（继续聊也保留上下文）；落盘时只在第一个站点存一份，避免重复占用存储。
  function linkSharedThreads(source) {
    const stations = relayState.stations || [];
    if (!stations.length) return;
    const src = source && Array.isArray(source.threads) ? source : (Array.isArray(stations[0]?.threads) ? stations[0] : null);
    const threads = src ? src.threads : [];
    const chatId = src ? (src.chatId || '') : '';
    for (const st of stations) {
      if (!st) continue;
      st.threads = threads;
      st.chatId = chatId;
    }
  }
  function serializeRelay() {
    const stations = relayState.stations || [];
    if (!stations.length) return JSON.stringify(relayState);
    // 关闭「同步话题」时每个站点各自保存自己的话题记录
    if (relayState.threadsSync === false) return JSON.stringify(relayState);
    const active = currentStation() || stations[0];
    const threads = Array.isArray(active.threads) ? active.threads : [];
    const chatId = active.chatId || '';
    for (const st of stations) {
      if (!st) continue;
      st.threads = threads;
      st.chatId = chatId;
    }
    const compact = stations.map((st, i) => {
      if (i === 0) return { ...st, threads, chatId };
      const { threads: _threads, chatId: _chatId, ...rest } = st;
      return rest;
    });
    return JSON.stringify({ ...relayState, stations: compact });
  }
  // 把各站点的话题合并去重成一份共用话题池（同 id 取消息更全/更新时间更新的那份）
  function mergeStationThreads() {
    const stations = relayState.stations || [];
    const active = currentStation() || stations[0];
    const merged = [];
    const byId = new Map();
    const ordered = [stations[0], active, ...stations].filter((s, i, arr) => s && arr.indexOf(s) === i);
    for (const st of ordered) {
      for (const th of st.threads || []) {
        if (!th || !th.id) continue;
        const prev = byId.get(th.id);
        if (!prev) { byId.set(th.id, th); merged.push(th); continue; }
        // 同一话题在不同供应商下各自继续聊过：把两边的消息按 id 合并（保留双方新增），元信息取更新时间较新的那份
        const list = [...(prev.messages || [])];
        const seen = new Set(list.map(m => m && m.id).filter(Boolean));
        for (const m of th.messages || []) {
          if (!m) continue;
          if (m.id && seen.has(m.id)) continue;
          list.push(m);
          if (m.id) seen.add(m.id);
        }
        list.sort((a, b) => Number(a?.ts || 0) - Number(b?.ts || 0));
        const newer = Number(th.updated || 0) > Number(prev.updated || 0) ? th : prev;
        const combined = {
          ...newer,
          messages: list,
          contextStart: Math.min(Number(prev.contextStart || 0) || 0, Number(th.contextStart || 0) || 0)
        };
        merged[merged.indexOf(prev)] = combined;
        byId.set(th.id, combined);
      }
    }
    const activeChat = active?.chatId || '';
    const chatId = merged.some(t => t.id === activeChat) ? activeChat
      : (merged.some(t => t.id === stations[0].chatId) ? stations[0].chatId : (merged[0]?.id || ''));
    return { merged, chatId };
  }
  // 启动时整理话题：同步开启（默认）→ 所有站点共用合并后的一份话题池；关闭 → 每个站点各自独立
  function hydrateSharedThreads() {
    const stations = relayState.stations || [];
    if (!stations.length) return;
    if (relayState.threadsSync === false) {
      let dirty = false;
      for (const st of stations) {
        if (!Array.isArray(st.threads)) { st.threads = []; dirty = true; }
        if (!st.chatId || !st.threads.some(t => t.id === st.chatId)) {
          const nextId = st.threads[0]?.id || '';
          if ((st.chatId || '') !== nextId) { st.chatId = nextId; dirty = true; }
        }
      }
      if (dirty) writeJson(RELAY_STORE_KEY, relayState);
      return;
    }
    const { merged, chatId } = mergeStationThreads();
    const sig = JSON.stringify(merged);
    const dirty = stations.some((st, i) => i === 0
      ? (JSON.stringify(st.threads || []) !== sig || (st.chatId || '') !== chatId)
      : (Object.prototype.hasOwnProperty.call(st, 'threads') || Object.prototype.hasOwnProperty.call(st, 'chatId')));
    stations[0].threads = merged;
    stations[0].chatId = chatId;
    linkSharedThreads(stations[0]);
    if (dirty) writeJson(RELAY_STORE_KEY, JSON.parse(serializeRelay()));
  }
  // 切换「跨供应商同步话题」：开=所有服务共用同一份话题；关=每个服务独立一份（切开关时把当前话题各复制一份，避免历史突然消失）
  function setThreadsSync(enabled) {
    const want = enabled !== false;
    const prev = relayState.threadsSync !== false;
    if (want === prev) return;
    if (want) {
      relayState.threadsSync = true;
      const { merged, chatId } = mergeStationThreads();
      relayState.stations[0].threads = merged;
      relayState.stations[0].chatId = chatId;
      linkSharedThreads(relayState.stations[0]);
    } else {
      relayState.threadsSync = false;
      const active = currentStation() || relayState.stations[0];
      const pool = Array.isArray(active?.threads) ? active.threads : [];
      const chatId = active?.chatId || pool[0]?.id || '';
      for (const st of relayState.stations) {
        if (!st) continue;
        st.threads = JSON.parse(JSON.stringify(pool));
        st.chatId = chatId;
      }
    }
    saveRelay();
  }
  function migrateDevToolsDefaultOn() {
    const flagKey = 'pocket.dev_tools_default.v1';
    try { if (localStorage.getItem(flagKey) === '1') return; } catch { return; }
    let changed = false;
    for (const st of relayState.stations || []) {
      if (!st || st.devToolsEnabled === true) continue;
      st.devToolsEnabled = true;
      changed = true;
    }
    try { localStorage.setItem(flagKey, '1'); } catch { /* ignore */ }
    if (changed) writeJson(RELAY_STORE_KEY, JSON.parse(serializeRelay()));
  }
  function saveRelay() {
    try {
      localStorage.setItem(RELAY_STORE_KEY, serializeRelay());
      onBentoUpdate?.();
      return true;
    } catch {
      if (pruneOldToolCardImages() > 0) {
        try {
          localStorage.setItem(RELAY_STORE_KEY, serializeRelay());
          onBentoUpdate?.();
          return true;
        } catch { /* fall through */ }
      }
      showToast('存储空间不足，最新修改未能保存。请释放空间后重试。', true);
      return false;
    }
  }

  function setAlert(kind,value) {
    if (!monitorKinds.includes(kind)) return false;
    const previous=monitorState.alerts[kind];
    monitorState.alerts[kind]=value;
    if (!writeJson(MONITOR_STORE_KEY,monitorState)) {
      monitorState.alerts[kind]=previous;
      return false;
    }
    onBentoUpdate?.();
    void background.sync();
    if (value) void notices.check(true);
    return true;
  }

  function saveMonitor() {
    writeJson(MONITOR_STORE_KEY, monitorState);
    onBentoUpdate?.();
    return background.sync();
  }

  const background=createBackgroundMonitor({
    getState:()=>monitorState,
    persist:()=>writeJson(MONITOR_STORE_KEY,monitorState),
    onChanged:()=>{
      for (const kind of monitorKinds) {
        const latest=Math.max(0,...servicesFor(kind).map(s=>s.history?.at(-1)?.ts || 0));
        if (latest && monitorState.intervals[kind]) nextDueAt[kind]=latest+monitorState.intervals[kind]*1000;
      }
      onBentoUpdate?.();
      renderMonitorIfMounted();
    }
  });

  function currentStation() {
    return relayState.stations.find(s => s.id === relayState.activeStationId) || relayState.stations[0];
  }

  const notices=createMonitorAlerts(showToast);
  const noticesEnabled=()=>monitorKinds.some(kind=>(monitorScope==='all' || kind===monitorScope) && monitorState.alerts[kind]);
  const timedAlerts=()=>monitorState.services.some(s=>s.enabled!==false && monitorState.alerts[s.kind] && monitorState.intervals[s.kind]>0);
  window.addEventListener('frame-resume',()=>{
    if (monitorRoot && noticesEnabled()) notices.check();
  });
  // Existing installations may already run timed checks without opening the monitor screen.
  if (timedAlerts()) {
    window.addEventListener('frame-ready',()=>{if (timedAlerts()) notices.check(true);},{once:true});
  }

  const chat = createChatHub({
    state:relayState, station:currentStation, save:saveRelay, render:renderRelayIfMounted,
    getRoot:()=>relayRoot, showToast, esc, uid,
    openSubTab:sub=>{ closeEditor(); relayState.subTab=sub; saveRelay(); renderRelayIfMounted(); }
  });

  // The two groups share a clock, never an interval, due time or running flag.
  function servicesFor(kind) {
    return monitorState.services.filter(s=>s.kind===kind);
  }

  function scheduleNextMonitorRun(kind) {
    const seconds=monitorState.intervals[kind];
    nextDueAt[kind]=seconds && servicesFor(kind).some(s=>s.enabled!==false)
      ? Date.now()+seconds*1000 : 0;
    updateMonitorCountdownDom();
  }

  function catchUp() {
    if (background.isNative() && (!background.ready || !nativeActivityActive || document.visibilityState!=='visible')) return;
    const now=Date.now();
    for (const kind of monitorKinds) {
      if (nextDueAt[kind] && now>=nextDueAt[kind] && !monitorRunning[kind]) {
        void runGroupProbes(kind,true);
      }
    }
    updateMonitorCountdownDom();
  }

  async function probeModelNonStream({ url, apiKey, model, timeoutMs = 20000 }) {
    const cleanKey = String(apiKey || '').trim().replace(/^Bearer\s+/i, '');
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
    if (cleanKey) headers.Authorization = `Bearer ${cleanKey}`;
    const res = await probeHttp({
      url,
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: 'hi' }],
        max_tokens: 16,
        stream: false
      }),
      timeoutMs,
      followRedirects: false
    });
    const headerMs = Number(res.ttfbMs) || 0;
    const totalMs = Math.max(1, Number(res.totalMs) || headerMs || 0);
    let parsed = null;
    try { parsed = JSON.parse(String(res.body || '').trim()); } catch { /* non-JSON body */ }
    if (!res.ok) {
      const apiErr = parsed?.error?.message || (typeof parsed?.error === 'string' ? parsed.error : '') || parsed?.message || '';
      return {
        ok: false, status: res.status || 0, headerMs, totalMs, model: parsed?.model || model,
        text: '', error: String(apiErr || res.error || `HTTP ${res.status || 0}`).slice(0, 120)
      };
    }
    if (parsed?.error) {
      const apiErr = parsed.error?.message || (typeof parsed.error === 'string' ? parsed.error : JSON.stringify(parsed.error));
      return {
        ok: false, status: res.status || 400, headerMs, totalMs, model: parsed?.model || model,
        text: '', error: String(apiErr).slice(0, 120)
      };
    }
    const ch = Array.isArray(parsed?.choices) ? parsed.choices[0] : null;
    const msg = ch?.message || ch || {};
    const rawText = [
      typeof msg.content === 'string' ? msg.content : Array.isArray(msg.content) ? msg.content.map(p => p?.text || '').join('') : '',
      typeof msg.reasoning_content === 'string' ? msg.reasoning_content : '',
      typeof msg.reasoning === 'string' ? msg.reasoning : '',
      typeof ch?.text === 'string' ? ch.text : '',
      typeof parsed?.output_text === 'string' ? parsed.output_text : '',
      Array.isArray(parsed?.content) ? parsed.content.map(p => p?.text || '').join('') : ''
    ].find(s => s && s.trim()) || '';
    const hasValidReply = Boolean(rawText.trim())
      || (Array.isArray(parsed?.choices) && parsed.choices.length > 0)
      || Number(parsed?.usage?.total_tokens) > 0;
    return {
      ok: hasValidReply,
      status: res.status || 200,
      headerMs,
      totalMs,
      model: parsed?.model || model,
      text: rawText.trim(),
      error: hasValidReply ? '' : `HTTP ${res.status || 200} · 返回非有效模型响应`
    };
  }

  async function probeSingleService(svc) {
    if (svc.kind === 'ai') {
      const url = buildRelayEndpoint(svc.baseUrl || svc.url, '/chat/completions');
      if (!url || !svc.model?.trim()) {
        return {ok:false, status:0, latencyMs:0, note:!url ? '未填接口地址' : '未填写模型 ID', ts:Date.now()};
      }
      const result = await probeModelNonStream({
        url, apiKey: svc.apiKey, model: svc.model.trim(), timeoutMs: Number(svc.timeoutMs) || 20000
      });
      const note = result.ok
        ? `${result.model || svc.model}${result.text ? ` · “${result.text.slice(0,22)}”` : ' · 响应正常'}`
        : result.error || `HTTP ${result.status} · 未收到有效的模型回复`;
      return {
        ok: result.ok, status: result.status, ts: Date.now(), note: String(note).slice(0, 90),
        latencyMs: result.totalMs || result.headerMs || 0,
        measurement: 'response',
        ttftMs: 0, contentMs: 0, reasoningMs: 0,
        firstOutputKind: '', headerMs: result.headerMs || 0, totalMs: result.totalMs || 0,
        firstEventMs: 0, probeMode: 'non-stream',
        timingVersion: 2, source: 'foreground'
      };
    }

    // Standard HTTP / Status endpoint check
    const res = await probeHttp({
      url: svc.url,
      method: svc.method || 'GET',
      timeoutMs: Number(svc.timeoutMs) || 12000
    });
    const stCode = Number(res.status) || 0;
    const isReachableApiRoot = Boolean(svc.stationId && !svc.keyword && [401, 403, 404, 405].includes(stCode));
    let ok = Boolean(res.ok || (stCode >= 200 && stCode < 400) || isReachableApiRoot);
    let note = isReachableApiRoot
      ? `HTTP ${stCode} · 站点在线`
      : ok ? `HTTP ${stCode}` : (res.error || `HTTP ${stCode}`);
    if (ok && svc.keyword && svc.method !== 'HEAD') {
      if (!String(res.body || '').includes(svc.keyword)) {
        ok = false;
        note = `HTTP ${stCode} · 未匹配关键字 "${svc.keyword}"`;
      } else {
        note = `HTTP ${stCode} · 关键字匹配通过`;
      }
    }
    return {
      ok,
      status: stCode,
      latencyMs: res.ttfbMs || res.totalMs || 0,
      note: String(note).slice(0, 90),
      ts: Date.now()
    };
  }

  async function inspect(svc) {
    const wasPaused=svc.enabled===false;
    let outcome;
    try {
      outcome=await probeSingleService(svc);
    } catch {
      outcome={ok:false,status:0,latencyMs:0,ts:Date.now(),note:'巡检请求失败'};
    }
    svc.checking=false;
    if (!monitorState.services.includes(svc) || (svc.enabled===false && !wasPaused)) return;
    if (!Array.isArray(svc.history)) svc.history=[];
    svc.history.push(outcome);
    if (svc.history.length>30) svc.history=svc.history.slice(-30);
    svc.lastCheckAt=outcome.ts;
    const red=serviceColor(svc,outcome)==='err';
    if (!red) {svc.alertedRed=false;shownAlerts.delete(svc.id);}
    onBentoUpdate?.();
    if (red && !svc.alertedRed) return {svc,outcome};
  }

  async function finishInspection(results) {
    const alerts=[], items=[];
    for (const item of results) {
      if (!item || !monitorState.alerts[item.svc.kind] || !monitorState.services.includes(item.svc) ||
          item.svc.history.at(-1)!==item.outcome || pendingAlerts.has(item.svc.id)) continue;
      const {svc,outcome}=item;
      if (svc.alertedRed) continue;
      pendingAlerts.add(svc.id);
      items.push(item);
      const name=String(svc.name || '服务').replace(/[\r\n]/g,' ').slice(0,50);
      alerts.push((svc.kind==='ai'?'模型 · ':'站点 · ')+name+' · '+redReason(svc,outcome));
    }
    try {
      await saveMonitor();
      renderMonitorIfMounted();
      if (alerts.length) {
        const quiet=items.every(({svc})=>shownAlerts.has(svc.id));
        items.forEach(({svc})=>shownAlerts.add(svc.id));
        const sent=await notices.warn(alerts,{quiet});
        if (sent) {
          for (const {svc,outcome} of items) {
            const latest=svc.history.at(-1);
            if (monitorState.services.includes(svc) && latest?.ts===outcome.ts && serviceColor(svc,latest)==='err') {
              svc.alertedRed=true;
            }
          }
          await saveMonitor();
        }
      }
    } finally {
      items.forEach(({svc})=>pendingAlerts.delete(svc.id));
      renderMonitorIfMounted();
    }
    return alerts.length;
  }

  async function runSingleServiceById(serviceId) {
    const svc=monitorState.services.find(s=>s.id===serviceId);
    if (!svc || svc.checking || pendingAlerts.has(svc.id)) return;
    svc.checking=true;
    renderMonitorIfMounted();
    await finishInspection([await inspect(svc)]);
  }

  async function runGroupProbes(kind,isAuto=false) {
    const targets=servicesFor(kind).filter(s=>s.enabled!==false && !s.checking && !pendingAlerts.has(s.id));
    if (monitorRunning[kind]) return;
    if (!targets.length) {
      if (isAuto) scheduleNextMonitorRun(kind);
      else showToast('请先添加或启用'+groupNames[kind]+'目标');
      return;
    }
    monitorRunning[kind]=true;
    targets.forEach(s=>{s.checking=true;});
    renderMonitorIfMounted();
    const results=await Promise.all(targets.map(inspect));
    const alertCount=await finishInspection(results);
    monitorRunning[kind]=false;
    scheduleNextMonitorRun(kind);
    renderMonitorIfMounted();
    if (!alertCount && !isAuto) {
      const red=targets.filter(s=>serviceColor(s,s.history?.at(-1))==='err').length;
      showToast(groupNames[kind]+'完成，'+(red ? red+' 项异常' : targets.length+' 项在线'),!!red);
    }
  }

  function updateMonitorCountdownDom() {
    if (!monitorRoot || showServiceEditor) return;
    for (const card of monitorRoot.querySelectorAll('[data-schedule]')) {
      const kind=card.dataset.schedule;
      const seconds=monitorState.intervals[kind];
      const label=card.querySelector('.mon-next-label');
      const bar=card.querySelector('.countdown-track i');
      const remaining=Math.max(0,nextDueAt[kind]-Date.now());
      const left=Math.ceil(remaining/1000);
      const duration=left>=60 ? Math.floor(left/60)+' 分 '+String(left%60).padStart(2,'0')+' 秒' : left+' 秒';
      label.textContent=monitorRunning[kind] ? '正在检测…' :
        !seconds ? '自动巡检已关闭' : !nextDueAt[kind] ? '等待添加或启用'+groupNames[kind] :
        '下次巡检还剩 '+duration;
      card.querySelector('.next-at').textContent=monitorRunning[kind]?'正在检测…':!seconds?'按需检测':nextDueAt[kind]?'下次 '+fmtClock(nextDueAt[kind]):'等待启用';
      const progress=seconds && nextDueAt[kind] ? Math.max(0,1-remaining/(seconds*1000)) : 0;
      bar.style.width=(monitorRunning[kind] ? 100 : progress*100)+'%';
    }
  }

  function formatInterval(sec) {
    if (!sec || sec <= 0) return '手动';
    return sec < 60 ? `${sec}秒` : `${Math.round(sec / 60)}分钟`;
  }

  const resumeMonitor=()=>{void background.sync().then(catchUp);};
  window.addEventListener('frame-resume',()=>{nativeActivityActive=true;resumeMonitor();});
  window.addEventListener('frame-background',()=>{nativeActivityActive=false;void background.sync();});
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') resumeMonitor();
    else {
      void background.sync();
      if (showApiKey) {
        showApiKey = false;
        const field = relayRoot?.querySelector('#cfg-st-key');
        if (field) {
          field.type = 'password';
          relayRoot.querySelector('#cfg-toggle-key').textContent = '显示密钥';
        }
      }
    }
  });

  for (const kind of monitorKinds) scheduleNextMonitorRun(kind);
  void background.sync();
  setInterval(catchUp,1000);

  // ---------- Summaries for Bento Home Grid ----------
  function getBentoSummaries() {
    const st = currentStation();
    const configured = Boolean(st?.baseUrl && st?.apiKey);
    const relaySummary = {
      configured,
      stationName: st?.name || '模型接口',
      activeModel: st?.activeModel || '未选择模型',
      inspection:latestInspection(st,monitorState.services)
    };

    return {
      relay:relaySummary, monitor:summaryFor(monitorState.services),
      groups:{ai:summaryFor(servicesFor('ai'),'ai'),http:summaryFor(servicesFor('http'),'http')}
    };
  }

  function getHomeData() {
    const conversations=relayState.stations.flatMap(st=>(st.threads || [])
      .filter(t=>t.messages?.length)
      .map(t=>({stationId:st.id,threadId:t.id,source:t.source || 'chat',title:t.title || t.messages.find(m=>m.role==='user')?.content || '附件会话',
        preview:t.messages.at(-1)?.content || '查看会话附件',ts:t.updated || t.messages.at(-1)?.ts || 0,stationName:st.name})))
      .sort((a,b)=>b.ts-a.ts);
    const activity=monitorState.services.filter(s=>s.history?.length).map(s=>{
      const latest=s.history.at(-1),previous=s.history.at(-2),state=serviceColor(s,latest);
      return {title:s.name+' · '+(state==='err'?'检测异常':state==='warn'?'响应偏慢':previous && serviceColor(s,previous)==='err'?'服务已恢复':'检测正常'),
        ts:latest.ts,state,kind:s.kind};
    }).sort((a,b)=>b.ts-a.ts);
    return {recentConversation:conversations[0] || null,recentConversations:conversations.slice(0,4),activity:activity.slice(0,3),
      storage:{stations:relayState.stations.filter(s=>s.baseUrl).length,conversations:conversations.length,
        conversationBytes:relayState.stations.reduce((sum,st)=>sum+JSON.stringify(st.threads || []).length*2,0),
        samples:monitorState.services.reduce((sum,s)=>sum+(s.history?.length || 0),0)},
      alerts:{...monitorState.alerts},intervals:{...monitorState.intervals}};
  }

  function resumeConversation(stationId,threadId) {
    const st=relayState.stations.find(s=>s.id===stationId);
    if(!st?.threads?.some(t=>t.id===threadId))return false;
    const previousStationId=relayState.activeStationId,previousChatId=st.chatId;
    relayState.activeStationId=st.id;st.chatId=threadId;
    if(!saveRelay()){relayState.activeStationId=previousStationId;st.chatId=previousChatId;return false;}
    return true;
  }

  function summaryFor(services,kind) {
    const total = services.length;
    const activeTargets = services.filter(s => s.enabled !== false);
    const upCount = activeTargets.filter(s => s.history?.at(-1)?.ok === true).length;
    const downCount = activeTargets.filter(s => s.history?.at(-1)?.ok === false).length;
    const recentBars = [];
    for (let i = 0; i < 12; i++) {
      // Aggregate latest bar state across services
      let state = 'idle';
      for (const svc of activeTargets) {
        const h = svc.history || [];
        const item = h[h.length - 12 + i];
        if (!item) continue;
        const color = historyBar(svc, item);
        if (color === 'down') { state = color; break; }
        if (color === 'warn' || state === 'idle') state = color;
      }
      recentBars.push(state);
    }
    const intervalSec=monitorState.intervals[kind] || 0;
    const latestTarget=activeTargets.filter(s=>s.history?.length)
      .sort((a,b)=>(b.history.at(-1).ts || 0)-(a.history.at(-1).ts || 0))[0];
    const sample=latestTarget?.history.at(-1);
    const latest=sample ? {name:latestTarget.name,model:latestTarget.model || '',ts:sample.ts,
      latencyMs:sample.latencyMs,label:timingLabel(latestTarget,sample),state:serviceColor(latestTarget,sample),
      ok:sample.ok,status:sample.status,measurement:sample.measurement} : null;
    const redCount=activeTargets.filter(s=>s.history?.length && historyBar(s,s.history.at(-1))==='down').length;
    return {
      total, activeCount:activeTargets.length, upCount, downCount, intervalSec,
      healthyCount:activeTargets.filter(s=>s.history?.length && serviceColor(s,s.history.at(-1))==='ok').length,
      warnCount:activeTargets.filter(s=>s.history?.length && serviceColor(s,s.history.at(-1))==='warn').length,
      intervalLabel:formatInterval(intervalSec), bars:recentBars, latest,redCount
    };
  }

  // ---------- GPT Relay Station UI (#111) ----------
  async function fetchStationModels() {
    const st = stationEditor;
    if (!st.baseUrl) {
      showToast('请先填写接口地址 (Base URL)', true);
      relayState.subTab = 'config';
      renderRelayIfMounted();
      return;
    }
    const base=st.baseUrl,token=st.apiKey;
    showToast('正在向站点拉取模型列表…');
    const result=await listRelayModels(base,token);
    if (stationEditor!==st || !relayRoot || !readStationForm(relayRoot) || base!==st.baseUrl || token!==st.apiKey) return;
    if (result.error) return showToast(result.error+'，也可手动输入模型名',true);
    st.models=result.models;
    st.probeModels=(st.probeModels || []).filter(m=>st.models.includes(m));
    if (!st.models.includes(st.activeModel)) st.activeModel=st.models[0] || '';
    showApiKey=false;
    // Persist verified baseUrl/apiKey/models immediately so switching to Chat never reverts to an old key!
    commitEditor(false, false);
    renderRelayIfMounted();
    showToast(`成功同步 ${st.models.length} 个可用模型并已自动保存 (${result.totalMs}ms)`);
  }

  async function fetchImageModels() {
    const st = stationEditor;
    const base = st.imageGenUrl || st.baseUrl;
    const token = st.imageGenKey || st.apiKey;
    if (!base) {
      showToast('请先填写生图接口地址或上方站点地址', true);
      return;
    }
    showToast('正在拉取生图模型列表…');
    const result = await listRelayModels(base, token);
    if (stationEditor !== st || !relayRoot) return;
    if (result.error) return showToast(result.error + '，也可手动输入生图模型 ID', true);
    st.imageGenModels = result.models;
    if (!st.imageGenModel && st.imageGenModels.length) {
      const likely = st.imageGenModels.find(m => /flux|image|kolors|sd|dall|ideogram|seedream|imagen|z-image|wanx|cogview|midjourney/i.test(m));
      st.imageGenModel = likely || st.imageGenModels[0];
    }
    commitEditor(false, false);
    renderRelayIfMounted();
    showToast(`成功拉取 ${st.imageGenModels.length} 个模型 (${result.totalMs}ms)`);
  }

  async function runModelBenchmarks() {
    const st = currentStation();
    if (!st.baseUrl || !st.apiKey) {
      relayState.subTab = 'config';
      renderRelayIfMounted();
      return;
    }
    if (!st.activeModel && !st.models?.length) {
      relayState.subTab = 'config';
      renderRelayIfMounted();
      return;
    }
    if (Object.values(relayState.probeResults[st.id] || {}).some(r => r.state === 'running')) return;
    const targets = (st.probeModels?.length ? st.probeModels : [st.activeModel]).filter(Boolean);
    if (!targets.length) {
      showToast('请至少勾选一个要测速的模型', true);
      return;
    }
    const endpoint = buildRelayEndpoint(st.baseUrl, '/chat/completions');
    if (!relayState.probeResults[st.id]) relayState.probeResults[st.id] = {};
    for (const m of targets) {
      relayState.probeResults[st.id][m] = { state: 'running', ttftMs: 0, totalMs: 0, status: 0, sample: '正在发送非流探测请求…' };
    }
    renderRelayIfMounted();

    await Promise.all(targets.map(async modelName => {
      const res = await probeModelNonStream({
        url: endpoint,
        apiKey: st.apiKey,
        model: modelName,
        timeoutMs: 30000
      });
      if (!relayState.stations.includes(st) || endpoint !== buildRelayEndpoint(st.baseUrl, '/chat/completions')) return;
      relayState.probeResults[st.id][modelName] = {
        state: res.ok ? modelColor(res.totalMs) : 'fail',
        ok: res.ok,
        status: res.status,
        ttftMs: res.headerMs || 0,
        buffered: true,
        firstOutputKind: '',
        contentMs: 0, reasoningMs: 0,
        totalMs: res.totalMs,
        returnedModel: res.model || modelName,
        sample: res.ok ? (res.text?.slice(0, 40) || '模型响应正常') : (res.error || `HTTP ${res.status}`),
        ts: Date.now()
      };
      saveRelay();
      if (relayState.subTab === 'probe' && currentStation() === st) renderRelayIfMounted();
    }));

    if (!relayState.stations.includes(st) || endpoint !== buildRelayEndpoint(st.baseUrl, '/chat/completions')) return;
    const okNum = targets.filter(m => relayState.probeResults[st.id][m]?.ok).length;
    showToast(`渠道模型测速完成：${okNum}/${targets.length} 可用`);
  }

  function addModelToServiceMonitor(modelName,st=currentStation()) {
    if (!st.baseUrl) {
      showToast('请先填写站点地址', true);
      return;
    }
    if (!modelName) {
      showToast('请先选择或填写模型 ID', true);
      return;
    }
    if (!st.apiKey?.trim()) {
      showToast('模型健康检测需要 API Key，请在接口配置或添加监控中填写',true);
      return;
    }
    const name = `${st.name} · ${modelName}`;
    const targetUrl = buildRelayEndpoint(st.baseUrl, '/chat/completions');
    const exists = monitorState.services.find(s=>matchesModel(s,st,modelName));
    if (exists) {
      showToast('该模型已在「服务状态监控」列表中');
      return;
    }
    const sameTarget = monitorState.services.find(s=>s.kind==='ai' && s.url===targetUrl && (s.model||'').trim()===modelName.trim());
    if (sameTarget) {
      sameTarget.apiKey = st.apiKey;
      sameTarget.baseUrl = st.baseUrl;
      sameTarget.name = name;
      saveMonitor();
      scheduleNextMonitorRun('ai');
      showToast('已同步更新监控中的 API Key');
      return;
    }
    monitorState.services.push({
      id: uid('svc'),
      kind: 'ai',
      name,
      baseUrl: st.baseUrl,
      url: buildRelayEndpoint(st.baseUrl, '/chat/completions'),
      apiKey: st.apiKey,
      model: modelName,
      timeoutMs: 20000,
      enabled: true,
      history: []
    });
    saveMonitor();
    scheduleNextMonitorRun('ai');
    if (monitorState.alerts.ai) notices.check(true);
    showToast('已加入模型健康检测，使用该站点的 API Key');
  }

  function renderRelayIfMounted() {
    if (relayRoot) renderRelay(relayRoot);
  }

  function stationList() {
    const pencil=createElement(Pencil,{'aria-hidden':'true'}).outerHTML;
    const gauge=createElement(Gauge,{'aria-hidden':'true'}).outerHTML;
    const plus=createElement(Plus,{'aria-hidden':'true'}).outerHTML;
    return `<div class="station-list-header">
      <h3>站点列表 <small>${relayState.stations.length}</small></h3>
      <button type="button" class="mini-pill" id="relay-new-station">${plus}新建站点</button>
    </div>
    <div class="station-list">
      ${relayState.stations.map((s, index)=>{
        const active=s===currentStation();
        const ready=!!(s.baseUrl && s.apiKey);
        const isDefault = index === 0;
        return `<article class="station-item ${active?'is-current':''}">
          <button type="button" data-pick-station="${esc(s.id)}" aria-pressed="${active}" aria-label="使用站点 ${esc(s.name)}">
            <span class="station-name"><strong>${esc(s.name)}</strong>${active?'<small>当前</small>':''}</span>
            <span class="station-meta"><i class="dot ${ready?'ok':'warn'}"></i>${ready?'已配置':'待配置'}${s.builtin?'<span>·</span><span class="station-free">免费</span>':''}<span>·</span><span>${esc(s.activeModel || '未选择模型')}</span></span>
          </button>
          <div class="station-actions">
            <button type="button" class="mini-pill station-probe-btn" data-probe-station="${esc(s.id)}" title="模型测速">${gauge}测速</button>
            <button type="button" class="mini-pill" data-edit-station="${esc(s.id)}">${pencil}编辑</button>
            ${isDefault ? '' : `<button type="button" class="mini-pill station-del-btn" data-del-station="${esc(s.id)}" aria-label="删除站点 ${esc(s.name)}">删除</button>`}
          </div>
        </article>`;
      }).join('')}
    </div>`;
  }
  function beginEdit(s) {
    showApiKey=false;
    modelFilter='';
    // Keep credentials and model choices in an isolated draft until saved.
    stationEditor=s ? {
      id:s.id, name:s.name, baseUrl:s.baseUrl, apiKey:s.apiKey, builtin:s.builtin===true,
      activeModel:s.activeModel, temperature:s.temperature??0.7, systemPrompt:s.systemPrompt,
      devToolsEnabled:s.devToolsEnabled!==false,
      imageGenEnabled:Boolean(s.imageGenEnabled), imageGenUrl:s.imageGenUrl||'', imageGenKey:s.imageGenKey||'', imageGenModel:s.imageGenModel||'',
      imageGenModels:[...(s.imageGenModels||[])],
      models:[...(s.models||[])], probeModels:[...(s.probeModels||[])]
    } : blankStation({name:`站点 ${relayState.stations.length+1}`});
    renderRelayIfMounted();
    relayRoot.scrollTop=0;
  }
  function closeEditor() {
    stationEditor=null;
    showApiKey=false;
    modelFilter='';
    if (relayRoot) relayRoot.scrollTop=0;
  }
  async function deleteStation(targetId) {
    const targetIndex = relayState.stations.findIndex(s => s.id === targetId);
    const target = relayState.stations[targetIndex];
    if (!target || target.builtin || targetIndex <= 0 || relayState.stations.length <= 1) return false;
    const sharedOn=relayState.threadsSync!==false;
    if (!await confirmAction('删除这个站点？', target.name, sharedOn ? '该站点的配置将被删除且无法恢复；对话记录为所有站点共用，会继续保留。' : '该站点的配置和它自己的对话记录都会被删除，无法恢复。')) return false;
    const previousStations = relayState.stations;
    const previousResults = relayState.probeResults;
    const previousId = relayState.activeStationId;
    relayState.probeResults = { ...previousResults };
    delete relayState.probeResults[target.id];
    relayState.stations = relayState.stations.filter(s => s !== target);
    if (relayState.activeStationId === target.id) relayState.activeStationId = relayState.stations[0].id;
    if (!saveRelay()) {
      relayState.stations = previousStations;
      relayState.probeResults = previousResults;
      relayState.activeStationId = previousId;
      return false;
    }
    if (!sharedOn) { try { chat.resetStation(target, true); } catch { /* ignore */ } }
    if (stationEditor?.id === target.id) cancelEdit();
    else renderRelayIfMounted();
    return true;
  }
  function cancelEdit() {
    closeEditor();
    renderRelayIfMounted();
  }
  function relayBack() {
    if (chat.back()) return true;
    if (!relayRoot) return false;
    if (!stationEditor) {
      if (relayState.subTab==='probe') {
        relayState.subTab='config';
        renderRelay(relayRoot);
        return true;
      }
      if (relayState.subTab!=='chat') {
        relayState.subTab='chat';
        renderRelay(relayRoot);
        return true;
      }
      return false;
    }
    cancelEdit();
    return true;
  }
  function commitEditor(activate=false, closeAfter=true) {
    const draft=stationEditor;
    if (!draft) return true;
    const original=relayState.stations.find(item=>item.id===draft.id);
    const changedAddress=original && draft.baseUrl!==original.baseUrl;
    const sharedOn=relayState.threadsSync!==false;
    // 同步开启：新建站点继承共用话题池与当前话题；同步关闭：新站点从空白话题开始
    if (!original) {
      if (sharedOn) {
        const outlet=relayState.stations[0] || {};
        draft.threads=Array.isArray(outlet.threads) ? outlet.threads : [];
        draft.chatId=outlet.chatId || '';
      } else {
        draft.threads=[];
        draft.chatId='';
      }
    }
    const nextStation=original ? {...original,...draft} : draft;
    if (original?.builtin) {
      const customized = draft.baseUrl !== BUILTIN_MODEL.baseUrl || draft.activeModel !== BUILTIN_MODEL.model
        || (BUILTIN_MODEL.key && draft.apiKey !== BUILTIN_MODEL.key);
      if (customized) {
        nextStation.builtin = false;
        if (!draft.name || draft.name === BUILTIN_MODEL.name) nextStation.name = draft.baseUrl !== BUILTIN_MODEL.baseUrl ? '自定义站点' : draft.name;
      }
    }
    if (changedAddress) {
      delete nextStation.efforts;
      nextStation.threads=original.threads.map(thread=>({...thread,contextStart:thread.messages.length,
        messages:thread.messages.map(message=>message.streaming ? {...message,streaming:false,stopped:true} : message)}));
    }
    const nextStations=original ? relayState.stations.map(st=>st===original ? nextStation : st) : [...relayState.stations,nextStation];
    // 同步开启时话题记录共用一份，只在第一个站点持久化，其它站点写入前去掉重复的 threads/chatId；关闭时各存各的
    const compactStations=sharedOn ? nextStations.map((st,i)=>{
      if(i===0) return st;
      const {threads:_threads,chatId:_chatId,...rest}=st;
      return rest;
    }) : nextStations;
    const next={...relayState,
      stations:compactStations,
      probeResults:changedAddress ? {...relayState.probeResults,[draft.id]:{}} : relayState.probeResults,
      activeStationId:activate || !original ? draft.id : relayState.activeStationId
    };
    if (!writeJson(RELAY_STORE_KEY,next)) return false;
    const oldKey = original?.apiKey || '';
    const oldUrl = original?.baseUrl ? buildRelayEndpoint(original.baseUrl, '/chat/completions') : '';
    if (original) {
      Object.assign(original,draft);
      original.name=nextStation.name;
      original.builtin=nextStation.builtin;
      if (changedAddress) {
        original.threads=nextStation.threads;
        if (sharedOn) { for (const st of relayState.stations) if (st) st.threads=original.threads; }
        chat.resetStation(original);
      }
    } else relayState.stations.push(draft);
    // Keep existing Service Monitor AI probes in sync when the user rotates a station's API Key!
    if (original && !changedAddress && draft.apiKey && draft.apiKey !== oldKey && oldUrl) {
      let synced = 0;
      for (const svc of monitorState.services) {
        if (svc.kind === 'ai' && svc.url === oldUrl && (svc.apiKey || '').trim() === oldKey.trim()) {
          svc.apiKey = draft.apiKey;
          synced++;
        }
      }
      if (synced > 0) saveMonitor();
    }
    relayState.probeResults=next.probeResults;
    relayState.activeStationId=next.activeStationId;
    {
      const activeNow=currentStation() || relayState.stations[0];
      if (sharedOn) linkSharedThreads(activeNow);
      saveRelay();
    }
    onBentoUpdate?.();
    if (closeAfter) closeEditor();
    return true;
  }

  function renderRelay(container) {
    relayRoot = container;
    const st = stationEditor || currentStation();
    const stIndex = relayState.stations.findIndex(item => item.id === st.id);
    const stIsDefault = stIndex === 0;
    const sub = relayState.subTab || 'probe';
    const configured = Boolean(st.baseUrl && st.apiKey);
    const results = relayState.probeResults[st.id] || {};
    const allModels = [...new Set([...(st.models || []), st.activeModel].filter(Boolean))];
    const filteredModels = modelFilter
      ? allModels.filter(m => m.toLowerCase().includes(modelFilter.toLowerCase()))
      : allModels;

    container.innerHTML = `
        <div class="tool-pane relay-pane" data-relay-view="${sub}">

        ${sub === 'chat' ? chat.html(st,allModels,configured) : ''}

        ${sub === 'probe' ? `
          <div class="tool-card">
            <div class="card-row-between">
              <div>
                <h3>${esc(st.name)}</h3>
                <p class="muted-note">${!configured ? '填写接口地址和 API Key 后，拉取模型列表或手动添加模型。' : !allModels.length ? '请在接口配置中拉取模型列表，或直接添加模型 ID。' : '勾选要测速的模型，未勾选时仅测当前模型。每个模型会发起一次请求，可能产生费用。'}</p>
              </div>
              <button type="button" class="accent-sm" id="relay-run-bench" ${Object.values(results).some(r => r.state === 'running') ? 'disabled' : ''}>${!configured ? '配置接口' : !allModels.length ? '选择模型' : '一键测速'}</button>
            </div>
            <div class="probe-add-bar">
              <input type="text" id="probe-add-model-input" placeholder="手动添加模型 ID" />
              <button type="button" class="mini-pill" id="probe-add-model-btn">添加</button>
            </div>
            <div class="probe-chip-selector">
              ${allModels.map(m => {
                const on = (st.probeModels || []).includes(m);
                return `<button type="button" class="selectable-chip ${on ? 'on' : ''}" data-toggle-pmodel="${esc(m)}">${esc(m)}</button>`;
              }).join('')}
            </div>
          </div>

          <div class="probe-results-list">
            ${(st.probeModels?.length ? st.probeModels : [st.activeModel]).filter(Boolean).map(m => {
              const r = results[m];
              const probeMs = r ? (r.buffered ? r.totalMs : (r.ttftMs || r.totalMs)) : 0;
              const state = r?.ok ? modelColor(probeMs) : r?.state || 'idle';
              const barPct = probeMs ? Math.min(100, Math.max(8, (probeMs / 10000) * 100)) : 0;
              return `
                <article class="probe-result-card state-${state}">
                  <div class="card-row-between">
                    <div class="probe-title">
                      <span class="dot ${state === 'ok' ? 'ok' : state === 'warn' ? 'warn' : state === 'fail' || state === 'err' ? 'err' : 'idle'}"></span>
                      <strong>${esc(m)}</strong>
                    </div>
                    <div class="probe-badges">
                      ${r?.status ? `<span class="metric-tag">HTTP ${r.status}</span>` : ''}
                      ${r?.buffered ? `<span class="metric-tag">响应 ${r.totalMs}ms</span>` : r?.ttftMs ? `<span class="metric-tag">${r.firstOutputKind==='reasoning'?'思考首字':'TTFT'} ${r.ttftMs}ms</span>` : ''}
                      ${r?.firstOutputKind==='reasoning' && r.contentMs ? `<span class="metric-tag">正文 ${r.contentMs}ms</span>` : ''}
                      ${!r?.buffered && r?.totalMs ? `<span class="metric-tag subtle">总 ${r.totalMs}ms</span>` : ''}
                      <button type="button" class="mini-pill subtle" data-watch-model="${esc(m)}" title="加入定时健康监控">+监控</button>
                    </div>
                  </div>
                  ${r ? `
                    <div class="latency-meter"><i style="width:${barPct}%"></i></div>
                    <p class="probe-sample">${esc(r.sample)} ${r.ts ? `· ${fmtClock(r.ts)}` : ''}</p>
                  ` : `<p class="probe-sample muted">${configured ? '等待测速' : '尚未配置接口'}</p>`}
                </article>
              `;
            }).join('')}
          </div>
        ` : ''}

        ${sub==='config' && !stationEditor ? stationList() : ''}
        ${sub==='config' && stationEditor ? `
          <div class="tool-card station-editor">
            <div class="station-edit-head">
              <button type="button" class="text-btn" id="cfg-cancel">取消</button>
              <h3>${relayState.stations.some(item=>item.id===st.id)?'编辑站点':'新建站点'}</h3>
              ${relayState.stations.length>1 && stIndex > 0 && !st.builtin
                ? '<button type="button" class="text-btn danger" id="relay-del-station">删除</button>':'<span></span>'}
            </div>

            ${stIsDefault ? `<p class="muted-note station-builtin-tip">${st.builtin ? '当前是内置免费的智谱 GLM-4-Flash，已默认配置好可直接对话；修改地址、密钥或模型后会保存为自定义站点。' : '默认站点支持一键恢复为内置免费的智谱 GLM-4-Flash。'}</p>` : ''}
            ${stIsDefault ? '<button type="button" class="glass-btn station-restore-btn" id="cfg-restore-builtin">恢复默认内置模型配置</button>' : ''}
            <div class="field-stack">
              <label class="field-group">
                <span>站点备注名称</span>
                <input type="text" id="cfg-st-name" value="${esc(st.name)}" placeholder="例如：默认站点" />
              </label>
              <label class="field-group">
                <span>站点地址 (Base URL，自动识别 /v1)</span>
                <input type="url" id="cfg-st-url" value="${esc(st.baseUrl)}" placeholder="https://api.your-relay.com" autocapitalize="off" spellcheck="false" />
              </label>
              <label class="field-group">
                <div class="card-row-between">
                  <span>API Key 密钥</span>
                  <button type="button" class="text-btn" id="cfg-toggle-key">${showApiKey ? '隐藏密钥' : '显示密钥'}</button>
                </div>
                <input type="${showApiKey ? 'text' : 'password'}" id="cfg-st-key" value="${esc(st.apiKey)}" placeholder="sk-..." autocapitalize="off" spellcheck="false" />
              </label>
              <div class="two-col-fields">
                <label class="field-group">
                  <span>当前模型</span>
                  <input type="text" id="cfg-st-model" value="${esc(st.activeModel)}" placeholder="填写模型 ID" autocapitalize="off" />
                </label>
                <label class="field-group">
                  <span>温度 (${st.temperature ?? 0.7})</span>
                  <input type="range" id="cfg-st-temp" min="0" max="1.5" step="0.1" value="${st.temperature ?? 0.7}" />
                </label>
              </div>
              <label class="field-group">
                <span>系统提示词 (System Prompt)</span>
                <textarea id="cfg-st-sys" rows="2" placeholder="可选系统角色设定">${esc(st.systemPrompt || '')}</textarea>
              </label>
              <div class="field-group" style="margin-top:6px;padding:10px 12px;border-radius:12px;background:var(--raise,rgba(15,23,42,.04));border:1px solid var(--stroke)">
                <label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-weight:600;margin:0">
                  <input type="checkbox" id="cfg-st-img-on" ${st.imageGenEnabled ? 'checked' : ''} style="width:17px;height:17px;accent-color:var(--accent,#2563eb)" />
                  <span>启用对话生图</span>
                </label>
                <div id="cfg-st-img-fields" ${st.imageGenEnabled ? '' : 'hidden'} style="margin-top:10px;display:flex;flex-direction:column;gap:8px">
                  <label class="field-group">
                    <span>生图 API Key（留空复用上方密钥）</span>
                    <input type="${showApiKey ? 'text' : 'password'}" id="cfg-st-img-key" value="${esc(st.imageGenKey || '')}" placeholder="sk-..." autocapitalize="off" spellcheck="false" />
                  </label>
                  <div class="two-col-fields">
                    <label class="field-group">
                      <span>生图接口地址（可选）</span>
                      <input type="url" id="cfg-st-img-url" value="${esc(st.imageGenUrl || '')}" placeholder="留空复用上方站点地址" autocapitalize="off" spellcheck="false" />
                    </label>
                    <label class="field-group">
                      <span>生图模型 ID（可选）</span>
                      <input type="text" id="cfg-st-img-model" value="${esc(st.imageGenModel || '')}" placeholder="如 flux / gpt-image-1" autocapitalize="off" />
                    </label>
                  </div>
                  <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                    <button type="button" class="glass-btn" id="cfg-fetch-img-models">拉取生图模型${st.imageGenModels?.length ? ` (${st.imageGenModels.length})` : ''}</button>
                  </div>
                  ${st.imageGenModels?.length ? `<div class="model-directory" style="max-height:130px;overflow:auto">${st.imageGenModels.slice(0, 60).map(m => `<button type="button" class="selectable-chip ${m === st.imageGenModel ? 'on' : ''}" data-select-img-model="${esc(m)}">${esc(m)}</button>`).join('')}</div>` : ''}
                </div>
              </div>
            </div>

            <p class="muted-note">请使用可信的 HTTPS 地址。HTTP 会以明文传输密钥和对话。</p>
            <div class="cfg-actions">
              <button type="button" class="accent-sm" id="cfg-save-btn">保存配置</button>
              <button type="button" class="glass-btn" id="cfg-fetch-models">拉取 /v1/models 列表 (${allModels.length})</button>
              <button type="button" class="glass-btn" id="cfg-sync-to-monitor">同步到服务监控</button>
            </div>
          </div>

          <div class="tool-card">
            <div class="card-row-between">
              <h3>可用模型库 (${allModels.length})</h3>
              <input type="search" class="compact-search" id="cfg-model-filter" value="${esc(modelFilter)}" placeholder="搜索过滤模型…" />
            </div>
            <p class="muted-note">点选模型将保存配置并进入对话。接口密钥和对话保存在设备上，不受暗盒密码保护。</p>
            <div class="model-directory">
              ${filteredModels.slice(0, 80).map(m => `
                <button type="button" class="selectable-chip ${m === st.activeModel ? 'on' : ''}" data-select-chat-model="${esc(m)}">${esc(m)}</button>
              `).join('')}
            </div>
          </div>
        ` : ''}
      </div>
    `;

    bindChoices(container);
    bindRelayEvents(container);
  }

  function readStationForm(container) {
    const st = stationEditor;
    const nameEl = container.querySelector('#cfg-st-name');
    if (!nameEl) return true;
    const baseUrl = normalizeRelayBase(container.querySelector('#cfg-st-url').value);
    if (baseUrl) {
      try {
        const url = new URL(baseUrl);
        if (url.username || url.password || url.search || url.hash || !url.hostname || !/^https?:$/.test(url.protocol)) throw new Error();
      } catch {
        showToast('请输入有效的接口地址，不含账号、参数或锚点',true);
        return false;
      }
    }
    st.name = nameEl.value.trim() || '站点';
    if (baseUrl !== st.baseUrl) {
      st.probeModels = [];
      if (st.baseUrl) st.models=[];
    }
    st.baseUrl = baseUrl;
    st.apiKey = container.querySelector('#cfg-st-key').value
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      .trim()
      .replace(/^Bearer(?:\s+|$)/i, '')
      .replace(/\s+/g, '');
    const typedModel = container.querySelector('#cfg-st-model').value.trim();
    st.activeModel = typedModel;
    if (typedModel && !st.models.includes(typedModel)) st.models.unshift(typedModel);
    st.temperature = Number(container.querySelector('#cfg-st-temp').value || 0.7);
    st.systemPrompt = container.querySelector('#cfg-st-sys').value;
    // 开发工具开关 / MCP 服务器已移到「设置 → Agent 中心」，这里若不存在就保留原值
    const devToolsEl = container.querySelector('#cfg-dev-tools');
    if (devToolsEl) st.devToolsEnabled = !!devToolsEl.checked;
    const mcpEl = container.querySelector('#cfg-mcp-servers');
    if (mcpEl) st.mcpServers = mcpEl.value || '';
    const imgOnEl = container.querySelector('#cfg-st-img-on');
    if (imgOnEl) {
      st.imageGenEnabled = Boolean(imgOnEl.checked);
      st.imageGenKey = (container.querySelector('#cfg-st-img-key')?.value || '')
        .replace(/[\u200B-\u200D\uFEFF]/g, '').trim().replace(/^Bearer(?:\s+|$)/i, '').replace(/\s+/g, '');
      st.imageGenUrl = normalizeRelayBase(container.querySelector('#cfg-st-img-url')?.value || '');
      st.imageGenModel = (container.querySelector('#cfg-st-img-model')?.value || '').trim();
    }
    return true;
  }

  function bindRelayEvents(container) {
    const st = stationEditor || currentStation();

    container.querySelectorAll('[data-rsub]').forEach(btn => {
      btn.onclick = () => {
        if (stationEditor && readStationForm(container)) {
          commitEditor(true, true);
        } else {
          closeEditor();
        }
        relayState.subTab = btn.dataset.rsub;
        container.scrollTop = 0;
        saveRelay();
        renderRelay(container);
      };
    });

    const imgOnCheck = container.querySelector('#cfg-st-img-on');
    const imgFields = container.querySelector('#cfg-st-img-fields');
    if (imgOnCheck && imgFields) {
      imgOnCheck.onchange = () => {
        imgFields.hidden = !imgOnCheck.checked;
        if (stationEditor) stationEditor.imageGenEnabled = imgOnCheck.checked;
      };
    }
    const fetchImgBtn = container.querySelector('#cfg-fetch-img-models');
    if (fetchImgBtn) {
      fetchImgBtn.onclick = () => {
        if (!readStationForm(container)) return;
        fetchImageModels();
      };
    }
    container.querySelectorAll('[data-select-img-model]').forEach(btn => {
      btn.onclick = () => {
        const m = btn.dataset.selectImgModel || '';
        const inp = container.querySelector('#cfg-st-img-model');
        if (inp) inp.value = m;
        if (stationEditor) stationEditor.imageGenModel = m;
        container.querySelectorAll('[data-select-img-model]').forEach(b => b.classList.toggle('on', b === btn));
      };
    });

    const qStation = container.querySelector('#relay-quick-station');
    if (qStation) {
      qStation.onchange = () => {
        const reopen=container.querySelector('#chat-model-dialog')?.open;
        const target=relayState.stations.find(s=>s.id===qStation.value);
        if(!target || target.id===currentStation().id) return;
        relayState.activeStationId = target.id;
        saveRelay();
        showToast('已切换到「'+(target.name||'新站点')+'」');
        renderRelay(container);
        if(reopen)container.querySelector('#chat-model-btn')?.click();
      };
    }

    const syncSwitch = container.querySelector('#chat-thread-sync');
    if (syncSwitch) {
      syncSwitch.onclick = () => {
        const reopen = Boolean(container.querySelector('#chat-model-dialog')?.open);
        setThreadsSync(!(relayState.threadsSync !== false));
        showToast(relayState.threadsSync !== false ? '已开启话题同步：所有服务共用同一份话题' : '已关闭话题同步：每个服务使用各自独立的话题');
        renderRelay(container);
        if (reopen) container.querySelector('#chat-model-btn')?.click();
      };
    }

    const qModel = container.querySelector('#relay-quick-model');
    if (qModel) {
      qModel.onchange = () => {
        st.activeModel = qModel.value;
        saveRelay();
        renderRelay(container);
        showToast(`已切换模型：${st.activeModel}`);
      };
    }

    const customModelBtn = container.querySelector('#relay-custom-model-btn');
    if (customModelBtn) {
      customModelBtn.onclick = () => {
        relayState.subTab = 'config';
        renderRelay(container);
        container.querySelector('[data-edit-station]')?.focus();
      };
    }

    if (relayState.subTab==='chat') chat.bind(container,st);

    // Probe subtab events
    const runBenchBtn = container.querySelector('#relay-run-bench');
    if (runBenchBtn) runBenchBtn.onclick = () => runModelBenchmarks();

    const addProbeBtn = container.querySelector('#probe-add-model-btn');
    const addProbeInp = container.querySelector('#probe-add-model-input');
    if (addProbeBtn && addProbeInp) {
      addProbeBtn.onclick = () => {
        const m = addProbeInp.value.trim();
        if (!m) return;
        if (!st.models.includes(m)) st.models.unshift(m);
        if (!st.activeModel) st.activeModel = m;
        if (!Array.isArray(st.probeModels)) st.probeModels = [];
        if (!st.probeModels.includes(m)) st.probeModels.push(m);
        saveRelay();
        renderRelay(container);
      };
    }

    container.querySelectorAll('[data-toggle-pmodel]').forEach(btn => {
      btn.onclick = () => {
        const m = btn.dataset.togglePmodel;
        if (!Array.isArray(st.probeModels)) st.probeModels = [];
        if (st.probeModels.includes(m)) st.probeModels = st.probeModels.filter(x => x !== m);
        else {
          st.probeModels.push(m);
          if (!st.activeModel) st.activeModel = m;
        }
        saveRelay();
        renderRelay(container);
      };
    });

    container.querySelectorAll('[data-watch-model]').forEach(btn => {
      btn.onclick = () => addModelToServiceMonitor(btn.dataset.watchModel);
    });

    // Config subtab events
    for (const btn of container.querySelectorAll('[data-pick-station]')) {
      btn.onclick=()=>{
        if (currentStation().id===btn.dataset.pickStation) return;
        relayState.activeStationId=btn.dataset.pickStation;
        saveRelay();
        renderRelay(container);
        showToast('已切换到「'+currentStation().name+'」');
      };
    }
    for (const btn of container.querySelectorAll('[data-probe-station]')) {
      btn.onclick=()=>{
        const target=relayState.stations.find(s=>s.id===btn.dataset.probeStation);
        if (!target) return;
        relayState.activeStationId=target.id;
        relayState.subTab='probe';
        container.scrollTop=0;
        saveRelay();
        renderRelay(container);
      };
    }
    for (const btn of container.querySelectorAll('[data-edit-station]')) {
      btn.onclick=()=>beginEdit(relayState.stations.find(s=>s.id===btn.dataset.editStation));
    }
    const create=container.querySelector('#relay-new-station');
    if (create) create.onclick=()=>beginEdit(null);
    const cancel=container.querySelector('#cfg-cancel');
    if (cancel) cancel.onclick=cancelEdit;
    const del=container.querySelector('#relay-del-station');
    if (del) del.onclick=()=>deleteStation(st.id);
    for (const btn of container.querySelectorAll('[data-del-station]')) {
      btn.onclick=()=>deleteStation(btn.dataset.delStation);
    }
    const restoreBuiltin=container.querySelector('#cfg-restore-builtin');
    if (restoreBuiltin) restoreBuiltin.onclick=()=>{
      const draft=stationEditor;
      if (!draft || relayState.stations.findIndex(item => item.id === draft.id) !== 0) return;
      const def=builtinStation(draft.id);
      Object.assign(draft, {
        name: def.name, baseUrl: def.baseUrl, apiKey: def.apiKey, activeModel: def.activeModel,
        models: [...def.models], efforts: { ...def.efforts }, probeModels: [], temperature: 0.7, builtin: true
      });
      showToast('已恢复默认内置模型配置');
      renderRelayIfMounted();
    };

    const toggleKeyBtn = container.querySelector('#cfg-toggle-key');
    if (toggleKeyBtn) {
      toggleKeyBtn.onclick = () => {
        showApiKey = !showApiKey;
        container.querySelector('#cfg-st-key').type = showApiKey ? 'text' : 'password';
        toggleKeyBtn.textContent = showApiKey ? '隐藏密钥' : '显示密钥';
      };
    }

    const tempInput = container.querySelector('#cfg-st-temp');
    if (tempInput) {
      tempInput.oninput = () => {
        const span = tempInput.closest('label')?.querySelector('span');
        if (span) span.textContent = `温度 (${tempInput.value})`;
      };
    }

    const saveBtn = container.querySelector('#cfg-save-btn');
    if (saveBtn) {
      saveBtn.onclick = () => {
        if (!readStationForm(container) || !commitEditor()) return;
        syncSiteMonitorsFromStations(currentStation()?.id || '');
        showToast('站点配置已保存');
        renderRelay(container);
      };
    }

    const fetchBtn = container.querySelector('#cfg-fetch-models');
    if (fetchBtn) {
      fetchBtn.onclick = () => {
        if (!readStationForm(container)) return;
        fetchStationModels();
      };
    }

    const syncMonBtn = container.querySelector('#cfg-sync-to-monitor');
    if (syncMonBtn) {
      syncMonBtn.onclick = () => {
        if (!readStationForm(container)) return;
        if (!st.baseUrl) {
          showToast('请先填写站点地址', true);
          return;
        }
        commitEditor(false, false);
        addModelToServiceMonitor(st.activeModel,st);
      };
    }

    const filterInp = container.querySelector('#cfg-model-filter');
    if (filterInp) {
      filterInp.oninput = () => {
        modelFilter = filterInp.value;
        const dir = container.querySelector('.model-directory');
        if (dir) {
          const all = [...new Set([...(st.models || []), st.activeModel].filter(Boolean))];
          const list = modelFilter ? all.filter(m => m.toLowerCase().includes(modelFilter.toLowerCase())) : all;
          dir.innerHTML = list.slice(0, 80).map(m =>
            `<button type="button" class="selectable-chip ${m === st.activeModel ? 'on' : ''}" data-select-chat-model="${esc(m)}">${esc(m)}</button>`
          ).join('');
          bindModelButtons(dir);
        }
      };
    }

    bindModelButtons(container);
    function bindModelButtons(dir) {
      dir.querySelectorAll('[data-select-chat-model]').forEach(btn => {
        btn.onclick = () => {
          if (!readStationForm(container)) return;
          showApiKey = false;
          modelFilter = '';
          st.activeModel = btn.dataset.selectChatModel;
          if (!commitEditor(true)) return;
          relayState.subTab = 'chat';
          saveRelay();
          renderRelay(container);
          showToast(`当前对话模型：${st.activeModel}`);
        };
      });
    }
  }

  // ---------- Service Status Monitor UI ----------
  function renderMonitorIfMounted() {
    if (monitorRoot && !showServiceEditor) renderMonitor(monitorRoot);
  }

  function scheduleCard(kind) {
    const services=servicesFor(kind);
    const summary=summaryFor(services,kind);
    const available=summary.healthyCount+summary.warnCount;
    const pending=summary.activeCount-available-summary.redCount;
    const color=summary.redCount?'err':summary.warnCount?'warn':!summary.activeCount||pending?'idle':'ok';
    const status=summary.redCount ? summary.redCount+' 项异常' : summary.warnCount ? summary.warnCount+' 项偏慢' :
      !summary.activeCount ? (summary.total?'已暂停':'尚未添加') : pending ? pending+' 项待测' : '全部正常';
    const running=monitorRunning[kind];
    const ai=kind==='ai';
    const samples=services.filter(s=>s.enabled!==false).map(s=>s.history?.at(-1))
      .filter(item=>item?.ok && item.latencyMs>0 && (!ai || item.measurement==='response' || item.measurement==='ttft'));
    const mean=samples.length ? Math.round(samples.reduce((n,item)=>n+item.latencyMs,0)/samples.length)+' ms' : '—';
    return `
      <section class="tool-card monitor-hero-card" data-schedule="${kind}" aria-label="${groupTitles[kind]}">
        ${monitorScope==='all' ? `<h3 class="group-heading">${groupTitles[kind]}</h3>` : ''}
        <details class="monitor-settings">
          <summary aria-label="巡检设置与说明">
            <span class="availability">
              <small>当前${ai?'模型':'站点'}状态</small>
              <span class="summary-count"><b>${available} / ${summary.activeCount}</b> ${ai?'可用':'在线'}</span>
              <span class="health-badge state-${color}">${status}</span>
            </span>
            <span class="schedule-period"><small>${ai?'模型':'站点'}独立巡检</small><strong>${summary.intervalSec?'每 '+summary.intervalLabel:'手动巡检'}</strong><span class="next-at"></span></span>
          </summary>
          <div class="summary-average">平均${ai?'响应':'首包'} ${mean}</div>
        <div class="timing-key">
          ${ai ? `<span>模型响应</span><span class="ok-txt">≤5 秒</span><span class="warn-txt">＞5 至 10 秒</span><span class="err-txt">＞10 秒或失败</span>`
           : `<span>站点首包</span><span class="ok-txt">≤2.5 秒</span><span class="warn-txt">＞2.5 秒</span><span class="err-txt">失败或超时</span>`}
        </div>
        ${ai ? '<p class="muted-note monitor-timing-note">采用标准非流式探针（stream=false, max_tokens=16）测量完整响应耗时，兼容性更高，避免流式中断导致的误报。</p>' : ''}
        <div class="interval-section">
          <span class="sec-label">${ai?'模型':'站点'}自动巡检周期</span>
          <div class="interval-pills" role="group" aria-label="${ai?'模型':'站点'}自动巡检周期">
            ${MONITOR_INTERVALS.map(it=>`
              <button type="button" class="selectable-chip ${summary.intervalSec===it.sec?'on':''}" aria-pressed="${summary.intervalSec===it.sec}" data-mon-int="${it.sec}">${it.label}</button>
            `).join('')}
          </div>
          <p class="muted-note monitor-background-note">${background.description(kind,summary.intervalSec,summary.activeCount)}</p>
        </div>
        <div class="countdown-strip">
          <div class="mon-next-label"></div>
          <div class="countdown-track"><i></i></div>
        </div>
        </details>
        <div class="monitor-actions">
          <button type="button" data-mon-add="${kind}">${createElement(Plus).outerHTML}添加${ai?'模型':'站点'}</button>
          <button type="button" data-mon-run="${kind}" ${running || !summary.activeCount ? 'disabled' : ''}>${createElement(RefreshCw).outerHTML}${running?'检测中…':'立即巡检'}</button>
        </div>
      </section>
    `;
  }

  function renderMonitor(container,scope=monitorScope) {
    monitorRoot=container;
    monitorScope=scope;
    const kinds=scope==='all' ? monitorKinds : [scope];
    const recent=scope==='all'?null:summaryFor(servicesFor(scope),scope).latest;
    const expanded=new Set([...container.querySelectorAll('.monitor-settings[open]')].map(panel=>panel.closest('[data-schedule]').dataset.schedule));
    const openService=container.querySelector('.svc-more[aria-expanded=true]')?.dataset.service;
    const services=kinds.flatMap(servicesFor);
    const editingSvc=editingServiceId ? services.find(s=>s.id===editingServiceId) : null;
    const modelCheck=editorKind==='ai';
    const st=currentStation();
    const timeoutField=`
      <label class="field-group">
        <span>超时时间（秒）</span>
        <input type="number" id="svc-timeout" required min="2" max="120" step="1" value="${(editingSvc?.timeoutMs || (modelCheck ? 20000 : 12000)) / 1000}" />
      </label>`;
    const showQuickFill=scope!=='http' && !servicesFor('ai').length && st?.baseUrl;

    container.innerHTML = `
      <div class="tool-pane monitor-pane">
        ${showServiceEditor ? '' : kinds.map(scheduleCard).join('')}
        <div class="tool-card monitor-notices" ${showServiceEditor ? 'hidden' : ''}>
          <div class="monitor-switches">
            ${scope==='all'?'':`<span class="last-inspection">${recent?'最近检测 · '+fmtClock(recent.ts):'等待首次巡检'}</span>`}
            ${kinds.map(kind=>`<label class="switch-pill">
              <input type="checkbox" data-mon-alert="${kind}" ${monitorState.alerts[kind] ? 'checked' : ''} />
              ${createElement(Bell).outerHTML}<span>${scope==='all'?(kind==='ai'?'模型':'站点'):'红色状态'}通知</span>
            </label>`).join('')}
          </div>
          <div id="notification-panel" hidden>
            <button type="button" class="text-btn" data-notice-test hidden>测试通知</button>
            <span></span>
            <button type="button" class="text-btn" data-notice-settings hidden>通知设置</button>
          </div>
        </div>

        ${showServiceEditor ? `
          <form class="tool-card service-editor" id="mon-editor-form">
            <div class="card-row-between">
              <h3>${editingSvc ? '编辑' : '添加'}${groupNames[editorKind]}</h3>
              <button type="button" class="text-btn" id="mon-editor-cancel">取消</button>
            </div>
            <p class="muted-note" id="svc-purpose">${modelCheck?'保存后发送测试消息，记录首字耗时。':'检查网页可用性和首包耗时，无需 API Key。'}</p>
            <div class="field-stack" id="svc-fields-wrap">
              ${modelCheck ? (st?.baseUrl ? `
                <button type="button" class="glass-btn" id="svc-fill-relay">
                  <span>填入当前站点配置</span><strong>${esc(st.name)}</strong>
                </button>` : '') : `
                <label class="field-group">
                  <span>站点名称（可选）</span>
                  <input type="text" id="svc-name" value="${esc(editingSvc?.name || '')}" placeholder="留空使用网址中的域名" />
                </label>`}

              <label class="field-group">
                <span>${modelCheck ? '接口地址（Base URL）' : '站点地址（URL）'}</span>
                <input type="text" inputmode="url" id="svc-url" required value="${esc(editingSvc?.baseUrl || editingSvc?.url || (modelCheck && st?.baseUrl) || '')}" placeholder="${modelCheck?'https://api.example.com':'https://example.com/health'}" autocapitalize="off" spellcheck="false" />
              </label>
              ${modelCheck ? `
                <label class="field-group">
                  <span id="svc-key-label">API Key（必填）</span>
                  <input type="password" id="svc-apikey" autocomplete="off" required autocapitalize="off" spellcheck="false" placeholder="填写 API Key，无需加 Bearer" />
                  <small class="muted-note" id="svc-key-note" role="status"></small>
                </label>
                <div class="field-group svc-model-field">
                  <div class="card-row-between">
                    <span>检测模型</span>
                    <button type="button" class="text-btn" id="svc-switch-model">手动输入</button>
                  </div>
                  <div class="svc-model-row">
                    <select id="svc-model" hidden aria-label="选择检测模型" data-search="搜索模型"></select>
                    <button type="button" class="choice-trigger" id="svc-pick-model" data-picker="svc-model" aria-haspopup="dialog">
                      <span>获取并选择模型</span>${createElement(ChevronDown,{'aria-hidden':'true'}).outerHTML}
                    </button>
                    <button type="button" class="glass-btn" id="svc-refresh-models" aria-label="刷新模型列表" hidden>刷新</button>
                    <input type="text" id="svc-manual-model" hidden aria-label="手动输入模型 ID" placeholder="填写模型 ID" autocapitalize="off" spellcheck="false" />
                  </div>
                  <small class="muted-note" id="svc-model-note" role="status"></small>
                </div>
                <div class="two-col-fields svc-model-details">
                  <label class="field-group">
                    <span>监控名称（可选）</span>
                    <input type="text" id="svc-name" value="${esc(editingSvc?.name || '')}" placeholder="选好模型后自动生成" />
                  </label>
                  ${timeoutField}
                </div>
                <p class="muted-note">模型巡检可能计费，请使用可信的 HTTPS 地址。</p>
              ` : `
                <div class="two-col-fields">
                  <label class="field-group">
                    <span>请求方式</span>
                    <select id="svc-method">
                      ${['GET', 'HEAD', 'POST'].map(m => `<option value="${m}" ${(editingSvc?.method || 'GET')===m?'selected':''}>${m}</option>`).join('')}
                    </select>
                  </label>
                  ${timeoutField}
                </div>
                <label class="field-group">
                  <span>期望包含关键字（可选）</span>
                  <input type="text" id="svc-keyword" value="${esc(editingSvc?.keyword || '')}" placeholder="留空则 HTTP 2xx 即健康" />
                </label>
              `}
            </div>
            <div class="cfg-actions">
              <button type="submit" class="accent-sm">保存并检测</button>
            </div>
          </form>
        ` : ''}

        ${selectedBarDetail ? `
          <div class="bar-inspect-toast">
            <span>${esc(selectedBarDetail)}</span>
            <button type="button" class="text-btn" id="close-bar-detail">知道了</button>
          </div>
        ` : ''}

        ${!showServiceEditor && (showQuickFill || !services.length && scope!=='all') ? `
          <div class="relay-empty-card">
            <h3>${scope==='http'?'还没有站点监控':'还没有模型监控'}</h3>
            <p>${scope==='http'?'只需填写网址，即可检测网页可用性和首包耗时。':'填写接口地址和 API Key，点选可用模型即可检测首字耗时。'}</p>
            ${showQuickFill ? `<div class="quick-prompts">
              <button type="button" class="prompt-chip" id="mon-quick-import-relay">从「${esc(st.name)}」填入</button>
            </div>` : ''}
          </div>
        ` : ''}
        <div class="service-list" ${showServiceEditor || !services.length ? 'hidden' : ''}>
          ${showServiceEditor ? '' : services.map(svc => {
            const hist = svc.history || [];
            const latest = hist.at(-1);
            const mean = timingAverage(svc,hist);
            const okRuns = hist.filter(h => h.ok).length;
            const uptime = hist.length ? ((okRuns / hist.length) * 100).toFixed(hist.length >= 10 && okRuns < hist.length ? 1 : 0) + '%' : '--';
            const stateClass = svc.enabled === false ? 'paused' : svc.checking ? 'running' : serviceColor(svc, latest);
            const paddedBars = Array.from({ length: 30 }, (_, idx) => {
              const offset = idx - (30 - hist.length);
              return offset >= 0 ? hist[offset] : null;
            });
            const ai=svc.kind==='ai';
            const timedOut=latest && !latest.ok && isTimeout(latest);
            const stateText={ok:'正常',warn:'响应偏慢',err:'异常',idle:'待测',running:'检测中',paused:'已暂停'}[stateClass];
            const unit=ai?'s':'ms';
            const measured=!!latest?.ok && latest.latencyMs>0 && !svc.checking;
            const value=svc.checking?'检测中':!latest?'—':!latest.ok?(timedOut?'超时':'失败'):!measured?'—':ai?Number((latest.latencyMs/1000).toFixed(3)):latest.latencyMs;
            const label=svc.checking?'正在探测':!latest?'尚未检测':!latest.ok?'请求失败':!ai?'响应耗时':timingLabel(svc,latest)==='首字'?'最新首字':timingLabel(svc,latest);
            const extra=!ai && latest?.status?'HTTP '+Number(latest.status):ai && latest?.firstOutputKind!=='reasoning' && latest?.reasoningMs>0?'思考首字 '+Number((latest.reasoningMs/1000).toFixed(3))+' s':'';
            const open=openService===svc.id;
            return `
              <article class="service-card state-${stateClass}">
                <div class="service-head">
                  <div class="svc-title-wrap">
                    ${ai?`<span class="dot ${stateClass}"></span>`:`<span class="svc-globe">${createElement(Globe).outerHTML}</span>`}
                    <div>
                      <strong>${esc(svc.name)}</strong>
                      <small class="svc-url-sub">${esc(ai ? `模型健康检测 · ${svc.model}` : `站点检测 · ${(svc.url || '').replace(/^https?:\/\//i,'').split(/[?#]/)[0]}`)}</small>
                    </div>
                  </div>
                  <span class="health-badge">${stateText}</span>
                  <button type="button" class="svc-more" aria-expanded="${open}" aria-label="${esc(svc.name)} 详情与操作" data-service="${esc(svc.id)}">${createElement(Ellipsis).outerHTML}</button>
                </div>
                <div class="svc-reading">
                  <span class="latest-latency"><b>${value}</b>${measured?`<small>${unit}</small>`:''}<span>${label}</span></span>
                  ${extra?`<small class="svc-extra">${extra}</small>`:''}
                </div>
                <div class="uptime-bars" role="list" aria-label="最近30次健康轨迹">
                  ${paddedBars.map((item, i) => {
                    if (!item) return `<i class="ubar empty" role="listitem"></i>`;
                    const cls = historyBar(svc, item);
                    const status = !item.ok ? '异常' : cls === 'down' ? '响应过慢' : cls === 'warn' ? '响应较慢' : '正常';
                    const summary = `${svc.name} [${fmtClock(item.ts)}] ${status} · ${timingLabel(svc, item)} ${item.latencyMs || 0}ms${item.note?' · '+item.note:''}`;
                    return `<i class="ubar ${cls}" role="listitem" data-bar-info="${esc(summary)}" title="${esc(summary)}"></i>`;
                  }).join('')}
                </div>

                <div class="svc-footer">
                  <span class="svc-last-note">${latest ? `${fmtClock(latest.ts)}${latest.source==='background'?' · 后台':''} · ${esc(latest.note || (latest.ok?'检测完成':'请求失败'))}` : (svc.enabled === false ? '已暂停自动巡检' : '尚未执行首次检测')}</span>
                  <span>${hist.length?'在线率 '+uptime:''}</span>
                </div>
                <div class="svc-details" ${open?'':'hidden'}>
                  <div class="svc-exact">${ai?esc(svc.model):esc((svc.method || 'GET')+' '+(svc.url || '').split(/[?#]/)[0])}</div>
                  <div class="svc-exact">平均${ai?'首字':'首包'} ${mean===null?'—':mean+'ms'}${latest?` · ${timingLabel(svc,latest)} ${latest.latencyMs?latest.latencyMs+'ms':'—'}`:''}</div>
                  ${ai && timingDetails(latest) ? `<p class="muted-note svc-timing-note">${timingDetails(latest)}</p>` : ''}
                  <div class="svc-actions">
                    <button type="button" class="text-btn" data-svc-ping="${esc(svc.id)}">测速</button>
                    <button type="button" class="text-btn" data-svc-toggle="${esc(svc.id)}">${svc.enabled === false ? '启用' : '暂停'}</button>
                    <button type="button" class="text-btn" data-svc-edit="${esc(svc.id)}">编辑</button>
                    <button type="button" class="text-btn danger" data-svc-del="${esc(svc.id)}">删除</button>
                  </div>
                </div>
              </article>
            `;
          }).join('')}
        </div>
      </div>
    `;

    for(const card of container.querySelectorAll('[data-schedule]')) {
      if(expanded.has(card.dataset.schedule)) card.querySelector('.monitor-settings').open=true;
    }
    updateMonitorCountdownDom();
    bindChoices(container);
    bindMonitorEvents(container,editingSvc);
  }

  function bindMonitorEvents(container,editingSvc) {
    notices.bind(container,noticesEnabled());
    for (const card of container.querySelectorAll('[data-schedule]')) {
      const kind=card.dataset.schedule;
      for (const button of card.querySelectorAll('[data-mon-int]')) {
        button.onclick=()=>{
          const seconds=Number(button.dataset.monInt);
          if (monitorState.intervals[kind]===seconds) return;
          monitorState.intervals[kind]=seconds;
          saveMonitor();
          scheduleNextMonitorRun(kind);
          renderMonitor(container);
        };
      }
      card.querySelector('[data-mon-run]').onclick=()=>runGroupProbes(kind);
    }

    const openEditor = (kind,id=null) => {
      editorKind=kind;
      monitorListScroll = container.scrollTop;
      selectedBarDetail = null;
      editingServiceId = id;
      showServiceEditor = true;
      renderMonitor(container);
      container.scrollTop = 0;
    };
    for (const button of container.querySelectorAll('[data-mon-add]')) {
      button.onclick=()=>openEditor(button.dataset.monAdd);
    }
    const quickImport = container.querySelector('#mon-quick-import-relay');
    if (quickImport) {
      quickImport.onclick = () => {
        openEditor('ai');
        container.querySelector('#svc-fill-relay')?.click();
      };
    }

    for (const toggle of container.querySelectorAll('[data-mon-alert]')) {
      toggle.onchange=()=>{
        if(!setAlert(toggle.dataset.monAlert,toggle.checked)) toggle.checked=!toggle.checked;
        notices.bind(container,noticesEnabled());
      };
    }

    function closeServiceEditor() {
      showServiceEditor = false;
      editingServiceId = null;
      renderMonitor(container);
      container.scrollTop = monitorListScroll;
    }
    container.querySelector('#mon-editor-cancel')?.addEventListener('click', closeServiceEditor);

    const form = container.querySelector('#mon-editor-form');
    if (form) {
      const field=id=>form.querySelector('#svc-'+id);
      const readModel = editorKind==='ai' ? bindMonitorModel(form,editingSvc,currentStation(),showToast) : null;

      form.onsubmit = e => {
        e.preventDefault();
        const kind = editorKind;
        const connection=readModel?.();
        if (readModel && !connection) return;
        const {model='',apiKey=''}=connection || {};
        let name = container.querySelector('#svc-name').value.trim();
        let rawUrl = container.querySelector('#svc-url').value.trim();
        if (!/^https?:\/\//i.test(rawUrl)) rawUrl = 'https://' + rawUrl;
        try {
          const target = new URL(rawUrl);
          if (!name) name=kind==='http' ? target.hostname : target.hostname+' · '+model;
          if (!name || target.username || target.password || !target.hostname) throw new Error();
        } catch { return showToast(kind==='http'?'请填写有效的站点地址':'请填写监控名称和有效的接口地址',true); }
        const timeoutMs = Number(container.querySelector('#svc-timeout').value) * 1000;
        const method = kind==='http' ? field('method').value : 'POST';
        const keyword = kind==='http' ? field('keyword').value.trim() : '';
        if (method === 'HEAD' && keyword && kind === 'http') return showToast('HEAD 没有正文，请清除关键字或选择 GET', true);

        let targetId = editingServiceId;
        if (editingServiceId) {
          const existing = monitorState.services.find(s => s.id === editingServiceId);
          if (existing) {
            if (existing.checking) return showToast('该服务正在检测，请稍后再保存');
            if (existing.kind !== kind || existing.baseUrl !== rawUrl || (existing.apiKey || '') !== apiKey ||
                (kind === 'ai' ? existing.model !== model : existing.method !== method || existing.keyword !== keyword)) {
              existing.history = [];
              existing.alertedRed=false;
            }
            Object.assign(existing, {
              kind, name,
              url: kind === 'ai' ? buildRelayEndpoint(rawUrl, '/chat/completions') : rawUrl,
              baseUrl: rawUrl,
              method, keyword, ...(kind==='ai' ? {model,apiKey} : {}), timeoutMs
            });
          }
        } else {
          targetId = uid('svc');
          monitorState.services.push({
            id: targetId,
            kind,
            name,
            url: kind === 'ai' ? buildRelayEndpoint(rawUrl, '/chat/completions') : rawUrl,
            baseUrl: rawUrl,
            method,
            keyword,
            ...(kind==='ai' ? {model,apiKey} : {}),
            timeoutMs,
            enabled: true,
            history: []
          });
        }
        saveMonitor();
        scheduleNextMonitorRun(kind);
        closeServiceEditor();
        if (targetId) {
          runSingleServiceById(targetId);
          const row = Array.from(container.querySelectorAll('[data-svc-edit]')).find(btn=>btn.dataset.svcEdit===targetId);
          row?.closest('.service-card')?.scrollIntoView({block:'nearest'});
        }
      };
    }

    container.querySelectorAll('[data-bar-info]').forEach(bar => {
      bar.onclick = () => {
        selectedBarDetail = bar.dataset.barInfo;
        renderMonitor(container);
      };
    });
    container.querySelector('#close-bar-detail')?.addEventListener('click', () => {
      selectedBarDetail = null;
      renderMonitor(container);
    });

    for(const button of container.querySelectorAll('.svc-more')) {
      button.onclick=()=>{
        const expand=button.getAttribute('aria-expanded')!=='true';
        for(const item of container.querySelectorAll('.svc-more')) {
          const show=expand && button===item;
          item.setAttribute('aria-expanded',String(show));
          item.closest('.service-card').querySelector('.svc-details').hidden=!show;
        }
        if(expand) button.closest('.service-card').scrollIntoView({block:'nearest'});
      };
    }
    container.querySelectorAll('[data-svc-ping]').forEach(btn => {
      btn.onclick = () => {btn.closest('.service-card').querySelector('.svc-more').click();runSingleServiceById(btn.dataset.svcPing);};
    });

    container.querySelectorAll('[data-svc-toggle]').forEach(btn => {
      btn.onclick = () => {
        const svc = monitorState.services.find(s => s.id === btn.dataset.svcToggle);
        if (!svc) return;
        btn.closest('.service-card').querySelector('.svc-more').click();
        svc.enabled = svc.enabled === false;
        saveMonitor();
        scheduleNextMonitorRun(svc.kind);
        renderMonitor(container);
      };
    });

    container.querySelectorAll('[data-svc-edit]').forEach(btn => {
      btn.onclick = () => {
        const svc=monitorState.services.find(s=>s.id===btn.dataset.svcEdit);
        if (svc) openEditor(svc.kind,svc.id);
      };
    });

    container.querySelectorAll('[data-svc-del]').forEach(btn => {
      btn.onclick = async () => {
        const target=monitorState.services.find(s=>s.id===btn.dataset.svcDel);
        if (!target || !await confirmAction('删除这项监控？',target.name,'将停止巡检并删除该节点的全部巡检记录。')) return;
        if (target.kind === 'http' && target.stationId) {
          if (!Array.isArray(monitorState.dismissedStationSites)) monitorState.dismissedStationSites = [];
          if (!monitorState.dismissedStationSites.includes(target.stationId)) monitorState.dismissedStationSites.push(target.stationId);
        }
        monitorState.services = monitorState.services.filter(s => s.id !== btn.dataset.svcDel);
        saveMonitor();
        scheduleNextMonitorRun(target.kind);
        renderMonitor(container);
      };
    });
  }

  return {
    renderRelay,
    renderMonitor,
    relayBack,
    unmountRelay() { closeEditor();relayRoot = null; },
    unmountMonitor() { monitorRoot = null; editingServiceId = null; showServiceEditor = false; selectedBarDetail = null; },
    openRelaySubTab(sub) { relayState.subTab = sub; },
    // 设置 → Agent 中心：读写当前站点的 Agent 扩展配置（开发工具总闸 / MCP 服务器）
    getAgentConfig() {
      const st = currentStation() || {};
      return {
        stationName: st.name || '默认站点',
        devToolsEnabled: st.devToolsEnabled !== false,
        chatImagesEnabled: st.chatImagesEnabled !== false,
        mcpServers: st.mcpServers || ''
      };
    },
    setAgentConfig(patch = {}) {
      const st = currentStation();
      if (!st) return false;
      const prev = { devToolsEnabled: st.devToolsEnabled, chatImagesEnabled: st.chatImagesEnabled, mcpServers: st.mcpServers };
      if (Object.prototype.hasOwnProperty.call(patch, 'devToolsEnabled')) st.devToolsEnabled = patch.devToolsEnabled === true;
      if (Object.prototype.hasOwnProperty.call(patch, 'chatImagesEnabled')) st.chatImagesEnabled = patch.chatImagesEnabled !== false;
      if (Object.prototype.hasOwnProperty.call(patch, 'mcpServers')) st.mcpServers = String(patch.mcpServers ?? '');
      if (!saveRelay()) { Object.assign(st, prev); return false; }
      renderRelayIfMounted();
      return true;
    },
    getBentoSummaries,getHomeData,resumeConversation,notices,setAlert,
    syncSchedules:background.sync
  };
}
