// Reproduce edge cases using isolated storage, fixed time and blocked external network.
const {chromium} = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const assets = path.join(root, 'android/app/src/main/assets/public');
const output = path.join(root, 'release/audit-2026-12-21');
const findings = [];

async function fixture(browser, seed) {
  const context = await browser.newContext({viewport:{width:390,height:844},hasTouch:true});
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'https://localhost') return route.abort();
    if (url.pathname === '/blank') return route.fulfill({body:'<!doctype html><title>Audit fixture</title>',contentType:'text/html'});
    if (url.pathname === '/audit-chat-files.js') return route.fulfill({path:path.join(root,'android-ui/src/chat-files.js'),contentType:'text/javascript'});
    const file = path.join(assets, url.pathname === '/' ? 'index.html' : url.pathname);
    if (!file.startsWith(assets+path.sep) || !fs.existsSync(file)) return route.abort();
    return route.fulfill({path:file});
  });
  await page.addInitScript(seed => {
    const NativeDate = Date;
    window.auditNow = new NativeDate(2027,0,1,23,59,0).getTime();
    window.Date = class extends NativeDate {
      constructor(...args) {super(...(args.length ? args : [window.auditNow]));}
      static now() {return window.auditNow;}
    };
    if (!sessionStorage.getItem('audit-seeded')) {
      for (const [key,value] of Object.entries(seed)) localStorage.setItem(key,JSON.stringify(value));
      sessionStorage.setItem('audit-seeded','1');
    }
    window.blockedKeys = [];
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key,value) {
      if (this === localStorage && window.blockedKeys.includes(key)) throw new DOMException('Simulated storage quota','QuotaExceededError');
      return setItem.call(this,key,value);
    };
    window.Capacitor = {
      PluginHeaders:[{name:'GifQueue',methods:['status','dismiss','submit'].map(name=>({name,rtype:'promise'}))}],
      nativePromise:async () => ({jobs:[]})
    };
  }, seed);
  return {context,page,errors};
}
async function start(page) {
  await page.goto('https://localhost/');
  await page.locator('#splash').waitFor({state:'detached'});
}
async function record(page,id,detail) {
  fs.mkdirSync(output,{recursive:true});
  const screenshot = id+'.png';
  await page.screenshot({path:path.join(output,screenshot)});
  const finding = {id,...detail,screenshot};
  findings.push(finding);
  fs.writeFileSync(path.join(output,'edge-findings.json'),JSON.stringify(findings,null,2));
  console.log(JSON.stringify(finding));
}
async function main() {
  const browser = await chromium.launch({channel:'chrome',headless:true});
  try {
    const day = {id:'day',title:'测试日子',date:'2027-01-03',repeat:'none',tone:'champagne',pinned:true};
    {
      const {page,context,errors} = await fixture(browser,{'frame_days_v1':[day]});
      await start(page);
      await page.locator('[data-tool="days"]').click();
      assert.equal(await page.locator('.days-giant-num strong').innerText(),'2');
      await page.evaluate(() => {auditNow = new Date(2027,0,2,0,1).getTime(); window.dispatchEvent(new Event('frame-resume')); document.dispatchEvent(new Event('visibilitychange'));});
      const home = await page.locator('#b-day').textContent();
      const detail = await page.locator('.days-giant-num strong').innerText();
      assert.match(home,/剩 1 天/);
      assert.equal(detail,'2');
      await record(page,'days-midnight-stale',{expectedDays:1,actualDetailDays:Number(detail),home});
      await page.locator('#tool-back').click();
      await page.locator('[data-tool="days"]').click();
      assert.equal(await page.locator('.days-giant-num strong').innerText(),'1');
      assert.deepEqual(errors,[]);
      await context.close();
    }
    {
      const {page,context,errors} = await fixture(browser,{'frame_days_v1':[day]});
      await start(page);
      await page.locator('[data-tool="days"]').click();
      await page.locator('[data-edit-day="day"]').click();
      await page.locator('#day-title-inp').fill('尚未保存的新标题');
      await page.evaluate(() => blockedKeys=['frame_days_v1']);
      await page.locator('#days-add-form button[type="submit"]').click();
      const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('frame_days_v1'))[0].title);
      assert.equal(stored,'测试日子');
      assert.equal(await page.locator('.day-tile strong').innerText(),'尚未保存的新标题');
      assert.equal(await page.locator('#days-add-form').count(),0);
      await record(page,'days-failed-save',{expected:'Keep the edit form or restore saved data',storedTitle:stored,displayedTitle:'尚未保存的新标题',formClosed:true});
      assert.deepEqual(errors,[]);
      await context.close();
    }
    {
      const score={players:[{id:'a',name:'甲',score:0},{id:'b',name:'乙',score:0}],logs:[]};
      const {page,context,errors} = await fixture(browser,{'frame_score_v1':score});
      await start(page);
      await page.locator('[data-tool="score"]').click();
      await page.evaluate(() => blockedKeys=['frame_score_v1']);
      await page.locator('[data-pstep="a:10"]').click();
      assert.equal(await page.locator('.player-score').first().innerText(),'+10');
      const stored=await page.evaluate(() => JSON.parse(localStorage.getItem('frame_score_v1')).players[0].score);
      assert.equal(stored,0);
      await record(page,'score-failed-save',{expected:'Restore saved score or explicitly mark unsaved state',displayedScore:10,storedScore:stored});
      assert.deepEqual(errors,[]);
      await context.close();
    }
    {
      const file={id:'audit-text-file',name:'audit-note.txt',size:8,kind:'text'};
      const relay={activeStationId:'station',subTab:'chat',probeResults:{},stations:[{
        id:'station',name:'模拟接口',apiKey:'demo-only',baseUrl:'https://fixture.invalid',activeModel:'fixture',models:['fixture'],probeModels:[],chatId:'thread-one',
        threads:[{id:'thread-one',title:'带附件的会话',updated:2,messages:[{id:'m1',role:'user',content:'测试附件',files:[file],ts:1},{id:'m2',role:'assistant',content:'已收到',ts:2}]},{id:'thread-two',title:'另一个会话',updated:1,messages:[]}]
      }]};
      const {page,context,errors} = await fixture(browser,{'frame_relay_v1':relay});
      await page.goto('https://localhost/blank');
      await page.evaluate(async file => {const {storeFiles}=await import('/audit-chat-files.js');await storeFiles([{...file,data:'testdata'}]);},file);
      await start(page);
      await page.locator('[data-home-relay="chat"]').click();
      await page.locator('#chat-list-btn').click();
      await page.evaluate(() => blockedKeys=['frame_relay_v1']);
      await page.locator('.thread-row').filter({has:page.locator('[data-thread="thread-one"]')}).locator('[data-delete]').click();
      await page.locator('.action-dialog[open] [data-accept]').click();
      await page.waitForFunction(async () => {const {readFile}=await import('/audit-chat-files.js');return !(await readFile('audit-text-file'));});
      const persisted=await page.evaluate(() => JSON.parse(localStorage.getItem('frame_relay_v1')).stations[0].threads);
      assert.ok(persisted.some(t=>t.id==='thread-one' && t.messages[0].files[0].id==='audit-text-file'));
      await record(page,'chat-delete-failed-save',{expected:'Do not delete attachment until conversation deletion is persisted',persistedThreadStillReferencesAttachment:true,attachmentDeleted:true});
      await page.reload();
      await page.locator('#splash').waitFor({state:'detached'});
      await page.locator('[data-home-relay="chat"]').click();
      await page.locator('#chat-list-btn').click();
      assert.equal(await page.locator('[data-thread="thread-one"]').count(),1);
      await page.locator('[data-thread="thread-one"]').click();
      await page.locator('[data-open-file="audit-text-file"]').click();
      await page.waitForFunction(() => document.querySelector('#toast').innerText.includes('该附件已不可用'));
      assert.deepEqual(errors,[]);
      await context.close();
    }
  } finally {await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
