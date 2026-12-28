import { registerPlugin } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import {
  downloadAuthedImageDataUrl,
  downloadAuthedVideoUrl,
  probeHttp
} from './net-bridge.js';
import {
  CAPTION_THEMES,
  ZIMAGE_DEFAULT_KEY,
  ZIMAGE_DEFAULT_URL,
  ZIMAGE_RESOLUTIONS,
  encodeStickerGifBlob,
  extractVideoFramesToCanvases,
  renderStickerFrame
} from './sticker-engine.js';

const DocStudio = registerPlugin('DocStudio');
const HISTORY_KEY = 'pocket.stickerai.history.v1';
const LOGS_KEY = 'pocket.stickerai.logs.v1';
const CONFIG_KEY = 'pocket.stickerai.zimage.v1';

function hasNativeDocStudio() {
  const headers = window.Capacitor?.PluginHeaders;
  return Array.isArray(headers) && headers.some(p => p.name === 'DocStudio');
}

function readConfig() {
  const defaults = {
    baseUrl: ZIMAGE_DEFAULT_URL,
    customApiKey: '',
    resolution: '1024x1024',
    useXqyc: 'auto',
    mode: 'image',
    senderId: '',
    senderName: ''
  };
  try {
    const saved = JSON.parse(localStorage.getItem(CONFIG_KEY) || 'null');
    if (saved && typeof saved === 'object') {
      const legacyKey = typeof saved.apiKey === 'string' ? saved.apiKey.trim() : '';
      const customKey = typeof saved.customApiKey === 'string'
        ? saved.customApiKey.trim()
        : (legacyKey && legacyKey !== ZIMAGE_DEFAULT_KEY ? legacyKey : '');
      const savedUrl = (saved.baseUrl || '').trim();
      const useLiveHost = !savedUrl || savedUrl === 'https://itsupport.tail4d67d4.ts.net';
      return {
        baseUrl: useLiveHost ? ZIMAGE_DEFAULT_URL : savedUrl,
        customApiKey: customKey,
        resolution: ZIMAGE_RESOLUTIONS.some(r => r.id === saved.resolution) ? saved.resolution : '1024x1024',
        useXqyc: ['auto', 'true', 'false'].includes(saved.useXqyc) ? saved.useXqyc : 'auto',
        mode: saved.mode === 'video' ? 'video' : 'image',
        senderId: typeof saved.senderId === 'string' ? saved.senderId : '',
        senderName: typeof saved.senderName === 'string' ? saved.senderName : ''
      };
    }
  } catch { /* ignore */ }
  return defaults;
}

function effectiveApiKey(cfg) {
  return (cfg?.customApiKey || '').trim() || ZIMAGE_DEFAULT_KEY;
}

function saveConfig(cfg) {
  try { localStorage.setItem(CONFIG_KEY, JSON.stringify(cfg)); } catch { /* ignore */ }
}

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function readHistory() {
  try {
    const raw = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
    return Array.isArray(raw) ? raw.slice(0, 14) : [];
  } catch {
    return [];
  }
}

function saveHistory(list) {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, 14)));
  } catch {
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, 6))); } catch { /* ignore */ }
  }
}

function readLogs() {
  try {
    const raw = JSON.parse(localStorage.getItem(LOGS_KEY) || '[]');
    return Array.isArray(raw) ? raw.slice(0, 40) : [];
  } catch {
    return [];
  }
}

function saveLogs(list) {
  try { localStorage.setItem(LOGS_KEY, JSON.stringify(list.slice(0, 40))); } catch { /* ignore */ }
}

function fmtTime(ts) {
  try {
    const d = new Date(ts);
    const pad = n => String(n).padStart(2, '0');
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  } catch {
    return '';
  }
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || '').split(',')[1] || '');
    reader.onerror = () => reject(new Error('文件读取失败'));
    reader.readAsDataURL(blob);
  });
}

function loadImageFromSrc(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('图片加载失败'));
    img.src = src;
  });
}

