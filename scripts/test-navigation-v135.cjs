const {chromium}=require('playwright');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const ui=path.resolve(__dirname,'../android/app/src/main/assets/public'),out=process.env.APP_AUDIT_DIR || path.resolve(__dirname,'../release/regression-v1.35');
(async()=>{
 fs.mkdirSync(out,{recursive:true});const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true}),errors=[];
  page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>{errors.push('Unexpected native dialog');d.dismiss();});
  await page.route('**/*',route=>{const u=new URL(route.request().url()),file=path.join(ui,u.pathname==='/'?'index.html':u.pathname);if(u.origin!=='https://localhost'||!file.startsWith(ui+path.sep)||!fs.existsSync(file))return route.abort();return route.fulfill({path:file});});
  await page.addInitScript(()=>{
   if(sessionStorage.getItem('seeded'))return;sessionStorage.setItem('seeded','1');
   const now=Date.now(),sample=(ms,ts)=>({ok:true,ts,latencyMs:ms,measurement:'ttft',timingVersion:2,ttftMs:ms,firstOutputKind:'content'});
   localStorage.setItem('frame_relay_v1',JSON.stringify({activeStationId:'b',stations:[
    {id:'a',name:'服务甲',baseUrl:'https://fixture.invalid',apiKey:'private-fixture-key',activeModel:'alpha',models:['alpha'],chatId:'older',threads:[{id:'older',title:'旧话题',updated:now-10000,messages:[{role:'user',content:'旧的问题',ts:now-10000}]},{id:'latest',title:'继续检查接口',updated:now,messages:[{role:'user',content:'继续检查接口',ts:now-1},{role:'assistant',content:'已经整理好排查步骤',ts:now}]}]},
    {id:'b',name:'服务乙',baseUrl:'https://fixture.invalid',apiKey:'second-fixture-key',activeModel:'beta',models:['beta'],threads:[]}
   ]}));
   localStorage.setItem('frame_monitor_v1',JSON.stringify({intervals:{ai:0,http:0},alertDeliveryVersion:2,alerts:{ai:false,http:false},services:[
    {id:'m1',name:'对话服务',kind:'ai',baseUrl:'https://fixture.invalid',apiKey:'private-fixture-key',model:'alpha',enabled:true,history:[sample(1280,now)]},
    {id:'m2',name:'推理服务',kind:'ai',baseUrl:'https://fixture.invalid',apiKey:'private-fixture-key',model:'beta',enabled:true,history:[sample(6500,now-1)]},
    {id:'m3',name:'备用服务',kind:'ai',baseUrl:'https://fixture.invalid',apiKey:'private-fixture-key',model:'gamma',enabled:true,history:[sample(12000,now-2)]},
    {id:'w',name:'官网',kind:'http',url:'https://fixture.invalid/health',enabled:true,history:[{ok:true,ts:now,latencyMs:180,measurement:'response'}]}
   ]}));
  });
  const nav=async name=>{await page.locator('[data-pocket='+name+']').click();await page.waitForTimeout(150);assert.equal(await page.locator('#pocket-nav [aria-current]').getAttribute('data-pocket'),name);};
  const overflow=async()=>assert.deepEqual(await page.evaluate(()=>[document.documentElement,...document.querySelectorAll('#empty-state,#tool-content,.tool-pane')].filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+1).map(e=>e.id||e.className)),[]);
  await page.goto('https://localhost/');await page.locator('#splash').waitFor({state:'detached'});
  assert.deepEqual(await page.locator('#pocket-nav button').allTextContents(),['首页','监控','对话','工具','设置']);
  assert.equal(await page.locator('#home-settings,.daily-list,[data-home-relay=probe],[data-home-relay=config]').count(),0);
  assert.equal(await page.locator('#home-thread-title').innerText(),'继续检查接口');
  assert.match(await page.locator('[data-monitor=ai] .monitor-info small').innerText(),/1 正常 · 1 偏慢 · 1 异常/);
  assert.equal(await page.locator('[data-home-latest=ai] b').innerText(),'1.28 s');
  const shot=async name=>{await page.waitForTimeout(250);await page.screenshot({path:path.join(out,'sample-'+name+'.png')});};
  const homeTiles=page.locator('.home-monitor-stack .monitor-tile,#home-gif');
  assert.deepEqual(await homeTiles.evaluateAll(nodes=>nodes.map(n=>getComputedStyle(n).backgroundColor)),['rgb(228, 235, 243)','rgb(233, 239, 229)','rgb(241, 230, 204)']);
  assert.equal(await page.locator('.home-inner>img,.home-overview,.home-inner>canvas').count(),0);
  assert.deepEqual(await page.locator('.home-tool-row').evaluateAll(items=>items.map(n=>n.dataset.tool)),['days','qrflow','vault','score']);
  await shot('home');
  await page.locator('#home-gif').click();
  assert.equal(await page.locator('.chengkong-import').isVisible(),true);
  await nav('home');
  await page.locator('.monitor-tile[data-monitor=ai]').click();
  assert.equal(await page.locator('.summary-count b').innerText(),'2 / 3');
  assert.equal(await page.locator('.service-card.state-err .latest-latency b').innerText(),'12');
  assert.equal(await page.locator('.service-card .svc-details:visible').count(),0);
  await shot('models');
  await page.locator('#monitor-adjust').click();
  assert.equal(await page.locator('.interval-pills').isVisible(),true);
  await page.locator('#monitor-adjust').click();
  await page.locator('.svc-more').last().click();
  assert.equal(await page.locator('.svc-details:visible [data-svc-edit]').count(),1);
  await page.locator('.svc-more').first().click();
  assert.equal(await page.locator('.svc-details:visible').count(),1);
  await page.locator('#monitor-scope-nav [data-scope=http]').click();
  assert.equal(await page.locator('.service-card .latest-latency b').innerText(),'180');
  await shot('site');await nav('home');
  await page.locator('#home-continue').click();
  await shot('chat');
  assert.match(await page.locator('#tool-content').innerText(),/已经整理好排查步骤/);
  const state=await page.evaluate(()=>JSON.parse(localStorage.getItem('frame_relay_v1')));
  assert.equal(state.activeStationId,'a');assert.equal(state.stations[0].chatId,'latest');
  await page.locator('#relay-chat-input').fill('保留未发送草稿');await nav('settings');await nav('chat');
  assert.equal(await page.locator('#relay-chat-input').inputValue(),'保留未发送草稿');
  await nav('tools');assert.equal(await page.locator('#tool-directory [data-q-tool]').count(),5);
  await page.locator('#tool-search').fill('计分');assert.deepEqual(await page.locator('#tool-directory [data-q-tool]').evaluateAll(es=>es.map(e=>e.dataset.qTool)),['score']);
  await page.locator('#tool-search').fill('不存在');assert.equal(await page.locator('#tool-no-results').isVisible(),true);
  await page.locator('#tool-search').fill('');await page.locator('#tool-directory [data-q-tool=qrflow]').click();
  await nav('tools');await page.locator('#tool-directory [data-q-tool=days]').click();
  await nav('tools');await page.locator('#tool-directory [data-q-tool=score]').click();
  await nav('home');assert.deepEqual(await page.locator('#home-recents [data-q-tool]').evaluateAll(es=>es.map(e=>e.dataset.qTool)),['score','days']);
  await page.reload();await page.locator('#splash').waitFor({state:'detached'});assert.equal(await page.locator('#home-recents [data-q-tool]').count(),2);
  await page.screenshot({path:path.join(out,'navigation-home.png')});
  for(const width of [320,360,390,430,800]){
   await page.setViewportSize({width,height:844});await nav('home');await overflow();await nav('tools');await overflow();await nav('settings');await overflow();
  }
  await page.setViewportSize({width:390,height:844});
  for(const name of ['notices','background','appearance','about']){
   await page.locator('[data-q-tool='+name+']').click();await overflow();assert.equal(await page.locator('#pocket-nav [aria-current]').getAttribute('data-pocket'),'settings');
   await page.evaluate(()=>window.frameBack());assert.equal(await page.locator('#tool-stage').getAttribute('data-name'),'settings');
  }
  await page.locator('[data-q-tool=storage]').click();await page.locator('[data-manage-chats]').waitFor();await overflow();
  assert.match(await page.locator('#storage-details').innerText(),/2 个会话 · 0 个附件/);assert.match(await page.locator('#storage-details').innerText(),/4 条记录/);
  const before=await page.evaluate(()=>({relay:localStorage.getItem('frame_relay_v1'),monitor:localStorage.getItem('frame_monitor_v1')}));
  await page.locator('#clear-tool-recents').click();await page.locator('.action-dialog [data-dismiss]').click();
  assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('pocket.tool-usage.v1')).length),4);
  await page.locator('#clear-tool-recents').click();await page.locator('.action-dialog [data-accept]').click();
  assert.equal(await page.evaluate(()=>localStorage.getItem('pocket.tool-usage.v1')),null);
  assert.deepEqual(await page.evaluate(()=>({relay:localStorage.getItem('frame_relay_v1'),monitor:localStorage.getItem('frame_monitor_v1')})),before);
  assert.doesNotMatch(await page.locator('body').innerText(),/private-fixture-key|second-fixture-key/);
  await page.screenshot({path:path.join(out,'navigation-storage.png')});
  await page.locator('[data-manage-chats]').click();assert.equal(await page.locator('#chat-sheet').isVisible(),true);
  await page.evaluate(()=>window.frameBack());await nav('home');assert.equal(await page.locator('#home-recents [data-q-tool]').count(),0);
  assert.deepEqual(errors,[]);console.log('Five tabs, latest service counts, exact conversation resume, draft preservation, five-tool search, two persistent recents, settings subpage returns, storage totals and safe confirmed recent clearing passed at 320–800px.');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
