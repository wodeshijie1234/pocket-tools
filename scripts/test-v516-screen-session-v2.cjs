// v5.16 回归：屏幕会话增强 —— 纯文字打印卡、打印颜色/对齐/字速、减弱动效、全屏重播与保存图片、
// 无效操作回执、polyline/polygon 别名、40KB 体积上限
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');
const ui = path.resolve(__dirname, '../android/app/src/main/assets/public');
const out = path.join(process.env.APP_AUDIT_DIR || path.resolve(__dirname, '../release/regression-v5.16'), 'screenshots');

function relayState(threadTitle, messages) {
  return JSON.stringify({
    activeStationId: 'a', subTab: 'chat', probeResults: {}, chatId: 't1',
    stations: [{
      id: 'a', name: '测试服务', baseUrl: 'https://fixture.invalid', apiKey: 'k', models: ['m1'], activeModel: 'm1',
      probeModels: [], systemPrompt: '', temperature: 0.7,
      threads: [{ id: 't1', source: 'chat', title: threadTitle, updated: Date.now(), contextStart: 0, messages }]
    }]
  });
}

function seededMessages(cards) {
  const now = Date.now();
  return [
    { id: 'u1', role: 'user', content: '演示屏幕会话', ts: now - 3000 },
    { id: 'a1', role: 'assistant', model: 'm1', ok: true, content: '好啦。', ts: now - 1000, toolCards: cards }
  ];
}

async function openSeeded(browser, cards, opts = {}) {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2,
    acceptDownloads: true, reducedMotion: opts.reducedMotion
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on('pageerror', e => { if (!/plugin is not implemented on web/.test(e.message)) errors.push(e.message); });
  await page.route('**/*', route => {
    const u = new URL(route.request().url());
    if (u.origin !== 'https://localhost') return route.abort();
    const f = path.join(ui, u.pathname === '/' ? 'index.html' : u.pathname);
    if (!f.startsWith(ui + path.sep) || !fs.existsSync(f)) return route.abort();
    return route.fulfill({ path: f });
  });
  await page.addInitScript(state => {
    localStorage.setItem('frame_relay_v1', state);
  }, relayState('屏幕会话测试', seededMessages(cards)));
  await page.goto('https://localhost');
  await page.locator('#splash').waitFor({ state: 'detached' });
  await page.locator('#home-chat-mini').click();
  await page.locator('.chat-screen-card').first().waitFor({ state: 'visible' });
  return { ctx, page, errors };
}

const printOnlyCard = {
  kind: 'screen', id: 'scr_print', title: '纯打印演示', width: 400, height: 460, background: '#ffffff',
  ops: [
    { op: 'print', text: '第一行快速打印完成', speed: 4, color: '#22d3ee', align: 'center' },
    { op: 'print', text: '第二行慢速打印，应该还在逐字输出中，能看到光标。', speed: 0.5, color: '#f472b6', align: 'right' }
  ]
};

const catCard = {
  kind: 'screen', id: 'scr_cat_v2', title: '画一只小猫', width: 400, height: 460, background: '#ffffff',
  caption: '圆脸小猫画好啦。',
  ops: [
    { op: 'print', text: '先画圆圆的猫脸～' },
    { op: 'ellipse', cx: 200, cy: 200, rx: 106, ry: 88, fill: '#fff7ed', stroke: '#334155', width: 4 },
    { op: 'path', d: 'M 122 152 C 112 112 106 76 110 58 Q 113 48 123 55 C 140 68 156 82 170 98', fill: '#fde7c8', stroke: '#334155', width: 4 },
    { op: 'dot', cx: 166, cy: 198, r: 13, fill: '#1f2937' },
    { op: 'dot', cx: 234, cy: 198, r: 13, fill: '#1f2937' },
    { op: 'print', text: '画好啦！', align: 'center', color: '#2563eb' }
  ]
};

