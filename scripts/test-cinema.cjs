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
      window.__cinemaCalls = [];
      window.__mockCinemaApi = {
        get: async (apiPath, params) => {
          window.__cinemaCalls.push({ method: 'GET', apiPath, params });
          if (apiPath === '/v1/home/data') {
            return {
              banners: [
                { banner_id: 1, description: '嫁金钗🔥高能爽剧', image_url: '', payload: '/navigate/video?id=195021' },
                { banner_id: 2, description: '尚公主✨权谋佳作', image_url: '', payload: '/navigate/video?id=187044' }
              ],
              sections: [
                {
                  title: '热门新剧',
                  section: { label: '热门新剧', value: '{maccms:vod type="2" area="大陆" order="desc"}' },
                  items: [
                    { vod_id: 196418, vod_name: '谷雨', vod_pic: '', vod_remarks: '更新至29集', vod_score: '8.9', type_id: 2, vod_year: '2026' },
                    { vod_id: 195021, vod_name: '嫁金钗', vod_pic: '', vod_remarks: '全30集', vod_score: '8.4', type_id: 2, vod_year: '2026' }
                  ]
                },
                {
                  title: '韩剧',
                  section: { label: '韩剧', value: '{maccms:vod type="2" area="韩国" order="desc"}' },
                  items: [
                    { vod_id: 200001, vod_name: '信号2', vod_pic: '', vod_remarks: '全16集', vod_score: '9.2', type_id: 2, vod_year: '2026' }
                  ]
                }
              ]
            };
          }
          if (apiPath === '/v1/vod/lists') {
            return {
              total: 81,
              data: [
                { vod_id: 23001, vod_name: '古装逆袭短剧', vod_pic: '', vod_remarks: '全60集', vod_score: '8.6', type_id: Number(params.type_id || 2), vod_year: '2026' }
              ]
            };
          }
          if (apiPath === '/v1/vod/ranking') {
            return [
              { id: 1, title: '电视剧' },
              { id: 5, title: '豆瓣TOP250' },
              { id: 2, title: '电影' }
            ];
          }
          if (apiPath === '/v1/vod/rankingLists') {
            return {
              total: 250,
              data: [
                { vod_id: 72959, vod_name: '肖申克的救赎', vod_pic: '', vod_remarks: 'HD中字', vod_score: '9.7', vod_year: '1994', vod_actor: '蒂姆·罗宾斯,摩根·弗里曼', vod_blurb: '希望让人自由。' }
              ]
            };
          }
          if (apiPath === '/v1/search/lists') {
            if (!params.wd) throw new Error('Missing wd parameter!');
            return {
              total: 2,
              data: [
                { vod_id: 99999, vod_name: '谷雨街后巷', vod_pic: '', vod_remarks: '全24集', vod_score: '7.5', type_id: 2 },
                { vod_id: 196418, vod_name: '谷雨', vod_pic: '', vod_remarks: '更新至29集', vod_score: '8.9', type_id: 2, vod_actor: '井柏然,张颂文' }
              ]
            };
          }
          if (apiPath === '/v1/vod/getVod') {
            return {
              vod_id: 196418,
              vod_name: '谷雨',
              vod_pic: '',
              vod_remarks: '更新至29集',
              vod_year: '2026',
              vod_area: '大陆',
              vod_class: '剧情,悬疑',
              vod_score: '8.9',
              vod_actor: '井柏然,张颂文,孙艺洲',
              vod_content: '高能&amp;nbsp;悬疑大剧测试简介。',
              type_id: 2,
              vod_play_list: [
                {
                  player_info: { show: '蓝光B线-在线看', from: 'BBA' },
                  urls: [{ name: '第01集', url: 'FYNB-fake', from: 'BBA', nid: 1, is_free: true }]
                },
                {
                  player_info: { show: '超清F线×支持下载', from: 'ffm3u8' },
                  urls: [
                    { name: '第01集', url: 'https://super.ffzy-online6.com/demo/ep1.m3u8', from: 'ffm3u8', nid: 1, is_free: true },
                    { name: '第02集', url: 'https://super.ffzy-online6.com/demo/ep2.m3u8', from: 'ffm3u8', nid: 2, is_free: true }
                  ]
                },
                {
                  player_info: { show: '超清L线×支持下载', from: 'lzm3u8' },
                  urls: [
                    { name: '第01集', url: 'https://v.lzcdn27.com/demo/ep1.m3u8', from: 'lzm3u8', nid: 1, is_free: true }
                  ]
                }
              ],
              get_parsing: {
                lists: [
                  { key: 'BBA', state: true, config: [{ enabled: true, label: 'bba' }] },
                  { key: 'ffm3u8', state: true, config: [{ enabled: false, label: 'ffm3u8' }] },
                  { key: 'lzm3u8', state: true, config: [{ enabled: false, label: 'lzm3u8' }] }
                ]
              }
            };
          }
          if (apiPath === '/v1/vod/getRelVodLists') {
            return {
              like: [{ vod_id: 195021, vod_name: '嫁金钗', vod_pic: '', vod_remarks: '全30集', vod_score: '8.4', type_id: 2 }]
            };
          }
          if (apiPath === '/v3/barrage/get') {
            return {
              items: [
                [1, '#50e3c2', 1, 1, '爱看剧场官网：ikju.app'],
                [2, '#ffffffff', 0, 5, '张颂文演技封神！']
              ]
            };
          }
          return {};
        },
        postForm: async (apiPath, form) => {
          window.__cinemaCalls.push({ method: 'POST', apiPath, form });
          // Simulate server's real up1.mp4 placeholder trap for BBA!
          return { code: 1, data: { code: 200, url: 'http://43.248.117.123:4380/up1.mp4' } };
        },
        aiRecommend: async () => ({
          intro: '为你挑选了高分悬疑佳作：',
          picks: [
            {
              title: '谷雨',
              reason: '张颂文高能悬疑反腐大剧，节奏紧凑。',
              vod: { vod_id: 196418, name: '谷雨', pic: '', remarks: '更新至29集', score: '8.9', year: '2026' }
            }
          ]
        })
      };
    });

    await page.goto('https://localhost/');
    await page.locator('#splash').waitFor({ state: 'detached' });

    // 1. Prominent Home Cinema card exists and opens Pocket Cinema
    await page.locator('#home-cinema-mini').waitFor({ state: 'visible' });
    await page.locator('#home-cinema-mini').click();
    assert.equal(await page.locator('#tool-title').innerText(), '口袋影院');
    await page.locator('.cin-card[data-cin-open="196418"]').first().waitFor({ state: 'visible' });

    // 2. Clicking "更多 ›" on 韩剧 shelf jumps straight to Catalog filtered by type_id=2, area=韩国
    await page.locator('[data-cin-more-area="韩国"]').click();
    await page.locator('.cin-grid .cin-card').first().waitFor({ state: 'visible' });
    // Switch to 短剧 (type_id MUST be 23!)
    await page.locator('[data-cat-type="23"]').click();
    await page.waitForTimeout(150);
    const shortCall = await page.evaluate(() => window.__cinemaCalls.find(c => c.apiPath === '/v1/vod/lists' && Number(c.params.type_id) === 23));
    assert.ok(shortCall, 'Short drama category MUST use type_id=23');

    // 3. Rankings tab puts 豆瓣TOP250 first & calls rankingLists with id=5 (separate from type_id)
    await page.locator('[data-cin-mode="rank"]').click();
    await page.locator('.cin-rich-card[data-cin-open="72959"]').waitFor({ state: 'visible' });

    // 4. AI Movie Concierge returns live-matched playable card
    await page.locator('[data-cin-mode="ai"]').click();
    await page.locator('.cin-ai-preset').first().click();
    await page.locator('.cin-ai-intro').waitFor({ state: 'visible' });
    await page.locator('.cin-rich-card[data-cin-open="196418"]').waitFor({ state: 'visible' });

    // 5. Search uses strict `wd` param and sorts exact match《谷雨》first
    await page.fill('#cin-search-input', '谷雨');
    await page.locator('#cin-search-form button[type="submit"]').click();
    const firstSearchTitle = await page.locator('.cin-rich-list .cin-rich-card strong').first().innerText();
    assert.equal(firstSearchTitle, '谷雨');

    // 6. Open Theater Player -> auto-selects direct ffm3u8, rejects BBA up1.mp4 trap!
    await page.locator('.cin-rich-card[data-cin-open="196418"]').first().click();
    await page.locator('#cin-stage').waitFor({ state: 'visible' });
    await page.locator('[data-cin-line="ffm3u8"].active').waitFor({ state: 'visible' });
    // HTML entities in blurb must be cleaned (&nbsp; removed)
    const blurbText = await page.locator('.cin-blurb-text').innerText();
    assert.ok(!blurbText.includes('&nbsp;') && blurbText.includes('高能 悬疑大剧'), `Blurb not cleaned: ${blurbText}`);

    // Click cloud line BBA -> server returns up1.mp4 -> MUST reject & auto-fallback to ffm3u8 with notice!
    await page.locator('[data-cin-line="BBA"]').click();
    await page.locator('.cin-notice').waitFor({ state: 'visible' });
    const noticeTxt = await page.locator('.cin-notice').innerText();
    assert.ok(noticeTxt.includes('占位提示片'), `Expected placeholder fallback notice, got: ${noticeTxt}`);
    await page.locator('[data-cin-line="ffm3u8"].active').waitFor({ state: 'visible' });

    // Favorite toggle + send custom danmaku
    await page.locator('#cin-fav-btn').click();
    assert.ok((await page.locator('#cin-fav-btn').innerText()).includes('已追剧'));
    await page.locator('#cin-act-send-dm').click();
    await page.fill('#cin-dm-input', '口袋影院真丝滑');
    await page.locator('#cin-dm-form button[type="submit"]').click();
    await page.locator('.cin-dm-item').waitFor({ state: 'visible' });

    // 6b. Verify bottom tab bar is hidden in Theater & Fullscreen, and fullscreen fills entire viewport!
    assert.equal(await page.locator('#pocket-nav').isVisible(), false, 'Bottom nav must be hidden in Theater view');
    await page.locator('#cin-fs-btn').click();
    assert.equal(await page.locator('#pocket-nav').isVisible(), false, 'Bottom nav must NEVER appear in Fullscreen');
    const fsBox = await page.locator('#cin-stage').boundingBox();
    assert.equal(Math.round(fsBox.width), 390, 'Fullscreen player must fill full viewport width');
    assert.equal(Math.round(fsBox.height), 844, 'Fullscreen player must fill full viewport height');
    await page.locator('#cin-fs-btn').click();

    // 7. Back button returns smoothly from Theater -> Search -> Browse
    await page.locator('#cin-hud-back').click();
    await page.locator('#cin-search-input').waitFor({ state: 'visible' });

    // 8. Zero horizontal overflow across 320 / 390 / 1280 viewports
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Overflow at ${width}`);
    }

    assert.deepEqual(errors, []);
    console.log('Pocket Cinema E2E passed: Home/Catalog(type=23)/Rank/Search(wd)/AI Concierge/Direct m3u8/up1.mp4 trap guard/Danmaku/Favorites');
  } finally {
    await browser.close();
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
