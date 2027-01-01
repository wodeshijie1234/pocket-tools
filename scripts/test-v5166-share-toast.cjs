// v5.16.6 回归：
// 1) 右上角分享按钮换成弯曲转发箭头图标
// 2) 切换模型有提示条
// 3) 切换上下文窗口有提示条
// 4) 上下文超出窗口触发自动压缩时有提示条
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ui = path.resolve(__dirname, '../android/app/src/main/assets/public');
const sse = obj => 'data: ' + JSON.stringify(obj) + '\n\n';
const reply = text => sse({ choices: [{ delta: { content: text }, finish_reason: null }] }) + sse({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + 'data: [DONE]\n\n';

async function main() {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    page.setDefaultTimeout(9000);
    const errors = [];
    page.on('pageerror', e => { if (!/plugin is not implemented on web/.test(e.message)) errors.push(e.message); });
    await page.route('**/*', route => {
      const u = new URL(route.request().url());
      if (u.hostname === 'fixture.invalid') return route.fulfill({ contentType: 'text/event-stream', body: reply('收到测试回复') });
      const file = path.join(ui, u.pathname === '/' ? 'index.html' : u.pathname);
      if (u.origin !== 'https://localhost' || !file.startsWith(ui + path.sep) || !fs.existsSync(file)) return route.abort();
      return route.fulfill({ path: file });
    });
    await page.addInitScript(() => {
      const now = Date.now();
      const messages = [];
      const longAns = '长'.repeat(12000);
      for (let r = 1; r <= 4; r++) {
        messages.push({ id: 'u' + r, role: 'user', content: '第 ' + r + ' 轮问题', ts: now - (20 - r) * 2000 });
        messages.push({ id: 'a' + r, role: 'assistant', model: 'm1', ok: true, content: longAns, ts: now - (20 - r) * 2000 + 500 });
      }
      localStorage.setItem('frame_relay_v1', JSON.stringify({
        activeStationId: 'a', subTab: 'chat', probeResults: {}, chatId: 't1',
        stations: [{
          id: 'a', name: '测试服务', baseUrl: 'https://fixture.invalid', apiKey: 'k', models: ['m1', 'm2'], activeModel: 'm1', probeModels: [], systemPrompt: '', temperature: 0.7,
          threads: [{ id: 't1', source: 'chat', title: '提示测试', updated: now - 1000, contextStart: 0, messages }]
        }]
      }));
    });
    await page.goto('https://localhost');
    await page.locator('#splash').waitFor({ state: 'detached' });
    await page.locator('#home-chat-mini').click();
    await page.locator('#relay-chat-input').waitFor({ state: 'visible' });

    // 1) 右上角分享图标：弯曲转发箭头 path，不再是三个圆点的 Share2
    const shareIcon = await page.evaluate(() => {
      const btn = document.querySelector('#chat-share-btn');
      const svg = btn?.querySelector('svg');
      return { hasPath: /M13 5\.2/.test(svg?.querySelector('path')?.getAttribute('d') || ''), circles: svg?.querySelectorAll('circle').length || 0 };
    });
    assert.equal(shareIcon.hasPath, true, 'share button should use forward arrow path');
    assert.equal(shareIcon.circles, 0, 'share button should not render the old three-dot Share2 icon');

    // 2) 切换模型提示
    await page.locator('#chat-model-btn').click();
    await page.locator('#chat-model-dialog').waitFor({ state: 'visible' });
    await page.locator('#chat-model-dialog .chat-model-list [data-choice="m2"]').click();
    await page.waitForFunction(() => document.querySelector('#chat-model-btn span')?.textContent === 'm2');
    await page.waitForFunction(() => document.querySelector('#toast')?.classList.contains('visible') && document.querySelector('#toast span')?.textContent.includes('已切换模型：m2'));
    const modelToast = await page.locator('#toast span').textContent();
    assert.match(modelToast, /已切换模型：m2/);

    // 3) 切换上下文窗口提示
    await page.locator('#chat-params-btn').click();
    await page.locator('#chat-params-dialog').waitFor({ state: 'visible' });
    await page.locator('#chat-params-dialog [data-param-ctx="32768"]').click();
    await page.waitForFunction(() => document.querySelector('#toast span')?.textContent.includes('上下文窗口已设为'));
    const ctxToast = await page.locator('#toast span').textContent();
    assert.match(ctxToast, /上下文窗口已设为 32K/);
    await page.locator('#chat-params-dialog [data-close-params]').click();
    await page.locator('#chat-params-dialog').waitFor({ state: 'hidden' }).catch(() => {});

    // 4) 上下文超出窗口触发压缩提示
    await page.locator('#relay-chat-input').fill('继续');
    await page.locator('#relay-send-btn').click();
    await page.waitForFunction(() => document.querySelector('#toast')?.classList.contains('visible') && /已自动压缩/.test(document.querySelector('#toast span')?.textContent || ''), null, { timeout: 15000 });
    const compressToast = await page.locator('#toast span').textContent();
    assert.match(compressToast, /上下文超出窗口，已自动压缩/);
    assert.match(compressToast, /省略 \d+ 条较早消息|缩略为摘录/);
    // 回复正常完成
    await page.waitForFunction(() => [...document.querySelectorAll('#relay-chat-scroll .is-ai')].some(x => x.textContent.includes('收到测试回复')), null, { timeout: 15000 });
    assert.deepEqual(errors, []);
    console.log('V5.16.6 passed: forward share icon, model switch toast, context change toast, context compression toast.');
  } finally {
    await browser.close();
  }
}
main().catch(e => { console.error(e); process.exit(1); });