async function testPrintOnlyAndReducedMotion(browser) {
  // ---- A. 纯打印：无画布、多行颜色/对齐/字速 ----
  {
    const { ctx, page, errors } = await openSeeded(browser, [printOnlyCard]);
    const card = page.locator('.chat-screen-card').first();
    assert.equal(await card.locator('.chat-screen-stage').count(), 0, 'pure print card must not render an empty canvas');
    assert.equal(await card.evaluate(el => el.classList.contains('is-print-only')), true);
    assert.equal(await card.locator('.chat-screen-print').isVisible(), true);
    // 第一行很快打完，第二行慢速仍在逐字输出（此时颜色/对齐/光标都要正确）
    await page.waitForTimeout(720);
    const mid = await card.evaluate(el => {
      const lines = [...el.querySelectorAll('.chat-screen-line')];
      return lines.map(l => ({
        text: l.innerText,
        color: getComputedStyle(l).color,
        align: getComputedStyle(l).textAlign,
        typing: l.classList.contains('is-typing')
      }));
    });
    assert.equal(mid.length, 2);
    assert.equal(mid[0].text, '第一行快速打印完成');
    assert.equal(mid[0].typing, false);
    assert.equal(mid[0].color, 'rgb(34, 211, 238)');
    assert.equal(mid[0].align, 'center');
    assert.equal(mid[1].typing, true, 'second slower line should still be typing');
    assert.ok(mid[1].text.includes('▍'), 'typing line should show caret');
    assert.ok(mid[1].text.length < '第二行慢速打印，应该还在逐字输出中，能看到光标。'.length);
    assert.equal(mid[1].color, 'rgb(244, 114, 182)');
    assert.equal(mid[1].align, 'right');
    await card.screenshot({ path: path.join(out, 'screen-print-only-typing.png') });
    await page.waitForFunction(() => document.querySelector('.chat-screen-card')?.classList.contains('is-done'));
    const done = await card.evaluate(el => [...el.querySelectorAll('.chat-screen-line')].map(l => l.innerText));
    assert.deepEqual(done, ['第一行快速打印完成', '第二行慢速打印，应该还在逐字输出中，能看到光标。']);
    await card.screenshot({ path: path.join(out, 'screen-print-only-done.png') });
    // 纯打印全屏：无画布区域、没有保存图片按钮、可重播
    await card.locator('[data-screen-expand]').click();
    const fsDlg = page.locator('dialog.screen-fs-dialog[open]');
    await fsDlg.waitFor({ state: 'visible' });
    assert.equal(await fsDlg.locator('.screen-fs-stage').count(), 0, 'fullscreen print-only should hide canvas');
    assert.equal(await fsDlg.locator('[data-screen-fs-save]').count(), 0, 'pure print has no image to save');
    assert.equal(await fsDlg.locator('[data-screen-fs-replay]').count(), 1);
    await fsDlg.locator('[data-screen-fs-close]').click();
    assert.deepEqual(errors, []);
    await ctx.close();
  }
  // ---- B. prefers-reduced-motion：直接展示成品，不播动画 ----
  {
    const { ctx, page, errors } = await openSeeded(browser, [catCard], { reducedMotion: 'reduce' });
    const card = page.locator('.chat-screen-card').first();
    await page.waitForTimeout(260);
    const state = await card.evaluate(el => ({
      done: el.classList.contains('is-done'),
      state: el.querySelector('.chat-screen-state').textContent,
      hidden: [...el.querySelectorAll('.screen-el')].filter(e => parseFloat(getComputedStyle(e).opacity) < 0.99).length,
      log: el.querySelector('.chat-screen-log').innerText.trim(),
      dotAnim: getComputedStyle(el.querySelector('.chat-screen-dot')).animationName
    }));
    assert.equal(state.done, true, 'reduced motion should show final artwork immediately');
    assert.equal(state.state, '已完成');
    assert.equal(state.hidden, 0);
    assert.match(state.log, /画好啦/);
    assert.equal(state.dotAnim, 'none', 'decorative animation should be disabled for reduced motion');
    assert.deepEqual(errors, []);
    await ctx.close();
  }
}

