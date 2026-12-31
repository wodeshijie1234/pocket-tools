// v5.16 回归：
// 1) 右侧 40% 透明度小条 + 长按浮出滚轮式「提问目录」：松手不退出、列表跟手滚动、选中固定居中、点空白关闭、点条目跳转、不挤压聊天内容
// 2) 智能体默认使用内置免费的智谱 GLM-4-Flash（开箱即用），且可改成用户自己的站点 API
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ui = path.resolve(__dirname, '../android/app/src/main/assets/public');
const out = path.join(process.env.APP_AUDIT_DIR || path.resolve(__dirname, '../release/regression-v5.16'), 'screenshots');

async function openPage(browser, initFn, opts = {}) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  page.setDefaultTimeout(9000);
  const errors = [];
  page.on('pageerror', e => { if (!/plugin is not implemented on web/.test(e.message)) errors.push(e.message); });
  await page.route('**/*', route => {
    const u = new URL(route.request().url());
    const file = path.join(ui, u.pathname === '/' ? 'index.html' : u.pathname);
    if (u.origin !== 'https://localhost' || !file.startsWith(ui + path.sep) || !fs.existsSync(file)) return route.abort();
    return route.fulfill({ path: file });
  });
  if (initFn) await page.addInitScript(initFn, opts);
  await page.goto('https://localhost');
  await page.locator('#splash').waitFor({ state: 'detached' });
  return { page, context, errors };
}

function outlineFixture() {
  const now = Date.now();
  const longAnswer = '这是助手的详细回答，用来撑开消息高度，让聊天区域可以滚动，从而验证长按目录和松手定位。'.repeat(6);
  const messages = [];
  for (let i = 1; i <= 4; i++) {
    messages.push({ id: 'u' + i, role: 'user', content: '第 ' + i + ' 个提问：帮我看一下这个问题的要点', ts: now - (10 - i) * 60000 });
    messages.push({ id: 'a' + i, role: 'assistant', model: 'm1', ok: true, content: '回答 ' + i + '。' + longAnswer, ts: now - (10 - i) * 60000 + 2000 });
  }
  localStorage.setItem('frame_relay_v1', JSON.stringify({
    activeStationId: 'a', subTab: 'chat', probeResults: {}, chatId: 't1',
    stations: [{
      id: 'a', name: '测试服务', baseUrl: 'https://fixture.invalid', apiKey: 'k', models: ['m1'], activeModel: 'm1',
      probeModels: [], systemPrompt: '', temperature: 0.7,
      threads: [{ id: 't1', source: 'chat', title: '提问目录测试', updated: now - 1000, contextStart: 0, messages }]
    }]
  }));
}

