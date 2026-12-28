import { registerPlugin } from '@capacitor/core';
import { downloadAuthedImageDataUrl, probeHttp } from './net-bridge.js';
import { PLATFORM_LABELS, parseAggregateLink } from './aggregate-parser.js';
import { searchCinema } from './cinema-api.js';
import { ZIMAGE_DEFAULT_KEY, ZIMAGE_DEFAULT_URL } from './sticker-engine.js';

const PhoneAgent = registerPlugin('PhoneAgent');
const MONITOR_STORE_KEY = 'frame_monitor_v1';
const DAYS_KEY = 'frame_days_v1';
const STICKER_CFG_KEY = 'pocket.stickerai.zimage.v1';

function hasNativePhoneAgent() {
  const headers = window.Capacitor?.PluginHeaders;
  return Array.isArray(headers) && headers.some(p => p.name === 'PhoneAgent');
}

export const CHAT_TOOL_META = {
  get_current_time: { label: '获取当前时间', icon: '🕒' },
  web_search: { label: '联网实时搜索', icon: '🌐' },
  fetch_webpage: { label: '读取网页正文', icon: '📄' },
  search_github_ai: { label: '检索 GitHub AI 热榜', icon: '⭐' },
  parse_watermark_free: { label: '全网去水印解析', icon: '🎬' },
  search_cinema: { label: '口袋影院搜片', icon: '🍿' },
  generate_image: { label: 'AI 绘图/表情生图', icon: '🎨' },
  check_service_monitor: { label: '服务监控状态巡检', icon: '📡' },
  manage_countdown: { label: '纪念日与倒计时', icon: '📅' },
  control_phone: { label: '跨应用手机操控', icon: '📱' }
};

export const CHAT_TOOL_SCHEMAS = [
  {
    type: 'function',
    function: {
      name: 'get_current_time',
      description: '获取用户当前精准本地日期、星期、时间与时区。涉及“今天、明天、现在几点、星期几、距离某天还有几天”时优先调用。',
      parameters: { type: 'object', properties: {}, required: [] }
    }
  },
  {
    type: 'function',
    function: {
      name: 'web_search',
      description: '实时联网搜索互联网公开信息（新闻、天气、价格、教程、文档、最新资讯等）。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '搜索关键词，简洁精准' }
        },
        required: ['query']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'fetch_webpage',
      description: '抓取并读取指定 HTTP/HTTPS 网页的正文内容，用于总结文章或查看页面详情。',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: '完整的 http:// 或 https:// 网页链接' }
        },
        required: ['url']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'search_github_ai',
      description: '实时检索 GitHub 热门 AI / 开源项目仓库，返回项目名、Star 数、简介与链接。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '英文或中文检索关键词，例如 agent、deepseek、llm、react' }
        },
        required: ['query']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'parse_watermark_free',
      description: '解析抖音、小红书、快手、B站、微博等短视频或图集分享链接，提取无水印直链与标题作者。',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: '包含分享链接的整段口令或 URL' }
        },
        required: ['url']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'search_cinema',
      description: '在内置「口袋影院」片库中搜索可播放的电影、电视剧、动漫、综艺或短剧，返回可播片单。',
      parameters: {
        type: 'object',
        properties: {
          keyword: { type: 'string', description: '影视剧名、演员或关键词' }
        },
        required: ['keyword']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'generate_image',
      description: '调用内置 AI 绘图引擎生成高清图片或表情包，支持中文或英文画面描述。',
      parameters: {
        type: 'object',
        properties: {
          prompt: { type: 'string', description: '详细的画面描述，主体、风格、构图清晰' },
          size: { type: 'string', description: '分辨率，默认 1024x1024，可选 880x1184（竖）或 1184x880（横）' }
        },
        required: ['prompt']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'check_service_monitor',
      description: '查看用户在本机配置的「模型服务状态监控」和「站点状态监控」最新健康状态、延迟与异常项。',
      parameters: { type: 'object', properties: {}, required: [] }
    }
  },
  {
    type: 'function',
    function: {
      name: 'manage_countdown',
      description: '查看或新增用户的纪念日/倒计时日程（例如春节、考试、生日、还款日）。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['list', 'add'], description: 'list 查看全部倒计时，add 新增一条倒计时' },
          title: { type: 'string', description: '新增倒计时时的标题' },
          date: { type: 'string', description: '目标日期，格式 YYYY-MM-DD' },
          repeat: { type: 'string', enum: ['none', 'yearly', 'monthly'], description: '重复周期，默认 none' }
        },
        required: ['action']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'control_phone',
      description: '在安卓手机上执行真实操控指令（打开任意 App、发微信消息、刷抖音、调音量、截屏、返回桌面等）。仅当用户明确要求操控手机时调用。',
      parameters: {
        type: 'object',
        properties: {
          goal: { type: 'string', description: '完整清晰的中文控机目标，例如：打开微信给Catch发测试消息 / 调小音量 / 打开抖音' }
        },
        required: ['goal']
      }
    }
  }
];