async function testFullscreenReplayAndSave(browser) {
  const { ctx, page, errors } = await openSeeded(browser, [catCard]);
  const card = page.locator('.chat-screen-card').first();
  await page.waitForFunction(() => document.querySelector('.chat-screen-card')?.classList.contains('is-done'));
  await card.locator('[data-screen-expand]').click();
  const fsDlg = page.locator('dialog.screen-fs-dialog[open]');
  await fsDlg.waitFor({ state: 'visible' });
  const fsRoot = fsDlg.locator('.screen-fs-card');
  assert.equal(await fsDlg.locator('.screen-fs-head .chat-screen-state').innerText(), '已完成');
  assert.equal(await fsDlg.locator('[data-screen-fs-save]').count(), 1, 'drawing session should offer saving the artwork');

  // 全屏重播：从头开始逐笔绘制，再完成
  await fsDlg.locator('[data-screen-fs-replay]').click();
  await page.waitForTimeout(240);
  const mid = await fsRoot.evaluate(el => ({
    done: el.classList.contains('is-done'),
    state: el.querySelector('.chat-screen-state').textContent,
    hidden: [...el.querySelectorAll('.screen-el')].filter(e => parseFloat(getComputedStyle(e).opacity) < 0.99).length,
    log: el.querySelector('.chat-screen-log').innerText.trim()
  }));
  assert.equal(mid.done, false, 'fullscreen replay should animate again');
  assert.match(mid.state, /作画中|输出中|准备中/);
  assert.ok(mid.hidden > 0, 'later strokes should still be hidden while replaying');
  assert.equal(mid.log.includes('画好啦！'), false, 'old print lines cleared on replay');
  await page.waitForFunction(() => document.querySelector('dialog.screen-fs-dialog[open] .screen-fs-card')?.classList.contains('is-done'), null, { timeout: 6000 });

  // 保存成品图：浏览器环境下载 PNG，图片可被解析
  const dlPromise = page.waitForEvent('download');
  await fsDlg.locator('[data-screen-fs-save]').click();
  const dl = await dlPromise;
  assert.match(dl.suggestedFilename(), /\.png$/);
  const pngFile = path.join(out, '..', '.tmp-screen-save.png');
  await dl.saveAs(pngFile);
  const buf = fs.readFileSync(pngFile);
  assert.deepEqual([...buf.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47], 'saved file must be a PNG');
  const meta = await sharp(pngFile).metadata();
  assert.ok(meta.width >= 1000 && meta.height >= 1000, `saved PNG should be HD: ${meta.width}x${meta.height}`);
  await page.waitForFunction(() => /已保存/.test(document.querySelector('dialog.screen-fs-dialog[open] .chat-screen-state')?.textContent || ''));
  fs.rmSync(pngFile, { force: true });
  await fsDlg.locator('[data-screen-fs-close]').click();
  await page.locator('dialog.screen-fs-dialog[open]').waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
  await ctx.close();
}

