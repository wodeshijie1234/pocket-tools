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
      window.clip = '';
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: async s => { window.clip = s; }, readText: async () => window.clip }
      });
      window.__mockGithubTranslate = async repo => `中文译文：${repo.name} 智能体开源框架`;
      window.__mockGithubAiHot = async ({ timeframe, category }) => ({
        ok: true,
        status: 200,
        body: JSON.stringify({
          items: [
            {
              id: 101,
              full_name: 'openai/pocket-agent-kit',
              name: 'pocket-agent-kit',
              owner: { login: 'openai' },
              description: `Autonomous AI agent framework (${timeframe}/${category})`,
              stargazers_count: 14820,
              forks_count: 1320,
              language: 'TypeScript',
              topics: ['ai-agent', 'mcp', 'llm'],
              created_at: new Date(Date.now() - 3600000 * 12).toISOString(),
              html_url: 'https://github.com/openai/pocket-agent-kit'
            },
            {
              id: 102,
              full_name: 'deepseek-ai/fast-infer',
              name: 'fast-infer',
              owner: { login: 'deepseek-ai' },
              description: 'Ultra-low-latency local LLM inference kernel',
              stargazers_count: 9310,
              forks_count: 840,
              language: 'Python',
              topics: ['llm', 'inference'],
              created_at: new Date(Date.now() - 3600000 * 24).toISOString(),
              html_url: 'https://github.com/deepseek-ai/fast-infer'
            }
          ]
        })
      });
    });

    await page.goto('https://localhost/');
    await page.locator('#splash').waitFor({ state: 'detached' });

    // 1. Verify Home Daily Briefing Top 3 & Dual Mini Cards (no redundant tools list)
    assert.equal(await page.locator('.home-tool-list').count(), 0, 'Home should not duplicate tools list');
    await page.locator('.home-brief-row').first().waitFor({ state: 'visible' });
    assert.equal(await page.locator('.home-brief-row').count(), 2);
    assert.ok(await page.locator('#home-days-mini').isVisible());
    assert.ok(await page.locator('#home-chat-mini').isVisible());
    await page.locator('#home-aihot-more').click();
    assert.equal(await page.locator('#tool-title').innerText(), 'GitHub AI 热榜');
    assert.doesNotMatch(await page.locator('body').innerText(), /本机|本地|上传/);

    // 2. Verify ranked repos rendered
    await page.locator('.aihot-repo-card').first().waitFor({ state: 'visible' });
    assert.equal(await page.locator('.aihot-repo-card').count(), 2);
    assert.match(await page.locator('.aihot-repo-card').first().innerText(), /#1/);
    assert.match(await page.locator('.aihot-repo-card').first().innerText(), /pocket-agent-kit/);
    assert.match(await page.locator('.aihot-repo-card').first().innerText(), /14\.8k/);
    await page.locator('.aihot-desc-zh:not(.is-pending)').first().waitFor({ state: 'visible' });
    assert.match(await page.locator('.aihot-desc-zh').first().innerText(), /中文译文：pocket-agent-kit/);

    // 3. Switch category & timeframe
    await page.locator('[data-hot-cat="agent"]').click();
    await page.waitForFunction(() => document.querySelector('.aihot-desc')?.innerText.includes('daily/agent'));
    await page.locator('[data-hot-tf="weekly"]').click();
    await page.waitForFunction(() => document.querySelector('.aihot-desc')?.innerText.includes('weekly/agent'));

    // 4. Copy link & bookmark
    await page.locator('[data-hot-copy]').first().click();
    assert.equal(await page.evaluate(() => window.clip), 'https://github.com/openai/pocket-agent-kit');
    await page.locator('[data-hot-save]').first().click();
    await page.locator('[data-hot-tf="saved"]').click();
    assert.equal(await page.locator('.aihot-repo-card').count(), 1);

    // 5. Layout overflow check across 320 / 390 / 1280
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Overflow at ${width}`);
    }

    // 6. Back & search in Tool Directory
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.evaluate(() => window.frameBack()), true);
    await page.locator('[data-pocket="tools"]').click();
    await page.locator('#tool-search').fill('GitHub');
    assert.equal(await page.locator('#tool-directory [data-q-tool="aihot"]').count(), 1);

    assert.deepEqual(errors, []);
    console.log('GitHub AI Hot leaderboard, filters, bookmarks, copy, and responsive checks passed');
  } finally {
    await browser.close();
  }
}

main().catch(err => { console.error(err); process.exitCode = 1; });
