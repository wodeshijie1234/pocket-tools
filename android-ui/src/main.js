import {readPreferences, savePreferences} from './preferences.js';
import {initCrop} from './crop.js';
import {readGif, listGifs} from './library.js';
import './features.css';
import { initTasks } from './tasks.js';
import { initHistory } from './history.js';

import { Directory, Filesystem } from '@capacitor/filesystem';
import { registerPlugin } from '@capacitor/core';
import { initWorkshop } from './workshop.js';
import { createIcons, House, Grid2x2, Settings2, ArrowRight, MessagesSquare, Gauge, Activity, Globe, ShieldCheck, QrCode, CalendarDays, Trophy, Plus, Minus, ListVideo, Share2, Play, Pause, Check, X, ChevronDown, ChevronLeft, ChevronRight, File as FileIcon, SlidersHorizontal, Replace, Trash2, History, Clapperboard, Video, Film, Flame, Images, Crop, Sparkles, Star } from 'lucide';
import './style.css';
import './voyage-theme.css';
import './chengkong.css';
import './settings.css';
import {initPreferences,applyTheme} from './system-preferences.js';
import {showChangelogModal} from './release-notes.js';
import {scheduleStartupOtaCheck} from './ota-updater.js';
import {installDiagHooks} from './app-diag.js';
installDiagHooks();
initPreferences();

const $ = selector => document.querySelector(selector);
const WECHAT_LIMIT = 10 * 1048576;
const icons = { House, Grid2x2, Settings2, ArrowRight, MessagesSquare, Gauge, Activity, Globe, ShieldCheck, QrCode, CalendarDays, Trophy, Plus, Minus, ListVideo, Share2, Play, Pause, Check, X, ChevronDown, ChevronLeft, ChevronRight, File: FileIcon, SlidersHorizontal, Replace, Trash2, History, Clapperboard, Video, Film, Flame, Images, Crop, Sparkles, Star };
const GifFileShare = registerPlugin('GifFileShare');
createIcons({icons, attrs: {'stroke-width': 1.8}});

async function showLaunchPoster() {
  const splash = $('#splash');
  const poster = new Image();
  poster.src = '/voyage.webp';
  // Never leave the app blocked if the local image fails to decode.
  let timeout;
  try {
    await Promise.race([poster.decode(), new Promise(resolve => { timeout = setTimeout(resolve,1500); })]);
  } catch { /* The opaque background also works without artwork. */ }
  finally { clearTimeout(timeout); }
  requestAnimationFrame(() => {
    splash.classList.add('ready');
    setTimeout(() => {
      window.dispatchEvent(new Event('frame-start-page'));
      document.documentElement.classList.remove('launching');
      applyTheme();
      splash.classList.add('out');
    },2680);
    setTimeout(() => {
      splash.remove();
      $('#app').inert = false;
      window.dispatchEvent(new Event('frame-ready'));
      showChangelogModal({ auto: true });
      scheduleStartupOtaCheck({ showToast });
      // Auto-arm background always-on wake-word standby if enabled by user
      try {
        const wakeRaw = JSON.parse(localStorage.getItem('pocket.voice.wake_word.v1') || 'null');
        if (wakeRaw?.enabled && Array.isArray(window.Capacitor?.PluginHeaders) && window.Capacitor.PluginHeaders.some(p => p.name === 'PhoneAgent')) {
          const pa = registerPlugin('PhoneAgent');
          pa.setWakeWordConfig?.({ enabled: true, phrase: String(wakeRaw.phrase || '小袋小袋').trim() || '小袋小袋' }).catch?.(() => {});
        }
      } catch { /* ignore */ }
    },3000);
  });
}
showLaunchPoster();

const fileInput = $('#file-input');
const video = $('#video');
const gifPreview = $('#gif-preview');
const emptyState = $('#empty-state');
const makeButton = $('#make-button');
const startRange = $('#start-range');
const endRange = $('#end-range');
const startInput = $('#start-time');
const endInput = $('#end-time');
let sourceUrl = '';
let gifUrl = '';
let gifBlob = null;
let currentRecord = null;
let sourceFile = null;
let mediaDuration = 0;
const fpsInput = $('#fps-range');
const preferences=readPreferences();
fpsInput.value=preferences.fps;
$('#size-select').value=preferences.size;
$('#limit-select').value=preferences.limit;
let fps = preferences.fps;
let autoFps = preferences.fpsMode === 'auto';
$('#fps-mode').value = autoFps ? 'auto' : 'manual';
let fitMode = preferences.fit;
for(const button of document.querySelectorAll('[data-fit]')) { const selected=button.dataset.fit===fitMode;button.classList.toggle('selected',selected);button.setAttribute('aria-pressed',String(selected)); }
let showGif = false;
let selection = [];
let editingJob = null;
let submitting = false;
let editVersion = 0;
const toast = $('#toast');
let toastTimer;
let cancelFilmstrip = () => {};
let loadVersion = 0;
const cropper=initCrop({video,onChange:invalidateResult});
function rememberSettings() {
  savePreferences({fps,fpsMode:autoFps ? 'auto' : 'manual',size:$('#size-select').value,limit:$('#limit-select').value,fit:fitMode});
}