async function testToolValidationFeedback(browser) {
  const mk = async scriptFor => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const page = await ctx.newPage();
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', e => { if (!/plugin is not implemented on web/.test(e.message)) errors.push(e.message); });
    const payloads = [];
    let req = 0;
    await page.route('**/*', route => {
      const u = new URL(route.request().url());
      if (u.origin === 'https://mock-relay.test') {
        req++;
        const body = JSON.parse(route.request().postData() || '{}');
        payloads.push(body);
        if (req === 1) {
          const args = scriptFor();
          const sse = [
            'data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_scr', type: 'function', function: { name: 'screen_session', arguments: String(args) } }] }, finish_reason: 'tool_calls' }] }),
            'data: [DONE]\n'
          ].join('\n\n') + '\n';
          return route.fulfill({ status: 200, contentType: 'text/event-stream', body: sse });
        }
        const sse2 = [
          'data: ' + JSON.stringify({ choices: [{ delta: { content: '处理完了。' }, finish_reason: 'stop' }] }),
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
      localStorage.setItem('frame_relay_v1', JSON.stringify({
        activeStationId: 'st_test', subTab: 'chat', probeResults: {},
        stations: [{ id: 'st_test', name: '测试站', baseUrl: 'https://mock-relay.test', apiKey: 'sk-test', activeModel: 'm1', models: ['m1'], probeModels: [], systemPrompt: '', temperature: 0.7 }]
      }));
    });
    await page.goto('https://localhost');
    await page.locator('#splash').waitFor({ state: 'detached' });
    await page.locator('#home-chat-mini').click();
    await page.locator('#relay-chat-input').fill('画一下');
    await page.locator('#relay-send-btn').click();
    await page.waitForFunction(() => document.querySelector('#relay-chat-scroll')?.innerText.includes('处理完了。'), null, { timeout: 15000 });
    return { ctx, page, errors, payloads };
  };

  // ---- C. 无效操作回执 + polyline/polygon 别名 ----
  {
    const args = {
      title: '别名与校验', ops: [
        { op: 'print', text: '开始画折线' },
        { op: 'polyline', points: '20,80 60,20 100,80', stroke: '#2563eb', width: 4 },
        { op: 'polygon', points: [[140, 20], [200, 20], [200, 80]], stroke: '#16a34a', fill: '#dcfce7', width: 3 },
        { op: 'hexagon', cx: 50, cy: 50, r: 10 },
        { op: 'path', d: '' }
      ]
    };
    const { ctx, page, errors, payloads } = await mk(() => JSON.stringify(args));
    const toolMsg = payloads[1].messages.find(m => m.role === 'tool' && m.tool_call_id === 'call_scr');
    assert.ok(toolMsg, 'tool result must be sent back to model');
    assert.match(toolMsg.content, /无效已忽略/);
    assert.match(toolMsg.content, /第 4 项.*hexagon/i);
    assert.match(toolMsg.content, /第 5 项.*path/i);
    const card = page.locator('.chat-screen-card').first();
    await card.waitFor({ state: 'visible' });
    const paths = await card.locator('path[data-screen-op]').evaluateAll(els => els.map(e => e.getAttribute('d')));
    assert.equal(paths.length, 2, 'polyline + polygon should be normalized to path elements');
    assert.match(paths[0], /^M 20 80 L 60 20 L 100 80$/);
    assert.match(paths[1], /^M 140 20 L 200 20 L 200 80 Z$/);
    assert.deepEqual(errors, []);
    await ctx.close();
  }
  // ---- D. 超过 40KB 体积上限：拒绝并回执让模型精简 ----
  {
    const bigPath = 'M 10 10 ' + Array.from({ length: 380 }, (_, i) => `L ${10 + (i % 90)} ${10 + Math.floor(i / 90) * 7}`).join(' ');
    const ops = Array.from({ length: 14 }, () => ({ op: 'path', d: bigPath, stroke: '#334155', width: 2 }));
    const args = { title: '太大的画', ops };
    assert.ok(JSON.stringify(args).length > 40000, 'fixture must exceed 40KB');
    const { ctx, page, errors, payloads } = await mk(() => JSON.stringify(args));
    const toolMsg = payloads[1].messages.find(m => m.role === 'tool' && m.tool_call_id === 'call_scr');
    assert.ok(toolMsg);
    assert.match(toolMsg.content, /过大/);
    assert.match(toolMsg.content, /40KB/);
    assert.equal(await page.locator('.chat-screen-card').count(), 0, 'oversized screen session must not render');
    assert.deepEqual(errors, []);
    await ctx.close();
  }
}

