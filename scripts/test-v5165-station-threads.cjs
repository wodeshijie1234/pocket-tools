// v5.16.5 回归：不同模型供应商（站点）共用同一份话题记录
// 1) 旧版分散在各站点的话题启动时合并成一份（同 id 取消息更全的），落盘只在第一个站点存一份
// 2) 切换站点后当前话题和记录仍在；在新站点继续聊，切回旧站点和刷新后记录都还在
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
      if (u.hostname === 'fixture.invalid' || u.hostname === 'fixture2.invalid') return route.fulfill({ contentType: 'text/event-stream', body: reply('新站回复') });
      const file = path.join(ui, u.pathname === '/' ? 'index.html' : u.pathname);
      if (u.origin !== 'https://localhost' || !file.startsWith(ui + path.sep) || !fs.existsSync(file)) return route.abort();
      return route.fulfill({ path: file });
    });
    await page.addInitScript(() => {
      if (localStorage.getItem('__threadsTestSeeded')) return;
      localStorage.setItem('__threadsTestSeeded', '1');
      const now = Date.now();
      const msg = (id, role, content, ts) => ({ id, role, content, ts, ...(role === 'assistant' ? { model: 'm1', ok: true } : {}) });
      localStorage.setItem('frame_relay_v1', JSON.stringify({
        activeStationId: 'b', subTab: 'chat', probeResults: {}, chatId: 't2',
        stations: [
          {
            id: 'a', name: '供应商 A', baseUrl: 'https://fixture.invalid', apiKey: 'ka', models: ['m1'], activeModel: 'm1', probeModels: [], systemPrompt: '', temperature: 0.7,
            chatId: 't1',
            threads: [
              { id: 't1', source: 'chat', title: '旧会话 A', updated: now - 30000, contextStart: 0, messages: [msg('u1', 'user', '旧会话 A 的内容', now - 60000), msg('a1', 'assistant', 'A 的回复', now - 59000)] },
              { id: 't3', source: 'chat', title: '重复话题', updated: now - 20000, contextStart: 0, messages: [msg('u3', 'user', '只有一条', now - 20000)] }
            ]
          },
          {
            id: 'b', name: '供应商 B', baseUrl: 'https://fixture.invalid', apiKey: 'kb', models: ['m1'], activeModel: 'm1', probeModels: [], systemPrompt: '', temperature: 0.7,
            chatId: 't2',
            threads: [
              { id: 't2', source: 'chat', title: '旧会话 B', updated: now - 10000, contextStart: 0, messages: [msg('u2', 'user', '旧会话 B 的内容', now - 10000), msg('a2', 'assistant', 'B 的回复', now - 9000)] },
              { id: 't3', source: 'chat', title: '重复话题', updated: now - 15000, contextStart: 0, messages: [msg('u3', 'user', '只有一条', now - 20000), msg('a3', 'assistant', '更全的两条', now - 15000)] }
            ]
          }
        ]
      }));
    });
    await page.goto('https://localhost');
    await page.locator('#splash').waitFor({ state: 'detached' });

    // 1) 旧数据合并：两个站点的话题合并成一份，同 id 取更全的那份，只在第一个站点落盘
    const migrated = await page.evaluate(() => JSON.parse(localStorage.getItem('frame_relay_v1')));
    assert.equal(migrated.activeStationId, 'b');
    assert.equal(migrated.stations[0].chatId, 't2', 'active chat should follow current station chatId');
    assert.deepEqual(migrated.stations[0].threads.map(t => t.id).sort(), ['t1', 't2', 't3']);
    const dup = migrated.stations[0].threads.find(t => t.id === 't3');
    assert.equal(dup.messages.length, 2, 'duplicate thread should keep fuller copy');
    assert.equal(Object.prototype.hasOwnProperty.call(migrated.stations[1], 'threads'), false, 'second station should not duplicate threads on disk');
    assert.equal(Object.prototype.hasOwnProperty.call(migrated.stations[1], 'chatId'), false);
    console.log('Migration passed: per-station threads merged into one shared pool, stored once.');

    // 2) 打开对话：当前话题是供应商 B 的旧会话 B
    await page.locator('#home-chat-mini').click();
    await page.waitForFunction(() => document.querySelector('#relay-chat-scroll')?.textContent.includes('旧会话 B 的内容'));
    const modelBtn = page.locator('#chat-model-btn');
    const dialog = page.locator('#chat-model-dialog');

    async function switchStation(id) {
      if (!(await dialog.isVisible())) await modelBtn.click();
      await dialog.waitFor({ state: 'visible' });
      const trigger = dialog.locator('.chat-model-service .choice-trigger');
      await trigger.click();
      const picker = page.locator('dialog.choice-dialog').last();
      await picker.waitFor({ state: 'visible' });
      await picker.locator(`.choice-list [data-choice="${id}"]`).click();
      await page.waitForFunction((sid) => JSON.parse(localStorage.getItem('frame_relay_v1')).activeStationId === sid, id);
      const close = dialog.locator('[data-close-model]');
      if (await close.count()) await close.click().catch(() => {});
      await dialog.waitFor({ state: 'hidden' }).catch(() => {});
    }

    // 切到供应商 A：旧会话 B 仍然在，不会变成空白
    await switchStation('a');
    assert.match(await page.locator('#relay-chat-scroll').innerText(), /旧会话 B 的内容/);
    assert.match(await page.locator('#relay-chat-scroll').innerText(), /B 的回复/);

    // 在供应商 A 下继续聊
    await page.locator('#relay-chat-input').fill('切换后继续聊');
    await page.locator('#relay-send-btn').click();
    await page.waitForFunction(() => document.querySelector('#relay-chat-scroll')?.innerText.includes('新站回复'), null, { timeout: 20000 });

    // 切回供应商 B：刚才在 A 下的对话仍在
    await switchStation('b');
    const after = await page.locator('#relay-chat-scroll').innerText();
    assert.match(after, /旧会话 A 的内容|旧会话 B 的内容/);
    assert.match(after, /切换后继续聊/);
    assert.match(after, /新站回复/);

    // 刷新后依旧：两个站点共用同一话题记录
    await page.reload();
    await page.locator('#splash').waitFor({ state: 'detached' });
    await page.locator('#home-chat-mini').click();
    await page.waitForFunction(() => document.querySelector('#relay-chat-scroll')?.innerText.includes('切换后继续聊'));
    const persisted = await page.evaluate(() => JSON.parse(localStorage.getItem('frame_relay_v1')));
    assert.equal(Object.prototype.hasOwnProperty.call(persisted.stations[1], 'threads'), false, 'normalized storage after chat');
    const shared = persisted.stations[0].threads.find(t => t.id === 't2');
    assert.ok(shared.messages.some(m => m.content === '切换后继续聊'), 'new message persisted in shared pool');
    assert.ok(shared.messages.some(m => String(m.content || '').includes('新站回复')));

    // 3) 同步话题开关：开=共用同一份话题；关=每个供应商各自独立
    if (!(await dialog.isVisible())) await modelBtn.click();
    const syncSwitch = page.locator('#chat-thread-sync');
    await syncSwitch.waitFor({ state: 'visible' });
    assert.equal(await syncSwitch.getAttribute('aria-checked'), 'true', 'threads sync should default on');
    await syncSwitch.click();
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('frame_relay_v1')).threadsSync === false);
    await dialog.waitFor({ state: 'visible' });
    assert.equal(await page.locator('#chat-thread-sync').getAttribute('aria-checked'), 'false');
    await page.locator('#chat-model-dialog [data-close-model]').click();
    await dialog.waitFor({ state: 'hidden' }).catch(() => {});
    const split = await page.evaluate(() => JSON.parse(localStorage.getItem('frame_relay_v1')));
    assert.ok(split.stations[0].threads?.length && split.stations[1].threads?.length, 'each station should hold its own threads after turning sync off');
    assert.match(await page.locator('#relay-chat-scroll').innerText(), /切换后继续聊/, 'existing history remains visible after turning sync off');

    // 当前在供应商 B 下发消息，A 看不到；A 下发的消息 B 也看不到
    await page.locator('#relay-chat-input').fill('B独立消息');
    await page.locator('#relay-send-btn').click();
    await page.waitForFunction(() => [...document.querySelectorAll('#relay-chat-scroll .is-ai')].some(x => x.textContent.includes('新站回复') && x.textContent.includes('B独立消息') || x.textContent.includes('新站回复')), null, { timeout: 20000 });
    await page.waitForFunction(() => document.querySelector('#relay-chat-scroll')?.innerText.includes('B独立消息'));
    await switchStation('a');
    const inA = await page.locator('#relay-chat-scroll').innerText();
    assert.ok(inA.includes('切换后继续聊'), 'A should keep its own copy of pre-split history');
    assert.ok(!inA.includes('B独立消息'), 'A must not see messages sent under B when sync is off');
    await page.locator('#relay-chat-input').fill('A独立消息');
    await page.locator('#relay-send-btn').click();
    await page.waitForFunction(() => document.querySelector('#relay-chat-scroll')?.innerText.includes('A独立消息') && document.querySelector('#relay-chat-scroll')?.innerText.includes('新站回复'), null, { timeout: 20000 });
    await switchStation('b');
    const inB = await page.locator('#relay-chat-scroll').innerText();
    assert.ok(inB.includes('B独立消息'), 'B keeps its own messages');
    assert.ok(!inB.includes('A独立消息'), 'B must not see messages sent under A when sync is off');
    const sep = await page.evaluate(() => JSON.parse(localStorage.getItem('frame_relay_v1')));
    assert.equal(Object.prototype.hasOwnProperty.call(sep.stations[1], 'threads'), true, 'separate mode persists per-station threads');
    const bPool = sep.stations[1].threads, aPool = sep.stations[0].threads;
    assert.ok(JSON.stringify(bPool).includes('B独立消息') && !JSON.stringify(bPool).includes('A独立消息'));
    assert.ok(JSON.stringify(aPool).includes('A独立消息') && !JSON.stringify(aPool).includes('B独立消息'));

    // 再打开同步：两边的独立话题合并成一份共用话题
    if (!(await dialog.isVisible())) await modelBtn.click();
    await page.locator('#chat-thread-sync').click();
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('frame_relay_v1')).threadsSync === true);
    await page.locator('#chat-model-dialog [data-close-model]').click().catch(() => {});
    await dialog.waitFor({ state: 'hidden' }).catch(() => {});
    const merged = await page.evaluate(() => JSON.parse(localStorage.getItem('frame_relay_v1')));
    assert.equal(Object.prototype.hasOwnProperty.call(merged.stations[1], 'threads'), false, 'shared pool stored once again');
    const poolTxt = JSON.stringify(merged.stations[0].threads);
    assert.ok(poolTxt.includes('B独立消息') && poolTxt.includes('A独立消息'), 'enabling sync merges both providers threads');
    const mergedView = await page.locator('#relay-chat-scroll').innerText();
    assert.ok(mergedView.includes('B独立消息') && mergedView.includes('A独立消息'), 'merged threads visible right after enabling sync');
    await page.reload();
    await page.locator('#splash').waitFor({ state: 'detached' });
    await page.locator('#home-chat-mini').click();
    await page.waitForFunction(() => { const t = document.querySelector('#relay-chat-scroll')?.innerText || ''; return t.includes('B独立消息') && t.includes('A独立消息'); });
    await modelBtn.click();
    assert.equal(await page.locator('#chat-thread-sync').getAttribute('aria-checked'), 'true');
    await page.locator('#chat-model-dialog [data-close-model]').click();
    await dialog.waitFor({ state: 'hidden' }).catch(() => {});
    console.log('Sync toggle passed: off splits per provider, on merges shared pool, persisted across reload.');

    // 4) 编辑站点地址后话题记录仍保留（只重置上下文起点，不会丢历史）
    await modelBtn.click();
    await page.locator('#relay-custom-model-btn').click();
    await page.locator('[data-edit-station="b"]').waitFor({ state: 'visible' });
    await page.locator('[data-edit-station="b"]').click();
    await page.locator('#cfg-st-url').fill('https://fixture2.invalid/v1');
    await page.locator('#cfg-save-btn').click();
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('frame_relay_v1')).stations.some(s => s.id === 'b' && s.baseUrl === 'https://fixture2.invalid/v1'));
    await dialog.waitFor({ state: 'hidden' }).catch(() => {});
    await page.locator('[data-pocket="home"]').click();
    await page.locator('#home-chat-mini').click();
    await page.locator('#relay-chat-scroll').waitFor({ state: 'visible' });
    const afterEdit = await page.locator('#relay-chat-scroll').innerText();
    assert.match(afterEdit, /切换后继续聊/);
    assert.match(afterEdit, /B独立消息/);
    console.log('Station switch passed: threads persist across providers, new messages sync, reload keeps all.');

    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}
main().catch(e => { console.error(e); process.exit(1); });
