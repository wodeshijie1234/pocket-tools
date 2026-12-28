const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');

const ui = path.resolve(__dirname, '../android/app/src/main/assets/public');

async function main() {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', err => { errors.push(err.message); console.error(err); });
    page.setDefaultTimeout(15000);

    const apiCalls = [];
    await page.route('**/*', route => {
      const u = new URL(route.request().url());
      if (u.origin === 'https://webapi.iiilab.com' && u.pathname === '/api/web/extract') {
        const hdrs = route.request().headers();
        const body = JSON.parse(route.request().postData() || '{}');
        apiCalls.push({ provider: 'iiilab', site: body.site, url: body.url, footer: hdrs['g-footer'] || '', ts: hdrs['g-timestamp'] || '' });
        if ((body.url || '').includes('FailAds')) {
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ message: 'ShowSponsorAds', medias: [] })
          });
        }
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            id: '7719935617978883938',
            site: body.site || 'douyin',
            text: '风好冷 #鸣潮 #绯雪',
            author: { display_name: '松鼠鱼' },
            medias: [
              {
                media_type: 'video',
                resource_url: 'https://cdn.test/1080p.mp4',
                preview_url: 'https://localhost/app-icon.svg',
                duration: 27.6,
                headers: { Referer: 'https://www.douyin.com/' },
                variants: [
                  { quality_label: '2K', quality: 1440, video_url: 'https://cdn.test/2k.mp4', fps: 60, video_filesize: 10743626, is_default: false },
                  { quality_label: '1080p', quality: 1080, video_url: 'https://cdn.test/1080p.mp4', fps: 30, video_filesize: 9747026, is_default: true }
                ]
              },
              {
                media_type: 'audio',
                resource_url: 'https://cdn.test/bgm.mp3',
                duration: 39
              }
            ]
          })
        });
      }
      if (u.origin === 'https://api.bilibili.com' && u.pathname === '/x/web-interface/view') {
        apiCalls.push({ provider: 'bilibili-view', bvid: u.searchParams.get('bvid') });
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            code: 0,
            data: { bvid: 'BV1GJ411x7h7', cid: 999, title: 'B站官方测试视频', pic: 'https://localhost/app-icon.svg', duration: 212, owner: { name: 'B站UP' } }
          })
        });
      }
      if (u.origin === 'https://api.bilibili.com' && u.pathname === '/x/player/playurl') {
        apiCalls.push({ provider: 'bilibili-play', cid: u.searchParams.get('cid') });
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            code: 0,
            data: { durl: [{ url: 'https://cdn.bili.test/clean-720p.mp4' }] }
          })
        });
      }
      if (u.origin === 'https://api.fxtwitter.com') {
        apiCalls.push({ provider: 'fxtwitter', path: u.pathname });
        if (u.pathname.includes('999999')) {
          return route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
        }
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            tweet: {
              text: 'Twitter 图片代理测试',
              url: 'https://x.com/demo/status/123456',
              author: { name: 'DemoUser' },
              media: {
                photos: [
                  { url: 'https://pbs.twimg.com/media/abc.jpg' },
                  { url: 'https://pbs.twimg.com/media/def.jpg' }
                ]
              }
            }
          })
        });
      }
      if (u.origin !== 'https://localhost') return route.abort();
      const f = path.join(ui, u.pathname === '/' ? 'index.html' : u.pathname);
      if (!f.startsWith(ui + path.sep) || !fs.existsSync(f)) return route.abort();
      return route.fulfill({ path: f });
    });

    await page.addInitScript(() => {
      window.clip = '6.66 复制打开抖音极速版 https://v.douyin.com/-vUUiQaVcPY/';
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: async s => { window.clip = s; },
          readText: async () => window.clip
        }
      });
      window.savedItems = [];
      window.__mockDouyinSave = async item => {
        window.savedItems.push(item);
        return { ok: true, savedPath: '相册 / Movies / PocketTools' };
      };
      window.__mockDouyinSaveImage = async img => {
        window.savedItems.push(img);
        return { ok: true };
      };
    });

    await page.goto('https://localhost/');
    await page.locator('#splash').waitFor({ state: 'detached' });

    // 1. Open 全网去水印
    await page.locator('[data-pocket="tools"]').click();
    await page.locator('#tool-directory [data-q-tool="douyin"]').click();
    assert.equal(await page.locator('#tool-title').innerText(), '全网去水印');

    // 2. Douyin via iiilab + quality variant switch (1080p -> 2K) + audio copy
    await page.locator('#dy-paste-btn').click();
    await page.locator('#dy-parse-btn').click();
    await page.locator('.dy-result-card', { hasText: '风好冷 #鸣潮 #绯雪' }).waitFor({ state: 'visible' });
    assert.equal(apiCalls[0].provider, 'iiilab');
    assert.equal(apiCalls[0].site, 'douyin');
    assert.equal(apiCalls[0].footer.length, 32);

    await page.locator('[data-dy-var="0"]').click(); // switch to 2K
    await page.locator('#dy-copy-url-btn').click();
    assert.equal(await page.evaluate(() => window.clip), 'https://cdn.test/2k.mp4');
    await page.locator('#dy-copy-audio-btn').click();
    assert.equal(await page.evaluate(() => window.clip), 'https://cdn.test/bgm.mp3');

    // 3. Bilibili direct channel (view + playurl) with Referer preserved
    await page.locator('#dy-input').fill('https://www.bilibili.com/video/BV1GJ411x7h7');
    await page.locator('#dy-parse-btn').click();
    await page.locator('.dy-result-card', { hasText: 'B站官方测试视频' }).waitFor({ state: 'visible' });
    await page.locator('#dy-save-btn').click();
    const saved = await page.evaluate(() => window.savedItems);
    assert.equal(saved[0].referer, 'https://www.bilibili.com/');

    // 3b. Preview HTTP 403 auto-refresh: first preview fails with HTTP 403 -> silently re-parses and retries -> succeeds!
    await page.evaluate(() => {
      let previewAttempts = 0;
      window.__previewAttempts = () => previewAttempts;
      window.__mockDouyinPreview = async () => {
        previewAttempts++;
        if (previewAttempts === 1) return { ok: false, error: '加载预览失败：视频源返回 HTTP 403' };
        return { ok: true, fileUri: 'https://cdn.test/refreshed-preview.mp4', sizeBytes: 204800 };
      };
    });
    await page.locator('#dy-preview-btn').click();
    await page.locator('#dy-video-player').waitFor({ state: 'visible' });
    assert.equal(await page.evaluate(() => window.__previewAttempts()), 2, 'Preview must auto-refresh and retry on HTTP 403');
    assert.equal(await page.locator('#dy-video-player').getAttribute('src'), 'https://cdn.test/refreshed-preview.mp4');

    // 4. Twitter via fxtwitter (photos with weserv proxy)
    await page.locator('#dy-input').fill('https://x.com/demo/status/123456');
    await page.locator('#dy-parse-btn').click();
    await page.locator('.dy-result-card', { hasText: 'Twitter 图片代理测试' }).waitFor({ state: 'visible' });
    const imgSrc = await page.locator('.dy-img-cell img').first().getAttribute('src');
    assert.equal(imgSrc, 'https://images.weserv.nl/?url=pbs.twimg.com/media/abc.jpg');

    // 5. Twitter fxtwitter fails (404) -> falls back to iiilab automatically
    await page.locator('#dy-input').fill('https://x.com/demo/status/999999');
    await page.locator('#dy-parse-btn').click();
    await page.locator('.dy-result-card', { hasText: '风好冷 #鸣潮 #绯雪' }).waitFor({ state: 'visible' });
    assert.ok(apiCalls.some(c => c.provider === 'fxtwitter' && c.path.includes('999999')));

    // 6. Prominent red error card on ShowSponsorAds
    await page.locator('#dy-input').fill('https://v.douyin.com/FailAds/');
    await page.locator('#dy-parse-btn').click();
    await page.locator('#dy-error-card').waitFor({ state: 'visible' });
    assert.match(await page.locator('#dy-error-card').innerText(), /ShowSponsorAds/);

    // 7. Responsive overflow check
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Overflow at ${width}`);
    }

    assert.deepEqual(errors, []);
    console.log('Aggregate multi-platform parser (iiilab, bilibili, fxtwitter, fallback, variants, error card) checks passed');
  } finally {
    await browser.close();
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