// Decode small timeline thumbnails separately, keeping the preview/playback untouched.
async function buildFilmstrip(url, duration) {
  cancelFilmstrip();
  const strip = $('#filmstrip');
  strip.replaceChildren();
  strip.classList.remove('ready');
  const decoder = document.createElement('video');
  decoder.muted = true;
  decoder.playsInline = true;
  decoder.preload = 'auto';
  let cancelled = false;
  let abortWait = () => {};
  const clean = () => { decoder.removeAttribute('src'); decoder.load(); };
  cancelFilmstrip = () => { cancelled = true; abortWait(); clean(); };
  const waitFor = (event) => new Promise((resolve, reject) => {
    const done = (error) => {
      clearTimeout(timer);
      decoder.removeEventListener(event, success);
      decoder.removeEventListener('error', failure);
      abortWait = () => {};
      error ? reject(error) : resolve();
    };
    const success = () => done();
    const failure = () => done(new Error('Timeline unavailable'));
    const timer = setTimeout(failure, 5000);
    abortWait = failure;
    decoder.addEventListener(event, success, { once: true });
    decoder.addEventListener('error', failure, { once: true });
  });
  try {
    const loaded = waitFor('loadeddata');
    decoder.src = url;
    await loaded;
    if (cancelled) return;
    for (let i = 0; i < 10; i++) {
      const time = Math.min(Math.max(0, duration - 0.05), duration * (i + 0.5) / 10);
      if (Math.abs(decoder.currentTime - time) > 0.01) {
        const sought = waitFor('seeked');
        decoder.currentTime = time;
        await sought;
      }
      if (cancelled) return;
      const frame = document.createElement('canvas');
      frame.width = 96;
      frame.height = 104;
      const context = frame.getContext('2d');
      const scale = Math.max(frame.width / decoder.videoWidth, frame.height / decoder.videoHeight);
      const width = decoder.videoWidth * scale;
      const height = decoder.videoHeight * scale;
      context.drawImage(decoder, (frame.width - width) / 2, (frame.height - height) / 2, width, height);
      strip.append(frame);
    }
    strip.classList.add('ready');
  } catch { /* Timeline failure must not block importing or converting a video. */ }
  finally { clean(); }
}

$('.advanced-toggle').addEventListener('click', () => {
  const button = $('.advanced-toggle');
  const expanded = button.getAttribute('aria-expanded') !== 'true';
  button.setAttribute('aria-expanded', String(expanded));
  $('.advanced-settings').classList.toggle('expanded', expanded);
  $('#advanced-content').inert = !expanded;
  if (expanded) revealOptions();
  else if (window.scrollY > 0) window.scrollTo({ top: 0, behavior: 'smooth' });
});

// Follow the expanding sheet so its controls never end up behind the fixed action.
function revealOptions() {
  if (!matchMedia('(max-width: 799px)').matches) return;
  const start = performance.now();
  function follow(now) {
    if (!$('.advanced-settings').classList.contains('expanded')) return;
    const bottom = $('#advanced-content').getBoundingClientRect().bottom;
    const overlap = bottom - Math.min($('.action-dock').getBoundingClientRect().top, $('.tabs').getBoundingClientRect().top) + 26;
    if (overlap > 0.5) window.scrollBy(0, Math.ceil(overlap));
    if (now - start < 360) requestAnimationFrame(follow);
  }
  requestAnimationFrame(follow);
}

const setIcon = (button, icon, title) => {
  button.innerHTML = `<i data-lucide="${icon}"></i>`;
  if (title) { button.title = title; button.setAttribute('aria-label', title); }
  createIcons({ icons, attrs: { 'stroke-width': 1.8 } });
};

