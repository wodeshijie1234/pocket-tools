// v5.16.4 回归：个性化随包预置默认的「人设设定」与「给助手的指令」（称呼留空）
// 1) 新装/旧版空白记录自动带默认内容，并注入对话系统提示
// 2) 用户清空或自定义后保留用户内容，不再被默认值覆盖
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ui = path.resolve(__dirname, '../android/app/src/main/assets/public');

const sseText = 'data: ' + JSON.stringify({ choices: [{ delta: { content: '收到' }, finish_reason: null }] }) + '\n\n'
  + 'data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n';

async function main() {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    page.setDefaultTimeout(9000);
    const errors = [], payloads = [];
    page.on('pageerror', e => { if (!/plugin is not implemented on web/.test(e.message)) errors.push(e.message); });
    await page.route('**/*', route => {
      const u = new URL(route.request().url());
      if (u.hostname === 'fixture.invalid') {
        try { payloads.push(route.request().postDataJSON()); } catch { /* ignore */ }
        return route.fulfill({ contentType: 'text/event-stream', body: sseText });
      }
      const file = path.join(ui, u.pathname === '/' ? 'index.html' : u.pathname);
      if (u.origin !== 'https://localhost' || !file.startsWith(ui + path.sep) || !fs.existsSync(file)) return route.abort();
      return route.fulfill({ path: file });
    });
    await page.addInitScript(() => {
      localStorage.setItem('frame_relay_v1', JSON.stringify({
        activeStationId: 'a', subTab: 'chat', probeResults: {}, chatId: 't1',
        stations: [{ id: 'a', name: '测试服务', baseUrl: 'https://fixture.invalid', apiKey: 'k', models: ['m1'], activeModel: 'm1', probeModels: [], systemPrompt: '', temperature: 0.7,
          threads: [{ id: 't1', source: 'chat', title: '测试', updated: Date.now(), contextStart: 0, messages: [] }] }]
      }));
    });
    await page.goto('https://localhost');
    await page.locator('#splash').waitFor({ state: 'detached' });

    // 1) 默认内容注入系统提示
    await page.locator('#home-chat-mini').click();
    await page.locator('#relay-chat-input').fill('你好');
    await page.locator('#relay-send-btn').click();
    await page.waitForFunction(() => document.querySelector('.is-ai .chat-msg-text')?.textContent.includes('收到'));
    const sys = payloads.find(p => (p.messages || [])[0]?.role === 'system')?.messages?.[0]?.content || '';
    assert.match(sys, /人设设定[\s\S]*随身智能体/, 'default persona should be injected into system prompt');
    assert.match(sys, /给助手的长期指令[\s\S]*不要只给步骤让用户自己操作/, 'default instructions should be injected into system prompt');

    // 2) 个性化页显示默认内容，称呼保持空白
    const openPers = async () => {
      await page.locator('[data-pocket="settings"]').click();
      await page.locator('.sys-settings [data-q-tool="agent"]').click();
      await page.locator('[data-q-tool="personalize"]').click();
      await page.locator('#pers-persona').waitFor({ state: 'visible' });
    };
    await openPers();
    const persona = await page.locator('#pers-persona').inputValue();
    const instructions = await page.locator('#pers-instructions').inputValue();
    assert.match(persona, /长在安卓手机上的随身智能体/);
    assert.match(instructions, /先给结论/);
    assert.equal(await page.locator('#pers-user-name').inputValue(), '', 'user name must stay empty');
    assert.equal(await page.locator('#pers-assistant-name').inputValue(), '', 'assistant name must stay empty');
    assert.equal(await page.evaluate(() => localStorage.getItem('pocket.personalize.v1')), null, 'defaults should not be forced into storage');
    console.log('Defaults passed: persona & instructions prefilled, names blank, injected into prompt.');

    // 3) 清空指令后保存，重载仍是空（不被默认值回填）
    await page.locator('[data-pers-edit="instructions"]').click();
    await page.locator('#pers-instructions').fill('');
    await page.locator('[data-pers-save="instructions"]').click();
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('pocket.personalize.v1')));
    assert.equal(saved.v, 2);
    assert.equal(saved.instructions, '');
    await page.reload();
    await page.locator('#splash').waitFor({ state: 'detached' });
    await openPers();
    assert.equal(await page.locator('#pers-instructions').inputValue(), '', 'cleared instructions must stay empty after reload');
    assert.match(await page.locator('#pers-persona').inputValue(), /长在安卓手机上的随身智能体/);

    // 4) 自定义称呼与内容后保留用户值
    await page.locator('#pers-user-name').fill('小明');
    await page.locator('#pers-user-name').press('Tab');
    await page.locator('[data-pers-edit="persona"]').click();
    await page.locator('#pers-persona').fill('自定义人设');
    await page.locator('[data-pers-save="persona"]').click();
    await page.reload();
    await page.locator('#splash').waitFor({ state: 'detached' });
    await openPers();
    assert.equal(await page.locator('#pers-user-name').inputValue(), '小明');
    assert.equal(await page.locator('#pers-persona').inputValue(), '自定义人设');
    assert.equal(await page.locator('#pers-instructions').inputValue(), '');

    // 5) 旧版空白记录（无 v）自动补默认；旧版已自定义的保留
    await page.evaluate(() => localStorage.setItem('pocket.personalize.v1', JSON.stringify({ userName: '', assistantName: '', replyStyle: 'default', instructions: '', persona: '' })));
    await page.reload();
    await page.locator('#splash').waitFor({ state: 'detached' });
    await openPers();
    assert.match(await page.locator('#pers-instructions').inputValue(), /先给结论/);
    assert.match(await page.locator('#pers-persona').inputValue(), /长在安卓手机上的随身智能体/);
    await page.evaluate(() => localStorage.setItem('pocket.personalize.v1', JSON.stringify({ userName: '', assistantName: '', replyStyle: 'default', instructions: '我自己的指令', persona: '' })));
    await page.reload();
    await page.locator('#splash').waitFor({ state: 'detached' });
    await openPers();
    assert.equal(await page.locator('#pers-instructions').inputValue(), '我自己的指令');
    assert.match(await page.locator('#pers-persona').inputValue(), /长在安卓手机上的随身智能体/);

    // 6) 恢复默认：先弹确认框，取消不覆盖；确认后覆盖回默认内容，称呼与回复风格不变
    await page.evaluate(() => localStorage.setItem('pocket.personalize.v1', JSON.stringify({ v: 2, userName: '小明', assistantName: '', replyStyle: 'concise', instructions: '我自己的指令', persona: '我自己的人设' })));
    await page.reload();
    await page.locator('#splash').waitFor({ state: 'detached' });
    await openPers();
    const restoreBtn = page.locator('[data-pers-restore]');
    await restoreBtn.click();
    const dialog = page.locator('.action-dialog[open]');
    await dialog.waitFor({ state: 'visible' });
    assert.match(await dialog.innerText(), /恢复默认个性化内容/);
    await dialog.locator('[data-dismiss]').click();
    await dialog.waitFor({ state: 'detached' });
    assert.equal(await page.locator('#pers-persona').inputValue(), '我自己的人设', 'cancel must not overwrite');
    await restoreBtn.click();
    await dialog.waitFor({ state: 'visible' });
    await dialog.locator('[data-accept]').click();
    await page.waitForFunction(() => document.querySelector('#pers-persona')?.value.includes('长在安卓手机上的随身智能体'));
    assert.match(await page.locator('#pers-instructions').inputValue(), /先给结论/);
    assert.equal(await page.locator('#pers-user-name').inputValue(), '小明');
    const restored = await page.evaluate(() => JSON.parse(localStorage.getItem('pocket.personalize.v1')));
    assert.equal(restored.replyStyle, 'concise');
    assert.equal(restored.userName, '小明');
    assert.match(restored.persona, /长在安卓手机上的随身智能体/);
    assert.deepEqual(errors, []);
    console.log('Persistence passed: cleared stays empty, custom kept, legacy blank upgraded, restore defaults confirm/cancel works.');
  } finally {
    await browser.close();
  }
}
main().catch(e => { console.error(e); process.exit(1); });
