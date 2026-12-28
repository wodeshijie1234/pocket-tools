import { probeHttp } from './net-bridge.js';

export const DEFAULT_CINEMA_BASE = 'http://43.248.117.123:24680';
const API_PREFIX = '/apptov5';
const CINEMA_STORE_KEY = 'pocket.cinema.v1';
const DEEPSEEK_ENDPOINT = 'https://api.deepseek.com/chat/completions';
const DEEPSEEK_MODEL = 'deepseek-flash';
const DEEPSEEK_KEY = typeof __POCKET_DEEPSEEK_KEY__ !== 'undefined' ? __POCKET_DEEPSEEK_KEY__ : '';

export const CINEMA_CATEGORIES = [
  { id: 2, name: '电视剧' },
  { id: 1, name: '电影' },
  { id: 4, name: '动漫' },
  { id: 3, name: '综艺' },
  { id: 23, name: '短剧' }
];

export const CINEMA_AREAS = ['', '大陆', '韩国', '美国', '日本', '香港', '台湾', '泰国', '英国'];
export const CINEMA_YEARS = ['', '2026', '2025', '2024', '2023', '2022', '2021', '2020'];
export const CINEMA_TAGS = ['', '古装', '悬疑', '都市', '爱情', '喜剧', '动作', '科幻', '重生', '逆袭'];
export const CINEMA_ORDERS = [
  { id: 'time', label: '最新' },
  { id: 'hits', label: '人气' },
  { id: 'score', label: '高分' }
];

const TYPE_ID_TO_NAME = Object.fromEntries(CINEMA_CATEGORIES.map(c => [c.id, c.name]));
const PLACEHOLDER_MARKERS = ['43.248.117.123:4380/up1.mp4', '/up1.mp4'];
const BARRAGE_AD_RE = /ikju|cgsp|官网|link3\.cc|下载更新|版本过低|公众号|加群|微信/i;

const DEFAULT_HEADERS = {
  'User-Agent': 'Dart/2.19 (dart:io)',
  Accept: 'application/json'
};

// Lightweight 5-min in-memory cache so switching tabs is instantaneous
const memCache = new Map();
const CACHE_TTL_MS = 5 * 60 * 1000;

function readCache(key) {
  const hit = memCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.ts > CACHE_TTL_MS) {
    memCache.delete(key);
    return null;
  }
  return hit.val;
}

function writeCache(key, val) {
  memCache.set(key, { ts: Date.now(), val });
  if (memCache.size > 60) {
    const first = memCache.keys().next().value;
    if (first) memCache.delete(first);
  }
}

export function clearCinemaCache() {
  memCache.clear();
}

export function cleanCinemaText(raw) {
  if (raw == null) return '';
  let s = String(raw);
  for (let i = 0; i < 2; i++) {
    s = s
      .replace(/&amp;/g, '&')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'");
  }
  return s.replace(/<[^>]+>/g, '').replace(/[\u200b\u200c\u200d\ufeff\u00a0]/g, ' ').replace(/\s+/g, ' ').trim();
}

export function isPlaceholderUrl(url) {
  const s = String(url || '').trim().toLowerCase();
  if (!s) return true;
  return PLACEHOLDER_MARKERS.some(m => s.includes(m));
}

export function parseSectionRule(ruleValue) {
  const r = String(ruleValue || '');
  const typeM = r.match(/type="(\d+)"/);
  const areaM = r.match(/area="([^"]+)"/);
  return {
    typeId: typeM ? Number(typeM[1]) : 2,
    area: areaM ? areaM[1] : ''
  };
}

// ------------------------------------------------------------------
// Local persistent store (history, favorites, search history, settings)
// ------------------------------------------------------------------
function defaultStore() {
  return {
    baseUrl: DEFAULT_CINEMA_BASE,
    favorites: [],      // [{ vod_id, name, pic, remarks, score, year, type_name, savedAt }]
    history: [],        // [{ vod_id, name, pic, remarks, epIndex, epName, lineKey, currentTime, duration, updatedAt }]
    searchHistory: [],  // ['谷雨', ...]
    prefs: {
      speed: 1,
      danmaku: true,
      skipIntroSec: 0,
      autoNext: true
    }
  };
}

