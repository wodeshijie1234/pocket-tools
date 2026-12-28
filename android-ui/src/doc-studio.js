import { registerPlugin } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import {
  ID_TEMPLATES,
  SCAN_FILTERS,
  autoDetectPaperQuad,
  clonePhotoEdit,
  composeCollagePagesToBlobs,
  composeIdCardToJpegBlob,
  compositeSignatureOnCanvas,
  createDefaultPhotoEdit,
  defaultCropQuad,
  drawRotatedCanvas,
  loadImageFromFile,
  processPhotoToCanvas,
  renderPhotoPreviewUrl,
  renderPhotoToJpegBlob,
  splitBookSpreadToFiles,
  stitchPhotosToLongJpegBlob
} from './doc-scan.js';
import { buildRelayEndpoint, probeHttp, streamRelayChat } from './net-bridge.js';

const DocStudio = registerPlugin('DocStudio');
const Ocr = registerPlugin('Ocr');
const hasNativeOcr = () => Array.isArray(window.Capacitor?.PluginHeaders) && window.Capacitor.PluginHeaders.some(p=>p.name==='Ocr');
const HISTORY_KEY = 'pocket.docstudio.history.v1';
const SIG_KEY = 'pocket.docstudio.sig.v1';
const RELAY_STORE_KEY = 'frame_relay_v1';

function hasNativeDocStudio() {
  const headers = window.Capacitor?.PluginHeaders;
  return Array.isArray(headers) && headers.some(p => p.name === 'DocStudio');
}

function getActiveRelayStation() {
  try {
    const state = JSON.parse(localStorage.getItem(RELAY_STORE_KEY) || localStorage.getItem('frame_relay_studio_v1') || 'null');
    if (!state || !Array.isArray(state.stations) || !state.stations.length) return null;
    const active = state.stations.find(s => s.id === state.activeStationId);
    if (active?.baseUrl && active?.apiKey) return active;
    return state.stations.find(s => s.baseUrl && s.apiKey) || null;
  } catch {
    return null;
  }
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
  } catch { /* ignore */ }
}

function readSavedSignature() {
  try { return localStorage.getItem(SIG_KEY) || ''; } catch { return ''; }
}

function saveSavedSignature(dataUrl) {
  try { if (dataUrl) localStorage.setItem(SIG_KEY, dataUrl); } catch { /* ignore */ }
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || '').split(',')[1] || '');
    reader.onerror = () => reject(new Error('文件读取失败'));
    reader.readAsDataURL(blob);
  });
}

async function stageBlobToCache(blob, relPath) {
  const chunk = 3 * 1048576;
  const first = await blobToBase64(blob.slice(0, chunk));
  await Filesystem.writeFile({ path: relPath, data: first, directory: Directory.Cache, recursive: true });
  for (let offset = chunk; offset < blob.size; offset += chunk) {
    const part = await blobToBase64(blob.slice(offset, offset + chunk));
    await Filesystem.appendFile({ path: relPath, data: part, directory: Directory.Cache });
  }
  return relPath;
}

function filterLabel(filterId) {
  return SCAN_FILTERS.find(f => f.id === filterId)?.label || '超清 Pro';
}