export const FALLBACK_TOOL_PROMPT = [
  '【可用工具协议】当需要实时信息、网页读取、去水印解析、影院搜片、AI生图、查监控、管理倒计时或操控手机时，可输出工具调用块（可输出多个）：',
  '<<<TOOL_CALL>>>{"name":"工具名","arguments":{...}}<<<END_TOOL_CALL>>>',
  '工具清单：get_current_time()、web_search(query)、fetch_webpage(url)、search_github_ai(query)、parse_watermark_free(url)、search_cinema(keyword)、generate_image(prompt,size)、check_service_monitor()、manage_countdown(action,title,date,repeat)、control_phone(goal)。',
  '注意：只有确实需要工具时才输出工具块；拿到工具结果后再用自然简洁的中文总结给用户。'
].join('\n');

export function extractTextToolCalls(rawText) {
  const txt = String(rawText || '');
  const calls = [];
  const re = /<<<TOOL_CALL>>>\s*([\s\S]*?)\s*<<<END_TOOL_CALL>>>/g;
  let m;
  let idx = 0;
  while ((m = re.exec(txt)) !== null) {
    try {
      const obj = JSON.parse(m[1].trim());
      if (obj && typeof obj.name === 'string' && CHAT_TOOL_META[obj.name]) {
        calls.push({
          id: `txt_call_${idx++}_${Date.now().toString(36)}`,
          type: 'function',
          function: {
            name: obj.name,
            arguments: JSON.stringify(obj.arguments && typeof obj.arguments === 'object' ? obj.arguments : {})
          }
        });
      }
    } catch { /* ignore malformed block */ }
  }
  const cleanedText = txt.replace(re, '').trim();
  return { calls, cleanedText };
}

