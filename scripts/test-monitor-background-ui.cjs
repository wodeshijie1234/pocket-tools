const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const ui=path.resolve(__dirname,'../android/app/src/main/assets/public');
async function main(){
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/*',route=>{
      const u=new URL(route.request().url()),file=path.join(ui,u.pathname==='/'?'index.html':u.pathname);
      if(u.origin!=='https://localhost'||!file.startsWith(ui+path.sep)||!fs.existsSync(file))return route.abort();
      return route.fulfill({path:file});
    });
    await page.addInitScript(()=>{
      const sample={ts:Date.now(),ok:true,latencyMs:321,measurement:'ttft'};
      if(!localStorage.getItem('frame_monitor_v1')){
        localStorage.setItem('frame_relay_v1',JSON.stringify({activeStationId:'a',stations:[{id:'a',name:'test',baseUrl:'https://fixture.invalid',apiKey:'test-only',activeModel:'tiny',models:['tiny']}]}));
        localStorage.setItem('frame_monitor_v1',JSON.stringify({intervals:{ai:15,http:1800},alerts:{ai:true,http:true},services:[
          {id:'model',name:'model',kind:'ai',baseUrl:'https://fixture.invalid',model:'tiny',apiKey:'test-only',enabled:true,history:[sample]},
          {id:'site',name:'site',kind:'http',url:'https://fixture.invalid/health',method:'GET',enabled:true,history:[sample]}
        ]}));
      }
      window.syncCalls=[];window.futureSamples={};window.externalCalls=0;
      const original=fetch;window.fetch=(url,options)=>{if(String(url).includes('fixture.invalid'))window.externalCalls++;return original(url,options);};
      window.Capacitor={PluginHeaders:[{name:'MonitorBackground',methods:[{name:'sync',rtype:'promise'}]}],
        nativePromise:async(plugin,method,args)=>{
          if(plugin!=='MonitorBackground')throw Error('Unexpected native call');
          window.syncCalls.push(args);
          return {services:args.state.services.map(s=>window.futureSamples[s.id]||s),
            schedules:Object.fromEntries(['ai','http'].map(kind=>[kind,{scheduled:true,enabled:!!args.state.intervals[kind]}]))};
        }
      };
    });
    await page.goto('https://localhost/');await page.locator('#splash').waitFor({state:'detached'});
    await page.waitForFunction(()=>window.syncCalls.length>0);
    assert.equal(await page.locator('[data-home-latest=ai] b').innerText(),'0.321 s');
    await page.locator('[data-monitor=ai]').click();
    assert.match(await page.locator('.monitor-background-note').textContent(),/后台约每 15 分钟/);
    await page.setViewportSize({width:320,height:720});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    await page.evaluate(()=>{
      const sample={ts:Date.now()+1,ok:true,latencyMs:12001,measurement:'ttft',source:'background'};
      window.futureSamples.model={id:'model',history:[sample],alertedRed:true};
      window.dispatchEvent(new Event('frame-resume'));
    });
    await page.waitForFunction(()=>document.querySelector('[data-home-latest=ai] b').textContent==='12.001 s');
    assert.equal(await page.locator('.service-card.state-err').count(),1);
    const stored=await page.evaluate(()=>JSON.parse(localStorage.getItem('frame_monitor_v1')));
    assert.equal(stored.services[0].alertedRed,true);assert.equal(stored.services[0].history[0].source,'background');
    await page.evaluate(()=>{
      window.dispatchEvent(new Event('frame-background'));
      const now=Date.now;Date.now=()=>now()+60000;
    });
    await page.waitForTimeout(1200);
    assert.equal(await page.evaluate(()=>window.externalCalls),0);
    await page.evaluate(()=>{
      Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'});
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.waitForTimeout(1200);
    assert.equal(await page.evaluate(()=>window.externalCalls),0);
    await page.evaluate(()=>{Object.defineProperty(document,'visibilityState',{configurable:true,value:'visible'});window.dispatchEvent(new Event('frame-resume'));});
    await page.locator('.monitor-settings>summary').click();await page.locator('[data-mon-int="0"]').click();
    await page.waitForFunction(()=>window.syncCalls.at(-1).state.intervals.ai===0);
    assert.match(await page.locator('.monitor-background-note').textContent(),/关闭/);
    assert.equal(await page.evaluate(()=>window.syncCalls.at(-1).state.intervals.http),1800);
    assert.deepEqual(errors,[]);
    console.log('Background UI: separate schedules, resumed latest first-token result, red state, persistent alert flag, hidden-page suppression and responsive display passed.');
  }finally{await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
