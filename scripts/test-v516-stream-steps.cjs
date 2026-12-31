// v5.16 回归：流式执行过程按步骤时间线实时呈现；完成后折叠全部过程，仅保留总结语与交付物
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ui = path.resolve(__dirname, '../android/app/src/main/assets/public');
const out = path.join(process.env.APP_AUDIT_DIR || path.resolve(__dirname, '../release/regression-v5.16'), 'screenshots');

const sse = obj => 'data: ' + JSON.stringify(obj) + '\n\n';
const delta = (d, finish = null) => sse({ choices: [{ delta: d, finish_reason: finish }] });

async function main() {
  fs.mkdirSync(out, { recursive: true });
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
      if (sessionStorage.getItem('fixture')) return;
      sessionStorage.setItem('fixture', '1');
      const now = Date.now();
      localStorage.setItem('frame_relay_v1', JSON.stringify({
        activeStationId: 'a',
        subTab: 'chat',
        probeResults: {},
        stations: [{
          id: 'a', name: '测试服务', baseUrl: 'https://fixture.invalid', apiKey: 'k',
          models: ['m1'], activeModel: 'm1', probeModels: [], systemPrompt: '', temperature: 0.7,
          chatId: 't1',
          threads: [{
            id: 't1', source: 'chat', title: '流式步骤测试', updated: now - 8000, contextStart: 0,
            messages: [
              { id: 'u1', role: 'user', content: '现在几点了？顺便说下今天的安排', ts: now - 9000 },
              {
                id: 'a1', role: 'assistant', model: 'm1', streaming: false, ok: true, ts: now - 8000,
                content: '现在是 **10:30**，今天有 1 项安排：项目周会。',
                reasoning: '先确认当前时间，再整理今天的日程安排。',
                toolLogs: [
                  { id: 'c1', name: 'get_current_time', state: 'done', ok: true, summary: '2026-01-01 10:30:00 星期四', thinkMs: 820, execMs: 4 },
                  { id: 'c2', name: 'manage_countdown', state: 'done', ok: true, summary: '读取到 1 条日程', thinkMs: 310, execMs: 12 }
                ],
                process: ['打开日历，按时间排序今天的日程'],
                toolCards: [
                  { kind: 'countdown', title: '📅 近期待办', items: [{ title: '项目周会', date: '2026-01-01 10:30', diffDays: 0 }] },
                  { kind: 'links', title: '🌐 相关来源', items: [{ title: '日程示例来源', url: 'https://example.invalid/a', subtitle: '测试链接' }] }
                ],
                totalMs: 3210, procMs: 2140
              }
            ]
          }]
        }]
      }));
      // 可手动推流的 SSE 通道：逐步 push，验证流式期间步骤时间线的增量呈现
      const origFetch = window.fetch.bind(window);
      window.__streams = [];
      window.fetch = (input, init) => {
        const url = typeof input === 'string' ? input : (input && input.url) || '';
        if (url.includes('fixture.invalid') && url.includes('/chat/completions')) {
          let ctrl;
          const enc = new TextEncoder();
          const stream = new ReadableStream({ start(c) { ctrl = c; } });
          window.__streams.push({
            push: s => ctrl.enqueue(enc.encode(s)),
            close: () => { try { ctrl.close(); } catch { /* ignore */ } }
          });
          return Promise.resolve(new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } }));
        }
        return origFetch(input, init);
      };
    });
    await page.goto('https://localhost');
    await page.locator('#splash').waitFor({ state: 'detached' });
    await page.locator('#home-chat-mini').click();
    const input = page.locator('#relay-chat-input');
    await input.waitFor({ state: 'visible' });
    const shot = async name => { await page.waitForTimeout(220); await page.screenshot({ path: path.join(out, name + '.png') }); };

    // ======== A. 已完成消息：过程默认折叠，仅保留总结语 + 交付物 ========
    const done = page.locator('#relay-chat-scroll [data-msg-id="a1"]');
    await done.waitFor({ state: 'visible' });
    assert.equal(await page.locator('.chat-reasoning').count(), 0, 'legacy chat-reasoning block should be gone');
    assert.equal(await done.locator('.chat-steps').count(), 0, 'finished message must not keep live timeline');
    const drawer = done.locator('details.chat-process');
    assert.equal(await drawer.count(), 1);
    assert.equal(await drawer.evaluate(el => el.open), false, 'process should be collapsed by default');
    const summary = await drawer.locator('summary').innerText();
    assert.match(summary, /过程 · 4 步已折叠/);
    assert.match(summary, /耗时 2\.14s/);
    // 总结语 & 交付物可见；交付物在正文之后
    assert.match(await done.locator('.chat-msg-text').innerText(), /10:30/);
    const card = done.locator('.chat-deliverables .chat-tool-card.is-countdown');
    await card.waitFor({ state: 'visible' });
    assert.match(await card.innerText(), /项目周会/);
    const order = await done.evaluate(el => {
      const text = el.querySelector('.chat-msg-text');
      const deliv = el.querySelector('.chat-deliverables');
      return Boolean(text.compareDocumentPosition(deliv) & Node.DOCUMENT_POSITION_FOLLOWING);
    });
    assert.equal(order, true, 'deliverables should come after the summary text');
    assert.equal(await drawer.locator('.chat-process-body').isVisible(), false, 'process body hidden while collapsed');
    await shot('stream-finished-collapsed');
    // 展开后才看到 思考 / 步骤 / 来源
    await drawer.locator('summary').click();
    assert.equal(await drawer.evaluate(el => el.open), true);
    const secTitles = await drawer.locator('.chat-process-sec-title').allInnerTexts();
    assert.deepEqual(secTitles, ['思考', '步骤']);
    assert.match(await drawer.locator('.chat-process-think').innerText(), /先确认当前时间/);
    assert.match(await drawer.locator('.chat-process-body').innerText(), /获取当前时间/);
    assert.match(await drawer.locator('.chat-process-body').innerText(), /打开日历/);
    assert.equal(await drawer.locator('.chat-tool-link-item').count(), 1);
    await shot('stream-finished-expanded');
    await drawer.locator('summary').click();

    // ======== B. 流式过程：推理 + 工具调用 + 二次回答 按步骤呈现 ========
    await input.fill('帮我看下现在几点');
    await page.locator('#relay-send-btn').click();
    await page.waitForFunction(() => window.__streams.length >= 1);
    const live = page.locator('#relay-chat-scroll > .chat-bubble').last();
    await live.locator('.chat-msg-text').waitFor({ state: 'visible' });

    // B1 第一段推理
    await page.evaluate(body => window.__streams[0].push(body), delta({ reasoning_content: '用户想知道现在几点，' }));
    await live.locator('.chat-steps').waitFor({ state: 'visible' });
    await page.waitForFunction(() => /现在几点/.test(document.querySelector('#relay-chat-scroll .chat-steps [data-step-think]')?.textContent || ''));
    assert.equal(await live.locator('.chat-steps').count(), 1);
    assert.equal(await live.locator('details.chat-process').count(), 0, 'must not collapse while streaming');
    let head = await live.locator('.chat-steps-head').innerText();
    assert.match(head, /执行过程 · 1 步/);
    assert.equal(await live.locator('.chat-step.is-think').count(), 1);
    assert.equal(await live.locator('.chat-step.is-think .chat-step-state').innerText(), '生成中…');
    assert.equal(await live.locator('.chat-step.is-think .chat-step-no').innerText(), '1');
    // 状态行带实时计时器：没有新 chunk 时也会继续走
    const telemetry = live.locator('.chat-telemetry');
    const t1 = await telemetry.innerText();
    assert.match(t1, /流式生成中… · 已用时 \d+\.\ds/);
    const secs = text => parseFloat((text.match(/已用时 (\d+\.\d)s/) || [])[1] || '0');
    await page.waitForTimeout(1200);
    const t2 = await telemetry.innerText();
    assert.ok(secs(t2) > secs(t1), `timer should keep ticking while idle: ${t1} -> ${t2}`);
    await shot('stream-live-think');

    // B2 推理增量：仍只有 1 个思考步骤，文本原地更新
    await page.evaluate(body => window.__streams[0].push(body), delta({ reasoning_content: '我调用时间工具确认一下。' }));
    await page.waitForFunction(() => /调用时间工具/.test(document.querySelector('#relay-chat-scroll .chat-steps [data-step-think]')?.textContent || ''));
    assert.equal(await live.locator('.chat-step').count(), 1);
    assert.match(await live.locator('[data-step-think]').innerText(), /用户想知道现在几点，我调用时间工具确认一下。/);

    // B3 工具调用（流式解析中）→ 完成后出现第 2 步
    await page.evaluate(body => window.__streams[0].push(body), delta({ tool_calls: [{ index: 0, id: 'call_time_1', type: 'function', function: { name: 'get_current_time', arguments: '{}' } }] }));
    await page.evaluate(body => window.__streams[0].push(body), delta({}, 'tool_calls'));
    await page.evaluate(body => window.__streams[0].push(body + 'data: [DONE]\n\n'), '');
    await page.waitForFunction(() => window.__streams.length >= 2, null, { timeout: 9000 });
    await live.locator('.chat-step.is-tool').waitFor({ state: 'visible' });
    const toolStep = live.locator('.chat-step.is-tool');
    assert.equal(await toolStep.locator('.chat-step-title b').innerText(), '获取当前时间');
    assert.equal(await live.locator('.chat-step.is-tool.is-ok').count(), 1, 'tool step should finish ok');
    assert.match(await toolStep.innerText(), /20\d\d-\d\d-\d\d/);
    assert.equal(await live.locator('.chat-steps-head').innerText().then(t => /执行过程 · 2 步/.test(t)), true);
    await shot('stream-live-tool-done');

    // B4 第二轮回答（仍流式）：步骤保留，总结语逐字出现
    await page.evaluate(body => window.__streams[1].push(body), delta({ content: '现在是 ' }));
    await page.waitForFunction(() => /现在是/.test(document.querySelector('#relay-chat-scroll > .chat-bubble:last-child .chat-msg-text')?.textContent || ''));
    assert.equal(await live.locator('.chat-steps').count(), 1, 'timeline must persist while streaming final answer');
    await page.evaluate(body => window.__streams[1].push(body), delta({ content: '下午好时间，记得 10:30 开周会。' }));
    await page.waitForFunction(() => /10:30/.test(document.querySelector('#relay-chat-scroll > .chat-bubble:last-child .chat-msg-text')?.textContent || ''));
    await shot('stream-live-answering');

    // B5 结束：整个过程折叠为一个 details，正文保留，流式时间线消失
    await page.evaluate(body => window.__streams[1].push(body), delta({}, 'stop'));
    await page.evaluate(() => { window.__streams[1].push('data: [DONE]\n\n'); window.__streams[1].close(); });
    await page.waitForFunction(() => !document.querySelector('#relay-chat-scroll > .chat-bubble:last-child .chat-steps'));
    const finalBubble = page.locator('#relay-chat-scroll > .chat-bubble').last();
    assert.equal(await finalBubble.locator('.chat-steps').count(), 0);
    const finalDrawer = finalBubble.locator('details.chat-process');
    assert.equal(await finalDrawer.count(), 1);
    assert.equal(await finalDrawer.evaluate(el => el.open), false, 'finished process must be collapsed');
    assert.match(await finalDrawer.locator('summary').innerText(), /过程 · 2 步已折叠/);
    assert.match(await finalBubble.locator('.chat-msg-text').innerText(), /下午好时间，记得 10:30 开周会。/);
    assert.equal(await checkClean(page), true);
    await shot('stream-final-collapsed');

    assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
    console.log('PASS: streaming steps timeline (think/tool incremental), collapsed process on finish, summary + deliverables kept');
  } finally {
    await browser.close();
  }
}

async function checkClean(page) {
  return page.evaluate(() => !document.querySelector('.chat-reasoning') && !document.querySelector('.chat-bubble:last-child .chat-steps') && !document.querySelector('.chat-bubble:last-child .chat-process[open]'));
}

main().catch(err => { console.error(err); process.exit(1); });
