const {clickEntry}=require('./ui-navigation.cjs');
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const ui=path.resolve(__dirname,'../android/app/src/main/assets/public');
const shots=path.resolve(__dirname,'../branding');

async function test(){
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const page=await browser.newPage({viewport:{width:550,height:780},hasTouch:true,isMobile:true});
    const errors=[],calls=[];
    let retrySeen=false,continueFailedOnce=false;
    page.on('pageerror',e=>errors.push(e.message));
    page.setDefaultTimeout(7000);
    const loc=s=>page.locator(s);
    const click=async s=>{if(s.includes('[data-svc-'))return clickEntry(page,s);if(s.includes('data-picker') && s.includes('relay-quick-station') && await loc(s).first().isHidden())await loc('#chat-model-btn').click();return loc(s).first().click();};
    const back=()=>page.evaluate(()=>window.frameBack());
    const state=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('frame_monitor_v1')));
    const shot=async name=>{await page.waitForTimeout(270);await page.screenshot({path:path.join(shots,name+'-v126.png')});};
    await page.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url());
      if (url.host==='fixture.invalid'){
        const auth=req.headers().authorization;
        const body=req.postDataJSON();
        calls.push({url:url.pathname,method:req.method(),auth,body});
        if(url.pathname==='/v1/models')return route.fulfill({json:{data:[{id:'tiny'},'long','tiny','  ',{id:'vision-large'}]}});
        if(url.pathname==='/health') return route.fulfill({status:503,body:'offline'});
        if(body?.reasoning_effort==='xhigh')return route.fulfill({status:400,json:{error:{message:'unsupported reasoning_effort'}}});
        const latest=body.messages?.at(-1)?.content;
        if(latest==='可重试的问题' && !retrySeen){retrySeen=true;return route.fulfill({status:429,json:{error:{message:'rate limited'}}});}
        if(latest==='失败后仍要继续' && !continueFailedOnce){continueFailedOnce=true;return route.fulfill({status:502,json:{error:{message:'upstream unavailable'}}});}
        return route.fulfill({contentType:'text/event-stream',body:'data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n'});
      }
      const f=path.join(ui,url.pathname==='/'?'index.html':url.pathname);
      if(url.origin!=='https://localhost'||!f.startsWith(ui+path.sep)||!fs.existsSync(f))return route.abort();
      return route.fulfill({path:f});
    });
    await page.addInitScript(()=>{
      if(localStorage.getItem('frame_monitor_v1'))return;
      const sample={ok:true,latencyMs:278,ts:Date.now(),note:'HTTP 200'};
      localStorage.setItem('frame_relay_v1',JSON.stringify({activeStationId:'a',stations:['a','b'].map(id=>({
        id,name:'测试接口'+id,apiKey:'demo-'+id,baseUrl:'https://fixture.invalid',activeModel:'tiny',models:['tiny','long'],probeModels:[]
      }))}));
      localStorage.setItem('frame_monitor_v1',JSON.stringify({intervalSec:1800,alertOnFail:true,services:[
        {id:'1',name:'poolcode · gpt-6.3-astra',kind:'http',url:'https://fixture.invalid/health',baseUrl:'https://fixture.invalid/health',method:'GET',enabled:true,history:[sample],apiKey:'should-be-discarded'},
        {id:'2',name:'演示站 · 官网',kind:'http',url:'https://static.invalid/',method:'GET',enabled:false,history:[]}
      ]}));
    });
    await page.goto('https://localhost/');
    await loc('#splash').waitFor({state:'detached'});
    const migrated=await state();
    assert.deepEqual(migrated.intervals,{ai:0,http:1800});
    assert.deepEqual(migrated.services.map(s=>s.name),['poolcode','演示站 · 官网']);
    assert.equal(migrated.services[0].history[0].latencyMs,278);
    assert.ok(!('apiKey' in migrated.services[0]));
    assert.ok((await loc('[data-home-latest=ai] b').innerText())==='—');
    await click('.monitor-tile[data-monitor=http]');
    assert.doesNotMatch(await loc('#tool-content').innerText(),/模型|astra|API Key/);
    assert.equal(await loc('.svc-title-wrap strong').first().innerText(),'poolcode');
    await shot('site-upgrade');
    await click('[data-svc-edit]');assert.equal(await loc('#svc-name').inputValue(),'poolcode');
    assert.equal(await loc('#svc-model,#svc-apikey').count(),0);await back();
    await click('[data-svc-del]');assert.equal(await loc('.action-dialog[open] strong').innerText(),'poolcode');await back();
    await click('[data-bar-info]');assert.doesNotMatch(await loc('.bar-inspect-toast').innerText(),/astra/);await back();
    await click('[data-svc-ping]');await loc('.service-card.state-err').waitFor();
    assert.match(await loc('#toast').textContent(),/站点 · poolcode · 巡检失败/);
    assert.deepEqual(calls.map(c=>[c.method,c.auth]),[['GET',undefined]]);
    await click('[data-mon-alert=http]');await back();
    assert.deepEqual((await state()).alerts,{ai:true,http:false});
    await click('.monitor-tile[data-monitor=ai]');
    assert.equal(await loc('.service-card').count(),0);
    await click('#mon-quick-import-relay');assert.equal(calls.length,1);
    assert.equal(await loc('#svc-apikey').inputValue(),'demo-a');
    await page.fill('#svc-apikey','Bearer manual-test');
    assert.equal(await loc('#svc-model').inputValue(),'');
    await click('#svc-pick-model');
    await loc('.choice-dialog[open]').waitFor();
    assert.equal(await loc('.choice-dialog [data-choice]').count(),3);
    assert.deepEqual([calls[1].method,calls[1].url,calls[1].auth],['GET','/v1/models','Bearer manual-test']);
    await page.fill('.choice-dialog input','TiN');
    assert.equal(await loc('.choice-dialog [data-choice]').count(),1);
    await click('[data-choice=tiny]');
    assert.equal(await loc('#svc-name').inputValue(),'fixture.invalid · tiny');
    assert.equal(calls.length,2);
    await click('#mon-editor-form [type=submit]');await loc('.service-card.state-ok').waitFor();
    assert.equal(calls[2].auth,'Bearer manual-test');assert.equal(calls[2].body.model,'tiny');
    assert.ok(!('reasoning_effort' in calls[2].body));
    assert.equal(calls[2].url,'/v1/chat/completions');
    await click('[data-svc-edit]');assert.equal(await loc('#svc-apikey').inputValue(),'manual-test');
    assert.equal(await loc('#svc-model').inputValue(),'tiny');
    await page.fill('#svc-name','自定义巡检名称');
    const modelsURL='https://fixture.invalid/v1/models';
    const replies=[
      [{status:401,json:{}},'请检查 API Key'],
      [{status:404,json:{}},'未提供模型列表'],
      [{json:{data:[]}},'没有返回可用模型'],
      [{body:'<html>not json</html>'},'格式有误']
    ];
    for(const [reply,hint] of replies){
      await page.route(modelsURL,route=>route.fulfill(reply),{times:1});
      await click('#svc-refresh-models');
      await loc('#svc-model-note.is-error').filter({hasText:hint}).waitFor();
      assert.equal(await loc('#svc-model').inputValue(),'tiny');
      assert.equal(await loc('.choice-dialog[open]').count(),0);
    }
    await page.route(modelsURL,route=>route.fulfill({json:{models:['tiny',{id:'new-choice'}]}}),{times:1});
    await click('#svc-refresh-models');await click('[data-choice=new-choice]');
    assert.equal(await loc('#svc-name').inputValue(),'自定义巡检名称');
    assert.equal(await loc('#svc-model').inputValue(),'new-choice');
    // Return an earlier refresh after changing the endpoint. It must not reopen the picker.
    let deliver;
    const delayed=new Promise(resolve=>{deliver=resolve;});
    await page.route(modelsURL,async route=>{
      await delayed;
      await route.fulfill({json:['stale-model']});
    },{times:1});
    const pending=page.waitForRequest(modelsURL);
    await click('#svc-refresh-models');
    const request=await pending;
    assert.ok(await loc('#svc-pick-model').isDisabled());
    await page.fill('#svc-url','https://other.invalid');
    assert.equal(await loc('#svc-apikey').inputValue(),'');
    assert.equal(await loc('#svc-model').inputValue(),'');
    deliver();
    await (await request.response()).finished();
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.equal(await loc('.choice-dialog[open],#svc-model option[value="stale-model"]').count(),0);
    assert.ok(await loc('#svc-pick-model').isEnabled());
    assert.equal(await loc('#svc-name').inputValue(),'自定义巡检名称');
    assert.equal(calls.length,3);
    await back();await back();
    // This monitor uses manual-test, while the selected station uses demo-a.
    assert.equal(await loc('[data-home-latest=ai] b').innerText().then(t=>t.endsWith(' s')),true,'Home shows the latest model inspection, independently of the selected chat service');
    assert.deepEqual((await state()).intervals,{ai:0,http:1800});
    await clickEntry(page,'[data-home-relay=chat]');
    const choose=async(id,value)=>{await click('[data-picker="'+id+'"]');await click('[data-choice="'+value+'"]');if(id==='relay-quick-station'&&await loc('#chat-model-dialog').isVisible())await back();};
    for(const effort of ['low','medium','high','xhigh','max','ultra','']){
      await choose('chat-effort',effort);
      await page.fill('#relay-chat-input','测试'+effort);
      const n=calls.length;
      await click('#relay-send-btn');
      await page.waitForFunction(n=>document.querySelectorAll('.chat-bubble.is-ai .chat-telemetry').length===n &&
        document.querySelector('.chat-bubble:last-child .chat-telemetry')?.textContent.includes('HTTP'),n-2);
      assert.equal(calls.length,n+1);
      assert.equal(calls.at(-1).body.reasoning_effort,effort||undefined);
      assert.equal('temperature' in calls.at(-1).body,!effort);
      if(effort==='xhigh')assert.match(await loc('.chat-failure').innerText(),/切回「默认」/);
    }
    await choose('chat-effort','medium');await choose('relay-quick-station','b');
    assert.equal(await loc('#chat-effort').inputValue(),'low');
    await choose('relay-quick-station','a');
    assert.equal(await loc('#chat-effort').inputValue(),'medium');
    await page.fill('#relay-chat-input','可重试的问题');await click('#relay-send-btn');
    await loc('.chat-bubble:last-child [data-retry-msg]').waitFor();
    assert.match(await loc('.chat-bubble:last-child .chat-failure').innerText(),/接口限制了请求/);
    const retryCount=calls.length;
    await click('.chat-bubble:last-child [data-retry-msg]');
    await page.waitForFunction(()=>{
      const replies=document.querySelectorAll('.chat-bubble.is-ai');
      const last=replies[replies.length-1];
      return last?.querySelector('.chat-telemetry')?.textContent.includes('HTTP 200') &&
        !last.querySelector('.chat-failure');
    });
    assert.equal(calls.length,retryCount+1);
    assert.deepEqual(calls.at(-1).body.messages.at(-1),{role:'user',content:'可重试的问题'});
    assert.equal(await loc('.chat-bubble.is-ai').last().locator('[data-retry-msg]').count(),0);
    await page.fill('#relay-chat-input','失败后仍要继续');await click('#relay-send-btn');
    await loc('.chat-bubble:last-child [data-retry-msg]').waitFor();
    await page.fill('#relay-chat-input','继续这道题');await click('#relay-send-btn');
    await page.waitForFunction(()=>document.querySelector('.chat-bubble:last-child .chat-telemetry')?.textContent.includes('HTTP 200'));
    const followup=calls.at(-1).body.messages.at(-1).content;
    assert.match(followup,/失败后仍要继续/);
    assert.match(followup,/继续这道题/);
    await page.reload();await loc('#splash').waitFor({state:'detached'});
    await clickEntry(page,'[data-home-relay=chat]');assert.equal(await loc('#chat-effort').inputValue(),'medium');
    assert.deepEqual((await state()).alerts,{ai:true,http:false});
    assert.equal((await state()).services[0].name,'poolcode');
    assert.deepEqual(errors,[]);
    console.log('Legacy HTTP title, history, alert, interval, model search, stale results, effort modes, retry and failed-question context passed.');
  }finally{await browser.close();}
}
test().catch(error=>{console.error(error);process.exitCode=1;});
