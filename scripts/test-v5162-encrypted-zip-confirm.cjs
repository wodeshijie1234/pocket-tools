// v5.16.2 回归：
// 1) 加密 ZIP（ZipCrypto 与 AES）带密码可解，缺密码/错密码给出明确提示；普通 ZIP 不受影响
// 2) 有副作用的手机操控（发消息/发文件等）执行前弹确认框：取消不执行，确认后才下发
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ui = path.resolve(__dirname, '../android/app/src/main/assets/public');

async function testEncryptedZip() {
  const { ZipWriter, TextReader } = await import('@zip.js/zip.js');
  const { strToU8, zipSync } = await import('fflate');
  const { extractArchiveBytes } = await import('../android-ui/src/archive.js');
  const make = async (opts) => {
    const chunks = [];
    const zw = new ZipWriter(new WritableStream({ write(c) { chunks.push(c); } }));
    await zw.add('secret.txt', new TextReader('加密内容-测试'), opts);
    await zw.close();
    return new Uint8Array(Buffer.concat(chunks.map(c => Buffer.from(c))));
  };
  const dec = b => Buffer.from(b, 'base64').toString('utf8');
  for (const [label, opts, password] of [['zipcrypto', { password: 'pw123', zipCrypto: true }, 'pw123'], ['aes', { password: 'aes456' }, 'aes456']]) {
    const zip = await make(opts);
    const r = await extractArchiveBytes(zip, 'x.zip', { password });
    assert.equal(r.entries.length, 1, label + ' entry count');
    assert.equal(dec(r.entries[0].base64), '加密内容-测试', label + ' content');
    await assert.rejects(() => extractArchiveBytes(zip, 'x.zip', {}), /密码保护.*password/, label + ' missing password hint');
    await assert.rejects(() => extractArchiveBytes(zip, 'x.zip', { password: 'wrong' }), /解压密码不正确/, label + ' wrong password');
  }
  const plain = zipSync({ 'plain.txt': strToU8('普通压缩包') });
  const rp = await extractArchiveBytes(plain, 'p.zip', {});
  assert.equal(dec(rp.entries[0].base64), '普通压缩包');
  console.log('Encrypted zip passed: ZipCrypto + AES decrypt with password, clear hints for missing/wrong password, plain zip unaffected.');
}

async function testPhoneConfirm() {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    page.setDefaultTimeout(9000);
    const errors = [];
    page.on('pageerror', e => { if (!/plugin is not implemented on web/.test(e.message)) errors.push(e.message); });
    await page.route('**/*', route => {
      const u = new URL(route.request().url());
      const file = path.join(ui, u.pathname === '/' ? 'index.html' : u.pathname);
      if (u.origin !== 'https://localhost' || !file.startsWith(ui + path.sep) || !fs.existsSync(file)) return route.abort();
      return route.fulfill({ path: file });
    });
    await page.addInitScript(() => {
      localStorage.setItem('frame_relay_v1', JSON.stringify({
        activeStationId: 'a', subTab: 'chat', probeResults: {}, chatId: 't1',
        stations: [{ id: 'a', name: '测试服务', baseUrl: 'https://fixture.invalid', apiKey: 'k', models: ['m1'], activeModel: 'm1', probeModels: [], systemPrompt: '', temperature: 0.7,
          threads: [{ id: 't1', source: 'chat', title: '确认弹窗测试', updated: Date.now(), contextStart: 0, messages: [] }] }]
      }));
      window.__starts = [];
      window.__mockPhoneAgent = { runNativeGoal: async ({ goal }) => { window.__starts.push(goal); } };
      const sse = obj => 'data: ' + JSON.stringify(obj) + '\n\n';
      const origFetch = window.fetch.bind(window);
      window.fetch = (input, init) => {
        const url = typeof input === 'string' ? input : (input && input.url) || '';
        if (url.startsWith('https://fixture.invalid') && url.includes('/chat/completions')) {
          let body = {};
          try { body = JSON.parse(init && init.body || '{}'); } catch { /* ignore */ }
          const hasTool = (body.messages || []).some(m => m.role === 'tool');
          window.__goal = window.__goal || '';
          const text = hasTool
            ? sse({ choices: [{ delta: { content: '已处理' }, finish_reason: null }] }) + sse({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + 'data: [DONE]\n\n'
            : sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'control_phone', arguments: JSON.stringify({ goal: window.__goal }) } }] }, finish_reason: 'tool_calls' }] }) + sse({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }) + 'data: [DONE]\n\n';
          return Promise.resolve(new Response(text, { status: 200, headers: { 'content-type': 'text/event-stream' } }));
        }
        return origFetch(input, init);
      };
    });
    await page.goto('https://localhost');
    await page.locator('#splash').waitFor({ state: 'detached' });
    await page.locator('#home-chat-mini').click();
    const input = page.locator('#relay-chat-input');
    const send = page.locator('#relay-send-btn');
    const dialog = page.locator('.action-dialog[open]');
    // 1) 取消：不执行
    await page.evaluate(() => { window.__goal = '把报告发给微信好友张三'; });
    await input.fill('把报告发给微信好友张三');
    await send.click();
    await dialog.waitFor({ state: 'visible' });
    assert.match(await dialog.innerText(), /确认执行手机操控/);
    assert.equal(await page.evaluate(() => window.__starts.length), 0, 'must not start before confirmation');
    await dialog.locator('[data-dismiss]').click();
    await dialog.waitFor({ state: 'detached' });
    await page.waitForFunction(() => document.querySelector('.is-ai:last-child .chat-msg-text')?.textContent.includes('已处理'));
    assert.equal(await page.evaluate(() => window.__starts.length), 0, 'cancel must not start phone goal');
    // 2) 确认：才下发
    await page.evaluate(() => { window.__goal = '把报告发给微信好友张三'; });
    await input.fill('把报告发给微信好友张三');
    await send.click();
    await dialog.waitFor({ state: 'visible' });
    await dialog.locator('[data-accept]').click();
    await dialog.waitFor({ state: 'detached' });
    await page.waitForFunction(() => window.__starts.length === 1);
    assert.equal(await page.evaluate(() => window.__starts[0]), '把报告发给微信好友张三');
    await page.waitForFunction(() => [...document.querySelectorAll('.is-ai .chat-msg-text')].some(x => x.textContent.includes('已处理')));
    assert.deepEqual(errors, []);
    console.log('Phone confirm passed: sensitive goal asks before running, cancel skips, accept dispatches.');
  } finally {
    await browser.close();
  }
}

(async () => {
  await testEncryptedZip();
  await testPhoneConfirm();
})().catch(err => { console.error(err); process.exit(1); });