function stripHtml(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function decodeHtmlEntities(s) {
  return String(s || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .trim();
}

function parseDdgHtml(html) {
  const results = [];
  const blockRe = /<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>|class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/div>)?/gi;
  let m;
  while ((m = blockRe.exec(html)) !== null && results.length < 6) {
    let href = decodeHtmlEntities(m[1]);
    const uddg = href.match(/[?&]uddg=([^&]+)/);
    if (uddg) {
      try { href = decodeURIComponent(uddg[1]); } catch { /* ignore */ }
    }
    const title = stripHtml(m[2]);
    const snippet = stripHtml(m[3] || m[4] || '');
    if (title && /^https?:\/\//i.test(href)) {
      results.push({ title, url: href, snippet });
    }
  }
  return results;
}

function decodeBingRedirectUrl(href) {
  const clean = decodeHtmlEntities(href);
  const m = clean.match(/[?&]u=a1([A-Za-z0-9_-]+)/);
  if (m) {
    try {
      const b64 = m[1].replace(/-/g, '+').replace(/_/g, '/');
      const pad = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
      const decoded = atob(pad);
      if (/^https?:\/\//i.test(decoded)) return decoded;
    } catch { /* ignore */ }
  }
  return clean;
}

function parseBingHtml(html) {
  const results = [];
  const liRe = /<li\b[^>]*class="[^"]*\bb_algo\b[^"]*"[^>]*>([\s\S]*?)<\/li>/gi;
  let m;
  while ((m = liRe.exec(html)) !== null && results.length < 6) {
    const block = m[1];
    // Mobile Bing uses <a href="..."><h2>Title</h2></a>; Desktop Bing uses <h2><a href="...">Title</a></h2>
    let linkM = block.match(/<a[^>]+href="([^"]+)"[^>]*>\s*<h2[^>]*>([\s\S]*?)<\/h2>\s*<\/a>/i)
      || block.match(/<h2[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>\s*<\/h2>/i);
    if (!linkM) continue;
    const url = decodeBingRedirectUrl(linkM[1]);
    const title = stripHtml(linkM[2]);
    const capM = block.match(/<div[^>]+class="[^"]*\bb_caption\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
    const pM = (capM ? capM[1] : block).match(/<p[^>]*>([\s\S]*?)<\/p>/i);
    const snippet = stripHtml(pM ? pM[1] : '');
    if (title && /^https?:\/\//i.test(url)) {
      results.push({ title, url, snippet });
    }
  }
  return results;
}

async function runWebSearch(query) {
  const q = String(query || '').trim();
  if (!q) return { ok: false, summary: '搜索词为空', result: { error: 'query is required' } };
  const ua = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';
  // 1. Try Bing CN (reliable in mainland China without proxy!)
  try {
    const bingRes = await probeHttp({
      url: `https://cn.bing.com/search?q=${encodeURIComponent(q)}&count=8`,
      method: 'GET',
      headers: { 'User-Agent': ua, 'Accept-Language': 'zh-CN,zh;q=0.9' },
      timeoutMs: 12000
    });
    if (bingRes?.ok && bingRes.body) {
      const items = parseBingHtml(bingRes.body);
      if (items.length) {
        return {
          ok: true,
          summary: `找到 ${items.length} 条搜索结果`,
          result: { engine: 'bing', query: q, results: items }
        };
      }
    }
  } catch { /* fallback to DDG */ }

  // 2. Fallback: DuckDuckGo HTML
  try {
    const ddgRes = await probeHttp({
      url: `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`,
      method: 'GET',
      headers: { 'User-Agent': ua, 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8' },
      timeoutMs: 12000
    });
    if (ddgRes?.ok && ddgRes.body) {
      const items = parseDdgHtml(ddgRes.body);
      if (items.length) {
        return {
          ok: true,
          summary: `找到 ${items.length} 条搜索结果`,
          result: { engine: 'duckduckgo', query: q, results: items }
        };
      }
    }
  } catch { /* ignore */ }

  return { ok: false, summary: '未获取到联网搜索结果', result: { query: q, results: [], error: '搜索引擎暂不可达或无匹配结果' } };
}

async function runFetchWebpage(rawUrl) {
  let url = String(rawUrl || '').trim();
  if (!url) return { ok: false, summary: '链接为空', result: { error: 'url is required' } };
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  const res = await probeHttp({
    url,
    method: 'GET',
    headers: { 'Accept': 'text/html,application/xhtml+xml,text/plain,application/json;q=0.9' },
    timeoutMs: 15000,
    maxBodyBytes: 512 * 1024
  });
  if (!res?.ok) {
    return { ok: false, summary: `读取失败 (HTTP ${res?.status || 0})`, result: { url, status: res?.status || 0, error: res?.error || '无法读取网页' } };
  }
  const titleM = String(res.body || '').match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleM ? stripHtml(titleM[1]) : url;
  const text = stripHtml(res.body).slice(0, 4200);
  return {
    ok: true,
    summary: `已读取「${title.slice(0, 22)}」(${text.length} 字)`,
    result: { url: res.finalUrl || url, title, content: text }
  };
}

async function runSearchGithubAi(query) {
  const q = String(query || '').trim() || 'ai agent';
  const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&sort=stars&order=desc&per_page=8`;
  const res = await probeHttp({
    url,
    method: 'GET',
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'PocketTools/5.4' },
    timeoutMs: 12000
  });
  if (!res?.ok) return { ok: false, summary: `GitHub 检索失败 (HTTP ${res?.status || 0})`, result: { error: res?.error || `HTTP ${res?.status}` } };
  try {
    const data = JSON.parse(res.body || '{}');
    const items = (data.items || []).slice(0, 8).map(r => ({
      name: r.full_name,
      stars: r.stargazers_count,
      language: r.language || '',
      description: String(r.description || '').slice(0, 140),
      url: r.html_url
    }));
    return {
      ok: true,
      summary: `检索到 ${items.length} 个热门仓库`,
      result: { query: q, items }
    };
  } catch {
    return { ok: false, summary: 'GitHub 数据解析失败', result: { error: 'invalid json' } };
  }
}

async function runParseWatermarkFree(inputUrl) {
  const raw = String(inputUrl || '').trim();
  if (!raw) return { ok: false, summary: '未提供链接', result: { error: 'url is required' } };
  const parsed = await parseAggregateLink(raw, { http: probeHttp, timeoutMs: 25000 });
  if (!parsed?.ok) {
    return { ok: false, summary: parsed?.error || '解析失败', result: { error: parsed?.error || '无法解析该链接' } };
  }
  const site = parsed.site || 'unknown';
  const platformLabel = PLATFORM_LABELS[site] || parsed.platformLabel || site || '媒体';
  const medias = Array.isArray(parsed.medias) ? parsed.medias : [];
  const videos = medias.filter(m => (m.type === 'video' || m.media_type === 'video') && m.url);
  const images = medias.filter(m => (m.type === 'image' || m.media_type === 'image') && m.url);
  const audios = medias.filter(m => (m.type === 'audio' || m.media_type === 'audio') && m.url);

  let bestVideo = parsed.videoUrl || '';
  if (!bestVideo && videos.length) {
    const v = videos[0];
    const variants = Array.isArray(v.variants) ? v.variants : [];
    const defIdx = Math.max(0, variants.findIndex(x => x.is_default));
    bestVideo = variants[defIdx]?.url || v.url || '';
  }
  const imageUrls = images.map(im => im.url).filter(Boolean).slice(0, 9);
  const bestAudio = audios[0]?.url || '';
  const cover = parsed.cover || videos[0]?.preview || images[0]?.preview || imageUrls[0] || '';
  const author = parsed.author_name || parsed.author || '';
  const title = parsed.title || `${platformLabel}作品`;

  if (!bestVideo && !imageUrls.length && !bestAudio) {
    return { ok: false, summary: '未提取到可下载的无水印直链', result: { platform: platformLabel, title, author, error: '未提取到可下载的视频、图片或音频直链' } };
  }
  const mediaKind = bestVideo ? '无水印视频' : (imageUrls.length ? `无水印图集(${imageUrls.length}张)` : '音频');
  return {
    ok: true,
    summary: `已解析 ${platformLabel}${mediaKind}：${title.slice(0, 18)}`,
    result: {
      platform: platformLabel,
      title,
      author,
      mediaType: bestVideo ? 'video' : (imageUrls.length ? 'images' : 'audio'),
      videoUrl: bestVideo,
      audioUrl: bestAudio,
      imageCount: imageUrls.length,
      images: imageUrls.slice(0, 6),
      cover
    },
    card: {
      kind: 'media',
      title,
      subtitle: [platformLabel, author, mediaKind].filter(Boolean).join(' · '),
      cover,
      videoUrl: bestVideo || bestAudio || imageUrls[0] || '',
      imageCount: imageUrls.length
    }
  };
}

async function runSearchCinema(keyword) {
  const kw = String(keyword || '').trim();
  if (!kw) return { ok: false, summary: '搜索词为空', result: { error: 'keyword is required' } };
  const res = await searchCinema(kw, 1, 10);
  const list = Array.isArray(res) ? res : (Array.isArray(res?.items) ? res.items : []);
  if (!list.length) {
    return { ok: true, summary: `未找到「${kw}」相关片源`, result: { keyword: kw, total: 0, items: [] } };
  }
  const top = list.slice(0, 6).map(v => ({
    vod_id: v.vod_id,
    name: v.name,
    remarks: v.remarks || '',
    score: v.score || '',
    year: v.year || '',
    area: v.area || '',
    pic: v.pic || ''
  }));
  return {
    ok: true,
    summary: `口袋影院找到 ${res?.total || list.length} 部相关影片`,
    result: { keyword: kw, total: res?.total || list.length, items: top },
    card: {
      kind: 'cinema',
      keyword: kw,
      items: top.slice(0, 4)
    }
  };
}

async function compressDataUrlForStorage(dataUrl, maxSide = 768, quality = 0.82) {
  if (typeof document === 'undefined' || typeof Image === 'undefined' || !dataUrl || dataUrl.length < 90000) {
    return dataUrl;
  }
  return new Promise(resolve => {
    const img = new Image();
    img.onload = () => {
      try {
        const w = img.naturalWidth || img.width || maxSide;
        const h = img.naturalHeight || img.height || maxSide;
        const scale = Math.min(1, maxSide / Math.max(w, h));
        const cw = Math.max(1, Math.round(w * scale));
        const ch = Math.max(1, Math.round(h * scale));
        const canvas = document.createElement('canvas');
        canvas.width = cw;
        canvas.height = ch;
        canvas.getContext('2d').drawImage(img, 0, 0, cw, ch);
        const out = canvas.toDataURL('image/jpeg', quality);
        resolve(out && out.length < dataUrl.length ? out : dataUrl);
      } catch {
        resolve(dataUrl);
      }
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

async function runGenerateImage(prompt, size = '1024x1024') {
  const p = String(prompt || '').trim();
  if (!p) return { ok: false, summary: '提示词为空', result: { error: 'prompt is required' } };
  let baseUrl = ZIMAGE_DEFAULT_URL;
  let apiKey = ZIMAGE_DEFAULT_KEY;
  try {
    const saved = JSON.parse(localStorage.getItem(STICKER_CFG_KEY) || 'null');
    if (saved?.baseUrl && saved.baseUrl !== 'https://itsupport.tail4d67d4.ts.net') baseUrl = saved.baseUrl.trim();
    if (saved?.customApiKey?.trim()) apiKey = saved.customApiKey.trim();
  } catch { /* ignore */ }
  if (!apiKey) {
    return { ok: false, summary: '未配置生图密钥', result: { error: '请在「AI 表情包」设置中配置绘图密钥' } };
  }
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const endpoint = cleanBase + '/v1/images/generations';
  const res = await probeHttp({
    url: endpoint,
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ prompt: p, resolution: size || '1024x1024' }),
    timeoutMs: 180000
  });
  if (!res?.ok) {
    return { ok: false, summary: `生图失败 (HTTP ${res?.status || 0})`, result: { error: res?.error || `HTTP ${res?.status}` } };
  }
  try {
    const data = JSON.parse(res.body || '{}');
    const item = data?.data?.[0] || data?.images?.[0] || {};
    let dataUrl = '';
    const rawImgUrl = item.url || item.url_png || '';
    if (item.b64_json) {
      dataUrl = `data:image/png;base64,${item.b64_json}`;
    } else if (rawImgUrl) {
      const imgUrl = /^https?:\/\//i.test(rawImgUrl) ? rawImgUrl : (cleanBase + (rawImgUrl.startsWith('/') ? '' : '/') + rawImgUrl);
      const dl = await downloadAuthedImageDataUrl({ url: imgUrl, headers: { Authorization: `Bearer ${apiKey}` }, timeoutMs: 90000 });
      if (dl?.ok && dl.dataUrl) dataUrl = dl.dataUrl;
    }
    if (!dataUrl) return { ok: false, summary: '未获取到生成图片', result: { error: '生图接口未返回有效图片数据' } };
    const compactDataUrl = await compressDataUrlForStorage(dataUrl, 768, 0.82);
    return {
      ok: true,
      summary: '图片已生成',
      result: { ok: true, prompt: p, resolution: size || '1024x1024', note: '图片已直接渲染在对话卡片中展示给用户' },
      card: { kind: 'image', prompt: p, dataUrl: compactDataUrl }
    };
  } catch {
    return { ok: false, summary: '生图响应解析失败', result: { error: 'invalid image response' } };
  }
}

function runCheckServiceMonitor() {
  try {
    const store = JSON.parse(localStorage.getItem(MONITOR_STORE_KEY) || '{}');
    const services = Array.isArray(store.services) ? store.services : [];
    if (!services.length) {
      return { ok: true, summary: '暂未添加任何监控项', result: { total: 0, items: [] } };
    }
    const items = services.map(s => {
      const last = Array.isArray(s.history) && s.history.length ? s.history[s.history.length - 1] : null;
      return {
        name: s.name || s.url,
        kind: s.kind === 'ai' ? '模型监控' : '站点监控',
        enabled: s.enabled !== false,
        ok: last ? Boolean(last.ok) : null,
        status: last?.status || 0,
        latencyMs: last?.latencyMs || 0,
        note: last?.note || '尚未检测'
      };
    });
    const okCount = items.filter(i => i.ok === true).length;
    const errCount = items.filter(i => i.ok === false).length;
    return {
      ok: true,
      summary: `共 ${items.length} 项：${okCount} 正常 / ${errCount} 异常`,
      result: { total: items.length, okCount, errCount, items }
    };
  } catch {
    return { ok: false, summary: '读取监控数据失败', result: { error: 'storage read failed' } };
  }
}

function runManageCountdown(args) {
  const action = args?.action === 'add' ? 'add' : 'list';
  let list = [];
  try {
    const saved = JSON.parse(localStorage.getItem(DAYS_KEY) || '[]');
    if (Array.isArray(saved)) list = saved;
  } catch { /* ignore */ }
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  if (action === 'add') {
    const title = String(args?.title || '').trim();
    const date = String(args?.date || '').trim();
    if (!title || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return { ok: false, summary: '标题或日期格式无效', result: { error: '需要 title 和 YYYY-MM-DD 格式的 date' } };
    }
    const repeat = ['none', 'yearly', 'monthly'].includes(args?.repeat) ? args.repeat : 'none';
    const item = { id: 'day_' + Date.now().toString(36), title, date, repeat, category: '日程' };
    list.unshift(item);
    try { localStorage.setItem(DAYS_KEY, JSON.stringify(list)); } catch { /* ignore */ }
    return {
      ok: true,
      summary: `已新增倒计时「${title}」(${date})`,
      result: { added: item, total: list.length }
    };
  }

  const enriched = list.map(item => {
    const [y, m, d] = String(item.date || '').split('-').map(Number);
    const target = y && m && d ? new Date(y, m - 1, d) : null;
    const diffDays = target ? Math.round((target.getTime() - today.getTime()) / 86400000) : null;
    return { title: item.title, date: item.date, repeat: item.repeat || 'none', diffDays };
  });
  return {
    ok: true,
    summary: `共 ${enriched.length} 条倒计时`,
    result: { total: enriched.length, items: enriched }
  };
}

async function runControlPhone(goal) {
  const g = String(goal || '').trim();
  if (!g) return { ok: false, summary: '控机指令为空', result: { error: 'goal is required' } };
  if (typeof window.__mockPhoneAgent?.runNativeGoal === 'function') {
    await window.__mockPhoneAgent.runNativeGoal({ goal: g });
    return { ok: true, summary: `已下发控机：「${g}」`, result: { ok: true, goal: g } };
  }
  if (!hasNativePhoneAgent()) {
    return { ok: false, summary: '仅安卓真机支持操控手机', result: { error: '当前为网页预览环境，无法执行安卓控机' } };
  }
  const st = await PhoneAgent.getStatus().catch(() => ({ accessibilityEnabled: false }));
  if (!st?.accessibilityEnabled) {
    // Allow app launch / volume without Accessibility!
    const openM = g.match(/^(?:帮我|请)?(?:打开|启动|去)\s*([^\s，,。]{1,12})$/);
    if (openM) {
      const r = await PhoneAgent.performAction({ action: 'launch', app: openM[1] }).catch(() => ({ ok: false }));
      if (r?.ok) return { ok: true, summary: `已打开「${openM[1]}」`, result: { ok: true, launched: r.detail || openM[1] } };
    }
    if (/调大音量|音量大|大声/.test(g)) {
      await PhoneAgent.performAction({ action: 'volume_up' }).catch(() => {});
      return { ok: true, summary: '已调大音量', result: { ok: true } };
    }
    if (/调小音量|音量小|小声/.test(g)) {
      await PhoneAgent.performAction({ action: 'volume_down' }).catch(() => {});
      return { ok: true, summary: '已调小音量', result: { ok: true } };
    }
    if (/静音/.test(g)) {
      await PhoneAgent.performAction({ action: 'volume_mute' }).catch(() => {});
      return { ok: true, summary: '已静音', result: { ok: true } };
    }
    return { ok: false, summary: '无障碍服务未开启', result: { error: '请先点底部语音球开启「口袋妖怪 · 语音控机助手」无障碍权限后再执行跨应用操控' } };
  }
  await PhoneAgent.runNativeGoal({ goal: g });
  return {
    ok: true,
    summary: `已启动原生控机执行：「${g.slice(0, 20)}」`,
    result: { ok: true, goal: g, note: '原生控机引擎已在顶部悬浮胶囊中开始执行该指令' }
  };
}

export async function executeChatTool(name, rawArgs) {
  let args = {};
  if (rawArgs && typeof rawArgs === 'object') {
    args = rawArgs;
  } else if (typeof rawArgs === 'string' && rawArgs.trim()) {
    try { args = JSON.parse(rawArgs); } catch { args = {}; }
  }
  if (typeof window.__mockChatTool === 'function') {
    return window.__mockChatTool(name, args);
  }
  try {
    switch (name) {
      case 'get_current_time': {
        const now = new Date();
        const weekdays = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
        const pad = n => String(n).padStart(2, '0');
        const formatted = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())} ${weekdays[now.getDay()]}`;
        return {
          ok: true,
          summary: formatted,
          result: { formatted, iso: now.toISOString(), weekday: weekdays[now.getDay()], timestamp: now.getTime() }
        };
      }
      case 'web_search': return await runWebSearch(args.query);
      case 'fetch_webpage': return await runFetchWebpage(args.url);
      case 'search_github_ai': return await runSearchGithubAi(args.query);
      case 'parse_watermark_free': return await runParseWatermarkFree(args.url);
      case 'search_cinema': return await runSearchCinema(args.keyword);
      case 'generate_image': return await runGenerateImage(args.prompt, args.size);
      case 'check_service_monitor': return runCheckServiceMonitor();
      case 'manage_countdown': return runManageCountdown(args);
      case 'control_phone': return await runControlPhone(args.goal);
      default:
        return { ok: false, summary: `未知工具：${name}`, result: { error: `Unknown tool: ${name}` } };
    }
  } catch (err) {
    return {
      ok: false,
      summary: `工具执行出错：${err?.message || '未知错误'}`,
      result: { error: String(err?.message || err || 'tool error') }
    };
  }
}
