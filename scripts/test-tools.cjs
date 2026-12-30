const {clickEntry}=require('./ui-navigation.cjs');
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const ui = path.resolve(__dirname,'../android/app/src/main/assets/public');
const shots = path.resolve(__dirname,'../branding');
const title = '大模型服务状态健康巡检';

async function main() {
  const browser = await chromium.launch({channel:'chrome',headless:true});
  const ctx = await browser.newContext({viewport:{width:390,height:844},hasTouch:true});
  const errors = [];
  const page = await ctx.newPage();
  page.on('pageerror', err => { errors.push(err.message); console.error(err); });
  page.on('dialog', d => {errors.push('Unexpected browser dialog: '+d.type());return d.dismiss();});
  page.setDefaultTimeout(15000);
  await page.route('**/*', route => {
    const u = new URL(route.request().url());
    const f = path.join(ui,u.pathname==='/'?'index.html':u.pathname);
    if(u.origin !== 'https://localhost' || !f.startsWith(ui+path.sep) || !fs.existsSync(f)) return route.abort();
    return route.fulfill({path:f});
  });
  await page.addInitScript(() => {
    const original = window.fetch;
    window.requests = [];
    window.slow = false;
    window.streamScenario = '';
    window.failOnce = {};
    window.empty = false;
    window.clip = '';
    window.alerts = 0;
    Object.defineProperty(navigator,'clipboard',{value:{writeText: async s=>window.clip=s,readText:async()=>window.clip}});
    Object.defineProperty(navigator,'vibrate',{value:p=>{if(Array.isArray(p))window.alerts++;return true;}});
    window.fetch = async (url,init={}) => {
      if (!String(url).startsWith('https://fixture.invalid/')) return original(url,init);
      const body = init.body ? JSON.parse(init.body) : {};
      window.requests.push({url,body,method:init.method,authorization:new Headers(init.headers).get('Authorization')});
      if (url.endsWith('/health')) return new Response('healthy');
      if (url.endsWith('/models')) return Response.json({data:[{id:'tiny'},{id:'busy'},{id:'bad'},{id:'silent'}]});
      if (!url.endsWith('/v1/chat/completions')) return new Response('wrong path',{status:404});
      if (window.empty || !body.stream) return Response.json({});
      const latest=body.messages?.at(-1)?.content;
      if (typeof latest==='string' && window.failOnce[latest]) {
        window.failOnce[latest]--;
        return Response.json({error:{message:'rate limited'}},{status:429});
      }
      if (window.streamScenario==='partial') {
        return new Response(new ReadableStream({
          start(ctrl){
            ctrl.enqueue(new TextEncoder().encode('data: '+JSON.stringify({model:'tiny-real',choices:[{delta:{content:'已收到部分回复'}}]})+'\n\n'));
          }
        }),{headers:{'Content-Type':'text/event-stream'}});
      }
      if (body.model==='busy') return Response.json({error:{message:'rate limited'}},{status:429});
      if (body.model==='bad') return Response.json({error:{message:'key rejected'}},{status:401});
      if (body.model==='silent') return new Response('data: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}});
      if (window.slow) return new Promise((_,reject)=>init.signal.addEventListener('abort',()=>reject(new DOMException('aborted','AbortError'))));
      const timers=[];
      const stream = new ReadableStream({
        start(ctrl){
          const push = delta => ctrl.enqueue(new TextEncoder().encode('data: '+JSON.stringify({model:'tiny-real',choices:[{delta}]})+'\r\n\r\n'));
          push({role:'assistant'});
          timers.push(setTimeout(()=>push({reasoning_content:'先计算'}),60));
          timers.push(setTimeout(()=>push({content:'测试'}),90));
          timers.push(setTimeout(()=>{push({content:'成功'});ctrl.enqueue(new TextEncoder().encode('data: [DONE]'));ctrl.close();},130));
        },
        cancel(){timers.forEach(clearTimeout);}
      });
      return new Response(stream,{headers:{'Content-Type':'text/event-stream'}});
    };
  });
  const el = s => page.locator(s);
  const click = async s => {
    if(s.includes('[data-rsub=') && await el(s).first().isHidden() && await el('#chat-config-btn').count()) {
      if(await el('#chat-config-btn').isHidden()) await el('#chat-more-btn').click();
      await el('#chat-config-btn').click();
    }
    if(s.includes('data-picker') && s.includes('relay-quick-station') && await el(s).first().isHidden()) await el('#chat-model-btn').click();
    return clickEntry(page,s);
  };
  const fill = (s,value) => el(s).first().fill(value);
  const open = t => click(t==='relay'?'[data-home-relay=probe]':'[data-tool="'+t+'"]');
  const back = async () => assert.equal(await page.evaluate(()=>window.frameBack()),true);
  const acceptAction=async title=>{
    assert.equal(await el('.action-dialog[open] h2').innerText(),title);
    await click('.action-dialog[open] [data-accept]');
  };
  const choice=async (id,value)=>{
    await click('[data-picker="'+id+'"]');
    assert.ok(await el('#'+id).isHidden());
    await click('.choice-dialog[open] [data-choice="'+value+'"]');
    assert.equal(await el('#'+id).inputValue(),value);
    if(id==='relay-quick-station' && await el('#chat-model-dialog').isVisible()) await back();
  };
  const stored = key => page.evaluate(k=>JSON.parse(localStorage.getItem(k)),key);
  const check = async () => {
    assert.doesNotMatch(await el('body').innerText(),/本机|本地|上传|微信|undefined|球类|声学解压|中转站|2FA|TOTP|动态口令/);
    assert.equal(await el('.target-option,[data-target],[data-fps],.duel-board,[data-tool="zen"]').count(),0);
    assert.deepEqual(await page.evaluate(()=>[document.documentElement,...document.querySelectorAll('#empty-state,#tool-content,.tool-pane,.tile,.tool-heading')].filter(n=>n.clientWidth && n.scrollWidth>n.clientWidth+1).map(n=>n.id||n.className)),[]);
    assert.deepEqual(errors,[]);
  };
  const load = async () => {
    await page.goto('https://localhost/');
    await el('#splash').waitFor({state:'detached'});
    assert.equal(await page.evaluate(()=>typeof window.frameBack),'function');
  };
  try {
    await load();
    for (const [width,height] of [[320,610],[1280,844],[390,844]]) {
      await page.setViewportSize({width,height});
      assert.equal(await el('.monitor-tile').count(),2);
      assert.equal(await el('.brand-name').innerText(),'口袋妖怪');
      assert.deepEqual(await el('.monitor-tile strong').allInnerTexts(),['模型服务状态监控','站点状态监控']);
      for (const kind of ['ai','http']) {
        await click('.monitor-tile[data-monitor='+kind+']');
        assert.equal(await el('[data-schedule]').count(),1);
        assert.equal(await el('[data-schedule]').getAttribute('data-schedule'),kind);
        await check();await back();
      }
      assert.ok(await el('.tabs').isHidden());
      assert.equal(await el('#pocket-nav button').count(),5);
      assert.equal(await el('#home-settings,.daily-list').count(),0);
      assert.ok(await el('#home-date').innerText());
      assert.ok(await el('#empty-state').evaluate(n=>n.scrollWidth<=n.clientWidth+1));
      for (const sub of ['config','chat','probe']) {
        await click('[data-home-relay="'+sub+'"]');
        assert.equal(await el('.relay-pane [data-rsub].active').getAttribute('data-rsub'),sub);
        if(sub==='config') {assert.ok(await el('.station-list').isVisible());assert.equal(await el('#cfg-st-url').count(),0);}
        if(sub==='chat') assert.ok(await el('#chat-list-btn').isVisible());
        await page.locator('[data-pocket=home]').click();
      }
      for(const name of ['relay','monitor','vault','qrflow','days','score']) {
        await open(name);assert.ok(await el('#tool-stage').isVisible());
        assert.ok(await el('.tabs').isHidden());
        if(name==='relay') assert.equal(await el('#tool-title').innerText(),title);
        await check();await back();await page.locator('[data-pocket=home]').click();
        assert.ok(await el('#tool-stage').isHidden());
      }
    }
    console.log('Responsive five-tab home and all existing controllers passed at three sizes');
    await click('#tab-tasks');await el('#tasks').waitFor();await back();
    await page.waitForFunction(()=>!document.body.classList.contains('in-tasks'));
    const chooser=page.waitForEvent('filechooser');
    await click('#select-button');assert.ok((await chooser).isMultiple());
    await open('days');
    await click('#days-open-add');await back();assert.ok(await el('#days-add-form').count()===0);
    await click('#days-open-add');
    await click('#days-add-form button[type=submit]');
    assert.match(await el('#toast.visible').textContent(),/请填写事件标题/);
    await fill('#day-title-inp','生日');
    const initialDay=await el('#day-date-inp').innerText();
    await click('#day-date-inp');await click('[data-next]');await back();
    assert.equal(await el('#day-date-inp').innerText(),initialDay);
    assert.equal(await el('#day-title-inp').inputValue(),'生日');
    await click('#day-date-inp');await click('.calendar-nav [data-view=years]');
    const leapYear=Math.ceil((Number(initialDay.slice(0,4))+1)/4)*4;
    if (!await el('[data-period="'+leapYear+'"]').count()) await click('[data-next]');
    await click('[data-period="'+leapYear+'"]');await click('[data-period="2"]');
    await click('[data-day="'+leapYear+'-02-29"]');await click('.calendar-dialog[open] [data-accept]');
    assert.equal(await el('#day-date-inp').innerText(),leapYear+'-02-29');
    await choice('day-repeat-inp','yearly');await el('#day-pin-inp').check();
    await click('#days-add-form button[type=submit]');await click('[data-edit-day]');
    assert.equal(await el('#day-date-inp').innerText(),leapYear+'-02-29');
    assert.equal(await el('[data-picker=day-repeat-inp]').innerText(),'每年重复');
    await click('#day-date-inp');await click('[data-today]');await click('.calendar-dialog[open] [data-accept]');
    assert.equal(await el('#day-date-inp').innerText(),initialDay);
    await fill('#day-title-inp','纪念日');await choice('day-tone-inp','iris');
    await click('#days-add-form button[type=submit]');
    assert.equal(await el('.days-hero.tone-iris h2').innerText(),'纪念日');
    await back();assert.match(await el('#b-day').innerText(),/纪念日.*今天/);
    await open('score');await click('[data-players="3"]');assert.equal(await el('.player-card').count(),3);
    await fill('[data-pname]','甲');await el('[data-pname]').first().blur();
    await click('[data-pstep$=":5"]');await click('[data-pstep$=":-10"]');
    await click('#sc-undo');assert.equal(await el('.player-score').first().innerText(),'+5');
    for (const [selector,heading] of [['#sc-reset','开始新局？'],['[data-pdel]','移除这位玩家？'],['[data-players="4"]','更换牌局预设？']]) {
      await click(selector);
      assert.equal(await el('.action-dialog[open] h2').innerText(),heading);
      await back();
      assert.equal(await el('.player-score').first().innerText(),'+5');
    }
    await click('#sc-open-round');await fill('[data-round-pid]','-3');await el('[data-round-pid]').nth(1).fill('3');
    await click('#sc-round-form button[type=submit]');
    assert.deepEqual(await el('.player-score').allInnerTexts(),['+2','+3','0']);
    await click('#sc-undo');await click('#sc-open-round');await back();await back();
    assert.match(await el('#b-score').innerText(),/甲.*5/);
    await click('[data-pocket=tools]');assert.equal(await el('[data-q-tool=vault] strong').innerText(),'加密暗盒');
    await open('vault');await check();
    assert.equal(await el('[data-vtab],#b-tokens,#totp-open-add').count(),0);
    await fill('#aes-new-pw','qa-pw-123456');await fill('#aes-new-pw2','qa-pw-123456');await click('#aes-init-form button');
    await click('#aes-add-toggle');await fill('#aes-it-title','测试');await fill('#aes-it-secret','sensitive-one');
    await click('#aes-item-form button');await click('[data-vedit]');await fill('#aes-it-secret','sensitive-two');await click('#aes-item-form button');
    await page.waitForFunction(()=>document.querySelector('.vault-secret-pre')?.textContent==='sensitive-two');
    const envelope = await stored('frame_aes_vault_v1');
    await click('[data-vdel]');
    assert.doesNotMatch(await el('.action-dialog[open]').innerText(),/sensitive-/);
    await click('.action-dialog[open] [data-dismiss]');
    assert.deepEqual(await stored('frame_aes_vault_v1'),envelope);
    assert.deepEqual(Object.keys(envelope).sort(),['ct','iv','salt']);
    assert.doesNotMatch(await page.evaluate(()=>JSON.stringify(localStorage)),/qa-pw|sensitive-/);
    await click('#aes-export-ct');assert.deepEqual(JSON.parse(await page.evaluate(()=>window.clip)),envelope);
    await click('#aes-lock-now');await fill('#aes-unlock-pw','bad');await click('#aes-unlock-form button[type=submit]');
    await page.waitForFunction(()=>document.querySelector('#toast').textContent.includes('不正确'));
    await fill('#aes-unlock-pw','qa-pw-123456');await click('#aes-unlock-form button[type=submit]');
    await el('.vault-secret-pre').waitFor();assert.equal(await el('.vault-secret-pre').innerText(),'sensitive-two');
    await click('[data-vdel]');
    await page.evaluate(()=>{
      Object.defineProperty(document,'hidden',{configurable:true,value:true});
      document.dispatchEvent(new Event('visibilitychange'));
      delete document.hidden;
      document.dispatchEvent(new Event('visibilitychange'));
    });
    assert.ok(await el('#aes-unlock-form').isVisible());assert.equal(await el('.vault-secret-pre').count(),0);
    assert.equal(await el('.action-dialog[open]').count(),0);
    await fill('#aes-unlock-pw','qa-pw-123456');await click('#aes-unlock-form button[type=submit]');
    await el('.vault-secret-pre').waitFor();
    await back();await open('vault');assert.ok(await el('#aes-unlock-form').isVisible());await back();
    console.log('Calendar, scoring and encrypted vault passed');
    await open('qrflow');
    await click('[data-qtab=wifi]');await choice('wifi-enc-inp','nopass');await choice('wifi-enc-inp','WPA');
    await click('[data-qtab=stream]');
    await fill('#qr-text-inp','口袋妖怪 / testing 123');await check();
    const download=page.waitForEvent('download');await click('#qr-save-btn');
    const bytes=fs.readFileSync(await (await download).path());assert.equal(bytes.subarray(1,4).toString(),'PNG');
    await fill('#qr-text-inp',' 中文🚀 '.repeat(160));
    await click('#qr-prev-frame');await click('#qr-next-frame');await click('#qr-next-frame');
    assert.match(await el('#qr-frame-badge').innerText(),/第 2 \//);
    await click('#qr-theme-toggle');assert.ok(await el('.qr-canvas-frame.is-dark').isVisible());
    assert.deepEqual(await el('[data-qrfps]').evaluateAll(nodes=>nodes.map(n=>Number(n.dataset.qrfps))),[1.5,3,5]);
    await click('[data-qrfps="5"]');await click('#qr-play-toggle');
    await page.waitForFunction(()=>!document.querySelector('#qr-frame-badge').innerText.includes('第 2 /'));
    await back();await open('qrflow');assert.equal(await el('#qr-text-inp').inputValue(),'');await back();
    await click('[data-home-relay=chat]');assert.match(await el('#chat-model-btn').innerText(),/选择模型/);await click('[data-pocket=home]');
    await click('.monitor-tile[data-monitor=http]');await click('[data-mon-add=http]');
    assert.equal(await el('#svc-model,#svc-apikey,#svc-fill-relay').count(),0);
    await choice('svc-method','HEAD');await choice('svc-method','GET');
    assert.equal(await el('#svc-timeout').inputValue(),'12');
    await back();await back();await open('monitor');await click('[data-mon-add=ai]');
    assert.equal(await el('#svc-apikey').getAttribute('type'),'password');
    assert.equal(await el('#svc-timeout').inputValue(),'20');
    assert.equal(await el('#svc-method,#svc-keyword').count(),0);
    assert.equal(await el('#svc-model').inputValue(),'');
    await fill('#svc-name','空模型');await fill('#svc-url','https://fixture.invalid');
    await click('#mon-editor-form button[type=submit]');assert.match(await el('#toast.visible').textContent(),/API Key/);
    await fill('#svc-apikey','demo-only');
    await click('#mon-editor-form button[type=submit]');assert.ok(await el('#mon-editor-form').isVisible());
    assert.match(await el('#toast.visible').textContent(),/请先选择要检测的模型/);
    assert.ok(await el('#svc-manual-model').isHidden());
    await click('#svc-switch-model');await fill('#svc-manual-model','manual-model');
    await fill('#svc-apikey','another-key');
    assert.equal(await el('#svc-manual-model').inputValue(),'manual-model');
    await click('#svc-switch-model');assert.ok(await el('#svc-pick-model').isVisible());
    await back();await back();
    await open('relay');
    assert.equal(await el('[data-toggle-pmodel],.probe-result-card').count(),0);
    await click('[data-rsub="chat"]');assert.ok(await el('#relay-send-btn').isDisabled());
    await click('[data-rsub="probe"]');await click('#relay-run-bench');
    assert.equal(await el('#cfg-st-key,#cfg-st-model,.model-directory').count(),0);
    assert.equal(await el('.station-item').count(),1);
    await click('#relay-new-station');assert.equal(await el('#cfg-st-model').inputValue(),'');
    await fill('#cfg-st-name','不应保存');await back();
    assert.equal(await el('.station-item').count(),1);
    await click('#relay-new-station');await fill('#cfg-st-name','备用站点');await click('#cfg-save-btn');
    assert.equal(await el('.station-item').count(),2);
    await el('[data-pick-station]').filter({hasText:'默认站点'}).click();
    assert.match(await el('.is-current .station-name').innerText(),/默认站点/);
    await click('.station-item:not(.is-current) [data-edit-station]');
    await click('#relay-del-station');
    assert.equal(await el('.action-dialog[open] strong').innerText(),'备用站点');
    await back();assert.ok(await el('#relay-del-station').isVisible());
    await click('#relay-del-station');await acceptAction('删除这个站点？');
    assert.equal(await el('.station-item').count(),1);
    assert.equal(await page.evaluate(()=>window.requests.length),0);
    await click('[data-edit-station]');
    assert.equal(await el('#cfg-st-model').inputValue(),'');
    await fill('#cfg-st-name','模拟站点');await fill('#cfg-st-url','fixture.invalid/v1/');
    await fill('#cfg-st-key','demo-only');await click('#cfg-toggle-key');assert.equal(await el('#cfg-st-key').getAttribute('type'),'text');
    await click('#cfg-toggle-key');await click('#cfg-fetch-models');
    await el('[data-select-chat-model="tiny"]').waitFor();
    assert.equal(await el('#cfg-st-model').inputValue(),'');
    assert.equal(await el('[data-select-chat-model].on').count(),0);
    await click('#cfg-save-btn');
    assert.equal(await el('#cfg-st-key,#cfg-st-model,.model-directory').count(),0);
    assert.doesNotMatch(await el('#tool-content').innerText(),/fixture.invalid|demo-only|系统提示词/);
    await click('[data-edit-station]');await fill('#cfg-st-name','取消编辑');await click('#cfg-cancel');
    assert.match(await el('.is-current').innerText(),/模拟站点/);
    console.log('Station list, switching, edit isolation, save, cancellation, back and deletion passed');
    await click('[data-rsub="probe"]');await click('#relay-run-bench');
    assert.equal(await page.evaluate(()=>window.requests.filter(r=>r.body.model).length),0);
    await click('[data-rsub="config"]');await click('[data-edit-station]');await fill('#cfg-model-filter','tin');
    assert.equal(await el('[data-select-chat-model]').count(),1);await click('[data-select-chat-model="tiny"]');
    await click('[data-picker=relay-quick-station]');await back();await back();
    assert.equal(await el('#chat-effort').inputValue(),'low');
    await choice('chat-effort','high');
    await choice('relay-quick-model','busy');assert.equal(await el('#chat-effort').inputValue(),'low');
    await choice('relay-quick-model','tiny');assert.equal(await el('#chat-effort').inputValue(),'high');
    await fill('#relay-chat-input','你好');await click('#relay-send-btn');
    await page.waitForFunction(()=>document.querySelector('.chat-telemetry')?.textContent.includes('HTTP 200'));
    assert.match(await el('.chat-telemetry').innerText(),/思考首字.*字\/s.*tiny-real/);
    assert.ok(parseInt((await el('.chat-telemetry').innerText()).match(/思考首字 (\d+)/)[1])>=45);
    assert.equal(await el('.chat-reasoning pre').textContent(),'先计算');
    assert.deepEqual(await page.evaluate(()=>[window.requests.at(-1).body.reasoning_effort,'temperature' in window.requests.at(-1).body]),['high',false]);
    await choice('chat-effort','');
    await click('[data-copy-msg]');assert.equal(await page.evaluate(()=>window.clip),'测试成功');
    await page.evaluate(()=>window.slow=true);await fill('#relay-chat-input','停止测试');await click('#relay-send-btn');await click('#relay-stop-btn');
    await page.waitForFunction(()=>document.querySelector('.chat-bubble:last-child')?.textContent.includes('已停止'));
    assert.deepEqual(await page.evaluate(()=>['reasoning_effort' in window.requests.at(-1).body,'temperature' in window.requests.at(-1).body]),[false,true]);
    await page.evaluate(()=>window.slow=false);
    await page.evaluate(()=>window.failOnce['可重试的问题']=1);
    await fill('#relay-chat-input','可重试的问题');await click('#relay-send-btn');
    await el('.chat-bubble.is-ai:last-child [data-retry-msg]').waitFor();
    assert.match(await el('.chat-bubble.is-ai:last-child .chat-failure').innerText(),/接口限制了请求/);
    const beforeRetry=await page.evaluate(()=>window.requests.length);
    await click('.chat-bubble.is-ai:last-child [data-retry-msg]');
    await page.waitForFunction(()=>{
      const last=document.querySelector('.chat-bubble.is-ai:last-child');
      return last?.querySelector('.chat-telemetry')?.textContent.includes('HTTP 200') && !last.querySelector('.chat-failure');
    });
    assert.equal(await page.evaluate(()=>window.requests.length),beforeRetry+1);
    assert.equal(await el('.chat-bubble.is-user').filter({hasText:'可重试的问题'}).count(),1);
    assert.equal((await page.evaluate(()=>window.requests.at(-1).body.messages.at(-1).content)),'可重试的问题');
    await page.evaluate(()=>window.failOnce['失败后仍要继续']=1);
    await fill('#relay-chat-input','失败后仍要继续');await click('#relay-send-btn');
    await el('.chat-bubble.is-ai:last-child [data-retry-msg]').waitFor();
    await fill('#relay-chat-input','继续这道题');await click('#relay-send-btn');
    await page.waitForFunction(()=>document.querySelector('.chat-bubble.is-ai:last-child .chat-telemetry')?.textContent.includes('HTTP 200'));
    const continued=await page.evaluate(()=>window.requests.at(-1).body.messages.at(-1).content);
    assert.match(continued,/失败后仍要继续/);
    assert.match(continued,/继续这道题/);
    await page.evaluate(()=>{
      window.originalTimeout=window.setTimeout;
      window.setTimeout=(fn,ms,...args)=>window.originalTimeout(fn,ms===300000?35:ms,...args);
      window.slow=true;
    });
    await fill('#relay-chat-input','首字超时测试');await click('#relay-send-btn');
    await el('.chat-bubble.is-ai:last-child .chat-failure').filter({hasText:'5 分钟'}).waitFor();
    assert.equal(await el('.chat-bubble.is-ai:last-child [data-retry-msg]').count(),1);
    await page.evaluate(()=>{window.setTimeout=window.originalTimeout;window.slow=false;});
    await page.evaluate(()=>{
      window.streamScenario='partial';
      window.originalTimeout=window.setTimeout;
      window.setTimeout=(fn,ms,...args)=>window.originalTimeout(fn,ms===90000?35:ms,...args);
    });
    await fill('#relay-chat-input','部分回复超时测试');await click('#relay-send-btn');
    await el('.chat-bubble.is-ai:last-child .chat-failure').filter({hasText:'90 秒'}).waitFor();
    assert.match(await el('.chat-bubble.is-ai:last-child .chat-msg-text').innerText(),/已收到部分回复/);
    assert.equal(await el('.chat-bubble.is-ai:last-child [data-retry-msg]').count(),1);
    await page.evaluate(()=>{window.setTimeout=window.originalTimeout;window.streamScenario='';});
    await click('.chat-bubble.is-ai:last-child [data-retry-msg]');
    await page.waitForFunction(()=>document.querySelector('.chat-bubble.is-ai:last-child .chat-telemetry')?.textContent.includes('HTTP 200'));
    assert.match(await el('.chat-bubble.is-ai:last-child .chat-msg-text').innerText(),/测试成功/);
    console.log('Five-minute first-token deadline, sliding no-output deadline, partial response retention and retry passed');
    assert.equal(await el('[data-qprompt]').count(),0);
    assert.doesNotMatch(await el('#tool-content').innerText(),/模型自我介绍|测试代码流式吐字速度|日常文案生成/);
    await fill('#relay-chat-input','保留原草稿');
    await click('#chat-more-btn');
    await click('#chat-new-btn');
    assert.equal(await el('#relay-chat-input').inputValue(),'');
    const before=await page.evaluate(()=>window.requests.length);
    const choose=async (id,files)=>{
      assert.equal(await el('[data-choose]:visible').count(),0);
      await click('#chat-add');
      assert.equal(await el('#chat-add-files').innerText(),'文件和文件夹');
      const [chooser]=await Promise.all([page.waitForEvent('filechooser'),click('[data-choose="chat-'+id+'"]')]);
      if (id==='files') assert.match(await chooser.element().getAttribute('accept'),/image\/\*.*application\/pdf/);
      await chooser.setFiles(files);
      await el('#chat-add:not([disabled])').waitFor();
    };
    await page.setViewportSize({width:320,height:610});
    // Only use a generated image for getUserMedia. This test never opens a real camera.
    await page.evaluate(()=>{
      const canvas=document.createElement('canvas');
      canvas.width=320;canvas.height=240;
      const ctx=canvas.getContext('2d');
      Object.defineProperty(navigator,'mediaDevices',{configurable:true,value:{getUserMedia:async()=>{
        const stream=canvas.captureStream(24);
        window.cameraTracks=stream.getTracks();
        ctx.fillStyle='#47a596';ctx.fillRect(0,0,320,240);
        return stream;
      }}});
    });
    await choose('album',path.join(shots,'口袋妖怪-icon-preview.png'));
    await el('#chat-tray img').waitFor();await click('[data-remove-file]');
    await click('#chat-add');await click('[data-choose="chat-camera"]');
    await el('[data-snap]:enabled').waitFor();await click('[data-snap]');
    await el('#chat-tray img').waitFor();
    await page.waitForFunction(()=>window.cameraTracks.every(track=>track.readyState==='ended'));
    await click('[data-remove-file]');
    await click('#chat-add');await click('[data-choose="chat-camera"]');
    await el('[data-snap]:enabled').waitFor();await back();
    await page.waitForFunction(()=>window.cameraTracks.every(track=>track.readyState==='ended'));
    assert.equal(await el('#chat-tray img').count(),0);
    const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'pocket-test-'));
    try {
      fs.writeFileSync(path.join(dir,'例子.txt'),'只选本层');
      fs.mkdirSync(path.join(dir,'sub'));
      fs.writeFileSync(path.join(dir,'sub','hidden.txt'),'子文件');
      await choose('folder',dir);
      await el('#chat-tray .chat-file').first().waitFor();
      assert.equal(await el('#chat-tray .chat-file').count(),1);
      assert.match(await el('#chat-tray').innerText(),/例子.txt/);
      await click('[data-remove-file]');
    } finally {
      fs.unlinkSync(path.join(dir,'sub','hidden.txt'));
      fs.unlinkSync(path.join(dir,'例子.txt'));
      fs.rmdirSync(path.join(dir,'sub'));
      fs.rmdirSync(dir);
    }
    console.log('Album, direct camera capture, close, release and nonrecursive folder picking passed');
    await choose('files',[
      {name:'图片.png',mimeType:'image/png',buffer:fs.readFileSync(path.join(shots,'口袋妖怪-icon-preview.png'))},
      {name:'资料.txt',mimeType:'text/plain',buffer:Buffer.from('文档内容 <b>标签</b>')},
      {name:'样例.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.4 MOCK')},
      {name:'移除.txt',mimeType:'text/plain',buffer:Buffer.from('务必移除')}
    ]);
    await el('#chat-tray .chat-file:nth-child(4)').waitFor();
    await click('#chat-tray [data-open-file]');await el('#chat-preview img').waitFor();
    await back();assert.equal(await el('#chat-preview[open]').count(),0);
    await el('[data-remove-file]').last().click();
    assert.equal(await el('#chat-tray .chat-file').count(),3);
    await el('#chat-tray [data-open-file]').nth(1).click();
    assert.equal(await el('#chat-preview pre').textContent(),'文档内容 <b>标签</b>');
    await back();
    await click('#chat-add');await check();
    await back();assert.ok(await el('#chat-add-menu').isHidden());
    assert.equal(await page.evaluate(()=>window.requests.length),before);
    await page.evaluate(()=>window.slow=true);
    await fill('#relay-chat-input','说明图片和文件');
    await click('#relay-send-btn');
    await click('#relay-stop-btn');
    await el('.chat-bubble:last-child [data-retry-msg]').waitFor();
    const firstUpload=await page.evaluate(()=>window.requests.at(-1).body.messages);
    await fill('#relay-chat-input','重试不要发送草稿');
    await page.evaluate(()=>window.slow=false);
    await click('.chat-bubble:last-child [data-retry-msg]');
    const replyDone=()=>page.waitForFunction(()=>document.querySelector('.chat-bubble:last-child .chat-telemetry')?.textContent.includes('HTTP 200'));
    await replyDone();
    const sent=await page.evaluate(()=>window.requests.at(-1).body.messages);
    assert.deepEqual(sent,firstUpload);
    assert.equal(await el('#relay-chat-input').inputValue(),'重试不要发送草稿');
    assert.equal(await el('.chat-bubble.is-user').count(),1);
    assert.equal(sent.filter(m=>m.role==='user').length,1);
    const parts=sent.at(-1).content;
    assert.deepEqual(parts.map(p=>p.type),['text','image_url','file']);
    assert.match(parts[0].text,/说明图片和文件.*文档内容/s);
    assert.match(parts[1].image_url.url,/^data:image\/jpeg;base64,/);
    assert.match(parts[2].file.file_data,/^data:application\/pdf;base64,/);
    assert.doesNotMatch(JSON.stringify(sent),/你好|停止测试|务必移除/);
    assert.doesNotMatch(JSON.stringify(await stored('frame_relay_v1')),/base64,|文档内容/);
    await check();
    await page.setViewportSize({width:390,height:844});
    await fill('#relay-chat-input','继续');await click('#relay-send-btn');
    await page.waitForFunction(()=>window.requests.at(-1)?.body.messages?.at(-1)?.content==='继续');
    await replyDone();
    const next=await page.evaluate(()=>window.requests.at(-1).body.messages);
    assert.equal(next.length,sent.length+2);assert.deepEqual(next.at(-3),sent.at(-1));
    await click('#chat-list-btn');
    await fill('#chat-sheet input[type=search]','资料.txt');
    assert.equal(await el('[data-thread]').count(),1);
    await click('[data-rename]');await fill('.thread-edit input','附件会话');await click('.thread-edit [type=submit]');
    await back();
    assert.equal(await el('.chat-title').innerText(),'附件会话');
    await click('#chat-list-btn');await el('[data-thread]').filter({hasText:'你好'}).click();
    assert.equal(await el('#relay-chat-input').inputValue(),'保留原草稿');
    await click('#chat-list-btn');await el('[data-thread]').filter({hasText:'附件会话'}).click();
    assert.equal(await el('#relay-chat-input').inputValue(),'');
    await page.screenshot({path:path.join(shots,'chat-sent-v121.png')});
    await click('#chat-list-btn');await page.waitForTimeout(280);
    await page.screenshot({path:path.join(shots,'chat-threads-v121.png')});
    await back();
    console.log('Attachment menu, preview, removal, image, PDF, text, per-thread drafts and context passed');
    await click('[data-rsub="probe"]');

    for(const m of ['tiny','busy','bad','silent']) await click('[data-toggle-pmodel="'+m+'"]');
    await click('#relay-run-bench');await page.waitForFunction(()=>document.querySelectorAll('.probe-result-card.state-fail').length===3 && !document.querySelector('.state-running'));
    assert.match(await el('.probe-results-list').innerText(),/HTTP 429/);
    assert.match(await el('.probe-results-list').innerText(),/HTTP 401/);
    assert.equal(await page.evaluate(()=>window.requests.filter(r=>r.body.messages?.[0]?.content==='Reply with only the word OK' && r.body.stream).length),4);
    await check();await click('[data-watch-model="tiny"]');await back();
    assert.equal(await el('[data-home-latest=ai] b').innerText(),'—');
    await click('#home-status');await click('[data-mon-run=ai]');await el('.service-card.state-ok').waitFor();
    assert.deepEqual(await page.evaluate(()=>[window.requests.at(-1).body.max_tokens??null,window.requests.at(-1).body.stream]),[null,true]);
    assert.equal(await page.evaluate(()=>window.requests.at(-1).authorization),'Bearer demo-only');
    assert.deepEqual(await el('[data-schedule]').evaluateAll(nodes=>nodes.map(n=>n.dataset.schedule)),['ai','http']);
    const latest=(await stored('frame_monitor_v1')).services[0].history.at(-1);
    assert.equal(latest.measurement,'ttft');
    assert.equal(latest.firstOutputKind,'reasoning');
    assert.equal(await el('[data-home-latest=ai] b').textContent(),Number((latest.latencyMs/1000).toFixed(3))+' s');
    assert.match(await el('.latest-latency').innerText(),/思考首字$/);
    assert.equal(await el('.uptime-bars .ubar').count(),30);
    await page.evaluate(()=>window.empty=true);await click('[data-mon-run=ai]');await el('.service-card.state-err').waitFor();
    assert.equal(await page.evaluate(()=>window.alerts),1);
    assert.match(await el('#toast.visible.error').textContent(),/告警.*tiny.*巡检失败/);
    assert.equal(await el('[data-home-latest=ai] b').textContent(),'失败');
    await click('[data-mon-add=ai]');await click('#svc-fill-relay');
    assert.equal(await el('#svc-apikey').inputValue(),'demo-only');
    const cachedCount=await page.evaluate(()=>window.requests.length);
    await click('#svc-pick-model');
    await click('[data-choice="busy"]');assert.equal(await el('#svc-model').inputValue(),'busy');
    assert.equal(await page.evaluate(()=>window.requests.length),cachedCount);
    await fill('#svc-url','https://other.invalid');
    assert.equal(await el('#svc-apikey').inputValue(),'');
    assert.equal(await el('#svc-model').inputValue(),'');
    await back();assert.ok(await el('#mon-editor-form').count()===0);
    await click('[data-mon-add=http]');
    assert.equal(await el('#svc-url').inputValue(),'');
    assert.equal(await el('#svc-apikey,#svc-model,#svc-fill-relay').count(),0);
    await fill('#svc-name','状态页');await fill('#svc-url','https://fixture.invalid/health');await fill('#svc-keyword','healthy');await fill('#svc-timeout','7');
    await click('#mon-editor-form button[type=submit]');await el('.service-card.state-ok').waitFor();
    assert.deepEqual(await page.evaluate(()=>[window.requests.at(-1).method,window.requests.at(-1).authorization]),['GET',null]);
    assert.equal(await el('[data-home-latest=ai] b').textContent(),'失败');
    assert.ok(!('apiKey' in (await stored('frame_monitor_v1')).services[1]));
    await click('[data-svc-del]');assert.equal(await el('.action-dialog[open] h2').innerText(),'删除这项监控？');
    await back();assert.equal(await el('.service-card').count(),2);
    assert.equal((await stored('frame_monitor_v1')).services[1].timeoutMs,7000);
    await click('[data-schedule=ai] .monitor-settings>summary');await click('[data-schedule=ai] [data-mon-int="15"]');
    await click('[data-schedule=http] .monitor-settings>summary');await click('[data-schedule=http] [data-mon-int="60"]');
    assert.deepEqual((await stored('frame_monitor_v1')).intervals,{ai:15,http:60});
    await back();
    const n=await page.evaluate(()=>window.requests.length);
    await page.evaluate(()=>{const now=Date.now;Date.now=()=>now()+16000;window.dispatchEvent(new Event('frame-resume'));});
    await page.waitForFunction(n=>window.requests.length>=n+1,n);
    assert.deepEqual(await page.evaluate(n=>window.requests.slice(n).map(v=>v.method),n),['POST']);
    assert.match(await el('#home-status').innerText(),/异常/);
    assert.equal(await el('[data-home-latest=ai] b').innerText(),'失败');
    assert.equal(await page.evaluate(()=>window.alerts),1,'Continuing failure must not repeat the alert');
    await open('monitor');await click('.monitor-settings>summary');await click('[data-mon-int="0"]');await check();
    assert.equal(await el('.service-card').count(),1);
    assert.match(await el('.svc-url-sub').innerText(),/模型健康检测/);
    await back();
    await page.evaluate(()=>{const now=Date.now;Date.now=()=>now()+46000;window.dispatchEvent(new Event('frame-resume'));});
    await page.waitForFunction(n=>window.requests.length>=n+2,n);
    assert.deepEqual(await page.evaluate(n=>window.requests.slice(n).map(v=>v.method),n),['POST','GET']);
    await click('.monitor-tile[data-monitor=http]');await click('.monitor-settings>summary');await click('[data-mon-int="0"]');
    assert.equal(await el('.service-card').count(),1);
    assert.match(await el('.svc-url-sub').innerText(),/站点检测/);
    await check();await back();
    console.log('PNG, QR playback, SSE, errors, cancellation, monitoring, alerts and resume passed');
    await load();await open('score');assert.equal(await el('.player-score').first().innerText(),'+5');
    await click('[data-home-relay=config]');assert.match(await el('.station-list').innerText(),/模拟站点/);
    await click('[data-home-relay=chat]');assert.match(await el('#chat-model-btn').innerText(),/tiny/);await click('[data-pocket=home]');
    await open('relay');await click('[data-rsub="chat"]');
    assert.equal(await el('.chat-title').innerText(),'附件会话');
    await click('.chat-bubble [data-open-file]');
    await page.waitForFunction(()=>document.querySelector('#chat-preview img')?.naturalWidth>0);
    await back();
    const countAttachments=()=>page.evaluate(()=>new Promise((resolve,reject)=>{
      const db=indexedDB.open('pocket-chat-files',1);
      db.onsuccess=()=>{
        const req=db.result.transaction('files').objectStore('files').count();
        req.onsuccess=()=>{db.result.close();resolve(req.result);};
        req.onerror=()=>reject(req.error);
      };
    }));
    const filesBefore=await countAttachments();
    assert.ok(filesBefore>0);
    await click('#chat-list-btn');await fill('.thread-search input','附件会话');
    for (const cancel of [back,()=>page.keyboard.press('Escape'),()=>click('.action-dialog[open] [data-dismiss]'),()=>page.mouse.click(5,5)]) {
      await click('.thread-row.selected [data-delete]');
      assert.equal(await el('.action-dialog[open] strong').innerText(),'附件会话');
      assert.ok(await el('.action-dialog[open] [data-dismiss]').evaluate(x=>x===document.activeElement));
      await cancel();
      assert.ok(await el('#chat-sheet').isVisible());
      assert.equal(await el('.thread-search input').inputValue(),'附件会话');
      assert.equal(await countAttachments(),filesBefore);
    }
    await click('.thread-row.selected [data-delete]');await acceptAction('删除这段会话？');
    assert.equal(await el('[data-thread]').count(),1);await back();
    assert.equal(await el('.chat-title').innerText(),'你好');
    assert.equal(await countAttachments(),0);
    await click('#relay-clear-chat');await back();assert.ok(await el('.chat-bubble').count()>0);
    await click('#relay-clear-chat');await acceptAction('清空这段会话？');assert.equal(await el('.chat-bubble').count(),0);
    await back();
    console.log('Thread reload, persisted image, deletion and storage cleanup passed');
    await open('vault');assert.ok(await el('#aes-unlock-form').isVisible());await back();
    assert.deepEqual(await stored('frame_aes_vault_v1'),envelope);
    await open('days');await click('[data-del-day]');await acceptAction('删除这个日子？');await back();assert.deepEqual(await stored('frame_days_v1'),[]);
    console.log('Nine in-app confirmations, seven option pickers, calendar, cancel paths and attachment protection passed');
    await check();
    console.log('State persistence and Android back navigation passed');
    await page.addInitScript(() => {
      const listeners = new Map();
      window.androidBridge = {};
      window.calls = [];
      window.posts = [];
      window.noticeEnabled=false;
      window.noticeRequests=0;
      window.Capacitor = {
        PluginHeaders: [
          {name:'GifQueue',methods:[{name:'status',rtype:'promise'}]},
          {name:'QrImage',methods:[{name:'save',rtype:'promise'}]},
          {name:'MonitorAlerts',methods:[
            {name:'addListener',rtype:'callback'},
            ...['status','authorize','settings','post'].map(name=>({name,rtype:'promise'}))
          ]},
          {name:'NetProbe',methods:[
            {name:'addListener',rtype:'callback'},
            ...['removeListener','request','streamChat','abortStream'].map(name=>({name,rtype:'promise'}))
          ]}
        ],
        nativeCallback(plugin,method,args,callback) {
          const key = crypto.randomUUID();
          if(plugin==='MonitorAlerts') {
            if(args.eventName==='openMonitor') window.tapNotification=()=>callback({});
            return key;
          }
          listeners.set(key,callback);
          return key;
        },
        async nativePromise(plugin,method,args) {
          if (plugin==='MonitorAlerts') {
            if (method==='authorize') {window.noticeRequests++;window.noticeEnabled=true;}
            if (method==='settings') window.settingsOpened=true;
            if (method==='post') {if(window.noticeEnabled)window.posts.push(args);return {sent:window.noticeEnabled};}
            return {enabled:window.noticeEnabled,headsUp:window.noticeEnabled,canRequest:!window.noticeRequests};
          }
          if (plugin==='GifQueue') return {jobs:[]};
          if (plugin==='QrImage') {
            window.pngSaved = args.data.startsWith('iVBORw0KGgo');
            return {saved:true};
          }
          window.calls.push(method);
          if (method==='removeListener') listeners.delete(args.callbackId);
          if (method==='streamChat') {
            const {model} = JSON.parse(args.body);
            if (args.stopAtFirstOutput && window.mockFirst !== undefined) {
              if (window.mockFirst === 0) return {ok:false,status:0,totalMs:2000,error:'连接超时'};
              if (window.mockFirst === -1) return {ok:true,status:200,totalMs:9000,rawFallback:JSON.stringify({choices:[{message:{content:'OK'}}]})};
              for (const cb of listeners.values()) {
                for (const [elapsedMs,delta] of [[11,{role:'assistant'}],[30,{content:' '}],[window.mockFirst,{content:'OK'}]]) {
                  cb({requestId:args.requestId,elapsedMs,data:JSON.stringify({model,choices:[{delta}]})});
                }
              }
              return {ok:true,status:200,ttftMs:window.mockFirst,contentMs:window.mockFirst,
                firstEventMs:11,firstOutputKind:'content',totalMs:window.mockFirst+1};
            }
            if (model==='bad') return {ok:false,status:502,totalMs:22,errorBody:'upstream unavailable'};
            if (model==='busy') return {ok:false,status:504,totalMs:40,errorBody:'timeout'};
            if (model==='silent') return {ok:true,status:200,totalMs:50,rawFallback:JSON.stringify({choices:[{message:{content:'native JSON'}}]})};
            for (const cb of listeners.values()) {
              for (const [elapsedMs,delta] of [[11,{role:'assistant'}],[95,{content:'native SSE'}]]) {
                cb({requestId:args.requestId,elapsedMs,data:JSON.stringify({model,choices:[{delta}]})});
              }
            }
            return {ok:true,status:200,ttftMs:95,contentMs:95,firstEventMs:11,firstOutputKind:'content',totalMs:101};
          }
          if (method==='request') return {ok:false,status:0,totalMs:2000,error:'连接超时'};
          return {};
        }
      };
    });
    const beforeUpgrade = await stored('frame_monitor_v1');
    await page.evaluate(state => {
      localStorage.setItem('frame_monitor_v1', JSON.stringify({...state, keepAwake:true}));
    }, beforeUpgrade);
    await load();
    assert.deepEqual(await stored('frame_monitor_v1'),beforeUpgrade,'Only the retired screen setting should be removed');
    await open('relay');await click('#relay-run-bench');
    await page.waitForFunction(()=>window.calls.filter(m=>m==='removeListener').length===4);
    await page.waitForFunction(()=>document.querySelector('.probe-results-list')?.innerText.includes('native SSE'));
    const results=await el('.probe-results-list').innerText();
    for (const check of [/TTFT\s+95ms/,/native JSON/,/HTTP 502/,/HTTP 504/]) assert.match(results,check);
    await click('[data-rsub="chat"]');
    assert.equal(await el('#chat-folder').getAttribute('accept'),'application/x-pocket-folder');
    assert.equal(await el('#chat-camera').getAttribute('capture'),'environment');
    assert.equal(await el('#chat-album').getAttribute('accept'),'image/*');
    await choose('album',path.join(shots,'口袋妖怪-icon-preview.png'));
    await el('#chat-tray img').waitFor();await click('#relay-send-btn');await replyDone();
    assert.match(await el('.chat-bubble.is-ai').last().innerText(),/native SSE/);
    await back();
    assert.equal(await el('[data-home-latest=ai] b').innerText(),'失败','Bench and chat must not replace monitor history');
    await open('monitor');
    assert.equal(await el('#mon-awake-toggle').count(),0);
    assert.doesNotMatch(await el('#tool-content').innerText(),/常亮/);
    await el('[data-notice-test]').waitFor();
    assert.equal(await page.evaluate(()=>window.noticeRequests),1);
    await click('[data-notice-test]');
    assert.ok(await page.evaluate(()=>window.posts[0]?.test));
    await click('[data-notice-settings]');assert.ok(await page.evaluate(()=>window.settingsOpened));
    await back();await click('.monitor-tile[data-monitor=http]');
    await click('[data-mon-run=http]');
    await page.waitForFunction(()=>document.querySelector('.service-list')?.innerText.includes('连接超时'));
    assert.equal(await page.evaluate(()=>window.calls.includes('keepScreenOn')),false);
    await el('.service-card.state-running').first().waitFor({state:'detached'});
    await click('[data-svc-toggle]');await back();await open('monitor');
    assert.match(await page.evaluate(()=>window.posts.at(-1).summary),/状态页.*超时/);
    await page.evaluate(()=>window.posts=[]);
    for (const [ms,state,bar,rgb] of [
      [5000,'ok','up','rgb(67, 114, 85)'], [5001,'warn','warn','rgb(136, 90, 32)'],
      [10000,'warn','warn','rgb(136, 90, 32)'],[10001,'err','down','rgb(162, 59, 45)'],
      [-1,'warn','warn','rgb(136, 90, 32)'], [0,'err','down','rgb(162, 59, 45)']
    ]) {
      await page.evaluate(n=>window.mockFirst=n,ms);
      await click(ms===5001 || ms===10001 ? '.service-card:first-child [data-svc-ping]' : '[data-mon-run=ai]');
      await page.waitForFunction(n=>document.querySelector('.service-card .latest-latency')?.textContent===(n>0?Number((n/1000).toFixed(3))+'s最新首字':n===0?'超时请求失败':'9s整包'),ms);
      assert.ok(await el('.service-card:first-child.state-'+state).isVisible());
      assert.equal(await el('.service-card:first-child .ubar:last-child').getAttribute('class'),'ubar '+bar);
      assert.equal(await el('.service-card:first-child .dot').evaluate(n=>getComputedStyle(n).color),rgb);
      await back();
      assert.equal(await el('#home-status .dot').getAttribute('class'),'dot '+state);
      assert.equal(await el('.monitor-tile[data-monitor=ai] .b-bars .ubar:last-child').getAttribute('class'),'ubar '+bar);
      if(ms===10001) assert.match(await el('#home-status').innerText(),/异常/);
      const label=ms>0?Number((ms/1000).toFixed(3))+' s':ms===0?'失败':'9 s';
      assert.equal(await el('[data-home-latest=ai] b').innerText(),label);
      assert.equal(await el('[data-home-latest=ai]').getAttribute('data-state'),state);
      if (ms===10001) await page.screenshot({path:path.join(shots,'home-alert-v124.png')});
      const expected=ms===0?2:(ms===10001 || ms===-1)?1:0;
      assert.equal(await page.evaluate(()=>window.posts.length),expected,'Notification count for '+ms);
      await open('monitor');
    }
    assert.deepEqual(await el('.service-card:first-child .ubar:nth-last-child(-n+6)').evaluateAll(nodes=>nodes.map(n=>n.classList[1])),['up','warn','warn','down','warn','down']);
    const alerts=await page.evaluate(()=>window.posts);
    assert.match(alerts[0].summary,/tiny.*首字 10\.001 秒/);
    assert.match(alerts[1].summary,/tiny.*巡检超时/);
    assert.doesNotMatch(JSON.stringify(alerts),/https?:|fixture.invalid|apiKey|Bearer/);
    await click('[data-mon-run=ai]');await el('.service-card.state-running').first().waitFor({state:'detached'});
    assert.equal(await page.evaluate(()=>window.posts.length),2,'Persistent red is not repeated');
    await back();await click('[data-home-relay="config"]');await click('[data-edit-station]');
    await fill('#cfg-st-name','保留编辑草稿');
    await page.evaluate(()=>window.tapNotification());
    await el('[data-mon-run=ai]').waitFor();
    await back();assert.equal(await el('#cfg-st-name').inputValue(),'保留编辑草稿');
    await back();await back();await open('monitor');
    await page.evaluate(()=>{window.noticeEnabled=false;window.dispatchEvent(new Event('frame-resume'));});
    await page.waitForFunction(()=>document.querySelector('#notification-panel').innerText.includes('系统通知未开启'));
    await click('[data-mon-alert=ai]');assert.ok(await el('#notification-panel').isHidden());
    assert.ok(await el('[data-notice-test]').isHidden());
    await click('[data-mon-alert=ai]');assert.equal(await page.evaluate(()=>window.noticeRequests),1);
    console.log('Android permission, settings, notification tap, draft restore, recovery and red alert deduplication passed');
    console.log('First token thresholds 5000, 5001, 10000, 10001 ms, JSON fallback and timeout passed');
    await back();await open('qrflow');await fill('#qr-text-inp','PNG');await click('#qr-save-btn');
    await page.waitForFunction(()=>window.pngSaved);await back();await check();
    console.log('Simulated native NetProbe events, JSON fallback, 502/504, timeout, settings migration and PNG save passed');
  } catch (e) {
    await page.screenshot({path:path.join(shots,'tool-test-error.png')});
    throw e;
  } finally {await browser.close();}
}
main().catch(err=>{console.error(err);process.exitCode=1;});
