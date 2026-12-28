import { Capacitor, registerPlugin } from '@capacitor/core';
import { probeHttp } from './net-bridge.js';
import { APP_VERSION } from './release-notes.js';

const OtaUpdater = registerPlugin('OtaUpdater');
const OTA_CFG_KEY = 'pocket.ota.config.v1';
const DEFAULT_MANIFEST_URL = 'https://ota.poolcode.top/version.json';
const FALLBACK_MANIFEST_URLS = [
  'https://ota.poolcode.top/version.json',
  'http://ota.poolcode.top/version.json',
  'https://pocket-tools-ota.pages.dev/version.json'
];

function hasNativeOta() {
  const headers = window.Capacitor?.PluginHeaders;
  return Array.isArray(headers) && headers.some(p => p.name === 'OtaUpdater');
}

export function readOtaConfig() {
  try {
    const saved = JSON.parse(localStorage.getItem(OTA_CFG_KEY) || 'null');
    if (saved && typeof saved === 'object') {
      const savedUrl = typeof saved.manifestUrl === 'string' ? saved.manifestUrl.trim() : '';
      // Auto-migrate legacy default to fastest custom domain
      const effectiveUrl = (
        !savedUrl ||
        savedUrl === 'https://pocket-tools-ota.pages.dev/version.json' ||
        savedUrl === 'http://ota.poolcode.top/version.json'
      ) ? DEFAULT_MANIFEST_URL : savedUrl;
      return {
        manifestUrl: effectiveUrl,
        autoCheck: saved.autoCheck !== false,
        skippedVersionCode: Number(saved.skippedVersionCode || 0)
      };
    }
  } catch { /* ignore */ }
  return { manifestUrl: DEFAULT_MANIFEST_URL, autoCheck: true, skippedVersionCode: 0 };
}

export function saveOtaConfig(patch) {
  const next = { ...readOtaConfig(), ...patch };
  try { localStorage.setItem(OTA_CFG_KEY, JSON.stringify(next)); } catch { /* ignore */ }
  return next;
}