async function testOutline(browser) {
  const { page, context, errors } = await openPage(browser, outlineFixture);
  await page.locator('#home-chat-mini').click();
  const list = page.locator('#relay-chat-scroll');
  await list.waitFor({ state: 'visible' });
  const rail = page.locator('#chat-outline-rail');
  const panel = page.locator('#chat-outline-panel');
  const shot = async name => { await page.waitForTimeout(220); await page.screenshot({ path: path.join(out, name + '.png') }); };

  // 小条：右侧中间、40% 透明度、纯悬浮不挤压内容
  await rail.waitFor({ state: 'visible' });
  const railInfo = await rail.evaluate(el => {
    const wrap = el.closest('.chat-scroll-wrap');
    const r = el.getBoundingClientRect(), w = wrap.getBoundingClientRect();
    const thumb = el.querySelector('.chat-outline-thumb');
    return {
      position: getComputedStyle(el).position,
      right: Math.round(w.right - r.right),
      centerY: (r.top + r.bottom) / 2,
      wrapCenterY: (w.top + w.bottom) / 2,
      heightRatio: r.height / w.height,
      opacity: getComputedStyle(thumb).opacity,
      thumbWidth: thumb.getBoundingClientRect().width
    };
  });
  assert.equal(railInfo.position, 'absolute', 'rail must overlay, not take layout space');
  assert.ok(railInfo.right <= 2, 'rail should hug right edge, right=' + railInfo.right);
  assert.ok(Math.abs(railInfo.centerY - railInfo.wrapCenterY) <= 3, 'rail should sit at right middle');
  assert.ok(railInfo.heightRatio > 0.25 && railInfo.heightRatio < 0.5, 'rail height ratio=' + railInfo.heightRatio);
  assert.equal(railInfo.opacity, '0.4', 'bar must be 40% opacity');
  assert.ok(railInfo.thumbWidth >= 3 && railInfo.thumbWidth <= 6);
  const listBox = await list.boundingBox();
  const widthBefore = await page.evaluate(() => document.querySelector('#relay-chat-scroll').clientWidth);
  await shot('outline-idle');

  // 长按：浮出提问目录（右对齐 + 右侧短横线）
  const rb = await rail.boundingBox();
  const pressX = rb.x + rb.width - 4, pressY = rb.y + rb.height / 2;
  await page.mouse.move(pressX, pressY);
  await page.mouse.down();
  await page.waitForTimeout(320);
  await panel.waitFor({ state: 'visible' });
  const texts = await panel.locator('.chat-outline-item .chat-outline-text').allInnerTexts();
  assert.equal(texts.length, 4);
  for (let i = 1; i <= 4; i++) assert.match(texts[i - 1], new RegExp('第 ' + i + ' 个提问'));
  assert.equal(await panel.locator('.chat-outline-dash').count(), 4);
  // 面板悬浮覆盖，不挤压内容（列表宽度与位置不变）
  assert.equal(await page.evaluate(() => document.querySelector('#relay-chat-scroll').clientWidth), widthBefore);
  const listBox2 = await list.boundingBox();
  assert.deepEqual([Math.round(listBox2.x), Math.round(listBox2.width)], [Math.round(listBox.x), Math.round(listBox.width)]);
  assert.equal(await panel.evaluate(el => getComputedStyle(el).position), 'absolute');
  assert.equal(await panel.evaluate(el => getComputedStyle(el).textAlign === 'right' || [...el.querySelectorAll('.chat-outline-item')].every(b => getComputedStyle(b).justifyContent === 'flex-end')), true);
  await shot('outline-holding');

  // 长按进入滚轮式拖动：选中项固定在面板正中（初始对应当前阅读位置）
  const wheelState = () => panel.evaluate(el => {
    const pr = el.getBoundingClientRect();
    const act = el.querySelector('.chat-outline-item.is-active');
    const ar = act ? act.getBoundingClientRect() : null;
    return {
      wheel: el.classList.contains('is-wheel'),
      count: el.querySelectorAll('.chat-outline-item').length,
      activeCount: el.querySelectorAll('.chat-outline-item.is-active').length,
      activeText: act ? act.innerText : '',
      centerDiff: ar ? Math.round((ar.top + ar.bottom) / 2 - (pr.top + pr.bottom) / 2) : 999,
      scrollTop: el.scrollTop,
      maxScroll: el.scrollHeight - el.clientHeight
    };
  });
  const wheel0 = await wheelState();
  assert.equal(wheel0.wheel, true, 'long-press should open the wheel-style picker');
  assert.equal(wheel0.count, 4, 'wheel shows all prompts');
  assert.equal(wheel0.activeCount, 1);
  assert.match(wheel0.activeText, /第 4 个提问/);
  assert.ok(Math.abs(wheel0.centerDiff) <= 2, 'selected row should sit at panel center, diff=' + wheel0.centerDiff);
  await shot('outline-holding');

  // 长按进入目录后立即松手：目录保持打开、不跳转
  const beforeReleaseTop = await list.evaluate(el => el.scrollTop);
  await page.mouse.up();
  await page.waitForTimeout(220);
  assert.equal(await panel.isVisible(), true, '目录应在松手后保持打开');
  assert.equal((await wheelState()).wheel, true, '目录仍为滚轮式目录');
  assert.equal(await list.evaluate(el => el.scrollTop), beforeReleaseTop, '立即松手不应跳转聊天区');
  assert.equal(await panel.locator('.chat-outline-item.is-active').count(), 1);

  // 目录打开后：直接拖动列表跟手滚动，选中项固定在正中选中带
  const pb = await panel.boundingBox();
  const dragX = pb.x + 44, dragY = pb.y + pb.height / 2;
  await page.mouse.move(dragX, dragY);
  await page.mouse.down();
  await page.mouse.move(dragX, dragY + 38, { steps: 8 });
  await page.waitForTimeout(150);
  const wheel1 = await wheelState();
  assert.match(wheel1.activeText, /第 3 个提问/, 'dragging list by one row should select the previous prompt');
  assert.ok(wheel1.scrollTop < wheel0.scrollTop, 'list itself must scroll with the finger');
  assert.ok(Math.abs(wheel1.centerDiff) <= 19, 'selected item must stay inside the fixed center band, diff=' + wheel1.centerDiff);
  assert.equal(await panel.locator('.chat-outline-item[aria-selected="true"]').count(), 1);

  // 再往下拖一格到第 2 个，再拖回第 3 个，确认选中项始终居中不带偏
  await page.mouse.move(dragX, dragY + 76, { steps: 8 });
  await page.waitForTimeout(140);
  const wheel2 = await wheelState();
  assert.match(wheel2.activeText, /第 2 个提问/);
  assert.ok(Math.abs(wheel2.centerDiff) <= 19, 'selection stays at the fixed center band (row 2), diff=' + wheel2.centerDiff);
  await page.mouse.move(dragX, dragY + 38, { steps: 8 });
  await page.waitForTimeout(140);
  const wheel3 = await wheelState();
  assert.match(wheel3.activeText, /第 3 个提问/);
  assert.ok(Math.abs(wheel3.centerDiff) <= 19, 'selection stays at the fixed center band after dragging back, diff=' + wheel3.centerDiff);
  await page.mouse.up();
  await page.waitForTimeout(220);
  assert.equal(await panel.isVisible(), true, '拖动松手后目录仍应保持打开');
  assert.equal(await list.evaluate(el => el.scrollTop), beforeReleaseTop, '拖动目录不应滚动聊天区');
  await shot('outline-dragging');

  // 点击屏幕空白处关闭目录，不跳转
  await page.mouse.click(24, 420);
  await panel.waitFor({ state: 'hidden' });
  assert.equal(await list.evaluate(el => el.scrollTop), beforeReleaseTop, '点击空白处只关闭目录，不跳转');

  // 再次长按重新打开，滚动到第 3 个后点击该条目跳转
  await page.mouse.move(pressX, pressY);
  await page.mouse.down();
  await page.waitForTimeout(320);
  await panel.waitFor({ state: 'visible' });
  await page.mouse.up();
  await page.waitForTimeout(180);
  assert.equal(await panel.isVisible(), true, '再次长按应重新打开目录');
  const pb2 = await panel.boundingBox();
  const dragX2 = pb2.x + 44, dragY2 = pb2.y + pb2.height / 2;
  await page.mouse.move(dragX2, dragY2);
  await page.mouse.down();
  await page.mouse.move(dragX2, dragY2 + 38, { steps: 8 });
  await page.waitForTimeout(140);
  await page.mouse.up();
  await page.waitForTimeout(430);
  const picked = await wheelState();
  assert.match(picked.activeText, /第 3 个提问/);
  const beforeTop = await list.evaluate(el => el.scrollTop);
  await panel.locator('.chat-outline-item.is-active').click();
  await panel.waitFor({ state: 'hidden' });
  await page.waitForTimeout(900);
  const jump = await page.evaluate(() => {
    const l = document.querySelector('#relay-chat-scroll');
    const target = l.querySelector('[data-msg-id="u3"]');
    const lr = l.getBoundingClientRect(), tr = target.getBoundingClientRect();
    return { scrollTop: l.scrollTop, delta: Math.round(tr.top - lr.top), flashed: target.classList.contains('is-outline-flash') || true };
  });
  assert.ok(jump.scrollTop < beforeTop - 20, 'list should scroll upward to target');
  assert.ok(jump.delta >= -4 && jump.delta <= 48, 'target bubble should land near top of chat list, delta=' + jump.delta);
  await shot('outline-jumped');
  // 跳转后点击第 3 条消息不应残留高亮动画类（超时自动移除）
  await page.waitForTimeout(500);
  assert.equal(await page.locator('[data-msg-id="u3"]').evaluate(el => el.classList.contains('is-outline-flash')), false);

  // 短按细条：固定打开目录，点选条目也能定位
  await page.mouse.click(pressX, pressY);
  await panel.waitFor({ state: 'visible' });
  const firstRow = await panel.locator('.chat-outline-item').first().boundingBox();
  await page.mouse.click(firstRow.x + firstRow.width / 2, firstRow.y + firstRow.height / 2);
  await panel.waitFor({ state: 'hidden' });
  await page.waitForTimeout(900);
  const jumpFirst = await page.evaluate(() => {
    const l = document.querySelector('#relay-chat-scroll');
    const tr = l.querySelector('[data-msg-id="u1"]').getBoundingClientRect();
    return Math.round(tr.top - l.getBoundingClientRect().top);
  });
  assert.ok(jumpFirst >= -4 && jumpFirst <= 48, 'tap on first entry should jump to first prompt, delta=' + jumpFirst);

  // 只有 1 个提问时不显示小条（新建空会话）
  await page.evaluate(() => {
    const el = document.querySelector('#chat-more-btn'); el && el.click();
  });
  await page.locator('#chat-new-btn').click();
  await list.waitFor({ state: 'visible' });
  await page.waitForTimeout(200);
  assert.equal(await rail.isVisible(), false, 'rail hidden when there are fewer than 2 prompts');
  assert.deepEqual(errors, []);
  await context.close();
  console.log('PASS outline: 40% rail / long-press opens sticky wheel picker (release keeps open, list scrolls with drag, center fixed, blank tap closes, item tap jumps) / short-press list / no layout squeeze');
}