export function readCinemaStore() {
  try {
    const raw = JSON.parse(localStorage.getItem(CINEMA_STORE_KEY) || 'null');
    if (raw && typeof raw === 'object') {
      const def = defaultStore();
      return {
        baseUrl: String(raw.baseUrl || def.baseUrl).trim().replace(/\/+$/, '') || DEFAULT_CINEMA_BASE,
        favorites: Array.isArray(raw.favorites) ? raw.favorites : [],
        history: Array.isArray(raw.history) ? raw.history : [],
        searchHistory: Array.isArray(raw.searchHistory) ? raw.searchHistory : [],
        prefs: { ...def.prefs, ...(raw.prefs || {}) }
      };
    }
  } catch { /* ignore */ }
  return defaultStore();
}

export function saveCinemaStore(store) {
  try {
    localStorage.setItem(CINEMA_STORE_KEY, JSON.stringify(store));
  } catch { /* ignore */ }
}

export function getCinemaBaseUrl() {
  return readCinemaStore().baseUrl || DEFAULT_CINEMA_BASE;
}

export function setCinemaBaseUrl(url) {
  const st = readCinemaStore();
  const clean = String(url || '').trim().replace(/\/+$/, '');
  st.baseUrl = clean || DEFAULT_CINEMA_BASE;
  saveCinemaStore(st);
  clearCinemaCache();
  return st.baseUrl;
}

export function getCinemaPrefs() {
  return readCinemaStore().prefs;
}

export function updateCinemaPrefs(patch) {
  const st = readCinemaStore();
  st.prefs = { ...st.prefs, ...patch };
  saveCinemaStore(st);
  return st.prefs;
}

export function recordSearchKeyword(kw) {
  const clean = String(kw || '').trim();
  if (!clean) return;
  const st = readCinemaStore();
  st.searchHistory = [clean, ...st.searchHistory.filter(x => x !== clean)].slice(0, 12);
  saveCinemaStore(st);
}

export function clearSearchHistory() {
  const st = readCinemaStore();
  st.searchHistory = [];
  saveCinemaStore(st);
}

export function isFavoriteVod(vodId) {
  const id = Number(vodId);
  return readCinemaStore().favorites.some(f => Number(f.vod_id) === id);
}

export function toggleFavoriteVod(item) {
  const id = Number(item?.vod_id);
  if (!id) return false;
  const st = readCinemaStore();
  const idx = st.favorites.findIndex(f => Number(f.vod_id) === id);
  if (idx >= 0) {
    st.favorites.splice(idx, 1);
    saveCinemaStore(st);
    return false;
  }
  st.favorites.unshift({
    vod_id: id,
    name: item.name || '',
    pic: item.pic || '',
    remarks: item.remarks || '',
    score: item.score || '',
    year: item.year || '',
    type_name: item.type_name || '',
    savedAt: Date.now()
  });
  st.favorites = st.favorites.slice(0, 100);
  saveCinemaStore(st);
  return true;
}

export function saveWatchProgress({ vod_id, name, pic, remarks, epIndex, epName, lineKey, currentTime, duration }) {
  const id = Number(vod_id);
  if (!id) return;
  const st = readCinemaStore();
  const next = {
    vod_id: id,
    name: name || '',
    pic: pic || '',
    remarks: remarks || '',
    epIndex: Math.max(0, Number(epIndex || 0)),
    epName: epName || `第${Number(epIndex || 0) + 1}集`,
    lineKey: lineKey || '',
    currentTime: Math.max(0, Math.floor(Number(currentTime || 0))),
    duration: Math.max(0, Math.floor(Number(duration || 0))),
    updatedAt: Date.now()
  };
  st.history = [next, ...st.history.filter(h => Number(h.vod_id) !== id)].slice(0, 60);
  saveCinemaStore(st);
}