export function normalizeManifestUrl(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  if (!/^https?:\/\//i.test(trimmed)) return '';
  if (/\.json(\?.*)?$/i.test(trimmed)) return trimmed;
  return trimmed.replace(/\/+$/, '') + '/version.json';
}

function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatBytes(n) {
  if (!n || n <= 0) return '';
  if (n < 1048576) return Math.max(1, Math.round(n / 1024)) + ' KB';
  return (n / 1048576).toFixed(2) + ' MB';
}

function compareSemver(a, b) {
  const pa = String(a || '0').split('.').map(x => parseInt(x, 10) || 0);
  const pb = String(b || '0').split('.').map(x => parseInt(x, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const da = pa[i] || 0;
    const db = pb[i] || 0;
    if (da !== db) return da > db ? 1 : -1;
  }
  return 0;
}

async function getInstalledVersion() {
  if (hasNativeOta()) {
    try {
      const info = await OtaUpdater.getAppVersion();
      if (info && info.versionName) {
        return {
          versionCode: Number(info.versionCode || 0),
          versionName: String(info.versionName),
          canInstall: Boolean(info.canInstall)
        };
      }
    } catch { /* fallback */ }
  }
  if (typeof window.__mockOtaVersion === 'function') {
    return window.__mockOtaVersion();
  }
  return { versionCode: 138, versionName: APP_VERSION, canInstall: true };
}

function closeUpdateModal() {
  document.getElementById('ota-update-modal')?.remove();
}

function closeSettingsModal() {
  document.getElementById('ota-cfg-modal')?.remove();
}

export function showOtaUpdateModal({ manifest, local, showToast }) {
  closeUpdateModal();
  const modal = document.createElement('div');
  modal.id = 'ota-update-modal';
  modal.className = 'stk-cfg-modal';
  const notes = Array.isArray(manifest.notes) && manifest.notes.length
    ? manifest.notes
    : [manifest.title || '包含功能升级与体验优化'];
  const sizeText = formatBytes(manifest.sizeBytes);

  modal.innerHTML = `
    <div class="stk-cfg-sheet ota-sheet" role="dialog" aria-label="发现新版本">
      <div class="card-row-between">
        <div>
          <span class="ota-badge">OTA 远程更新</span>
          <h3 style="margin:6px 0 2px">发现新版本 v${esc(manifest.versionName)}</h3>
          <small class="muted-note" style="margin:0">当前 v${esc(local.versionName)} → 最新 v${esc(manifest.versionName)}${sizeText ? ` · ${esc(sizeText)}` : ''}${manifest.date ? ` · ${esc(manifest.date)}` : ''}</small>
        </div>
        ${manifest.force ? '' : '<button type="button" class="text-btn subtle" id="ota-close">稍后</button>'}
      </div>

      ${manifest.title ? `<p class="ota-title-line"><strong>${esc(manifest.title)}</strong></p>` : ''}
      <ul class="ota-notes-list">
        ${notes.map(item => `<li>${esc(item)}</li>`).join('')}
      </ul>

      <div id="ota-progress-wrap" class="dy-progress-box" hidden>
        <div class="card-row-between">
          <span id="ota-progress-label">准备下载安装包…</span>
          <b id="ota-progress-val">0%</b>
        </div>
        <div class="countdown-track"><i id="ota-progress-bar" style="width:0%"></i></div>
      </div>

      <p id="ota-err-box" class="dy-error-note" role="alert" hidden></p>

      <div class="cfg-actions" id="ota-actions">
        <button type="button" class="accent-sm" id="ota-start-btn">立即下载并安装</button>
        ${manifest.force ? '' : '<button type="button" class="glass-btn" id="ota-skip-btn">忽略此版本</button>'}
      </div>
    </div>
  `;
  document.body.appendChild(modal);

  let listener = null;
  let busy = false;
  let needsPerm = false;
  let closed = false;

  const cleanup = () => {
    closed = true;
    if (busy && hasNativeOta()) {
      OtaUpdater.cancelDownload().catch(() => {});
    }
    busy = false;
    if (listener && typeof listener.remove === 'function') {
      try { listener.remove(); } catch { /* ignore */ }
    }
    listener = null;
    closeUpdateModal();
  };

  if (!manifest.force) {
    modal.addEventListener('click', e => { if (e.target === modal) cleanup(); });
    modal.querySelector('#ota-close')?.addEventListener('click', e => {
      e.preventDefault();
      e.stopPropagation();
      cleanup();
    });
    modal.querySelector('#ota-skip-btn')?.addEventListener('click', e => {
      e.preventDefault();
      e.stopPropagation();
      saveOtaConfig({ skippedVersionCode: Number(manifest.versionCode || 0) });
      cleanup();
      showToast?.(`已忽略 v${manifest.versionName}`);
    });
  }

  const startBtn = modal.querySelector('#ota-start-btn');
  const progWrap = modal.querySelector('#ota-progress-wrap');
  const progBar = modal.querySelector('#ota-progress-bar');
  const progLbl = modal.querySelector('#ota-progress-label');
  const progVal = modal.querySelector('#ota-progress-val');
  const errBox = modal.querySelector('#ota-err-box');

  const setErr = msg => {
    errBox.hidden = !msg;
    errBox.textContent = msg || '';
  };

  startBtn.onclick = async () => {
    if (busy) return;
    setErr('');

    if (needsPerm) {
      try {
        if (hasNativeOta()) {
          const perm = await OtaUpdater.canRequestInstall();
          if (!perm?.granted) {
            await OtaUpdater.openInstallPermission();
            showToast?.('请开启「允许来自此来源的应用」，返回后再点安装');
            return;
          }
          const inst = await OtaUpdater.installCachedApk();
          if (inst?.ok) {
            showToast?.('正在调起系统安装器…');
            cleanup();
          }
        }
      } catch (e) {
        setErr(e?.message || '调起安装失败');
      }
      return;
    }

    if (!hasNativeOta() && typeof window.__mockOtaDownload !== 'function') {
      window.open(manifest.apkUrl, '_blank', 'noopener');
      showToast?.('已打开安装包下载链接（请在手机 App 内使用一键安装）');
      return;
    }

    busy = true;
    startBtn.disabled = true;
    startBtn.textContent = '正在下载安装包…';
    progWrap.hidden = false;
    progBar.style.width = '4%';
    progLbl.textContent = '正在连接更新服务器…';
    progVal.textContent = '…';

    try {
      if (hasNativeOta()) {
        if (listener) {
          try { await listener.remove(); } catch { /* ignore */ }
          listener = null;
        }
        listener = await OtaUpdater.addListener('otaProgress', evt => {
          if (!evt || closed) return;
          const pct = Number(evt.percent);
          progBar.style.width = `${pct >= 0 ? Math.min(100, pct) : 45}%`;
          progVal.textContent = pct >= 0 ? `${pct}%` : '…';
          if (evt.phase === 'verifying') {
            progLbl.textContent = '下载完成，正在校验 SHA-256 完整性…';
          } else if (evt.phase === 'installing') {
            progLbl.textContent = '校验通过，正在调起系统安装器…';
          } else {
            const done = formatBytes(evt.downloadedBytes);
            const tot = formatBytes(evt.totalBytes);
            progLbl.textContent = tot ? `下载中 (${done} / ${tot})` : (done ? `下载中 (${done})` : '下载中…');
          }
        });
        const res = await OtaUpdater.downloadAndInstall({
          url: manifest.apkUrl,
          sha256: manifest.sha256 || '',
          versionName: manifest.versionName || ''
        });
        if (closed) return;
        if (res?.needsPermission) {
          needsPerm = true;
          startBtn.disabled = false;
          startBtn.textContent = '开启安装权限并继续安装';
          progLbl.textContent = '安装包已就绪，需授权「安装未知应用」';
          progBar.style.width = '100%';
          progVal.textContent = '100%';
          showToast?.('安装包已下载完成，请先允许安装未知应用');
          return;
        }
        showToast?.('校验通过，请在系统弹窗中确认更新');
        cleanup();
      } else if (typeof window.__mockOtaDownload === 'function') {
        progBar.style.width = '100%';
        progVal.textContent = '100%';
        progLbl.textContent = '校验通过，正在调起系统安装器…';
        await window.__mockOtaDownload(manifest);
        if (closed) return;
        showToast?.('校验通过，请在系统弹窗中确认更新');
        cleanup();
      }
    } catch (e) {
      if (closed) return;
      setErr(e?.message || '下载或校验失败，请检查网络后重试');
      startBtn.disabled = false;
      startBtn.textContent = '重新下载并安装';
    } finally {
      busy = false;
    }
  };
}

export async function checkForOtaUpdate({ silent = false, showToast } = {}) {
  const cfg = readOtaConfig();
  const primary = normalizeManifestUrl(cfg.manifestUrl || DEFAULT_MANIFEST_URL);
  const candidates = [primary, ...FALLBACK_MANIFEST_URLS].filter((u, i, arr) => u && arr.indexOf(u) === i);
  if (!candidates.length) {
    if (!silent) showToast?.('更新服务暂不可用，请稍后重试', true);
    return { status: 'unconfigured' };
  }

  let res = null;
  let manifestUrl = candidates[0];
  for (const url of candidates) {
    const sep = url.includes('?') ? '&' : '?';
    const fetchUrl = `${url}${sep}t=${Date.now()}`;
    const attempt = await probeHttp({
      url: fetchUrl,
      method: 'GET',
      headers: { Accept: 'application/json', 'Cache-Control': 'no-cache' },
      timeoutMs: 12000
    });
    res = attempt;
    manifestUrl = url;
    if (attempt?.ok) break;
  }
  if (!res?.ok) {
    const msg = `检查更新失败（${res?.error || `HTTP ${res?.status || 0}`}）`;
    if (!silent) showToast?.(msg, true);
    return { status: 'error', error: msg };
  }

  let data;
  try { data = JSON.parse(res.body || '{}'); }
  catch {
    const msg = '更新清单 version.json 格式无效';
    if (!silent) showToast?.(msg, true);
    return { status: 'error', error: msg };
  }

  const remoteCode = Number(data.versionCode || 0);
  const remoteName = String(data.versionName || '').trim();
  const rawApkUrl = String(data.apkUrl || '').trim();
  if (!remoteName || !rawApkUrl) {
    const msg = 'version.json 缺少 versionName 或 apkUrl 字段';
    if (!silent) showToast?.(msg, true);
    return { status: 'error', error: msg };
  }

  let resolvedApkUrl = rawApkUrl;
  try { resolvedApkUrl = new URL(rawApkUrl, manifestUrl).toString(); } catch { /* keep */ }

  const local = await getInstalledVersion();
  const isNewer = remoteCode > 0 && local.versionCode > 0
    ? remoteCode > local.versionCode
    : compareSemver(remoteName, local.versionName) > 0;

  if (!isNewer) {
    if (!silent) showToast?.(`当前已是最新版本 v${local.versionName}`);
    return { status: 'latest', local, remote: data };
  }

  if (silent && !data.force && cfg.skippedVersionCode && remoteCode === cfg.skippedVersionCode) {
    return { status: 'skipped', local, remote: data };
  }

  const manifest = {
    versionCode: remoteCode,
    versionName: remoteName,
    date: String(data.date || ''),
    title: String(data.title || ''),
    notes: Array.isArray(data.notes) ? data.notes.map(String) : [],
    apkUrl: resolvedApkUrl,
    sha256: String(data.sha256 || '').trim().toLowerCase(),
    sizeBytes: Number(data.sizeBytes || 0),
    force: Boolean(data.force)
  };
  showOtaUpdateModal({ manifest, local, showToast });
  return { status: 'update', local, manifest };
}

export function openOtaSettingsModal({ showToast, onSaved } = {}) {
  closeSettingsModal();
  const cfg = readOtaConfig();
  const modal = document.createElement('div');
  modal.id = 'ota-cfg-modal';
  modal.className = 'stk-cfg-modal';
  modal.innerHTML = `
    <div class="stk-cfg-sheet" role="dialog" aria-label="OTA 远程更新源配置">
      <div class="card-row-between">
        <h3>OTA 远程更新源（Cloudflare）</h3>
        <button type="button" class="text-btn subtle" id="ota-cfg-close">关闭</button>
      </div>

      <label class="field-group">
        <span>更新清单地址（Cloudflare Pages / R2 地址）</span>
        <input type="url" id="ota-cfg-url" value="${esc(cfg.manifestUrl)}" placeholder="https://你的项目.pages.dev/version.json" />
      </label>

      <label class="ota-check-row">
        <input type="checkbox" id="ota-cfg-auto" ${cfg.autoCheck ? 'checked' : ''} />
        <span>每次启动 App 时自动静默检查新版本</span>
      </label>

      <p class="muted-note">支持直接填写 Cloudflare Pages 域名（自动拼接 /version.json）或完整 version.json 地址。下载完成后自动校验 SHA-256 与应用签名，安全覆盖安装。</p>

      <div class="cfg-actions">
        <button type="button" class="accent-sm" id="ota-cfg-save">保存并检查更新</button>
        <button type="button" class="glass-btn" id="ota-cfg-cancel">取消</button>
      </div>
    </div>
  `;
  document.body.appendChild(modal);
  modal.addEventListener('click', e => { if (e.target === modal) closeSettingsModal(); });
  modal.querySelector('#ota-cfg-close').onclick = closeSettingsModal;
  modal.querySelector('#ota-cfg-cancel').onclick = closeSettingsModal;
  modal.querySelector('#ota-cfg-save').onclick = async () => {
    const urlInput = modal.querySelector('#ota-cfg-url').value.trim();
    const autoCheck = modal.querySelector('#ota-cfg-auto').checked;
    if (urlInput && !/^https?:\/\//i.test(urlInput)) {
      showToast?.('请输入以 https:// 开头的完整地址', true);
      return;
    }
    saveOtaConfig({ manifestUrl: urlInput, autoCheck, skippedVersionCode: 0 });
    closeSettingsModal();
    onSaved?.();
    if (urlInput) {
      await checkForOtaUpdate({ silent: false, showToast });
    } else {
      showToast?.('已清空 OTA 更新源地址');
    }
  };
}

export function scheduleStartupOtaCheck({ showToast } = {}) {
  const cfg = readOtaConfig();
  if (!cfg.autoCheck || !normalizeManifestUrl(cfg.manifestUrl)) return;
  if (!Capacitor.isNativePlatform() && !window.__testOtaAuto) return;
  setTimeout(() => {
    checkForOtaUpdate({ silent: true, showToast }).catch(() => {});
  }, 1600);
}
