// v5.16 回归：分享为 HTML 必须所见即所得 —— 导出的页面与 App 内对话使用同一套 DOM 与样式
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ui = path.resolve(__dirname, '../android/app/src/main/assets/public');
const out = path.dirname(__filename);

async function main() {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2, acceptDownloads: true });
    const page = await ctx.newPage();
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', e => { if (!/sandboxed|localStorage/.test(e.message)) errors.push(e.message); });
    await page.route('**/*', route => {
      const u = new URL(route.request().url());
      const file = path.join(ui, u.pathname === '/' ? 'index.html' : u.pathname);
      if (u.origin !== 'https://localhost' || !file.startsWith(ui + path.sep) || !fs.existsSync(file)) return route.abort();
      return route.fulfill({ path: file });
    });
    const now = Date.now();
    const md = '# 今日复盘\n\n包含**加粗**、`inline code` 与 [链接](https://example.com)。\n\n| 指标 | 数值 |\n| --- | ---: |\n| 请求数 | 1200 |\n\n> [!TIP]\n> 提示块\n\n```js\nconst hello = (name) => console.log(name);\n```\n\n```html\n<div class="card"><h3>小卡片</h3><p>预览块</p><style>.card{padding:16px;background:#eef2ff}</style></div>\n```\n\n```svg\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 40"><rect width="120" height="40" rx="8" fill="#2563eb"/><text x="60" y="25" text-anchor="middle" fill="#fff" font-size="14">LOGO</text></svg>\n```';
    await page.addInitScript(({ now, md }) => {
      localStorage.setItem('frame_relay_v1', JSON.stringify({
        activeStationId: 'a', subTab: 'chat', probeResults: {}, chatId: 't1',
        stations: [{
          id: 'a', name: '内置免费 API', builtin: true, baseUrl: 'https://open.bigmodel.cn/api/paas/v4', apiKey: 'k'.repeat(32),
          models: ['glm-4-flash'], activeModel: 'glm-4-flash', probeModels: [], systemPrompt: '', temperature: 0.7,
          threads: [{ id: 't1', source: 'chat', title: '导出所见即所得', updated: now, contextStart: 0, messages: [
            { role: 'user', content: '帮我总结今天的进展\n第二行说明', ts: now - 120000 },
            { role: 'assistant', content: md, ts: now - 60000, model: 'glm-4-flash' }
          ] }]
        }]
      }));
    }, { now, md });
    await page.goto('https://localhost');
    await page.locator('#splash').waitFor({ state: 'detached' });
    await page.locator('#home-chat-mini').click();
    await page.locator('#relay-chat-scroll .chat-bubble.is-ai').waitFor({ state: 'visible' });
    await page.waitForTimeout(700);
    const app = await page.evaluate(() => {
      const bubble = document.querySelector('#relay-chat-scroll .chat-bubble.is-ai');
      const text = bubble.querySelector('.chat-msg-text');
      const wrap = bubble.querySelector('.md-table-wrap');
      return {
        bubbleW: Math.round(bubble.getBoundingClientRect().width),
        font: getComputedStyle(text).fontSize,
        lineHeight: getComputedStyle(text).lineHeight,
        radius: wrap ? getComputedStyle(wrap).borderRadius : '',
        bg: getComputedStyle(document.body).backgroundColor
      };
    });
    await page.evaluate(() => { navigator.canShare = () => false; });
    const dlPromise = page.waitForEvent('download');
    await page.locator('#chat-share-btn').click();
    await page.locator('[data-share-format=html]').click();
    const dl = await dlPromise;
    const file = path.join(out, '.tmp-export-wysiwyg.html');
    await dl.saveAs(file);
    const source = fs.readFileSync(file, 'utf8');
    assert.ok(source.length > 50000, 'export should embed real app stylesheet');
    assert.ok(source.includes('.chat-bubble.is-user'), 'app chat styles must be embedded');
    assert.ok(!source.includes('class="message '), 'legacy approximate markup must be gone');
    assert.ok(source.includes('class="chat-bubble is-ai"'), 'export must reuse live rendered bubbles');

    const vp = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
    const p = await vp.newPage();
    const expErrors = [];
    p.on('pageerror', e => { if (!/sandboxed|localStorage/.test(e.message)) expErrors.push(e.message); });
    await p.goto('file:///' + file.replace(/\\/g, '/'));
    await p.waitForTimeout(1400);
    const exp = await p.evaluate(() => {
      const bubble = document.querySelector('#relay-chat-scroll .chat-bubble.is-ai');
      const text = bubble.querySelector('.chat-msg-text');
      const wrap = bubble.querySelector('.md-table-wrap');
      return {
        bubbleW: Math.round(bubble.getBoundingClientRect().width),
        font: getComputedStyle(text).fontSize,
        lineHeight: getComputedStyle(text).lineHeight,
        radius: wrap ? getComputedStyle(wrap).borderRadius : '',
        bg: getComputedStyle(document.body).backgroundColor,
        scrollW: document.documentElement.scrollWidth,
        clientW: document.documentElement.clientWidth,
        bubbles: document.querySelectorAll('#relay-chat-scroll .chat-bubble').length,
        table: !!document.querySelector('.md-table'),
        strongText: document.querySelector('.md-table') ? true : false,
        iframeCount: document.querySelectorAll('iframe.md-html-frame').length,
        iframes: [...document.querySelectorAll('iframe.md-html-frame')].map(f => Math.round(f.getBoundingClientRect().height)),
        rawMarkdownLeft: /\*\*加粗\*\*/.test(document.body.innerText)
      };
    });
    assert.equal(exp.scrollW, 390, 'export must not overflow horizontally on phone width');
    assert.equal(exp.clientW, 390);
    assert.equal(exp.bubbles, 2, 'user + assistant bubbles');
    assert.equal(exp.table, true, 'markdown table must render');
    assert.equal(exp.iframeCount, 2, 'html/svg preview cards must render');
    assert.ok(exp.iframes.every(h => h >= 100), 'preview iframes must have real height');
    assert.equal(exp.rawMarkdownLeft, false, 'markdown must be rendered, not raw');
    assert.equal(exp.bubbleW, app.bubbleW, 'bubble width must match the app');
    assert.equal(exp.font, app.font, 'markdown font size must match the app');
    assert.equal(exp.lineHeight, app.lineHeight, 'markdown line height must match the app');
    assert.equal(exp.radius, app.radius, 'table style must match the app');
    assert.equal(exp.bg, app.bg, 'page background must match the app');
    const frames = p.frames().filter(f => f !== p.mainFrame());
    assert.equal(frames.length, 2, 'preview iframes must load');
    for (const f of frames) {
      const len = await f.evaluate(() => document.body.innerHTML.length);
      assert.ok(len > 10, 'preview iframe must have rendered content');
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(expErrors, []);
    fs.rmSync(file, { force: true });
    console.log('PASS: share HTML is WYSIWYG (same live DOM + app stylesheet, no overflow, cards render)');
  } finally {
    await browser.close();
  }
}
main().catch(e => { console.error(e); process.exit(1); });