export function createDocStudioController({ showToast }) {
  let root = null;
  let tab = 'photos'; // 'photos' | 'idcard' | 'editor' | 'convert'
  let photoSource = 'camera'; // 'camera' | 'album' | 'book'
  let defaultFilter = 'scan';
  let collageMode = 1; // 1 (single A4) | 2 (2-in-1 A4) | 4 (4-in-1 A4)
  let photos = []; // [{ id, file, rawUrl, previewUrl, name, edit, scanning }]
  let titleText = '';
  let watermarkText = '';
  let addPageNumbers = false;

  // ID Card / Certificate 1:1 A4 studio state
  let idTemplate = 'idcard';
  let idFront = null; // { file, url }
  let idBack = null; // { file, url }
  let idWatermark = '';

  // Document text editor state
  let docEditTitle = '';
  let docEditBody = '';
  let findText = '';
  let replaceText = '';

  // History library search & filter
  let histSearch = '';
  let histFilter = 'all'; // 'all' | 'pdf' | 'docx'

  // PDF toolkit states
  let splitRange = '1-3';
  let compressLevel = 'balanced'; // high | balanced | compact
  let pdfWmText = '仅供办理业务使用，他用无效';
  let pdfWmPageNum = true;

  let busy = false;
  let busyLabel = '';
  let lastResult = null;
  let history = readHistory();

  let editorState = null;

  function revokePhotoUrls(p) {
    if (p.previewUrl && p.previewUrl !== p.rawUrl) URL.revokeObjectURL(p.previewUrl);
    if (p.rawUrl) URL.revokeObjectURL(p.rawUrl);
  }

  async function refreshPhotoThumb(photo) {
    photo.scanning = true;
    updateThumbDom(photo);
    try {
      const nextUrl = await renderPhotoPreviewUrl(photo.file, photo.edit, 520);
      if (!photos.includes(photo)) {
        URL.revokeObjectURL(nextUrl);
        return;
      }
      if (photo.previewUrl && photo.previewUrl !== photo.rawUrl) {
        URL.revokeObjectURL(photo.previewUrl);
      }
      photo.previewUrl = nextUrl;
    } catch { /* fallback */ } finally {
      photo.scanning = false;
      updateThumbDom(photo);
    }
  }

  function updateThumbDom(photo) {
    if (!root) return;
    const imgEl = root.querySelector(`[data-ph-img="${photo.id}"]`);
    if (imgEl) imgEl.src = photo.previewUrl;
    const tagEl = root.querySelector(`[data-ph-tag="${photo.id}"]`);
    if (tagEl) {
      tagEl.textContent = photo.scanning
        ? '扫描中…'
        : filterLabel(photo.edit.filter) + (photo.edit.signature ? ' · 已签' : '');
    }
  }

  async function addBookSpreadFiles(fileList) {
    const incoming = Array.from(fileList || []).filter(
      f => f && (f.type.startsWith('image/') || /\.(jpe?g|png|webp|bmp|heic)$/i.test(f.name || ''))
    );
    if (!incoming.length) return;
    showToast('正在自动拆分书籍左右双页…');
    const splitFiles = [];
    for (const file of incoming) {
      try {
        const pair = await splitBookSpreadToFiles(file);
        splitFiles.push(...pair);
      } catch {
        splitFiles.push(file);
      }
    }
    addPhotos(splitFiles);
  }

  async function translateEditorTextFree() {
    const src = docEditBody.trim();
    if (!src || busy) {
      if (!src) showToast('请先输入或导入要翻译的文档文字', true);
      return;
    }
    busy = true;
    busyLabel = '正在走免费通道翻译全文…';
    renderIfMounted();
    try {
      if (typeof window.__mockDocStudio === 'function') {
        const r = await window.__mockDocStudio({ action: 'freeTranslate', text: src });
        if (r?.ok && r.translated) {
          docEditBody = src + '\n\n---\n\n' + r.translated;
          showToast('已完成免费翻译并追加双语对照');
          return;
        }
      }
      const chunks = src.slice(0, 3500).split(/\n+/).filter(Boolean);
      const out = [];
      for (const line of chunks) {
        const body = 'inputtext=' + encodeURIComponent(line) + '&type=AUTO';
        const res = await probeHttp({
          url: 'https://m.youdao.com/translate',
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
            'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Mobile Safari/537.36'
          },
          body,
          timeoutMs: 12000
        });
        if (res?.ok && typeof res.body === 'string') {
          const m = res.body.match(/<ul\s+id=["']translateResult["'][^>]*>[\s\S]*?<li>([\s\S]*?)<\/li>/i);
          if (m?.[1]) {
            out.push(m[1].replace(/<[^>]+>/g, '').trim());
            continue;
          }
        }
        out.push(line);
      }
      docEditBody = src + '\n\n--- 中文译文 ---\n\n' + out.join('\n');
      showToast('免费翻译完成，已生成双语对照，可直接导出 Word / PDF');
    } catch (err) {
      showToast('翻译失败：' + (err?.message || '请检查网络'), true);
    } finally {
      busy = false;
      busyLabel = '';
      renderIfMounted();
    }
  }

  function addPhotos(fileList) {
    const incoming = Array.from(fileList || []).filter(
      f => f && (f.type.startsWith('image/') || /\.(jpe?g|png|webp|bmp|heic)$/i.test(f.name || ''))
    );
    if (!incoming.length) return;
    const room = Math.max(0, 30 - photos.length);
    if (room === 0) {
      showToast('单次最多支持合成 30 张照片', true);
      return;
    }
    const accepted = incoming.slice(0, room);
    const created = [];
    for (const file of accepted) {
      const rawUrl = URL.createObjectURL(file);
      const item = {
        id: 'ph_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        file,
        name: file.name || `照片 ${photos.length + 1}`,
        rawUrl,
        previewUrl: rawUrl,
        edit: createDefaultPhotoEdit(defaultFilter),
        scanning: defaultFilter !== 'original'
      };
      photos.push(item);
      created.push(item);
    }
    if (incoming.length > room) showToast(`已添加前 ${room} 张（单次上限 30 张）`);
    else showToast(`已导入 ${accepted.length} 张，正在自动 A4 纠偏扫描…`);
    renderIfMounted();

    (async () => {
      for (const item of created) {
        if (!photos.includes(item)) continue;
        try {
          const img = await loadImageFromFile(item.file);
          const autoQuad = autoDetectPaperQuad(img, 0);
          if (autoQuad) item.edit.quad = autoQuad;
        } catch { /* ignore */ }
        await refreshPhotoThumb(item);
      }
      const focusItem = created[created.length - 1];
      if (root && focusItem && photos.includes(focusItem) && !window.__skipAutoScanStudio) {
        openEditor(focusItem.id, true);
      }
    })();
  }

  function applyGlobalFilter(filterId) {
    defaultFilter = filterId;
    for (const p of photos) p.edit.filter = filterId;
    renderIfMounted();
    showToast(`已切换为「${filterLabel(filterId)}」`);
    (async () => {
      for (const p of [...photos]) {
        if (photos.includes(p)) await refreshPhotoThumb(p);
      }
    })();
  }

  function clearPhotos() {
    for (const p of photos) revokePhotoUrls(p);
    photos = [];
    closeEditor();
    renderIfMounted();
  }

  function pushHistory(res) {
    const entry = {
      id: 'doc_' + Date.now().toString(36),
      displayName: res.displayName,
      savedPath: res.savedPath || 'Documents / PocketTools',
      mimeType: res.mimeType,
      sizeBytes: res.sizeBytes || 0,
      pageCount: res.pageCount || 1,
      cachePath: res.cachePath || '',
      createdAt: Date.now()
    };
    history = [entry, ...history.filter(h => h.displayName !== entry.displayName)].slice(0, 12);
    saveHistory(history);
  }

  async function convertPhotos(targetFormat) {
    if (!photos.length || busy) {
      if (!photos.length) showToast('请先拍照或从相册选择照片', true);
      return;
    }
    busy = true;
    busyLabel = targetFormat === 'pdf'
      ? `正在将 ${photos.length} 张扫描页合成 A4 PDF…`
      : targetFormat === 'longimg'
        ? `正在将 ${photos.length} 页拼接为超清长图…`
        : `正在将 ${photos.length} 张扫描页生成 Word…`;
    renderIfMounted();

    try {
      let res;
      if (targetFormat === 'longimg') {
        if (hasNativeDocStudio()) {
          const blob = await stitchPhotosToLongJpegBlob(photos, watermarkText.trim());
          const relPath = `docstudio/long-${Date.now()}.jpg`;
          await stageBlobToCache(blob, relPath);
          res = await DocStudio.saveCacheImageToGallery({
            path: relPath,
            filename: (titleText.trim() || `扫描长图-${new Date().toISOString().slice(0, 10)}`) + '.jpg'
          });
          Filesystem.deleteFile({ path: relPath, directory: Directory.Cache }).catch(() => {});
        } else if (typeof window.__mockDocStudio === 'function') {
          res = await window.__mockDocStudio({ action: 'saveLongImage', count: photos.length });
        } else {
          res = { ok: false, error: '请在手机 App 内使用存为相册长图' };
        }
        if (res?.ok) showToast(`已保存超清长图至「${res.savedPath || '相册 / PocketTools'}」`);
        else showToast(res?.error || '生成长图失败', true);
        return;
      }

      if (hasNativeDocStudio()) {
        const batchId = 'b' + Date.now();
        const stagedPaths = [];
        const wmForImg = targetFormat === 'word' ? watermarkText.trim() : '';
        if (collageMode > 1 && photos.length >= 2) {
          busyLabel = `正在按 ${collageMode} 合 1 拼页排版 A4…`;
          updateBusyDom();
          const collageBlobs = await composeCollagePagesToBlobs(photos, collageMode, wmForImg);
          for (let i = 0; i < collageBlobs.length; i++) {
            const relPath = `docstudio/${batchId}/col-${i + 1}.jpg`;
            await stageBlobToCache(collageBlobs[i], relPath);
            stagedPaths.push(relPath);
          }
        } else {
          for (let i = 0; i < photos.length; i++) {
            busyLabel = `正在 200 DPI 高清扫描第 ${i + 1} / ${photos.length} 页…`;
            updateBusyDom();
            const jpegBlob = await renderPhotoToJpegBlob(photos[i].file, photos[i].edit, 2200, 0.95, wmForImg);
            const relPath = `docstudio/${batchId}/img-${i + 1}.jpg`;
            await stageBlobToCache(jpegBlob, relPath);
            stagedPaths.push(relPath);
          }
        }
        busyLabel = targetFormat === 'pdf' ? '正在排版生成 A4 PDF…' : '正在封装 Word (.docx)…';
        updateBusyDom();
        const payload = {
          paths: stagedPaths,
          title: titleText.trim(),
          watermark: watermarkText.trim(),
          pageNumbers: addPageNumbers,
          filename: titleText.trim() || `扫描文档-${new Date().toISOString().slice(0, 10)}`
        };
        res = targetFormat === 'pdf'
          ? await DocStudio.imagesToPdf(payload)
          : await DocStudio.imagesToWord(payload);
        for (const p of stagedPaths) {
          Filesystem.deleteFile({ path: p, directory: Directory.Cache }).catch(() => {});
        }
      } else if (typeof window.__mockDocStudio === 'function') {
        res = await window.__mockDocStudio({
          action: targetFormat === 'pdf' ? 'imagesToPdf' : 'imagesToWord',
          count: photos.length,
          collageMode,
          title: titleText.trim(),
          watermark: watermarkText.trim(),
          pageNumbers: addPageNumbers
        });
      } else {
        res = { ok: false, error: '当前为网页预览模式，请在手机 App 内使用离线生成文档' };
      }

      if (res?.ok) {
        lastResult = res;
        pushHistory(res);
        showToast(`已生成 ${res.displayName}（共 ${res.pageCount} 页）`);
      } else {
        showToast(res?.error || '生成失败，请重试', true);
      }
    } catch (err) {
      showToast(err?.message || '处理异常，请重试', true);
    } finally {
      busy = false;
      busyLabel = '';
      renderIfMounted();
    }
  }

  /* ---------- ID Card / Certificate 1:1 A4 Export ---------- */
  async function exportIdCard(target) {
    const tpl = ID_TEMPLATES.find(t => t.id === idTemplate) || ID_TEMPLATES[0];
    if (!idFront?.file) {
      showToast(`请先拍摄或选择${tpl.label}正面`, true);
      return;
    }
    if (tpl.sides === 2 && !idBack?.file) {
      showToast(`请先拍摄或选择${tpl.label}反面`, true);
      return;
    }
    if (busy) return;
    busy = true;
    busyLabel = `正在按 1:1 比例合成 ${tpl.label} A4 复印件…`;
    renderIfMounted();
    try {
      let res;
      const fname = `${tpl.label}A4复印件-${new Date().toISOString().slice(0, 10)}`;
      if (hasNativeDocStudio()) {
        const blob = await composeIdCardToJpegBlob(idFront.file, idBack?.file || null, idTemplate, idWatermark.trim(), 2339);
        const relPath = `docstudio/id-${Date.now()}.jpg`;
        await stageBlobToCache(blob, relPath);
        if (target === 'gallery') {
          res = await DocStudio.saveCacheImageToGallery({ path: relPath, filename: fname + '.jpg' });
        } else {
          res = await DocStudio.imagesToPdf({ paths: [relPath], title: '', filename: fname });
        }
        Filesystem.deleteFile({ path: relPath, directory: Directory.Cache }).catch(() => {});
      } else if (typeof window.__mockDocStudio === 'function') {
        res = await window.__mockDocStudio({ action: target === 'gallery' ? 'idCardGallery' : 'idCardPdf', template: idTemplate });
      } else {
        res = { ok: false, error: '请在手机 App 内使用 1:1 A4 证件合成' };
      }

      if (res?.ok) {
        if (target === 'pdf') {
          lastResult = res;
          pushHistory(res);
          showToast(`已生成 1:1 A4 ${tpl.label} PDF`);
        } else {
          showToast(`已保存 1:1 A4 证件图至「${res.savedPath || '相册 / PocketTools'}」`);
        }
      } else {
        showToast(res?.error || '证件合成失败', true);
      }
    } catch (err) {
      showToast(err?.message || '证件处理异常', true);
    } finally {
      busy = false;
      busyLabel = '';
      renderIfMounted();
    }
  }

  /* ---------- Document Text Editor Actions ---------- */
  async function importDocForEditing(file) {
    if (!file || busy) return;
    const fname = String(file.name || '');
    if (/\.doc$/i.test(fname) && !/\.docx$/i.test(fname)) {
      showToast('仅支持导入 .docx / .txt / .md 文件，请先将旧版 .doc 另存为 .docx', true);
      return;
    }

    busy = true;
    busyLabel = `正在读取 ${fname || '文档'}…`;
    renderIfMounted();

    try {
      const stem = fname.replace(/\.(docx|txt|md|markdown)$/i, '');
      if (/\.(txt|md|markdown)$/i.test(fname) || file.type?.startsWith('text/')) {
        const text = await file.text();
        docEditTitle = stem || docEditTitle;
        docEditBody = text;
        showToast(`已导入 ${fname}，可直接修改正文`);
      } else if (hasNativeDocStudio()) {
        const relPath = `docstudio/edit-${Date.now()}.docx`;
        await stageBlobToCache(file, relPath);
        const res = await DocStudio.extractDocxText({ path: relPath });
        Filesystem.deleteFile({ path: relPath, directory: Directory.Cache }).catch(() => {});
        if (res?.ok) {
          docEditTitle = stem || docEditTitle;
          docEditBody = res.text || '';
          showToast(`已导入 ${fname}（共 ${res.paragraphCount || 0} 段），可直接修改`);
        } else {
          showToast(res?.error || '读取 Word 失败', true);
        }
      } else if (typeof window.__mockDocStudio === 'function') {
        const res = await window.__mockDocStudio({ action: 'extractDocxText', filename: fname });
        if (res?.ok) {
          docEditTitle = stem || '导入文档';
          docEditBody = res.text || '';
          showToast('已导入文档内容');
        }
      } else {
        showToast('网页预览模式下仅支持直接编辑或导入 .txt/.md，手机 App 支持导入 .docx', true);
      }
    } catch (err) {
      showToast(err?.message || '文档导入失败', true);
    } finally {
      busy = false;
      busyLabel = '';
      renderIfMounted();
    }
  }

  async function exportEditedDocument(format) {
    if (busy) return;
    if (!docEditTitle.trim() && !docEditBody.trim()) {
      showToast('请先输入或导入要修改的文档内容', true);
      return;
    }
    busy = true;
    busyLabel = format === 'pdf' ? '正在排版导出 PDF…' : '正在保存为 Word (.docx)…';
    renderIfMounted();

    try {
      let res;
      const payload = {
        title: docEditTitle.trim(),
        text: docEditBody,
        watermark: watermarkText.trim(),
        pageNumbers: addPageNumbers,
        filename: docEditTitle.trim() || `编辑文档-${new Date().toISOString().slice(0, 10)}`
      };
      if (hasNativeDocStudio()) {
        res = format === 'pdf' ? await DocStudio.textToPdf(payload) : await DocStudio.textToDocx(payload);
      } else if (typeof window.__mockDocStudio === 'function') {
        res = await window.__mockDocStudio({ action: format === 'pdf' ? 'textToPdf' : 'textToDocx', ...payload });
      } else {
        res = { ok: false, error: '当前为网页预览模式，请在手机 App 内导出修改后的文档' };
      }
      if (res?.ok) {
        lastResult = res;
        pushHistory(res);
        showToast(`已导出 ${res.displayName}`);
      } else {
        showToast(res?.error || '导出失败，请重试', true);
      }
    } catch (err) {
      showToast(err?.message || '导出异常', true);
    } finally {
      busy = false;
      busyLabel = '';
      renderIfMounted();
    }
  }

  /* ---------- PDF Toolkit Actions ---------- */
  async function convertDocumentFile(file, direction) {
    if (!file || busy) return;
    const isPdfToWord = direction === 'pdf2word';
    const fname = String(file.name || '');
    if (isPdfToWord) {
      if (fname && !/\.pdf$/i.test(fname) && file.type && !file.type.includes('pdf') && file.type !== 'application/octet-stream') {
        showToast('请选择标准 PDF (.pdf) 文件', true);
        return;
      }
    } else {
      if (/\.doc$/i.test(fname) && !/\.docx$/i.test(fname)) {
        showToast('仅支持标准 .docx 格式，请先将旧版 .doc 另存为 .docx', true);
        return;
      }
      if (fname && !/\.docx$/i.test(fname) && file.type && !file.type.includes('wordprocessingml') && file.type !== 'application/octet-stream' && file.type !== 'application/zip') {
        showToast('请选择标准 Word (.docx) 文件', true);
        return;
      }
    }

    busy = true;
    busyLabel = isPdfToWord ? `正在将 ${fname} 转为 Word…` : `正在将 ${fname} 转为 PDF…`;
    renderIfMounted();

    try {
      let res;
      if (hasNativeDocStudio()) {
        const ext = isPdfToWord ? '.pdf' : '.docx';
        const relPath = `docstudio/in-${Date.now()}${ext}`;
        await stageBlobToCache(file, relPath);
        const stem = (fname || '文档').replace(/\.(pdf|docx|doc)$/i, '');
        res = isPdfToWord
          ? await DocStudio.pdfToWord({ path: relPath, filename: stem })
          : await DocStudio.wordToPdf({ path: relPath, filename: stem });
        Filesystem.deleteFile({ path: relPath, directory: Directory.Cache }).catch(() => {});
      } else if (typeof window.__mockDocStudio === 'function') {
        res = await window.__mockDocStudio({ action: direction, filename: fname });
      } else {
        res = { ok: false, error: '当前为网页预览模式，请在手机 App 内使用离线互转' };
      }

      if (res?.ok) {
        lastResult = res;
        pushHistory(res);
        showToast(res.truncated
          ? `已转换前 ${res.pageCount} 页并保存：${res.displayName}`
          : `转换完成：${res.displayName}（共 ${res.pageCount} 页）`);
      } else {
        showToast(res?.error || '转换失败，请检查文件是否完整或加密', true);
      }
    } catch (err) {
      showToast(err?.message || '转换异常，请重试', true);
    } finally {
      busy = false;
      busyLabel = '';
      renderIfMounted();
    }
  }

  async function runPdfTool(fileOrList, toolKind) {
    if (busy) return;
    if (toolKind === 'merge') {
      const list = Array.from(fileOrList || []).filter(Boolean);
      if (list.length < 2) { showToast('请一次至少勾选 2 份 PDF 文件进行合并', true); return; }
      busy = true;
      busyLabel = `正在合并 ${list.length} 份 PDF…`;
      renderIfMounted();
      try {
        let res;
        if (hasNativeDocStudio()) {
          const staged = [];
          const batch = 'm' + Date.now();
          for (let i = 0; i < list.length; i++) {
            const p = `docstudio/${batch}/p-${i + 1}.pdf`;
            await stageBlobToCache(list[i], p);
            staged.push(p);
          }
          res = await DocStudio.mergePdfs({ paths: staged, filename: `合并文档-${new Date().toISOString().slice(0, 10)}` });
          for (const p of staged) Filesystem.deleteFile({ path: p, directory: Directory.Cache }).catch(() => {});
        } else if (typeof window.__mockDocStudio === 'function') {
          res = await window.__mockDocStudio({ action: 'mergePdfs', count: list.length });
        } else {
          res = { ok: false, error: '请在手机 App 内使用离线 PDF 合并' };
        }
        if (res?.ok) { lastResult = res; pushHistory(res); showToast(`合并完成：${res.displayName}（共 ${res.pageCount} 页）`); }
        else showToast(res?.error || '合并失败', true);
      } catch (err) { showToast(err?.message || '合并异常', true); }
      finally { busy = false; busyLabel = ''; renderIfMounted(); }
      return;
    }

    const file = fileOrList;
    if (!file) return;
    if (toolKind === 'split' && !splitRange.trim()) {
      showToast('请先输入页码范围，例如 1-3 或 1,3,5', true);
      return;
    }
    if (toolKind === 'watermark' && !pdfWmText.trim() && !pdfWmPageNum) {
      showToast('请输入水印文字或勾选底部页码', true);
      return;
    }

    busy = true;
    busyLabel = toolKind === 'split' ? `正在拆分 ${file.name}…`
      : toolKind === 'images' ? `正在将 ${file.name} 逐页存相册…`
      : toolKind === 'longimg' ? `正在将 ${file.name} 拼接为长图…`
      : toolKind === 'compress' ? `正在压缩瘦身 ${file.name}…`
      : `正在为 ${file.name} 添加水印…`;
    renderIfMounted();

    try {
      let res;
      const stem = (file.name || '文档').replace(/\.pdf$/i, '');
      if (hasNativeDocStudio()) {
        const relPath = `docstudio/tool-${Date.now()}.pdf`;
        await stageBlobToCache(file, relPath);
        if (toolKind === 'split') {
          res = await DocStudio.splitPdf({ path: relPath, pageRange: splitRange.trim(), filename: stem + '-提取' });
        } else if (toolKind === 'images') {
          res = await DocStudio.pdfToImages({ path: relPath, filename: stem });
        } else if (toolKind === 'longimg') {
          res = await DocStudio.pdfToLongImage({ path: relPath, filename: stem + '-长图' });
        } else if (toolKind === 'compress') {
          res = await DocStudio.compressPdf({ path: relPath, level: compressLevel, filename: stem + '-压缩' });
        } else {
          res = await DocStudio.watermarkPdf({ path: relPath, watermark: pdfWmText.trim(), pageNumbers: pdfWmPageNum, filename: stem + '-水印' });
        }
        Filesystem.deleteFile({ path: relPath, directory: Directory.Cache }).catch(() => {});
      } else if (typeof window.__mockDocStudio === 'function') {
        const actMap = { split: 'splitPdf', images: 'pdfToImages', longimg: 'pdfToLongImage', compress: 'compressPdf', watermark: 'watermarkPdf' };
        res = await window.__mockDocStudio({ action: actMap[toolKind], filename: file.name, pageRange: splitRange.trim(), level: compressLevel });
      } else {
        res = { ok: false, error: '请在手机 App 内使用离线 PDF 工具' };
      }

      if (res?.ok) {
        if (toolKind === 'images' || toolKind === 'longimg') {
          showToast(toolKind === 'longimg'
            ? `已保存 PDF 长图至「${res.savedPath || '相册 / PocketTools'}」`
            : `已导出 ${res.pageCount} 张高清图片至「${res.savedPath || '相册 / PocketTools'}」`);
        } else {
          lastResult = res;
          pushHistory(res);
          const extra = res.origSizeBytes ? `（${formatBytes(res.origSizeBytes)} → ${formatBytes(res.sizeBytes)}）` : '';
          showToast(`处理完成：${res.displayName}${extra}`);
        }
      } else {
        showToast(res?.error || '处理失败', true);
      }
    } catch (err) {
      showToast(err?.message || '处理异常', true);
    } finally {
      busy = false;
      busyLabel = '';
      renderIfMounted();
    }
  }

  async function triggerNativeFileAction(action, item) {
    if (!item?.cachePath) {
      showToast('该文件已保存在手机「Documents/PocketTools」目录中');
      return;
    }
    if (hasNativeDocStudio()) {
      const res = action === 'open'
        ? await DocStudio.openFile({ cachePath: item.cachePath, mimeType: item.mimeType })
        : await DocStudio.shareFile({ cachePath: item.cachePath, mimeType: item.mimeType, title: item.displayName });
      if (!res?.ok) showToast(res?.error || '操作失败', true);
    } else if (typeof window.__mockDocStudio === 'function') {
      await window.__mockDocStudio({ action, item });
      showToast(action === 'open' ? '已请求打开文档' : '已调起系统分享');
    } else {
      showToast('请在手机 App 内使用分享或外部应用打开');
    }
  }

  /* ---------- Full-Screen CamScanner Studio (with Brush Eraser & E-Signature) ---------- */
  async function openEditor(photoId, withSweep = false) {
    const photo = photos.find(p => p.id === photoId);
    if (!photo) return;
    try {
      const img = await loadImageFromFile(photo.file);
      editorState = {
        photoId,
        draftEdit: clonePhotoEdit(photo.edit),
        cropMode: false,
        eraseMode: false,
        compareOrig: false,
        showSliders: false,
        sweeping: withSweep,
        img,
        dragIdx: -1,
        activeStroke: null
      };
      mountEditorOverlay();
      if (withSweep) {
        setTimeout(() => {
          if (editorState) {
            editorState.sweeping = false;
            document.getElementById('doc-scan-beam')?.setAttribute('hidden', '');
          }
        }, 950);
      }
    } catch {
      showToast('无法加载该照片进行编辑', true);
    }
  }

  async function saveCurrentDraftToPhoto() {
    if (!editorState) return;
    const photo = photos.find(p => p.id === editorState.photoId);
    if (photo) {
      photo.edit = clonePhotoEdit(editorState.draftEdit);
      refreshPhotoThumb(photo);
    }
  }

  async function switchEditorPage(delta) {
    if (!editorState || photos.length <= 1) return;
    await saveCurrentDraftToPhoto();
    const curIdx = photos.findIndex(p => p.id === editorState.photoId);
    const nextIdx = curIdx + delta;
    if (nextIdx < 0 || nextIdx >= photos.length) return;
    openEditor(photos[nextIdx].id, false);
  }

  async function runOcrExtractText(overlay) {
    if (!editorState) return;
    const ocrBtn = overlay.querySelector('#doc-ed-ocr-btn');
    if (ocrBtn) ocrBtn.disabled = true;
    // 端侧离线 OCR 优先（秒出、零费用、不传图）；无结果或不可用时自动落回在线视觉模型。
    if (hasNativeOcr()) {
      try {
        showToast('正在本地识别文字…');
        const processed = processPhotoToCanvas(editorState.img, editorState.draftEdit, 1400);
        const b64 = processed.toDataURL('image/jpeg', 0.88).split(',')[1] || '';
        const res = await Ocr.recognizeText({ imageBase64: b64 });
        const localText = String(res?.text || '').trim();
        if (res?.ok && localText.length >= 2) {
          await saveCurrentDraftToPhoto();
          closeEditor();
          docEditBody = localText;
          if (!docEditTitle && titleText) docEditTitle = titleText;
          tab = 'editor';
          renderIfMounted();
          showToast('已本地识别并提取文字（未上传图片）');
          return;
        }
      } catch { /* 落回在线方案 */ }
      finally { if (ocrBtn) ocrBtn.disabled = false; }
    }
    const station = getActiveRelayStation();
    if (!station) {
      if (ocrBtn) ocrBtn.disabled = false;
      showToast('本地识别未出结果，且未配置在线模型接口；请配置接口后重试', true);
      return;
    }
    showToast('正在高精度识别文档文字…');
    try {
      const processed = processPhotoToCanvas(editorState.img, editorState.draftEdit, 1400);
      const dataUrl = processed.toDataURL('image/jpeg', 0.88);
      const endpoint = buildRelayEndpoint(station.baseUrl, '/chat/completions');
      const model = station.activeModel || station.model || 'gpt-4o-mini';
      let fullText = '';
      const task = streamRelayChat({
        url: endpoint,
        apiKey: station.apiKey,
        timeoutMs: 45000,
        payload: {
          model,
          messages: [
            {
              role: 'user',
              content: [
                {
                  type: 'text',
                  text: '请准确提取这张文档图片中的全部文字内容，严格保留原有段落、标题和落款格式，只输出纯文本，不要添加任何解释或多余符号。'
                },
                { type: 'image_url', image_url: { url: dataUrl } }
              ]
            }
          ],
          temperature: 0.1,
          stream: true
        },
        onDelta(delta) {
          if (delta?.fullText) fullText = delta.fullText;
        }
      });
      const res = await task.promise;
      if (!res?.ok) throw new Error(res?.error || `HTTP ${res?.status || 0}`);
      const cleaned = String(res.text || fullText || '').trim();
      if (!cleaned) {
        showToast('未能识别出文字，请确认画面清晰或模型支持识图', true);
        return;
      }
      await saveCurrentDraftToPhoto();
      closeEditor();
      docEditBody = cleaned;
      if (!docEditTitle && titleText) docEditTitle = titleText;
      tab = 'editor';
      renderIfMounted();
      showToast('已提取文字至「文档修改」，可直接编辑并导出 Word / PDF');
    } catch (err) {
      showToast('提取文字失败：' + (err?.message || '请检查中转站模型是否支持识图'), true);
    } finally {
      if (ocrBtn) ocrBtn.disabled = false;
    }
  }

  function closeEditor() {
    editorState = null;
    document.getElementById('doc-sig-modal')?.remove();
    document.getElementById('doc-editor-overlay')?.remove();
  }

  function openSignaturePad(overlay) {
    document.getElementById('doc-sig-modal')?.remove();
    const saved = readSavedSignature();
    let penColor = '#14171c';
    let drawing = false;
    let hasStroke = false;

    const modal = document.createElement('div');
    modal.id = 'doc-sig-modal';
    modal.className = 'doc-sig-modal';
    modal.innerHTML = `
      <div class="doc-sig-card">
        <div class="card-row-between">
          <strong>手写电子签名</strong>
          <button type="button" class="doc-ed-btn" id="doc-sig-close">关闭</button>
        </div>
        <canvas id="doc-sig-canvas" width="600" height="240"></canvas>
        <div class="doc-sig-bar">
          <div class="doc-sig-colors">
            <button type="button" class="sig-dot active" data-sigc="#14171c" style="background:#14171c" aria-label="黑色"></button>
            <button type="button" class="sig-dot" data-sigc="#1652c2" style="background:#1652c2" aria-label="蓝色"></button>
            <button type="button" class="sig-dot" data-sigc="#cc2424" style="background:#cc2424" aria-label="红色"></button>
          </div>
          <div class="doc-sig-btns">
            ${saved ? `<button type="button" class="doc-ed-chip" id="doc-sig-reuse">用上次签名</button>` : ''}
            <button type="button" class="doc-ed-chip" id="doc-sig-clear">重写</button>
            <button type="button" class="doc-ed-btn primary" id="doc-sig-ok">盖到本页</button>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(modal);

    const canvas = modal.querySelector('#doc-sig-canvas');
    const ctx = canvas.getContext('2d');
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 6;
    ctx.strokeStyle = penColor;

    const getPos = e => {
      const r = canvas.getBoundingClientRect();
      return {
        x: ((e.clientX - r.left) / Math.max(1, r.width)) * canvas.width,
        y: ((e.clientY - r.top) / Math.max(1, r.height)) * canvas.height
      };
    };

    canvas.addEventListener('pointerdown', e => {
      e.preventDefault();
      drawing = true;
      hasStroke = true;
      canvas.setPointerCapture?.(e.pointerId);
      const p = getPos(e);
      ctx.strokeStyle = penColor;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
    });
    canvas.addEventListener('pointermove', e => {
      if (!drawing) return;
      const p = getPos(e);
      ctx.lineTo(p.x, p.y);
      ctx.stroke();
    });
    const end = () => { drawing = false; };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);

    modal.querySelectorAll('[data-sigc]').forEach(btn => {
      btn.onclick = () => {
        penColor = btn.dataset.sigc;
        modal.querySelectorAll('[data-sigc]').forEach(b => b.classList.toggle('active', b === btn));
      };
    });

    modal.querySelector('#doc-sig-clear').onclick = () => { ctx.clearRect(0, 0, canvas.width, canvas.height); hasStroke = false; };
    modal.querySelector('#doc-sig-close').onclick = () => modal.remove();

    modal.querySelector('#doc-sig-reuse')?.addEventListener('click', () => {
      if (!editorState || !saved) return;
      editorState.draftEdit.signature = { dataUrl: saved, x: 0.74, y: 0.85, widthRatio: 0.28 };
      editorState.cropMode = false;
      editorState.eraseMode = false;
      modal.remove();
      renderEditorCanvas(overlay);
      showToast('已盖上电子签名，点击页面任意位置可移动');
    });

    modal.querySelector('#doc-sig-ok').onclick = () => {
      if (!hasStroke) { showToast('请先在画板上手写签名', true); return; }
      const dataUrl = canvas.toDataURL('image/png');
      saveSavedSignature(dataUrl);
      if (editorState) {
        editorState.draftEdit.signature = { dataUrl, x: 0.74, y: 0.85, widthRatio: 0.28 };
        editorState.cropMode = false;
        editorState.eraseMode = false;
      }
      modal.remove();
      renderEditorCanvas(overlay);
      showToast('已添加电子签名');
    };
  }

  function mountEditorOverlay() {
    document.getElementById('doc-editor-overlay')?.remove();
    if (!editorState) return;
    const idx = photos.findIndex(p => p.id === editorState.photoId);
    const draft = editorState.draftEdit;
    const nowTitle = titleText || `扫描文档 ${new Date().toISOString().slice(0, 10)}`;

    const overlay = document.createElement('div');
    overlay.id = 'doc-editor-overlay';
    overlay.className = 'doc-editor-overlay';
    overlay.innerHTML = `
      <header class="doc-ed-top">
        <button type="button" class="doc-ed-btn" id="doc-ed-cancel" aria-label="返回">←</button>
        <input type="text" class="doc-ed-title-inp" id="doc-ed-title-inp" value="${esc(nowTitle)}" aria-label="文档名称" />
        <button type="button" class="doc-ed-btn" id="doc-ed-tune-toggle">调节</button>
      </header>

      <div class="doc-ed-stage">
        <div class="doc-ed-canvas-wrap" id="doc-ed-wrap">
          <canvas id="doc-ed-canvas"></canvas>
          <button type="button" class="doc-ed-del-page" id="doc-ed-del-page" aria-label="删除此页">🗑</button>
          <div class="doc-scan-beam" id="doc-scan-beam" ${editorState.sweeping ? '' : 'hidden'}></div>
          <svg class="doc-crop-svg" id="doc-crop-svg" viewBox="0 0 1000 1000" preserveAspectRatio="none" hidden>
            <polygon id="doc-crop-poly" points="50,50 950,50 950,950 50,950"></polygon>
          </svg>
          <div class="doc-crop-handles" id="doc-crop-handles" hidden>
            <button type="button" class="doc-handle" data-corner="0" aria-label="左上角"></button>
            <button type="button" class="doc-handle" data-corner="1" aria-label="右上角"></button>
            <button type="button" class="doc-handle" data-corner="2" aria-label="右下角"></button>
            <button type="button" class="doc-handle" data-corner="3" aria-label="左下角"></button>
          </div>
        </div>
      </div>

      <div class="doc-ed-pagebar">
        <div class="doc-ed-pager">
          <button type="button" class="doc-ed-pgbtn" id="doc-ed-prev" ${idx <= 0 ? 'disabled' : ''}>◀</button>
          <span>${idx + 1} / ${photos.length}</span>
          <button type="button" class="doc-ed-pgbtn" id="doc-ed-next" ${idx >= photos.length - 1 ? 'disabled' : ''}>▶</button>
        </div>
        <div class="doc-ed-page-right">
          <button type="button" class="doc-ed-chip ${draft.a4Layout ? 'active' : ''}" id="doc-ed-a4-toggle">A4 纠偏</button>
          <button type="button" class="doc-ed-chip" id="doc-ed-erase-undo" ${draft.eraseStrokes?.length ? '' : 'hidden'}>撤销擦除</button>
          <button type="button" class="doc-ed-chip" id="doc-ed-crop-reset" ${draft.quad ? '' : 'hidden'}>还原裁剪</button>
          <button type="button" class="doc-ed-chip" id="doc-ed-sig-del" ${draft.signature ? '' : 'hidden'}>删签名</button>
          <button type="button" class="doc-ed-chip" id="doc-ed-compare">对比</button>
        </div>
      </div>

      <div class="doc-ed-controls">
        <div class="doc-ed-sliders" id="doc-ed-sliders" ${editorState.showSliders ? '' : 'hidden'}>
          <label>
            <span>亮度 <b id="doc-ed-bval">${draft.brightness > 0 ? '+' + draft.brightness : draft.brightness}</b></span>
            <input type="range" id="doc-ed-bright" min="-30" max="30" step="2" value="${draft.brightness}" />
          </label>
          <label>
            <span>对比 <b id="doc-ed-cval">${draft.contrast > 0 ? '+' + draft.contrast : draft.contrast}</b></span>
            <input type="range" id="doc-ed-contrast" min="-30" max="30" step="2" value="${draft.contrast}" />
          </label>
          <button type="button" class="doc-ed-chip doc-ed-allbtn" id="doc-ed-apply-all">将滤镜应用到全部 (${photos.length} 页)</button>
        </div>

        <div class="doc-ed-filters" role="radiogroup" aria-label="扫描滤镜">
          ${SCAN_FILTERS.map(f => `
            <button type="button" class="doc-ed-filter ${f.id === 'scan' ? 'is-pro' : ''} ${draft.filter === f.id ? 'active' : ''}" data-ed-filter="${f.id}">
              <span>${f.id === 'scan' ? '✦ ' : ''}${f.label}</span>
              <small>${f.hint}</small>
            </button>
          `).join('')}
        </div>

        <div class="doc-ed-bottombar is-seven">
          <button type="button" class="doc-ed-act" id="doc-ed-more"><span>＋</span><small>加页</small></button>
          <button type="button" class="doc-ed-act" id="doc-ed-rot-l"><span>↺</span><small>左转</small></button>
          <button type="button" class="doc-ed-act ${editorState.cropMode ? 'active' : ''}" id="doc-ed-crop-toggle"><span>⬔</span><small>裁剪</small></button>
          <button type="button" class="doc-ed-act ${editorState.eraseMode ? 'active' : ''}" id="doc-ed-erase-toggle"><span>⌫</span><small>擦除</small></button>
          <button type="button" class="doc-ed-act" id="doc-ed-ocr-btn"><span>T</span><small>识字</small></button>
          <button type="button" class="doc-ed-act" id="doc-ed-sig-btn"><span>✍</span><small>签名</small></button>
          <button type="button" class="doc-ed-confirm" id="doc-ed-save" aria-label="完成扫描">✓</button>
        </div>
      </div>
    `;

    document.body.appendChild(overlay);
    bindEditorEvents(overlay);
    renderEditorCanvas(overlay);
  }

  async function renderEditorCanvas(overlay) {
    if (!editorState) return;
    const canvas = overlay.querySelector('#doc-ed-canvas');
    const svg = overlay.querySelector('#doc-crop-svg');
    const handles = overlay.querySelector('#doc-crop-handles');
    const cropBtn = overlay.querySelector('#doc-ed-crop-toggle');
    const eraseBtn = overlay.querySelector('#doc-ed-erase-toggle');
    const undoBtn = overlay.querySelector('#doc-ed-erase-undo');
    const resetBtn = overlay.querySelector('#doc-ed-crop-reset');
    const sigDelBtn = overlay.querySelector('#doc-ed-sig-del');
    if (!canvas) return;

    const draft = editorState.draftEdit;
    const processed = (editorState.cropMode || editorState.compareOrig)
      ? drawRotatedCanvas(editorState.img, draft.rotate, 1280)
      : processPhotoToCanvas(editorState.img, draft, 1280);

    if (!editorState.cropMode && !editorState.compareOrig && draft.signature?.dataUrl) {
      await compositeSignatureOnCanvas(processed, draft.signature);
    }

    canvas.width = processed.width;
    canvas.height = processed.height;
    canvas.style.touchAction = editorState.eraseMode ? 'none' : 'auto';
    canvas.style.cursor = editorState.eraseMode ? 'crosshair' : 'default';
    const ctx = canvas.getContext('2d');
    ctx.drawImage(processed, 0, 0);

    cropBtn?.classList.toggle('active', editorState.cropMode);
    eraseBtn?.classList.toggle('active', editorState.eraseMode);
    if (resetBtn) resetBtn.hidden = !draft.quad;
    if (sigDelBtn) sigDelBtn.hidden = !draft.signature;
    if (undoBtn) undoBtn.hidden = !(draft.eraseStrokes?.length);

    if (editorState.cropMode) {
      if (!draft.quad) draft.quad = defaultCropQuad();
      svg.removeAttribute('hidden');
      svg.style.display = 'block';
      handles.hidden = false;
      syncCropOverlayDom(overlay);
    } else {
      svg.setAttribute('hidden', '');
      svg.style.display = 'none';
      handles.hidden = true;
    }
  }

  function syncCropOverlayDom(overlay) {
    const quad = editorState?.draftEdit?.quad;
    if (!quad) return;
    const poly = overlay.querySelector('#doc-crop-poly');
    if (poly) {
      poly.setAttribute('points', quad.map(p => `${(p.x * 1000).toFixed(1)},${(p.y * 1000).toFixed(1)}`).join(' '));
    }
    overlay.querySelectorAll('.doc-handle').forEach(h => {
      const idx = Number(h.dataset.corner);
      const pt = quad[idx];
      if (pt) {
        h.style.left = `${(pt.x * 100).toFixed(2)}%`;
        h.style.top = `${(pt.y * 100).toFixed(2)}%`;
      }
    });
  }

  function bindEditorEvents(overlay) {
    overlay.querySelector('#doc-ed-cancel')?.addEventListener('click', closeEditor);
    overlay.querySelector('#doc-ed-title-inp')?.addEventListener('input', e => { titleText = e.target.value; });

    overlay.querySelector('#doc-ed-tune-toggle')?.addEventListener('click', () => {
      if (!editorState) return;
      editorState.showSliders = !editorState.showSliders;
      const sl = overlay.querySelector('#doc-ed-sliders');
      if (sl) sl.hidden = !editorState.showSliders;
    });

    overlay.querySelector('#doc-ed-prev')?.addEventListener('click', () => switchEditorPage(-1));
    overlay.querySelector('#doc-ed-next')?.addEventListener('click', () => switchEditorPage(1));

    overlay.querySelector('#doc-ed-del-page')?.addEventListener('click', () => {
      if (!editorState) return;
      const curIdx = photos.findIndex(p => p.id === editorState.photoId);
      const found = photos[curIdx];
      if (found) revokePhotoUrls(found);
      photos = photos.filter(p => p.id !== editorState.photoId);
      if (!photos.length) {
        closeEditor();
        renderIfMounted();
      } else {
        const nextIdx = Math.min(curIdx, photos.length - 1);
        renderIfMounted();
        openEditor(photos[nextIdx].id, false);
      }
      showToast('已删除该页');
    });

    const compareBtn = overlay.querySelector('#doc-ed-compare');
    if (compareBtn) {
      const setCompare = on => {
        if (!editorState || editorState.cropMode) return;
        editorState.compareOrig = on;
        compareBtn.classList.toggle('active', on);
        renderEditorCanvas(overlay);
      };
      compareBtn.addEventListener('pointerdown', e => { e.preventDefault(); setCompare(true); });
      compareBtn.addEventListener('pointerup', () => setCompare(false));
      compareBtn.addEventListener('pointerleave', () => setCompare(false));
      compareBtn.addEventListener('pointercancel', () => setCompare(false));
    }

    overlay.querySelector('#doc-ed-more')?.addEventListener('click', async () => {
      await saveCurrentDraftToPhoto();
      const inputId = photoSource === 'camera' ? '#doc-camera-input' : (photoSource === 'book' ? '#doc-book-input' : '#doc-album-input');
      const input = root?.querySelector(inputId);
      input?.click();
    });

    overlay.querySelector('#doc-ed-a4-toggle')?.addEventListener('click', () => {
      if (!editorState) return;
      const next = !editorState.draftEdit.a4Layout;
      editorState.draftEdit.a4Layout = next;
      editorState.draftEdit.autoDeskew = next;
      editorState.cropMode = false;
      overlay.querySelector('#doc-ed-a4-toggle')?.classList.toggle('active', next);
      renderEditorCanvas(overlay);
      showToast(next ? '已开启 A4 自动纠偏排版' : '已关闭 A4 排版');
    });

    overlay.querySelector('#doc-ed-erase-toggle')?.addEventListener('click', () => {
      if (!editorState) return;
      editorState.eraseMode = !editorState.eraseMode;
      if (editorState.eraseMode) editorState.cropMode = false;
      renderEditorCanvas(overlay);
      if (editorState.eraseMode) showToast('涂抹擦除已开启：手指在污渍或隐私处涂抹即可变白');
    });

    overlay.querySelector('#doc-ed-erase-undo')?.addEventListener('click', () => {
      if (!editorState?.draftEdit?.eraseStrokes?.length) return;
      editorState.draftEdit.eraseStrokes.pop();
      renderEditorCanvas(overlay);
    });

    overlay.querySelector('#doc-ed-ocr-btn')?.addEventListener('click', () => runOcrExtractText(overlay));

    overlay.querySelector('#doc-ed-save')?.addEventListener('click', async () => {
      if (!editorState) return;
      const photo = photos.find(p => p.id === editorState.photoId);
      const nextEdit = clonePhotoEdit(editorState.draftEdit);
      closeEditor();
      if (photo) {
        photo.edit = nextEdit;
        await refreshPhotoThumb(photo);
      }
      renderIfMounted();
      showToast('扫描完成，可一键导出 PDF / Word / 长图');
    });

    overlay.querySelector('#doc-ed-apply-all')?.addEventListener('click', async () => {
      if (!editorState) return;
      const draft = clonePhotoEdit(editorState.draftEdit);
      defaultFilter = draft.filter;
      const current = photos.find(p => p.id === editorState.photoId);
      if (current) current.edit = draft;
      for (const p of photos) {
        if (p !== current) {
          p.edit.filter = draft.filter;
          p.edit.brightness = draft.brightness;
          p.edit.contrast = draft.contrast;
        }
      }
      closeEditor();
      renderIfMounted();
      showToast(`已将「${filterLabel(draft.filter)}」应用到全部 ${photos.length} 页`);
      for (const p of [...photos]) {
        if (photos.includes(p)) await refreshPhotoThumb(p);
      }
    });

    overlay.querySelector('#doc-ed-rot-l')?.addEventListener('click', () => {
      if (!editorState) return;
      editorState.draftEdit.rotate = (editorState.draftEdit.rotate + 270) % 360;
      editorState.draftEdit.quad = null;
      renderEditorCanvas(overlay);
    });

    overlay.querySelector('#doc-ed-crop-toggle')?.addEventListener('click', () => {
      if (!editorState) return;
      editorState.cropMode = !editorState.cropMode;
      if (editorState.cropMode) editorState.eraseMode = false;
      renderEditorCanvas(overlay);
    });

    overlay.querySelector('#doc-ed-crop-reset')?.addEventListener('click', () => {
      if (!editorState) return;
      editorState.draftEdit.quad = null;
      editorState.cropMode = false;
      renderEditorCanvas(overlay);
    });

    overlay.querySelector('#doc-ed-sig-btn')?.addEventListener('click', () => openSignaturePad(overlay));
    overlay.querySelector('#doc-ed-sig-del')?.addEventListener('click', () => {
      if (!editorState) return;
      editorState.draftEdit.signature = null;
      renderEditorCanvas(overlay);
      showToast('已移除本页电子签名');
    });

    // Canvas pointer events: white brush eraser when eraseMode, or tap to reposition signature
    const canvas = overlay.querySelector('#doc-ed-canvas');
    if (canvas) {
      const normPos = e => {
        const rect = canvas.getBoundingClientRect();
        return {
          x: Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width))),
          y: Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)))
        };
      };
      canvas.addEventListener('pointerdown', e => {
        if (!editorState || editorState.cropMode) return;
        if (editorState.eraseMode) {
          e.preventDefault();
          canvas.setPointerCapture?.(e.pointerId);
          const pt = normPos(e);
          const stroke = { r: 0.028, pts: [pt] };
          editorState.activeStroke = stroke;
          editorState.draftEdit.eraseStrokes.push(stroke);
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.beginPath();
          ctx.arc(pt.x * canvas.width, pt.y * canvas.height, Math.max(8, Math.round(0.028 * Math.max(canvas.width, canvas.height)) / 2), 0, Math.PI * 2);
          ctx.fill();
          const undoBtn = overlay.querySelector('#doc-ed-erase-undo');
          if (undoBtn) undoBtn.hidden = false;
        }
      });
      canvas.addEventListener('pointermove', e => {
        if (!editorState?.eraseMode || !editorState.activeStroke) return;
        const pt = normPos(e);
        const pts = editorState.activeStroke.pts;
        const prev = pts[pts.length - 1];
        pts.push(pt);
        const ctx = canvas.getContext('2d');
        ctx.strokeStyle = '#ffffff';
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.lineWidth = Math.max(8, Math.round(0.028 * Math.max(canvas.width, canvas.height)));
        ctx.beginPath();
        ctx.moveTo(prev.x * canvas.width, prev.y * canvas.height);
        ctx.lineTo(pt.x * canvas.width, pt.y * canvas.height);
        ctx.stroke();
      });
      const finishErase = () => { if (editorState) editorState.activeStroke = null; };
      canvas.addEventListener('pointerup', finishErase);
      canvas.addEventListener('pointercancel', finishErase);

      canvas.addEventListener('click', e => {
        if (!editorState || editorState.cropMode || editorState.eraseMode || !editorState.draftEdit.signature) return;
        const pt = normPos(e);
        editorState.draftEdit.signature.x = Math.max(0.1, Math.min(0.9, pt.x));
        editorState.draftEdit.signature.y = Math.max(0.1, Math.min(0.92, pt.y));
        renderEditorCanvas(overlay);
      });
    }

    overlay.querySelectorAll('[data-ed-filter]').forEach(btn => {
      btn.addEventListener('click', () => {
        if (!editorState) return;
        editorState.draftEdit.filter = btn.dataset.edFilter;
        editorState.cropMode = false;
        overlay.querySelectorAll('[data-ed-filter]').forEach(b => b.classList.toggle('active', b === btn));
        renderEditorCanvas(overlay);
      });
    });

    const brightInp = overlay.querySelector('#doc-ed-bright');
    const contrInp = overlay.querySelector('#doc-ed-contrast');
    const bVal = overlay.querySelector('#doc-ed-bval');
    const cVal = overlay.querySelector('#doc-ed-cval');
    let sliderTimer = null;
    const scheduleRedraw = () => {
      clearTimeout(sliderTimer);
      sliderTimer = setTimeout(() => renderEditorCanvas(overlay), 45);
    };
    brightInp?.addEventListener('input', () => {
      if (!editorState) return;
      const v = Number(brightInp.value) || 0;
      editorState.draftEdit.brightness = v;
      if (bVal) bVal.textContent = v > 0 ? '+' + v : String(v);
      editorState.cropMode = false;
      scheduleRedraw();
    });
    contrInp?.addEventListener('input', () => {
      if (!editorState) return;
      const v = Number(contrInp.value) || 0;
      editorState.draftEdit.contrast = v;
      if (cVal) cVal.textContent = v > 0 ? '+' + v : String(v);
      editorState.cropMode = false;
      scheduleRedraw();
    });

    const wrap = overlay.querySelector('#doc-ed-wrap');
    overlay.querySelectorAll('.doc-handle').forEach(handle => {
      handle.addEventListener('pointerdown', e => {
        if (!editorState?.cropMode) return;
        e.preventDefault();
        editorState.dragIdx = Number(handle.dataset.corner);
        handle.setPointerCapture?.(e.pointerId);
      });
      handle.addEventListener('pointermove', e => {
        if (!editorState || editorState.dragIdx < 0 || !wrap) return;
        const rect = wrap.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const nx = Math.max(0.01, Math.min(0.99, (e.clientX - rect.left) / rect.width));
        const ny = Math.max(0.01, Math.min(0.99, (e.clientY - rect.top) / rect.height));
        editorState.draftEdit.quad[editorState.dragIdx] = { x: nx, y: ny };
        syncCropOverlayDom(overlay);
      });
      const endDrag = () => { if (editorState) editorState.dragIdx = -1; };
      handle.addEventListener('pointerup', endDrag);
      handle.addEventListener('pointercancel', endDrag);
    });
  }

  function updateBusyDom() {
    const el = root?.querySelector('#doc-busy-text');
    if (el) el.textContent = busyLabel;
  }

  function renderIfMounted() {
    if (root) renderDocStudio(root);
  }

  function renderDocStudio(container) {
    root = container;
    const activeIdTpl = ID_TEMPLATES.find(t => t.id === idTemplate) || ID_TEMPLATES[0];

    container.innerHTML = `
      <div class="tool-pane doc-pane">
        <!-- 1:1 CamScanner Quick Feature Launcher Grid -->
        <div class="cs-launcher">
          <button type="button" class="cs-tile" data-cs-act="smart">
            <span class="cs-ico c-emerald">✦</span>
            <small>智能扫描</small>
          </button>
          <button type="button" class="cs-tile" data-cs-act="idcard">
            <span class="cs-ico c-blue">🪪</span>
            <small>证件扫描</small>
          </button>
          <button type="button" class="cs-tile" data-cs-act="exam">
            <span class="cs-ico c-violet">📝</span>
            <small>试卷翻新</small>
          </button>
          <button type="button" class="cs-tile" data-cs-act="ocr">
            <span class="cs-ico c-amber">T</span>
            <small>拍照识字</small>
          </button>
          <button type="button" class="cs-tile" data-cs-act="pdf2word">
            <span class="cs-ico c-indigo">W</span>
            <small>PDF转Word</small>
          </button>
          <button type="button" class="cs-tile" data-cs-act="word2pdf">
            <span class="cs-ico c-rose">P</span>
            <small>Word转PDF</small>
          </button>
          <button type="button" class="cs-tile" data-cs-act="editor">
            <span class="cs-ico c-teal">✎</span>
            <small>文档修改</small>
          </button>
          <button type="button" class="cs-tile" data-cs-act="pdftools">
            <span class="cs-ico c-slate">⊞</span>
            <small>PDF工具箱</small>
          </button>
        </div>

        <div class="seg-tabs doc-quad-tabs" role="tablist" aria-label="全能扫描工作台">
          <button type="button" class="${tab === 'photos' ? 'active' : ''}" data-doctab="photos">扫描成档</button>
          <button type="button" class="${tab === 'idcard' ? 'active' : ''}" data-doctab="idcard">证件扫描</button>
          <button type="button" class="${tab === 'editor' ? 'active' : ''}" data-doctab="editor">文档修改</button>
          <button type="button" class="${tab === 'convert' ? 'active' : ''}" data-doctab="convert">PDF工具</button>
        </div>

        <input id="doc-camera-input" type="file" accept="image/*" capture="environment" hidden />
        <input id="doc-album-input" type="file" accept="image/*" multiple hidden />
        <input id="doc-book-input" type="file" accept="image/*" multiple hidden />
        <input id="doc-id-front-input" type="file" accept="image/*" hidden />
        <input id="doc-id-back-input" type="file" accept="image/*" hidden />
        <input id="doc-pdf-input" type="file" accept=".pdf,application/pdf,application/octet-stream" hidden />
        <input id="doc-word-input" type="file" accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/octet-stream" hidden />
        <input id="doc-edit-import-input" type="file" accept=".docx,.txt,.md,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,application/octet-stream" hidden />
        <input id="doc-merge-input" type="file" accept=".pdf,application/pdf,application/octet-stream" multiple hidden />
        <input id="doc-split-input" type="file" accept=".pdf,application/pdf,application/octet-stream" hidden />
        <input id="doc-pdfimg-input" type="file" accept=".pdf,application/pdf,application/octet-stream" hidden />
        <input id="doc-pdflong-input" type="file" accept=".pdf,application/pdf,application/octet-stream" hidden />
        <input id="doc-compress-input" type="file" accept=".pdf,application/pdf,application/octet-stream" hidden />
        <input id="doc-pdfwm-input" type="file" accept=".pdf,application/pdf,application/octet-stream" hidden />

        ${busy ? `
          <div class="tool-card doc-busy-card" role="status">
            <strong id="doc-busy-text">${esc(busyLabel)}</strong>
            <p class="muted-note">纯离线高速处理中，请稍候…</p>
          </div>
        ` : ''}

        ${tab === 'photos' ? `
          <div class="tool-card field-stack">
            <div class="card-row-between">
              <h3>扫描文档 <small class="doc-count-chip">${photos.length} / 30</small></h3>
              ${photos.length ? `<button type="button" class="text-btn subtle" id="doc-clear-photos">清空全部</button>` : ''}
            </div>
            <div class="doc-source-tabs is-three" role="tablist" aria-label="添加照片方式">
              <button type="button" class="${photoSource === 'camera' ? 'active' : ''}" data-docsrc="camera" aria-selected="${photoSource === 'camera'}">拍照连拍</button>
              <button type="button" class="${photoSource === 'album' ? 'active' : ''}" data-docsrc="album" aria-selected="${photoSource === 'album'}">相册多选</button>
              <button type="button" class="${photoSource === 'book' ? 'active' : ''}" data-docsrc="book" aria-selected="${photoSource === 'book'}">拍书分双页</button>
            </div>

            ${photos.length ? `
              <div class="doc-filter-strip" role="radiogroup" aria-label="全局扫描滤镜">
                ${SCAN_FILTERS.map(f => `
                  <button type="button" class="doc-filter-pill ${defaultFilter === f.id ? 'active' : ''}" data-doc-gfilter="${f.id}">${f.label}</button>
                `).join('')}
              </div>

              <div class="doc-photo-grid">
                ${photos.map((p, idx) => `
                  <figure class="doc-photo-item">
                    <button type="button" class="doc-photo-thumb" data-ph-edit="${esc(p.id)}" aria-label="精修第 ${idx + 1} 页">
                      <img src="${esc(p.previewUrl)}" data-ph-img="${esc(p.id)}" alt="第 ${idx + 1} 页" />
                      <span class="doc-page-badge">P${idx + 1}</span>
                      <span class="doc-filter-badge" data-ph-tag="${esc(p.id)}">${p.scanning ? '扫描中…' : esc(filterLabel(p.edit.filter) + (p.edit.signature ? ' · 已签' : ''))}</span>
                    </button>
                    <div class="doc-photo-bar">
                      <button type="button" class="text-btn" data-ph-move="${idx}:-1" ${idx === 0 ? 'disabled' : ''} aria-label="前移">←</button>
                      <button type="button" class="text-btn" data-ph-move="${idx}:1" ${idx === photos.length - 1 ? 'disabled' : ''} aria-label="后移">→</button>
                      <button type="button" class="text-btn" data-ph-edit="${esc(p.id)}" aria-label="精修">修</button>
                      <button type="button" class="text-btn danger" data-ph-del="${esc(p.id)}" aria-label="移除">删</button>
                    </div>
                  </figure>
                `).join('')}
                ${photos.length < 30 ? `
                  <button type="button" class="doc-photo-add" id="doc-add-more-btn" ${busy ? 'disabled' : ''} aria-label="${photoSource === 'camera' ? '继续拍照' : photoSource === 'book' ? '继续拍书' : '继续选图'}">
                    <span class="doc-add-plus" aria-hidden="true">+</span>
                    <span class="doc-add-label">${photoSource === 'camera' ? '继续拍照' : photoSource === 'book' ? '继续拍书' : '继续选图'}</span>
                  </button>
                ` : ''}
              </div>
              ${photos.length >= 2 ? `
                <div class="doc-filter-strip" aria-label="A4 拼页排版">
                  <button type="button" class="doc-filter-pill ${collageMode === 1 ? 'active' : ''}" data-collage="1">单页 A4</button>
                  <button type="button" class="doc-filter-pill ${collageMode === 2 ? 'active' : ''}" data-collage="2">2合1 拼页</button>
                  <button type="button" class="doc-filter-pill ${collageMode === 4 ? 'active' : ''}" data-collage="4">4合1 拼页</button>
                </div>
              ` : ''}
              <label class="field-group">
                <span>文档名称 / 封面标题（可选）</span>
                <input type="text" id="doc-title-inp" value="${esc(titleText)}" placeholder="例如：核实情况报告 / 报销单据（留空按日期命名）" />
              </label>
              <div class="doc-opt-row">
                <input type="text" id="doc-wm-inp" value="${esc(watermarkText)}" placeholder="防盗水印（可选，如：仅供办理业务使用）" />
                <label class="doc-check-pill">
                  <input type="checkbox" id="doc-pgnum-chk" ${addPageNumbers ? 'checked' : ''} />
                  <span>加页码</span>
                </label>
              </div>
              <div class="doc-export-trio">
                <button type="button" class="accent-sm" id="doc-make-pdf" ${busy ? 'disabled' : ''}>生成 PDF</button>
                <button type="button" class="glass-btn" id="doc-make-word" ${busy ? 'disabled' : ''}>转 Word</button>
                <button type="button" class="glass-btn" id="doc-make-longimg" ${busy ? 'disabled' : ''}>存长图</button>
              </div>
            ` : `
              <div class="doc-empty-pick">
                <button type="button" class="accent-sm doc-primary-pick" id="${photoSource === 'camera' ? 'doc-camera-btn' : photoSource === 'book' ? 'doc-book-btn' : 'doc-album-btn'}" ${busy ? 'disabled' : ''}>
                  ${photoSource === 'camera'
                    ? '📷 立即拍照扫描（自动 A4 纠偏 · 超清 Pro）'
                    : photoSource === 'book'
                      ? '📖 拍/选摊开书页（自动一分为二成左右双页）'
                      : '🖼️ 从相册批量导入（自动 A4 纠偏 · 超清 Pro）'}
                </button>
                <p class="muted-note">自动检测纸边、校正倾斜文字、去阴影留红章并居中排到标准 A4 白纸；点任意扫描页可涂抹擦除污渍、提取文字、盖电子签名。</p>
              </div>
            `}
          </div>
        ` : tab === 'idcard' ? `
          <div class="tool-card field-stack">
            <div class="card-row-between">
              <h3>1:1 A4 证件扫描复印件</h3>
              <span class="metric-tag">${activeIdTpl.hint}</span>
            </div>
            <div class="doc-filter-strip">
              ${ID_TEMPLATES.map(t => `
                <button type="button" class="doc-filter-pill ${idTemplate === t.id ? 'active' : ''}" data-id-tpl="${t.id}">${t.label}</button>
              `).join('')}
            </div>
            <div class="cs-id-slots ${activeIdTpl.sides === 1 ? 'is-single' : ''}">
              <button type="button" class="cs-id-slot" id="doc-id-front-btn">
                ${idFront?.url ? `<img src="${esc(idFront.url)}" alt="证件正面" />` : `<span class="cs-id-plus">＋</span><strong>${activeIdTpl.sides === 1 ? '拍/选证件页' : '拍/选正面（人像面）'}</strong>`}
              </button>
              ${activeIdTpl.sides === 2 ? `
                <button type="button" class="cs-id-slot" id="doc-id-back-btn">
                  ${idBack?.url ? `<img src="${esc(idBack.url)}" alt="证件反面" />` : `<span class="cs-id-plus">＋</span><strong>拍/选反面（国徽面）</strong>`}
                </button>
              ` : ''}
            </div>
            <label class="field-group">
              <span>安全防盗水印（强烈建议，防证件被盗用）</span>
              <input type="text" id="doc-id-wm-inp" value="${esc(idWatermark)}" placeholder="例如：仅用于办理 XX 业务，他用无效" />
            </label>
            <div class="cfg-actions">
              <button type="button" class="accent-sm" id="doc-id-make-pdf" ${busy ? 'disabled' : ''}>生成 1:1 A4 PDF</button>
              <button type="button" class="glass-btn" id="doc-id-save-img" ${busy ? 'disabled' : ''}>存 1:1 A4 到相册</button>
            </div>
          </div>
        ` : tab === 'editor' ? `
          <div class="tool-card field-stack">
            <div class="card-row-between">
              <h3>文档修改与排版</h3>
              <button type="button" class="mini-pill" id="doc-edit-import-btn" ${busy ? 'disabled' : ''}>导入 Word / TXT</button>
            </div>
            <label class="field-group">
              <span>文档标题</span>
              <input type="text" id="doc-edit-title" value="${esc(docEditTitle)}" placeholder="输入文档标题（如：关于2026年核实情况的报告）" />
            </label>
            <div class="doc-find-bar">
              <input type="text" id="doc-find-inp" value="${esc(findText)}" placeholder="查找文字" />
              <input type="text" id="doc-rep-inp" value="${esc(replaceText)}" placeholder="替换为" />
              <button type="button" class="mini-pill" id="doc-replace-all">全部替换</button>
            </div>
            <div class="doc-fmt-bar">
              <button type="button" class="mini-pill" data-doc-fmt="h1"># 大标题</button>
              <button type="button" class="mini-pill" data-doc-fmt="h2">## 小标题</button>
              <button type="button" class="mini-pill" data-doc-fmt="bold">**加粗**</button>
              <button type="button" class="mini-pill" data-doc-fmt="date">插日期</button>
              <button type="button" class="mini-pill" id="doc-edit-translate">免费翻译</button>
              <button type="button" class="mini-pill" id="doc-edit-copy">复制全文</button>
              <button type="button" class="mini-pill danger" id="doc-edit-clear">清空</button>
            </div>
            <textarea id="doc-edit-body" class="doc-editor-textarea" rows="10" placeholder="可直接在此新建文档、接收扫描识字结果，或点右上角「导入 Word / TXT」导入手机文档直接改字、批量替换后导出新 Word / PDF。">${esc(docEditBody)}</textarea>
            <div class="doc-opt-row">
              <input type="text" id="doc-wm-inp" value="${esc(watermarkText)}" placeholder="PDF 防盗水印（可选）" />
              <label class="doc-check-pill">
                <input type="checkbox" id="doc-pgnum-chk" ${addPageNumbers ? 'checked' : ''} />
                <span>加页码</span>
              </label>
            </div>
            <div class="cfg-actions">
              <button type="button" class="accent-sm" id="doc-edit-export-word" ${busy ? 'disabled' : ''}>导出 Word (.docx)</button>
              <button type="button" class="glass-btn" id="doc-edit-export-pdf" ${busy ? 'disabled' : ''}>导出高清 PDF</button>
            </div>
          </div>
        ` : `
          <div class="tool-card field-stack">
            <h3>格式互转</h3>
            <div class="cfg-actions">
              <button type="button" class="accent-sm" id="doc-pick-pdf-btn" ${busy ? 'disabled' : ''}>PDF 转 Word</button>
              <button type="button" class="glass-btn" id="doc-pick-word-btn" ${busy ? 'disabled' : ''}>Word 转 PDF</button>
            </div>
          </div>

          <div class="tool-card field-stack">
            <h3>PDF 合并 · 转图片 · 转长图</h3>
            <div class="doc-export-trio">
              <button type="button" class="accent-sm" id="doc-merge-btn" ${busy ? 'disabled' : ''}>PDF 合并</button>
              <button type="button" class="glass-btn" id="doc-pdfimg-btn" ${busy ? 'disabled' : ''}>转多张图</button>
              <button type="button" class="glass-btn" id="doc-pdflong-btn" ${busy ? 'disabled' : ''}>转长图</button>
            </div>
          </div>

          <div class="tool-card field-stack">
            <h3>PDF 按页拆分提取</h3>
            <div class="doc-opt-row">
              <input type="text" id="doc-split-range" value="${esc(splitRange)}" placeholder="页码范围，例如：1-3, 5" />
              <button type="button" class="accent-sm" id="doc-split-btn" ${busy ? 'disabled' : ''}>选 PDF 拆分</button>
            </div>
          </div>

          <div class="tool-card field-stack">
            <h3>PDF 压缩瘦身</h3>
            <div class="doc-filter-strip">
              <button type="button" class="doc-filter-pill ${compressLevel === 'high' ? 'active' : ''}" data-cmp-lv="high">高清轻压</button>
              <button type="button" class="doc-filter-pill ${compressLevel === 'balanced' ? 'active' : ''}" data-cmp-lv="balanced">均衡推荐</button>
              <button type="button" class="doc-filter-pill ${compressLevel === 'compact' ? 'active' : ''}" data-cmp-lv="compact">极小体积</button>
            </div>
            <button type="button" class="accent-sm" id="doc-compress-btn" ${busy ? 'disabled' : ''}>选择 PDF 一键压缩瘦身</button>
          </div>

          <div class="tool-card field-stack">
            <h3>PDF 批量加水印与页码</h3>
            <div class="doc-opt-row">
              <input type="text" id="doc-pdfwm-inp" value="${esc(pdfWmText)}" placeholder="水印文字（如：仅供办理业务使用）" />
              <label class="doc-check-pill">
                <input type="checkbox" id="doc-pdfwm-pg" ${pdfWmPageNum ? 'checked' : ''} />
                <span>页码</span>
              </label>
            </div>
            <button type="button" class="accent-sm" id="doc-pdfwm-btn" ${busy ? 'disabled' : ''}>选择 PDF 加防盗水印</button>
          </div>
        `}

        ${lastResult ? `
          <article class="tool-card doc-result-card">
            <div class="card-row-between">
              <h3>处理完成</h3>
              <span class="metric-tag">${lastResult.mimeType?.includes('pdf') ? 'PDF' : 'DOCX'} · 共 ${lastResult.pageCount || 1} 页</span>
            </div>
            <p class="doc-result-name">${esc(lastResult.displayName)}</p>
            <p class="muted-note">${esc([formatBytes(lastResult.sizeBytes), '已存至 ' + (lastResult.savedPath || 'Documents/PocketTools')].filter(Boolean).join(' · '))}</p>
            <div class="cfg-actions">
              <button type="button" class="accent-sm" id="doc-share-btn">系统分享文档</button>
              <button type="button" class="glass-btn" id="doc-open-btn">用其他应用打开</button>
            </div>
          </article>
        ` : ''}

        ${history.length ? (() => {
          const filteredHist = history.filter(item => {
            if (histFilter === 'pdf' && !item.mimeType?.includes('pdf')) return false;
            if (histFilter === 'docx' && item.mimeType?.includes('pdf')) return false;
            if (histSearch.trim() && !String(item.displayName || '').toLowerCase().includes(histSearch.trim().toLowerCase())) return false;
            return true;
          });
          return `
          <div class="tool-card field-stack">
            <div class="card-row-between">
              <h3>我的文档库 (${history.length})</h3>
              <button type="button" class="text-btn subtle" id="doc-clear-hist">清空记录</button>
            </div>
            <div class="doc-opt-row">
              <input type="text" id="doc-hist-search" value="${esc(histSearch)}" placeholder="搜索已生成文档…" />
              <div class="doc-hist-tabs">
                <button type="button" class="mini-pill ${histFilter === 'all' ? 'active' : ''}" data-hfilt="all">全部</button>
                <button type="button" class="mini-pill ${histFilter === 'pdf' ? 'active' : ''}" data-hfilt="pdf">PDF</button>
                <button type="button" class="mini-pill ${histFilter === 'docx' ? 'active' : ''}" data-hfilt="docx">Word</button>
              </div>
            </div>
            <div class="dy-hist-list">
              ${filteredHist.length ? filteredHist.map(item => `
                <div class="doc-hist-row">
                  <span class="dy-hist-ph">${item.mimeType?.includes('pdf') ? 'PDF' : 'DOCX'}</span>
                  <span class="dy-hist-copy">
                    <strong>${esc(item.displayName)}</strong>
                    <small>${esc([`共 ${item.pageCount || 1} 页`, formatBytes(item.sizeBytes)].filter(Boolean).join(' · '))}</small>
                  </span>
                  <div class="doc-hist-actions">
                    <button type="button" class="mini-pill" data-doc-open="${esc(item.id)}">打开</button>
                    <button type="button" class="mini-pill" data-doc-share="${esc(item.id)}">分享</button>
                    <button type="button" class="mini-pill danger" data-doc-del="${esc(item.id)}" aria-label="删除记录">删除</button>
                  </div>
                </div>
              `).join('') : `<p class="muted-note">没有匹配的文档记录</p>`}
            </div>
          </div>`;
        })() : ''}
      </div>
    `;

    bindEvents(container);
  }

  function bindEvents(container) {
    const camInput = container.querySelector('#doc-camera-input');
    const albumInput = container.querySelector('#doc-album-input');
    const bookInput = container.querySelector('#doc-book-input');
    const idFrontInput = container.querySelector('#doc-id-front-input');
    const idBackInput = container.querySelector('#doc-id-back-input');
    const pdfInput = container.querySelector('#doc-pdf-input');
    const wordInput = container.querySelector('#doc-word-input');
    const editImportInput = container.querySelector('#doc-edit-import-input');
    const mergeInput = container.querySelector('#doc-merge-input');
    const splitInput = container.querySelector('#doc-split-input');
    const pdfImgInput = container.querySelector('#doc-pdfimg-input');
    const pdfLongInput = container.querySelector('#doc-pdflong-input');
    const compressInput = container.querySelector('#doc-compress-input');
    const pdfWmInput = container.querySelector('#doc-pdfwm-input');

    // CamScanner Quick Feature Launcher buttons
    container.querySelectorAll('[data-cs-act]').forEach(btn => {
      btn.onclick = () => {
        const act = btn.dataset.csAct;
        if (act === 'smart') {
          defaultFilter = 'scan';
          tab = 'photos';
          renderDocStudio(container);
          showToast('已进入「智能扫描 · 超清 Pro」模式');
        } else if (act === 'idcard') {
          tab = 'idcard';
          renderDocStudio(container);
        } else if (act === 'exam') {
          defaultFilter = 'exam';
          tab = 'photos';
          renderDocStudio(container);
          showToast('已切换「试卷翻新 · 去蓝红手写」模式，导入或拍照即可还原空白试卷');
        } else if (act === 'ocr') {
          if (photos.length) openEditor(photos[photos.length - 1].id, false);
          else {
            tab = 'photos';
            renderDocStudio(container);
            showToast('拍/选照片后点底部「识字」即可提取全部文字并编辑');
          }
        } else if (act === 'pdf2word') {
          pdfInput?.click();
        } else if (act === 'word2pdf') {
          wordInput?.click();
        } else if (act === 'editor') {
          tab = 'editor';
          renderDocStudio(container);
        } else if (act === 'pdftools') {
          tab = 'convert';
          renderDocStudio(container);
        }
      };
    });

    container.querySelectorAll('[data-doctab]').forEach(btn => {
      btn.onclick = () => { tab = btn.dataset.doctab; renderDocStudio(container); };
    });

    container.querySelectorAll('[data-docsrc]').forEach(btn => {
      btn.onclick = () => { photoSource = btn.dataset.docsrc; renderDocStudio(container); };
    });

    container.querySelectorAll('[data-doc-gfilter]').forEach(btn => {
      btn.onclick = () => applyGlobalFilter(btn.dataset.docGfilter);
    });

    container.querySelectorAll('[data-id-tpl]').forEach(btn => {
      btn.onclick = () => { idTemplate = btn.dataset.idTpl; renderDocStudio(container); };
    });

    container.querySelectorAll('[data-cmp-lv]').forEach(btn => {
      btn.onclick = () => { compressLevel = btn.dataset.cmpLv; renderDocStudio(container); };
    });

    container.querySelectorAll('[data-collage]').forEach(btn => {
      btn.onclick = () => { collageMode = Number(btn.dataset.collage) || 1; renderDocStudio(container); };
    });

    container.querySelectorAll('[data-hfilt]').forEach(btn => {
      btn.onclick = () => { histFilter = btn.dataset.hfilt; renderDocStudio(container); };
    });

    container.querySelector('#doc-hist-search')?.addEventListener('input', e => {
      histSearch = e.target.value;
      renderDocStudio(container);
      const inp = root?.querySelector('#doc-hist-search');
      if (inp) { inp.focus(); inp.setSelectionRange(histSearch.length, histSearch.length); }
    });

    container.querySelector('#doc-camera-btn')?.addEventListener('click', () => camInput?.click());
    container.querySelector('#doc-album-btn')?.addEventListener('click', () => albumInput?.click());
    container.querySelector('#doc-book-btn')?.addEventListener('click', () => bookInput?.click());
    container.querySelector('#doc-add-more-btn')?.addEventListener('click', () => {
      if (photoSource === 'camera') camInput?.click();
      else if (photoSource === 'book') bookInput?.click();
      else albumInput?.click();
    });
    container.querySelector('#doc-id-front-btn')?.addEventListener('click', () => idFrontInput?.click());
    container.querySelector('#doc-id-back-btn')?.addEventListener('click', () => idBackInput?.click());
    container.querySelector('#doc-id-make-pdf')?.addEventListener('click', () => exportIdCard('pdf'));
    container.querySelector('#doc-id-save-img')?.addEventListener('click', () => exportIdCard('gallery'));

    container.querySelector('#doc-pick-pdf-btn')?.addEventListener('click', () => pdfInput?.click());
    container.querySelector('#doc-pick-word-btn')?.addEventListener('click', () => wordInput?.click());
    container.querySelector('#doc-edit-import-btn')?.addEventListener('click', () => editImportInput?.click());
    container.querySelector('#doc-merge-btn')?.addEventListener('click', () => mergeInput?.click());
    container.querySelector('#doc-split-btn')?.addEventListener('click', () => splitInput?.click());
    container.querySelector('#doc-pdfimg-btn')?.addEventListener('click', () => pdfImgInput?.click());
    container.querySelector('#doc-pdflong-btn')?.addEventListener('click', () => pdfLongInput?.click());
    container.querySelector('#doc-compress-btn')?.addEventListener('click', () => compressInput?.click());
    container.querySelector('#doc-pdfwm-btn')?.addEventListener('click', () => pdfWmInput?.click());

    camInput?.addEventListener('change', () => { if (camInput.files?.length) addPhotos(camInput.files); camInput.value = ''; });
    albumInput?.addEventListener('change', () => { if (albumInput.files?.length) addPhotos(albumInput.files); albumInput.value = ''; });
    bookInput?.addEventListener('change', () => { if (bookInput.files?.length) addBookSpreadFiles(bookInput.files); bookInput.value = ''; });
    idFrontInput?.addEventListener('change', () => {
      const f = idFrontInput.files?.[0];
      idFrontInput.value = '';
      if (!f) return;
      if (idFront?.url) URL.revokeObjectURL(idFront.url);
      idFront = { file: f, url: URL.createObjectURL(f) };
      renderDocStudio(container);
    });
    idBackInput?.addEventListener('change', () => {
      const f = idBackInput.files?.[0];
      idBackInput.value = '';
      if (!f) return;
      if (idBack?.url) URL.revokeObjectURL(idBack.url);
      idBack = { file: f, url: URL.createObjectURL(f) };
      renderDocStudio(container);
    });

    pdfInput?.addEventListener('change', () => { const f = pdfInput.files?.[0]; pdfInput.value = ''; if (f) convertDocumentFile(f, 'pdf2word'); });
    wordInput?.addEventListener('change', () => { const f = wordInput.files?.[0]; wordInput.value = ''; if (f) convertDocumentFile(f, 'word2pdf'); });
    editImportInput?.addEventListener('change', () => { const f = editImportInput.files?.[0]; editImportInput.value = ''; if (f) importDocForEditing(f); });
    mergeInput?.addEventListener('change', () => { const fl = mergeInput.files; if (fl?.length) runPdfTool(fl, 'merge'); mergeInput.value = ''; });
    splitInput?.addEventListener('change', () => { const f = splitInput.files?.[0]; splitInput.value = ''; if (f) runPdfTool(f, 'split'); });
    pdfImgInput?.addEventListener('change', () => { const f = pdfImgInput.files?.[0]; pdfImgInput.value = ''; if (f) runPdfTool(f, 'images'); });
    pdfLongInput?.addEventListener('change', () => { const f = pdfLongInput.files?.[0]; pdfLongInput.value = ''; if (f) runPdfTool(f, 'longimg'); });
    compressInput?.addEventListener('change', () => { const f = compressInput.files?.[0]; compressInput.value = ''; if (f) runPdfTool(f, 'compress'); });
    pdfWmInput?.addEventListener('change', () => { const f = pdfWmInput.files?.[0]; pdfWmInput.value = ''; if (f) runPdfTool(f, 'watermark'); });

    container.querySelector('#doc-title-inp')?.addEventListener('input', e => { titleText = e.target.value; });
    container.querySelector('#doc-wm-inp')?.addEventListener('input', e => { watermarkText = e.target.value; });
    container.querySelector('#doc-pgnum-chk')?.addEventListener('change', e => { addPageNumbers = e.target.checked; });
    container.querySelector('#doc-id-wm-inp')?.addEventListener('input', e => { idWatermark = e.target.value; });
    container.querySelector('#doc-split-range')?.addEventListener('input', e => { splitRange = e.target.value; });
    container.querySelector('#doc-pdfwm-inp')?.addEventListener('input', e => { pdfWmText = e.target.value; });
    container.querySelector('#doc-pdfwm-pg')?.addEventListener('change', e => { pdfWmPageNum = e.target.checked; });

    // Document text editor events
    container.querySelector('#doc-edit-title')?.addEventListener('input', e => { docEditTitle = e.target.value; });
    container.querySelector('#doc-edit-body')?.addEventListener('input', e => { docEditBody = e.target.value; });
    container.querySelector('#doc-find-inp')?.addEventListener('input', e => { findText = e.target.value; });
    container.querySelector('#doc-rep-inp')?.addEventListener('input', e => { replaceText = e.target.value; });
    container.querySelector('#doc-replace-all')?.addEventListener('click', () => {
      if (!findText) { showToast('请先输入要查找的文字', true); return; }
      const parts = docEditBody.split(findText);
      const hits = parts.length - 1;
      if (hits <= 0) { showToast('正文中未找到该文字'); return; }
      docEditBody = parts.join(replaceText);
      renderDocStudio(container);
      showToast(`已替换 ${hits} 处`);
    });
    container.querySelectorAll('[data-doc-fmt]').forEach(btn => {
      btn.onclick = () => {
        const ta = container.querySelector('#doc-edit-body');
        if (!ta) return;
        const kind = btn.dataset.docFmt;
        const insert = kind === 'h1' ? '\n# 标题\n'
          : kind === 'h2' ? '\n## 小标题\n'
          : kind === 'bold' ? '\n**加粗内容**\n'
          : new Date().toLocaleDateString('zh-CN');
        const start = ta.selectionStart ?? docEditBody.length;
        const end = ta.selectionEnd ?? docEditBody.length;
        docEditBody = docEditBody.slice(0, start) + insert + docEditBody.slice(end);
        ta.value = docEditBody;
        ta.focus();
      };
    });
    container.querySelector('#doc-edit-translate')?.addEventListener('click', translateEditorTextFree);
    container.querySelector('#doc-edit-copy')?.addEventListener('click', async () => {
      const full = [docEditTitle.trim(), docEditBody.trim()].filter(Boolean).join('\n\n');
      if (!full) { showToast('当前没有可复制的内容', true); return; }
      try {
        await navigator.clipboard.writeText(full);
        showToast('已复制全文到剪贴板');
      } catch {
        showToast('已准备好文本，请长按正文框复制');
      }
    });
    container.querySelector('#doc-edit-clear')?.addEventListener('click', () => {
      docEditTitle = '';
      docEditBody = '';
      renderDocStudio(container);
      showToast('已清空编辑器');
    });
    container.querySelector('#doc-edit-export-word')?.addEventListener('click', () => exportEditedDocument('word'));
    container.querySelector('#doc-edit-export-pdf')?.addEventListener('click', () => exportEditedDocument('pdf'));

    container.querySelector('#doc-clear-photos')?.addEventListener('click', clearPhotos);
    container.querySelector('#doc-make-pdf')?.addEventListener('click', () => convertPhotos('pdf'));
    container.querySelector('#doc-make-word')?.addEventListener('click', () => convertPhotos('word'));
    container.querySelector('#doc-make-longimg')?.addEventListener('click', () => convertPhotos('longimg'));

    container.querySelectorAll('[data-ph-edit]').forEach(btn => { btn.onclick = () => openEditor(btn.dataset.phEdit, false); });

    container.querySelectorAll('[data-ph-move]').forEach(btn => {
      btn.onclick = () => {
        const [rawIdx, rawDir] = btn.dataset.phMove.split(':');
        const idx = Number(rawIdx);
        const next = idx + Number(rawDir);
        if (next < 0 || next >= photos.length) return;
        [photos[idx], photos[next]] = [photos[next], photos[idx]];
        renderDocStudio(container);
      };
    });

    container.querySelectorAll('[data-ph-del]').forEach(btn => {
      btn.onclick = () => {
        const found = photos.find(p => p.id === btn.dataset.phDel);
        if (found) revokePhotoUrls(found);
        photos = photos.filter(p => p.id !== btn.dataset.phDel);
        renderDocStudio(container);
      };
    });

    container.querySelector('#doc-share-btn')?.addEventListener('click', () => triggerNativeFileAction('share', lastResult));
    container.querySelector('#doc-open-btn')?.addEventListener('click', () => triggerNativeFileAction('open', lastResult));

    container.querySelectorAll('[data-doc-open]').forEach(btn => {
      btn.onclick = () => { const item = history.find(h => h.id === btn.dataset.docOpen); if (item) triggerNativeFileAction('open', item); };
    });
    container.querySelectorAll('[data-doc-share]').forEach(btn => {
      btn.onclick = () => { const item = history.find(h => h.id === btn.dataset.docShare); if (item) triggerNativeFileAction('share', item); };
    });
    container.querySelectorAll('[data-doc-del]').forEach(btn => {
      btn.onclick = () => {
        history = history.filter(h => h.id !== btn.dataset.docDel);
        saveHistory(history);
        renderDocStudio(container);
        showToast('已删除该条记录');
      };
    });
    container.querySelector('#doc-clear-hist')?.addEventListener('click', () => {
      history = [];
      saveHistory(history);
      renderDocStudio(container);
      showToast('已清空生成记录');
    });
  }

  return {
    renderDocStudio,
    unmountDocStudio() {
      closeEditor();
      root = null;
    }
  };
}