export function getWatchProgress(vodId) {
  const id = Number(vodId);
  return readCinemaStore().history.find(h => Number(h.vod_id) === id) || null;
}

export function removeWatchHistory(vodId) {
  const id = Number(vodId);
  const st = readCinemaStore();
  st.history = st.history.filter(h => Number(h.vod_id) !== id);
  saveCinemaStore(st);
}

export function clearAllWatchHistory() {
  const st = readCinemaStore();
  st.history = [];
  saveCinemaStore(st);
}

export function getLatestCinemaSummary() {
  const st = readCinemaStore();
  const latest = st.history[0];
  if (latest && latest.name) {
    const pct = latest.duration > 30 ? Math.min(99, Math.round((latest.currentTime / latest.duration) * 100)) : 0;
    return {
      title: `续看《${latest.name}》`,
      sub: `${latest.epName}${pct > 0 ? ` · 已看 ${pct}%` : ''}`,
      latest
    };
  }
  return {
    title: '口袋影院',
    sub: '热剧大片 · 弹幕无广秒播',
    latest: null
  };
}

// ------------------------------------------------------------------
// HTTP Helpers (via NetProbePlugin on Android -> zero CORS / mixed-content)
// ------------------------------------------------------------------
async function apiGet(path, params = {}, timeoutMs = 12000) {
  if (typeof window.__mockCinemaApi?.get === 'function') {
    return window.__mockCinemaApi.get(path, params);
  }
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) {
    q.set(k, v == null ? '' : String(v));
  }
  q.set('__platform', 'android');
  const url = `${getCinemaBaseUrl()}${API_PREFIX}${path}?${q.toString()}`;
  const res = await probeHttp({
    url,
    method: 'GET',
    headers: DEFAULT_HEADERS,
    timeoutMs,
    maxBodyBytes: 4 * 1024 * 1024
  });
  if (!res?.ok) {
    throw new Error(`影院源连接失败 (${res?.error || `HTTP ${res?.status || 0}`})`);
  }
  let parsed;
  try {
    parsed = JSON.parse(res.body || '{}');
  } catch {
    throw new Error('影院源返回数据格式异常');
  }
  if (!parsed || (parsed.code !== 1 && parsed.code !== 200) || parsed.data == null) {
    throw new Error(parsed?.msg || `接口返回异常 (code=${parsed?.code})`);
  }
  return parsed.data;
}

async function apiPostForm(path, formObj = {}, timeoutMs = 12000) {
  if (typeof window.__mockCinemaApi?.postForm === 'function') {
    return window.__mockCinemaApi.postForm(path, formObj);
  }
  const url = `${getCinemaBaseUrl()}${API_PREFIX}${path}?__platform=android`;
  const form = new URLSearchParams();
  for (const [k, v] of Object.entries(formObj || {})) {
    form.set(k, v == null ? '' : String(v));
  }
  const res = await probeHttp({
    url,
    method: 'POST',
    headers: {
      ...DEFAULT_HEADERS,
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: form.toString(),
    timeoutMs,
    maxBodyBytes: 1024 * 1024
  });
  if (!res?.ok) {
    throw new Error(`解析代理请求失败 (${res?.error || `HTTP ${res?.status || 0}`})`);
  }
  return JSON.parse(res.body || '{}');
}

// ------------------------------------------------------------------
// Normalizers
// ------------------------------------------------------------------
export function normalizeVodItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const tid = Number(raw.type_id || 0);
  return {
    vod_id: Number(raw.vod_id || raw.id || 0),
    name: cleanCinemaText(raw.vod_name || raw.name),
    sub: cleanCinemaText(raw.vod_sub || ''),
    pic: String(raw.vod_pic || raw.pic || '').trim(),
    remarks: cleanCinemaText(raw.vod_remarks || raw.remarks || ''),
    year: String(raw.vod_year || '').trim(),
    area: cleanCinemaText(raw.vod_area || ''),
    score: String(raw.vod_score || '').trim(),
    type_id: tid,
    type_name: cleanCinemaText(raw.vod_type_name || TYPE_ID_TO_NAME[tid] || ''),
    actors: cleanCinemaText(raw.vod_actor || ''),
    blurb: cleanCinemaText(raw.vod_blurb || raw.vod_content || '').slice(0, 260)
  };
}

