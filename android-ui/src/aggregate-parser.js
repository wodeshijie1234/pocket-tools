/**
 * 全平台聚合解析引擎（完整移植自 parse_aggregate.py）
 * - 平台识别：21+ 平台（抖音/小红书/快手/B站/微博/绿洲/TikTok/Twitter/YouTube/Instagram/Facebook/Vimeo/Tumblr/网易云/微视/美拍/映客/梨视频/最右/陌陌/秒拍）
 * - Twitter / X：api.fxtwitter.com，失败回退 iiilab
 * - Bilibili：b23.tv 短链解析 + /x/web-interface/view + /x/player/playurl，失败回退 iiilab
 * - 通用兜底：POST https://webapi.iiilab.com/api/web/extract (G-Footer MD5)
 */

const IIILAB_API = 'https://webapi.iiilab.com/api/web/extract';
const IIILAB_SECRET = 'JSnHKQfP1IlzIQzs';
const TWITTER_API = 'https://api.fxtwitter.com';
const BILI_VIEW_API = 'https://api.bilibili.com/x/web-interface/view';
const BILI_PLAY_API = 'https://api.bilibili.com/x/player/playurl';
const UA_WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const BILI_REFERER = 'https://www.bilibili.com/';

const TRAILING_PUNCT_RE = /[，。,.!！?？;；、）】》」』”’]+$/;

const IIILAB_ERROR_TEXT = {
  content_deleted: '这条内容已被删除，或上游服务端抓取不到（Twitter 通常需要登录态）',
  ShowSponsorAds: '上游接口触发按 IP 限流（ShowSponsorAds），请稍后重试'
};

export const PLATFORM_LABELS = {
  douyin: '抖音',
  xiaohongshu: '小红书',
  kuaishou: '快手',
  bilibili: 'B站',
  weibo: '微博',
  oasis: '绿洲',
  twitter: 'X / Twitter',
  tiktok: 'TikTok',
  youtube: 'YouTube',
  instagram: 'Instagram',
  facebook: 'Facebook',
  vimeo: 'Vimeo',
  tumblr: 'Tumblr',
  netease: '网易云音乐',
  weishi: '微视',
  meipai: '美拍',
  miaopai: '秒拍',
  inke: '映客',
  pearvideo: '梨视频',
  zuiyou: '最右',
  momo: '陌陌',
  unknown: '通用链接'
};

export const SUPPORTED_BADGES = [
  '抖音', '小红书', '快手', 'B站', '微博', 'TikTok', 'X / Twitter', 'YouTube', 'Instagram', '网易云', '更多…'
];

// ---------------------------------------------------------------------------
// Pure JS RFC 1321 MD5 (UTF-8 safe)
// ---------------------------------------------------------------------------
export function md5Hex(input) {
  const bytes = new TextEncoder().encode(String(input ?? ''));
  const len = bytes.length;
  const paddedLen = (((len + 8) >> 6) + 1) << 6;
  const buf = new Uint8Array(paddedLen);
  buf.set(bytes);
  buf[len] = 0x80;
  const view = new DataView(buf.buffer);
  const bitLen = len * 8;
  view.setUint32(paddedLen - 8, bitLen >>> 0, true);
  view.setUint32(paddedLen - 4, Math.floor(bitLen / 0x100000000) >>> 0, true);

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;

  const s = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21
  ];
  const K = new Uint32Array(64);
  for (let i = 0; i < 64; i++) {
    K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0;
  }

  for (let offset = 0; offset < paddedLen; offset += 64) {
    const M = new Uint32Array(16);
    for (let j = 0; j < 16; j++) M[j] = view.getUint32(offset + j * 4, true);

    let A = a0, B = b0, C = c0, D = d0;
    for (let i = 0; i < 64; i++) {
      let F, g;
      if (i < 16) { F = (B & C) | (~B & D); g = i; }
      else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16; }
      else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16; }
      else { F = C ^ (B | ~D); g = (7 * i) % 16; }
      F = (F + A + K[i] + M[g]) >>> 0;
      A = D;
      D = C;
      C = B;
      const rot = ((F << s[i]) | (F >>> (32 - s[i]))) >>> 0;
      B = (B + rot) >>> 0;
    }
    a0 = (a0 + A) >>> 0;
    b0 = (b0 + B) >>> 0;
    c0 = (c0 + C) >>> 0;
    d0 = (d0 + D) >>> 0;
  }

  const out = new Uint8Array(16);
  const ov = new DataView(out.buffer);
  ov.setUint32(0, a0, true);
  ov.setUint32(4, b0, true);
  ov.setUint32(8, c0, true);
  ov.setUint32(12, d0, true);
  return Array.from(out, b => b.toString(16).padStart(2, '0')).join('');
}

