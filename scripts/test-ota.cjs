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
    page.on('pageerror', err => { errors.push(err.message); console.error(err); });
    page.setDefaultTimeout(15000);

    const otaReqs = [];
    let remoteManifest = {
      versionCode: 88,
      versionName: '1.88',
      date: '2026-12-26',
      title: '测试 OTA 远程整包更新',
      notes: ['内置隐藏更新源自动检测', '下载后自动校验 SHA-256 与包名'],
      apkUrl: './pocket-tools-v1.88.apk',
      sha256: 'abc123',
      sizeBytes: 2450000,
      force: false
    };

    await page.route('**/*', route => {
      const u = new URL(route.request().url());
      if ((u.origin === 'http://ota.poolcode.top' || u.origin === 'https://ota.poolcode.top') && u.pathname === '/version.json') {
        otaReqs.push(u.toString());
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(remoteManifest)
        });
      }
      if (u.origin !== 'https://localhost') return route.abort();
      const f = path.join(ui, u.pathname === '/' ? 'index.html' : u.pathname);
      if (!f.startsWith(ui + path.sep) || !fs.existsSync(f)) return route.abort();
      return route.fulfill({ path: f });
    });

    await page.addInitScript(() => {
      window.otaDownloaded = null;
      window.__mockOtaVersion = () => ({ versionCode: 87, versionName: '1.86', canInstall: true });
      window.__mockOtaDownload = async manifest => {
        window.otaDownloaded = manifest;
      };
    });

    await page.goto('https://localhost/');
    await page.locator('#splash').waitFor({ state: 'detached' });

    // Open Settings -> About
    await page.locator('[data-pocket="settings"]').click();
    await page.locator('[data-q-tool="about"]').click();
    assert.equal(await page.locator('#tool-title').innerText(), '关于应用');

    // Verify OTA source URL & local APK check are completely hidden from user
    const aboutText = await page.locator('#tool-content').innerText();
    assert.ok(!aboutText.includes('pages.dev'), 'OTA URL must not be visible in Settings');
    assert.ok(!aboutText.includes('更新源'), 'OTA config entry must be removed from Settings');
    assert.ok(!aboutText.includes('本地安装包'), 'Local APK check must be removed from Settings');
    assert.equal(await page.locator('[data-sys="ota-config"]').count(), 0);
    assert.equal(await page.locator('[data-sys="update"]').count(), 0);

    // Click "检查更新" directly -> hits built-in Cloudflare Pages manifest & opens update modal
    await page.locator('[data-sys="ota-check"]').click();
    await page.locator('#ota-update-modal').waitFor({ state: 'visible' });
    const modalText = await page.locator('#ota-update-modal').innerText();
    assert.match(modalText, /发现新版本 v1\.88/);
    assert.match(modalText, /测试 OTA 远程整包更新/);

    // Test "稍后" closes immediately
    await page.locator('#ota-close').click();
    await page.locator('#ota-update-modal').waitFor({ state: 'detached' });

    // Reopen and test "稍后" ALSO closes immediately even while download is hanging (busy = true)
    await page.evaluate(() => {
      window.__origMockDl = window.__mockOtaDownload;
      window.__mockOtaDownload = () => new Promise(() => {}); // hangs forever
    });
    await page.locator('[data-sys="ota-check"]').click();
    await page.locator('#ota-update-modal').waitFor({ state: 'visible' });
    await page.locator('#ota-start-btn').click();
    await page.locator('#ota-close').click();
    await page.locator('#ota-update-modal').waitFor({ state: 'detached' });

    // Reopen and test "忽略此版本" closes immediately
    await page.evaluate(() => { window.__mockOtaDownload = window.__origMockDl; });
    await page.locator('[data-sys="ota-check"]').click();
    await page.locator('#ota-update-modal').waitFor({ state: 'visible' });
    await page.locator('#ota-skip-btn').click();
    await page.locator('#ota-update-modal').waitFor({ state: 'detached' });

    // Reopen and test download & install
    await page.locator('[data-sys="ota-check"]').click();
    await page.locator('#ota-update-modal').waitFor({ state: 'visible' });
    await page.locator('#ota-start-btn').click();
    await page.locator('#ota-update-modal').waitFor({ state: 'detached' });
    const dl = await page.evaluate(() => window.otaDownloaded);
    assert.match(dl.apkUrl, /^https?:\/\/ota\.poolcode\.top\/pocket-tools-v1\.88\.apk$/);
    assert.equal(dl.sha256, 'abc123');
    assert.ok(otaReqs.length >= 4);

    // When remote versionCode == local, should NOT open update modal
    remoteManifest = { ...remoteManifest, versionCode: 87, versionName: '1.86' };
    await page.locator('[data-sys="ota-check"]').click();
    await page.waitForTimeout(300);
    assert.equal(await page.locator('#ota-update-modal').count(), 0);

    // Verify General settings has "启动时自动检查更新" toggle
    await page.locator('#tool-back').click();
    await page.locator('[data-q-tool="general"]').click();
    const otaToggle = page.locator('[data-switch="otaAuto"]');
    assert.equal(await otaToggle.getAttribute('aria-checked'), 'true');
    await otaToggle.click();
    assert.equal(await otaToggle.getAttribute('aria-checked'), 'false');

    assert.deepEqual(errors, []);
    console.log('Hidden OTA source, cleaned About/General settings, and remote update checks passed');
  } finally {
    await browser.close();
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
