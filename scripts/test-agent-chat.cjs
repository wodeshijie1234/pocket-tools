// Test the source tree with a mock Capacitor bridge. No network or Android device.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
async function main(){
  const root=path.resolve(__dirname,'../android-ui');
  const {build}=await import('vite');
  const bundle=await build({root,logLevel:'error',configFile:false,
    define:Object.fromEntries(['DEEPSEEK','SILICONFLOW','RELAY','ZIMAGE'].map(k=>['__POCKET_'+k+'_KEY__','""'])),
    build:{write:false,minify:false}});
  const assets=new Map(bundle.output.map(o=>['/'+o.fileName,o.code??o.source]));
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try {
    const page=await browser.newPage({viewport:{width:411,height:855},isMobile:true,hasTouch:true,serviceWorkers:'block'});
    const errors=[],requests=[],searches=[];
    let releaseSearch, profiles=null;
    const delayedSearch = new Promise(resolve=>{releaseSearch=resolve});
    page.on('pageerror',err=>{if(!/plugin is not implemented on web/.test(err.message))errors.push(err.message);});
    page.setDefaultTimeout(6500);
    await page.route('**/*',async route=>{
      const url=new URL(route.request().url());
      if (url.hostname==='api.github.com' && url.pathname.endsWith('/contributors')) {
        return route.fulfill({status:profiles ? 200 : 404,headers:{'access-control-allow-origin':'*'},json:profiles || {}});
      }
      if (url.origin==='https://mock-relay.test' && url.pathname.endsWith('/chat/completions')){
        if(route.request().method()==='OPTIONS') return route.fulfill({headers:{'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'POST'}});
        const curBody=route.request().postDataJSON();
        // 只记录主对话流式请求；PR 版完成后的短标题/追问建议（stream:false）不计入
        if(curBody && curBody.stream!==false) requests.push(curBody);
        {
          // 模型自己决定调用哪个工具：交付类请求由模型给出 control_phone / save_file 调用，
          // 执行层不再按用户措辞强制改写工具选择。
          const lastRole=curBody.messages.at(-1)?.role;
          const lastText=typeof curBody.messages.at(-1)?.content==='string'?curBody.messages.at(-1).content:'';
          if(lastRole==='user' && (lastText.includes('PDF 总结') || lastText.includes('整理成 Excel 表格'))) {
            const calls=lastText.includes('Excel')
              ? [{name:'save_file',arguments:JSON.stringify({filename:'清单.xlsx',docType:'xlsx',content:'项目,数量\n样品,2'})},
                 {name:'control_phone',arguments:JSON.stringify({goal:'把清单.xlsx 发给 QQ 好友小王'})}]
              : [{name:'control_phone',arguments:JSON.stringify({goal:lastText})}];
            const tool_calls=calls.map((fn,index)=>({index,id:'file'+index,type:'function',function:fn}));
            return route.fulfill({contentType:'text/event-stream',headers:{'access-control-allow-origin':'*'},
              body:'data: '+JSON.stringify({choices:[{delta:{tool_calls}}]})+'\n\ndata: [DONE]\n\n'});
          }
        }
        if(curBody.messages.at(-1).content==='延迟工具测试'){
          const tool_calls=['fetch_webpage','control_phone'].map((name,index)=>({index,id:'mock'+index,type:'function',function:{name,arguments:'{}'}}));
          return route.fulfill({contentType:'text/event-stream',headers:{'access-control-allow-origin':'*'},
            body:'data: '+JSON.stringify({choices:[{delta:{content:'部分回复',tool_calls}}]})+'\n\ndata: [DONE]\n\n'});
        }
        {
          // 工具轮之后，模型会看到工具真实返回并据此作答：mock 直接转述工具结果，等价于模型照实汇报。
          const msgs=curBody.messages;
          const lastMsg=msgs.at(-1);
          const lastTool=[...msgs].reverse().find(m=>m.role==='tool' && typeof m.content==='string');
          let replyText='已收到测试';
          if(lastMsg?.role==='tool' && typeof lastMsg.content==='string') replyText=lastMsg.content;
          else if(typeof lastMsg?.content==='string' && lastMsg.content.startsWith('手机操控任务已结束') && lastTool) replyText=lastTool.content;
          return route.fulfill({contentType:'text/event-stream',headers:{'access-control-allow-origin':'*'},
            body:'data: '+JSON.stringify({choices:[{delta:{content:replyText}}]})+'\n\ndata: [DONE]\n\n'});
        }
      }
      if(url.hostname==='cn.bing.com' && url.pathname==='/search'){
        searches.push(url.searchParams.get('q'));
        if (searches.at(-1)==='明天的天气') await delayedSearch;
        return route.fulfill({headers:{'access-control-allow-origin':'*'},contentType:'text/html',
          body:'<li class="b_algo"><h2><a href="https://example.test/">离线天气</a></h2><p>测试温度23度</p></li>'});
      }
      if(url.origin!=='https://localhost')return route.abort();
      const file=url.pathname==='/'?'/index.html':url.pathname;
      if(assets.has(file))return route.fulfill({body:assets.get(file),contentType:file.endsWith('.js')?'application/javascript':file.endsWith('.html')?'text/html':file.endsWith('.css')?'text/css':'application/octet-stream'});
      const pub=path.join(root,'public'),abs=path.join(pub,file);
      if(abs.startsWith(pub+path.sep)&&fs.existsSync(abs)&&fs.statSync(abs).isFile())return route.fulfill({path:abs});
      return route.abort();
    });
    await page.addInitScript(()=>{
      localStorage.setItem('frame_relay_v1', JSON.stringify({
        activeStationId:'st_test',subTab:'chat',
        stations:[{id:'st_test',name:'测试站',baseUrl:'https://mock-relay.test',apiKey:'fixture',
          activeModel:'offline',models:['offline'],probeModels:[],systemPrompt:'',temperature:0.7}],probeResults:{}
      }));
      Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async s=>{window.copied=s}}});
      window.receipts=[];window.handlers={};window.started=[];window.stops=[];
      window.tasks=[{id:'task-fixture',type:'agent',status:'pending',goal:'离线任务',triggerAt:Date.now()+60000}];
      window.Capacitor={
        PluginHeaders:[{name:'ScheduledTask',methods:['list','cancel'].map(name=>({name,rtype:'promise'}))},{name:'PhoneAgent',methods:[{name:'addListener',rtype:'callback'},
          ...['getLookupRoute','runNativeGoal','voiceImageReceipt','setWakeWordConfig','ensureNativeListening','removeListener','confirmChatSubmit','getWakeWordConfig','setAntiInterferenceLevel','savePlannerConfig','getStatus','requestMicPermission','startNativeSession','stopNativeSession','stopAudioCapture','hideOverlay','waitForUi','saveDeliverable'].map(name=>({name,rtype:'promise'}))]}],
        nativeCallback(plugin,method,opts,callback){window.handlers[opts.eventName]=callback;return opts.eventName},
        async nativePromise(plugin,method,opts){
          if(plugin==='ScheduledTask'){
            if(method==='list')return {tasks:window.tasks};
            if(method==='cancel' && window.allowCancel){
              window.tasks=window.tasks.filter(t=>t.id!==opts.id);
              return {ok:true};
            }
            return {ok:false};
          }
          if(method==='confirmChatSubmit')window.receipts.push(opts);
          if(method==='voiceImageReceipt'){
            if(opts.image) window.shareImages=(window.shareImages||[]).concat(opts.image);
            return {accepted:opts.id!=='stale',chooserStarted:opts.id==='toShare'};
          }
          if(method==='getWakeWordConfig')return {antiInterferenceLevel:Number(localStorage.getItem('mockVoice')??1)};
          if(method==='setAntiInterferenceLevel'){
            localStorage.setItem('mockVoice',String(opts.level));
            return {ok:true,level:opts.level};
          }
          if(method==='getLookupRoute' && window.blockRoute) return new Promise(resolve=>{window.releaseRoute=resolve});
          if(method==='getLookupRoute')return {tool:window.lookupRoute || ''};
          if(method==='runNativeGoal'){window.started.push(opts.requestId);window.lastGoal=opts.goal;window.lastRequest=opts.request;window.lastDoc=opts.document}
          if(method==='stopNativeSession')window.stops.push(opts?.requestId);
          if(method==='startNativeSession')window.sessionStarted=true;
          if(method==='getStatus' && window.statusFailure)throw new Error('offline status failure');
          if(method==='getStatus')return {accessibilityEnabled:true,micGranted:true};
          if(method==='requestMicPermission' && window.delayMic)return new Promise(resolve=>{ window.grant=()=>resolve({granted:true}) });
          if(method==='requestMicPermission')return {granted:true};
          if(method==='saveDeliverable'){window.saveAttempts=(window.saveAttempts||0)+1;return {ok:true,savedToDownloads:true,filename:opts.filename,path:'Download/口袋妖怪/'+(opts.filename||''),bytes:String(opts.content||'').length}}
          return {ok:true};
        }
      };
    });
    try{
      await page.goto('https://localhost/');
      await page.locator('#splash').waitFor({state:'detached'});
      const settings=page.locator('#pocket-nav [data-pocket="settings"]');
      const enterAbout=()=>page.locator('.sys-settings [data-q-tool="about"]').click();
      await settings.click();
      await page.locator('[data-voice-level="2"]').click();
      await page.waitForFunction(()=>localStorage.getItem('mockVoice')==='2');
      await enterAbout();
      const checkAvatars=()=>page.waitForFunction(()=>{
        const rows=[...document.querySelectorAll('#about-contributors a')];
        return rows.length===2 && rows.every(el=>el.querySelector('img')?.naturalWidth>0 && !el.querySelector('small'));
      });
      await checkAvatars();
      await page.evaluate(()=>localStorage.removeItem('pocket.voice.sensitivity.v1'));
      await page.reload();
      await page.locator('#splash').waitFor({state:'detached'});
      await settings.click();
      await page.locator('[data-voice-level="2"][aria-pressed="true"]').waitFor();
      await page.locator('[data-voice-level="0"]').click();
      await page.waitForFunction(()=>localStorage.getItem('mockVoice')==='0');
      profiles=['cc-pocket','wodeshijie1234','example'].map(login=>({login,contributions:999}));
      await enterAbout();
      await page.waitForFunction(()=>document.querySelectorAll('#about-contributors a').length===3);
      await page.waitForFunction(()=>document.querySelectorAll('#about-contributors img').length===2);
      assert.doesNotMatch(await page.locator('#about-contributors').innerText(),/999|提交|commits/);
      assert.doesNotMatch(await page.evaluate(()=>localStorage.getItem('pocket.contributors.profiles.v1')),/999|contributions/);
      console.log('Settings passed: native sensitivity, restart, bundled avatars on 404, no counts and broken-avatar fallback.');
      await page.locator('#pocket-nav [data-pocket="chat"]').click();
      const input=page.locator('#relay-chat-input');
      await input.waitFor({state:'visible'});
      const submit=(id,text='离线测试',expires=Date.now()+5000)=>page.evaluate(({id,text,expires})=>window.handlers.agentChatSubmit({id,text,expires}),{id,text,expires});
      const orb=page.locator('#pocket-voice-orb');
      await page.evaluate(()=>{window.statusFailure=true});
      await orb.click();
      await page.evaluate(()=>{window.statusFailure=false;window.delayMic=true});
      await orb.click();
      await page.waitForFunction(()=>!!window.grant);
      await page.locator('#sd-close-btn').click();
      await page.evaluate(()=>{window.grant();window.delayMic=false});
      assert.equal(await page.evaluate(()=>!!window.sessionStarted),false);
      await orb.click();
      await page.waitForFunction(()=>window.sessionStarted);
      assert.match(await page.locator('#skydive-overlay').innerText(),/准备麦克风/);
      await page.evaluate(()=>{
        window.handlers.nativeStatus({caption:'要用哪种格式？',state:'listening'});
        window.handlers.voiceState({state:'ready'});
      });
      assert.match(await page.locator('#skydive-overlay').innerText(),/要用哪种格式/);
      const meter = () => page.locator('#sd-wave').evaluate(w => Number(w.style.getPropertyValue('--sd-lvl')));
      await page.evaluate(()=>window.handlers.voiceLevel({captureId:0,level:0.08}));
      assert.equal(await meter(),0.08);
      await page.evaluate(()=>window.handlers.voiceLevel({captureId:88,level:0.9}));
      assert.equal(await meter(),0.08);
      await page.evaluate(()=>window.handlers.voiceState({captureId:0,state:'no_signal'}));
      assert.equal(await meter(),0);
      assert.match(await page.locator('#skydive-overlay').innerText(),/暂未收到麦克风信号/);
      await page.evaluate(()=>window.handlers.voiceState({captureId:0,state:'ready'}));
      assert.match(await page.locator('#skydive-overlay').innerText(),/正在聆听/);
      await page.evaluate(()=>window.handlers.voiceState({state:'media'}));
      await page.evaluate(()=>window.handlers.voiceLevel({captureId:0,level:0.9}));
      assert.equal(await meter(),0);
      assert.match(await page.locator('#skydive-overlay').innerText(),/外放保护/);
      await page.locator('#sd-kbd-btn').click();
      await page.evaluate(()=>{window.sessionStarted=false;window.handlers.voiceState({state:'ready'})});
      await page.locator('#sd-text-input').waitFor({state:'visible'});
      assert.equal(await page.evaluate(()=>!!window.sessionStarted),false);
      await page.locator('#sd-kbd-btn').click();
      await page.waitForFunction(()=>window.sessionStarted);
      await page.evaluate(()=>{window.stops=[]});
      console.log('Voice lifecycle passed: status retry, permission race, playback gate, keyboard pause/restart.');
      await page.evaluate(()=>window.handlers.nativeStatus({state:'running',caption:'执行中'}));
      assert.equal(await page.locator('#skydive-overlay').isVisible(),false);
      await submit('unique');
      await page.evaluate(()=>window.handlers.agentStoppedByUser({reason:'task_done'}));
      assert.equal(requests.length,1);
      assert.equal(requests[0].messages.at(-1).content,'离线测试');
      assert.equal(await input.inputValue(),'');
      await submit('unique');
      await input.fill('未发送的草稿');
      await submit('conflict');
      assert.equal(await input.inputValue(),'未发送的草稿');
      await input.fill('');
      await submit('expired','过期请求',1);
      assert.equal(requests.length,1);
      assert.deepEqual(await page.evaluate(()=>window.receipts),[
        {id:'unique',accepted:true},{id:'conflict',accepted:false},{id:'expired',accepted:false}
      ]);
      const ai=page.locator('.is-ai .chat-msg-text').last(), bar=page.locator('#chat-sel-bar');
      await page.waitForFunction(()=>document.querySelector('.is-ai .chat-telemetry')?.textContent.includes('耗时'));
      assert.match(await page.locator('.chat-sent-time').first().innerText(),/发送于 \d\d:\d\d:\d\d/);
      const select=async(target,from,to)=>target.evaluate((el,[from,to])=>{
        const text=document.createTreeWalker(el,NodeFilter.SHOW_TEXT).nextNode();
        const sel=window.getSelection();
        sel.setBaseAndExtent(text,from,text,to);
      },[from,to]);
      const checkMenu=async()=>{
        await bar.waitFor({state:'visible'});
        await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
        const b=await bar.boundingBox();
        const r=await page.evaluate(()=>{
          const rect=getSelection().getRangeAt(0).getBoundingClientRect();
          return {top:rect.top,bottom:rect.bottom,left:rect.left,right:rect.right};
        });
        assert.ok(b.x>=0 && b.x+b.width<=page.viewportSize().width && b.width<215,JSON.stringify(b));
        assert.ok(b.x<r.right && b.x+b.width>r.left,JSON.stringify({r,b}));
        assert.ok(Math.abs(b.y+b.height-r.top+10)<2 || Math.abs(b.y-r.bottom-30)<2,JSON.stringify({r,b}));
        assert.equal(await bar.evaluate(el=>el.ownsSelection()),true);
      };
      const before=await input.boundingBox();
      const cdp=await page.context().newCDPSession(page);
      const word=await ai.evaluate(el=>{
        const range=document.createRange();
        range.selectNodeContents(el);
        const r=range.getClientRects()[0];
        return {x:r.left+8,y:(r.top+r.bottom)/2};
      });
      await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[word]});
      await bar.waitFor({state:'visible'});
      await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      await checkMenu();
      await page.keyboard.press('Escape');
      await bar.waitFor({state:'hidden'});
      await select(ai,1,3);
      await checkMenu();
      assert.deepEqual(await bar.locator('button').allTextContents(),['追问','复制']);
      assert.deepEqual(await input.boundingBox(),before);
      await page.locator('#chat-sel-copy').tap();
      assert.equal(await page.evaluate(()=>window.copied),'收到');
      await bar.waitFor({state:'hidden'});
      await input.fill('草稿保留');
      await input.evaluate(el=>el.select());
      assert.equal(await bar.evaluate(el=>el.ownsSelection()),false);
      assert.equal(await input.evaluate(el=>el.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}))),true);
      await input.blur();
      await select(page.locator('.is-user .chat-msg-text').first(),4,2);
      await checkMenu();
      await page.locator('#chat-sel-ask').tap();
      assert.equal(await page.locator('#chat-quote-text').textContent(),'追问引用：测试');
      assert.equal(await input.inputValue(),'草稿保留');
      assert.equal(await input.evaluate(el=>el===document.activeElement),true);
      assert.equal(requests.length,1);
      await page.locator('#chat-quote-clear').click();
      await input.fill('');
      const longText='测试长段文字'.repeat(175);
      await ai.evaluate((el,text)=>{el.textContent=text},longText);
      await select(ai,0,longText.length);
      await bar.waitFor({state:'visible'});
      await page.locator('#chat-sel-copy').tap();
      assert.equal(await page.evaluate(()=>window.copied),longText);
      const scroll=page.locator('#relay-chat-scroll');
      await scroll.evaluate(el=>{el.scrollTop=0});
      await select(ai,0,2);
      await checkMenu();
      await scroll.evaluate(el=>{el.scrollTop=el.scrollHeight});
      await bar.waitFor({state:'hidden'});
      await scroll.evaluate(el=>{el.scrollTop=0});
      await checkMenu();
      const r=await ai.boundingBox();
      await scroll.evaluate((el,y)=>{el.scrollTop=y-el.getBoundingClientRect().top-8},r.y);
      await page.waitForFunction(()=>document.querySelector('#chat-sel-bar').classList.contains('below'));
      await checkMenu();
      await scroll.evaluate(el=>{el.scrollTop=0});
      await page.setViewportSize({width:950,height:630});
      await checkMenu();
      await page.evaluate(()=>{document.documentElement.dataset.mode='dark'});
      await select(ai,8,14);
      await checkMenu();
      if(process.env.CHAT_TEST_IMAGE)await page.screenshot({path:process.env.CHAT_TEST_IMAGE});
      await page.keyboard.press('Escape');
      await bar.waitFor({state:'hidden'});
      await page.setViewportSize({width:411,height:855});
      await ai.evaluate(el=>{el.textContent='已收到测试'});
      console.log('Selection passed: both roles, touch copy, long copy, quote with draft, scroll, resize and input isolation.');
      await input.fill('打开计算器');
      await page.locator('#relay-send-btn').click();
      await page.waitForFunction(()=>window.started.length===1);
      await page.evaluate(()=>window.handlers.goalResult({requestId:'unrelated',ok:true,summary:'other'}));
      await page.evaluate(()=>window.handlers.nativeStatus({caption:'第一段正在执行'}));
      await select(ai,3,6);
      await checkMenu();
      await page.evaluate(()=>window.handlers.nativeStatus({caption:'第二段正在执行'}));
      assert.equal(await page.evaluate(()=>getSelection().toString()),'第一段');
      await page.locator('#chat-sel-copy').tap();
      await page.waitForFunction(()=>document.querySelector('.is-ai:last-child .chat-msg-text')?.textContent.includes('第二段'));
      assert.equal(await page.locator('#relay-stop-btn').isVisible(),true);
      await page.locator('#relay-stop-btn').click();
      await page.waitForFunction(()=>window.stops.some(id=>id===window.started[0]));
      await page.locator('#relay-stop-btn').waitFor({state:'hidden'});
      await page.waitForFunction(()=>document.querySelector('.is-ai:last-child .chat-telemetry')?.textContent.includes('耗时'));
      await page.evaluate(()=>window.lookupRoute='web_search');
      await input.fill('今天北京天气怎么样');
      await page.locator('#relay-send-btn').click();
      await page.waitForFunction(()=>document.querySelector('.is-ai:last-child .chat-telemetry')?.textContent.includes('HTTP 200'));
      assert.deepEqual(searches,['今天北京天气怎么样']);
      assert.equal(await page.evaluate(()=>window.started.length),1);
      const searchRequest=requests.at(-1);
      assert.match(searchRequest.messages.find(m=>m.role==='tool').content,/测试温度23度/);
      assert.equal(searchRequest.tools,undefined);
      await page.evaluate(()=>window.lookupRoute='control_phone');
      await input.fill('查一下今天的电影排片');
      await page.locator('#relay-send-btn').click();
      await page.waitForFunction(()=>window.started.length===2);
      assert.equal(await page.evaluate(()=>window.lastGoal),'查一下今天的电影排片');
      await page.evaluate(()=>window.handlers.goalResult({requestId:window.started[1],ok:true,summary:'离线场次'}));
      await page.waitForFunction(()=>document.querySelector('.is-ai:last-child .chat-telemetry')?.textContent.includes('HTTP 200'));
      assert.match(requests.at(-1).messages.find(m=>m.role==='tool').content,/离线场次/);
      assert.equal(searches.length,1);
      await page.evaluate(()=>window.lookupRoute='web_search');
      const beforeCancel=requests.length;
      await input.fill('明天的天气');
      const pendingSearch=page.waitForRequest(req=>req.url().startsWith('https://cn.bing.com/search?'));
      await page.locator('#relay-send-btn').click();
      await pendingSearch;
      await page.locator('#relay-stop-btn').click();
      await page.waitForFunction(()=>document.querySelector('.is-ai:last-child .chat-telemetry')?.textContent.includes('已停止'));
      releaseSearch();
      assert.equal(requests.length,beforeCancel);
      await page.evaluate(()=>window.handlers.voiceTaskDone({goal:'语音计时',summary:'完成',ts:Date.now(),procMs:2350,ok:true}));
      await page.waitForFunction(()=>document.querySelector('.is-ai:last-child .chat-telemetry')?.textContent.includes('耗时 2.35s'));
      assert.match(await page.locator('.chat-sent-time').first().innerText(),/发送于 \d\d:\d\d:\d\d/);
      console.log('Lookup passed: built-in search when unavailable, local phone when available, timing including voice.');
      await page.evaluate(()=>{window.lookupRoute=''});
      const sendText=async value=>{await input.fill(value);await page.locator('#relay-send-btn').click()};
      const stopTurn=async()=>{
        await page.locator('#relay-stop-btn').tap();
        await page.locator('#relay-send-btn').waitFor({state:'visible',timeout:900});
      };
      // Keep an ordinary fetch stream open even after abort to emulate a late WebView callback.
      await page.evaluate(()=>{
        window.blockRoute=false;
        const oldFetch=window.fetch;
        window.fetch=async(url,options)=>{
          if(String(url).startsWith('https://mock-relay.test/') && options.body.includes('连续分片测试')){
            window.fetch=oldFetch;
            window.streamSignal=options.signal;
            const event=text=>'data: '+JSON.stringify({choices:[{delta:{content:text}}]})+'\n\n';
            const encode=value=>new TextEncoder().encode(value);
            return new Response(new ReadableStream({
              start(controller){
                controller.enqueue(encode(event('片段').repeat(500)));
                window.sendLateChunk=()=>{controller.enqueue(encode(event('迟到分片')));controller.close()};
              }
            }),{headers:{'content-type':'text/event-stream'}});
          }
          return oldFetch(url,options);
        };
      });
      await sendText('连续分片测试');
      await page.waitForFunction(()=>document.querySelector('.is-ai:last-child .chat-msg-text')?.textContent.includes('片段'.repeat(500)));
      await stopTurn();
      assert.equal(await page.evaluate(()=>window.streamSignal.aborted),true);
      await page.evaluate(()=>{window.sendLateChunk(); window.blockRoute=true});
      assert.equal((await ai.innerText()).trim(),'片段'.repeat(500));
      await sendText('未完成路由');
      await page.waitForFunction(()=>!!window.releaseRoute);
      await stopTurn();
      await page.evaluate(()=>{
        window.blockRoute=false;
        window.releaseRoute({tool:'control_phone'});
        window.calledTools=[];
        window.__mockChatTool=name=>{
          window.calledTools.push(name);
          return new Promise(resolve=>{window.releaseTool=resolve});
        };
      });
      await sendText('延迟工具测试');
      await page.waitForFunction(()=>!!window.releaseTool);
      await stopTurn();
      assert.match(await ai.innerText(),/部分回复/);
      await sendText('停止后继续');
      await page.evaluate(()=>window.releaseTool({ok:true,summary:'旧工具结果'}));
      await page.locator('#relay-stop-btn').waitFor({state:'hidden'});
      assert.deepEqual(await page.evaluate(()=>window.calledTools),['fetch_webpage']);
      assert.equal(await page.evaluate(()=>window.started.length),2);
      assert.equal(requests.length,beforeCancel+2);
      assert.match(await ai.innerText(),/已收到测试/);
      assert.doesNotMatch(await page.locator('#relay-chat-scroll').textContent(),/旧工具结果/);
      console.log('Stop passed: 500 stream chunks, blocked lookup, slow tool, partial reply, immediate resend and late result isolation.');
      await page.evaluate(()=>{delete window.__mockChatTool});
      const delivery='帮我写一份关于本周工作的 PDF 总结，然后用微信发送给好友小林';
      await sendText(delivery);
      // 有副作用的手机操控（发文件/发消息）执行前会弹确认框，用户确认后才开始
      await page.locator('.action-dialog[open] [data-accept]').click();
      await page.waitForFunction(()=>window.started.length===3);
      assert.equal(await page.evaluate(()=>window.lastGoal),delivery);
      assert.equal(await page.evaluate(()=>window.lastRequest),delivery);
      const receipt=async(ok,summary)=>page.evaluate(({ok,summary})=>window.handlers.goalResult({
        requestId:window.started.at(-1),ok,summary
      }),{ok,summary});
      await receipt(false,'已保存到下载目录，未核实收件人');
      await page.locator('#relay-stop-btn').waitFor({state:'hidden'});
      assert.match(await ai.innerText(),/未核实收件人/);
      assert.doesNotMatch(await page.locator('.is-ai .chat-role').last().innerText(),/已完成/);
      await page.locator('#chat-files').setInputFiles({name:'资料.txt',mimeType:'text/plain',buffer:Buffer.from('样品数量2。')});
      await page.locator('#chat-tray [data-remove-file]').waitFor({state:'visible'});
      const attached='根据资料整理成 Excel 表格，发给 QQ 好友小王';
      await sendText(attached);
      await page.locator('.action-dialog[open] [data-accept]').click();
      await page.waitForFunction(()=>window.started.length===4);
      assert.equal(await page.evaluate(()=>window.lastRequest),attached);
      assert.equal(await page.evaluate(()=>window.lastGoal),'把清单.xlsx 发给 QQ 好友小王');
      await receipt(true,'清单.xlsx 已发送给小王');
      await page.locator('#relay-stop-btn').waitFor({state:'hidden'});
      assert.match(await ai.innerText(),/清单.xlsx 已发送给小王/);
      assert.equal(await page.evaluate(()=>window.started.length),4);
      assert.equal(await page.evaluate(()=>window.saveAttempts||0),1);
      console.log('Document delivery passed: original instruction, native receipt, attachment content and no duplicate tool send.');
      const settledRequests=requests.length;
      await page.locator('#chat-list-btn').click();
      await page.locator('#chat-sched-entry').click();
      await page.locator('#sched-page-modal [data-card]').click();
      const detail=page.locator('.sched-detail-modal');
      const remove=detail.locator('[data-detail-del]');
      await remove.click();
      await page.locator('.action-dialog [data-accept]').click();
      await page.waitForFunction(()=>document.querySelector('.sched-detail-modal [data-detail-del]')?.disabled===false);
      assert.equal(await page.locator('#sched-page-modal [data-card]').count(),1);
      await page.evaluate(()=>window.allowCancel=true);
      await remove.click();
      await page.locator('.action-dialog [data-accept]').click();
      await detail.waitFor({state:'detached'});
      await page.locator('#sched-page-modal .sched-empty').waitFor({state:'attached'});
      assert.equal(await page.locator('#sched-page-modal [data-card]').count(),0);
      assert.equal(requests.length,settledRequests);
      await page.evaluate(async()=>{
        const seen=[];
        window.addEventListener('pocket-voice-thread', e=>seen.push(e.detail));
        let calls=0;
        const card={kind:'image',dataUrl:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='};
        window.__mockChatTool=async (name,{prompt})=>{
          if(name!=='generate_image') throw Error('wrong image tool');
          calls++;
          if(prompt==='delayed') await new Promise(r=>{window.releasePic=r});
          return {ok:true,summary:'图片已生成',card};
        };
        await window.handlers.voiceImageRequest({id:'stale',prompt:'expired'});
        const late=window.handlers.voiceImageRequest({id:'delayed',prompt:'delayed'});
        while(!window.releasePic) await new Promise(r=>setTimeout(r,10));
        window.handlers.voiceImageCancelled({id:'delayed'});
        window.releasePic();
        await late;
        await window.handlers.voiceImageRequest({id:'valid',prompt:'画一张山水画'});
        if(calls!==2 || seen.length!==1 || seen[0].toolCards?.[0]?.dataUrl!==card.dataUrl)
          throw Error('image cancellation or result loss');
        for(const id of ['toShare','noChooser']) await window.handlers.voiceImageRequest({id,prompt:'画一张山水画',request:'画一张山水画然后分享',share:true});
        if(window.shareImages?.length!==2 || window.shareImages[0]!==card.dataUrl || !seen[1]?.summary?.includes('确认')
          || !seen[2]?.summary?.includes('未能打开') || !seen[2]?.toolCards?.length || seen.some(r=>r.summary.includes('已发送')))
          throw Error('image sharing or receipt mismatch');
        delete window.__mockChatTool;
      });
      await page.locator('.chat-tool-img').last().waitFor({state:'attached',timeout:4000});
      console.log('Voice image passed: rejected stale job, suppressed cancelled result, rendered image in voice thread.');
      assert.deepEqual(errors,[]);
      console.log('Voice to chat passed: one real composer request, no duplicate, drafts preserved, expired submission rejected, scoped cancellation, schedule refresh.');
    }catch(err){
      releaseSearch();
      console.error(errors,await page.evaluate(()=>({handlers:Object.keys(window.handlers||{}),receipts:window.receipts,dialogs:[...document.querySelectorAll('dialog[open]')].map(d=>d.id)})));
      throw err;
    }
  }finally{await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1});