function resolveZUrl(baseUrl, pathOrUrl) {
  const raw = String(pathOrUrl || '').trim();
  if (!raw) return '';
  if (/^https?:\/\//i.test(raw)) return raw;
  return baseUrl.replace(/\/+$/, '') + (raw.startsWith('/') ? raw : '/' + raw);
}

function zimageStatusError(status, bodyText, headers) {
  let detail = '';
  try {
    const j = JSON.parse(bodyText || '{}');
    detail = j?.detail || j?.error?.message || j?.error || j?.message || '';
  } catch {
    detail = String(bodyText || '').slice(0, 180);
  }
  if (status === 401) return 'API Key 缺失或错误，请点右上角「设置」检查';
  if (status === 415) return '请求体格式错误（需 JSON）';
  if (status === 429) {
    const retry = headers?.['retry-after'] || '30';
    return `生图/视频等待队列已满，请约 ${retry} 秒后重试`;
  }
  if (status === 503) return 'Z-Image 服务切换中，请稍后重试';
  if (status === 504) return '等待超时（冷启动或排队超过 10 分钟），请重试';
  return detail ? `HTTP ${status}: ${detail}` : `HTTP ${status || 0}`;
}

export function createStickerStudioController({ showToast }) {
  let root = null;
  let config = readConfig();
  let promptText = '';
  let topText = '';
  let bottomText = '';
  let captionTheme = 'classic';
  let fontSize = 'md';
  let durationMs = 2700;
  let aiImage = null;
  let aiFrames = [];
  let lastStartImage = '';
  let aiBusy = false;
  let aiStatus = '';
  let lastError = '';
  let runCancelled = false;
  let activeRunId = 0;
  let exportBusy = false;
  let showTweaks = false;
  let history = readHistory();
  let logs = readLogs();
  let rafId = 0;

  function appendLog(entry) {
    logs = [{
      id: 'log_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
      time: Date.now(),
      ...entry
    }, ...logs].slice(0, 40);
    saveLogs(logs);
  }

  function stopAnim() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  }

  function hasGeneratedArt() {
    return Boolean(aiImage || aiFrames.length);
  }

  function clearCurrentSticker() {
    stopAnim();
    aiImage = null;
    aiFrames = [];
    lastStartImage = '';
    topText = '';
    bottomText = '';
    showTweaks = false;
    lastError = '';
    renderIfMounted();
    showToast('已清空当前预览');
  }

  function currentOpts() {
    return {
      size: 512,
      topText,
      bottomText,
      bg: 'white',
      captionTheme,
      fontSize,
      particle: '',
      pingPong: false,
      fullBleed: true,
      effect: 'still',
      keyframes: [],
      aiImage,
      aiFrames
    };
  }

  function paintPreview() {
    stopAnim();
    const canvas = root?.querySelector('#stk-canvas');
    if (!canvas || !hasGeneratedArt()) return;
    if (aiFrames.length < 2) {
      renderStickerFrame(canvas, currentOpts(), 0);
      return;
    }
    const cycle = Math.max(600, Math.min(6000, Number(durationMs) || 2700));
    const start = performance.now();
    const tick = now => {
      if (!root || !canvas.isConnected || !hasGeneratedArt()) {
        rafId = 0;
        return;
      }
      const elapsed = Math.max(0, now - start);
      const phase = (elapsed % cycle) / cycle;
      renderStickerFrame(canvas, currentOpts(), phase);
      rafId = requestAnimationFrame(tick);
    };
    renderStickerFrame(canvas, currentOpts(), 0);
    rafId = requestAnimationFrame(tick);
  }

  function updateStatusDom(text) {
    aiStatus = text;
    const el = root?.querySelector('#stk-status-text');
    if (el) el.textContent = text;
  }

  async function sleepInterruptible(ms) {
    const step = 250;
    let left = ms;
    while (left > 0 && !runCancelled) {
      await new Promise(r => setTimeout(r, Math.min(step, left)));
      left -= step;
    }
  }

  function recordToHistory(label) {
    const thumbCanvas = document.createElement('canvas');
    renderStickerFrame(thumbCanvas, { ...currentOpts(), size: 220 }, 0);
    const thumb = thumbCanvas.toDataURL('image/jpeg', 0.8);
    const frameThumbs = [];
    if (aiFrames.length >= 2) {
      const fc = document.createElement('canvas');
      fc.width = 160;
      fc.height = 160;
      const fctx = fc.getContext('2d');
      const step = Math.max(1, Math.floor(aiFrames.length / 10));
      for (let i = 0; i < aiFrames.length && frameThumbs.length < 10; i += step) {
        fctx.clearRect(0, 0, 160, 160);
        fctx.drawImage(aiFrames[i], 0, 0, 160, 160);
        frameThumbs.push(fc.toDataURL('image/jpeg', 0.72));
      }
    }
    const entry = {
      id: 'stk_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 4),
      model: label || `Z-Image ${config.resolution}`,
      prompt: promptText,
      topText,
      bottomText,
      captionTheme,
      fontSize,
      durationMs,
      startImage: lastStartImage,
      thumb,
      frameThumbs,
      createdAt: Date.now()
    };
    history = [entry, ...history].slice(0, 14);
    saveHistory(history);
  }

  /* ---------- Z-Image API: Step 2 (/v1/videos/start-image + poll + authed MP4 -> GIF) ---------- */
  async function runStartImageVideo(prompt, startImageFilename, startedAt) {
    const baseUrl = (config.baseUrl || ZIMAGE_DEFAULT_URL).trim().replace(/\/+$/, '');
    const authHeaders = { 'Authorization': 'Bearer ' + effectiveApiKey(config) };

    updateStatusDom('已提交图生视频任务（5.2 秒 / 124 帧，渲染约 3~5 分钟）…');
    // Strict JSON payload: ONLY prompt and start_image (any other field returns 400!)
    const submitRes = await probeHttp({
      url: resolveZUrl(baseUrl, '/v1/videos/start-image'),
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders },
      body: JSON.stringify({ prompt, start_image: startImageFilename }),
      timeoutMs: 120000
    });
    if (!submitRes?.ok) {
      throw new Error(zimageStatusError(submitRes?.status || 0, submitRes?.body, submitRes?.headers));
    }
    const job = JSON.parse(submitRes.body || '{}');
    const jobId = job?.gateway_job_id || job?.job_id || '';
    const statusPath = job?.status_url || (jobId ? `/v1/videos/jobs/${jobId}` : '');
    const pollSec = Math.max(1, Math.min(30, Number(job?.poll_seconds) || 10));
    if (!statusPath) throw new Error('视频接口未返回任务 ID');

    const statusUrl = resolveZUrl(baseUrl, statusPath);
    const maxWaitMs = 11 * 60 * 1000;
    const pollStart = Date.now();
    let finalVideoUrl = '';
    let finalVideoName = `zvid-${Date.now()}.mp4`;

    while (!runCancelled) {
      const waitedSec = Math.round((Date.now() - pollStart) / 1000);
      if (Date.now() - pollStart > maxWaitMs) {
        throw new Error('图生视频渲染超时（超过 11 分钟），请稍后重试');
      }
      updateStatusDom(`Z-Image 正在渲染 5.2 秒真视频（已等待 ${waitedSec}s，每 ${pollSec}s 轮询）…`);
      await sleepInterruptible(pollSec * 1000);
      if (runCancelled) return false;

      const pollRes = await probeHttp({
        url: statusUrl,
        method: 'GET',
        headers: authHeaders,
        timeoutMs: 30000
      });
      if (!pollRes?.ok) {
        if (pollRes?.status === 503 || pollRes?.status === 429) continue;
        throw new Error(zimageStatusError(pollRes?.status || 0, pollRes?.body, pollRes?.headers));
      }
      const st = JSON.parse(pollRes.body || '{}');
      const state = String(st?.status || '').toLowerCase();
      if (state === 'done' || state === 'completed' || state === 'succeeded') {
        const vItem = st?.data?.[0] || {};
        finalVideoUrl = resolveZUrl(baseUrl, vItem.url || st?.video_url || '');
        if (vItem.filename) finalVideoName = vItem.filename;
        break;
      }
      if (state === 'failed' || state === 'error' || state === 'cancelled') {
        throw new Error(st?.error || st?.detail || `视频渲染失败（${state}）`);
      }
    }
    if (runCancelled) return false;
    if (!finalVideoUrl) throw new Error('视频渲染完成但未返回视频下载地址');

    updateStatusDom('视频渲染完成，正在下载 MP4 并抽取高帧率画面…');
    const dl = await downloadAuthedVideoUrl({
      url: finalVideoUrl,
      headers: authHeaders,
      filename: finalVideoName,
      timeoutMs: 240000
    });
    if (!dl?.ok || !dl.localUrl) throw new Error('视频下载失败：' + (dl?.error || '网络错误'));
    try {
      const vFrames = await extractVideoFramesToCanvases(dl.localUrl, 48, (cur, tot) => {
        updateStatusDom(`正在高帧率抽帧（${cur}/${tot} 帧）…`);
      });
      aiFrames = vFrames;
      aiImage = vFrames[0] || null;
      // 48 frames over 2880ms => 60ms/frame (~16.7 FPS silky video-grade GIF covering full 5.2s!)
      durationMs = 2880;
      recordToHistory(`Z-Image ${vFrames.length}帧视频`);
      appendLog({
        ok: true,
        model: 'Z-Image Video',
        route: '/v1/videos/start-image',
        status: 200,
        elapsedMs: Date.now() - startedAt,
        bodyBytes: dl.bytes || 0,
        prompt,
        detail: `高帧率图生视频转 GIF 成功（${vFrames.length}帧 / ~17 FPS，MP4 ${Math.round((dl.bytes || 0) / 1024)} KB）`
      });
      showToast(`已合成 ${vFrames.length} 帧高帧率丝滑 GIF 表情包`);
      return true;
    } finally {
      dl.revoke?.();
    }
  }

  /* ---------- Z-Image API: Step 1 (/v1/images/generations) + Optional Step 2 ---------- */
  async function generateSticker() {
    const prompt = promptText.trim();
    if (!prompt || aiBusy) {
      if (!prompt) showToast('请先输入提示词', true);
      return;
    }
    const baseUrl = (config.baseUrl || ZIMAGE_DEFAULT_URL).trim().replace(/\/+$/, '');
    const apiKey = effectiveApiKey(config);
    if (!baseUrl || !apiKey) {
      showToast('请点右上角「设置」填写 Z-Image API Key', true);
      openSettingsModal();
      return;
    }

    aiBusy = true;
    runCancelled = false;
    const myRunId = Date.now();
    activeRunId = myRunId;
    lastError = '';
    const startedAt = Date.now();
    const wantVideo = config.mode !== 'image';
    const authHeaders = { 'Authorization': 'Bearer ' + apiKey };
    let lastStatus = 0;
    let lastDetail = '';
    aiStatus = `Z-Image 正在生成首帧高清图（${config.resolution}，冷启动首张可能需 1~3 分钟）…`;
    renderIfMounted();

    try {
      // Strict Z-Image /v1/images/generations payload: ONLY prompt, resolution, optional use_xqyc, sender_id, sender_name
      const bodyObj = { prompt, resolution: config.resolution || '1024x1024' };
      if (config.useXqyc === 'true') bodyObj.use_xqyc = true;
      else if (config.useXqyc === 'false') bodyObj.use_xqyc = false;
      if (config.senderId.trim()) bodyObj.sender_id = config.senderId.trim();
      if (config.senderName.trim()) bodyObj.sender_name = config.senderName.trim();

      const genRes = await probeHttp({
        url: resolveZUrl(baseUrl, '/v1/images/generations'),
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify(bodyObj),
        timeoutMs: 420000
      });
      lastStatus = Number(genRes?.status) || 0;
      if (!genRes?.ok) {
        lastDetail = String(genRes?.body || '').slice(0, 320);
        throw new Error(zimageStatusError(lastStatus, genRes?.body, genRes?.headers));
      }
      const parsed = JSON.parse(genRes.body || '{}');
      const item = parsed?.data?.[0];
      const imgUrl = resolveZUrl(baseUrl, item?.url || item?.url_png || '');
      const filename = item?.filename || '';
      if (!imgUrl) throw new Error('接口未返回图片下载地址');
      if (runCancelled || activeRunId !== myRunId) { if (root) showToast('已停止生成'); return; }

      updateStatusDom('首帧已生成，正在带鉴权下载高清图…');
      const imgDl = await downloadAuthedImageDataUrl({ url: imgUrl, headers: authHeaders, timeoutMs: 180000 });
      if (!imgDl?.ok || !imgDl.dataUrl) throw new Error('图片下载失败：' + (imgDl?.error || '请检查网络'));
      const firstImg = await loadImageFromSrc(imgDl.dataUrl);
      if (runCancelled || activeRunId !== myRunId) { if (root) showToast('已停止生成'); return; }

      lastStartImage = filename || imgUrl;
      aiFrames = [];
      aiImage = firstImg;
      renderIfMounted();

      if (wantVideo) {
        const ok = await runStartImageVideo(prompt, lastStartImage, startedAt);
        if (!ok && runCancelled) showToast('已保留首帧高清图，已停止视频渲染');
      } else {
        recordToHistory(`Z-Image ${config.resolution}`);
        appendLog({
          ok: true,
          model: `Z-Image (${config.resolution})`,
          route: '/v1/images/generations',
          status: lastStatus,
          elapsedMs: Date.now() - startedAt,
          bodyBytes: imgDl.bytes || 0,
          prompt,
          detail: `首帧生图成功（${Math.round((imgDl.bytes || 0) / 1024)} KB，可直接点下方按钮图生视频）`
        });
        showToast('首帧生成完成，可修改动作提示词后点「转 5.2 秒真视频动图」');
      }
    } catch (err) {
      const errMsg = err?.message || 'Z-Image 生成失败';
      lastError = errMsg;
      appendLog({
        ok: false,
        model: 'Z-Image',
        route: wantVideo ? '/v1/videos/start-image' : '/v1/images/generations',
        status: lastStatus,
        elapsedMs: Date.now() - startedAt,
        bodyBytes: 0,
        prompt,
        error: errMsg,
        detail: lastDetail
      });
      showToast('生成失败：' + errMsg, true);
    } finally {
      if (activeRunId === myRunId) {
        aiBusy = false;
        aiStatus = '';
        renderIfMounted();
      }
    }
  }

  async function animateCurrentToVideo() {
    if (!lastStartImage || aiBusy) return;
    if (!effectiveApiKey(config)) {
      showToast('请先在右上角「设置」填写 Z-Image API Key', true);
      openSettingsModal();
      return;
    }
    const prompt = promptText.trim() || '自然生动的微表情与动作变化';
    aiBusy = true;
    runCancelled = false;
    const myRunId = Date.now();
    activeRunId = myRunId;
    lastError = '';
    const startedAt = Date.now();
    aiStatus = '正在提交 Z-Image 图生视频任务…';
    renderIfMounted();
    try {
      const ok = await runStartImageVideo(prompt, lastStartImage, startedAt);
      if (!ok && runCancelled) showToast('已停止视频渲染');
    } catch (err) {
      const errMsg = err?.message || '图生视频失败';
      lastError = errMsg;
      appendLog({
        ok: false,
        model: 'Z-Image Video',
        route: '/v1/videos/start-image',
        status: 0,
        elapsedMs: Date.now() - startedAt,
        bodyBytes: 0,
        prompt,
        error: errMsg
      });
      showToast('图生视频失败：' + errMsg, true);
    } finally {
      if (activeRunId === myRunId) {
        aiBusy = false;
        aiStatus = '';
        renderIfMounted();
      }
    }
  }

  /* ---------- Settings Modal (100% Pure Z-Image Config) ---------- */
  function closeSettingsModal() {
    document.getElementById('stk-cfg-modal')?.remove();
  }

  function openSettingsModal() {
    closeSettingsModal();
    const modal = document.createElement('div');
    modal.id = 'stk-cfg-modal';
    modal.className = 'stk-cfg-modal';
    modal.innerHTML = `
      <div class="stk-cfg-sheet" role="dialog" aria-label="Z-Image 接口设置">
        <div class="card-row-between">
          <h3>Z-Image 接口设置</h3>
          <button type="button" class="text-btn subtle" id="stk-cfg-close">关闭</button>
        </div>

        <label class="field-group">
          <div class="card-row-between">
            <span>服务地址</span>
            <button type="button" class="text-btn" id="stk-z-health">测试连通 (/health)</button>
          </div>
          <input type="url" id="stk-z-url" value="${esc(config.baseUrl)}" placeholder="${ZIMAGE_DEFAULT_URL}" />
        </label>

        <label class="field-group">
          <div class="card-row-between">
            <span>API Key（已内置默认 Key，隐藏保护）</span>
            ${config.customApiKey ? `<button type="button" class="text-btn subtle" id="stk-z-reset-key">恢复内置 Key</button>` : ''}
          </div>
          <input type="password" id="stk-z-key" value="${esc(config.customApiKey)}" placeholder="留空即使用内置 Key；填入新 Key 可覆盖" autocomplete="off" />
        </label>

        <div class="two-col-fields">
          <label class="field-group">
            <span>分辨率档位</span>
            <select id="stk-z-res">
              ${ZIMAGE_RESOLUTIONS.map(r => `<option value="${r.id}" ${config.resolution === r.id ? 'selected' : ''}>${r.label}</option>`).join('')}
            </select>
          </label>
          <label class="field-group">
            <span>自拍 xqyc LoRA</span>
            <select id="stk-z-xqyc">
              <option value="auto" ${config.useXqyc === 'auto' ? 'selected' : ''}>自动（推荐）</option>
              <option value="true" ${config.useXqyc === 'true' ? 'selected' : ''}>强制开启 (0.9)</option>
              <option value="false" ${config.useXqyc === 'false' ? 'selected' : ''}>强制关闭</option>
            </select>
          </label>
        </div>

        <div class="two-col-fields">
          <label class="field-group">
            <span>发起者 ID（选填）</span>
            <input type="text" id="stk-z-sid" value="${esc(config.senderId)}" placeholder="服务方日志显示用" />
          </label>
          <label class="field-group">
            <span>发起者昵称（选填）</span>
            <input type="text" id="stk-z-sname" value="${esc(config.senderName)}" placeholder="服务方日志显示用" />
          </label>
        </div>

        <p class="muted-note">流程：先调 /v1/images/generations 出首帧（15~40s，冷启动 1~3 分钟），再以该首帧调 /v1/videos/start-image 生成 5.2 秒视频（约 3~5 分钟）并自动转成 GIF 表情包。</p>

        <div class="cfg-actions">
          <button type="button" class="accent-sm" id="stk-cfg-save">保存设置</button>
          <button type="button" class="glass-btn" id="stk-cfg-cancel">取消</button>
        </div>
      </div>
    `;
    document.body.appendChild(modal);

    modal.addEventListener('click', e => { if (e.target === modal) closeSettingsModal(); });
    modal.querySelector('#stk-cfg-close').onclick = closeSettingsModal;
    modal.querySelector('#stk-cfg-cancel').onclick = closeSettingsModal;

    modal.querySelector('#stk-z-health').onclick = async () => {
      const u = modal.querySelector('#stk-z-url').value.trim();
      if (!u) { showToast('请先填写服务地址', true); return; }
      showToast('正在检测 /health 连通性…');
      const res = await probeHttp({ url: resolveZUrl(u, '/health'), method: 'GET', timeoutMs: 12000 });
      if (res?.ok) showToast(`Z-Image 服务在线（${res.totalMs || 0}ms）`);
      else showToast(`连接失败：${res?.error || `HTTP ${res?.status || 0}`}`, true);
    };

    modal.querySelector('#stk-z-reset-key')?.addEventListener('click', () => {
      const inp = modal.querySelector('#stk-z-key');
      if (inp) inp.value = '';
      showToast('保存后将恢复使用内置 Key');
    });

    modal.querySelector('#stk-cfg-save').onclick = () => {
      config = {
        ...config,
        baseUrl: modal.querySelector('#stk-z-url').value.trim() || ZIMAGE_DEFAULT_URL,
        customApiKey: modal.querySelector('#stk-z-key').value.trim(),
        resolution: modal.querySelector('#stk-z-res').value || '1024x1024',
        useXqyc: modal.querySelector('#stk-z-xqyc').value || 'auto',
        senderId: modal.querySelector('#stk-z-sid').value.trim(),
        senderName: modal.querySelector('#stk-z-sname').value.trim()
      };
      saveConfig(config);
      closeSettingsModal();
      renderIfMounted();
      showToast('Z-Image 接口设置已保存');
    };
  }

  /* ---------- History & Run Logs Modal ---------- */
  function closeHistoryLogsModal() {
    document.getElementById('stk-log-modal')?.remove();
  }

  async function restoreHistoryItem(item) {
    if (!item) return;
    promptText = item.prompt || '';
    topText = item.topText || '';
    bottomText = item.bottomText || '';
    captionTheme = item.captionTheme || 'classic';
    fontSize = item.fontSize || 'md';
    durationMs = item.durationMs || 1400;
    lastStartImage = item.startImage || '';
    aiFrames = [];
    if (Array.isArray(item.frameThumbs) && item.frameThumbs.length >= 2) {
      for (const src of item.frameThumbs) {
        try { aiFrames.push(await loadImageFromSrc(src)); } catch { /* skip */ }
      }
      aiImage = aiFrames[0] || null;
    } else if (item.thumb) {
      try { aiImage = await loadImageFromSrc(item.thumb); } catch { aiImage = null; }
    } else {
      aiImage = null;
    }
    renderIfMounted();
    showToast(aiFrames.length >= 2 ? `已载入 ${aiFrames.length} 帧动图` : '已载入该表情包');
  }

  function openHistoryLogsModal(initialTab = 'history') {
    closeHistoryLogsModal();
    let activeTab = initialTab;
    const modal = document.createElement('div');
    modal.id = 'stk-log-modal';
    modal.className = 'stk-cfg-modal';
    document.body.appendChild(modal);

    function renderModal() {
      modal.innerHTML = `
        <div class="stk-cfg-sheet" role="dialog" aria-label="生成历史与运行日志">
          <div class="card-row-between">
            <h3>生成历史与运行日志</h3>
            <button type="button" class="text-btn subtle" id="stk-log-close">关闭</button>
          </div>
          <div class="stk-log-tabs">
            <button type="button" class="stk-log-tab ${activeTab === 'history' ? 'active' : ''}" data-log-tab="history">生成历史 (${history.length})</button>
            <button type="button" class="stk-log-tab ${activeTab === 'logs' ? 'active' : ''}" data-log-tab="logs">运行日志 (${logs.length})</button>
          </div>
          ${activeTab === 'history' ? `
            <div class="stk-log-list">
              ${history.length ? history.map(item => `
                <div class="stk-hist-row">
                  <img src="${esc(item.thumb)}" alt="缩略图" />
                  <div class="stk-hist-info">
                    <strong>${esc(item.prompt || item.bottomText || '未命名表情包')}</strong>
                    <small>${esc(item.model || 'Z-Image')} · ${esc(fmtTime(item.createdAt))}</small>
                  </div>
                  <button type="button" class="mini-pill" data-modal-load="${esc(item.id)}">载入</button>
                  <button type="button" class="text-btn danger" data-modal-del="${esc(item.id)}">删</button>
                </div>
              `).join('') : `<p class="muted-note">暂无生成历史</p>`}
            </div>
            ${history.length ? `<div class="cfg-actions"><button type="button" class="glass-btn" id="stk-modal-clear-hist">清空历史</button></div>` : ''}
          ` : `
            <div class="stk-log-list">
              ${logs.length ? logs.map(l => `
                <div class="stk-log-item ${l.ok ? '' : 'is-err'}">
                  <div class="stk-log-head">
                    <span class="stk-log-badge">${l.ok ? '成功' : '失败'}</span>
                    <small>${esc(fmtTime(l.time))} · ${esc(l.route || '')}</small>
                  </div>
                  <div><strong>提示词：</strong>${esc(l.prompt || '')}</div>
                  <small>HTTP ${l.status || 0} · 耗时 ${l.elapsedMs || 0}ms${l.bodyBytes ? ` · ${Math.round(l.bodyBytes / 1024) || 1}KB` : ''}</small>
                  ${l.error ? `<div class="stk-log-detail">${esc(l.error)}${l.detail ? '\n' + esc(l.detail) : ''}</div>` : (l.detail ? `<small>${esc(l.detail)}</small>` : '')}
                </div>
              `).join('') : `<p class="muted-note">暂无运行日志</p>`}
            </div>
            ${logs.length ? `
              <div class="cfg-actions">
                <button type="button" class="accent-sm" id="stk-copy-logs">复制日志</button>
                <button type="button" class="glass-btn" id="stk-clear-logs">清空日志</button>
              </div>
            ` : ''}
          `}
        </div>
      `;

      modal.querySelector('#stk-log-close').onclick = closeHistoryLogsModal;
      modal.querySelectorAll('[data-log-tab]').forEach(btn => {
        btn.onclick = () => { activeTab = btn.dataset.logTab; renderModal(); };
      });
      modal.querySelectorAll('[data-modal-load]').forEach(btn => {
        btn.onclick = async () => {
          const item = history.find(h => h.id === btn.dataset.modalLoad);
          closeHistoryLogsModal();
          await restoreHistoryItem(item);
        };
      });
      modal.querySelectorAll('[data-modal-del]').forEach(btn => {
        btn.onclick = () => {
          history = history.filter(h => h.id !== btn.dataset.modalDel);
          saveHistory(history);
          renderModal();
          renderIfMounted();
        };
      });
      modal.querySelector('#stk-modal-clear-hist')?.addEventListener('click', () => {
        history = [];
        saveHistory(history);
        renderModal();
        renderIfMounted();
        showToast('已清空生成历史');
      });
      modal.querySelector('#stk-clear-logs')?.addEventListener('click', () => {
        logs = [];
        saveLogs(logs);
        renderModal();
        showToast('已清空运行日志');
      });
      modal.querySelector('#stk-copy-logs')?.addEventListener('click', async () => {
        const text = logs.map(l => `[${fmtTime(l.time)}] ${l.ok ? 'OK' : 'ERR'} ${l.route} HTTP=${l.status || 0} ${l.elapsedMs || 0}ms | ${l.prompt} | ${l.error || l.detail || ''}`).join('\n');
        try {
          await navigator.clipboard.writeText(text);
          showToast('已复制运行日志');
        } catch {
          showToast('日志已展示在上方，可直接长按复制');
        }
      });
    }

    modal.addEventListener('click', e => { if (e.target === modal) closeHistoryLogsModal(); });
    renderModal();
  }

  function nextPaint() {
    return new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
  }

  /* ---------- Full-Screen GIF Preview & Export ---------- */
  async function buildStickerBlob() {
    await nextPaint();
    if (aiFrames.length >= 2) {
      // Allow down to 4cs (25 FPS) for silky smooth video-grade GIF playback!
      const delayCs = Math.max(4, Math.min(18, Math.round((durationMs || 2880) / (aiFrames.length * 10))));
      let blob = encodeStickerGifBlob(currentOpts(), aiFrames.length, delayCs, 320);
      // Auto-fit under WeChat/QQ 5MB sticker import limit if high-detail video GIF exceeds 4.6MB
      if (blob.size > 4.6 * 1024 * 1024) {
        blob = encodeStickerGifBlob(currentOpts(), aiFrames.length, delayCs, 256);
      }
      return blob;
    }
    return encodeStickerGifBlob(currentOpts(), 1, 100, 320);
  }

  function closePreviewModal() {
    const m = document.getElementById('stk-preview-modal');
    if (m) {
      const url = m.dataset.blobUrl;
      if (url) URL.revokeObjectURL(url);
      m.remove();
    }
  }

  async function openGifLightbox() {
    if (!hasGeneratedArt() || aiBusy) return;
    closePreviewModal();
    const modal = document.createElement('div');
    modal.id = 'stk-preview-modal';
    modal.className = 'stk-cfg-modal';
    modal.innerHTML = `
      <div class="stk-preview-sheet" role="dialog" aria-label="GIF 表情包全屏预览">
        <div class="card-row-between">
          <span class="stk-preview-meta" id="stk-prev-meta">正在合成 GIF 预览…</span>
          <button type="button" class="text-btn subtle" id="stk-prev-close">关闭</button>
        </div>
        <div class="stk-preview-stage" id="stk-prev-stage">
          <span class="muted-note">合成中…</span>
        </div>
        <div class="cfg-actions">
          <button type="button" class="accent-sm" id="stk-prev-save">保存相册</button>
          <button type="button" class="glass-btn" id="stk-prev-share">发给好友</button>
        </div>
      </div>
    `;
    document.body.appendChild(modal);
    modal.addEventListener('click', e => { if (e.target === modal) closePreviewModal(); });
    modal.querySelector('#stk-prev-close').onclick = closePreviewModal;
    modal.querySelector('#stk-prev-save').onclick = () => { closePreviewModal(); exportSticker('save'); };
    modal.querySelector('#stk-prev-share').onclick = () => { closePreviewModal(); exportSticker('share'); };

    try {
      const blob = await buildStickerBlob();
      if (!modal.isConnected) return;
      const url = URL.createObjectURL(blob);
      modal.dataset.blobUrl = url;
      const kb = Math.max(1, Math.round(blob.size / 1024));
      modal.querySelector('#stk-prev-meta').textContent = `动态 GIF 预览 · ${kb} KB`;
      modal.querySelector('#stk-prev-stage').innerHTML = `<img src="${url}" alt="GIF 预览" />`;
    } catch (err) {
      closePreviewModal();
      showToast('预览失败：' + (err?.message || '请重试'), true);
    }
  }

  async function exportSticker(mode) {
    if (exportBusy || !hasGeneratedArt()) {
      if (!hasGeneratedArt()) showToast('请先生成表情包', true);
      return;
    }
    exportBusy = true;
    renderIfMounted();
    try {
      const blob = await buildStickerBlob();
      const mime = 'image/gif';
      const safeStem = (bottomText || topText || promptText || '表情包').replace(/[\\/:*?"<>|\s]+/g, '').slice(0, 16) || '表情包';
      const filename = `${safeStem}-${Date.now().toString().slice(-4)}.gif`;
      const sizeKb = Math.max(1, Math.round(blob.size / 1024));

      if (hasNativeDocStudio()) {
        const b64 = await blobToBase64(blob);
        const relPath = `docstudio-out/${filename}`;
        await Filesystem.writeFile({ path: relPath, data: b64, directory: Directory.Cache, recursive: true });
        if (mode === 'save') {
          const res = await DocStudio.saveCacheImageToGallery({ path: relPath, filename });
          if (res?.ok) showToast(`已保存动态 GIF（${sizeKb} KB）至「${res.savedPath || '相册 / PocketTools'}」`);
          else showToast(res?.error || '保存失败', true);
        } else {
          const res = await DocStudio.shareFile({ cachePath: relPath, mimeType: mime, title: '分享 GIF 表情包' });
          if (!res?.ok) showToast(res?.error || '无法打开分享面板', true);
        }
      } else if (typeof window.__mockStickerExport === 'function') {
        const head = new Uint8Array(await blob.slice(0, 8).arrayBuffer());
        await window.__mockStickerExport({ mode, filename, mime, size: blob.size, head: Array.from(head) });
        showToast(mode === 'save' ? `已保存 ${filename}（${sizeKb} KB）` : `已调起分享 ${filename}`);
      } else {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        showToast(`已导出 ${filename}（${sizeKb} KB）`);
      }
    } catch (err) {
      showToast(err?.message || '导出失败，请重试', true);
    } finally {
      exportBusy = false;
      renderIfMounted();
    }
  }

  function renderIfMounted() {
    if (root) renderStickerStudio(root);
  }

  function renderStickerStudio(container) {
    root = container;
    config = readConfig();
    const ready = hasGeneratedArt();

    container.innerHTML = `
      <div class="tool-pane stk-pane">
        <div class="stk-topbar">
          <button type="button" class="stk-model-chip" id="stk-model-chip" aria-label="Z-Image 设置">
            <span class="stk-model-dot"></span>
            <span class="stk-model-name">Z-Image · ${esc(config.resolution)}</span>
            <span class="stk-model-caret">▾</span>
          </button>
          <div class="stk-top-btns">
            <button type="button" class="stk-icon-pill" id="stk-open-logs" aria-label="生成历史与运行日志">历史/日志</button>
            <button type="button" class="stk-icon-pill" id="stk-open-cfg" aria-label="Z-Image 设置">⚙ 设置</button>
          </div>
        </div>

        <div class="stk-hero-card">
          <div class="stk-canvas-box">
            ${ready ? `
              <canvas id="stk-canvas" width="512" height="512" title="点击全屏预览 GIF"></canvas>
              <span class="doc-page-badge">${aiFrames.length >= 2 ? `${aiFrames.length}帧 GIF` : '首帧图'}</span>
              <button type="button" class="stk-zoom-hint" id="stk-zoom-btn" aria-label="全屏预览 GIF">放大预览</button>
              <button type="button" class="stk-clear-cur" id="stk-clear-cur" aria-label="删除当前预览" title="删除当前预览">×</button>
            ` : `
              <div class="stk-empty-stage">
                <div class="stk-empty-ico">🎬</div>
                <span>Z-Image 生图 + 5.2 秒图生视频</span>
                <small>输入提示词，一键生成丝滑真视频 GIF 表情包</small>
              </div>
            `}
            ${aiBusy ? `
              <div class="stk-loading-mask">
                <span id="stk-status-text">${esc(aiStatus || '正在生成…')}</span>
                <button type="button" class="mini-pill" id="stk-abort-btn">停止</button>
              </div>
            ` : ''}
          </div>

          ${ready ? `
            <div class="stk-action-dock">
              <button type="button" class="stk-dock-btn primary" id="stk-save-btn" ${exportBusy || aiBusy ? 'disabled' : ''}>${exportBusy ? '编码中…' : '保存相册'}</button>
              <button type="button" class="stk-dock-btn" id="stk-share-btn" ${exportBusy || aiBusy ? 'disabled' : ''}>${exportBusy ? '请稍候…' : '发给好友'}</button>
              <button type="button" class="stk-dock-btn ${showTweaks ? 'active' : ''}" id="stk-tweak-toggle">${showTweaks ? '完成微调' : '配文/微调'}</button>
            </div>
            ${lastStartImage && aiFrames.length < 2 ? `
              <button type="button" class="stk-dock-btn active" id="stk-z-animate-btn" ${aiBusy ? 'disabled' : ''}>🎬 用当前首帧生成 5.2 秒真视频动图</button>
            ` : ''}
            ${showTweaks ? `
              <div class="field-stack stk-tweak-body">
                <div class="card-row-between">
                  <span class="stk-tweak-title">配文与播放速度</span>
                  ${(topText || bottomText) ? `<button type="button" class="text-btn subtle" id="stk-clear-caption">清除配文</button>` : ''}
                </div>
                <div class="two-col-fields">
                  <label class="field-group">
                    <span>顶部配文</span>
                    <input type="text" id="stk-top-inp" value="${esc(topText)}" placeholder="可选" />
                  </label>
                  <label class="field-group">
                    <span>底部配文</span>
                    <input type="text" id="stk-bot-inp" value="${esc(bottomText)}" placeholder="可选" />
                  </label>
                </div>
                <div class="stk-opt-line">
                  <span class="stk-opt-lbl">字色</span>
                  <div class="doc-filter-strip">
                    ${CAPTION_THEMES.map(c => `
                      <button type="button" class="doc-filter-pill ${captionTheme === c.id ? 'active' : ''}" data-stk-ctheme="${c.id}">${c.label}</button>
                    `).join('')}
                  </div>
                </div>
                <div class="stk-opt-line">
                  <span class="stk-opt-lbl">字号</span>
                  <div class="doc-filter-strip">
                    <button type="button" class="doc-filter-pill ${fontSize === 'sm' ? 'active' : ''}" data-stk-fs="sm">小</button>
                    <button type="button" class="doc-filter-pill ${fontSize === 'md' ? 'active' : ''}" data-stk-fs="md">中</button>
                    <button type="button" class="doc-filter-pill ${fontSize === 'lg' ? 'active' : ''}" data-stk-fs="lg">大</button>
                  </div>
                </div>
                ${aiFrames.length >= 2 ? `
                  <div class="stk-opt-line">
                    <span class="stk-opt-lbl">帧率</span>
                    <div class="doc-filter-strip">
                      <button type="button" class="doc-filter-pill ${durationMs >= 3200 ? 'active' : ''}" data-stk-spd="3600">柔和 (12 FPS)</button>
                      <button type="button" class="doc-filter-pill ${durationMs > 2100 && durationMs < 3200 ? 'active' : ''}" data-stk-spd="2700">丝滑 (17 FPS)</button>
                      <button type="button" class="doc-filter-pill ${durationMs <= 2100 ? 'active' : ''}" data-stk-spd="1800">极速 (25 FPS)</button>
                    </div>
                  </div>
                ` : ''}
              </div>
            ` : ''}
          ` : ''}
        </div>

        <div class="stk-composer-card">
          <div class="stk-prompt-wrap">
            <textarea id="stk-prompt-inp" rows="2" placeholder="输入提示词，例如：小猫慢慢转头看向镜头，尾巴轻摆…">${esc(promptText)}</textarea>
            ${promptText ? `<button type="button" class="stk-prompt-clr" id="stk-clear-prompt" aria-label="清空提示词">×</button>` : ''}
          </div>
          <div class="stk-frame-picker" role="group" aria-label="Z-Image 生成模式">
            <span class="stk-frame-lbl">生成模式</span>
            <div class="stk-frame-pills" style="grid-template-columns:1fr 1fr">
              <button type="button" class="stk-frame-pill ${config.mode !== 'video' ? 'active' : ''}" data-stk-zmode="image" ${aiBusy ? 'disabled' : ''}>🖼️ 先出首帧图</button>
              <button type="button" class="stk-frame-pill ${config.mode === 'video' ? 'active' : ''}" data-stk-zmode="video" ${aiBusy ? 'disabled' : ''}>🎬 真视频动图</button>
            </div>
          </div>
          ${lastError ? `
            <div class="stk-err-bar">
              <span>${esc(lastError)}</span>
              <button type="button" class="text-btn" id="stk-err-log-btn">查看日志</button>
            </div>
          ` : ''}
          <button type="button" class="stk-gen-primary" id="stk-gen-btn" ${aiBusy ? 'disabled' : ''}>
            ${aiBusy ? '正在生成中…' : (config.mode !== 'image' ? '🎬 生成真视频 GIF 表情包' : '🖼️ 生成高清首帧图')}
          </button>
        </div>

        ${history.length ? `
          <div class="stk-recent-card">
            <div class="card-row-between">
              <span class="stk-recent-title">最近生成 (${history.length})</span>
              <button type="button" class="text-btn subtle" id="stk-clear-hist">清空</button>
            </div>
            <div class="stk-hist-strip">
              ${history.slice(0, 10).map(item => `
                <div class="stk-hist-item">
                  <button type="button" class="stk-hist-thumb" data-stk-load="${esc(item.id)}" aria-label="载入表情包">
                    <img src="${esc(item.thumb)}" alt="${esc(item.bottomText || '表情包')}" />
                    <span class="doc-page-badge">${item.frameThumbs?.length >= 2 ? `${item.frameThumbs.length}帧` : 'GIF'}</span>
                  </button>
                  <button type="button" class="stk-hist-x" data-stk-del="${esc(item.id)}" aria-label="删除">×</button>
                </div>
              `).join('')}
            </div>
          </div>
        ` : ''}
      </div>
    `;

    bindEvents(container);
    paintPreview();
  }

  function bindEvents(container) {
    container.querySelector('#stk-model-chip')?.addEventListener('click', openSettingsModal);
    container.querySelector('#stk-open-logs')?.addEventListener('click', () => openHistoryLogsModal('history'));
    container.querySelector('#stk-open-cfg')?.addEventListener('click', openSettingsModal);
    container.querySelector('#stk-canvas')?.addEventListener('click', openGifLightbox);
    container.querySelector('#stk-zoom-btn')?.addEventListener('click', openGifLightbox);
    container.querySelector('#stk-clear-cur')?.addEventListener('click', clearCurrentSticker);
    container.querySelector('#stk-clear-prompt')?.addEventListener('click', () => {
      promptText = '';
      renderStickerStudio(container);
      container.querySelector('#stk-prompt-inp')?.focus();
    });
    container.querySelector('#stk-err-log-btn')?.addEventListener('click', () => openHistoryLogsModal('logs'));
    container.querySelector('#stk-clear-caption')?.addEventListener('click', () => {
      topText = '';
      bottomText = '';
      renderStickerStudio(container);
    });
    container.querySelector('#stk-abort-btn')?.addEventListener('click', () => { runCancelled = true; });
    container.querySelector('#stk-prompt-inp')?.addEventListener('input', e => {
      const had = Boolean(promptText);
      promptText = e.target.value;
      const nowHas = Boolean(promptText);
      if (had !== nowHas) {
        const clr = container.querySelector('#stk-clear-prompt');
        if (nowHas && !clr) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.id = 'stk-clear-prompt';
          btn.className = 'stk-prompt-clr';
          btn.setAttribute('aria-label', '清空提示词');
          btn.textContent = '×';
          btn.onclick = () => { promptText = ''; renderStickerStudio(container); container.querySelector('#stk-prompt-inp')?.focus(); };
          container.querySelector('.stk-prompt-wrap')?.appendChild(btn);
        } else if (!nowHas && clr) {
          clr.remove();
        }
      }
    });
    container.querySelector('#stk-gen-btn')?.addEventListener('click', generateSticker);
    container.querySelector('#stk-z-animate-btn')?.addEventListener('click', animateCurrentToVideo);
    container.querySelector('#stk-save-btn')?.addEventListener('click', () => exportSticker('save'));
    container.querySelector('#stk-share-btn')?.addEventListener('click', () => exportSticker('share'));
    container.querySelectorAll('[data-stk-zmode]').forEach(btn => {
      btn.onclick = () => {
        config = { ...config, mode: btn.dataset.stkZmode === 'image' ? 'image' : 'video' };
        saveConfig(config);
        renderStickerStudio(container);
      };
    });
    container.querySelector('#stk-tweak-toggle')?.addEventListener('click', () => {
      showTweaks = !showTweaks;
      renderStickerStudio(container);
    });
    container.querySelector('#stk-top-inp')?.addEventListener('input', e => { topText = e.target.value; paintPreview(); });
    container.querySelector('#stk-bot-inp')?.addEventListener('input', e => { bottomText = e.target.value; paintPreview(); });
    container.querySelectorAll('[data-stk-ctheme]').forEach(btn => {
      btn.onclick = () => { captionTheme = btn.dataset.stkCtheme; renderStickerStudio(container); };
    });
    container.querySelectorAll('[data-stk-fs]').forEach(btn => {
      btn.onclick = () => { fontSize = btn.dataset.stkFs; renderStickerStudio(container); };
    });
    container.querySelectorAll('[data-stk-spd]').forEach(btn => {
      btn.onclick = () => { durationMs = Number(btn.dataset.stkSpd) || 1400; renderStickerStudio(container); };
    });
    container.querySelectorAll('[data-stk-load]').forEach(btn => {
      btn.onclick = async () => {
        const item = history.find(h => h.id === btn.dataset.stkLoad);
        await restoreHistoryItem(item);
      };
    });
    container.querySelectorAll('[data-stk-del]').forEach(btn => {
      btn.onclick = () => {
        history = history.filter(h => h.id !== btn.dataset.stkDel);
        saveHistory(history);
        renderStickerStudio(container);
      };
    });
    container.querySelector('#stk-clear-hist')?.addEventListener('click', () => {
      history = [];
      saveHistory(history);
      renderStickerStudio(container);
      showToast('已清空最近生成');
    });
  }

  return {
    renderStickerStudio,
    unmountStickerStudio() {
      runCancelled = true;
      activeRunId = 0;
      aiBusy = false;
      closeSettingsModal();
      closeHistoryLogsModal();
      closePreviewModal();
      stopAnim();
      root = null;
    }
  };
}
