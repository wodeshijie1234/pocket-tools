// v5.16.7 回归：设置一级页新增「功能建议 / Bug 反馈」入口 + 底部导航压缩留白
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
      localStorage.setItem('frame_relay_v1', JSON.stringify({
        activeStationId: 'a', subTab: 'chat', probeResults: {}, chatId: 't1',
        stations: [{ id: 'a', name: '智谱', baseUrl: 'https://fixture.invalid/v1', apiKey: 'k', models: ['glm-4-flash'], activeModel: 'glm-4-flash', probeModels: [], systemPrompt: '', temperature: 0.7,
          threads: [{ id: 't1', source: 'chat', title: 't', updated: Date.now(), contextStart: 0, messages: [] }] }]
      }));
    });
    await page.goto('https://localhost');
    await page.locator('#splash').waitFor({ state: 'detached' });

    // 1) 设置一级页直接有 功能建议 / Bug 反馈 两个入口
    await page.locator('[data-pocket=settings]').click();
    await page.locator('.sys-settings').waitFor({ state: 'visible' });
    const featBtn = page.locator('.sys-settings [data-cap-fb=feature]');
    const bugBtn = page.locator('.sys-settings [data-cap-fb=bug]');
    await featBtn.scrollIntoViewIfNeeded();
    await featBtn.waitFor({ state: 'visible' });
    await bugBtn.waitFor({ state: 'visible' });
    const homeText = await page.locator('.sys-settings').innerText();
    assert.match(homeText, /反馈与建议/);
    assert.match(homeText, /功能建议/);
    assert.match(homeText, /Bug 反馈/);
    // 入口在级别页内，不是跳到能力清单再点
    assert.equal(await page.locator('.sys-capabilities').count(), 0);

    // 2) 功能建议弹窗：标题、无日志勾选、可填写提交
    await featBtn.click();
    const dlg = page.locator('#cap-fb-dialog');
    await dlg.waitFor({ state: 'visible' });
    assert.equal(await dlg.locator('#cap-fb-title').innerText(), '💡 功能建议');
    assert.equal(await dlg.locator('#cap-fb-attach-wrap').isVisible(), false, 'feature dialog hides log checkbox');
    await dlg.locator('[data-cap-fb-close]').first().click();
    await dlg.waitFor({ state: 'hidden' });

    // 3) Bug 反馈弹窗：附带日志勾选可见、时间段可选
    await bugBtn.click();
    await dlg.waitFor({ state: 'visible' });
    assert.equal(await dlg.locator('#cap-fb-title').innerText(), '🐛 Bug 反馈');
    assert.equal(await dlg.locator('#cap-fb-attach-wrap').isVisible(), true);
    await dlg.locator('#cap-fb-input').fill('测试一下反馈入口');
    await dlg.locator('[data-cap-fb-close]').last().click();
    await dlg.waitFor({ state: 'hidden' });

    // 4) 能力与反馈页里的入口与弹窗仍正常
    await page.locator('.sys-settings [data-q-tool="agent"]').click();
    await page.locator('.sys-agent').waitFor({ state: 'visible' });
    await page.locator('.sys-agent [data-q-tool="capabilities"]').click();
    await page.locator('.sys-capabilities').waitFor({ state: 'visible' });
    await page.locator('.sys-capabilities [data-cap-fb=feature]').click();
    await dlg.waitFor({ state: 'visible' });
    assert.match(await dlg.locator('#cap-fb-title').innerText(), /功能建议/);
    await dlg.locator('[data-cap-fb-close]').first().click();
    await dlg.waitFor({ state: 'hidden' });

    // 5) 底部导航压缩：高度 58、按钮 44、底部留白变小
    const nav = await page.evaluate(() => {
      const n = document.querySelector('#pocket-nav');
      const b = n.querySelector('button');
      const nr = n.getBoundingClientRect();
      const br = b.getBoundingClientRect();
      const label = b.querySelector('span').getBoundingClientRect();
      return { navH: Math.round(nr.height), btnH: Math.round(br.height), navBottom: Math.round(nr.bottom), labelBottom: Math.round(label.bottom), viewport: innerHeight };
    });
    assert.equal(nav.navH, 58, 'bottom nav height should be compressed to 58px');
    assert.equal(nav.btnH, 44, 'nav buttons should be 44px high');
    assert.ok(nav.navBottom - nav.labelBottom <= 24, 'blank space below nav label should be compact: ' + JSON.stringify(nav));
    // 设置页滚动到底，最后一张卡片与底部导航之间留白不过大
    await page.locator('#tool-back').click();
    await page.locator('.sys-agent').waitFor({ state: 'visible' });
    await page.locator('#tool-back').click();
    await page.locator('.sys-settings').waitFor({ state: 'visible' });
    await page.evaluate(() => { const tc = document.querySelector('#tool-content'); if (tc) tc.scrollTop = tc.scrollHeight; });
    await page.waitForTimeout(900);
    const gap = await page.evaluate(() => {
      const tc = document.querySelector('#tool-content');
      const last = tc.querySelector('.sys-section:last-of-type');
      const lr = last.getBoundingClientRect();
      const navTop = document.querySelector('#pocket-nav').getBoundingClientRect().top;
      return Math.round(navTop - lr.bottom);
    });
    assert.ok(gap >= 6 && gap <= 22, 'gap between last settings section and nav should be compact: ' + gap);
    assert.deepEqual(errors, []);
    console.log('Feedback entry & compact bottom nav passed:', JSON.stringify({ nav, gap }));
  } finally {
    await browser.close();
  }
}
main().catch(e => { console.error(e); process.exit(1); });