function showToast(message, isError = false) {
  const active = [...document.querySelectorAll('dialog[open]')].at(-1) || $('#app');
  if (toast.parentElement !== active) active.append(toast);
  toast.querySelector('span').textContent = message;
  toast.classList.toggle('error', isError);
  toast.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('visible'), 4200);
}

function formatTime(seconds) {
  if (!Number.isFinite(seconds)) return '00:00';
  const whole = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(whole / 60)).padStart(2, '0')}:${String(whole % 60).padStart(2, '0')}`;
}

function syncChipsAndScenes() {
  const modeVal = autoFps ? 'auto' : 'manual';
  const sizeVal = $('#size-select').value;
  const limitVal = $('#limit-select').value;
  $('#fps-mode').value = modeVal;
  document.querySelectorAll('[data-chip-for]').forEach(group => {
    const current = $('#' + group.dataset.chipFor).value;
    group.querySelectorAll('button[data-val]').forEach(btn => {
      const on = btn.dataset.val === current;
      btn.classList.toggle('selected', on);
      btn.setAttribute('aria-pressed', String(on));
    });
  });
  const dimNote = $('#size-dimension-note');
  if (dimNote) {
    dimNote.textContent = sizeVal === 'original'
      ? (video.videoWidth ? `${video.videoWidth} × ${video.videoHeight}` : '保持原片比例')
      : `${sizeVal} × ${sizeVal} px`;
  }
  const limitNote = $('#limit-mode-note');
  if (limitNote) limitNote.textContent = limitVal === 'auto' ? '自动平衡画质与体积' : '严格锁定上限';
  const activeScene = sizeVal === 'original' && limitVal === 'auto' ? 'smart'
    : sizeVal === '320' && limitVal === '1' ? 'sticker'
    : sizeVal === 'original' && limitVal === '50' ? 'hd' : '';
  document.querySelectorAll('.scene-pill').forEach(pill => {
    const on = pill.dataset.scene === activeScene;
    pill.classList.toggle('selected', on);
    pill.setAttribute('aria-pressed', String(on));
  });
}

function updateTrimUI() {
  const start = Number(startRange.value);
  const end = Number(endRange.value);
  const duration = Math.max(0, end - start);
  startInput.value = start.toFixed(1);
  endInput.value = end.toFixed(1);
  const original = $('#size-select').value === 'original';
  const sizeLabel = original ? ($('#limit-select').value==='auto' ? '原比例' : '原图') : `${$('#size-select').value} px`;
  $('#size-select option[value=original]').textContent = $('#limit-select').value==='auto' ? '原比例 · 智能尺寸' : (video.videoWidth ? `原图 · ${video.videoWidth}×${video.videoHeight}` : '原图');
  $('.crop-switch').hidden = original;
  const limitValue = $('#limit-select').value;
  const automatic = limitValue === 'auto';
  $('#advanced-summary').textContent = sizeLabel + ' · ' + (automatic ? '智能推荐' : limitValue + ' MB');
  $('#limit-hint').textContent = automatic
    ? '保留画面比例并智能匹配尺寸，兼顾清晰度与分享体积。'
    : '严格控制在 ' + limitValue + ' MB 内，保留所选尺寸和帧率。';
  $('.fps-control').hidden = autoFps;
  $('#fps-value').hidden = autoFps;
  $('#fps-note').textContent = fps;
  fpsInput.style.setProperty('--fill', (fps - Number(fpsInput.min)) / (Number(fpsInput.max) - Number(fpsInput.min)) * 100 + '%');
  fpsInput.setAttribute('aria-valuetext', fps + ' 帧每秒');
  $('#fps-minus').disabled = fps <= Number(fpsInput.min);
  $('#fps-plus').disabled = fps >= Number(fpsInput.max);
  $('#fps-hint').textContent = autoFps ? '根据画面运动选择帧率，保持正常播放速度。' : '保持所选帧率，不会为缩小体积自动降帧。';
  syncChipsAndScenes();
  makeButton.querySelector('span').textContent = editingJob ? '查看任务' : gifBlob ? '重新生成' : selection.length > 1 ? '批量生成 · ' + selection.length + ' 个' : '生成 GIF';
  $('#clip-duration').textContent = `${duration.toFixed(1)} 秒`;
  const min = Number(startRange.min);
  const max = Number(startRange.max);
  const left = ((start - min) / (max - min)) * 100;
  const right = ((end - min) / (max - min)) * 100;
  $('.trim-track').style.setProperty('--trim-start', `${left}%`);
  $('.trim-track').style.setProperty('--trim-end', `${right}%`);

  makeButton.disabled = !sourceFile || !mediaDuration || duration < 0.2999 || submitting;
}

function setTrim(which, value) {
  const minGap = 0.3;
  const val = Math.min(mediaDuration, Math.max(0, Number(value) || 0));
  if (which === 'start') {
    const maxStart = Math.max(0, Number(endRange.value) - minGap);
    startRange.value = Math.min(val, maxStart).toFixed(1);
  } else {
    const minEnd = Math.min(mediaDuration, Number(startRange.value) + minGap);
    endRange.value = Math.max(minEnd, val).toFixed(1);
  }
  invalidateResult();
}

function showPreview(mode) {
  showGif = mode === 'gif' && Boolean(gifUrl);
  if (showGif) video.pause();
  $('#play-button').disabled = showGif;
  $('#play-range').disabled = showGif;
  $('#preview-toggle').disabled = !gifUrl;
  video.hidden = showGif || !sourceFile;
  gifPreview.hidden = !showGif;
  $('#preview-toggle').textContent = showGif ? '看原片' : '看动图';
  const badge = $('#result-badge');
  if (badge) {
    badge.hidden = !gifUrl;
    badge.textContent = showGif ? 'GIF 成品 · 点此看原片' : '原视频 · 点此看动图';
  }
  document.body.classList.toggle('show-gif', showGif);
}

function clearResult() {
  currentRecord = null;
  gifBlob = null;
  if (gifUrl) {
    const previous = gifUrl;
    setTimeout(() => {
      if (gifPreview.src === previous) gifPreview.removeAttribute('src');
      URL.revokeObjectURL(previous);
    }, 320);
  }
  gifUrl = '';
  $('#result-strip').hidden = true;
  $('#result-note').hidden = true;
  $('#share-button').hidden = true;
  $('#share-button').disabled = true;
  document.body.classList.remove('has-result');
  $('#progress-box').hidden = true;
  showPreview('video');
}

function invalidateResult() {
  editVersion++;
  editingJob = null;
  rememberSettings();
  $('#progress-box').hidden = true;
  if (gifBlob) clearResult();
  updateTrimUI();
}

function loadFiles(files) {
  const file = files[0];
  if (!file) return;
  if (files.some(f => !f.type.startsWith('video/') && !/\.(mp4|mov|webm|m4v)$/i.test(f.name))) {
    resetApp();
    showToast('请选择 MP4、MOV 或 WEBM 视频。', true);
    return;
  }
  if (files.some(f => f.size > 200 * 1024 * 1024)) {
    resetApp();
    showToast('视频超过 200 MB，请选择较小的文件。', true);
    return;
  }
  historyUI.setTab('maker');
  window.dispatchEvent(new Event('frame-video-loaded'));
  selection = files;
  cropper.reset();
  editVersion++;
  editingJob = null;
  $('#batch-note').hidden = files.length<2;
  $('#batch-note').textContent = '共 ' + files.length + ' 个 · 使用相同时间段和设置';
  ++loadVersion;
  cancelFilmstrip();
  video.pause();
  $('#editor-reveal').inert = true;
  if (sourceUrl) URL.revokeObjectURL(sourceUrl);
  clearResult();
  sourceFile = file;
  mediaDuration = 0;
  makeButton.disabled = true;
  sourceUrl = URL.createObjectURL(file);
  video.src = sourceUrl;
  fileInput.value = '';
  window.scrollTo(0, 0);
  $('#filmstrip').classList.remove('ready');
  video.hidden = false;
  gifPreview.hidden = true;
  emptyState.hidden = true;
  document.body.classList.add('has-source');
  historyUI.syncNav();
  document.body.classList.add('loading-source');
  $('#file-name').textContent = file.name;
  $('#replace-button').hidden = false;
  video.onloadeddata = () => {
    mediaDuration = Number.isFinite(video.duration) ? video.duration : 0;
    if (!mediaDuration || mediaDuration < .3) {
      showToast('请使用时长至少 0.3 秒的有效视频。', true);
      resetApp();
      return;
    }
    $('#size-select option[value=original]').textContent = `原图 · ${video.videoWidth}×${video.videoHeight}`;
    const meta = $('#source-meta');
    if (meta) { meta.textContent = `${video.videoWidth}×${video.videoHeight} · ${mediaDuration.toFixed(1)}s`; meta.hidden = false; }
    const trimMax = Math.min(mediaDuration,20).toFixed(1);
    startRange.max = trimMax;
    endRange.max = trimMax;
    startRange.value = '0';
    endRange.value = Math.min(5, mediaDuration).toFixed(1);
    startInput.max = trimMax;
    endInput.max = trimMax;
    $('#media-duration').textContent = formatTime(mediaDuration);
    $('#play-range').max = mediaDuration;
    $('#play-range').value = 0;
    updatePlayhead();
    updateTrimUI();
    showPreview('video');
    document.body.classList.remove('loading-source');
    $('#editor-reveal').inert = false;
    buildFilmstrip(sourceUrl, Number(trimMax));
  };
  video.onerror = () => { resetApp(); showToast('无法读取这个视频，请尝试其他 MP4 视频。', true); };
}

function resetApp() {
  editVersion++;
  selection = [];
  cropper.reset();
  editingJob = null;
  clearResult();
  ++loadVersion;
  cancelFilmstrip();
  if (sourceUrl) URL.revokeObjectURL(sourceUrl);
  sourceUrl = '';
  sourceFile = null;
  mediaDuration = 0;
  $('#size-select option[value=original]').textContent = '原图';
  if ($('#source-meta')) $('#source-meta').hidden = true;
  video.pause();
  video.onloadeddata = video.onerror = null;
  const resetVersion = loadVersion;
  setTimeout(() => {
    if (resetVersion === loadVersion) { video.removeAttribute('src'); video.load(); $('#filmstrip').replaceChildren(); }
  }, 300);
  video.hidden = true;
  emptyState.hidden = false;
  document.body.classList.remove('has-source', 'loading-source');
  historyUI.syncNav();
  if ($('.advanced-settings').classList.contains('expanded')) $('.advanced-toggle').click();
  window.scrollTo(0, 0);
  $('#replace-button').hidden = true;
  $('#editor-reveal').inert = true;
  $('#progress-box').hidden = true;
  $('#play-time').textContent = '00:00';

  makeButton.disabled = true;
  fileInput.value = '';
}

function seekTo(time) {
  if (!video.seeking && video.readyState >= 2 && Math.abs(video.currentTime - time) < 0.0005) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { video.removeEventListener('seeked', onSeeked); reject(new Error('视频跳转超时，请换一个视频再试。')); }, 8000);
    const onSeeked = () => { clearTimeout(timeout); resolve(); };
    video.addEventListener('seeked', onSeeked, { once: true });
    video.currentTime = time;
  });
}

function setProgress(value, label) {
  $('#progress-value').textContent = `${value}%`;
  $('#progress-label').textContent = label;
  $('#progress-bar').style.width = `${value}%`;
  $('#progress-track').setAttribute('aria-valuenow', String(value));
}

async function convert() {
  if (editingJob) { historyUI.setTab('tasks'); return; }
  if (!sourceFile || submitting || !video.videoWidth) return;
  const start = Number(startRange.value);
  const seconds = Number(endRange.value) - start;
  if (seconds < .2999 || seconds > 20) {
    showToast('片段长度需在 0.3 到 20 秒之间。',true);
    return;
  }
  const version = ++editVersion;
  const jobs = selection.map(file => ({...jobOptions(),name:file.name,filename:makeOutputName(file)}));
  video.pause();
  clearResult();
  submitting = true;
  updateTrimUI();
  try {
    const id = await tasks.submit(jobs);
    if (editVersion === version) {
      editingJob = id;
      $('#progress-box').hidden = false;
      setProgress(0,'已添加任务');
    }
  } catch (error) { showToast(error.message || '添加任务失败',true); }
  finally { submitting = false; updateTrimUI(); }
}

function onResult(job,id,blob) {
  if (editingJob !== job.jobId) return;
  editingJob = null;
  clearResult();
  currentRecord = id;
  gifBlob = blob;
  gifUrl = URL.createObjectURL(blob);
  gifPreview.src = gifUrl;
  const sizeText = blob.size >= 1048576 ? (blob.size / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.ceil(blob.size / 1024)) + ' KB';
  $('#result-details').textContent = job.width + ' × ' + job.height + ' · ' + sizeText + ' · ' + job.rate.toFixed(1) + ' fps';
  const overThreshold = blob.size > WECHAT_LIMIT;
  $('#result-note').hidden = !overThreshold;
  $('#result-note').textContent = '当前为高清大文件 · 点分享可生成较小副本';
  $('#result-strip').hidden = false;
  $('#share-button').hidden = false;
  $('#share-button').disabled = false;
  document.body.classList.add('has-result');
  showPreview('gif');
  updateTrimUI();
  refreshHomeCount();
}

$('#select-button').addEventListener('click', (event) => { event.stopPropagation(); fileInput.click(); });
$('#replace-button').addEventListener('click', () => fileInput.click());
$('#add-task').addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => loadFiles(Array.from(fileInput.files || [])));
$('#reset-button').addEventListener('click', resetApp);
startRange.addEventListener('input', () => { setTrim('start', startRange.value); video.currentTime = Number(startRange.value); });
endRange.addEventListener('input', () => { setTrim('end', endRange.value); video.currentTime = Math.max(0, Number(endRange.value) - 0.04); });
startInput.addEventListener('change', () => setTrim('start', startInput.value));
endInput.addEventListener('change', () => setTrim('end', endInput.value));

fpsInput.addEventListener('input', () => {
  if (fps === Number(fpsInput.value)) return;
  fps = Number(fpsInput.value);
  invalidateResult();
});
for (const direction of ['minus','plus']) {
  $('#fps-' + direction).addEventListener('click', () => {
    direction === 'plus' ? fpsInput.stepUp() : fpsInput.stepDown();
    fpsInput.dispatchEvent(new Event('input'));
  });
}
document.querySelectorAll('[data-fit]').forEach((button) => button.addEventListener('click', () => {
  fitMode = button.dataset.fit;
  invalidateResult();
  document.querySelectorAll('[data-fit]').forEach((item) => { const selected = item === button; item.classList.toggle('selected', selected); item.setAttribute('aria-pressed', String(selected)); });
}));
$('#size-select').addEventListener('change', () => { invalidateResult(); revealOptions(); });
$('#limit-select').addEventListener('change', invalidateResult);
$('#fps-mode').addEventListener('change', () => { autoFps = $('#fps-mode').value === 'auto'; invalidateResult(); revealOptions(); });
document.querySelectorAll('[data-chip-for]').forEach(group => {
  group.querySelectorAll('button[data-val]').forEach(btn => {
    btn.addEventListener('click', () => {
      const sel = $('#' + group.dataset.chipFor);
      if (sel.value === btn.dataset.val) return;
      sel.value = btn.dataset.val;
      sel.dispatchEvent(new Event('change'));
    });
  });
});
document.querySelectorAll('.scene-pill').forEach(pill => {
  pill.addEventListener('click', () => {
    const scene = pill.dataset.scene;
    autoFps = true;
    $('#fps-mode').value = 'auto';
    if (scene === 'smart') { $('#size-select').value = 'original'; $('#limit-select').value = 'auto'; }
    else if (scene === 'sticker') {
      $('#size-select').value = '320'; $('#limit-select').value = '1'; fitMode = 'crop';
      document.querySelectorAll('[data-fit]').forEach(item => { const on = item.dataset.fit === 'crop'; item.classList.toggle('selected', on); item.setAttribute('aria-pressed', String(on)); });
    } else if (scene === 'hd') { $('#size-select').value = 'original'; $('#limit-select').value = '50'; }
    invalidateResult();
    if ($('.advanced-settings').classList.contains('expanded')) revealOptions();
  });
});
$('#make-button').addEventListener('click', convert);
$('#preview-toggle').addEventListener('click', () => showPreview(showGif ? 'video' : 'gif'));
if ($('#result-badge')) $('#result-badge').addEventListener('click', () => { if (gifUrl) showPreview(showGif ? 'video' : 'gif'); });
video.addEventListener('click', () => { if (sourceFile && !showGif) $('#play-button').click(); });
$('#play-button').addEventListener('click', async () => {
  if (!sourceFile) return;
  if (video.paused) {
    try {
      if (video.currentTime < Number(startRange.value) || video.currentTime >= Number(endRange.value)) {
        await seekTo(Number(startRange.value));
      }
      await video.play();
    } catch {
      showToast('手机暂不支持播放这个视频。', true);
    }
  } else video.pause();
});
video.addEventListener('play', () => setIcon($('#play-button'), 'pause', '暂停'));
video.addEventListener('pause', () => setIcon($('#play-button'), 'play', '播放'));
function updatePlayhead() {
  const t = video.currentTime || 0;
  $('#play-time').textContent = formatTime(t);
  $('#play-range').value = t;
  $('#play-range').style.setProperty('--fill', t / (mediaDuration || 1) * 100 + '%');
  $('#playhead').style.left = Math.min(100, 100 * t / startRange.max) + '%';
}
video.addEventListener('timeupdate', () => {
  updatePlayhead();
  if (!video.paused && video.currentTime >= Number(endRange.value)) {
    video.pause();
    seekTo(Number(startRange.value)).catch(() => {});
  }
});
$('#play-range').addEventListener('input', () => { video.currentTime = Number($('#play-range').value); });
function makeOutputName(file=sourceFile) {
  const stem = (file?.name || 'sticker').replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]/g, '_').slice(0, 48);
  return `${stem}-表情.gif`;
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
    reader.onerror = () => reject(new Error('无法读取 GIF 文件。'));
    reader.readAsDataURL(blob);
  });
}

function jobOptions() {
  return {start:Number(startRange.value),seconds:Number(endRange.value)-Number(startRange.value),fps,autoFps,
    side:Number($('#size-select').value)||0,crop:fitMode==='crop',cropBox:cropper.get(),
    autoLimit:$('#limit-select').value==='auto',limit:($('#limit-select').value==='auto' ? 50 : Number($('#limit-select').value))*1048576};
}
let previewRequest=0, previewJob=null, previewUrl='';
const qualityDialog=$('#quality-dialog');
$('#quality-button').onclick=async()=>{
  if(!sourceFile || submitting || Number(endRange.value)-Number(startRange.value)<.2999) return;
  const request=++previewRequest;
  video.pause();
  $('#quality-image').hidden=true;
  $('#quality-status').textContent='正在生成试片…';
  qualityDialog.showModal();
  const options=jobOptions();
  const seconds=Math.min(1.2,options.seconds);
  try {
    const id=await tasks.preview({...options,seconds,limit:Math.max(16384,Math.floor(options.limit*seconds/options.seconds)),preview:true,name:'画质预览',filename:'preview.gif'},(job,blob,inProgress)=>{
      if(request!==previewRequest || !qualityDialog.open) return;
      if(inProgress) { $('#quality-status').textContent=job.state==='queued' ? '排队中…' : job.label+' · '+job.progress+'%';return; }
      if(!blob) { $('#quality-status').textContent=job.label;return; }
      previewJob=null;
      previewUrl=URL.createObjectURL(blob);
      $('#quality-image').src=previewUrl;
      $('#quality-image').hidden=false;
      $('#quality-status').textContent=job.width+' × '+job.height+' · '+job.rate.toFixed(1)+' fps · '+job.seconds.toFixed(1)+' 秒';
    });
    if(request!==previewRequest) tasks.cancel(id).catch(()=>{}); else previewJob=id;
  } catch(error) { if(request===previewRequest) $('#quality-status').textContent=error.message||'预览失败，请重试。'; }
};
$('#quality-close').onclick=$('#quality-back').onclick=()=>qualityDialog.close();
qualityDialog.addEventListener('close',()=>{
  ++previewRequest;
  if(previewJob) tasks.cancel(previewJob).catch(()=>{});
  previewJob=null;
  if(previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl='';$('#quality-image').removeAttribute('src');
});

let sharing = false;
let pendingShare = null;
const shareDialog = $('#share-dialog');
function openShare(items) {
  if(sharing || !items.length) return;
  pendingShare=items;
  const singleBytes=items.length===1 ? (items[0].blob?.size || items[0].size || 0) : 0;
  const anyOverWechat=items.some(it=>(it.blob?.size || it.size || 0)>WECHAT_LIMIT);
  $('#share-title').textContent=items.length>1 ? '分享 '+items.length+' 张动图' : '分享 GIF';
  $('#share-copy').hidden=items.length!==1;
  $('#share-copy').classList.toggle('recommended',items.length===1 && singleBytes>WECHAT_LIMIT);
  if(items.length===1 && singleBytes>WECHAT_LIMIT) {
    $('#share-description').textContent='文件体积较大，可生成较小副本或发送原文件';
    $('#share-image-note').textContent='直接发送 GIF 动图';
    $('#share-copy-note').textContent='推荐 · 另生成轻巧分享副本，保留原清晰版';
  } else if(anyOverWechat) {
    $('#share-description').textContent='包含较大动图，也可选择发送原文件';
    $('#share-image-note').textContent='直接发送选中的 GIF 动图';
  } else {
    $('#share-description').textContent='选择发送方式';
    $('#share-image-note').textContent='直接发送 GIF 动图';
    $('#share-copy-note').textContent='保留当前动图，另生成轻巧分享副本';
  }
  const preferred=readPreferences().share;
  for(const [id,mode] of [['share-as-image','image'],['share-as-file','file']]) {
    $('#'+id).classList.toggle('preferred',mode===preferred);
    $('#'+id).setAttribute('aria-description',mode===preferred ? '上次使用的方式' : '');
  }
  if(!shareDialog.open) shareDialog.showModal();
}
function shareGif(blob, filename, id) { if(blob) openShare([{blob,filename,id}]); }
function shareMany(items) { openShare(items); }
async function cachedGif(item) {
  const blob=item.blob || await readGif(item.id);
  if(!blob?.size) throw new Error('无法读取动图，请重新打开历史。');
  const path='framegif/'+(item.id||'unsaved')+'/'+item.filename;
  const chunk=4*1048576;
  try {
    const {uri}=await Filesystem.writeFile({path,recursive:true,data:await blobToBase64(blob.slice(0,chunk)),directory:Directory.Cache});
    for(let offset=chunk;offset<blob.size;offset+=chunk) {
      await Filesystem.appendFile({path,data:await blobToBase64(blob.slice(offset,offset+chunk)),directory:Directory.Cache});
    }
    return uri;
  } catch(error) {
    await Filesystem.deleteFile({path,directory:Directory.Cache}).catch(()=>{});
    throw error;
  }
}
$('#share-copy').addEventListener('click',async()=>{
  if(sharing||pendingShare?.length!==1) return;
  const item=pendingShare[0];sharing=true;pendingShare=null;shareDialog.close();
  try {
    const uri=await cachedGif(item);
    await tasks.copy({uri,filename:item.filename.replace(/\.gif$/i,'')+'-分享副本.gif',parentRecord:item.id||0});
    if($('#viewer').open) $('#viewer').close();
    historyUI.setTab('tasks');
    showToast('已添加分享副本，原动图保留不变');
  } catch(error) {showToast(error.message||'无法生成分享副本，请重试。',true);}
  finally {sharing=false;}
});

async function sendGif(originalFile) {
  if (sharing || !pendingShare) return;
  const items=pendingShare;
  pendingShare = null;
  sharing = true;
  savePreferences({share:originalFile ? 'file' : 'image'});
  shareDialog.close();
  try {
    if (import.meta.env.DEV) {
      for (const item of items) {
        const link = document.createElement('a');
        link.download = item.filename;
        link.href = URL.createObjectURL(item.blob || await readGif(item.id));
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 10000);
      }
      return;
    }
    const uris=[];
    for(const item of items) {
      const uri=await cachedGif(item);
      uris.push(uri);
    }
    if (originalFile) await GifFileShare.share(uris.length===1 ? {uri:uris[0]} : {uris});
    else await GifFileShare.shareGif(uris.length===1 ? {uri:uris[0]} : {uris});
  } catch (error) {
    if (!String(error?.message || '').toLowerCase().includes('cancel')) showToast(error.message || '无法打开系统分享面板。', true);
  } finally { sharing = false; }
}
$('#share-as-image').addEventListener('click', () => sendGif(false));
$('#share-as-file').addEventListener('click', () => sendGif(true));
$('#share-close').addEventListener('click', () => shareDialog.close());
shareDialog.addEventListener('close', () => { if (!sharing && !shareDialog.open) pendingShare = null; });

$('#share-button').addEventListener('click', () => shareGif(gifBlob, makeOutputName(), currentRecord));

const historyUI = initHistory({
  shareGif, shareMany, showToast, icons, toolBack: initWorkshop(showToast),
  onRemove(item) {
    tasks.refreshRecent();
    refreshHomeCount();
    if (item.id === currentRecord) invalidateResult();
    // A shared file may already have been evicted from Android's temporary cache.
    Filesystem.deleteFile({directory: Directory.Cache, path: 'framegif/' + item.id + '/' + item.filename}).catch(() => {});
  }
});
window.addEventListener('frame-gif-tab',event=>historyUI.setTab(event.detail));
async function refreshHomeCount() {
  const counter = $('#home-history-count');
  try {
    const {count} = await listGifs(null, 1);
    counter.textContent = count ? ' · ' + (count > 99 ? '99+' : count) : '';
  } catch { counter.textContent = ''; }
}
$('#tab-maker').addEventListener('click', refreshHomeCount);
refreshHomeCount();
const tasks = initTasks({
  historyUI, showToast, onResult, getFiles: () => selection,
  onProgress(job) {
    if (job.jobId === editingJob) setProgress(job.progress,job.label);
  },
  onStop(id) {
    if (id !== editingJob) return;
    editingJob = null;
    $('#progress-box').hidden = true;
    updateTrimUI();
  }
});
$('#toast button').addEventListener('click', () => $('#toast').classList.remove('visible'));

updateTrimUI();
