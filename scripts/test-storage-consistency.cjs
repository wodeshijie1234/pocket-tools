const {clickEntry}=require('./ui-navigation.cjs');
// Regression tests use isolated storage, simulated failures and blocked external network.
const {chromium} = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const assets = path.join(root, 'android/app/src/main/assets/public');
const version = JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8')).version.split('.').slice(0,2).join('.');
const output = process.env.APP_AUDIT_DIR || path.join(root, 'release/regression-v'+version);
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
  fs.writeFileSync(path.join(output,'storage-results.json'),JSON.stringify(findings,null,2));
  console.log(JSON.stringify(finding));
}
async function main() {
  const browser = await chromium.launch({channel:'chrome',headless:true});
  try {
    const day = {id:'day',title:'测试日子',date:'2027-01-03',repeat:'none',tone:'champagne',pinned:true};
    {
      const {page,context,errors} = await fixture(browser,{'frame_days_v1':[day]});
      await start(page);
      await clickEntry(page,'[data-tool="days"]');
      assert.equal(await page.locator('.days-giant-num strong').innerText(),'2');
      await page.locator('[data-edit-day="day"]').click();
      await page.locator('#day-title-inp').fill('跨天保留的草稿');
      await page.locator('#day-date-inp').click();
      await page.locator('[data-day="2027-01-04"]').click();
      await page.evaluate(() => {auditNow = new Date(2027,0,2,0,1).getTime(); window.dispatchEvent(new Event('frame-resume')); document.dispatchEvent(new Event('visibilitychange'));});
      const home = await page.locator('#b-day').textContent();
      const detail = await page.locator('.days-giant-num strong').innerText();
      assert.match(home,/剩 1 天/);
      assert.equal(detail,'1');
      assert.equal(await page.locator('.day-tile-num b').innerText(),'1');
      assert.equal(await page.locator('#day-title-inp').inputValue(),'跨天保留的草稿');
      assert.ok(await page.locator('.calendar-dialog[open]').isVisible());
      await page.locator('.calendar-dialog[open] [data-accept]').click();
      assert.equal(await page.locator('#day-date-inp').textContent(),'2027-01-04');
      await record(page,'days-midnight-refreshed',{passed:true,actualDetailDays:Number(detail),home,calendarAndDraftPreserved:true});
      await page.locator('#tool-back').click();
      await page.locator('#tool-back').click();
      await clickEntry(page,'[data-tool="days"]');
      assert.equal(await page.locator('.days-giant-num strong').innerText(),'1');
      assert.deepEqual(errors,[]);
      await context.close();
    }
    {
      const {page,context,errors} = await fixture(browser,{'frame_days_v1':[day,{...day,id:'second',title:'第二个日子',pinned:false}]});
      await start(page);
      await clickEntry(page,'[data-tool="days"]');
      await page.locator('[data-edit-day="day"]').click();
      await page.locator('#day-title-inp').fill('尚未保存的新标题');
      await page.evaluate(() => blockedKeys=['frame_days_v1']);
      await page.locator('#days-add-form button[type="submit"]').click();
      const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('frame_days_v1'))[0].title);
      assert.equal(stored,'测试日子');
      assert.equal(await page.locator('[data-day-id="day"] strong').innerText(),'测试日子');
      assert.equal(await page.locator('#day-title-inp').inputValue(),'尚未保存的新标题');
      assert.equal(await page.locator('#days-add-form').count(),1);
      await page.evaluate(() => blockedKeys=[]);
      await page.locator('#days-add-form button[type="submit"]').click();
      assert.equal(await page.locator('[data-day-id="day"] strong').innerText(),'尚未保存的新标题');
      assert.equal(await page.locator('#days-add-form').count(),0);
      await page.evaluate(() => blockedKeys=['frame_days_v1']);
      await page.locator('[data-pin-day="second"]').click();
      assert.equal(await page.locator('[data-pin-day="day"]').textContent(),'已顶');
      await page.locator('[data-del-day="second"]').click();
      await page.locator('.action-dialog[open] [data-accept]').click();
      assert.equal(await page.locator('[data-day-id="second"]').count(),1);
      await page.locator('#days-open-add').click();
      await page.locator('#day-title-inp').fill('新增草稿');
      await page.locator('#days-add-form button[type="submit"]').click();
      assert.equal(await page.locator('#day-title-inp').inputValue(),'新增草稿');
      assert.equal(await page.locator('.day-tile').count(),2);
      await page.evaluate(() => blockedKeys=[]);
      await page.locator('#days-add-form button[type="submit"]').click();
      assert.equal(await page.locator('.day-tile').count(),3);
      await page.locator('[data-del-day="second"]').click();
      await page.locator('.action-dialog[open] [data-accept]').click();
      await page.waitForFunction(() => !document.querySelector('[data-day-id="second"]'));
      assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('frame_days_v1')).length),2);
      await record(page,'days-save-recovery',{passed:true,editDraftRetained:true,addPinDeleteFailuresPreservedState:true,retrySaved:true});
      assert.deepEqual(errors,[]);
      await context.close();
    }
    {
      const score={players:[{id:'a',name:'甲',score:0},{id:'b',name:'乙',score:0}],logs:[]};
      const {page,context,errors} = await fixture(browser,{'frame_score_v1':score});
      await start(page);
      await clickEntry(page,'[data-tool="score"]');
      await page.evaluate(() => blockedKeys=['frame_score_v1']);
      await page.locator('[data-pstep="a:10"]').click();
      assert.equal(await page.locator('.player-score').first().innerText(),'0');
      const stored=await page.evaluate(() => JSON.parse(localStorage.getItem('frame_score_v1')).players[0].score);
      assert.equal(stored,0);
      await page.evaluate(() => blockedKeys=[]);
      await page.locator('[data-pstep="a:10"]').click();
      assert.equal(await page.locator('.player-score').first().innerText(),'+10');
      await page.evaluate(() => blockedKeys=['frame_score_v1']);
      await page.locator('#sc-undo').click();
      assert.equal(await page.locator('.player-score').first().innerText(),'+10');
      for (const selector of ['#sc-reset','[data-players="4"]']) {
        await page.locator(selector).click();
        await page.locator('.action-dialog[open] [data-accept]').click();
        assert.equal(await page.locator('.player-score').first().innerText(),'+10');
        assert.equal(await page.locator('.player-card').count(),2);
      }
      await page.locator('#sc-add-player').click();
      assert.equal(await page.locator('.player-card').count(),2);
      await page.locator('[data-pname="a"]').fill('未保存名称');
      await page.locator('[data-pname="a"]').blur();
      assert.equal(await page.locator('[data-pname="a"]').inputValue(),'甲');
      await page.locator('#sc-open-round').click();
      await page.locator('[data-round-pid="a"]').fill('-3');
      await page.locator('[data-round-pid="b"]').fill('3');
      await page.locator('#sc-round-form button[type="submit"]').click();
      assert.equal(await page.locator('[data-round-pid="a"]').inputValue(),'-3');
      assert.deepEqual(await page.locator('.player-score').allInnerTexts(),['+10','0']);
      await page.evaluate(() => blockedKeys=[]);
      await page.locator('#sc-round-form button[type="submit"]').click();
      assert.deepEqual(await page.locator('.player-score').allInnerTexts(),['+7','+3']);
      assert.equal(await page.locator('#sc-round-form').count(),0);
      await page.locator('#sc-add-player').click();
      await page.evaluate(() => blockedKeys=['frame_score_v1']);
      await page.locator('[data-pdel]').last().click();
      assert.equal(await page.locator('.player-card').count(),3);
      await page.evaluate(() => blockedKeys=[]);
      await page.locator('#sc-reset').click();
      await page.locator('.action-dialog[open] [data-accept]').click();
      await page.waitForFunction(() => document.querySelector('.player-score').textContent==='0');
      assert.deepEqual(await page.locator('.player-score').allInnerTexts(),['0','0','0']);
      assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('frame_score_v1')).logs.length),0);
      await record(page,'score-save-recovery',{passed:true,failedActionsRolledBack:true,batchInputRetained:true,retrySaved:true});
      assert.deepEqual(errors,[]);
      await context.close();
    }
    for (const mode of ['delete','clear','station']) {
      const file={id:'audit-text-file',name:'audit-note.txt',size:8,kind:'text'};
      const relay={activeStationId:'station',subTab:'chat',probeResults:{},stations:[{
        id:'station',name:'模拟接口',apiKey:'demo-only',baseUrl:'https://fixture.invalid',activeModel:'fixture',models:['fixture'],probeModels:[],chatId:'thread-one',
        threads:[{id:'thread-one',title:'带附件的会话',updated:2,messages:[{id:'m1',role:'user',content:'测试附件',files:[file],ts:1},{id:'m2',role:'assistant',content:'已收到',ts:2}]},{id:'thread-two',title:'另一个会话',updated:1,messages:[]}]
      },{id:'station-two',name:'备用接口',apiKey:'demo-only',baseUrl:'https://second.invalid',activeModel:'fixture',models:['fixture'],probeModels:[]}]};
      const {page,context,errors} = await fixture(browser,{'frame_relay_v1':relay});
      await page.goto('https://localhost/blank');
      await page.evaluate(async file => {const {storeFiles}=await import('/audit-chat-files.js');await storeFiles([{...file,data:'testdata'}]);},file);
      await start(page);
      await clickEntry(page,'[data-home-relay="chat"]');
      await page.evaluate(() => blockedKeys=['frame_relay_v1']);
      const remove=async()=>{
        if(mode==='delete') {
          if(!await page.locator('#chat-sheet[open]').count()) await page.locator('#chat-list-btn').click();
          await page.locator('.thread-row').filter({has:page.locator('[data-thread="thread-one"]')}).locator('[data-delete]').click();
        } else if(mode==='clear') { await page.locator('#chat-more-btn').click(); await page.locator('#relay-clear-chat').click(); }
        else await page.locator('#relay-del-station').click();
        await page.locator('.action-dialog[open] [data-accept]').click();
        await page.waitForFunction(() => !document.querySelector('.action-dialog[open]'));
      };
      if(mode==='station') {
        await page.locator('#chat-more-btn').click();
        await page.locator('#chat-config-btn').click();
        await page.locator('[data-edit-station="station"]').click();
        await page.locator('#cfg-st-name').fill('未保存的接口');
        await page.locator('#cfg-save-btn').click();
        assert.ok(await page.locator('#cfg-save-btn').isVisible());
        assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('frame_relay_v1')).stations[0].name),'模拟接口');
      }
      await remove();
      assert.ok(await page.evaluate(async () => {const {readFile}=await import('/audit-chat-files.js');return !!(await readFile('audit-text-file'));}));
      const persisted=await page.evaluate(() => JSON.parse(localStorage.getItem('frame_relay_v1')).stations[0].threads);
      assert.ok(persisted.some(t=>t.id==='thread-one' && t.messages[0].files[0].id==='audit-text-file'));
      if(mode==='delete') assert.equal(await page.locator('[data-thread="thread-one"]').count(),1);
      if(mode==='clear') assert.equal(await page.locator('.chat-bubble').count(),2);
      if(mode==='station') assert.ok(await page.locator('#relay-del-station').isVisible());
      await page.evaluate(() => blockedKeys=[]);
      await remove();
      await page.waitForFunction(async () => {const {readFile}=await import('/audit-chat-files.js');return !(await readFile('audit-text-file'));});
      const saved=await page.evaluate(() => JSON.parse(localStorage.getItem('frame_relay_v1')));
      if(mode==='station') assert.ok(!saved.stations.some(st=>st.id==='station'));
      else if(mode==='delete') assert.ok(!saved.stations[0].threads.some(t=>t.id==='thread-one'));
      else assert.deepEqual(saved.stations[0].threads.find(t=>t.id==='thread-one').messages,[]);
      await record(page,'chat-'+mode+'-recovery',{passed:true,failedRemovalRetainedAttachment:true,retryRemovedAttachment:true});
      await page.reload();
      await page.locator('#splash').waitFor({state:'detached'});
      await clickEntry(page,'[data-home-relay="chat"]');
      assert.equal(await page.locator('[data-open-file="audit-text-file"]').count(),0);
      assert.deepEqual(errors,[]);
      await context.close();
    }
  } finally {await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
