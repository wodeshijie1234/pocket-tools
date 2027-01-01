// v5.16.8 回归（PR #12 合并冒烟）：
// 1) ask_user 多问题追问弹窗：n/m 翻题、选候选项、自定义输入、一次提交，答复回传模型
// 2) 回复配图网格：连续两张独立行图片渲染为 .md-img-grid（2 列）
// 3) 个性化页说明收进 ? 弹窗，同时保留恢复默认入口
// 4) Agent 中心本地项目文件夹收起为前 3 个 + 更多弹窗列出全部
// 5) MCP 配置支持竖线鉴权请求头解析
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ui = path.resolve(__dirname, '../android/app/src/main/assets/public');
const sse = obj => 'data: ' + JSON.stringify(obj) + '\n\n';

async function main() {
  // 5) MCP 鉴权请求头解析（模块级单元测试）
  const { parseMcpServers } = await import('../android-ui/src/mcp-client.js');
  const parsed = parseMcpServers({ mcpServers: '企查查=https://agent.qcc.com/mcp/company/stream | Authorization=Bearer tok123 | X-Tenant=abc\n普通=https://m.example.com/mcp' });
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].name, '企查查');
  assert.equal(parsed[0].url, 'https://agent.qcc.com/mcp/company/stream');
  assert.deepEqual(parsed[0].headers, { Authorization: 'Bearer tok123', 'X-Tenant': 'abc' });
  assert.equal(parsed[1].name, '普通');
  assert.deepEqual(parsed[1].headers, {});
  console.log('MCP auth header parse passed.');

  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    page.setDefaultTimeout(10000);
    const errors = [], chatReqs = [];
    page.on('pageerror', e => { if (!/plugin is not implemented on web/.test(e.message)) errors.push(e.message); });
    await page.route('**/*', route => {
      const req = route.request();
      const u = new URL(req.url());
      if (u.hostname === 'fixture.invalid') {
        let body = {};
        try { body = req.postDataJSON() || {}; } catch { /* ignore */ }
        chatReqs.push(body);
        const msgs = body.messages || [];
        const toolMsgs = msgs.filter(m => m.role === 'tool');
        let events;
        if (!toolMsgs.length) {
          events = [
            { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_ask_1', type: 'function', function: { name: 'ask_user', arguments: JSON.stringify({ questions: [
              { question: '海报尺寸？', options: ['方形', 'A4 竖版'] },
              { question: '主色调？', options: ['冷色', '暖色'], placeholder: '输入颜色' }
            ] }) } }] }, finish_reason: null }] },
            { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }
          ];
        } else {
          const content = '已按你的答复完成。\n![图1](https://img.example.invalid/a.jpg)\n\n![图2](https://img.example.invalid/b.jpg)';
          events = [
            { choices: [{ delta: { content: content.slice(0, 8) }, finish_reason: null }] },
            { choices: [{ delta: { content: content.slice(8) }, finish_reason: null }] },
            { choices: [{ delta: {}, finish_reason: 'stop' }] }
          ];
        }
        return route.fulfill({ contentType: 'text/event-stream', body: events.map(sse).join('') + 'data: [DONE]\n\n' });
      }
      if (u.hostname === 'img.example.invalid') {
        const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
        return route.fulfill({ contentType: 'image/png', body: png });
      }
      const file = path.join(ui, u.pathname === '/' ? 'index.html' : u.pathname);
      if (u.origin !== 'https://localhost' || !file.startsWith(ui + path.sep) || !fs.existsSync(file)) return route.abort();
      return route.fulfill({ path: file });
    });
    await page.addInitScript(() => {
      const now = Date.now();
      localStorage.setItem('frame_relay_v1', JSON.stringify({
        activeStationId: 'a', subTab: 'chat', probeResults: {}, chatId: 't1',
        stations: [{
          id: 'a', name: '测试站', baseUrl: 'https://fixture.invalid/v1', apiKey: 'k', models: ['m1'], activeModel: 'm1', probeModels: [], systemPrompt: '', temperature: 0.7,
          threads: [{ id: 't1', source: 'chat', title: '合并冒烟', updated: now - 2000, contextStart: 0, messages: [] }]
        }]
      }));
      localStorage.setItem('pocket.projects.v1', JSON.stringify([
        { id: 'p1', name: '项目一', dir: '/sdcard/Proj1' },
        { id: 'p2', name: '项目二', dir: '/sdcard/Proj2' },
        { id: 'p3', name: '项目三', dir: '/sdcard/Proj3' },
        { id: 'p4', name: '项目四', dir: '/sdcard/Proj4' },
        { id: 'p5', name: '项目五', dir: '/sdcard/Proj5' }
      ]));
    });
    await page.goto('https://localhost');
    await page.locator('#splash').waitFor({ state: 'detached' });
    await page.locator('#home-chat-mini').click();

    // 1) ask_user 多问题单卡片
    await page.locator('#relay-chat-input').fill('做一张海报');
    await page.locator('#relay-send-btn').click();
    const pop = page.locator('.ask-pop');
    await pop.waitFor({ state: 'visible' });
    assert.match(await pop.innerText(), /有 2 个问题需要你确认/);
    assert.match(await pop.locator('.ask-pop-count').innerText(), /1 \/ 2/);
    await pop.locator('.ask-pop-opt', { hasText: '方形' }).click();
    await page.waitForFunction(() => /2 \/ 2/.test(document.querySelector('.ask-pop-count')?.textContent || ''));
    assert.match(await pop.locator('.ask-pop-q').innerText(), /主色调/);
    await pop.locator('.ask-pop-input').fill('水墨绿');
    await pop.locator('.ask-pop-ok').click();
    await pop.waitFor({ state: 'detached' });
    await page.waitForFunction(() => [...document.querySelectorAll('#relay-chat-scroll .is-ai')].some(x => x.textContent.includes('已按你的答复完成')), null, { timeout: 20000 });
    const toolMsg = chatReqs.flatMap(r => (r.messages || []).filter(m => m.role === 'tool')).find(m => String(m.content || '').includes('方形'));
    assert.ok(toolMsg, 'ask_user tool result with answers should be sent back to the model');
    assert.match(String(toolMsg.content), /水墨绿/);
    console.log('ask_user multi-question passed.');

    // 2) 回复配图网格
    await page.waitForFunction(() => document.querySelectorAll('#relay-chat-scroll .md-img-grid .md-img').length >= 2);
    const grid = await page.evaluate(() => {
      const g = document.querySelector('#relay-chat-scroll .md-img-grid');
      return { imgs: g?.querySelectorAll('.md-img').length || 0, cols: g ? getComputedStyle(g).gridTemplateColumns.split(' ').length : 0 };
    });
    assert.equal(grid.imgs, 2);
    assert.equal(grid.cols, 2);
    console.log('Reply image grid passed (2 images, 2 columns).');

    // 3) 个性化页：说明收进 ? 弹窗 + 恢复默认入口仍在
    await page.locator('[data-pocket=settings]').click();
    await page.locator('.sys-settings [data-q-tool="agent"]').click();
    await page.locator('.sys-agent [data-q-tool="personalize"]').click();
    await page.locator('#pers-persona').waitFor({ state: 'visible' });
    assert.ok(await page.locator('[data-sys-help^="pers"]').count() >= 7, 'personalize items should have ? help dots');
    assert.equal(await page.locator('.pers-card[data-pers-card] .pers-label small').count(), 0, 'inline descriptions should be removed');
    await page.locator('[data-sys-help="persPersona"]').click();
    const helpDlg = page.locator('.sys-help-dialog');
    await helpDlg.waitFor({ state: 'visible' });
    assert.match(await helpDlg.innerText(), /人设设定/);
    await helpDlg.locator('[data-help-close]').first().click();
    await helpDlg.waitFor({ state: 'detached' });
    await page.locator('[data-pers-restore]').waitFor({ state: 'attached' });
    console.log('Personalize help dots passed.');

    // 4) 项目文件夹收起为 3 个 + 更多弹窗
    await page.locator('#tool-back').click();
    await page.locator('.sys-agent').waitFor({ state: 'visible' });
    assert.equal(await page.locator('.sys-agent .agent-proj').count(), 3, 'only first 3 projects inline');
    const more = page.locator('.sys-agent [data-sys="agent-projects-more"]');
    await more.waitFor({ state: 'visible' });
    assert.match(await more.innerText(), /另有 2 个文件夹/);
    await more.click();
    const projDlg = page.locator('.agent-proj-dialog');
    await projDlg.waitFor({ state: 'visible' });
    assert.equal(await projDlg.locator('[data-agent-proj-row]').count(), 5);
    assert.match(await projDlg.locator('h3').innerText(), /本地项目文件夹（5）/);
    await projDlg.locator('[data-proj-close]').last().click();
    await projDlg.waitFor({ state: 'detached' });
    assert.deepEqual(errors, []);
    console.log('Project folders collapse + more dialog passed.');
  } finally {
    await browser.close();
  }
}
main().catch(e => { console.error(e); process.exit(1); });
