import { Capacitor, registerPlugin } from '@capacitor/core';
import { probeHttp } from './net-bridge.js';
import {
  PLATFORM_LABELS,
  SUPPORTED_BADGES,
  detectPlatform,
  extractUrl,
  parseAggregateLink
} from './aggregate-parser.js';

const DouyinMedia = registerPlugin('DouyinMedia');
const HISTORY_KEY = 'pocket.douyin.history.v1';

function hasNativeDouyin() {
  const headers = window.Capacitor?.PluginHeaders;
  return Array.isArray(headers) && headers.some(p => p.name === 'DouyinMedia');
}

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1048576) return Math.max(1, Math.round(bytes / 1024)) + ' KB';
  return (bytes / 1048576).toFixed(2) + ' MB';
}

function formatDuration(ms) {
  if (!ms || ms <= 0) return '';
  const totalSec = Math.round(ms / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function readHistory() {
  try {
    const raw = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
    return Array.isArray(raw) ? raw.slice(0, 12) : [];
  } catch {
    return [];
  }
}

function saveHistory(list) {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, 12)));
  } catch { /* ignore storage quota */ }
}

function defaultFilename(item, suffix = '') {
  const stem = String(item?.title || item?.awemeId || 'video')
    .replace(/[#@\r\n\t\\/:*?"<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 32) || ('media-' + (item?.awemeId || Date.now()));
  return stem + suffix;
}

function platformLabelOf(site) {
  return PLATFORM_LABELS[site] || PLATFORM_LABELS.unknown;
}

function safeDetectSite(rawText) {
  try {
    return detectPlatform(extractUrl(rawText));
  } catch {
    return 'unknown';
  }
}

function mapAggregateResultToItem(res) {
  const site = res.site || 'unknown';
  const platformLabel = platformLabelOf(site);
  const medias = Array.isArray(res.medias) ? res.medias : [];
  const videos = medias.filter(m => m.type === 'video' && m.url);
  const images = medias.filter(m => m.type === 'image' && m.url);
  const audios = medias.filter(m => m.type === 'audio' && m.url);

  if (videos.length) {
    const v = videos[0];
    const variants = Array.isArray(v.variants) ? v.variants : [];
    const defIdx = Math.max(0, variants.findIndex(x => x.is_default));
    const chosen = variants[defIdx];
    const primaryUrl = chosen?.url || v.url;
    const fallbacks = [v.url, v.altUrl || '', ...variants.map(x => x.url)]
      .filter((u, i, a) => u && u !== primaryUrl && a.indexOf(u) === i);
    const durMs = Math.round((v.duration || res.duration || 0) * 1000);
    return {
      ok: true,
      platform: site,
      platformLabel,
      provider: res.provider || 'iiilab',
      awemeId: String(res.post_id || Date.now()),
      mediaType: 'video',
      title: res.title || `${platformLabel}作品`,
      author: res.author_name || '',
      coverUrl: res.cover || v.preview || '',
      durationMs: durMs,
      width: 0,
      height: 0,
      sizeBytes: Number(chosen?.filesize || 0),
      videoUrl: primaryUrl,
      fallbackUrls: fallbacks,
      variants,
      selectedVariant: variants.length ? defIdx : -1,
      referer: v.referer || '',
      ua: v.ua || '',
      audioUrl: audios[0]?.url || '',
      images: []
    };
  }

  if (images.length) {
    return {
      ok: true,
      platform: site,
      platformLabel,
      provider: res.provider || 'iiilab',
      awemeId: String(res.post_id || Date.now()),
      mediaType: 'images',
      title: res.title || `${platformLabel}图集`,
      author: res.author_name || '',
      coverUrl: res.cover || images[0].preview || images[0].url,
      durationMs: 0,
      width: 0,
      height: 0,
      sizeBytes: 0,
      videoUrl: '',
      fallbackUrls: [],
      variants: [],
      selectedVariant: -1,
      referer: images[0].referer || '',
      ua: images[0].ua || '',
      audioUrl: audios[0]?.url || '',
      images: images.map(im => ({ url: im.url, altUrl: im.altUrl || '', referer: im.referer || '', ua: im.ua || '' }))
    };
  }

  if (audios.length) {
    const a = audios[0];
    return {
      ok: true,
      platform: site,
      platformLabel,
      provider: res.provider || 'iiilab',
      awemeId: String(res.post_id || Date.now()),
      mediaType: 'audio',
      title: res.title || `${platformLabel}音频`,
      author: res.author_name || '',
      coverUrl: res.cover || a.preview || '',
      durationMs: Math.round((a.duration || res.duration || 0) * 1000),
      width: 0,
      height: 0,
      sizeBytes: 0,
      videoUrl: '',
      fallbackUrls: [],
      variants: [],
      selectedVariant: -1,
      referer: a.referer || '',
      ua: a.ua || '',
      audioUrl: a.url,
      images: []
    };
  }

  return { ok: false, error: '未提取到可下载的视频、图片或音频资源' };
}

export function createDouyinController({ showToast }) {
  let root = null;
  let inputText = '';
  let parsing = false;
  let busyAction = ''; // 'save' | 'preview' | 'share' | 'images'
  let activeTaskId = '';
  let progressPct = 0;
  let progressText = '';
  let current = null;
  let previewSrc = '';
  let errorDetail = null;
  let history = readHistory();
  let listenerHandle = null;

  async function ensureProgressListener() {
    if (listenerHandle || !hasNativeDouyin()) return;
    try {
      listenerHandle = await DouyinMedia.addListener('downloadProgress', evt => {
        if (!evt || evt.taskId !== activeTaskId) return;
        const pct = Number(evt.percent);
        progressPct = pct >= 0 ? Math.min(100, pct) : 50;
        const done = formatBytes(evt.downloadedBytes);
        const total = formatBytes(evt.totalBytes);
        progressText = total ? `${done} / ${total}` : (done || '下载中…');
        updateProgressDom();
      });
    } catch { /* ignore */ }
  }

  function updateProgressDom() {
    if (!root) return;
    const wrap = root.querySelector('#dy-progress-wrap');
    if (!wrap) return;
    wrap.hidden = !busyAction;
    const bar = wrap.querySelector('#dy-progress-bar');
    const lbl = wrap.querySelector('#dy-progress-label');
    const val = wrap.querySelector('#dy-progress-val');
    if (bar) bar.style.width = `${progressPct}%`;
    if (lbl) {
      const actionLabel = busyAction === 'save' ? '正在保存到系统相册…'
        : busyAction === 'preview' ? '正在缓冲无水印预览…'
        : busyAction === 'share' ? '正在准备分享视频…'
        : '正在保存无水印图片…';
      lbl.textContent = progressText ? `${actionLabel} (${progressText})` : actionLabel;
    }
    if (val) val.textContent = progressPct > 0 ? `${progressPct}%` : '…';
  }

  function pushHistory(item) {
    const entry = {
      platform: item.platform || 'unknown',
      platformLabel: item.platformLabel || '通用',
      provider: item.provider || 'iiilab',
      awemeId: item.awemeId,
      mediaType: item.mediaType || 'video',
      title: item.title,
      author: item.author,
      coverUrl: item.coverUrl,
      durationMs: item.durationMs || 0,
      width: item.width || 0,
      height: item.height || 0,
      sizeBytes: item.sizeBytes || 0,
      videoUrl: item.videoUrl || '',
      fallbackUrls: item.fallbackUrls || [],
      variants: item.variants || [],
      selectedVariant: item.selectedVariant ?? -1,
      referer: item.referer || '',
      ua: item.ua || '',
      audioUrl: item.audioUrl || '',
      images: item.images || [],
      sourceInput: inputText.trim(),
      parsedAt: Date.now()
    };
    history = [entry, ...history.filter(h => h.awemeId !== entry.awemeId)].slice(0, 12);
    saveHistory(history);
  }

  function formatErrorCopyText(err) {
    if (!err) return '';
    const lines = [
      `错误标题: ${err.title || '解析失败'}`,
      `识别平台: ${err.platform || '未知'}`,
      `详细原因: ${err.reason || ''}`
    ];
    if (Array.isArray(err.attempts) && err.attempts.length) {
      lines.push('尝试通道:');
      for (const a of err.attempts) {
        lines.push(`  - [${a.ok ? 'OK' : 'FAIL'}] ${a.provider}: ${a.error || '成功'}`);
      }
    }
    return lines.join('\n');
  }

  async function runParse() {
    const text = inputText.trim();
    if (!text) {
      showToast('请先粘贴任意平台的分享链接或口令', true);
      return;
    }
    if (parsing) return;
    parsing = true;
    errorDetail = null;
    previewSrc = '';
    renderIfMounted();

    try {
      let item;
      if (typeof window.__mockDouyinParse === 'function' && !window.__forceAggregateInTest) {
        item = await window.__mockDouyinParse(text);
      } else {
        const res = await parseAggregateLink(text, { http: probeHttp, timeoutMs: 25000 });
        if (!res.ok) {
          const pLabel = platformLabelOf(res.site);
          errorDetail = {
            title: `${pLabel}解析失败`,
            reason: res.error || '所有解析通道均未成功返回媒体资源',
            platform: pLabel,
            attempts: res.attempts || []
          };
          showToast(errorDetail.title, true);
          return;
        }
        item = mapAggregateResultToItem(res);
      }

      if (!item?.ok) {
        const site = safeDetectSite(text);
        errorDetail = {
          title: `${platformLabelOf(site)}解析失败`,
          reason: item?.error || '未能提取到无水印视频、图集或音频',
          platform: platformLabelOf(site),
          attempts: []
        };
        showToast(errorDetail.title, true);
      } else {
        if (!item.platformLabel) {
          const site = safeDetectSite(text);
          item.platform = item.platform || site;
          item.platformLabel = platformLabelOf(site);
        }
        item.sourceInput = text;
        current = item;
        pushHistory(item);
        const toastMsg = item.mediaType === 'images'
          ? `已解析 ${item.images?.length || 0} 张无水印原图`
          : item.mediaType === 'audio'
            ? `${item.platformLabel}音频解析成功`
            : `${item.platformLabel}无水印视频解析成功`;
        showToast(toastMsg);
      }
    } catch (err) {
      const site = safeDetectSite(text);
      errorDetail = {
        title: `${platformLabelOf(site)}解析异常`,
        reason: err?.message || '请确认输入中包含有效的 http(s) 链接',
        platform: platformLabelOf(site),
        attempts: []
      };
      showToast(errorDetail.title, true);
    } finally {
      parsing = false;
      renderIfMounted();
    }
  }

  function isAuthExpiredError(errMsg) {
    return /\b(403|401|410)\b|forbidden|expired/i.test(String(errMsg || ''));
  }

  async function refreshExpiredLinks() {
    const srcText = String(current?.sourceInput || inputText || '').trim();
    if (!srcText) return false;
    try {
      let fresh = null;
      if (typeof window.__mockDouyinParse === 'function' && !window.__forceAggregateInTest) {
        fresh = await window.__mockDouyinParse(srcText);
      } else {
        const res = await parseAggregateLink(srcText, { http: probeHttp, timeoutMs: 22000 });
        if (res?.ok) fresh = mapAggregateResultToItem(res);
      }
      if (!fresh?.ok || (!fresh.videoUrl && !fresh.images?.length)) return false;
      const keepVar = current?.selectedVariant ?? -1;
      if (keepVar >= 0 && Array.isArray(fresh.variants) && fresh.variants[keepVar]?.url) {
        fresh.selectedVariant = keepVar;
        fresh.videoUrl = fresh.variants[keepVar].url;
        fresh.sizeBytes = Number(fresh.variants[keepVar].filesize || fresh.sizeBytes || 0);
      }
      fresh.sourceInput = srcText;
      current = fresh;
      pushHistory(fresh);
      return true;
    } catch {
      return false;
    }
  }

  async function saveCurrentVideo() {
    if (!current?.videoUrl || busyAction) return;
    await ensureProgressListener();
    busyAction = 'save';
    activeTaskId = 'save_' + Date.now();
    progressPct = 4;
    progressText = '';
    renderIfMounted();

    const doSave = async () => {
      if (hasNativeDouyin()) {
        return DouyinMedia.saveVideo({
          url: current.videoUrl,
          fallbackUrls: current.fallbackUrls || [],
          filename: defaultFilename(current),
          referer: current.referer || '',
          ua: current.ua || '',
          taskId: activeTaskId
        });
      }
      if (typeof window.__mockDouyinSave === 'function') {
        return window.__mockDouyinSave(current);
      }
      return { ok: false, error: '请在手机端使用保存到相册功能' };
    };

    try {
      let res = await doSave();
      if (!res?.ok && isAuthExpiredError(res?.error)) {
        progressText = '链接签名失效，正在自动刷新…';
        updateProgressDom();
        if (await refreshExpiredLinks()) {
          res = await doSave();
        }
      }
      if (res?.ok) showToast(`已保存至${res.savedPath || '系统相册'}`);
      else showToast(res?.error || '保存失败，请重试', true);
    } catch (err) {
      showToast(err?.message || '保存失败', true);
    } finally {
      busyAction = '';
      activeTaskId = '';
      renderIfMounted();
    }
  }

  async function loadVideoPreview() {
    if (!current?.videoUrl || busyAction) return;
    await ensureProgressListener();
    busyAction = 'preview';
    activeTaskId = 'prev_' + Date.now();
    progressPct = 5;
    progressText = '';
    renderIfMounted();

    const doPreview = async () => {
      if (hasNativeDouyin()) {
        return DouyinMedia.fetchPreview({
          url: current.videoUrl,
          fallbackUrls: current.fallbackUrls || [],
          awemeId: `${current.awemeId || ''}-${current.selectedVariant ?? 0}`,
          referer: current.referer || '',
          ua: current.ua || '',
          taskId: activeTaskId
        });
      }
      if (typeof window.__mockDouyinPreview === 'function') {
        return window.__mockDouyinPreview(current);
      }
      return { ok: true, fileUri: current.videoUrl, directWeb: true };
    };

    try {
      let res = await doPreview();
      // Auto-recover from HTTP 403/410 expired CDN signature without forcing user to manually re-parse!
      if (!res?.ok && isAuthExpiredError(res?.error)) {
        progressText = '防盗链签名已过期，正在自动刷新并缓冲…';
        updateProgressDom();
        if (await refreshExpiredLinks()) {
          res = await doPreview();
        }
      }
      if (res?.ok && res.fileUri) {
        previewSrc = res.directWeb ? res.fileUri : (hasNativeDouyin() ? Capacitor.convertFileSrc(res.fileUri) : res.fileUri);
        if (res.sizeBytes && !current.sizeBytes) current.sizeBytes = res.sizeBytes;
      } else {
        showToast(res?.error || '预览缓冲失败，可直接保存到相册', true);
      }
    } catch (err) {
      showToast(err?.message || '无法加载预览', true);
    } finally {
      busyAction = '';
      activeTaskId = '';
      renderIfMounted();
    }
  }

  async function shareCurrentVideo() {
    if (!current?.videoUrl || busyAction) return;
    await ensureProgressListener();
    busyAction = 'share';
    activeTaskId = 'share_' + Date.now();
    progressPct = 5;
    progressText = '';
    renderIfMounted();

    const doShare = async () => {
      if (hasNativeDouyin()) {
        return DouyinMedia.shareVideo({
          url: current.videoUrl,
          fallbackUrls: current.fallbackUrls || [],
          filename: defaultFilename(current),
          awemeId: `${current.awemeId || ''}-${current.selectedVariant ?? 0}`,
          referer: current.referer || '',
          ua: current.ua || '',
          taskId: activeTaskId
        });
      }
      if (typeof window.__mockDouyinShare === 'function') {
        return window.__mockDouyinShare(current);
      }
      return { ok: false, error: '请在手机端使用系统分享' };
    };

    try {
      let res = await doShare();
      if (!res?.ok && isAuthExpiredError(res?.error)) {
        progressText = '链接签名失效，正在自动刷新…';
        updateProgressDom();
        if (await refreshExpiredLinks()) {
          res = await doShare();
        }
      }
      if (!res?.ok) showToast(res?.error || '分享失败', true);
    } catch (err) {
      showToast(err?.message || '分享失败', true);
    } finally {
      busyAction = '';
      activeTaskId = '';
      renderIfMounted();
    }
  }

  async function saveImageList(indices) {
    if (!current?.images?.length || busyAction) return;
    busyAction = 'images';
    progressPct = 0;
    progressText = '';
    renderIfMounted();

    let okCount = 0;
    let refreshedOnce = false;
    try {
      for (let i = 0; i < indices.length; i++) {
        const idx = indices[i];
        let img = current.images?.[idx];
        if (!img?.url) continue;
        progressPct = Math.round(((i + 1) / indices.length) * 100);
        progressText = `${i + 1} / ${indices.length}`;
        updateProgressDom();
        if (hasNativeDouyin()) {
          const trySave = async target => {
            let r = await DouyinMedia.saveImage({
              url: target.url,
              filename: defaultFilename(current, `-${idx + 1}`),
              referer: target.referer || current.referer || '',
              ua: target.ua || current.ua || ''
            });
            if (!r?.ok && target.altUrl && target.altUrl !== target.url) {
              r = await DouyinMedia.saveImage({
                url: target.altUrl,
                filename: defaultFilename(current, `-${idx + 1}`),
                referer: target.referer || current.referer || '',
                ua: target.ua || current.ua || ''
              });
            }
            return r;
          };
          let r = await trySave(img);
          if (!r?.ok && !refreshedOnce && isAuthExpiredError(r?.error)) {
            refreshedOnce = true;
            if (await refreshExpiredLinks()) {
              img = current.images?.[idx];
              if (img?.url) r = await trySave(img);
            }
          }
          if (r?.ok) okCount++;
        } else if (typeof window.__mockDouyinSaveImage === 'function') {
          const r = await window.__mockDouyinSaveImage(img);
          if (r?.ok) okCount++;
        }
      }
      if (okCount > 0) showToast(`已保存 ${okCount} 张无水印原图至系统相册`);
      else showToast('保存图片失败，请稍后重试', true);
    } catch (err) {
      showToast('保存图片失败：' + (err?.message || '请稍后重试'), true);
    } finally {
      busyAction = '';
      renderIfMounted();
    }
  }

  function renderIfMounted() {
    if (root) renderDouyin(root);
  }

  function renderDouyin(container) {
    root = container;
    const detectedSite = inputText.trim() ? safeDetectSite(inputText.trim()) : 'unknown';
    const detectedLabel = detectedSite !== 'unknown' ? platformLabelOf(detectedSite) : '';
    const metaChips = current ? [
      current.platformLabel || '',
      current.provider ? `通道: ${current.provider}` : '',
      current.author ? `@${current.author}` : '',
      formatDuration(current.durationMs),
      current.width && current.height ? `${current.width}×${current.height}` : '',
      formatBytes(current.sizeBytes),
      current.mediaType === 'images' ? `图文 ${current.images?.length || 0} 张` : (current.mediaType === 'audio' ? '音频' : '无水印 MP4')
    ].filter(Boolean) : [];

    container.innerHTML = `
      <div class="tool-pane douyin-pane">
        <div class="tool-card field-stack">
          <div class="card-row-between">
            <h3>粘贴全网分享口令或链接</h3>
            <div class="inline-btns">
              ${detectedLabel ? `<span class="dy-detected-pill" id="dy-detected-pill">已识别：${esc(detectedLabel)}</span>` : ''}
              <button type="button" class="text-btn" id="dy-paste-btn">粘贴剪贴板</button>
              ${inputText ? `<button type="button" class="text-btn subtle" id="dy-clear-btn">清空</button>` : ''}
            </div>
          </div>
          <div class="dy-platform-strip" aria-label="支持的平台">
            ${SUPPORTED_BADGES.map(b => `<span class="dy-plat-tag${detectedLabel && (detectedLabel === b || detectedLabel.startsWith(b)) ? ' active' : ''}">${esc(b)}</span>`).join('')}
          </div>
          <textarea id="dy-input" rows="3" placeholder="直接粘贴抖音、小红书、快手、B站、微博、X/Twitter、TikTok、YouTube、Instagram 等 20+ 平台的分享口令或链接，免配置开箱即用">${esc(inputText)}</textarea>
          <div class="cfg-actions">
            <button type="button" class="accent-sm" id="dy-parse-btn" ${parsing ? 'disabled' : ''}>${parsing ? `正在解析${detectedLabel}无水印源…` : '一键解析无水印'}</button>
          </div>
        </div>

        ${errorDetail ? `
          <section class="dy-error-card" id="dy-error-card" role="alert" aria-live="assertive">
            <div class="dy-error-head">
              <div class="dy-error-title-wrap">
                <span class="dy-error-icon" aria-hidden="true">!</span>
                <div>
                  <strong class="dy-error-title">${esc(errorDetail.title)}</strong>
                  <div class="dy-error-badges">
                    ${errorDetail.platform ? `<span class="dy-err-badge">${esc(errorDetail.platform)}</span>` : ''}
                  </div>
                </div>
              </div>
              <button type="button" class="dy-err-close" id="dy-err-dismiss" aria-label="关闭报错">×</button>
            </div>
            <p class="dy-error-reason">${esc(errorDetail.reason)}</p>
            ${errorDetail.attempts?.length ? `
              <div class="dy-error-tech">
                ${errorDetail.attempts.map(a => `
                  <div class="dy-err-attempt">
                    <span class="dy-err-code">${esc(a.provider)}</span>
                    <span class="dy-err-msg">${esc(a.error || '成功')}</span>
                  </div>
                `).join('')}
              </div>
            ` : ''}
            <div class="dy-error-actions">
              <button type="button" class="glass-btn" id="dy-err-retry">重试解析</button>
              <button type="button" class="glass-btn" id="dy-err-copy">复制报错详情</button>
            </div>
          </section>
        ` : ''}

        ${current ? `
          <article class="tool-card dy-result-card">
            <div class="card-row-between">
              <h3>${esc(current.title || '无水印作品')}</h3>
              <span class="metric-tag">${esc(current.platformLabel || 'ID')}</span>
            </div>
            <div class="dy-meta-row">
              ${metaChips.map(c => `<span class="dy-chip">${esc(c)}</span>`).join('')}
            </div>

            ${current.mediaType === 'video' && current.variants?.length > 1 ? `
              <div class="dy-platform-strip" id="dy-variants" aria-label="画质选择">
                ${current.variants.map((v, idx) => `
                  <button type="button" class="mini-pill${idx === current.selectedVariant ? ' active' : ''}" data-dy-var="${idx}">
                    ${esc(v.label)}${v.fps ? ` ${v.fps}fps` : ''}${v.filesize ? ` · ${formatBytes(v.filesize)}` : ''}
                  </button>
                `).join('')}
              </div>
            ` : ''}

            ${current.mediaType === 'images' ? `
              <div class="dy-img-grid">
                ${(current.images || []).map((img, idx) => `
                  <figure class="dy-img-cell">
                    <img src="${esc(img.url)}" alt="无水印图片 ${idx + 1}" loading="lazy" referrerpolicy="no-referrer" />
                    <button type="button" class="mini-pill" data-dy-save-img="${idx}" ${busyAction ? 'disabled' : ''}>保存第 ${idx + 1} 张</button>
                  </figure>
                `).join('')}
              </div>
              <div id="dy-progress-wrap" class="dy-progress-box" ${busyAction ? '' : 'hidden'}>
                <div class="card-row-between"><span id="dy-progress-label">准备下载…</span><b id="dy-progress-val">0%</b></div>
                <div class="countdown-track"><i id="dy-progress-bar" style="width:${progressPct}%"></i></div>
              </div>
              <div class="cfg-actions">
                <button type="button" class="accent-sm" id="dy-save-all-imgs" ${busyAction ? 'disabled' : ''}>一键全部保存到相册</button>
              </div>
            ` : current.mediaType === 'audio' ? `
              <div class="dy-media-box" style="padding:14px">
                <audio src="${esc(current.audioUrl)}" controls style="width:100%"></audio>
              </div>
              <div class="cfg-actions">
                <button type="button" class="accent-sm" id="dy-copy-audio-btn">复制音频直链</button>
              </div>
            ` : `
              <div class="dy-media-box">
                ${previewSrc ? `
                  <video id="dy-video-player" src="${esc(previewSrc)}" controls playsinline autoplay muted></video>
                ` : current.coverUrl ? `
                  <div class="dy-cover-wrap">
                    <img src="${esc(current.coverUrl)}" alt="视频封面" referrerpolicy="no-referrer" />
                    <button type="button" class="dy-play-pill" id="dy-cover-preview" ${busyAction ? 'disabled' : ''}>加载无水印预览</button>
                  </div>
                ` : ''}
              </div>

              <div id="dy-progress-wrap" class="dy-progress-box" ${busyAction ? '' : 'hidden'}>
                <div class="card-row-between"><span id="dy-progress-label">准备下载…</span><b id="dy-progress-val">0%</b></div>
                <div class="countdown-track"><i id="dy-progress-bar" style="width:${progressPct}%"></i></div>
              </div>

              <div class="cfg-actions">
                <button type="button" class="accent-sm" id="dy-save-btn" ${busyAction ? 'disabled' : ''}>${busyAction === 'save' ? '保存中…' : '下载到相册'}</button>
                <button type="button" class="glass-btn" id="dy-preview-btn" ${busyAction ? 'disabled' : ''}>${previewSrc ? '重新加载预览' : '预览播放'}</button>
              </div>
              <div class="cfg-actions">
                <button type="button" class="glass-btn" id="dy-share-btn" ${busyAction ? 'disabled' : ''}>系统分享视频</button>
                <button type="button" class="glass-btn" id="dy-copy-url-btn">复制无水印链接</button>
              </div>
              ${current.audioUrl ? `
                <div class="cfg-actions">
                  <button type="button" class="glass-btn" id="dy-copy-audio-btn">复制独立原声 MP3 链接</button>
                </div>
              ` : ''}
            `}
          </article>
        ` : ''}

        ${history.length ? `
          <div class="tool-card">
            <div class="card-row-between">
              <h3>最近解析记录 (${history.length})</h3>
              <button type="button" class="text-btn subtle" id="dy-clear-hist">清空记录</button>
            </div>
            <div class="dy-hist-list">
              ${history.map(item => `
                <button type="button" class="dy-hist-row" data-dy-hist="${esc(item.awemeId)}">
                  ${item.coverUrl ? `<img src="${esc(item.coverUrl)}" alt="" referrerpolicy="no-referrer" />` : `<span class="dy-hist-ph">${esc((item.platformLabel || 'MP4').slice(0, 3))}</span>`}
                  <span class="dy-hist-copy">
                    <strong>${esc(item.title || item.awemeId)}</strong>
                    <small>${esc([item.platformLabel || '', item.author ? '@' + item.author : '', item.mediaType === 'images' ? `${item.images?.length || 0} 张图` : formatDuration(item.durationMs)].filter(Boolean).join(' · ') || '点击载入')}</small>
                  </span>
                </button>
              `).join('')}
            </div>
          </div>
        ` : ''}
      </div>
    `;

    updateProgressDom();
    bindEvents(container);
  }

  function bindEvents(container) {
    const inp = container.querySelector('#dy-input');
    if (inp) {
      inp.oninput = () => {
        inputText = inp.value;
        const site = inputText.trim() ? safeDetectSite(inputText.trim()) : 'unknown';
        const lbl = site !== 'unknown' ? platformLabelOf(site) : '';
        container.querySelectorAll('.dy-plat-tag').forEach(el => {
          el.classList.toggle('active', Boolean(lbl && (lbl === el.textContent || lbl.startsWith(el.textContent))));
        });
      };
    }

    container.querySelector('#dy-paste-btn')?.addEventListener('click', async () => {
      try {
        const clip = await navigator.clipboard.readText();
        if (clip) {
          inputText = clip.trim();
          errorDetail = null;
          renderDouyin(container);
          showToast('已粘贴剪贴板内容');
        } else {
          showToast('剪贴板为空', true);
        }
      } catch {
        showToast('请长按输入框手动粘贴链接', true);
      }
    });

    container.querySelector('#dy-clear-btn')?.addEventListener('click', () => {
      inputText = '';
      errorDetail = null;
      renderDouyin(container);
    });

    container.querySelector('#dy-err-dismiss')?.addEventListener('click', () => {
      errorDetail = null;
      renderDouyin(container);
    });
    container.querySelector('#dy-err-retry')?.addEventListener('click', () => runParse());
    container.querySelector('#dy-err-copy')?.addEventListener('click', async () => {
      await navigator.clipboard?.writeText(formatErrorCopyText(errorDetail)).catch(() => {});
      showToast('已复制完整报错详情');
    });

    container.querySelectorAll('[data-dy-var]').forEach(btn => {
      btn.onclick = () => {
        const idx = Number(btn.dataset.dyVar);
        const v = current?.variants?.[idx];
        if (!v) return;
        current.selectedVariant = idx;
        current.videoUrl = v.url;
        current.sizeBytes = Number(v.filesize || 0);
        previewSrc = '';
        renderDouyin(container);
        showToast(`已切换画质：${v.label}`);
      };
    });

    container.querySelector('#dy-parse-btn')?.addEventListener('click', () => runParse());
    container.querySelector('#dy-save-btn')?.addEventListener('click', () => saveCurrentVideo());
    container.querySelector('#dy-preview-btn')?.addEventListener('click', () => loadVideoPreview());
    container.querySelector('#dy-cover-preview')?.addEventListener('click', () => loadVideoPreview());
    container.querySelector('#dy-share-btn')?.addEventListener('click', () => shareCurrentVideo());

    container.querySelector('#dy-copy-url-btn')?.addEventListener('click', async () => {
      if (!current?.videoUrl) return;
      await navigator.clipboard?.writeText(current.videoUrl).catch(() => {});
      showToast('已复制无水印视频直链');
    });
    container.querySelector('#dy-copy-audio-btn')?.addEventListener('click', async () => {
      if (!current?.audioUrl) return;
      await navigator.clipboard?.writeText(current.audioUrl).catch(() => {});
      showToast('已复制原声音频直链');
    });

    container.querySelector('#dy-save-all-imgs')?.addEventListener('click', () => {
      const all = (current?.images || []).map((_, i) => i);
      saveImageList(all);
    });
    container.querySelectorAll('[data-dy-save-img]').forEach(btn => {
      btn.onclick = () => saveImageList([Number(btn.dataset.dySaveImg)]);
    });

    container.querySelector('#dy-clear-hist')?.addEventListener('click', () => {
      history = [];
      saveHistory(history);
      renderDouyin(container);
      showToast('已清空解析记录');
    });

    container.querySelectorAll('[data-dy-hist]').forEach(btn => {
      btn.onclick = () => {
        const found = history.find(h => h.awemeId === btn.dataset.dyHist);
        if (!found) return;
        current = { ...found, ok: true };
        inputText = found.sourceInput || inputText;
        previewSrc = '';
        errorDetail = null;
        renderDouyin(container);
      };
    });
  }

  return {
    renderDouyin,
    unmountDouyin() {
      root = null;
    },
    getSummary() {
      return history.length ? `已解析 ${history.length} 条 · 全网无水印保存` : '支持抖音/小红书/快手/B站/微博/X 等 20+ 平台无水印下载';
    }
  };
}