async function testSequentialCallsMerge(browser) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await ctx.newPage();
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on('pageerror', e => { if (!/plugin is not implemented on web/.test(e.message)) errors.push(e.message); });
  let req = 0;
  const payloads = [];
  const first = JSON.stringify({ title: '分步画小猫', width: 400, height: 460, ops: [
    { op: 'print', text: '先画小猫的头' },
    { op: 'circle', cx: 200, cy: 200, r: 80, stroke: '#334155', width: 4 }
  ] });
  const second = JSON.stringify({ title: '分步画小猫', width: 400, height: 460, ops: [
    { op: 'line', x1: 120, y1: 330, x2: 280, y2: 330, stroke: '#2563eb', width: 4 },
    { op: 'print', text: '再画小猫的身体' }
  ] });
  await page.route('**/*', route => {
    const u = new URL(route.request().url());
    if (u.origin === 'https://mock-relay.test') {
      req++;
      payloads.push(JSON.parse(route.request().postData() || '{}'));
      if (req === 1 || req === 2) {
        const args = req === 1 ? first : second;
        const sse = [
          'data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_part_' + req, type: 'function', function: { name: 'screen_session', arguments: args } }] }, finish_reason: 'tool_calls' }] }),
          'data: [DONE]\n'
        ].join('\n\n') + '\n';
        return route.fulfill({ status: 200, contentType: 'text/event-stream', body: sse });
      }
      const sse3 = 'data: ' + JSON.stringify({ choices: [{ delta: { content: '分步画好啦。' }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n';
      return route.fulfill({ status: 200, contentType: 'text/event-stream', body: sse3 });
    }
    if (u.origin !== 'https://localhost') return route.abort();
    const f = path.join(ui, u.pathname === '/' ? 'index.html' : u.pathname);
    if (!f.startsWith(ui + path.sep) || !fs.existsSync(f)) return route.abort();
    return route.fulfill({ path: f });
  });
  await page.addInitScript(() => {
    localStorage.setItem('frame_relay_v1', JSON.stringify({
      activeStationId: 'st_test', subTab: 'chat', probeResults: {},
      stations: [{ id: 'st_test', name: '测试站', baseUrl: 'https://mock-relay.test', apiKey: 'sk-test', activeModel: 'm1', models: ['m1'], probeModels: [], systemPrompt: '', temperature: 0.7 }]
    }));
  });
  await page.goto('https://localhost');
  await page.locator('#splash').waitFor({ state: 'detached' });
  await page.locator('#home-chat-mini').click();
  await page.locator('#relay-chat-input').fill('分步画一只小猫');
  await page.locator('#relay-send-btn').click();
  await page.waitForFunction(() => document.querySelector('#relay-chat-scroll')?.innerText.includes('分步画好啦。'), null, { timeout: 15000 });
  // 回复完成后 PR 版还会后台请求话题短标题与追问建议（stream:false），这里只校验主链路已完成两次工具调用 + 一次总结
  assert.ok(req >= 3, 'model should call screen_session twice then finish');
  // 两次工具调用合并为同一张屏幕会话卡片（同一会话续画，不拆成两张卡）
  assert.equal(await page.locator('.chat-screen-card').count(), 1, 'sequential screen_session calls must merge into one session card');
  const merged = await page.evaluate(() => {
    const c = document.querySelector('.chat-screen-card');
    const data = JSON.parse(c.querySelector('script.chat-screen-data').textContent);
    return {
      title: c.querySelector('.chat-screen-title').textContent,
      ops: data.ops.map(o => o.op),
      hasCircle: c.querySelectorAll('circle[data-screen-op]').length,
      hasLine: c.querySelectorAll('line[data-screen-op]').length,
      stage: !!c.querySelector('.chat-screen-stage')
    };
  });
  assert.equal(merged.title, '分步画小猫');
  assert.deepEqual(merged.ops, ['print', 'circle', 'line', 'print']);
  assert.equal(merged.hasCircle, 1);
  assert.equal(merged.hasLine, 1);
  assert.equal(merged.stage, true, 'merged card with drawing ops must show the canvas even if the first call was print/stroke mix');
  await page.waitForFunction(() => document.querySelector('.chat-screen-card')?.classList.contains('is-done'), null, { timeout: 8000 });
  const done = await page.evaluate(() => {
    const c = document.querySelector('.chat-screen-card');
    return {
      log: c.querySelector('.chat-screen-log').innerText.trim(),
      hidden: [...c.querySelectorAll('.screen-el')].filter(e => parseFloat(getComputedStyle(e).opacity) < 0.99).length,
      dash: [...c.querySelectorAll('.screen-stroke')].filter(e => parseFloat(e.style.strokeDashoffset || '0') > 0.01).length
    };
  });
  assert.match(done.log, /先画小猫的头/);
  assert.match(done.log, /再画小猫的身体/);
  assert.equal(done.hidden, 0);
  assert.equal(done.dash, 0);
  assert.deepEqual(errors, []);
  await ctx.close();
}

