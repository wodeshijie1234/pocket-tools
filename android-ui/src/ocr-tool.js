import { registerPlugin } from '@capacitor/core';
import { Share } from '@capacitor/share';

// 端侧离线 OCR：ML Kit 中文模型打进 APK，无需联网、零费用、秒级出结果。
const Ocr = registerPlugin('Ocr');
const hasNativeOcr = () => Array.isArray(window.Capacitor?.PluginHeaders) && window.Capacitor.PluginHeaders.some(p=>p.name==='Ocr');

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const MAX = 1600;
        let w = img.naturalWidth || img.width || 0;
        let h = img.naturalHeight || img.height || 0;
        if (!w || !h) throw new Error('图片尺寸无效');
        if (Math.max(w, h) > MAX) {
          const scale = MAX / Math.max(w, h);
          w = Math.max(1, Math.round(w * scale));
          h = Math.max(1, Math.round(h * scale));
        }
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.9);
        resolve(String(dataUrl || '').split(',')[1] || '');
      } catch (e) {
        reject(e);
      } finally {
        URL.revokeObjectURL(url);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || '').split(',')[1] || '');
      reader.onerror = () => reject(new Error('读取失败'));
      reader.readAsDataURL(file);
    };
    img.src = url;
  });
}

export function createOcrToolController({ showToast }) {
  const state = { results: [], busy: false, progress: '' };

  function esc(v) {
    return String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  }

  function html(root) {
    const total = state.results.reduce((n, r) => n + r.text.length, 0);
    root.innerHTML = `
      <div class="tool-pane ocr-tool">
        <p class="page-description">识别图片中的文字，模型内置在手机里：不联网、不花钱、不传图。</p>
        <div class="ocr-import">
          <button type="button" class="accent-sm" id="ocr-pick-btn">选择图片（可多选）</button>
          <input type="file" id="ocr-file-input" accept="image/*" multiple hidden />
          ${state.busy ? `<span class="ocr-progress">${esc(state.progress || '识别中…')}</span>` : ''}
        </div>
        ${state.results.length ? `
          <div class="ocr-results">
            ${state.results.map((r, i) => `
              <section class="tool-card ocr-result-card">
                <header class="ocr-card-head">
                  <strong>${esc(r.name)}</strong>
                  <small>${r.text.length} 字</small>
                  <button type="button" class="ocr-copy-one" data-idx="${i}">复制</button>
                </header>
                <pre class="ocr-text">${esc(r.text) || '<i>（未识别出文字）</i>'}</pre>
              </section>`).join('')}
          </div>
          <div class="ocr-actions">
            <button type="button" class="accent-sm" id="ocr-copy-all">复制全部（${total} 字）</button>
            <button type="button" class="glass-btn" id="ocr-share-all">分享</button>
            <button type="button" class="glass-btn" id="ocr-clear">清空</button>
          </div>
        ` : `
          <div class="tool-card">
            <h3>适合这些场景</h3>
            <ol class="chengkong-steps">
              <li><strong>证照资料</strong><span>截图、扫描件、纸质文件拍照转文字。</span></li>
              <li><strong>复制不了的文字</strong><span>App 里只能看不能选中的内容，截图就能提取。</span></li>
              <li><strong>隐私敏感</strong><span>图片不离开手机，适合含个人信息的截图。</span></li>
            </ol>
          </div>
        `}
      </div>`;
    bind(root);
  }

  function bind(root) {
    const pick = root.querySelector('#ocr-file-input');
    root.querySelector('#ocr-pick-btn')?.addEventListener('click', () => {
      if (!hasNativeOcr()) return showToast('图片识字需要在本 App 内使用', true);
      if (state.busy) return;
      pick?.click();
    });
    pick?.addEventListener('change', () => {
      const files = Array.from(pick.files || []);
      pick.value = '';
      if (files.length) recognize(files, root);
    });
    for (const btn of root.querySelectorAll('.ocr-copy-one')) {
      btn.onclick = async () => {
        const r = state.results[Number(btn.dataset.idx)];
        if (!r) return;
        try { await navigator.clipboard.writeText(r.text); showToast('已复制'); }
        catch { showToast('复制失败', true); }
      };
    }
    root.querySelector('#ocr-copy-all')?.addEventListener('click', async () => {
      const all = state.results.map(r => `【${r.name}】\n${r.text}`).join('\n\n');
      try { await navigator.clipboard.writeText(all); showToast(`已复制 ${all.length} 字`); }
      catch { showToast('复制失败', true); }
    });
    root.querySelector('#ocr-share-all')?.addEventListener('click', async () => {
      const all = state.results.map(r => `【${r.name}】\n${r.text}`).join('\n\n');
      try { await Share.share({ title: '图片识字结果', text: all }); } catch { showToast('分享取消'); }
    });
    root.querySelector('#ocr-clear')?.addEventListener('click', () => {
      state.results = [];
      render(root);
    });
  }

  async function recognize(files, root) {
    state.busy = true;
    try {
      for (let i = 0; i < files.length; i++) {
        state.progress = `识别中 ${i + 1}/${files.length}：${files[i].name.slice(0, 18)}`;
        render(root);
        const b64 = await fileToBase64(files[i]);
        const res = await Ocr.recognizeText({ imageBase64: b64 });
        if (!res?.ok) throw new Error(res?.error || '识别失败');
        state.results.push({ name: files[i].name, text: String(res.text || '').trim(), ts: Date.now() });
      }
      showToast(`识别完成：共 ${state.results.reduce((n, r) => n + r.text.length, 0)} 字`);
    } catch (err) {
      showToast(err?.message || '识别失败', true);
    } finally {
      state.busy = false;
      state.progress = '';
      render(root);
    }
  }

  function render(root) { html(root); }
  return { renderOcr: render };
}