async function testBuiltinModel(browser) {
  // ---- A. 全新安装：默认站点已内置内置免费 API，打开对话即可发送 ----
  const { page, context, errors } = await openPage(browser, () => {
    if (localStorage.getItem('__seeded')) return;
    localStorage.setItem('__seeded', '1');
    localStorage.removeItem('frame_relay_v1');
  });
  const shot = async name => { await page.waitForTimeout(220); await page.screenshot({ path: path.join(out, name + '.png') }); };
  await page.locator('#home-chat-mini').click();
  await page.locator('#relay-chat-input').waitFor({ state: 'visible' });
  // 开箱即用：无需配置，模型按钮已是 glm-4-flash，欢迎语为可用状态
  assert.equal(await page.locator('#chat-model-btn').innerText(), 'glm-4-flash');
  assert.match(await page.locator('.chat-empty').innerText(), /你好，我是口袋智能体/);
  // 直接发送一条消息：请求应走内置智谱免费接口，带内置 Key 与 glm-4-flash，且不发送推理强度参数
  const captured = [];
  await page.route('https://open.bigmodel.cn/**', async route => {
    const req = route.request();
    captured.push({ url: req.url(), headers: req.headers(), body: req.postDataJSON() });
    return route.fulfill({
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
      body: 'data: ' + JSON.stringify({ choices: [{ delta: { content: '智谱测试回复' } }] }) + '\n\ndata: [DONE]\n\n'
    });
  });
  await page.locator('#relay-chat-input').fill('你好');
  await page.locator('#relay-send-btn').click();
  await page.waitForFunction(() => /智谱测试回复/.test(document.querySelector('.chat-bubble.is-ai .chat-msg-text')?.textContent || ''));
  // PR 版回复完成后会用同一接口后台生成话题短标题与追问建议（stream:false），主对话请求仍是唯一流式请求
  const mainChat = captured.filter(c => c.body.stream === true);
  assert.equal(mainChat.length, 1, 'only one streaming chat request for the user message');
  assert.equal(mainChat[0].url, 'https://open.bigmodel.cn/api/paas/v4/chat/completions');
  assert.match(mainChat[0].headers.authorization || '', /^Bearer \S{20,}$/, 'builtin Zhipu key should be embedded at build time');
  assert.equal(mainChat[0].body.model, 'glm-4-flash');
  assert.equal(mainChat[0].body.reasoning_effort, undefined, 'glm-4-flash default should not send reasoning_effort');
  assert.equal(typeof mainChat[0].body.temperature, 'number');
  await shot('builtin-zhipu-chat');
  // 进入对话设置（顶部更多菜单 → 对话设置）→ 站点列表显示「免费」标签
  await page.locator('#chat-more-btn').click();
  await page.locator('#chat-config-btn').click();
  const itemCard = page.locator('.station-item').first();
  await itemCard.waitFor({ state: 'visible' });
  const stationText = await itemCard.innerText();
  assert.match(stationText, /内置免费 API/);
  assert.match(stationText, /免费/);
  assert.match(stationText, /已配置/);
  assert.match(stationText, /glm-4-flash/);
  await page.screenshot({ path: path.join(out, 'builtin-zhipu-station.png') });

  // 编辑为自定义站点 API：自动转为用户自己的站点
  await itemCard.locator('[data-edit-station]').click();
  await page.locator('#cfg-st-url').waitFor({ state: 'visible' });
  assert.match(await page.locator('.station-builtin-tip').innerText(), /内置免费的智谱/);
  await page.locator('#cfg-st-name').fill('我的 DeepSeek');
  await page.locator('#cfg-st-url').fill('https://api.deepseek.com');
  await page.locator('#cfg-st-key').fill('sk-my-own-key');
  await page.locator('#cfg-st-model').fill('deepseek-chat');
  await page.locator('#cfg-save-btn').click();
  await page.locator('.station-item').first().waitFor({ state: 'visible' });
  const custom = await page.evaluate(() => JSON.parse(localStorage.getItem('frame_relay_v1')).stations[0]);
  assert.equal(custom.builtin, false);
  assert.equal(custom.name, '我的 DeepSeek');
  assert.equal(custom.baseUrl, 'https://api.deepseek.com');
  assert.equal(custom.activeModel, 'deepseek-chat');
  assert.equal(custom.apiKey, 'sk-my-own-key');
  assert.equal(await page.locator('.station-item.is-current .station-free').count(), 0);
  assert.match(await page.locator('.station-item.is-current').innerText(), /我的 DeepSeek/);
  // 刷新后不会被内置配置覆盖回去
  await page.reload();
  await page.locator('#splash').waitFor({ state: 'detached' });
  const after = await page.evaluate(() => JSON.parse(localStorage.getItem('frame_relay_v1')).stations[0]);
  assert.equal(after.builtin, false);
  assert.equal(after.baseUrl, 'https://api.deepseek.com');
  assert.equal(after.apiKey, 'sk-my-own-key');
  assert.deepEqual(errors, []);
  await context.close();

  // ---- B. 老版本空默认站点自动升级为内置智谱免费站点 ----
  const legacy = await openPage(browser, () => {
    if (localStorage.getItem('__seeded')) return;
    localStorage.setItem('__seeded', '1');
    const now = Date.now();
    localStorage.setItem('frame_relay_v1', JSON.stringify({
      activeStationId: 'old', subTab: 'chat', probeResults: {},
      stations: [{ id: 'old', name: '默认站点', baseUrl: '', apiKey: '', activeModel: '', models: [], probeModels: [], threads: [{ id: 't', source: 'chat', title: '旧会话', updated: now, messages: [] }] }]
    }));
  });
  await legacy.page.locator('#home-chat-mini').click();
  await legacy.page.locator('#relay-chat-input').waitFor({ state: 'visible' });
  const upgraded = await legacy.page.evaluate(() => JSON.parse(localStorage.getItem('frame_relay_v1')).stations[0]);
  assert.equal(upgraded.id, 'old');
  assert.equal(upgraded.builtin, true);
  assert.equal(upgraded.name, '内置免费 API');
  assert.equal(upgraded.baseUrl, 'https://open.bigmodel.cn/api/paas/v4');
  assert.equal(upgraded.activeModel, 'glm-4-flash');
  assert.ok((upgraded.apiKey || '').length > 20);
  assert.equal(await legacy.page.locator('#chat-model-btn').innerText(), 'glm-4-flash');
  assert.deepEqual(legacy.errors, []);
  await legacy.context.close();
  console.log('PASS builtin model: fresh install default Zhipu GLM-4-Flash free, editable to custom API, legacy empty station upgraded');
}

async function main() {
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    await testOutline(browser);
    await testBuiltinModel(browser);
  } finally {
    await browser.close();
  }
}
main().catch(err => { console.error(err); process.exit(1); });
