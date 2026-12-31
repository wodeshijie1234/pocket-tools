// v5.16 回归：默认站点「内置免费 API」→ 新建自己的站点 → 在智能体对话里切换站点与模型
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ui = path.resolve(__dirname, '../android/app/src/main/assets/public');
const out = path.join(process.env.APP_AUDIT_DIR || path.resolve(__dirname, '../release/regression-v5.16'), 'screenshots');

async function main() {
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    page.setDefaultTimeout(9000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', route => {
      const u = new URL(route.request().url());
      const file = path.join(ui, u.pathname === '/' ? 'index.html' : u.pathname);
      if (u.origin !== 'https://localhost' || !file.startsWith(ui + path.sep) || !fs.existsSync(file)) return route.abort();
      return route.fulfill({ path: file });
    });
    await page.addInitScript(() => {
      if (localStorage.getItem('__seeded')) return;
      localStorage.setItem('__seeded', '1');
      localStorage.setItem('frame_relay_v1', JSON.stringify({
        activeStationId: 'a', subTab: 'chat', probeResults: {}, chatId: 't1',
        stations: [
          {
            id: 'a', name: '内置免费 API', builtin: true, baseUrl: 'https://open.bigmodel.cn/api/paas/v4', apiKey: 'k'.repeat(32),
            models: ['glm-4-flash'], activeModel: 'glm-4-flash', probeModels: [], systemPrompt: '', temperature: 0.7,
            threads: [{ id: 't1', source: 'chat', title: '新会话', updated: Date.now(), contextStart: 0, messages: [] }]
          },
          {
            id: 'b', name: '我的 DeepSeek', baseUrl: 'https://api.deepseek.com', apiKey: 'sk-deepseek',
            models: ['deepseek-chat', 'deepseek-reasoner'], activeModel: 'deepseek-chat', probeModels: [], systemPrompt: '', temperature: 0.7,
            threads: []
          }
        ]
      }));
    });
    await page.goto('https://localhost');
    await page.locator('#splash').waitFor({ state: 'detached' });
    await page.locator('#home-chat-mini').click();
    const modelBtn = page.locator('#chat-model-btn');
    const dialog = page.locator('#chat-model-dialog');
    const stationTrigger = dialog.locator('.chat-model-service .choice-trigger');
    const shot = async name => { await page.waitForTimeout(220); await page.screenshot({ path: path.join(out, name + '.png') }); };
    async function pickStation(id) {
      await stationTrigger.click();
      const picker = page.locator('dialog.choice-dialog').last();
      await picker.waitFor({ state: 'visible' });
      await picker.locator(`.choice-list [data-choice="${id}"]`).click();
    }

    // 1. 默认站点是「内置免费 API」，模型 glm-4-flash
    assert.equal((await modelBtn.innerText()).trim(), 'glm-4-flash');
    await modelBtn.click();
    await dialog.waitFor({ state: 'visible' });
    // 弹窗顶部「当前服务」可选站点（select 被通用选择器换成 trigger 按钮，原生 select 仍保存值）
    assert.equal((await stationTrigger.innerText()).trim(), '内置免费 API');
    const opts = await page.locator('#relay-quick-station option').allInnerTexts();
    assert.deepEqual(opts, ['内置免费 API', '我的 DeepSeek']);
    assert.equal(await page.locator('#relay-quick-station').inputValue(), 'a');
    assert.ok((await dialog.locator('.chat-model-list [data-choice]').allInnerTexts()).some(t => t.includes('glm-4-flash')));
    await shot('station-picker-default');

    // 2. 弹窗内切换站点：选完站点点选后自动回到模型选择，列表换成该站点的模型
    await pickStation('b');
    await page.waitForFunction(() => {
      const d = document.querySelector('#chat-model-dialog');
      return d && d.open && document.querySelector('#chat-model-btn span')?.textContent === 'deepseek-chat';
    });
    assert.equal((await page.locator('#chat-model-dialog .chat-model-service .choice-trigger').innerText()).trim(), '我的 DeepSeek');
    const choices = await page.locator('#chat-model-dialog .chat-model-list [data-choice]').allInnerTexts();
    assert.ok(choices.some(t => t.includes('deepseek-chat')) && choices.some(t => t.includes('deepseek-reasoner')), 'models: ' + choices.join(','));
    let st = await page.evaluate(() => JSON.parse(localStorage.getItem('frame_relay_v1')));
    assert.equal(st.activeStationId, 'b');
    await shot('station-picker-switched');

    // 3. 在新站点下选另一个模型
    await page.locator('#chat-model-dialog .chat-model-list [data-choice]', { hasText: 'deepseek-reasoner' }).click();
    await page.locator('#chat-model-dialog').waitFor({ state: 'hidden' });
    assert.equal((await modelBtn.innerText()).trim(), 'deepseek-reasoner');
    st = await page.evaluate(() => JSON.parse(localStorage.getItem('frame_relay_v1')));
    assert.equal(st.stations.find(s => s.id === 'b').activeModel, 'deepseek-reasoner');

    // 4. 新建自己的站点：对话设置 → 新建站点
    await modelBtn.click();
    await page.locator('#relay-custom-model-btn').click();
    await page.locator('#relay-new-station').waitFor({ state: 'visible' });
    await page.locator('#relay-new-station').click();
    await page.locator('#cfg-st-name').fill('我的通义');
    await page.locator('#cfg-st-url').fill('https://dashscope.aliyuncs.com/compatible-mode/v1');
    await page.locator('#cfg-st-key').fill('sk-tongyi-key');
    await page.locator('#cfg-st-model').fill('qwen-plus');
    await page.locator('#cfg-save-btn').click();
    await page.waitForFunction(() => {
      const s = JSON.parse(localStorage.getItem('frame_relay_v1') || '{}');
      return s.stations.some(x => x && x.name === '我的通义');
    });
    st = await page.evaluate(() => JSON.parse(localStorage.getItem('frame_relay_v1')));
    const created = st.stations.find(x => x.name === '我的通义');
    assert.equal(created.baseUrl, 'https://dashscope.aliyuncs.com/compatible-mode/v1');
    assert.equal(created.activeModel, 'qwen-plus');
    assert.equal(st.activeStationId, created.id);

    // 5. 刷新回到对话：新站点生效，且对话页可切回内置免费 API
    await page.reload();
    await page.locator('#splash').waitFor({ state: 'detached' });
    await page.locator('#home-chat-mini').click();
    assert.equal((await modelBtn.innerText()).trim(), 'qwen-plus');
    await modelBtn.click();
    await page.locator('#chat-model-dialog').waitFor({ state: 'visible' });
    const names = await page.locator('#relay-quick-station option').allInnerTexts();
    assert.deepEqual(names, ['内置免费 API', '我的 DeepSeek', '我的通义']);
    const trigger2 = page.locator('#chat-model-dialog .chat-model-service .choice-trigger');
    await trigger2.click();
    const picker2 = page.locator('dialog.choice-dialog').last();
    await picker2.waitFor({ state: 'visible' });
    await picker2.locator('.choice-list [data-choice="a"]').click();
    await page.waitForFunction(() => document.querySelector('#chat-model-btn span')?.textContent === 'glm-4-flash');
    const list = await page.locator('#chat-model-dialog .chat-model-list [data-choice]').allInnerTexts();
    assert.ok(list.some(t => t.includes('glm-4-flash')));
    await page.locator('#chat-model-dialog [data-close-model]').click();

    // 6. 站点列表：默认站点没有删除按钮，从第二个站点开始才有删除按钮
    await modelBtn.click();
    await page.locator('#relay-custom-model-btn').click();
    await page.locator(`[data-edit-station="a"]`).waitFor({ state: 'visible' });
    const itemA = page.locator('.station-item', { has: page.locator('[data-edit-station="a"]') });
    const itemB = page.locator('.station-item', { has: page.locator('[data-edit-station="b"]') });
    const itemCreated = page.locator('.station-item', { has: page.locator(`[data-edit-station="${created.id}"]`) });
    assert.equal(await itemA.locator('[data-del-station]').count(), 0, 'default station should not show delete in list');
    assert.equal(await itemB.locator('[data-del-station]').count(), 1, 'second station should show delete in list');
    assert.equal(await itemCreated.locator('[data-del-station]').count(), 1, 'every custom station should show delete in list');
    await shot('station-list-delete-buttons');

    // 默认站点仍可编辑，且只在内置站点编辑页有「恢复默认内置模型配置」
    await page.locator('[data-edit-station="a"]').click();
    await page.locator('#cfg-st-name').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#relay-del-station').count(), 0, 'builtin station must not offer delete');
    assert.equal(await page.locator('#cfg-restore-builtin').count(), 1, 'builtin editor should offer restore default');
    assert.ok(!(await page.locator('.station-builtin-tip').innerText()).includes('不可删除'), 'should not mention undeletable in tip');
    await page.locator('#cfg-st-name').fill('被改乱的内置站');
    await page.locator('#cfg-st-url').fill('https://example.com/v1');
    await page.locator('#cfg-st-model').fill('custom-x');
    await page.locator('#cfg-restore-builtin').click();
    assert.equal(await page.locator('#cfg-st-name').inputValue(), '内置免费 API');
    assert.equal(await page.locator('#cfg-st-url').inputValue(), 'https://open.bigmodel.cn/api/paas/v4');
    assert.equal(await page.locator('#cfg-st-model').inputValue(), 'glm-4-flash');
    assert.ok((await page.locator('#cfg-st-key').inputValue()).length > 0, 'restore should refill builtin key');
    await shot('station-builtin-restore');
    await page.locator('#cfg-cancel').click();

    // 其他站点编辑页不显示恢复默认配置按钮，但可在编辑页删除
    await page.locator(`[data-edit-station="${created.id}"]`).click();
    await page.locator('#cfg-st-name').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#cfg-restore-builtin').count(), 0, 'custom station should not offer restore default');
    assert.equal(await page.locator('#relay-del-station').count(), 1, 'custom station should be deletable in editor');
    await page.locator('#cfg-cancel').click();

    // 从站点列表直接删除自定义站点
    await page.locator(`[data-edit-station="${created.id}"]`).waitFor({ state: 'visible' });
    await itemCreated.locator('[data-del-station]').click();
    await page.locator('dialog.action-dialog [data-accept]').click();
    await page.waitForFunction(() => !(JSON.parse(localStorage.getItem('frame_relay_v1') || '{}').stations || []).some(x => x && x.name === '我的通义'));
    st = await page.evaluate(() => JSON.parse(localStorage.getItem('frame_relay_v1')));
    assert.deepEqual(st.stations.map(x => x.name), ['内置免费 API', '我的 DeepSeek']);
    assert.ok(st.stations.some(x => x.id === 'a' && x.builtin === true), 'builtin station must remain');
    assert.equal(st.activeStationId, 'a');
    assert.equal(await page.locator('.station-item', { has: page.locator('[data-edit-station="a"]') }).locator('[data-del-station]').count(), 0);

    // 7. 旧数据：第一个站点「默认站点」没有 builtin 标记时，同样没有删除按钮，且编辑页提供恢复默认内置配置
    await page.evaluate(() => {
      localStorage.setItem('frame_relay_v1', JSON.stringify({
        activeStationId: 'old', subTab: 'chat', probeResults: {}, chatId: 't1',
        stations: [
          { id: 'old', name: '默认站点', baseUrl: 'https://fast.poolcode.top', apiKey: 'legacy-key', models: ['gpt-6.3-astra'], activeModel: 'gpt-6.3-astra', probeModels: [], systemPrompt: '', temperature: 0.7, threads: [] },
          { id: 'other', name: '我的 DeepSeek', baseUrl: 'https://api.deepseek.com', apiKey: 'sk-deepseek', models: ['deepseek-chat'], activeModel: 'deepseek-chat', probeModels: [], systemPrompt: '', temperature: 0.7, threads: [] }
        ]
      }));
    });
    await page.reload();
    await page.locator('#splash').waitFor({ state: 'detached' });
    await page.locator('#home-chat-mini').click();
    await page.locator('#chat-model-btn').click();
    await page.locator('#relay-custom-model-btn').click();
    await page.locator('[data-edit-station="old"]').waitFor({ state: 'visible' });
    const itemOld = page.locator('.station-item', { has: page.locator('[data-edit-station="old"]') });
    const itemOther = page.locator('.station-item', { has: page.locator('[data-edit-station="other"]') });
    assert.equal(await itemOld.locator('[data-del-station]').count(), 0, 'first station should never show delete, even without builtin flag');
    assert.equal(await itemOther.locator('[data-del-station]').count(), 1, 'second station should still show delete');
    await itemOld.locator('[data-edit-station="old"]').click();
    await page.locator('#cfg-st-name').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#relay-del-station').count(), 0, 'first station must not offer delete in editor');
    assert.equal(await page.locator('#cfg-restore-builtin').count(), 1, 'first station editor should offer restore default');
    await page.locator('#cfg-restore-builtin').click();
    assert.equal(await page.locator('#cfg-st-name').inputValue(), '内置免费 API');
    assert.equal(await page.locator('#cfg-st-url').inputValue(), 'https://open.bigmodel.cn/api/paas/v4');
    assert.equal(await page.locator('#cfg-st-model').inputValue(), 'glm-4-flash');
    await page.locator('#cfg-save-btn').click();
    await page.waitForFunction(() => {
      const s = JSON.parse(localStorage.getItem('frame_relay_v1') || '{}');
      return s.stations?.[0]?.builtin === true;
    });
    st = await page.evaluate(() => JSON.parse(localStorage.getItem('frame_relay_v1')));
    assert.equal(st.stations[0].name, '内置免费 API');
    assert.equal(st.stations[0].activeModel, 'glm-4-flash');
    assert.equal(st.stations.length, 2, 'restoring default must not remove other stations');

    assert.deepEqual(errors, []);
    console.log('PASS: default builtin free API station, create custom station, switch stations & models inside chat');
  } finally {
    await browser.close();
  }
}
main().catch(e => { console.error(e); process.exit(1); });
