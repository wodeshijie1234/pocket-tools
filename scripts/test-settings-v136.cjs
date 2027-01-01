const {chromium}=require('playwright'),assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs');
const ui=path.resolve(__dirname,'../android/app/src/main/assets/public');
const out=path.resolve(__dirname,'../release/regression-v1.36/settings');
fs.mkdirSync(out,{recursive:true});
async function run(browser,simulated){
 const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
 page.setDefaultTimeout(7000);
 const errors=[];
 page.on('pageerror',err=>errors.push(err.message));
 page.on('dialog',d=>{errors.push('browser dialog');d.dismiss();});
 await page.route('**/*',route=>{
   const u=new URL(route.request().url()),file=path.join(ui,u.pathname==='/'?'index.html':u.pathname);
   if(u.origin!=='https://localhost'||!file.startsWith(ui+path.sep)||!fs.existsSync(file))return route.abort();
   return route.fulfill({path:file});
 });
 await page.addInitScript(native=>{
   if(!sessionStorage.getItem('fixture')){
     sessionStorage.setItem('fixture','1');
     localStorage.setItem('frame_monitor_v1',JSON.stringify({services:[],alerts:{ai:true,http:false},intervals:{ai:0,http:0}}));
     localStorage.setItem('frame_days_v1',JSON.stringify([{id:'d_1',title:'旅行计划',date:'2027-05-14',tone:'emerald',repeat:'yearly',pinned:true}]));
     localStorage.setItem('frame_score_v1',JSON.stringify({players:[{id:'p1',name:'张三',score:2},{id:'p2',name:'李四',score:-2}],logs:[{summary:'计分',time:'10:30',deltas:[{id:'p1',delta:2}]}]}));
     localStorage.setItem('frame_relay_v1',JSON.stringify({activeStationId:'a',stations:[{id:'a',name:'服务甲',baseUrl:'https://fixture.invalid',apiKey:'test-only-key',threads:[{id:'t',title:'示例标题',updated:Date.now(),messages:[{role:'user',content:'私密内容',ts:Date.now()}]}]}]}));
   }
   if(!native)return;
   const calls=window.calls=[],state={secure:false,lock:false,ai:15,http:30,restricted:false,saver:false,batteryExempt:true};
   window.Capacitor={PluginHeaders:Object.entries({PocketSettings:['status','open','checkUpdate','privacy','cache','exportBackup','haptic'],MonitorAlerts:['status','post','settings','authorize','addListener']})
     .map(([name,list])=>({name,methods:list.map(method=>({name:method,rtype:method==='addListener'?'callback':'promise'}))})),
     nativeCallback:()=>String(Math.random()),nativePromise:async(plugin,method,args)=>{
      calls.push({plugin,method,args});
      if(plugin==='MonitorAlerts')return {enabled:true,canRequest:false,sound:true,vibration:false,sent:true};
      if(method==='privacy'){state[args.key]=args.value;return state;}
      if(method==='cache')return {bytes:2048};
      if(method==='checkUpdate')return {version:'1.37',comparison:1};
      return state;
   }};
 },simulated);
 const el=s=>page.locator(s),click=s=>el(s).click(),nav=n=>click('[data-pocket='+n+']'),sub=n=>click('.sys-settings [data-q-tool='+n+']');
 const back=()=>page.evaluate(()=>window.frameBack());
 const sw=k=>click('[data-switch='+k+']'),opt=(k,v)=>click('[data-pref-choice='+k+'][data-value='+v+']');
 const action=k=>click('[data-sys='+k+']');
 const shot=async name=>{await page.waitForTimeout(270);await page.screenshot({path:path.join(out,name+'.png')})};
 const overflow=async()=>assert.deepEqual(await page.evaluate(()=>[document.documentElement,...document.querySelectorAll('#tool-content,.sys-item,.sys-pick,.sys-pane,#empty-state,.sys-section,.sys-option')].filter(n=>n.clientWidth&&n.scrollWidth>n.clientWidth+1).map(n=>n.className||n.id)),[]);
 await page.goto('https://localhost/');await el('#splash').waitFor({state:'detached'});
 await nav('settings');
 assert.deepEqual(await el('.sys-settings strong').allTextContents(),['口袋妖怪','Agent 中心','自定义控机大脑','系统与授权管理','外观与偏好','通知管理','功能建议','Bug 反馈','日志诊断','隐私与安全','存储与备份','关于与更新']);
 assert.doesNotMatch(await el('#tool-content').innerText(),/小米|Xiaomi|服务与密钥|接口配置/i);
 if(simulated){
   await sub('privacy');await sw('lock');await el('[data-switch=lock][aria-checked=true]').waitFor();
   assert(await el('[data-switch=secure]').isDisabled());await sw('lock');await sw('secure');await el('[data-switch=secure][aria-checked=true]').waitFor();
   await action('security');await shot('device-privacy');await back();
   await sub('auth');await action('permissions');await action('startup');await action('auth-battery');
   await el('.sys-pane [data-q-tool=background]').click();await action('sync');
   assert.match(await el('#tool-content').innerText(),/后台运行状态/);await shot('device-background');await back();await back();
   await sub('notices');await action('permission');await el('[data-sys=channel]').first().click();await action('test');await shot('device-notices');await back();
   await sub('about');assert.match(await el('#tool-content').innerText(),/当前版本|检查更新/);await back();
   await sub('storage');await action('cache');await click('.action-dialog [data-dismiss]');await action('cache');await click('.action-dialog [data-accept]');
   const calls=await page.evaluate(()=>window.calls);
   assert.deepEqual(calls.filter(c=>c.method==='open').map(c=>c.args.page),['security','permissions','startup','battery']);
   assert.equal(calls.filter(c=>c.method==='cache'&&c.args.clear).length,1);
   assert.equal(calls.filter(c=>c.method==='post'&&c.args.test).length,1);
   assert.deepEqual(calls.filter(c=>c.method==='settings').map(c=>c.args.application),[true,false]);
   assert.deepEqual(errors,[]);console.log('Mock bridge passed for privacy, lock, permissions, notification channel, test delivery, battery settings, cache confirmation and update comparison.');
   await page.close();return;
 }
 await shot('settings');
 await sub('about');assert.match(await el('#tool-content').innerText(),/当前版本|检查更新/);
 await el('summary').first().click();await shot('about');await back();
 await sub('notices');await sw('ai');await sw('http');await sw('sound');await sw('vibration');
 assert.deepEqual(await page.evaluate(()=>JSON.parse(localStorage.frame_monitor_v1).alerts),{ai:false,http:true});
 await nav('home');await click('#home-activity-more');assert(!await el('[data-mon-alert=ai]').isChecked());await click('#monitor-scope-nav [data-scope=http]');assert(await el('[data-mon-alert=http]').isChecked());
 await click('[data-mon-alert=http]');await nav('settings');await sub('notices');assert.equal(await el('[data-switch=http]').getAttribute('aria-checked'),'false');await back();
 await sub('privacy');await sw('preview');await nav('home');assert.doesNotMatch(await el('#home-recent-section').innerText(),/示例标题/);await nav('settings');
 await sub('appearance');await shot('appearance');await opt('theme','lake');await opt('mode','auto');await page.emulateMedia({colorScheme:'dark'});
 await el('html[data-mode=dark]').waitFor();await opt('font','larger');
 assert.equal(await el('html').evaluate(e=>getComputedStyle(e).fontSize),'18px');
 await shot('dark-appearance');await back();await shot('dark-settings');
 for(const width of [320,390,430]){
   await page.setViewportSize({width,height:810});
   for(const name of ['appearance','notices','privacy','storage','about','auth']){
     await sub(name);await overflow();assert.doesNotMatch(await el('#tool-content').innerText(),/小米|Xiaomi/i);await back();await overflow();
   }
   await sub('auth');await el('.sys-pane [data-q-tool=background]').click();await overflow();await back();await back();await overflow();
 }
 await page.setViewportSize({width:390,height:844});await nav('home');await shot('dark-home');await nav('chat');await shot('dark-chat');await nav('home');await click('#home-activity-more');await shot('dark-monitor');
 await nav('settings');await sub('appearance');await opt('start','monitor');await opt('scope','http');await sw('haptics');await sw('history');
 await page.reload();await el('#splash').waitFor({state:'detached'});await el('#tool-stage[data-name=monitor][data-monitor=http]').waitFor();assert.equal(await el('html').getAttribute('data-theme'),'lake');assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('pocket.settings.v1')).scope),'http');
 await nav('settings');await sub('appearance');await opt('theme','sky');await opt('mode','light');await opt('font','normal');await back();
 await sub('storage');await el('[data-manage-chats]').waitFor();await shot('storage');
 const download=page.waitForEvent('download');
 await action('export');const pass='test-password-936';
 await el('.backup-dialog input').first().fill(pass);await el('.backup-dialog input').last().fill(pass);await click('.backup-dialog [data-accept]');
 const bytes=fs.readFileSync(await (await download).path());assert.doesNotMatch(bytes.toString(),/旅行计划|张三|test-only-key|私密内容/);
 await page.evaluate(()=>{localStorage.setItem('frame_days_v1','[]');localStorage.setItem('frame_score_v1','{}')});
 const restore=async pw=>{
   await el('#backup-file').setInputFiles({name:'fixture.json',mimeType:'application/json',buffer:bytes});
   await el('.backup-dialog input').fill(pw);await click('.backup-dialog [data-accept]');
 };
 await restore('wrong-pass');await page.waitForFunction(()=>document.querySelector('#toast').textContent.includes('密码错误'));
 await restore(pass);await click('.action-dialog [data-dismiss]');
 assert.equal(await page.evaluate(()=>localStorage.frame_days_v1),'[]');
 await page.evaluate(()=>{const orig=Storage.prototype.setItem;Storage.prototype.setItem=function(k,v){if(k==='frame_score_v1'){Storage.prototype.setItem=orig;throw Error('QuotaExceededError');}return orig.call(this,k,v);};});
 await restore(pass);await click('.action-dialog [data-accept]');await page.waitForFunction(()=>document.querySelector('#toast').textContent.includes('保留原数据'));
 assert.equal(await page.evaluate(()=>localStorage.frame_days_v1),'[]');
 await restore(pass);await click('.action-dialog [data-accept]');await page.waitForFunction(()=>JSON.parse(localStorage.frame_days_v1).length===1);
 assert.equal(await page.evaluate(()=>JSON.parse(localStorage.frame_score_v1).players[0].score),2);
 assert.equal(await page.evaluate(()=>JSON.parse(localStorage.frame_relay_v1).stations[0].apiKey),'test-only-key');
 await action('days');assert.match(await el('#tool-content').innerText(),/旅行计划/);
 assert.deepEqual(errors,[]);console.log('Seven pages passed at 320/390/430px. Confirmed author, themes, auto dark mode, text size, launch routing, independent alerts, hidden conversation and encrypted backup, wrong password, cancellation, quota rollback, and restoration.');
 await page.close();
}
(async()=>{const browser=await chromium.launch({channel:'chrome',headless:true});try{await run(browser,true);await run(browser,false);}finally{await browser.close();}})().catch(e=>{console.error(e);process.exitCode=1});

