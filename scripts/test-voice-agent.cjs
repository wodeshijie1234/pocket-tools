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

    await page.route('**/*', route => {
      const u = new URL(route.request().url());
      if (u.origin !== 'https://localhost') return route.abort();
      const f = path.join(ui, u.pathname === '/' ? 'index.html' : u.pathname);
      if (!f.startsWith(ui + path.sep) || !fs.existsSync(f)) return route.abort();
      return route.fulfill({ path: f });
    });

    await page.addInitScript(() => {
      window.agentActions = [];
      window.permClicks = [];
      window.__a11yOn = false;
      window.confirmCount = 0;
      let stepIdx = 0;
      let voiceIdx = 0;
      const voiceScript = [
        '<|zh|>嗯。',                                    // 1. Filler noise -> must be ignored without calling planAction!
        '<|zh|><|NEUTRAL|>打开微信搜张三发我到了',         // 2. Real task with duplicate ask_confirm -> must confirm ONCE only!
        '<|zh|>退出语音'                                  // 3. Hands-free voice exit
      ];
      window.__mockPhoneAgent = {
        getStatus: async () => ({
          accessibilityEnabled: window.__a11yOn,
          micGranted: true,
          speechAvailable: false,
          audioCaptureAvailable: true,
          a11yPathHint: '无障碍 → 已下载的应用 → 口袋妖怪 · 语音控机助手 → 开启'
        }),
        openAppDetailsSettings: async () => { window.permClicks.push('app_details'); return { ok: true }; },
        openAccessibilitySettings: async () => { window.permClicks.push('a11y'); return { ok: true }; },
        startAudioCapture: async () => ({ empty: false, base64: 'UklGRiQAAABXQVZFZm10IBAAAAABAAEAgD4AAAB9AAACABAAZGF0YQAAAAA=', durationMs: 1200, bytes: 44 }),
        transcribeAudio: async () => voiceScript[voiceIdx++] || '',
        captureScreen: async () => ({
          screenWidth: 1080,
          screenHeight: 2400,
          packageName: stepIdx === 0 ? 'com.framegif.studio' : 'com.tencent.mm',
          nodesJson: JSON.stringify([
            { id: 1, x: 540, y: 180, t: '搜索框', e: 1 },
            { id: 2, x: 920, y: 180, t: '搜索', c: 1 },
            { id: 3, x: 200, y: 500, t: '张三', c: 1 },
            { id: 4, x: 540, y: 2100, t: '聊天输入', e: 1 },
            { id: 5, x: 980, y: 2100, t: '发送', c: 1 }
          ]),
          screenshotBase64: ''
        }),
        planAction: async () => {
          stepIdx++;
          if (stepIdx === 1) return { thought: '打开微信', action: 'launch', app: '微信' };
          if (stepIdx === 2) return { thought: '搜索张三', action: 'type', id: 1, text: '张三', submit: true };
          if (stepIdx === 3) return { thought: '确认发送', action: 'ask_confirm', reason: '即将给张三发消息，请确认' };
          // Simulate LLM stubbornly repeating ask_confirm a second time -> MUST NOT pop up confirm again!
          if (stepIdx === 4) return { thought: '再次确认', action: 'ask_confirm', reason: '重复确认测试' };
          return { thought: '完成', action: 'finish', summary: '已打开微信并完成发送' };
        },
        performAction: async act => {
          window.agentActions.push(act);
          return { ok: true };
        },
        showOverlay: async (text, thought, mode) => {
          window.overlayModes = window.overlayModes || [];
          if (mode) window.overlayModes.push(mode);
          if (mode === 'confirm') window.confirmCount++;
        },
        startVoiceSession: async () => { window.sessionStarted = true; },
        stopVoiceSession: async () => { window.sessionStopped = true; },
        hideOverlay: async () => {}
      };
    });

    await page.goto('https://localhost/');
    await page.locator('#splash').waitFor({ state: 'detached' });

    // 1. Center tab is Voice Orb (#pocket-voice-orb), Home top has prominent Chat hero (#home-chat-mini)
    const navButtons = page.locator('#pocket-nav > button');
    assert.equal(await navButtons.count(), 5);
    assert.equal(await navButtons.nth(2).getAttribute('id'), 'pocket-voice-orb');
    await page.locator('#home-chat-mini').waitFor({ state: 'visible' });

    // 2. First tap without Accessibility -> immediately shows 2-step Restricted Settings + Accessibility guide, no STT error
    await page.locator('#pocket-voice-orb').click();
    await page.locator('#sd-perm-bar').waitFor({ state: 'visible' });
    await page.locator('#sd-open-app-details').click();
    await page.locator('#sd-open-a11y').click();
    assert.deepEqual(await page.evaluate(() => window.permClicks), ['app_details', 'a11y']);
    await page.locator('#sd-close-btn').click();
    await page.locator('#skydive-overlay').waitFor({ state: 'detached' });

    // 3. Top Home Chat hero opens Chat cleanly
    await page.locator('#home-chat-mini').click();
    assert.equal(await page.locator('#tool-title').innerText(), '流式对话');

    // 4. Enable Accessibility -> AudioRecord + SenseVoiceSmall STT -> launch + indexed type(id=1,submit=true) + confirm + finish
    await page.evaluate(() => { window.__a11yOn = true; });
    await page.locator('#pocket-voice-orb').click();
    await page.locator('#skydive-overlay').waitFor({ state: 'visible' });
    await page.locator('#sd-confirm-card').waitFor({ state: 'visible' });
    await page.locator('#sd-confirm-yes').click();
    await page.locator('#skydive-overlay').waitFor({ state: 'detached' });

    const actions = await page.evaluate(() => window.agentActions);
    assert.equal(actions.length, 2);
    assert.equal(actions[0].action, 'launch');
    assert.equal(actions[1].action, 'type');
    assert.equal(actions[1].x, 540);
    assert.equal(actions[1].y, 180);
    assert.equal(actions[1].submit, true);

    const overlayModes = await page.evaluate(() => window.overlayModes || []);
    assert.ok(overlayModes.includes('confirm'), 'Floating pill must enter confirm mode for sensitive actions');
    assert.ok(overlayModes.includes('listening'), 'Floating pill must transition back to listening mode after finish');
    assert.equal(await page.evaluate(() => window.confirmCount), 1, 'Sensitive confirmation must fire ONCE even if model repeats ask_confirm');
    assert.equal(await page.evaluate(() => window.sessionStopped), true);

    // 5. Responsive overflow check
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Overflow at ${width}`);
    }

    assert.deepEqual(errors, []);
    console.log('2-step permission guide, native AudioRecord + SenseVoiceSmall STT, and indexed UI control passed');
  } finally {
    await browser.close();
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
