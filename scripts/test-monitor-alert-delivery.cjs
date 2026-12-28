const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const ui=path.resolve(__dirname,'../android/app/src/main/assets/public');

async function main(){
  const browser=await chromium.launch({channel:'chrome',headless:true});
  let healthy=false;
  try{
    const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/*',route=>{
      const url=new URL(route.request().url());
      if(url.host==='fixture.invalid')return route.fulfill(healthy
        ? {contentType:'text/event-stream',body:'data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n'}
        : {status:503,json:{error:{message:'fixture offline'}}});
      const file=path.join(ui,url.pathname==='/'?'index.html':url.pathname);
      if(url.origin!=='https://localhost'||!file.startsWith(ui+path.sep)||!fs.existsSync(file))return route.abort();
      return route.fulfill({path:file});
    });
    await page.addInitScript(()=>{
      localStorage.setItem('frame_monitor_v1',JSON.stringify({intervals:{ai:0,http:0},alerts:{ai:true,http:true},services:[{
        id:'model',name:'fixture',kind:'ai',baseUrl:'https://fixture.invalid',apiKey:'test-only',model:'tiny',enabled:true,
        alertedRed:true,history:[{ts:Date.now()-1000,ok:false,status:503,latencyMs:10}]
      }]}));
      window.noticeEnabled=false;window.attempts=[];window.posts=[];window.holdNotice=false;window.syncCalls=0;
      window.Capacitor={PluginHeaders:[
        {name:'MonitorBackground',methods:[{name:'sync',rtype:'promise'}]},
        {name:'MonitorAlerts',methods:[{name:'addListener',rtype:'callback'},...['status','authorize','post','removeListener'].map(name=>({name,rtype:'promise'}))]}
      ],nativeCallback:()=>String(Math.random()),nativePromise:async(plugin,method,args)=>{
        if(plugin==='MonitorBackground'){
          window.syncCalls++;
          return JSON.parse(JSON.stringify({services:args.state.services,schedules:{ai:{enabled:false},http:{enabled:false}}}));
        }
        if(method==='post'){
          window.attempts.push(args);
          if(window.holdNotice)await new Promise(resolve=>window.releaseNotice=resolve);
          if(window.noticeEnabled)window.posts.push(args);
          return {sent:window.noticeEnabled};
        }
        return {enabled:window.noticeEnabled,canRequest:false,headsUp:window.noticeEnabled};
      }};
    });
    await page.goto('https://localhost/');
    await page.locator('#splash').waitFor({state:'detached'});
    const stored=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('frame_monitor_v1')));
    assert.equal((await stored()).alertDeliveryVersion,2);
    assert.equal((await stored()).services[0].alertedRed,false,'Legacy unconfirmed acknowledgement is reset');
    await page.locator('[data-monitor=ai]').click();
    const run=async()=>{
      const count=(await stored()).services[0].history.length;
      await page.locator('.svc-more').click();await page.locator('[data-svc-ping]').click();
      await page.waitForFunction(n=>JSON.parse(localStorage.getItem('frame_monitor_v1')).services[0].history.length>n,count);
    };
    await run();
    await page.waitForFunction(()=>window.attempts.length===1);
    assert.equal((await stored()).services[0].alertedRed,false);
    await run();
    await page.waitForFunction(()=>window.attempts.length===2);
    assert.equal(await page.evaluate(()=>window.posts.length),0);
    await page.evaluate(()=>window.noticeEnabled=true);
    await run();
    await page.waitForFunction(()=>JSON.parse(localStorage.getItem('frame_monitor_v1')).services[0].alertedRed);
    assert.equal(await page.evaluate(()=>window.posts.length),1,'Pending red is sent when notification permission returns');
    const attempts=await page.evaluate(()=>window.attempts.length);
    await run();
    assert.equal(await page.evaluate(()=>window.attempts.length),attempts,'Delivered continuous red does not repeat');
    healthy=true;
    await run();
    assert.equal((await stored()).services[0].alertedRed,false);
    healthy=false;
    await page.evaluate(()=>window.holdNotice=true);
    await run();
    await page.waitForFunction(n=>window.attempts.length===n+1,attempts);
    assert.equal((await stored()).services[0].alertedRed,false,'No acknowledgement before delivery completes');
    const pendingCount=(await stored()).services[0].history.length;
    await page.locator('.svc-more').click();await page.locator('[data-svc-ping]').click();
    assert.equal((await stored()).services[0].history.length,pendingCount,'A pending notice prevents overlapping manual probes');
    await page.evaluate(()=>{window.holdNotice=false;window.releaseNotice();});
    await page.waitForFunction(()=>JSON.parse(localStorage.getItem('frame_monitor_v1')).services[0].alertedRed);
    assert.equal(await page.evaluate(()=>window.posts.length),2,'Recovery allows the next incident to notify');
    assert.deepEqual(errors,[]);
    console.log('Notification UI passed: legacy migration, failed delivery retry, acknowledgement, continuous-red deduplication, recovery and delayed native callback.');
  }finally{await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
