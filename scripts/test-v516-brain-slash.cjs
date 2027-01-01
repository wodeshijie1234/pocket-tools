// v5.16 回归：智能体输入框 placeholder + Codex 风格 / 指令菜单（只列 App 已有功能）；
// 默认站点内置智谱 GLM-4-Flash 免费模型（可改成自定义站点）；控机大脑方案制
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
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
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
      // 站点带一段已有对话，这样「搜索 / 清空 / 分享」等需要消息的指令都会出现
      localStorage.setItem('frame_relay_v1', JSON.stringify({
        activeStationId: 'a',
        chatId: 't1',
        stations: [{
          id: 'a', name: '测试服务', baseUrl: 'https://fixture.invalid', apiKey: 'k', models: ['m1'], activeModel: 'm1',
          mcpServers: '演示 MCP=https://mcp.example.com/mcp',
          threads: [{
            id: 't1', source: 'chat', title: '测试会话', updated: now - 4000, contextStart: 0,
            messages: [
              { id: 'u1', role: 'user', content: '帮我读一下今天的热点', ts: now - 9000 },
              { id: 'a1', role: 'assistant', model: 'm1', content: '好的，已经整理好了。', ok: true, ts: now - 8000 }
            ]
          }]
        }]
      }));
      // 模拟工作区里已安装一个技能包（DevTools 原生桥）
      const calls = (window.__calls = []);
      const skillText = ['1\t---', '2\tname: 演示技能', '3\tdescription: 测试用示例技能', '4\t---', '5\t# 演示', '6\t正文'].join('\n');
      window.Capacitor = {
        PluginHeaders: [{ name: 'DevTools', methods: [{ name: 'listFiles', rtype: 'promise' }, { name: 'readFile', rtype: 'promise' }] }],
        nativeCallback: () => String(Math.random()),
        nativePromise: async (plugin, method, args) => {
          calls.push({ plugin, method, args });
          if (plugin === 'DevTools' && method === 'listFiles') return { ok: true, entries: ['skills/demo-skill/SKILL.md (2048B)'] };
          if (plugin === 'DevTools' && method === 'readFile') return { ok: true, text: skillText };
          return { ok: true };
        }
      };
    });
    await page.goto('https://localhost');
    await page.locator('#splash').waitFor({ state: 'detached' });
    await page.locator('#home-chat-mini').click();

    const input = page.locator('#relay-chat-input');
    const panel = page.locator('#chat-slash-panel');
    const shot = async name => { await page.waitForTimeout(220); await page.screenshot({ path: path.join(out, name + '.png') }); };

    // ---- 1. placeholder ----
    const ph = await input.getAttribute('placeholder');
    assert.match(ph, /\+添加文件或设置项目路径/);
    assert.match(ph, /@带上其他会话/);
    assert.match(ph, /\/加载技能/);

    // ---- 2. 输入 / 打开菜单：skills 置顶 + 仅保留 5 条指令 ----
    await input.fill('/');
    await panel.waitFor({ state: 'visible' });
    const labels = await panel.locator('.slash-item strong').allInnerTexts();
    const expected = ['新对话', '开启计划模式', '开启开发工具', '查看已有的 MCP 服务'];
    for (const name of expected) assert.ok(labels.includes(name), 'commands missing: ' + name + ' / ' + labels.join(','));
    for (const banned of ['历史会话', '搜索对话', '清空当前会话', '分享对话', '对话设置', '选择项目路径', '清空输入', '指令说明', '总结', '翻译', '润色', '解释一下', '画一张图']) {
      assert.equal(labels.some(l => l.includes(banned)), false, 'unexpected command: ' + banned);
    }
    // 已安装 skills 置顶（第一组是「已安装技能」，第一条就是技能）
    const secs = await panel.locator('.slash-sec').allInnerTexts();
    assert.match(secs[0], /已安装技能/);
    assert.match(secs[1], /指令/);
    await panel.locator('.slash-item', { hasText: '演示技能' }).first().waitFor();
    assert.match(await panel.locator('.slash-item strong').first().innerText(), /演示技能/);
    // 单行：图标 + 名称 + 一句话说明同行
    const row = panel.locator('.slash-item', { hasText: '开启计划模式' });
    assert.ok(await row.locator('.slash-main small').innerText().then(t => t.length > 4));
    await shot('chat-slash-open');

    // ---- 3. 中文 / 拼音筛选 ----
    await input.fill('/jh');
    assert.equal(await panel.locator('.slash-item').count(), 1);
    assert.equal(await panel.locator('.slash-item strong').innerText(), '开启计划模式');
    await input.fill('/kf');
    assert.equal(await panel.locator('.slash-item strong').innerText(), '开启开发工具');
    await input.fill('/mcp');
    assert.equal(await panel.locator('.slash-item strong').innerText(), '查看已有的 MCP 服务');
    await input.fill('/演示');
    assert.equal(await panel.locator('.slash-item').count(), 1);
    assert.equal(await panel.locator('.slash-item strong').innerText(), '演示技能');

    // ---- 4. Esc 关闭 ----
    await input.fill('/');
    await panel.waitFor({ state: 'visible' });
    await page.keyboard.press('Escape');
    assert.equal(await panel.isVisible(), false);

    // ---- 5. 选中技能 → 插入「使用技能「名称」：」 ----
    await input.fill('/');
    await panel.waitFor({ state: 'visible' });
    await panel.locator('.slash-item', { hasText: '演示技能' }).first().click();
    assert.equal(await input.inputValue(), '使用技能「演示技能」：');
    assert.equal(await panel.isVisible(), false);

    // ---- 6. /开启开发工具 → 当前站点 devToolsEnabled=true ----
    await input.fill('/开启开发');
    await panel.waitFor({ state: 'visible' });
    await panel.locator('.slash-item').click();
    assert.equal(await input.inputValue(), '');
    const devToolsOn = await page.evaluate(() => JSON.parse(localStorage.getItem('frame_relay_v1')).stations[0].devToolsEnabled);
    assert.equal(devToolsOn, true);

    // ---- 7. /开启计划模式 → 工作模式切到 plan ----
    await input.fill('/开启计划');
    await panel.waitFor({ state: 'visible' });
    await panel.locator('.slash-item').click();
    assert.equal(await page.evaluate(() => localStorage.getItem('pocket.workmode.v1')), 'plan');
    assert.equal(await input.inputValue(), '');

    // ---- 8. /查看已有的 MCP 服务 → 列出已配置服务 ----
    await input.fill('/mcp');
    await panel.waitFor({ state: 'visible' });
    await panel.locator('.slash-item').click();
    const mcpDlg = page.locator('dialog.slash-help');
    await mcpDlg.waitFor({ state: 'visible' });
    const mcpText = await mcpDlg.innerText();
    assert.match(mcpText, /已有的 MCP 服务/);
    assert.match(mcpText, /演示 MCP/);
    assert.ok(mcpText.includes('https://mcp.example.com/mcp'), 'mcp url missing: ' + mcpText);
    await shot('chat-slash-mcp');
    await mcpDlg.locator('.slash-help-close').click();
    await mcpDlg.waitFor({ state: 'detached' });

    // ---- 9. /新对话 → 新建空白会话 ----
    await input.fill('/新对话');
    await panel.waitFor({ state: 'visible' });
    await panel.locator('.slash-item').click();
    await page.waitForFunction(() => document.querySelectorAll('.chat-bubble').length === 0);
    assert.equal(await input.inputValue(), '');

    // ======== 控机大脑方案制 ========
    await page.locator('[data-pocket=settings]').click();
    // 设置首页只保留紧凑的开关，不再原地展开方案列表
    assert.equal(await page.locator('.brain-panel').count(), 0, 'settings home must not inline the brain panel');
    await page.locator('[data-switch=customBrain]').click();
    // 打开开关后跳到独立的「控机大脑方案」页面设置
    await page.locator('.sys-brain .brain-panel').waitFor({ state: 'visible' });
    assert.equal(await page.locator('.sys-settings').count(), 0, 'custom brain settings should live on a new page');
    assert.match(await page.locator('#tool-title').innerText(), /控机大脑/);
    const brainText = await page.locator('.brain-list').innerText();
    assert.match(brainText, /内置智谱/);
    assert.match(brainText, /默认/);
    assert.match(await page.locator('.brain-opt.is-active').innerText(), /内置智谱/);
    await shot('brain-enabled-default');

    // 添加方案：DeepSeek 预设
    await page.locator('[data-sys=brain-add]').click();
    const dlg = page.locator('dialog.brain-dialog');
    await dlg.waitFor({ state: 'visible' });
    await dlg.locator('[data-brain-preset=deepseek]').click();
    assert.equal(await dlg.locator('#brain-text-url').inputValue(), 'https://api.deepseek.com');
    assert.equal(await dlg.locator('#brain-text-model').inputValue(), 'deepseek-chat');
    assert.match(await dlg.locator('#brain-name').inputValue(), /DeepSeek/);
    // 切换到其他推荐方案时，下方地址 / 模型 / 看图配置全部跟着刷新
    await dlg.locator('[data-brain-preset=qwen]').click();
    assert.equal(await dlg.locator('#brain-text-url').inputValue(), 'https://dashscope.aliyuncs.com/compatible-mode/v1');
    assert.equal(await dlg.locator('#brain-text-model').inputValue(), 'qwen-plus');
    assert.equal(await dlg.locator('#brain-vision-model').inputValue(), 'qwen-vl-plus');
    assert.match(await dlg.locator('#brain-name').inputValue(), /通义千问/);
    await dlg.locator('[data-brain-preset=zhipu]').click();
    assert.equal(await dlg.locator('#brain-text-url').inputValue(), 'https://open.bigmodel.cn/api/paas/v4');
    assert.equal(await dlg.locator('#brain-text-model').inputValue(), 'glm-4-flash');
    assert.equal(await dlg.locator('#brain-vision-model').inputValue(), 'glm-4v-flash');
    await dlg.locator('[data-brain-preset=deepseek]').click();
    assert.equal(await dlg.locator('#brain-text-url').inputValue(), 'https://api.deepseek.com');
    assert.equal(await dlg.locator('#brain-text-model').inputValue(), 'deepseek-chat');
    assert.equal(await dlg.locator('#brain-vision-model').inputValue(), '');
    await dlg.locator('#brain-text-key').fill('sk-test-key-123');
    await shot('brain-add-dialog');
    await dlg.locator('button[type=submit]').click();
    await dlg.waitFor({ state: 'detached' });

    await page.locator('.brain-opt.is-active').waitFor();
    assert.match(await page.locator('.brain-opt.is-active').innerText(), /DeepSeek/);
    let store = await page.evaluate(() => JSON.parse(localStorage.getItem('pocket.custom_brain.v1')));
    assert.equal(store.enabled, true);
    assert.equal(store.activeId, store.profiles[0].id);
    assert.equal(store.profiles.length, 1);
    assert.equal(store.profiles[0].textUrl, 'https://api.deepseek.com');
    assert.equal(store.profiles[0].textKey, 'sk-test-key-123');
    assert.equal(store.textModel, 'deepseek-chat');
    await shot('brain-custom-active');

    // 再添加一个自定义方案（第二个）
    await page.locator('[data-sys=brain-add]').click();
    await dlg.waitFor({ state: 'visible' });
    await dlg.locator('#brain-name').fill('我的中转');
    await dlg.locator('#brain-text-url').fill('https://relay.example.com/v1');
    await dlg.locator('#brain-text-key').fill('sk-relay');
    await dlg.locator('#brain-text-model').fill('relay-model');
    await dlg.locator('button[type=submit]').click();
    await dlg.waitFor({ state: 'detached' });
    store = await page.evaluate(() => JSON.parse(localStorage.getItem('pocket.custom_brain.v1')));
    assert.equal(store.profiles.length, 2);
    assert.match(await page.locator('.brain-opt.is-active').innerText(), /我的中转/);

    // 切回默认（内置智谱）
    await page.locator('[data-sys=brain-pick][data-brain-id="default"]').click();
    await page.locator('.brain-opt.is-active').waitFor();
    assert.match(await page.locator('.brain-opt.is-active').innerText(), /内置智谱/);
    store = await page.evaluate(() => JSON.parse(localStorage.getItem('pocket.custom_brain.v1')));
    assert.equal(store.activeId, 'default');
    assert.equal(store.textUrl, '', '选中默认方案时，生效配置应为内置智谱（扁平生效字段为空）');
    assert.equal(store.profiles.length, 2, '切回默认不应丢失自定义方案');

    // 再切回 DeepSeek
    const dsId = store.profiles[0].id;
    await page.locator(`[data-sys=brain-pick][data-brain-id="${dsId}"]`).click();
    await page.locator('.brain-opt.is-active').waitFor();
    assert.match(await page.locator('.brain-opt.is-active').innerText(), /DeepSeek/);
    store = await page.evaluate(() => JSON.parse(localStorage.getItem('pocket.custom_brain.v1')));
    assert.equal(store.enabled, true);
    assert.equal(store.activeId, dsId);

    // 编辑当前方案（改名）
    await page.locator(`[data-sys=brain-edit][data-brain-id="${dsId}"]`).click();
    await dlg.waitFor({ state: 'visible' });
    assert.equal(await dlg.locator('#brain-text-key').inputValue(), 'sk-test-key-123');
    await dlg.locator('#brain-name').fill('DeepSeek 主力');
    await dlg.locator('button[type=submit]').click();
    await dlg.waitFor({ state: 'detached' });
    assert.match(await page.locator('.brain-opt.is-active').innerText(), /DeepSeek 主力/);

    // 删除第二个方案
    const rid = store.profiles[1].id;
    await page.locator(`[data-sys=brain-del][data-brain-id="${rid}"]`).click();
    const confirm = page.locator('.action-dialog');
    await confirm.waitFor({ state: 'visible' });
    await confirm.locator('[data-accept]').click();
    store = await page.evaluate(() => JSON.parse(localStorage.getItem('pocket.custom_brain.v1')));
    assert.equal(store.profiles.length, 1);
    assert.equal(store.profiles[0].name, 'DeepSeek 主力');

    // 返回设置首页，关闭总开关 → 回到内置智谱
    await page.locator('#tool-back').click();
    await page.locator('.sys-settings [data-switch=customBrain]').waitFor({ state: 'visible' });
    assert.equal(await page.locator('.brain-panel').count(), 0);
    await page.locator('.sys-settings [data-switch=customBrain]').click();
    store = await page.evaluate(() => JSON.parse(localStorage.getItem('pocket.custom_brain.v1')));
    assert.equal(store.enabled, false);
    assert.equal(await page.locator('.brain-panel').count(), 0, 'turning off stays compact on settings home');

    // 刷新后方案列表仍在（持久化）；再次打开开关仍跳到独立页面
    await page.reload();
    await page.locator('#splash').waitFor({ state: 'detached' });
    await page.locator('[data-pocket=settings]').click();
    await page.locator('[data-switch=customBrain]').click();
    await page.locator('.sys-brain .brain-panel').waitFor({ state: 'visible' });
    assert.match(await page.locator('.brain-list').innerText(), /DeepSeek 主力/);

    assert.deepEqual(errors, []);
    console.log('PASS: chat slash menu (Codex style, app-only actions, pinyin filter, skill insert, clear/help) + brain profiles + builtin Zhipu default');
  } finally {
    await browser.close();
  }
}
main().catch(e => { console.error(e); process.exit(1); });