export function buildIiilabFooter(url, site, timestampMs) {
  return md5Hex(`${url}${site}${timestampMs}${IIILAB_SECRET}`);
}

export function extractUrl(text) {
  if (!text || typeof text !== 'string') throw new Error('输入为空，无法提取链接');
  const trimmed = text.trim();
  const m = trimmed.match(/https?:\/\/[^\s<>"']+/i);
  if (m) return m[0].replace(TRAILING_PUNCT_RE, '');
  const bare = trimmed.match(/(?<![\w.-])((?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}(?:\/[^\s<>"']*)?)/);
  if (bare) return ('https://' + bare[1]).replace(TRAILING_PUNCT_RE, '');
  throw new Error('未在输入中找到链接（需要 http:// 或 https:// 地址）');
}

function hostEndsWith(host, suffix) {
  return host === suffix || host.endsWith('.' + suffix);
}

export function detectPlatform(url) {
  let host = '';
  try {
    host = (new URL(url).hostname || '').toLowerCase().replace(/^\.+|\.+$/g, '');
  } catch {
    return 'unknown';
  }
  if (!host) return 'unknown';
  if (hostEndsWith(host, 'x.com') || hostEndsWith(host, 'twitter.com')) return 'twitter';
  if (host.startsWith('oasis.weibo.')) return 'oasis';
  if (host.endsWith('weibo.com') || host.endsWith('weibo.cn')) return 'weibo';
  if (hostEndsWith(host, 'miaopai.com')) return 'miaopai';
  if (hostEndsWith(host, 'bilibili.com') || hostEndsWith(host, 'b23.tv')) return 'bilibili';
  if (hostEndsWith(host, 'douyin.com') || hostEndsWith(host, 'iesdouyin.com')) return 'douyin';
  if (hostEndsWith(host, 'kuaishou.com') || hostEndsWith(host, 'chenzhongtech.com')) return 'kuaishou';
  if (hostEndsWith(host, 'xiaohongshu.com') || hostEndsWith(host, 'xhslink.com')) return 'xiaohongshu';
  if (hostEndsWith(host, 'instagram.com')) return 'instagram';
  if (hostEndsWith(host, 'youtube.com') || hostEndsWith(host, 'youtu.be')) return 'youtube';
  if (hostEndsWith(host, 'tiktok.com')) return 'tiktok';
  if (hostEndsWith(host, 'facebook.com') || hostEndsWith(host, 'fb.watch')) return 'facebook';
  if (hostEndsWith(host, 'vimeo.com')) return 'vimeo';
  if (hostEndsWith(host, 'tumblr.com')) return 'tumblr';
  if (hostEndsWith(host, 'music.163.com')) return 'netease';
  if (hostEndsWith(host, 'weishi.qq.com') || hostEndsWith(host, 'isee.weishi.qq.com')) return 'weishi';
  if (hostEndsWith(host, 'meipai.com')) return 'meipai';
  if (hostEndsWith(host, 'inke.cn')) return 'inke';
  if (hostEndsWith(host, 'pearvideo.com')) return 'pearvideo';
  if (hostEndsWith(host, 'izuiyou.com')) return 'zuiyou';
  if (hostEndsWith(host, 'immomo.com')) return 'momo';
  return 'unknown';
}

export function proxyImage(url) {
  const s = String(url || '').trim();
  if (!s) return '';
  if (s.includes('pbs.twimg.com/')) {
    const inner = s.replace(/^https?:\/\//i, '');
    return 'https://images.weserv.nl/?url=' + inner;
  }
  return s;
}

function asText(v) {
  return v == null ? '' : String(v).trim();
}

function asFloat(v, def = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : def;
}

function asInt(v, def = 0) {
  const n = parseInt(String(v ?? ''), 10);
  return Number.isFinite(n) ? n : def;
}

function headerGet(headers, name) {
  if (!headers || typeof headers !== 'object') return '';
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) return asText(v);
  }
  return '';
}

function dedupeMedias(medias) {
  const seen = new Set();
  return medias.filter(m => {
    const key = `${m.type}|${m.url}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function parseJsonResponse(res, label) {
  if (!res?.ok) {
    const snippet = asText(res?.body).replace(/\s+/g, ' ').slice(0, 180);
    throw new Error(`${label} HTTP ${res?.status || 0}${snippet ? `: ${snippet}` : (res?.error ? `: ${res.error}` : '')}`);
  }
  try {
    return JSON.parse(res.body || '{}');
  } catch (e) {
    throw new Error(`${label} 响应不是合法 JSON: ${e.message}`);
  }
}

function extractTwitterVariants(item) {
  const out = [];
  const seen = new Set();
  if (!Array.isArray(item?.variants)) return out;
  for (const v of item.variants) {
    if (!v || typeof v !== 'object') continue;
    const url = asText(v.url);
    if (!url || !url.toLowerCase().includes('.mp4') || seen.has(url)) continue;
    const bitrate = asInt(v.bitrate, 0);
    out.push({
      label: bitrate > 0 ? `${Math.floor(bitrate / 1000)}k` : '其他',
      quality: bitrate > 0 ? bitrate : null,
      url,
      video_url: url,
      audio_url: '',
      bitrate
    });
    seen.add(url);
  }
  return out;
}

async function parseTwitter(url, http, timeoutMs) {
  const m = url.match(/(?:x|twitter)\.com\/([^/?#]+)\/status(?:es)?\/(\d+)/i);
  if (!m) throw new Error('链接中未匹配到 Twitter/X 的单条推文地址（/status/<数字>）');
  const [, user, tweetId] = m;
  const res = await http({
    url: `${TWITTER_API}/${user}/status/${tweetId}`,
    method: 'GET',
    headers: { Accept: 'application/json', 'User-Agent': UA_WINDOWS },
    timeoutMs
  });
  const data = parseJsonResponse(res, 'fxtwitter');
  const tweet = data?.tweet;
  if (!tweet || typeof tweet !== 'object') throw new Error('fxtwitter 响应缺少 tweet');

  const mediaObj = (tweet.media && typeof tweet.media === 'object') ? tweet.media : {};
  let medias = [];

  if (Array.isArray(mediaObj.videos)) {
    for (const item of mediaObj.videos) {
      if (!item || typeof item !== 'object') continue;
      const variants = extractTwitterVariants(item);
      const rawUrl = asText(item.url) || variants[0]?.url || '';
      if (!rawUrl) continue;
      medias.push({
        type: 'video',
        url: rawUrl,
        preview: proxyImage(asText(item.thumbnail_url)),
        duration: asFloat(item.duration, 0),
        variants,
        referer: '',
        ua: UA_WINDOWS,
        headers: {}
      });
    }
  }
  if (Array.isArray(mediaObj.photos)) {
    for (const item of mediaObj.photos) {
      const rawUrl = asText(item?.url);
      if (!rawUrl) continue;
      const proxied = proxyImage(rawUrl);
      medias.push({ type: 'image', url: proxied, preview: proxied, duration: 0, variants: [], referer: '', ua: '', headers: {} });
    }
  }
  if (!medias.length && Array.isArray(tweet.all)) {
    for (const item of tweet.all) {
      const rawUrl = asText(item?.url);
      if (!rawUrl) continue;
      if (asText(item.type).toLowerCase() === 'photo') {
        const proxied = proxyImage(rawUrl);
        medias.push({ type: 'image', url: proxied, preview: proxied, duration: 0, variants: [], referer: '', ua: '', headers: {} });
      } else {
        medias.push({
          type: 'video',
          url: rawUrl,
          preview: proxyImage(asText(item.thumbnail_url)),
          duration: asFloat(item.duration, 0),
          variants: extractTwitterVariants(item),
          referer: '',
          ua: UA_WINDOWS,
          headers: {}
        });
      }
    }
  }

  medias = dedupeMedias(medias);
  if (!medias.length) throw new Error('fxtwitter 响应中没有可用媒体');

  const title = asText(tweet.text);
  const author = (tweet.author && typeof tweet.author === 'object') ? tweet.author : {};
  return {
    ok: true,
    site: 'twitter',
    provider: 'fxtwitter',
    input_url: url,
    post_id: tweetId,
    title,
    author_name: asText(author.name || author.display_name || author.screen_name || author.username),
    post_url: asText(tweet.url) || url,
    duration: medias.find(x => x.type === 'video')?.duration || 0,
    cover: medias[0]?.preview || '',
    medias
  };
}

async function resolveB23(url, http, timeoutMs) {
  let host = '';
  try { host = new URL(url).hostname.toLowerCase(); } catch { return url; }
  if (!hostEndsWith(host, 'b23.tv')) return url;
  const res = await http({
    url,
    method: 'GET',
    headers: { 'User-Agent': UA_WINDOWS, Referer: BILI_REFERER },
    timeoutMs,
    followRedirects: false
  });
  const loc = headerGet(res?.headers, 'location');
  if (loc) {
    try { return new URL(loc, url).toString(); } catch { return loc; }
  }
  if (res?.finalUrl && res.finalUrl !== url) return res.finalUrl;
  return url;
}

async function parseBilibili(url, http, timeoutMs) {
  const effectiveUrl = await resolveB23(url, http, timeoutMs);
  const bvid = effectiveUrl.match(/(BV[0-9A-Za-z]{10})/)?.[1] || '';
  const aid = bvid ? '' : (effectiveUrl.match(/\/av(\d+)/i)?.[1] || '');
  if (!bvid && !aid) throw new Error('链接中未找到 BV 号或 av 号');

  const headers = { 'User-Agent': UA_WINDOWS, Referer: BILI_REFERER };
  const query = bvid ? `bvid=${bvid}` : `aid=${aid}`;

  const viewRes = await http({ url: `${BILI_VIEW_API}?${query}`, method: 'GET', headers, timeoutMs });
  const viewPayload = parseJsonResponse(viewRes, 'bilibili view');
  if (viewPayload?.code !== 0 || !viewPayload?.data) {
    throw new Error(`bilibili view 返回 code=${viewPayload?.code} ${viewPayload?.message || ''}`);
  }
  const view = viewPayload.data;
  const pageParam = Number(effectiveUrl.match(/[?&]p=(\d+)/i)?.[1] || 1);
  let cid = asInt(view.cid, 0);
  if (pageParam > 1 && Array.isArray(view.pages)) {
    const targetPage = view.pages.find(pg => Number(pg?.page) === pageParam) || view.pages[pageParam - 1];
    if (targetPage && asInt(targetPage.cid, 0) > 0) {
      cid = asInt(targetPage.cid, 0);
    }
  }
  if (cid <= 0) throw new Error('bilibili view 未返回有效 cid');

  const playRes = await http({
    url: `${BILI_PLAY_API}?${query}&cid=${cid}&qn=64&fnval=1&fourk=0`,
    method: 'GET',
    headers,
    timeoutMs
  });
  const playPayload = parseJsonResponse(playRes, 'bilibili playurl');
  if (playPayload?.code !== 0 || !playPayload?.data) {
    throw new Error(`bilibili playurl 返回 code=${playPayload?.code} ${playPayload?.message || ''}`);
  }
  const videoUrl = asText(playPayload.data?.durl?.[0]?.url);
  if (!videoUrl) throw new Error('bilibili playurl 未返回 durl[0].url');

  const title = asText(view.title);
  const pic = proxyImage(asText(view.pic));
  const duration = asFloat(view.duration, 0);
  return {
    ok: true,
    site: 'bilibili',
    provider: 'bilibili',
    input_url: url,
    post_id: bvid || `av${aid}`,
    title,
    author_name: asText(view.owner?.name),
    post_url: /\/(video|bangumi)\//.test(effectiveUrl) ? effectiveUrl : `https://www.bilibili.com/video/${bvid || 'av' + aid}`,
    duration,
    cover: pic,
    medias: [{
      type: 'video',
      url: videoUrl,
      preview: pic,
      duration,
      variants: [],
      referer: BILI_REFERER,
      ua: UA_WINDOWS,
      headers: { Referer: BILI_REFERER, 'User-Agent': UA_WINDOWS }
    }]
  };
}

async function parseIiilab(url, site, http, timeoutMs) {
  const timestampMs = Date.now();
  const headers = {
    'Content-Type': 'application/json',
    'G-Timestamp': String(timestampMs),
    'G-Footer': buildIiilabFooter(url, site, timestampMs),
    Origin: 'https://twitter.iiilab.com',
    Referer: 'https://twitter.iiilab.com/'
  };
  const res = await http({
    url: IIILAB_API,
    method: 'POST',
    headers,
    body: JSON.stringify({ url, site }),
    timeoutMs
  });
  const data = parseJsonResponse(res, 'iiilab');
  const mediasRaw = data?.medias;
  if (!Array.isArray(mediasRaw) || !mediasRaw.length) {
    const rawMsg = asText(data?.message);
    const mapped = IIILAB_ERROR_TEXT[rawMsg];
    throw new Error(mapped ? `${mapped}（原始错误: ${rawMsg}）` : (rawMsg || 'iiilab 返回里没有可用媒体'));
  }

  const medias = [];
  for (const item of mediasRaw) {
    if (!item || typeof item !== 'object') continue;
    const resourceUrl = asText(item.resource_url);
    if (!resourceUrl) continue;
    const proxyUrl = asText(item.resource_proxy_url);
    const mediaUrl = resourceUrl || proxyUrl;
    const altUrl = (proxyUrl && proxyUrl !== mediaUrl) ? proxyUrl : '';
    const previewUrl =
      asText(item.preview_proxy_url) ||
      asText(item.preview_url) ||
      proxyUrl ||
      resourceUrl;

    const variants = [];
    const seen = new Set();
    if (Array.isArray(item.variants)) {
      for (const v of item.variants) {
        if (!v || typeof v !== 'object') continue;
        const vUrl = asText(v.video_url);
        if (!vUrl || seen.has(vUrl)) continue;
        seen.add(vUrl);
        variants.push({
          label: asText(v.quality_label || v.label || v.quality) || '其他',
          quality: v.quality ?? null,
          url: vUrl,
          video_url: vUrl,
          audio_url: asText(v.audio_url),
          codec: v.video_codec ?? null,
          fps: v.fps ?? null,
          filesize: v.video_filesize ?? null,
          is_default: Boolean(v.is_default),
          ext: v.video_ext ?? null
        });
      }
    }

    let mediaType = asText(item.media_type).toLowerCase();
    if (!mediaType) mediaType = variants.length ? 'video' : 'audio';
    const mediaHeaders = (item.headers && typeof item.headers === 'object') ? item.headers : {};
    medias.push({
      type: mediaType,
      url: mediaUrl,
      altUrl,
      preview: previewUrl,
      duration: asFloat(item.duration, 0),
      variants,
      referer: headerGet(mediaHeaders, 'Referer'),
      ua: headerGet(mediaHeaders, 'User-Agent'),
      headers: mediaHeaders
    });
  }

  if (!medias.length) throw new Error('iiilab 返回的 medias 中没有可用资源');
  const title = asText(data.text);
  const author = (data.author && typeof data.author === 'object') ? data.author : {};
  const firstVideo = medias.find(m => m.type === 'video');
  return {
    ok: true,
    site: asText(data.site) || site,
    provider: 'iiilab',
    input_url: url,
    post_id: asText(data.id || Date.now()),
    title,
    author_name: asText(author.display_name || author.name || author.screen_name || author.username),
    post_url: asText(data.post_url) || url,
    duration: firstVideo?.duration || 0,
    cover: (firstVideo || medias[0])?.preview || '',
    medias
  };
}

export async function parseAggregateLink(inputText, { http, timeoutMs = 25000 } = {}) {
  const url = extractUrl(inputText);
  const site = detectPlatform(url);
  const attempts = [];
  let result = null;

  const tryProvider = async (provider, fn) => {
    try {
      const r = await fn();
      attempts.push({ provider, ok: true });
      return r;
    } catch (err) {
      attempts.push({ provider, ok: false, error: err?.message || String(err) });
      return null;
    }
  };

  if (site === 'twitter') {
    result = await tryProvider('fxtwitter', () => parseTwitter(url, http, timeoutMs));
  } else if (site === 'bilibili') {
    result = await tryProvider('bilibili', () => parseBilibili(url, http, timeoutMs));
  }

  if (!result) {
    result = await tryProvider('iiilab', () => parseIiilab(url, site, http, timeoutMs));
  }

  if (result) {
    return { ...result, attempts };
  }

  const lastErr = attempts[attempts.length - 1]?.error || '解析失败';
  return {
    ok: false,
    site,
    input_url: url,
    error: lastErr,
    attempts
  };
}