async function testSequentialCallsMerge(browser) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await ctx.newPage();
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on('pageerror', e => { if (!/plugin is not implemented on web/.test(e.message)) errors.push(e.message); });
  let req = 0;
  const payloads = [];
  const first = JSON.stringify({ title: '分步画小猫', width: 400, height: 460, ops: [
    { op: 'print', text: '先画小猫的头' },
    { op: 'circle', cx: 200, cy: 200, r: 80, stroke: '#334155', width: 4 }
  ] });
  const second = JSON.stringify({ title: '分步画小猫', width: 400, height: 460, ops: [
    { op: 'line', x1: 120, y1: 330, x2: 280, y2: 330, stroke: '#2563eb', width: 4 },
    { op: 'print', text: '再画小猫的身体' }
  ] });
  await page.route('**/*', route => {
    const u = new URL(route.request().url());
    if (u.origin === 'https://mock-relay.test') {
      req++;
      payloads.push(JSON.parse(route.request().postData() || '{}'));
      if (req === 1 || req === 2) {
        const args = req === 1 ? first : second;
        const sse = [
          'data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_part_' + req, type: 'function', function: { name: 'screen_session', arguments: args } }] }, finish_reason: 'tool_calls' }] }),
          'data: [DONE]\n'
        ].join('\n\n') + '\n';
        return route.fulfill({ status: 200, contentType: 'text/event-stream', body: sse });
      }
      const sse3 = 'data: ' + JSON.stringify({ choices: [{ delta: { content: '分步画好啦。' }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n';
      return route.fulfill({ status: 200, contentType: 'text/event-stream', body: sse3 });
    }
    if (u.origin !== 'https://localhost') return route.abort();
    const f = path.join(ui, u.pathname === '/' ? 'index.html' : u.pathname);
    if (!f.startsWith(ui + path.sep) || !fs.existsSync(f)) return route.abort();
    return route.fulfill({ path: f });
  });
  await page.addInitScript(() => {
    localStorage.setItem('frame_relay_v1', JSON.stringify({
      activeStationId: 'st_test', subTab: 'chat', probeResults: {},
      stations: [{ id: 'st_test', name: '测试站', baseUrl: 'https://mock-relay.test', apiKey: 'sk-test', activeModel: 'm1', models: ['m1'], probeModels: [], systemPrompt: '', temperature: 0.7 }]
    }));
  });
  await page.goto('https://localhost');
  await page.locator('#splash').waitFor({ state: 'detached' });
  await page.locator('#home-chat-mini').click();
  await page.locator('#relay-chat-input').fill('分步画一只小猫');
  await page.locator('#relay-send-btn').click();
  await page.waitForFunction(() => document.querySelector('#relay-chat-scroll')?.innerText.includes('分步画好啦。'), null, { timeout: 15000 });
  // 回复完成后 PR 版还会后台请求话题短标题与追问建议（stream:false），这里只校验主链路已完成两次工具调用 + 一次总结
  assert.ok(req >= 3, 'model should call screen_session twice then finish');
  // 两次工具调用合并为同一张屏幕会话卡片（同一会话续画，不拆成两张卡）
  assert.equal(await page.locator('.chat-screen-card').count(), 1, 'sequential screen_session calls must merge into one session card');
  const merged = await page.evaluate(() => {
    const c = document.querySelector('.chat-screen-card');
    const data = JSON.parse(c.querySelector('script.chat-screen-data').textContent);
    return {
      title: c.querySelector('.chat-screen-title').textContent,
      ops: data.ops.map(o => o.op),
      hasCircle: c.querySelectorAll('circle[data-screen-op]').length,
      hasLine: c.querySelectorAll('line[data-screen-op]').length,
      stage: !!c.querySelector('.chat-screen-stage')
    };
  });
  assert.equal(merged.title, '分步画小猫');
  assert.deepEqual(merged.ops, ['print', 'circle', 'line', 'print']);
  assert.equal(merged.hasCircle, 1);
  assert.equal(merged.hasLine, 1);
  assert.equal(merged.stage, true, 'merged card with drawing ops must show the canvas even if the first call was print/stroke mix');
  await page.waitForFunction(() => document.querySelector('.chat-screen-card')?.classList.contains('is-done'), null, { timeout: 8000 });
  const done = await page.evaluate(() => {
    const c = document.querySelector('.chat-screen-card');
    return {
      log: c.querySelector('.chat-screen-log').innerText.trim(),
      hidden: [...c.querySelectorAll('.screen-el')].filter(e => parseFloat(getComputedStyle(e).opacity) < 0.99).length,
      dash: [...c.querySelectorAll('.screen-stroke')].filter(e => parseFloat(e.style.strokeDashoffset || '0') > 0.01).length
    };
  });
  assert.match(done.log, /先画小猫的头/);
  assert.match(done.log, /再画小猫的身体/);
  assert.equal(done.hidden, 0);
  assert.equal(done.dash, 0);
  assert.deepEqual(errors, []);
  await ctx.close();
}

async function main() {
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    await testPrintOnlyAndReducedMotion(browser);
    await testFullscreenReplayAndSave(browser);
    await testToolValidationFeedback(browser);
    await testSequentialCallsMerge(browser);
    await testSequentialCallsMerge(browser);
    console.log('PASS: screen session v2 (print-only terminal, print color/align/speed, reduced motion, fullscreen replay & PNG save, alias normalization, invalid/oversize feedback, sequential calls merged into one session)');
  } finally {
    await browser.close();
  }
}
main().catch(e => { console.error(e); process.exit(1); });
