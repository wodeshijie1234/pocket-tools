// v5.16.5 回归：
// 1) 输入框提示语：+添加文件或设置项目路径，@带上其他会话，/加载技能
// 2) 附件单文件上限 200MB（本地读取，不再被 8MB 拦截）
// 3) edit_image 图片编辑工具：基于最近一张生成图调用 /v1/images/edits（multipart），结果渲染成图卡
// 4) 流式执行过程折叠标题：吸顶常驻、可点击折叠/展开
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ui = path.resolve(__dirname, '../android/app/src/main/assets/public');
const TINY = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const sse = obj => 'data: ' + JSON.stringify(obj) + '\n\n';
const streamEnd = 'data: [DONE]\n\n';

async function main() {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    page.setDefaultTimeout(9000);
    const errors = [], chatReqs = [], editReqs = [];
    page.on('pageerror', e => { if (!/plugin is not implemented on web/.test(e.message)) errors.push(e.message); });
    await page.route('**/*', route => {
      const req = route.request();
      const u = new URL(req.url());
      if (u.hostname === 'fixture.invalid') {
        if (u.pathname.endsWith('/images/edits')) {
          editReqs.push({ headers: req.headers(), body: req.postDataBuffer() || Buffer.alloc(0) });
          return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data: [{ b64_json: TINY }] }) });
        }
        if (u.pathname.endsWith('/chat/completions')) {
          let body = {};
          try { body = req.postDataJSON(); } catch { /* ignore */ }
          chatReqs.push(body);
          const msgs = body.messages || [];
          let lastUserIdx = -1;
          for (let i = msgs.length - 1; i >= 0; i--) if (msgs[i].role === 'user') { lastUserIdx = i; break; }
          const raw = lastUserIdx >= 0 ? msgs[lastUserIdx].content : '';
          const lastUser = typeof raw === 'string' ? raw : (Array.isArray(raw) ? raw.map(x => x.text || '').join(' ') : '');
          const toolAfter = msgs.slice(lastUserIdx + 1).filter(m => m.role === 'tool').length;
          let resp;
          if (/编辑图片/.test(lastUser)) {
            if (!toolAfter) {
              resp = sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_edit_1', type: 'function', function: { name: 'edit_image', arguments: JSON.stringify({ prompt: '保留原图人物和场景，在画面右后方增加一群穿奇装异服的杀马特青年' }) } }] }, finish_reason: null }] })
                + sse({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }) + streamEnd;
            } else {
              resp = sse({ choices: [{ delta: { content: '已按你的要求编辑原图' }, finish_reason: null }] })
                + sse({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + streamEnd;
            }
          } else {
            resp = sse({ choices: [{ delta: { content: '收到' }, finish_reason: null }] })
              + sse({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + streamEnd;
          }
          return route.fulfill({ contentType: 'text/event-stream', body: resp });
        }
        return route.abort();
      }
      const file = path.join(ui, u.pathname === '/' ? 'index.html' : u.pathname);
      if (u.origin !== 'https://localhost' || !file.startsWith(ui + path.sep) || !fs.existsSync(file)) return route.abort();
      return route.fulfill({ path: file });
    });
    await page.addInitScript(({ tiny }) => {
      const now = Date.now();
      localStorage.setItem('frame_relay_v1', JSON.stringify({
        activeStationId: 'a', subTab: 'chat', probeResults: {}, chatId: 't1',
        stations: [{
          id: 'a', name: '测试站', baseUrl: 'https://fixture.invalid/v1', apiKey: 'k', models: ['m1'], activeModel: 'm1', probeModels: [], systemPrompt: '', temperature: 0.7,
          devToolsEnabled: false,
          imageGenEnabled: true, imageGenUrl: 'https://fixture.invalid/v1', imageGenKey: 'imgkey', imageGenModel: 'gpt-image-test',
          threads: [{
            id: 't1', source: 'chat', title: '改图测试', updated: now - 5000, contextStart: 0,
            messages: [
              { id: 'u1', role: 'user', content: '生成一张中国80年代的农村真实感照片', ts: now - 9000 },
              { id: 'a1', role: 'assistant', model: 'm1', ok: true, ts: now - 8000, content: '图已生成，图片展示在对话卡片里。', toolCards: [{ kind: 'image', prompt: '1980年代中国农村', dataUrl: 'data:image/png;base64,' + tiny }] }
            ]
          }]
        }]
      }));
    }, { tiny: TINY });
    await page.goto('https://localhost');
    await page.locator('#splash').waitFor({ state: 'detached' });
    await page.locator('#home-chat-mini').click();
    await page.locator('#relay-chat-input').waitFor({ state: 'visible' });

    // 1) placeholder
    assert.equal(await page.locator('#relay-chat-input').getAttribute('placeholder'), '+添加文件或设置项目路径，@带上其他会话，/加载技能');

    // 2) 9MB PDF 不再被 8MB 拦截（本地读取）
    await page.locator('#chat-files').setInputFiles({ name: 'big.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(9 * 1024 * 1024, 65) });
    await page.waitForFunction(() => document.querySelector('#chat-tray')?.textContent.includes('big.pdf'), null, { timeout: 30000 });
    const trayText = await page.locator('#chat-tray').innerText();
    assert.match(trayText, /9\.0 MB/);
    await page.locator('#chat-tray [data-remove-file]').click();
    console.log('Placeholder & 200MB attachment limit passed.');

    // 3) edit_image：默认取上一条生成图，multipart 调用 /v1/images/edits
    await page.locator('#relay-chat-input').fill('编辑图片：保留原图其他元素，后面来一群杀马特');
    await page.locator('#relay-send-btn').click();
    await page.waitForFunction(() => [...document.querySelectorAll('#relay-chat-scroll .is-ai')].some(x => x.textContent.includes('已按你的要求编辑原图')), null, { timeout: 20000 });
    assert.equal(editReqs.length, 1, 'image edits endpoint should be called once');
    const edited = editReqs[0];
    assert.match(String(edited.headers['authorization'] || ''), /Bearer imgkey/);
    const bodyText = edited.body.toString('utf8');
    assert.match(bodyText, /name="prompt"/);
    assert.match(bodyText, /杀马特/);
    assert.match(bodyText, /name="model"/);
    assert.match(bodyText, /gpt-image-test/);
    assert.match(bodyText, /filename="[^"]+\.png"/);
    assert.ok(edited.body.includes(Buffer.from([0x89, 0x50, 0x4e, 0x47])), 'source image bytes should be attached as the PNG file');
    const firstReq = chatReqs.find(r => r.messages?.[0]?.role === 'system');
    assert.ok(firstReq, 'main chat request captured');
    assert.ok((firstReq.tools || []).some(t => t.function?.name === 'edit_image'), 'edit_image should be in tools without dev tools');
    assert.match(String(firstReq.messages[0].content), /edit_image/);
    const hasNewCard = await page.evaluate(() => {
      const all = [...document.querySelectorAll('#relay-chat-scroll .is-ai')];
      const last = all[all.length - 1];
      return Boolean(last && last.querySelector('.chat-tool-card.is-image img'));
    });
    assert.equal(hasNewCard, true, 'edited image should render as an image card');
    console.log('edit_image passed: uses last generated image, multipart to /v1/images/edits, renders card.');

    // 4) 流式执行过程折叠标题：吸顶 + 可点击折叠/展开
    const layout = await page.evaluate(() => {
      const list = document.querySelector('#relay-chat-scroll');
      const box = document.createElement('div');
      box.className = 'chat-steps';
      box.dataset.stepsMsg = 'm_injected';
      box.innerHTML = '<button type="button" class="chat-steps-head" aria-expanded="true"><span>执行过程 · 20 步</span><small>正在读取网页正文…</small></button>' + Array.from({ length: 20 }, (_, i) => `<div class="chat-step is-tool is-ok"><span class="chat-step-rail"><i class="chat-step-dot"></i></span><div class="chat-step-body"><div class="chat-step-title"><span class="chat-step-no">${i + 1}</span><b>读取网页正文</b><span class="chat-step-state">完成</span></div><div class="chat-step-desc">已读取第 ${i + 1} 页内容</div></div></div>`).join('');
      list.appendChild(box);
      box.scrollTop = box.scrollHeight;
      const head = box.querySelector('.chat-steps-head');
      const br = box.getBoundingClientRect(), hr = head.getBoundingClientRect();
      return { pos: getComputedStyle(head).position, stuckTop: Math.round(hr.top - br.top), scrollable: box.scrollHeight > box.clientHeight, overflowed: box.scrollTop > 0, headText: head.innerText };
    });
    assert.equal(layout.pos, 'sticky');
    assert.ok(layout.scrollable && layout.overflowed, '20 steps should overflow the live steps box');
    assert.ok(layout.stuckTop >= 0 && layout.stuckTop <= 4, 'sticky header should remain at top when scrolled: ' + layout.stuckTop);
    assert.match(layout.headText, /执行过程 · 20 步/);
    await page.locator('.chat-steps[data-steps-msg="m_injected"] .chat-steps-head').click();
    const collapsed = await page.evaluate(() => {
      const box = document.querySelector('.chat-steps[data-steps-msg="m_injected"]');
      return { cls: box.classList.contains('is-collapsed'), display: getComputedStyle(box.querySelector('.chat-step')).display, expanded: box.querySelector('.chat-steps-head').getAttribute('aria-expanded'), height: Math.round(box.getBoundingClientRect().height) };
    });
    assert.equal(collapsed.cls, true);
    assert.equal(collapsed.display, 'none');
    assert.equal(collapsed.expanded, 'false');
    assert.ok(collapsed.height < 90, 'collapsed timeline should keep only the title bar: ' + collapsed.height);
    await page.locator('.chat-steps[data-steps-msg="m_injected"] .chat-steps-head').click();
    const reopened = await page.evaluate(() => {
      const box = document.querySelector('.chat-steps[data-steps-msg="m_injected"]');
      return { cls: box.classList.contains('is-collapsed'), display: getComputedStyle(box.querySelector('.chat-step')).display };
    });
    assert.equal(reopened.cls, false);
    assert.notEqual(reopened.display, 'none');
    assert.deepEqual(errors, []);
    console.log('Live steps header passed: sticky title stays visible, click collapses/expands.');
  } finally {
    await browser.close();
  }
}
main().catch(e => { console.error(e); process.exit(1); });
