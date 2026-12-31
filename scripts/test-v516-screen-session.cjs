// v5.16 回归：屏幕会话（对话内实时画布逐笔作画）+ 打印输出（逐字打印）
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ui = path.resolve(__dirname, '../android/app/src/main/assets/public');
const out = path.join(process.env.APP_AUDIT_DIR || path.resolve(__dirname, '../release/regression-v5.16'), 'screenshots');

const screenArgs = {
  title: '画一只小猫',
  width: 400, height: 460, background: '#ffffff',
  caption: '一只圆脸小猫，已经画好啦。',
  ops: [
    { op: 'print', text: '好呀，先画一张圆圆的猫脸～' },
    { op: 'ellipse', cx: 200, cy: 200, rx: 106, ry: 88, fill: '#fff7ed', stroke: '#334155', width: 4 },
    { op: 'path', d: 'M 122 152 C 112 112 106 76 110 58 Q 113 48 123 55 C 140 68 156 82 170 98', fill: '#fde7c8', stroke: '#334155', width: 4 },
    { op: 'path', d: 'M 278 152 C 288 112 294 76 290 58 Q 287 48 277 55 C 260 68 244 82 230 98', fill: '#fde7c8', stroke: '#334155', width: 4 },
    { op: 'dot', cx: 166, cy: 198, r: 13, fill: '#1f2937' },
    { op: 'dot', cx: 234, cy: 198, r: 13, fill: '#1f2937' },
    { op: 'line', x1: 124, y1: 218, x2: 72, y2: 206, stroke: '#64748b', width: 3 },
    { op: 'line', x1: 276, y1: 218, x2: 328, y2: 206, stroke: '#64748b', width: 3 },
    { op: 'print', text: '圆脸、尖耳朵和胡须都画好啦！' }
  ]
};

