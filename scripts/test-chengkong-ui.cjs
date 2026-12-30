const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const ui=path.resolve(__dirname,'../android/app/src/main/assets/public');
const out=path.join(process.env.APP_AUDIT_DIR || path.resolve(__dirname,'../release/regression-v1.35'),'screenshots');
async function main(){
  fs.mkdirSync(out,{recursive:true});
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try {
    const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
    const errors=[];let requests=0;
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/*',route=>{
      const u=new URL(route.request().url());
      if(u.host==='fixture.invalid'){requests++;return route.fulfill({status:503,body:'fixture'});}
      const file=path.join(ui,u.pathname==='/'?'index.html':u.pathname);
      if(u.origin!=='https://localhost'||!file.startsWith(ui+path.sep)||!fs.existsSync(file))return route.abort();
      return route.fulfill({path:file});
    });
    await page.addInitScript(()=>{
      const ts=Date.now()-5000;
      const sample={ts,ok:true,measurement:'ttft',latencyMs:1280,ttftMs:1280,contentMs:1280,firstOutputKind:'content',timingVersion:2,status:200};
      localStorage.setItem('frame_relay_v1',JSON.stringify({activeStationId:'a',stations:[{id:'a',name:'我的对话服务',baseUrl:'https://fixture.invalid',apiKey:'test-only',models:['model-alpha','model-beta'],activeModel:'model-alpha'}]}));
      localStorage.setItem('frame_monitor_v1',JSON.stringify({alertDeliveryVersion:2,intervals:{ai:0,http:0},alerts:{ai:false,http:false},services:[
        {id:'a',name:'通用对话',kind:'ai',baseUrl:'https://fixture.invalid',apiKey:'test-only',model:'model-alpha',enabled:true,history:[sample]},
        {id:'b',name:'长文分析',kind:'ai',baseUrl:'https://fixture.invalid',apiKey:'test-only',model:'model-beta',enabled:true,history:[{...sample,ts:ts-1000,latencyMs:7420,ttftMs:7420}]},
        {id:'c',name:'主站',kind:'http',url:'https://fixture.invalid/health',method:'GET',enabled:true,history:[{ts:ts+1,ok:true,measurement:'response',latencyMs:186,status:200}]}
      ]}));
      window.noticeCallback=null;
      window.Capacitor={PluginHeaders:[{name:'MonitorAlerts',methods:[{name:'addListener',rtype:'callback'},{name:'removeListener',rtype:'promise'},{name:'status',rtype:'promise'}]}],
        nativeCallback:(plugin,method,args,callback)=>{if(args.eventName==='openMonitor')window.noticeCallback=callback;return 'notice';},
        nativePromise:async()=>({enabled:true,headsUp:true})};
    });
    await page.goto('https://localhost/');await page.locator('#splash').waitFor({state:'detached'});
    const shot=async name=>{await page.waitForTimeout(250);return page.screenshot({path:path.join(out,name+'.png'),fullPage:true});};
    const nav=async name=>page.locator('[data-pocket='+name+']').click();
    const back=async()=>page.evaluate(()=>window.frameBack());
    const overflow=async()=>assert.deepEqual(await page.evaluate(()=>[document.documentElement,...document.querySelectorAll('#empty-state,#tool-content,.tool-pane,.tile')].filter(n=>n.clientWidth&&n.scrollWidth>n.clientWidth+1).map(n=>n.id||n.className)),[]);
    assert.equal(await page.locator('.brand-name').innerText(),'口袋妖怪');
    assert.equal(await page.locator('#pocket-nav button').count(),5);
    assert.equal(await page.locator('[data-home-latest=ai] b').innerText(),'1.28 s');
    assert.equal(await page.locator('[data-home-latest=http] b').innerText(),'186 ms');
    assert.match(await page.locator('[data-monitor=ai] time').innerText(),/通用对话 · .* 更新/);
    assert.match(await page.locator('[data-monitor=http] time').innerText(),/主站 · .* 更新/);
    assert.equal(await page.locator('.monitor-tile').evaluateAll(ns=>Math.abs(ns[0].getBoundingClientRect().left-ns[1].getBoundingClientRect().left)<2),true);
    await shot('01-home');
    for(const width of [320,360,390,430,800]){
      await page.setViewportSize({width,height:844});await overflow();
      await nav('monitor');await overflow();
      assert.equal(await page.locator('.service-card.state-warn').count(),1);
      assert.equal(await page.locator('#pocket-nav [aria-current]').getAttribute('data-pocket'),'monitor');
      if(width===390)await shot('02-models');
      await page.locator('#monitor-scope-nav [data-scope=http]').click();await overflow();
      assert.doesNotMatch(await page.locator('#tool-content').innerText(),/模型|API Key|首字/);
      if(width===390)await shot('03-sites');
      await page.locator('[data-mon-add=http]').click();
      assert.equal(await page.locator('#svc-apikey,#svc-model').count(),0);
      assert.equal(await page.locator('#monitor-scope-nav').isVisible(),false);
      await back();
      await nav('chat');await overflow();
      assert.equal(await page.locator('#pocket-nav [aria-current]').getAttribute('data-pocket'),'chat');
      await page.locator('#chat-add').click();await overflow();
      assert.equal(await page.locator('[data-choose=chat-camera]').isVisible(),true);
      assert.equal(await page.locator('[data-choose=chat-album]').isVisible(),true);
      if(width===390)await shot('05-attachments');
      await back();
      if(width===390)await shot('04-chat');
      await nav('tools');await overflow();
      if(width===390)await shot('06-tools');
      await page.locator('#tool-content [data-q-tool=days]').click();await overflow();
      await page.locator('#days-open-add').click();await page.locator('#day-title-inp').fill('未保存的日期');
      await page.evaluate(()=>window.noticeCallback({}));
      assert.equal(await page.locator('#tool-stage').getAttribute('data-name'),'monitor');
      await back();assert.equal(await page.locator('#day-title-inp').inputValue(),'未保存的日期');
      assert.equal(await page.locator('#pocket-nav [aria-current]').getAttribute('data-pocket'),'tools');
      await nav('home');
    }
    await page.setViewportSize({width:390,height:844});
    await nav('settings');
    assert.match(await page.locator('#tool-content').innerText(),/澄空/);await overflow();await shot('07-settings');
    assert.equal(await page.locator('#tool-content [data-q-tool=relay]').count(),0);
    await nav('chat');await page.locator('#chat-more-btn').click();await page.locator('#chat-config-btn').click();
    assert.equal(await page.locator('#cfg-st-url').count(),0);
    assert.equal(await page.locator('.station-list').isVisible(),true);await shot('08-services');
    await nav('tools');await page.locator('#tool-content [data-q-tool=gif]').click();await shot('09-gif');
    await Promise.all([page.waitForEvent('filechooser'),page.locator('.chengkong-import [data-q-gif=select]').click()]);
    await page.locator('[data-q-gif=tasks]').click();assert.equal(await page.locator('#tasks').isVisible(),true);
    assert.equal(await page.locator('#pocket-nav').isVisible(),false);await back();
    await nav('tools');await page.locator('#tool-content [data-q-tool=days]').click();await page.locator('#days-open-add').click();
    await page.locator('#day-date-inp').click();await shot('10-calendar');await back();
    assert.equal(requests,0,'Navigation must not call model or website endpoints');
    assert.deepEqual(errors,[]);
    console.log('Chengkong UI passed: live latest metrics, independent scopes, five navigation tabs, unsaved form restoration after alerts, attachment choices, GIF workflow, custom calendar and 320–800px layouts.');
  } finally {await browser.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
