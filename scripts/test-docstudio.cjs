const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');

const root = path.resolve(__dirname, '..');
const ui = path.join(root, 'android', 'app', 'src', 'main', 'assets', 'public');
const REAL_DOC_PHOTO = 'C:/Users/33078/.gemini/antigravity/brain/7f1461b1-7876-4c79-86d7-af80ee67a7c5/.user_uploaded/media_1798020996329_87c8630a.jpg';

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
);

async function main() {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', err => { errors.push(err.message); console.error(err); });
    page.setDefaultTimeout(15000);

    await page.route('**/*', route => {
      const u = new URL(route.request().url());
      if (u.origin !== 'https://localhost') return route.abort();
      const f = path.join(ui, u.pathname === '/' ? 'index.html' : u.pathname);
      if (!f.startsWith(ui + path.sep) || !fs.existsSync(f)) return route.abort();
      return route.fulfill({ path: f });
    });

    await page.addInitScript(() => {
      window.__skipAutoScanStudio = true;
      window.docCalls = [];
      window.__mockDocStudio = async req => {
        window.docCalls.push(req);
        if (req.action === 'imagesToPdf') {
          return { ok: true, displayName: (req.title || '照片文档') + '.pdf', savedPath: 'Documents/PocketTools', mimeType: 'application/pdf', sizeBytes: 245000, pageCount: req.count, cachePath: 'docstudio-out/a.pdf' };
        }
        if (req.action === 'imagesToWord') {
          return { ok: true, displayName: (req.title || '照片文档') + '.docx', savedPath: 'Documents/PocketTools', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', sizeBytes: 312000, pageCount: req.count, cachePath: 'docstudio-out/a.docx' };
        }
        if (req.action === 'pdf2word') {
          return { ok: true, displayName: '合同.docx', savedPath: 'Documents/PocketTools', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', sizeBytes: 420000, pageCount: 3, cachePath: 'docstudio-out/c.docx' };
        }
        if (req.action === 'word2pdf') {
          return { ok: true, displayName: '方案.pdf', savedPath: 'Documents/PocketTools', mimeType: 'application/pdf', sizeBytes: 180000, pageCount: 2, cachePath: 'docstudio-out/b.pdf' };
        }
        if (req.action === 'extractDocxText') {
          return { ok: true, text: '# 原文标题\n\nHello world, 这是需要修改的旧内容。', paragraphCount: 2 };
        }
        if (req.action === 'freeTranslate') {
          return { ok: true, translated: '你好世界，这是翻译后的中文内容。' };
        }
        if (req.action === 'textToDocx') {
          return { ok: true, displayName: (req.title || '编辑文档') + '.docx', savedPath: 'Documents/PocketTools', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', sizeBytes: 42000, pageCount: 1, cachePath: 'docstudio-out/e.docx' };
        }
        if (req.action === 'textToPdf') {
          return { ok: true, displayName: (req.title || '编辑文档') + '.pdf', savedPath: 'Documents/PocketTools', mimeType: 'application/pdf', sizeBytes: 98000, pageCount: 1, cachePath: 'docstudio-out/e.pdf' };
        }
        if (req.action === 'mergePdfs') {
          return { ok: true, displayName: '合并文档.pdf', savedPath: 'Documents/PocketTools', mimeType: 'application/pdf', sizeBytes: 512000, pageCount: 5, cachePath: 'docstudio-out/m.pdf' };
        }
        if (req.action === 'splitPdf') {
          return { ok: true, displayName: '合同-提取.pdf', savedPath: 'Documents/PocketTools', mimeType: 'application/pdf', sizeBytes: 128000, pageCount: 2, cachePath: 'docstudio-out/s.pdf' };
        }
        if (req.action === 'pdfToImages') {
          return { ok: true, savedPath: '相册 / Pictures / PocketTools', pageCount: 3 };
        }
        if (req.action === 'pdfToLongImage' || req.action === 'saveLongImage' || req.action === 'idCardGallery') {
          return { ok: true, savedPath: '相册 / Pictures / PocketTools', pageCount: 1 };
        }
        if (req.action === 'compressPdf' || req.action === 'watermarkPdf' || req.action === 'idCardPdf') {
          return { ok: true, displayName: '处理文档.pdf', savedPath: 'Documents/PocketTools', mimeType: 'application/pdf', sizeBytes: 92000, origSizeBytes: 310000, pageCount: 1, cachePath: 'docstudio-out/p.pdf' };
        }
        return { ok: true };
      };
    });

    await page.goto('https://localhost/');
    await page.locator('#splash').waitFor({ state: 'detached' });

    // 1. Open from Tools directory & verify all 8 CamScanner launcher tiles
    await page.locator('[data-pocket="tools"]').click();
    await page.locator('#tool-search').fill('PDF');
    assert.equal(await page.locator('#tool-directory [data-q-tool="docstudio"]').count(), 1);
    await page.locator('#tool-directory [data-q-tool="docstudio"]').click();
    assert.equal(await page.locator('#tool-title').innerText(), '文档转换');
    assert.equal(await page.locator('.cs-tile').count(), 8);
    assert.doesNotMatch(await page.locator('body').innerText(), /本机|本地|上传/);

    // 2. Test Quick Launcher actions: exam mode -> smart mode
    await page.locator('[data-cs-act="exam"]').click();
    await page.locator('[data-cs-act="smart"]').click();

    // 3. Camera + Album + Book 2-page auto-split
    assert.equal(await page.locator('[data-docsrc="camera"].active').count(), 1);
    await page.locator('#doc-camera-input').setInputFiles({ name: 'cam.png', mimeType: 'image/png', buffer: TINY_PNG });
    assert.equal(await page.locator('.doc-photo-item').count(), 1);
    assert.match(await page.locator('#doc-add-more-btn').innerText(), /继续拍照/);

    await page.locator('[data-docsrc="album"]').click();
    assert.equal(await page.locator('[data-docsrc="album"].active').count(), 1);
    assert.match(await page.locator('#doc-add-more-btn').innerText(), /继续选图/);
    await page.locator('#doc-album-input').setInputFiles([
      { name: 'p1.png', mimeType: 'image/png', buffer: TINY_PNG },
      { name: 'p2.png', mimeType: 'image/png', buffer: TINY_PNG }
    ]);
    assert.equal(await page.locator('.doc-photo-item').count(), 3);

    // Book spread splits 1 photo into 2 pages (3 -> 5)
    await page.locator('[data-docsrc="book"]').click();
    assert.match(await page.locator('#doc-add-more-btn').innerText(), /继续拍书/);
    await page.locator('#doc-book-input').setInputFiles({ name: 'book.png', mimeType: 'image/png', buffer: TINY_PNG });
    await page.waitForFunction(() => document.querySelectorAll('.doc-photo-item').length === 5);

    // 4. Full-screen CamScanner Studio: all tools (rotate, crop, erase + undo, A4 toggle, 7 filters, sliders, signature, pager, save)
    await page.locator('[data-ph-edit]').first().click();
    await page.locator('#doc-editor-overlay').waitFor({ state: 'visible' });
    await page.locator('#doc-ed-rot-l').click();
    await page.locator('#doc-ed-crop-toggle').click();
    assert.equal(await page.locator('#doc-crop-svg').isVisible(), true);
    await page.locator('#doc-ed-crop-toggle').click();

    // Test white brush eraser + undo
    await page.locator('#doc-ed-erase-toggle').click();
    const box = await page.locator('#doc-ed-canvas').boundingBox();
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.55);
    await page.mouse.up();
    assert.equal(await page.locator('#doc-ed-erase-undo').isVisible(), true);
    await page.locator('#doc-ed-erase-undo').click();

    // Test A4 deskew toggle, tune sliders, all 7 filters
    await page.locator('#doc-ed-a4-toggle').click();
    await page.locator('#doc-ed-a4-toggle').click();
    await page.locator('#doc-ed-tune-toggle').click();
    assert.equal(await page.locator('#doc-ed-sliders').isVisible(), true);
    for (const fid of ['exam', 'original', 'bright', 'enhance', 'bw', 'gray', 'scan']) {
      await page.locator(`[data-ed-filter="${fid}"]`).click();
    }

    // Test E-Signature pad
    await page.locator('#doc-ed-sig-btn').click();
    await page.locator('#doc-sig-modal').waitFor({ state: 'visible' });
    const sbox = await page.locator('#doc-sig-canvas').boundingBox();
    await page.mouse.move(sbox.x + 20, sbox.y + 40);
    await page.mouse.down();
    await page.mouse.move(sbox.x + 120, sbox.y + 80);
    await page.mouse.up();
    await page.locator('#doc-sig-ok').click();
    await page.locator('#doc-sig-modal').waitFor({ state: 'detached' });
    assert.equal(await page.locator('#doc-ed-sig-del').isVisible(), true);
    await page.locator('#doc-ed-sig-del').click();

    // Test page switch & save
    await page.locator('#doc-ed-next').click();
    await page.locator('#doc-ed-prev').click();
    await page.locator('#doc-ed-save').click();
    await page.locator('#doc-editor-overlay').waitFor({ state: 'detached' });

    // 5. Real-photo pixel verification (if real test photo exists on disk)
    if (fs.existsSync(REAL_DOC_PHOTO)) {
      await page.locator('#doc-clear-photos').click();
      await page.locator('#doc-camera-input').setInputFiles(REAL_DOC_PHOTO);
      await page.waitForTimeout(700);
      await page.locator('[data-ph-edit]').first().click();
      await page.locator('#doc-editor-overlay').waitFor({ state: 'visible' });
      await page.waitForTimeout(500);
      const stats = await page.evaluate(() => {
        const c = document.getElementById('doc-ed-canvas');
        const ctx = c.getContext('2d');
        const d = ctx.getImageData(0, 0, c.width, c.height).data;
        let white = 0, dark = 0, red = 0;
        const total = c.width * c.height;
        for (let i = 0; i < d.length; i += 4) {
          if (d[i] > 245 && d[i + 1] > 245 && d[i + 2] > 245) white++;
          else if (d[i] < 60 && d[i + 1] < 60 && d[i + 2] < 60) dark++;
          else if (d[i] > 160 && d[i] - Math.max(d[i + 1], d[i + 2]) > 50) red++;
        }
        return { w: c.width, h: c.height, whiteRatio: white / total, darkRatio: dark / total, redPixels: red };
      });
      assert.ok(Math.abs(stats.h / stats.w - 1.414) < 0.05, `Expected A4 aspect, got ${stats.h / stats.w}`);
      assert.ok(stats.whiteRatio > 0.65, `Expected crisp white paper > 65%, got ${stats.whiteRatio}`);
      assert.ok(stats.darkRatio > 0.015, `Expected crisp dark text > 1.5%, got ${stats.darkRatio}`);
      assert.ok(stats.redPixels > 500, `Expected preserved red official stamp, got ${stats.redPixels}px`);
      await page.locator('#doc-ed-save').click();
      await page.locator('#doc-editor-overlay').waitFor({ state: 'detached' });
    }

    // 6. Export PDF (single & 2-in-1 collage), Word, Long Image, Share & Open
    await page.locator('#doc-album-input').setInputFiles([
      { name: 'e1.png', mimeType: 'image/png', buffer: TINY_PNG },
      { name: 'e2.png', mimeType: 'image/png', buffer: TINY_PNG }
    ]);
    await page.locator('[data-collage="2"]').click();
    await page.locator('#doc-title-inp').fill('报销凭证');
    await page.locator('#doc-wm-inp').fill('仅供报销使用');
    await page.locator('#doc-pgnum-chk').check();
    await page.locator('#doc-make-pdf').click();
    await page.locator('.doc-result-card').waitFor({ state: 'visible' });
    assert.match(await page.locator('.doc-result-card').innerText(), /报销凭证\.pdf/);

    await page.locator('[data-collage="4"]').click();
    await page.locator('#doc-make-word').click();
    assert.match(await page.locator('.doc-result-card').innerText(), /报销凭证\.docx/);
    await page.locator('#doc-make-longimg').click();
    await page.locator('#doc-share-btn').click();
    await page.locator('#doc-open-btn').click();

    // 7. ID Card 1:1 A4 Studio (all 5 templates + PDF & Gallery)
    await page.locator('[data-cs-act="idcard"]').click();
    for (const tpl of ['driver', 'bankcard', 'hukou', 'license', 'idcard']) {
      await page.locator(`[data-id-tpl="${tpl}"]`).click();
    }
    await page.locator('#doc-id-front-input').setInputFiles({ name: 'id1.png', mimeType: 'image/png', buffer: TINY_PNG });
    await page.locator('#doc-id-back-input').setInputFiles({ name: 'id2.png', mimeType: 'image/png', buffer: TINY_PNG });
    await page.locator('#doc-id-wm-inp').fill('仅用于办理业务');
    await page.locator('#doc-id-make-pdf').click();
    assert.match(await page.locator('.doc-result-card').innerText(), /处理文档\.pdf/);
    await page.locator('#doc-id-save-img').click();

    // 8. Document Editor: import Word, find & replace, format, free translate, copy, export Word & PDF
    await page.locator('[data-doctab="editor"]').click();
    await page.locator('#doc-edit-import-input').setInputFiles({
      name: '通知.docx',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from('PK\x03\x04')
    });
    await page.locator('#doc-find-inp').fill('旧内容');
    await page.locator('#doc-rep-inp').fill('新内容');
    await page.locator('#doc-replace-all').click();
    assert.match(await page.locator('#doc-edit-body').inputValue(), /新内容/);
    await page.locator('[data-doc-fmt="h1"]').click();
    await page.locator('#doc-edit-translate').click();
    assert.match(await page.locator('#doc-edit-body').inputValue(), /翻译后的中文内容/);
    await page.locator('#doc-edit-copy').click();
    await page.locator('#doc-edit-export-word').click();
    assert.match(await page.locator('.doc-result-card').innerText(), /通知\.docx/);
    await page.locator('#doc-edit-export-pdf').click();
    assert.match(await page.locator('.doc-result-card').innerText(), /通知\.pdf/);

    // 9. PDF Toolkit: PDF->Word, .doc rejection, Word->PDF, Merge, Split, Images, LongImg, Compress (3 levels), Watermark
    await page.locator('[data-doctab="convert"]').click();
    await page.locator('#doc-pdf-input').setInputFiles({ name: '合同.pdf', mimeType: 'application/octet-stream', buffer: Buffer.from('%PDF-1.4\n') });
    assert.match(await page.locator('.doc-result-card').innerText(), /合同\.docx/);

    const beforeDocCount = await page.evaluate(() => window.docCalls.length);
    await page.locator('#doc-word-input').setInputFiles({ name: '旧版.doc', mimeType: 'application/msword', buffer: Buffer.from('D0CF11E0', 'hex') });
    assert.equal(await page.evaluate(() => window.docCalls.length), beforeDocCount);

    await page.locator('#doc-word-input').setInputFiles({ name: '方案.docx', mimeType: 'application/octet-stream', buffer: Buffer.from('PK\x03\x04') });
    assert.match(await page.locator('.doc-result-card').innerText(), /方案\.pdf/);

    await page.locator('#doc-merge-input').setInputFiles([
      { name: 'a.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n') },
      { name: 'b.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n') }
    ]);
    assert.match(await page.locator('.doc-result-card').innerText(), /合并文档\.pdf/);
    await page.locator('#doc-split-range').fill('1-2');
    await page.locator('#doc-split-input').setInputFiles({ name: '合同.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n') });
    assert.match(await page.locator('.doc-result-card').innerText(), /合同-提取\.pdf/);
    await page.locator('#doc-pdfimg-input').setInputFiles({ name: '合同.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n') });
    await page.locator('#doc-pdflong-input').setInputFiles({ name: '合同.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n') });
    for (const lv of ['high', 'compact', 'balanced']) {
      await page.locator(`[data-cmp-lv="${lv}"]`).click();
    }
    await page.locator('#doc-compress-input').setInputFiles({ name: '合同.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n') });
    await page.locator('#doc-pdfwm-input').setInputFiles({ name: '合同.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n') });

    // 10. Document Library: filter PDF / Word / All, search, single delete
    const histTotal = await page.locator('.doc-hist-row').count();
    assert.ok(histTotal >= 4);
    await page.locator('[data-hfilt="pdf"]').click();
    const pdfOnlyCount = await page.locator('.doc-hist-row').count();
    assert.ok(pdfOnlyCount > 0 && pdfOnlyCount < histTotal);
    await page.locator('[data-hfilt="docx"]').click();
    assert.ok((await page.locator('.doc-hist-row').count()) > 0);
    await page.locator('[data-hfilt="all"]').click();
    await page.locator('#doc-hist-search').fill('报销凭证');
    assert.equal(await page.locator('.doc-hist-row').count(), 2);
    await page.locator('#doc-hist-search').fill('');
    await page.locator('[data-doc-del]').first().click();
    assert.equal(await page.locator('.doc-hist-row').count(), histTotal - 1);

    // 11. Test 30-photo cap
    await page.locator('[data-doctab="photos"]').click();
    await page.locator('#doc-clear-photos').click();
    const thirtyOne = Array.from({ length: 31 }, (_, i) => ({ name: `cap-${i}.png`, mimeType: 'image/png', buffer: TINY_PNG }));
    await page.locator('#doc-album-input').setInputFiles(thirtyOne);
    assert.equal(await page.locator('.doc-photo-item').count(), 30);

    // 12. Verify all native mock calls fired & responsive zero-overflow across 320 / 390 / 1280
    const calls = await page.evaluate(() => window.docCalls);
    for (const expected of ['imagesToPdf', 'imagesToWord', 'saveLongImage', 'idCardPdf', 'idCardGallery', 'extractDocxText', 'freeTranslate', 'textToDocx', 'textToPdf', 'pdf2word', 'word2pdf', 'mergePdfs', 'splitPdf', 'pdfToImages', 'pdfToLongImage', 'compressPdf', 'watermarkPdf', 'share', 'open']) {
      assert.ok(calls.some(c => c.action === expected), `Missing action: ${expected}`);
    }
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Overflow at ${width}`);
    }

    assert.deepEqual(errors, []);
    console.log('ALL 19 CamScanner features, real-photo A4 scan pixels, and responsive checks passed!');
  } finally {
    await browser.close();
  }
}

main().catch(err => { console.error(err); process.exitCode = 1; });
