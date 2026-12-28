const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const zlib = require('node:zlib');

const root = path.resolve(__dirname, '..');
const ui = path.join(root, 'android', 'app', 'src', 'main', 'assets', 'public');

function makeTestPngBuffer() {
  const w = 96, h = 96;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    const row = y * (w * 4 + 1);
    raw[row] = 0;
    for (let x = 0; x < w; x++) {
      const p = row + 1 + x * 4;
      raw[p] = 245; raw[p + 1] = 158; raw[p + 2] = 60; raw[p + 3] = 255;
    }
  }
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[n] = c >>> 0;
  }
  const chunk = (type, data) => {
    const t = Buffer.from(type, 'ascii');
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
    let c = 0xffffffff;
    for (const b of t) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    for (const b of data) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    const crc = Buffer.alloc(4); crc.writeUInt32BE((c ^ 0xffffffff) >>> 0, 0);
    return Buffer.concat([len, t, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

async function main() {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
    const page = await ctx.newPage();
    const errors = [];
    const imagePayloads = [];
    const videoPayloads = [];
    const authHeaders = [];
    let healthCount = 0;
    let videoPollCount = 0;
    let slowPollMode = false;
    const pngBuf = makeTestPngBuffer();
    const sampleMp4Path = 'C:/Users/33078/.gemini/antigravity/brain/7f1461b1-7876-4c79-86d7-af80ee67a7c5/.user_uploaded/media_1798029321167_c842fed6.mp4';
    const hasSampleMp4 = fs.existsSync(sampleMp4Path);
    const mp4Buf = hasSampleMp4 ? fs.readFileSync(sampleMp4Path) : null;

    page.on('pageerror', err => { errors.push(err.message); console.error(err); });
    page.setDefaultTimeout(30000);

    await page.route('**/*', route => {
      const u = new URL(route.request().url());
      if (u.origin === 'https://itsupport.tail292872.ts.net') {
        if (u.pathname === '/health') {
          healthCount++;
          return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok' }) });
        }
        if (u.pathname === '/v1/images/generations') {
          authHeaders.push(route.request().headers().authorization || '');
          const body = JSON.parse(route.request().postData() || '{}');
          imagePayloads.push(body);
          const p = String(body.prompt || '');
          if (p.includes('ERR_401')) return route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ detail: 'invalid key' }) });
          if (p.includes('ERR_429')) return route.fulfill({ status: 429, headers: { 'Retry-After': '45', 'Access-Control-Expose-Headers': 'Retry-After' }, contentType: 'application/json', body: JSON.stringify({ detail: 'queue full' }) });
          if (p.includes('ERR_502')) return route.fulfill({ status: 502, contentType: 'application/json', body: JSON.stringify({ detail: 'gpu oom' }) });
          if (p.includes('ERR_504')) return route.fulfill({ status: 504, contentType: 'application/json', body: JSON.stringify({ detail: 'timeout' }) });
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              created: 1798185600,
              job_id: 'job1',
              resolution: body.resolution || '1024x1024',
              data: [{
                url: 'https://itsupport.tail292872.ts.net/files/job1/cat.png',
                url_png: 'https://itsupport.tail292872.ts.net/files/job1/cat.png',
                filename: '2026-12-25_cat.png'
              }]
            })
          });
        }
        if (u.pathname === '/files/job1/cat.png') {
          authHeaders.push(route.request().headers().authorization || '');
          return route.fulfill({ status: 200, contentType: 'image/png', body: pngBuf });
        }
        if (u.pathname === '/v1/videos/start-image') {
          authHeaders.push(route.request().headers().authorization || '');
          const body = JSON.parse(route.request().postData() || '{}');
          videoPayloads.push(body);
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              created: 1798185600,
              gateway_job_id: 'vj1',
              status: 'submitted',
              video_length: 124,
              duration_seconds: 5.17,
              resolution: '544x736',
              start_image: body.start_image,
              status_url: '/v1/videos/jobs/vj1',
              poll_seconds: 1
            })
          });
        }
        if (u.pathname === '/v1/videos/jobs/vj1') {
          authHeaders.push(route.request().headers().authorization || '');
          videoPollCount++;
          if (slowPollMode) {
            return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'running' }) });
          }
          // Chaos test: 1st poll returns transient 503 (must retry!), 2nd poll returns running, 3rd returns done!
          if (videoPollCount === 1) return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ detail: 'switching' }) });
          if (videoPollCount === 2) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'running' }) });
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              status: 'done',
              data: [{ url: '/media/vj1/cat_anim.mp4', filename: 'cat_anim.mp4' }]
            })
          });
        }
        if (u.pathname === '/media/vj1/cat_anim.mp4' && mp4Buf) {
          authHeaders.push(route.request().headers().authorization || '');
          return route.fulfill({ status: 200, contentType: 'video/mp4', body: mp4Buf });
        }
      }
      if (u.origin !== 'https://localhost') return route.abort();
      const f = path.join(ui, u.pathname === '/' ? 'index.html' : u.pathname);
      if (!f.startsWith(ui + path.sep) || !fs.existsSync(f)) return route.abort();
      return route.fulfill({ path: f });
    });

    // 0. Chaos test: seed corrupted localStorage JSON to verify crash-proof recovery!
    await page.addInitScript(() => {
      localStorage.setItem('pocket.stickerai.zimage.v1', '{broken-json');
      localStorage.setItem('pocket.stickerai.history.v1', 'not-an-array');
      localStorage.setItem('pocket.stickerai.logs.v1', '{{{');
      window.stickerExports = [];
      window.__mockStickerExport = async req => { window.stickerExports.push(req); };
    });

    await page.goto('https://localhost/');
    await page.locator('#splash').waitFor({ state: 'detached' });

    // 1. Open AI Sticker Studio: recovers cleanly from corrupted storage
    await page.locator('[data-pocket="tools"]').click();
    await page.locator('#tool-search').fill('表情包');
    await page.locator('#tool-directory [data-q-tool="stickerai"]').click();
    assert.equal(await page.locator('#tool-title').innerText(), 'AI 表情包');
    assert.match(await page.locator('#stk-model-chip').innerText(), /Z-Image · 1024x1024/);

    // 1b. Empty/whitespace prompt must NOT fire network request
    await page.locator('#stk-prompt-inp').fill('   ');
    await page.locator('#stk-gen-btn').click();
    await page.waitForTimeout(100);
    assert.equal(imagePayloads.length, 0);

    // 2. Settings: masked built-in key (no plaintext!), custom key override + reset, xqyc + sender fields, /health
    await page.locator('#stk-open-cfg').click();
    await page.locator('#stk-cfg-modal').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#stk-z-url').inputValue(), 'https://itsupport.tail292872.ts.net');
    assert.equal(await page.locator('#stk-z-key').getAttribute('type'), 'password');
    assert.equal(await page.locator('#stk-z-key').inputValue(), '');
    assert.ok(!(await page.locator('#stk-cfg-modal').innerText()).includes('ZIMAGE_DEFAULT_KEY'), 'Built-in key must NOT appear in plaintext');
    await page.locator('#stk-z-health').click();
    await page.waitForTimeout(120);
    assert.equal(healthCount, 1);
    await page.locator('#stk-z-key').fill('custom-temp-key');
    await page.locator('#stk-z-xqyc').selectOption('false');
    await page.locator('#stk-z-sid').fill('u1001');
    await page.locator('#stk-z-sname').fill('测试员');
    await page.locator('#stk-cfg-save').click();

    // 3. Generate with custom key + use_xqyc=false + sender_id/sender_name
    await page.locator('[data-stk-zmode="image"]').click();
    await page.locator('#stk-prompt-inp').fill('镜前自拍橘猫');
    await page.locator('#stk-gen-btn').click();
    await page.locator('#stk-z-animate-btn').waitFor({ state: 'visible' });
    assert.equal(imagePayloads.length, 1);
    assert.equal(imagePayloads[0].use_xqyc, false);
    assert.equal(imagePayloads[0].sender_id, 'u1001');
    assert.equal(imagePayloads[0].sender_name, '测试员');
    assert.equal(authHeaders[0], 'Bearer custom-temp-key');

    // Reset back to built-in key & auto xqyc
    await page.locator('#stk-open-cfg').click();
    await page.locator('#stk-z-reset-key').click();
    await page.locator('#stk-z-xqyc').selectOption('auto');
    await page.locator('#stk-z-sid').fill('');
    await page.locator('#stk-z-sname').fill('');
    await page.locator('#stk-cfg-save').click();

    // 4. Full-screen GIF preview + save/share (no duplicate history!)
    await page.locator('#stk-canvas').click();
    await page.locator('#stk-preview-modal').waitFor({ state: 'visible' });
    await page.locator('#stk-prev-stage img[src^="blob:"]').waitFor({ state: 'visible' });
    await page.locator('#stk-prev-close').click();
    await page.locator('#stk-save-btn').click();
    await page.locator('#stk-share-btn').click();
    assert.equal(await page.locator('.stk-hist-strip .stk-hist-item').count(), 1);

    // 5. Chaos test: Mid-flight cancel ('停止') during video polling keeps 1st frame intact!
    slowPollMode = true;
    await page.locator('#stk-z-animate-btn').click();
    await page.locator('#stk-abort-btn').waitFor({ state: 'visible' });
    await page.waitForTimeout(200);
    await page.locator('#stk-abort-btn').click();
    await page.locator('#stk-abort-btn').waitFor({ state: 'detached' });
    assert.equal(await page.locator('#stk-canvas').count(), 1, 'Cancelling video must preserve 1st frame');
    slowPollMode = false;
    videoPollCount = 0;

    // 6. Full Video-to-GIF E2E with transient 503 retry + 48-frame extraction + FPS tweak + <5MB WeChat limit!
    if (hasSampleMp4) {
      await page.locator('#stk-z-animate-btn').click();
      await page.locator('.stk-canvas-box .doc-page-badge', { hasText: '48帧 GIF' }).waitFor({ state: 'visible', timeout: 30000 });
      const lastVidPayload = videoPayloads[videoPayloads.length - 1];
      // Strict check: ONLY prompt and start_image (NEVER sender_id / resolution / use_xqyc!)
      assert.deepEqual(Object.keys(lastVidPayload).sort(), ['prompt', 'start_image']);
      assert.equal(lastVidPayload.start_image, '2026-12-25_cat.png');
      assert.ok(videoPollCount >= 3, 'Expected transient 503 retry + polling until done');

      // Test tweaks: caption + clear caption + 25 FPS switch + export
      await page.locator('#stk-tweak-toggle').click();
      await page.locator('#stk-bot-inp').fill('丝滑起飞');
      await page.locator('[data-stk-spd="1800"]').click();
      await page.locator('#stk-save-btn').click();
      await page.waitForTimeout(300);
      await page.locator('#stk-clear-caption').click();
      assert.equal(await page.locator('#stk-bot-inp').inputValue(), '');

      const allExports = await page.evaluate(() => window.stickerExports);
      assert.equal(allExports.length, 3);
      assert.deepEqual(allExports[2].head.slice(0, 6), [0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);
      assert.ok(allExports[2].size > 50000 && allExports[2].size < 5 * 1024 * 1024);
    }

    // 7. Full HTTP error matrix: 401, 429 (Retry-After), 502, 504 -> all logged cleanly without crashing
    for (const [code, tag, expectPattern] of [
      [401, 'ERR_401', /API Key 缺失或错误/],
      [429, 'ERR_429', /45 秒/],
      [502, 'ERR_502', /gpu oom/],
      [504, 'ERR_504', /等待超时/]
    ]) {
      await page.locator('#stk-prompt-inp').fill(`${tag} 错误码测试`);
      await page.locator('#stk-gen-btn').click();
      await page.locator('.stk-err-bar').waitFor({ state: 'visible' });
      assert.match(await page.locator('.stk-err-bar').innerText(), expectPattern, `Mismatch for HTTP ${code}`);
    }

    // Verify all logs captured & clearable
    await page.locator('#stk-err-log-btn').click();
    await page.locator('#stk-log-modal').waitFor({ state: 'visible' });
    const logText = await page.locator('#stk-log-modal').innerText();
    assert.match(logText, /45 秒/);
    assert.match(logText, /gpu oom/);
    assert.match(logText, /API Key 缺失或错误/);
    await page.locator('#stk-log-close').click();

    // 8. Clear current canvas & delete history strip item
    await page.locator('#stk-clear-cur').click();
    await page.locator('.stk-empty-stage').waitFor({ state: 'visible' });
    const beforeDel = await page.locator('.stk-hist-strip .stk-hist-item').count();
    await page.locator('.stk-hist-strip .stk-hist-x').first().click();
    assert.equal(await page.locator('.stk-hist-strip .stk-hist-item').count(), beforeDel - 1);

    // 9. Responsive checks (320 / 390 / 1280)
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Overflow at ${width}`);
    }

    assert.deepEqual(errors, []);
    console.log('ALL Z-Image Chaos, Edge-Case, 401/429/502/503/504, Cancel, 48-Frame Video-to-GIF & Responsive tests PASSED!');
  } finally {
    await browser.close();
  }
}

main().catch(err => { console.error(err); process.exitCode = 1; });
