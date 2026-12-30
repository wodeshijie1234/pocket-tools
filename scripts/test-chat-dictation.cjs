const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require('playwright');
const ui = path.resolve(__dirname, '../android/app/src/main/assets/public');

async function test(browser, native) {
  const page = await browser.newPage({viewport:{width:360,height:780},isMobile:true,hasTouch:true});
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    const file = path.join(ui, url.pathname === '/' ? 'index.html' : url.pathname);
    if (url.origin !== 'https://localhost' || !file.startsWith(ui + path.sep) || !fs.existsSync(file)) return route.abort();
    return route.fulfill({path:file});
  });
  await page.addInitScript(native => {
    localStorage.setItem('frame_relay_v1',JSON.stringify({activeStationId:'a',stations:[
      {id:'a',name:'测试',baseUrl:'https://fixture.invalid',apiKey:'test-only',models:['test'],activeModel:'test'}
    ]}));
    window.calls = [];
    if (native) {
      const listeners = new Map();
      window.listeners = listeners;
      window.Capacitor = {
        PluginHeaders:[{name:'PhoneAgent',methods:[
          {name:'addListener',rtype:'callback'},
          ...['requestMicPermission','startVoiceInput','stopVoiceInput','removeListener','getStatus'].map(name=>({name,rtype:'promise'}))
        ]}],
        nativeCallback(_, method, args, callback) {
          listeners.set(args.eventName, callback);
          return args.eventName;
        },
        async nativePromise(_, method, args) {
          if (method === 'requestMicPermission') return {granted:!window.deny};
          if (method === 'removeListener') listeners.delete(args.eventName);
          if (method === 'startVoiceInput') calls.push('start');
          if (method === 'stopVoiceInput') calls.push(args?.cancel ? 'cancel' : 'stop');
          return {ok:true};
        }
      };
      window.emitVoice = (text,final) => listeners.get('voiceResult')({text,final});
    } else {
      window.SpeechRecognition = class {
        start() { calls.push('start'); window.rec = this; }
        stop() { calls.push('stop'); }
        abort() { calls.push('cancel'); }
      };
      window.emitVoice = (text,final) => rec.onresult({results:[{0:{transcript:text},isFinal:final}]});
    }
  },native);
  await page.goto('https://localhost/');
  await page.locator('#splash').waitFor({state:'detached'});
  await page.locator('#home-chat-mini').click();
  const mic=page.locator('#chat-voice-input-btn'), input=page.locator('#relay-chat-input');
  const emit=(text,final=false)=>page.evaluate(([text,final])=>emitVoice(text,final),[text,final]);
  if (native) {
    await page.evaluate(()=>window.deny=true);
    await mic.click();
    assert.equal(await mic.getAttribute('aria-pressed'),'false');
    assert.deepEqual(await page.evaluate(()=>calls),[]);
    await page.evaluate(()=>window.deny=false);
  }
  await input.fill('前后');
  await input.evaluate(n=>n.setSelectionRange(1,1));
  await mic.click();
  await emit('部');
  assert.equal(await input.inputValue(),'前部后');
  await mic.click();
  assert.deepEqual(await page.evaluate(()=>calls),['start','stop']);
  await emit('完整文字',true);
  assert.equal(await input.inputValue(),'前完整文字后');
  assert.equal(await mic.getAttribute('aria-pressed'),'false');
  assert.equal(await page.locator('#relay-send-btn').isEnabled(),true);
  await mic.click();
  await emit('',true);
  assert.equal(await mic.getAttribute('aria-pressed'),'false');
  await mic.click();
  await input.fill('保留手动修改');
  assert.equal(await page.evaluate(()=>calls.at(-1)),'cancel');
  await mic.click();
  await page.locator('#chat-more-btn').click();
  await page.locator('#chat-new-btn').click();
  assert.equal(await input.inputValue(),'');
  assert.equal(await page.evaluate(()=>calls.at(-1)),'cancel');
  if (native) assert.equal(await page.evaluate(()=>listeners.has('voiceResult') || listeners.has('voiceError')),false);
  else await emit('迟到的结果',true);
  assert.equal(await input.inputValue(),'');
  await page.locator('#chat-list-btn').click();
  await page.locator('[data-thread-group="recent"] [data-thread]').click();
  assert.equal(await input.inputValue(),'保留手动修改');
  assert.deepEqual(errors,[]);
  await page.close();
  console.log(native ? 'PASS simulated Android dictation' : 'PASS simulated web dictation');
}

(async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try { await test(browser,false); await test(browser,true); }
  finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