async function main() {
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
    const page = await ctx.newPage();
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', e => { if (!/plugin is not implemented on web/.test(e.message)) errors.push(e.message); });
    let reqCount = 0;
    const payloads = [];
    await page.route('**/*', route => {
      const u = new URL(route.request().url());
      if (u.origin === 'https://mock-relay.test') {
        reqCount++;
        payloads.push(JSON.parse(route.request().postData() || '{}'));
        if (reqCount === 1) {
          const sse = [
            'data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_screen_1', type: 'function', function: { name: 'screen_session', arguments: '' } }] } }] }),
            'data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'screen_session', arguments: JSON.stringify(screenArgs) } }] }, finish_reason: 'tool_calls' }] }),
            'data: [DONE]\n'
          ].join('\n\n') + '\n';
          return route.fulfill({ status: 200, contentType: 'text/event-stream', body: sse });
        }
        const sse2 = [
          'data: ' + JSON.stringify({ choices: [{ delta: { content: '画好啦，是一只圆脸小猫。' }, finish_reason: 'stop' }] }),
          'data: [DONE]\n'
        ].join('\n\n') + '\n';
        return route.fulfill({ status: 200, contentType: 'text/event-stream', body: sse2 });
      }
      if (u.origin !== 'https://localhost') return route.abort();
      const f = path.join(ui, u.pathname === '/' ? 'index.html' : u.pathname);
      if (!f.startsWith(ui + path.sep) || !fs.existsSync(f)) return route.abort();
      return route.fulfill({ path: f });
    });
    await page.addInitScript(() => {
      if (localStorage.getItem('frame_relay_v1')) return;
      localStorage.setItem('frame_relay_v1', JSON.stringify({
        activeStationId: 'st_test', subTab: 'chat', probeResults: {},
        stations: [{ id: 'st_test', name: '测试站', baseUrl: 'https://mock-relay.test', apiKey: 'sk-test', activeModel: 'm1', models: ['m1'], probeModels: [], systemPrompt: '', temperature: 0.7 }]
      }));
    });
    await page.goto('https://localhost');
    await page.locator('#splash').waitFor({ state: 'detached' });
    await page.locator('#home-chat-mini').click();
    await page.locator('#relay-chat-input').fill('帮我画一只小猫');
    await page.locator('#relay-send-btn').click();

    // 工具表包含 screen_session
    assert.ok(payloads[0].tools.some(t => t.function?.name === 'screen_session'), 'screen_session must be exposed to the model');

    // 新生成的屏幕会话自动全屏在手机屏幕上作画（不需要用户点开卡片）
    const fsDlg = page.locator('dialog.screen-fs-dialog[open]');
    await fsDlg.waitFor({ state: 'visible' });
    const liveRoot = fsDlg.locator('.screen-fs-card');
    assert.equal(await liveRoot.evaluate(el => el.classList.contains('is-live')), true, 'auto-opened screen session should be live');
    assert.equal(await fsDlg.locator('.screen-fs-head strong').innerText(), '画一只小猫');
    assert.equal(await fsDlg.locator('.chat-screen-print').isVisible(), true, 'print console should show');
    assert.match(await fsDlg.locator('[data-screen-fs-close]').innerText(), /返回对话/, 'live screen should offer returning to chat');

    // 播放中：仍在作画/输出，画布元素尚未全部出现，打印输出逐字出现
    const mid0 = await fsDlg.evaluate(el => {
      const c = el.querySelector('.screen-fs-card');
      const els = [...c.querySelectorAll('.screen-el')];
      return { done: c.classList.contains('is-done'), state: c.querySelector('.chat-screen-state').textContent, hidden: els.filter(e => getComputedStyle(e).opacity === '0').length };
    });
    assert.equal(mid0.done, false, 'animation should still be playing right after the screen session appears');
    assert.match(mid0.state, /作画中|输出中|准备中/);
    await page.waitForTimeout(1000);
    const mid1 = await fsDlg.evaluate(el => {
      const c = el.querySelector('.screen-fs-card');
      const els = [...c.querySelectorAll('.screen-el')];
      const strokeEls = els.filter(e => e.classList.contains('screen-stroke'));
      return {
        done: c.classList.contains('is-done'),
        log: c.querySelector('.chat-screen-log').innerText.trim(),
        partialStroke: strokeEls.some(e => { const d = e.style.strokeDashoffset; return d !== '' && parseFloat(d) > 1; }),
        hidden: els.filter(e => getComputedStyle(e).opacity === '0').length
      };
    });
    assert.equal(mid1.done, false, 'should still be animating mid-way');
    assert.ok(mid1.log.length > 0, 'printed text should start typing before finishing');
    assert.ok(mid1.hidden > 0 || mid1.partialStroke, 'some strokes/text should still be incomplete mid-way');
    await page.screenshot({ path: path.join(out, 'screen-session-live-playing.png') });

    // 播放完成：全部元素可见、打印输出完整、caption 出现
    await page.waitForFunction(() => document.querySelector('dialog.screen-fs-dialog[open] .screen-fs-card')?.classList.contains('is-done'), null, { timeout: 12000 });
    const done = await fsDlg.evaluate(el => {
      const c = el.querySelector('.screen-fs-card');
      const els = [...c.querySelectorAll('.screen-el')];
      const strokes = els.filter(e => e.classList.contains('screen-stroke'));
      return {
        state: c.querySelector('.chat-screen-state').textContent,
        log: c.querySelector('.chat-screen-log').innerText.trim(),
        caption: c.querySelector('.chat-screen-caption').textContent,
        captionVisible: !c.querySelector('.chat-screen-caption').hidden,
        elementCount: els.length,
        hidden: els.filter(e => parseFloat(getComputedStyle(e).opacity) < 0.99).length,
        unfinishedStrokes: strokes.filter(e => e.style.strokeDashoffset && parseFloat(e.style.strokeDashoffset) > 0.01).length,
        saveBtn: !!c.querySelector('[data-screen-fs-save]'),
        sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth
      };
    });
    assert.equal(done.state, '已完成');
    assert.equal(done.elementCount, 7, 'ellipse + 2 paths + 2 dots + 2 lines should all be rendered');
    assert.equal(done.hidden, 0, 'all drawn elements must be visible when finished');
    assert.equal(done.unfinishedStrokes, 0, 'all strokes must finish');
    assert.equal(done.saveBtn, true, 'full drawing session should offer saving image');
    assert.equal(done.log, '好呀，先画一张圆圆的猫脸～\n圆脸、尖耳朵和胡须都画好啦！');
    assert.equal(done.captionVisible, true);
    assert.match(done.caption, /圆脸小猫/);
    assert.equal(done.sw, 390, 'screen session must not overflow horizontally');
    assert.equal(done.cw, 390);
    await page.screenshot({ path: path.join(out, 'screen-session-live-done.png') });

    // 全屏里重播：回到播放中，然后再次完成
    await fsDlg.locator('[data-screen-fs-replay]').click();
    await page.waitForTimeout(220);
    assert.equal(await liveRoot.evaluate(el => el.classList.contains('is-done')), false, 'replay must restart the session');
    const replayLog = await fsDlg.locator('.chat-screen-log').innerText();
    assert.ok(!replayLog.includes('胡须都画好啦'), 'replay should clear finished print output');
    await page.waitForFunction(() => document.querySelector('dialog.screen-fs-dialog[open] .screen-fs-card')?.classList.contains('is-done'), null, { timeout: 12000 });

    // 点击「返回对话」：全屏收起，对话里的屏幕会话卡片保留成品
    await fsDlg.locator('[data-screen-fs-close]').click();
    await page.locator('dialog.screen-fs-dialog[open]').waitFor({ state: 'detached' });
    const card = page.locator('.chat-screen-card');
    await card.waitFor({ state: 'visible' });
    assert.equal(await card.locator('.chat-screen-title').innerText(), '画一只小猫');
    await page.waitForFunction(() => document.querySelector('.chat-screen-card')?.classList.contains('is-done'), null, { timeout: 12000 });
    const doneCard = await card.evaluate(el => ({
      log: el.querySelector('.chat-screen-log').innerText.trim(),
      caption: el.querySelector('.chat-screen-caption').textContent,
      captionVisible: !el.querySelector('.chat-screen-caption').hidden,
      hidden: [...el.querySelectorAll('.screen-el')].filter(e => parseFloat(getComputedStyle(e).opacity) < 0.99).length
    }));
    assert.equal(doneCard.log, '好呀，先画一张圆圆的猫脸～\n圆脸、尖耳朵和胡须都画好啦！');
    assert.equal(doneCard.captionVisible, true);
    assert.match(doneCard.caption, /圆脸小猫/);
    assert.equal(doneCard.hidden, 0);
    await card.screenshot({ path: path.join(out, 'screen-session-done.png') });

    // 卡片上的重播与全屏查看
    await card.locator('[data-screen-replay]').click();
    await page.waitForTimeout(220);
    assert.equal(await card.evaluate(el => el.classList.contains('is-done')), false, 'card replay must restart the session');
    assert.ok(!(await card.locator('.chat-screen-log').innerText()).includes('胡须都画好啦'), 'card replay should clear finished print output');
    await page.waitForFunction(() => document.querySelector('.chat-screen-card')?.classList.contains('is-done'), null, { timeout: 12000 });
    await card.locator('[data-screen-expand]').click();
    const fsDlg2 = page.locator('dialog.screen-fs-dialog[open]');
    await fsDlg2.waitFor({ state: 'visible' });
    assert.match(await fsDlg2.innerText(), /画一只小猫/);
    assert.match(await fsDlg2.innerText(), /圆脸、尖耳朵和胡须都画好啦/);
    assert.equal(await fsDlg2.locator('.screen-el').first().evaluate(el => parseFloat(getComputedStyle(el).opacity)), 1, 'fullscreen shows final artwork');
    await page.screenshot({ path: path.join(out, 'screen-session-fullscreen.png') });
    await fsDlg2.locator('[data-screen-fs-close]').click();
    await page.locator('dialog.screen-fs-dialog[open]').waitFor({ state: 'detached' });

    // 刷新后：已有屏幕会话直接呈现成品（不重复慢放），内容仍在
    await page.reload();
    await page.locator('#splash').waitFor({ state: 'detached' });
    await page.locator('#home-chat-mini').click();
    await page.locator('.chat-screen-card').waitFor({ state: 'visible' });
    await page.waitForTimeout(300);
    assert.equal(await page.locator('dialog.screen-fs-dialog[open]').count(), 0, 'historical screen session must not auto-open fullscreen again');
    await page.waitForFunction(() => document.querySelector('.chat-screen-card')?.classList.contains('is-done'), null, { timeout: 3000 });
    const afterReload = await page.evaluate(() => ({
      log: document.querySelector('.chat-screen-card .chat-screen-log').innerText.trim(),
      hidden: [...document.querySelectorAll('.chat-screen-card .screen-el')].filter(e => parseFloat(getComputedStyle(e).opacity) < 0.99).length
    }));
    assert.equal(afterReload.hidden, 0);
    assert.match(afterReload.log, /胡须都画好啦/);
    assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
    console.log('PASS: screen session auto-opens on phone screen (live stroke-by-stroke drawing, typewriter print, replay, save option, return to chat, card replay/fullscreen, no overflow)');
  } finally {
    await browser.close();
  }
}
main().catch(e => { console.error(e); process.exit(1); });
