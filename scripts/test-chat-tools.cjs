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
    page.on('pageerror', err => { if (/plugin is not implemented on web/.test(err.message)) return; errors.push(err.message); console.error(err); });
    page.setDefaultTimeout(15000);

    let reqCount = 0;
    const seenPayloads = [];

    await page.route('**/*', async route => {
      const u = new URL(route.request().url());
      if (u.origin === 'https://mock-relay.test') {
        reqCount++;
        const body = JSON.parse(route.request().postData() || '{}');
        if(body && body.stream!==false) seenPayloads.push(body); // 忽略完成后的短标题/追问建议后台请求
        if (reqCount === 1) {
          // Turn 1: stream standard OpenAI tool_calls delta for get_current_time + search_cinema
          const sse = [
            'data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_time_1', type: 'function', function: { name: 'get_current_time', arguments: '' } }] } }] }),
            'data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'get_current_time', arguments: '{}' } }] } }] }),
            'data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 1, id: 'call_cin_2', type: 'function', function: { name: 'search_cinema', arguments: '{"keyword":"斗罗"}' } }] }, finish_reason: 'tool_calls' }] }),
            'data: [DONE]\n'
          ].join('\n\n') + '\n';
          return route.fulfill({ status: 200, contentType: 'text/event-stream', body: sse });
        }
        // Turn 2: final streamed answer after receiving tool results
        const sse2 = [
          'data: ' + JSON.stringify({ choices: [{ delta: { content: '已为你查到当前时间与《斗罗大陆2》片源！' }, finish_reason: 'stop' }] }),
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
        activeStationId: 'st_test',
        subTab: 'chat',
        stations: [{
          id: 'st_test',
          name: '测试站',
          baseUrl: 'https://mock-relay.test',
          apiKey: 'sk-test-token',
          activeModel: 'gpt-6.3-astra',
          models: ['gpt-6.3-astra'],
          probeModels: [],
          systemPrompt: '测试助手',
          temperature: 0.7
        }],
        probeResults: {}
      }));
      window.__mockChatTool = async (name, args) => {
        window.__calledTools = window.__calledTools || [];
        window.__calledTools.push({ name, args });
        if (name === 'get_current_time') {
          return { ok: true, summary: '2026-12-28 10:10:00 星期一', result: { formatted: '2026-12-28 10:10:00 星期一' } };
        }
        if (name === 'search_cinema') {
          return {
            ok: true,
            summary: '口袋影院找到 2 部相关影片',
            result: { keyword: args.keyword, items: [{ vod_id: '101', name: '斗罗大陆2：绝世唐门', remarks: '更新至150集', score: '9.2' }] },
            card: { kind: 'cinema', keyword: args.keyword, items: [{ vod_id: '101', name: '斗罗大陆2：绝世唐门', remarks: '更新至150集', score: '9.2' }] }
          };
        }
        return { ok: true, summary: 'ok', result: { ok: true } };
      };
    });

    await page.goto('https://localhost/');
    await page.locator('#splash').waitFor({ state: 'detached' });
    await page.locator('#home-chat-mini').click();
    await page.locator('#chat-tools-btn').waitFor({ state: 'visible' });
    const toolsBtn = page.locator('#chat-tools-btn');
    assert.ok((await toolsBtn.getAttribute('aria-pressed')) === 'true' || (await toolsBtn.getAttribute('aria-haspopup')) === 'dialog');

    await page.locator('#relay-chat-input').fill('现在几点了？顺便帮我找斗罗大陆2');
    await page.locator('#relay-send-btn').click();

    await page.locator('.chat-tool-card.is-cinema').waitFor({ state: 'visible' });
    await page.waitForFunction(() => document.body.innerText.includes('已为你查到当前时间与《斗罗大陆2》片源'));

    const called = await page.evaluate(() => window.__calledTools);
    assert.equal(called.length, 2);
    assert.equal(called[0].name, 'get_current_time');
    assert.equal(called[1].name, 'search_cinema');
    assert.equal(seenPayloads.length, 2);
    assert.ok(Array.isArray(seenPayloads[0].tools) && seenPayloads[0].tools.length >= 10);
    assert.ok(seenPayloads[1].messages.some(m => m.role === 'tool' && m.tool_call_id === 'call_cin_2'));

    // 扳手按钮改为执行方式弹窗：保留全工具，新增前台执行/后台执行
    await page.locator('#chat-tools-btn').click();
    assert.equal(await page.locator('#chat-mode-dialog').isVisible(), true);
    assert.equal(await page.locator('#chat-mode-dialog [data-mode]').count(), 3);
    await page.locator('#chat-mode-dialog [data-mode=bg]').click();
    assert.equal(await page.evaluate(() => localStorage.getItem('pocket.chat.exec_mode.v1')), 'bg');
    await page.locator('#chat-tools-btn').click();
    await page.locator('#chat-mode-dialog [data-mode=all]').click();
    assert.equal(await page.evaluate(() => localStorage.getItem('pocket.chat.exec_mode.v1')), 'all');
    assert.equal(errors.length, 0);
    console.log('Full chat tool-calling chain (10 tools, SSE tool_calls, visual cinema card, toggle) passed!');
  } finally {
    await browser.close();
  }
}

main().catch(err => { console.error(err); process.exit(1); });
