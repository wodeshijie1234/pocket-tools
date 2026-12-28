const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const ui=path.resolve(__dirname,'../android/app/src/main/assets/public');
const out=process.env.APP_AUDIT_DIR || path.resolve(__dirname,'../release/regression-v1.30');
async function main(){
  fs.mkdirSync(out,{recursive:true});
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
    const errors=[];page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/*',route=>{
      const url=new URL(route.request().url()),file=path.join(ui,url.pathname==='/'?'index.html':url.pathname);
      if(url.origin!=='https://localhost'||!file.startsWith(ui+path.sep)||!fs.existsSync(file))return route.abort();
      return route.fulfill({path:file});
    });
    await page.addInitScript(()=>{
      if (localStorage.getItem('timing-fixture-updated')==='true') return;
      const ts=Date.now()-10000;
      const service={id:'own',name:'当前模型',kind:'ai',baseUrl:'https://fixture.invalid',apiKey:'account-a',model:'tiny',enabled:true,
        history:[{ts,ok:true,latencyMs:600,measurement:'ttft'},
          {ts:ts+1,ok:false,latencyMs:20000,measurement:'elapsed'},
          {ts:ts+2,ok:true,latencyMs:9000,measurement:'response'},
          {ts:ts+3,ok:true,latencyMs:1200,ttftMs:1200,contentMs:6500,reasoningMs:1200,firstOutputKind:'reasoning',
            headerMs:200,totalMs:7200,timingVersion:2,measurement:'ttft',note:'模型响应正常',source:'background'}]};
      localStorage.setItem('frame_relay_v1',JSON.stringify({activeStationId:'a',stations:[{
        id:'a',name:'当前站点',baseUrl:service.baseUrl,apiKey:service.apiKey,activeModel:'tiny',models:['tiny']
      }]}));
      localStorage.setItem('frame_monitor_v1',JSON.stringify({alertDeliveryVersion:2,intervals:{ai:0,http:0},alerts:{ai:false,http:false},services:[service,
        {...service,id:'other',name:'其他账号',apiKey:'account-b',enabled:false,history:[{ts:ts+4,ok:true,latencyMs:50,measurement:'ttft'}]}]}));
    });
    await page.goto('https://localhost/');await page.locator('#splash').waitFor({state:'detached'});
    assert.equal(await page.locator('[data-home-latest=ai] b').innerText(),'1.2 s');
    await page.locator('[data-monitor=ai]').click();
    const card=page.locator('.service-card').filter({hasText:'当前模型'});
    assert.match(await card.locator('.latest-latency').innerText(),/1\.2\s*s\s*思考首字/);
    await card.locator('.svc-more').click();
    assert.match(await card.innerText(),/平均首字 900ms/);
    assert.match(await card.locator('.svc-exact').filter({hasText:'平均首字'}).innerText(),/思考首字 1200ms/);
    assert.match(await card.locator('.svc-timing-note').innerText(),/响应头 200ms · 正文首字 6500ms · 总耗时 7200ms/);
    assert.match(await card.locator('.svc-last-note').innerText(),/后台/);
    for(const width of [320,360,390,550]){
      await page.setViewportSize({width,height:844});
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'Viewport width '+width);
      assert.equal(await page.locator('#tool-content').evaluate(el=>el.scrollWidth<=el.clientWidth+1),true,'Tool width '+width);
    }
    await page.setViewportSize({width:390,height:844});
    await page.screenshot({path:path.join(out,'monitor-timing.png'),fullPage:true});
    await page.evaluate(()=>{
      const state=JSON.parse(localStorage.getItem('frame_monitor_v1'));
      state.services[0].history.push({ts:Date.now(),ok:true,status:200,measurement:'ttft',timingVersion:2,
        latencyMs:1200,ttftMs:1200,reasoningMs:1200,contentMs:0,firstOutputKind:'reasoning',
        firstEventMs:210,headerMs:150,totalMs:1201,probeMode:'first-output',source:'foreground'});
      localStorage.setItem('frame_monitor_v1',JSON.stringify(state));
      localStorage.setItem('timing-fixture-updated','true');
    });
    await page.reload();await page.locator('#splash').waitFor({state:'detached'});
    assert.equal(await page.locator('[data-home-latest=ai] b').innerText(),'1.2 s');
    await page.locator('[data-monitor=ai]').click();
    const firstOutputCard=page.locator('.service-card').filter({hasText:'当前模型'});
    await firstOutputCard.locator('.svc-more').click();
    assert.match(await firstOutputCard.getAttribute('class'),/state-ok/);
    assert.match(await firstOutputCard.locator('.svc-timing-note').innerText(),/首个数据帧 210ms/);
    assert.match(await firstOutputCard.locator('.svc-timing-note').innerText(),/收到思考首字后结束探测/);
    assert.doesNotMatch(await firstOutputCard.locator('.svc-timing-note').innerText(),/未收到正文/);
    await page.screenshot({path:path.join(out,'monitor-first-output.png'),fullPage:true});
    assert.deepEqual(errors,[]);
    console.log('Timing UI passed: account isolation, latest reasoning value, first data frame, first-output completion, preserved history, correct mean and 320–550px layouts.');
  }finally{await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
