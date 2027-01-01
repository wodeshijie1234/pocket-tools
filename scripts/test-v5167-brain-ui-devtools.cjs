// v5.16.7 回归：
// 1) 控机大脑「添加自定义方案」弹窗关联现有对话配置列表：选站点带入地址/Key/模型，可从模型列表切换
// 2) 外观与偏好：原「字体大小」改为「界面密度」，新增只影响对话回复正文的「回复文字大小」
// 3) 开发工具默认打开（含老数据一次性迁移；用户之后手动关闭不被覆盖）
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ui = path.resolve(__dirname, '../android/app/src/main/assets/public');

async function main() {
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
      if (localStorage.getItem('__seeded5167')) return;
      localStorage.setItem('__seeded5167', '1');
      const now = Date.now();
      // 老版本数据：没有 devToolsEnabled 字段（模拟之前默认关闭的站点配置）
      localStorage.setItem('frame_relay_v1', JSON.stringify({
        activeStationId: 'a', subTab: 'chat', probeResults: {}, chatId: 't1',
        stations: [{
          id: 'a', name: '已配站点', baseUrl: 'https://fixture.invalid/v1', apiKey: 'sk-existing-key',
          models: ['glm-4-flash', 'glm-4v-flash'], activeModel: 'glm-4-flash', probeModels: [],
          systemPrompt: '', temperature: 0.7,
          threads: [{
            id: 't1', source: 'chat', title: '回归对话', updated: now - 1000, contextStart: 0,
            messages: [
              { id: 'u1', role: 'user', content: '你好', ts: now - 3000 },
              { id: 'a1', role: 'assistant', model: 'glm-4-flash', ok: true, content: '你好，这是回复正文。', ts: now - 2000 }
            ]
          }]
        }]
      }));
    });
    await page.goto('https://localhost');
    await page.locator('#splash').waitFor({ state: 'detached' });

    // ---- 1. 开发工具默认打开（老数据迁移）----
    const migrated = await page.evaluate(() => JSON.parse(localStorage.getItem('frame_relay_v1')));
    assert.equal(migrated.stations[0].devToolsEnabled, true, 'legacy station should have dev tools enabled after upgrade');
    assert.equal(await page.evaluate(() => localStorage.getItem('pocket.dev_tools_default.v1')), '1');
    await page.locator('[data-pocket=settings]').click();
    await page.locator('.sys-settings [data-q-tool="agent"]').click();
    const devToggle = page.locator('[data-agent-toggle="devTools"]');
    await devToggle.waitFor({ state: 'visible' });
    assert.equal(await devToggle.getAttribute('aria-checked'), 'true', 'agent center should show dev tools enabled');
    await page.locator('#tool-back').click();

    // ---- 2. 控机大脑添加方案：关联现有配置列表 ----
    await page.locator('[data-switch=customBrain]').click();
    await page.locator('.sys-brain .brain-panel').waitFor({ state: 'visible' });
    await page.locator('[data-sys=brain-add]').click();
    const dlg = page.locator('dialog.brain-dialog');
    await dlg.waitFor({ state: 'visible' });
    const linkSel = dlg.locator('#brain-link-station');
    await linkSel.waitFor({ state: 'visible' });
    assert.equal(await linkSel.locator('option').count(), 2, 'should list manual + existing station');
    assert.match(await linkSel.locator('option').nth(1).innerText(), /已配站点/);
    await linkSel.selectOption('0');
    assert.equal(await dlg.locator('#brain-name').inputValue(), '已配站点');
    assert.equal(await dlg.locator('#brain-text-url').inputValue(), 'https://fixture.invalid/v1');
    assert.equal(await dlg.locator('#brain-text-key').inputValue(), 'sk-existing-key');
    assert.equal(await dlg.locator('#brain-text-model').inputValue(), 'glm-4-flash');
    const linkModel = dlg.locator('#brain-link-model');
    await linkModel.waitFor({ state: 'visible' });
    assert.equal(await linkModel.locator('option').count(), 2);
    await linkModel.selectOption('glm-4v-flash');
    assert.equal(await dlg.locator('#brain-text-model').inputValue(), 'glm-4v-flash');
    // 点推荐方案会清掉关联选择并刷新字段
    await dlg.locator('[data-brain-preset=qwen]').click();
    assert.equal(await linkSel.inputValue(), '');
    assert.equal(await dlg.locator('#brain-text-url').inputValue(), 'https://dashscope.aliyuncs.com/compatible-mode/v1');
    // 再关联回现有配置并保存
    await linkSel.selectOption('0');
    assert.equal(await dlg.locator('#brain-text-model').inputValue(), 'glm-4-flash');
    await dlg.locator('#brain-text-key').waitFor();
    await dlg.locator('button[type=submit]').click();
    await dlg.waitFor({ state: 'detached' });
    const store = await page.evaluate(() => JSON.parse(localStorage.getItem('pocket.custom_brain.v1')));
    assert.equal(store.profiles.length, 1);
    const prof = store.profiles[0];
    assert.equal(prof.name, '已配站点');
    assert.equal(prof.textUrl, 'https://fixture.invalid/v1');
    assert.equal(prof.textKey, 'sk-existing-key');
    assert.equal(prof.textModel, 'glm-4-flash');
    assert.equal(prof.visionModel, '', 'vision fields stay empty to reuse text model');
    console.log('Brain linked-config passed: station list fills url/key/model, model picker updates.');

    // ---- 3. 界面密度 + 回复文字大小 ----
    await page.locator('#tool-back').click();
    await page.locator('.sys-settings [data-q-tool="appearance"]').click();
    const pane = page.locator('.sys-appearance');
    await pane.waitFor({ state: 'visible' });
    const text = await pane.innerText();
    assert.match(text, /界面密度/);
    assert.match(text, /回复文字大小/);
    assert.equal(/字体大小/.test(text), false, 'old label 字体大小 should be gone');
    assert.equal(await page.locator('.sys-pick[aria-label="界面密度"]').count(), 1);
    assert.equal(await page.locator('.sys-pick[aria-label="回复文字大小"]').count(), 1);
    await page.locator('[data-pref-choice=font][data-value=large]').click();
    await page.locator('[data-pref-choice=replyFont][data-value=larger]').click();
    await page.waitForFunction(() => document.documentElement.dataset.font === 'large' && document.documentElement.dataset.replyFont === 'larger');
    const sampleSize = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('.sys-sample-reply')).fontSize));
    assert.ok(sampleSize > 17, 'reply sample font should grow with replyFont larger: ' + sampleSize);
    // 回到对话页：助手回复正文受影响，且可独立于界面密度切换
    await page.locator('[data-pocket=home]').click();
    await page.locator('#home-chat-mini').click();
    await page.waitForFunction(() => document.querySelector('#relay-chat-scroll')?.innerText.includes('这是回复正文'));
    const sizeInfo = await page.evaluate(() => {
      const el = document.querySelector('#relay-chat-scroll .chat-msg-text');
      const root = document.documentElement;
      const larger = getComputedStyle(el).fontSize;
      root.dataset.replyFont = 'normal';
      const normal = getComputedStyle(el).fontSize;
      root.dataset.replyFont = 'larger';
      return { larger: parseFloat(larger), normal: parseFloat(normal) };
    });
    assert.ok(sizeInfo.larger > sizeInfo.normal + 2, 'reply text larger should exceed normal: ' + JSON.stringify(sizeInfo));
    console.log('Appearance passed: 界面密度 vs 回复文字大小, chat reply text scales independently (' + sizeInfo.normal + 'px -> ' + sizeInfo.larger + 'px).');

    // ---- 4. 手动关闭开发工具后，重载不被默认值覆盖 ----
    await page.evaluate(() => {
      const data = JSON.parse(localStorage.getItem('frame_relay_v1'));
      data.stations[0].devToolsEnabled = false;
      localStorage.setItem('frame_relay_v1', JSON.stringify(data));
    });
    await page.reload();
    await page.locator('#splash').waitFor({ state: 'detached' });
    await page.locator('[data-pocket=settings]').click();
    await page.locator('.sys-settings [data-q-tool="agent"]').click();
    await page.locator('[data-agent-toggle="devTools"]').waitFor({ state: 'visible' });
    assert.equal(await page.locator('[data-agent-toggle="devTools"]').getAttribute('aria-checked'), 'false', 'manual off must be respected');
    assert.deepEqual(errors, []);
    console.log('Dev tools default passed: migrated on once, manual off respected.');
  } finally {
    await browser.close();
  }
}
main().catch(e => { console.error(e); process.exit(1); });