export function normalizeVodDetail(raw) {
  const gpLists = raw?.get_parsing?.lists || [];
  const gpByKey = new Map();
  for (const item of gpLists) {
    if (item?.key) gpByKey.set(item.key, item);
  }

  const lines = [];
  for (const line of raw?.vod_play_list || []) {
    const pi = line?.player_info || {};
    const key = String(pi.from || '').trim();
    const show = cleanCinemaText(pi.show || key).replace(/×支持下载/g, '').trim() || key;
    const gp = gpByKey.get(key) || {};
    const configs = Array.isArray(gp.config) ? gp.config : [];
    const enabledCfgs = configs.filter(c => c && c.enabled);
    const episodes = (line?.urls || []).map((ep, idx) => ({
      index: idx,
      name: cleanCinemaText(ep?.name || `第${idx + 1}集`),
      raw_url: String(ep?.url || '').trim(),
      from: String(ep?.from || key),
      nid: ep?.nid ?? (idx + 1),
      is_free: ep?.is_free !== false
    }));
    const looksDirect = enabledCfgs.length === 0 && episodes.some(e => /^https?:\/\//i.test(e.raw_url));
    lines.push({
      key,
      label_show: show,
      state: gp.state !== false,
      need_parse: !looksDirect,
      parse_configs: enabledCfgs.length ? enabledCfgs : configs,
      episode_count: episodes.length,
      episodes
    });
  }

  // Always put direct playable m3u8 lines (ffm3u8 / lzm3u8) FIRST, sorted by episode count desc!
  lines.sort((a, b) => {
    if (a.need_parse !== b.need_parse) return a.need_parse ? 1 : -1;
    return (b.episode_count || 0) - (a.episode_count || 0);
  });

  const tid = Number(raw?.type_id || 0);
  return {
    vod_id: Number(raw?.vod_id || 0),
    name: cleanCinemaText(raw?.vod_name),
    sub: cleanCinemaText(raw?.vod_sub),
    pic: String(raw?.vod_pic || '').trim(),
    remarks: cleanCinemaText(raw?.vod_remarks),
    type_id: tid,
    type_name: TYPE_ID_TO_NAME[tid] || '',
    vod_class: cleanCinemaText(raw?.vod_class),
    year: String(raw?.vod_year || '').trim(),
    area: cleanCinemaText(raw?.vod_area),
    lang: cleanCinemaText(raw?.vod_lang),
    score: String(raw?.vod_score || '').trim(),
    actors: cleanCinemaText(raw?.vod_actor),
    director: cleanCinemaText(raw?.vod_director),
    blurb: cleanCinemaText(raw?.vod_content || raw?.vod_blurb),
    lines
  };
}

// ------------------------------------------------------------------
// Public API Methods
// ------------------------------------------------------------------
export async function fetchCinemaHome(force = false) {
  const key = `home:${getCinemaBaseUrl()}`;
  if (!force) {
    const cached = readCache(key);
    if (cached) return cached;
  }
  const d = await apiGet('/v1/home/data', { id: 1, mold: 1 });
  const banners = (d.banners || [])
    .map(b => {
      const m = String(b?.payload || '').match(/id=(\d+)/);
      return {
        banner_id: b?.banner_id,
        description: cleanCinemaText(b?.description),
        image_url: String(b?.image_url || '').trim(),
        vod_id: m ? Number(m[1]) : 0
      };
    })
    .filter(b => b.vod_id > 0 && b.image_url);

  const sections = (d.sections || [])
    .map(s => {
      const meta = s?.section || {};
      const rule = parseSectionRule(meta.value);
      const items = (s?.items || []).map(normalizeVodItem).filter(x => x && x.vod_id);
      return {
        title: cleanCinemaText(s?.title || meta.label),
        typeId: rule.typeId,
        area: rule.area,
        items
      };
    })
    .filter(s => s.items.length > 0);

  const out = { banners, sections };
  writeCache(key, out);
  return out;
}

export async function fetchCategoryList({ typeId = 2, area = '', year = '', order = 'time', typeName = '', page = 1, pageSize = 21 } = {}) {
  const key = `cat:${getCinemaBaseUrl()}:${typeId}:${area}:${year}:${order}:${typeName}:${page}`;
  const cached = readCache(key);
  if (cached) return cached;
  const d = await apiGet('/v1/vod/lists', {
    type_id: typeId,
    area,
    year,
    order,
    type_name: typeName,
    page,
    pageSize
  });
  const items = (d?.data || []).map(normalizeVodItem).filter(x => x && x.vod_id);
  const out = { typeId, page, total: Number(d?.total || items.length), items };
  writeCache(key, out);
  return out;
}

export async function fetchRankingGroups() {
  const key = `rank_groups:${getCinemaBaseUrl()}`;
  const cached = readCache(key);
  if (cached) return cached;
  const list = await apiGet('/v1/vod/ranking');
  const groups = (Array.isArray(list) ? list : [])
    .map(g => ({ id: Number(g?.id || 0), title: cleanCinemaText(g?.title) }))
    .filter(g => g.id > 0 && g.title);
  // Put 豆瓣TOP250 first or second for immediate delight!
  groups.sort((a, b) => (a.title.includes('豆瓣') ? -1 : (b.title.includes('豆瓣') ? 1 : 0)));
  writeCache(key, groups);
  return groups;
}

export async function fetchRankingList(rankingId, page = 1) {
  const key = `rank:${getCinemaBaseUrl()}:${rankingId}:${page}`;
  const cached = readCache(key);
  if (cached) return cached;
  const d = await apiGet('/v1/vod/rankingLists', { id: rankingId, page });
  const items = (d?.data || []).map(normalizeVodItem).filter(x => x && x.vod_id);
  const out = { rankingId, page, total: Number(d?.total || items.length), items };
  writeCache(key, out);
  return out;
}

export async function searchCinema(keyword, page = 1, pageSize = 21) {
  const kw = String(keyword || '').trim();
  if (!kw) return { keyword: '', page: 1, total: 0, items: [] };
  const d = await apiGet('/v1/search/lists', { wd: kw, page, pageSize });
  const items = (d?.data || []).map(normalizeVodItem).filter(x => x && x.vod_id);
  const low = kw.toLowerCase();
  // Exact match first, then substring match, then fuzzy matches
  items.sort((a, b) => {
    const an = a.name.toLowerCase();
    const bn = b.name.toLowerCase();
    const sa = an === low ? 0 : (an.includes(low) ? 1 : 2);
    const sb = bn === low ? 0 : (bn.includes(low) ? 1 : 2);
    return sa - sb;
  });
  return { keyword: kw, page, total: Number(d?.total || items.length), items };
}

export async function fetchVodDetail(vodId, force = false) {
  const id = Number(vodId);
  const key = `detail:${getCinemaBaseUrl()}:${id}`;
  if (!force) {
    const cached = readCache(key);
    if (cached) return cached;
  }
  const d = await apiGet('/v1/vod/getVod', { id });
  const out = normalizeVodDetail(d);
  writeCache(key, out);
  return out;
}

export async function fetchRelatedVods(vodId, typeId) {
  try {
    const d = await apiGet('/v1/vod/getRelVodLists', { id: vodId, type: typeId || 2 }, 8000);
    const raw = [...(d?.like || []), ...(d?.rel || [])];
    const seen = new Set([Number(vodId)]);
    const out = [];
    for (const r of raw) {
      const it = normalizeVodItem(r);
      if (it && it.vod_id && !seen.has(it.vod_id)) {
        seen.add(it.vod_id);
        out.push(it);
      }
    }
    return out.slice(0, 12);
  } catch {
    return [];
  }
}

export async function fetchEpisodeBarrage(vodId, epIndex = 0, lineKey = 'ffm3u8') {
  try {
    const d = await apiGet('/v3/barrage/get', {
      vod_id: vodId,
      vod_url: Number(epIndex) + 1,
      from: lineKey || 'ffm3u8'
    }, 6500);
    const items = Array.isArray(d?.items) ? d.items : [];
    const parsed = [];
    for (const row of items) {
      if (!Array.isArray(row) || row.length < 5) continue;
      const text = cleanCinemaText(row[4]);
      if (!text || text.length > 60 || BARRAGE_AD_RE.test(text)) continue;
      const timeSec = Math.max(0, Number(row[3] || 0));
      let color = String(row[1] || '#ffffff').trim();
      // Normalize 8-char hex (#ffffffff or #ff50e3c2) -> standard 6-char hex
      if (/^#[0-9a-f]{8}$/i.test(color)) color = '#' + color.slice(3);
      if (!/^#[0-9a-f]{3,6}$/i.test(color)) color = '#ffffff';
      parsed.push({ id: row[0], time: timeSec, color, text });
    }
    parsed.sort((a, b) => a.time - b.time);
    return parsed;
  } catch {
    return [];
  }
}

/**
 * Resolves a real playable stream URL for an episode:
 * - Strictly prefers direct m3u8 lines (ffm3u8 / lzm3u8)
 * - Detects & rejects the server's `up1.mp4` "version too old" placeholder trap!
 * - Builds automatic backup failover list so hls.js can switch CDN lines seamlessly on error!
 */
export async function resolvePlayableEpisode(detail, epIndex = 0, preferredLineKey = '') {
  const allLines = (detail?.lines || []).filter(l => l.state && l.episode_count > 0);
  if (!allLines.length) {
    throw new Error('该影片暂无可用播放线路');
  }

  // Order candidate lines: preferred line first (if valid), then direct lines, then cloud lines
  const ordered = [];
  if (preferredLineKey) {
    const pref = allLines.find(l => l.key === preferredLineKey);
    if (pref) ordered.push(pref);
  }
  for (const l of allLines) {
    if (!ordered.includes(l)) ordered.push(l);
  }

  let fallbackNotice = '';
  for (const line of ordered) {
    const safeIdx = Math.max(0, Math.min(line.episodes.length - 1, Number(epIndex || 0)));
    const ep = line.episodes[safeIdx];
    if (!ep || !ep.raw_url) continue;

    // 1. Direct stream line (ffm3u8 / lzm3u8) -> instant play, zero cloud proxy needed!
    if (!line.need_parse && /^https?:\/\//i.test(ep.raw_url) && !isPlaceholderUrl(ep.raw_url)) {
      const backups = allLines
        .filter(b => b.key !== line.key && !b.need_parse && b.episodes[safeIdx]?.raw_url && !isPlaceholderUrl(b.episodes[safeIdx].raw_url))
        .map(b => ({
          lineKey: b.key,
          lineLabel: b.label_show,
          playUrl: b.episodes[safeIdx].raw_url,
          episodeIndex: safeIdx,
          episodeName: b.episodes[safeIdx].name
        }));
      return {
        playUrl: ep.raw_url,
        format: ep.raw_url.includes('.m3u8') ? 'm3u8' : 'video',
        lineKey: line.key,
        lineLabel: line.label_show,
        episodeIndex: safeIdx,
        episodeName: ep.name,
        method: 'direct',
        fallbackNotice,
        backups
      };
    }

    // 2. Cloud-parse line -> try /v1/parsing/proxy and STRICTLY reject up1.mp4 placeholders!
    for (const cfg of line.parse_configs || []) {
      const lbl = cfg?.label || '';
      if (!lbl) continue;
      try {
        const res = await apiPostForm('/v1/parsing/proxy', {
          play_url: ep.raw_url,
          label: lbl,
          key: line.key
        }, 9000);
        const outUrl = String(res?.data?.url || '').trim();
        const innerCode = Number(res?.data?.code ?? res?.code ?? 0);
        if (innerCode === 200 && outUrl && !isPlaceholderUrl(outUrl)) {
          const backups = allLines
            .filter(b => b.key !== line.key && !b.need_parse && b.episodes[safeIdx]?.raw_url && !isPlaceholderUrl(b.episodes[safeIdx].raw_url))
            .map(b => ({
              lineKey: b.key,
              lineLabel: b.label_show,
              playUrl: b.episodes[safeIdx].raw_url,
              episodeIndex: safeIdx,
              episodeName: b.episodes[safeIdx].name
            }));
          return {
            playUrl: outUrl,
            format: outUrl.includes('.m3u8') ? 'm3u8' : 'video',
            lineKey: line.key,
            lineLabel: line.label_show,
            episodeIndex: safeIdx,
            episodeName: ep.name,
            method: 'proxy',
            fallbackNotice,
            backups
          };
        }
        if (isPlaceholderUrl(outUrl) && line.key === preferredLineKey) {
          fallbackNotice = `「${line.label_show}」当前返回占位提示片，已自动切至直连超清线路`;
        }
      } catch {
        if (line.key === preferredLineKey) {
          fallbackNotice = `「${line.label_show}」解析暂不可用，已自动切至直连超清线路`;
        }
      }
    }
  }

  throw new Error('所有线路均暂不可播，请尝试切换其他影片或稍后再试');
}

/**
 * AI Smart Movie Concierge:
 * Uses built-in DeepSeek-V4.1-Flash to recommend tailored titles for user's mood/plot,
 * then LIVE-MATCHES every title against the real playable Cinema API!
 */
export async function askAiCinemaConcierge(promptText) {
  const query = String(promptText || '').trim();
  if (!query) throw new Error('请先描述你想看什么类型的电影或电视剧');

  if (typeof window.__mockCinemaApi?.aiRecommend === 'function') {
    return window.__mockCinemaApi.aiRecommend(query);
  }

  const res = await probeHttp({
    url: DEEPSEEK_ENDPOINT,
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${DEEPSEEK_KEY}`
    },
    body: JSON.stringify({
      model: DEEPSEEK_MODEL,
      temperature: 0.4,
      max_tokens: 450,
      thinking: { type: 'disabled' },
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content: '你是懂影视的私人选片师。根据用户口味推荐5部高口碑、容易在主流华语影视库搜到的真实电影/剧集/动漫。严格输出JSON：{"intro":"20字内温暖开场推荐语","picks":[{"title":"纯中文片名(不要书名号)","reason":"22字内一针见血推荐理由"}]}'
        },
        { role: 'user', content: query }
      ]
    }),
    timeoutMs: 12000
  });

  if (!res?.ok) throw new Error(`AI 选片暂时忙碌 (${res?.error || `HTTP ${res?.status || 0}`})`);
  const root = JSON.parse(res.body || '{}');
  const content = String(root?.choices?.[0]?.message?.content || '').trim();
  const parsed = JSON.parse(content.slice(content.indexOf('{'), content.lastIndexOf('}') + 1));
  const picks = Array.isArray(parsed?.picks) ? parsed.picks.slice(0, 6) : [];
  if (!picks.length) throw new Error('未生成推荐片单，换个描述试试吧');

  // Concurrently live-match each AI-recommended title in the real playable Cinema API!
  const matched = await Promise.all(
    picks.map(async p => {
      const title = cleanCinemaText(p?.title || '').replace(/[《》]/g, '');
      const reason = cleanCinemaText(p?.reason || '');
      if (!title) return null;
      try {
        const sr = await searchCinema(title, 1, 5);
        const hit = sr.items[0] || null;
        return { title, reason, vod: hit };
      } catch {
        return { title, reason, vod: null };
      }
    })
  );

  return {
    intro: cleanCinemaText(parsed?.intro || '为你精选了几部口碑好片：'),
    picks: matched.filter(Boolean)
  };
}
