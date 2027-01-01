const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const ui = path.resolve(__dirname, '../android/app/src/main/assets/public');

async function main() {
  const browser = await chromium.launch({channel:'chrome',headless:true});
  try {
    const page = await browser.newPage({viewport:{width:390,height:844},hasTouch:true});
    page.setDefaultTimeout(8000);
    const errors = [], payloads = [];
    page.on('pageerror', e=>{if(!/plugin is not implemented on web/.test(e.message))errors.push(e.message);});
    let calls = [];
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.hostname === 'fixture.invalid') {
        const data = route.request().postDataJSON();
        payloads.push(data);
        const delta = calls.length ? {tool_calls:calls.map((name,index)=>({
          id:'fn'+index,index,type:'function',function:{name,arguments:'{}'}
        }))} : {content:'模拟回复'};
        calls = [];
        return route.fulfill({contentType:'text/event-stream',body:'data: '+JSON.stringify({
          choices:[{delta,finish_reason:delta.tool_calls?'tool_calls':'stop'}]
        })+'\n\ndata: [DONE]\n\n'});
      }
      const file = path.join(ui,url.pathname==='/'?'index.html':url.pathname);
      if (url.origin !== 'https://localhost' || !file.startsWith(ui+path.sep) || !fs.existsSync(file)) return route.abort();
      return route.fulfill({path:file});
    });
    await page.addInitScript(()=>{
      if (!localStorage.getItem('frame_relay_v1')) localStorage.setItem('frame_relay_v1', JSON.stringify({activeStationId:'a',stations:[
        {id:'a',name:'测试',baseUrl:'https://fixture.invalid',apiKey:'test',activeModel:'test',models:['test'],devToolsEnabled:true}
      ]}));
      window.ran = [];
      window.__mockChatTool = async name => {ran.push(name);return {ok:true,summary:'ok',result:{ok:true}};};
    });
    await page.goto('https://localhost/');
    await page.locator('#splash').waitFor({state:'detached'});
    await page.locator('#home-chat-mini').click();
    async function send(mode, text, requests) {
      await page.evaluate(mode=>localStorage.setItem('pocket.workmode.v1',mode),mode);
      calls = requests;
      const index = payloads.length;
      await page.locator('#relay-chat-input').fill(text);
      await page.locator('#relay-send-btn').click();
      await page.locator('#relay-stop-btn').waitFor({state:'hidden'});
      assert.ok(payloads[index],'expected a chat request');
      return (payloads[index].tools || []).map(t=>t.function.name);
    }
    const ask = await send('ask','帮我看一下现在几点',['get_current_time']);
    assert.deepEqual(ask,[]);
    const plan = await send('plan','一分钟后提醒我保存文件',['get_current_time','schedule_task']);
    assert.ok(plan.includes('get_current_time'));
    for (const name of ['save_file','schedule_task','control_phone','write_file','restore_checkpoint']) assert.ok(!plan.includes(name));
    assert.deepEqual(await page.evaluate(()=>ran),[]);
    const filePlan = await send('plan','帮我整理成 Word 发给我',['save_file']);
    assert.ok(!filePlan.includes('save_file'));
    assert.deepEqual(await page.evaluate(()=>ran),[]);
    await send('plan','查询现在几点',['get_current_time']);
    assert.deepEqual(await page.evaluate(()=>ran),['get_current_time']);
    const approved = await send('plan','批准执行',[]);
    assert.ok(approved.includes('schedule_task'));
    assert.equal(await page.evaluate(()=>localStorage.getItem('pocket.workmode.v1')),'craft');
    await page.evaluate(()=>{
      localStorage.setItem('pocket.projects.v1',JSON.stringify([
        {id:'project-test',name:'测试项目',dir:'/storage/emulated/0/测试项目'},
        {id:'other',name:'另一个项目',dir:'/storage/emulated/0/另一个项目'}
      ]));
      const relay=JSON.parse(localStorage.getItem('frame_relay_v1'));
      relay.stations[0].devToolsEnabled=false;
      localStorage.setItem('frame_relay_v1',JSON.stringify(relay));
    });
    await page.reload();
    await page.locator('#splash').waitFor({state:'detached'});
    await page.locator('#home-chat-mini').click();
    const picker=page.locator('#chat-project-pick');
    const activeThread=()=>page.evaluate(()=>{
      const st=JSON.parse(localStorage.getItem('frame_relay_v1')).stations[0];
      return st.threads.find(t=>t.id===st.chatId);
    });
    const originalId=(await activeThread()).id;
    await page.locator('#chat-add').click();
    assert.ok(await picker.isEnabled());
    await picker.click();
    await page.locator('[data-bind-proj="project-test"]').click();
    async function checkLocked(theme) {
      await page.evaluate(value=>document.documentElement.dataset.theme=value,theme);
      await page.locator('#chat-add').click();
      assert.ok(await picker.isDisabled());
      assert.match(await picker.innerText(),/测试项目[\s\S]*\/storage\/emulated\/0\/测试项目/);
      assert.equal(await picker.locator('.chat-proj-entry-chev').isVisible(),false);
      const box=await picker.boundingBox();
      await page.touchscreen.tap(box.x+box.width/2,box.y+box.height/2);
      assert.equal(await page.locator('#chat-project-dialog').isVisible(),false);
      assert.equal(await page.locator('#proj-unbind-btn').count(),0);
      const thread=await activeThread();
      assert.equal(thread.id,originalId);
      assert.equal(thread.projectId,'project-test');
      await page.locator('#chat-add-menu .chat-menu-shade').click();
    }
    await checkLocked('sky');
    await page.reload();
    await page.locator('#splash').waitFor({state:'detached'});
    await page.locator('#home-chat-mini').click();
    await checkLocked('lake');
    await checkLocked('honey');
    const projectTools=await send('craft','查看项目文件',['list_files']);
    for(const name of ['read_file','grep','write_file','apply_patch','list_files','open_app_tool','build_app','generate_image']) assert.ok(projectTools.includes(name),`project tool missing ${name}`);
    for(const name of ['run_adb','logcat','screencap']) assert.ok(!projectTools.includes(name),`project folder exposed unrelated tool ${name}`);
    // 未开启开发工具时，HTML 轻应用打包（build_app）仍应常驻可用（修：模型工具箱里没有打包工具）
    const packTools=await send('craft','把这个 HTML 轻应用打包成 APK',['build_app']);
    assert.ok(packTools.includes('build_app'),'build_app should be available without dev tools');
    assert.ok((await page.evaluate(()=>window.ran)).includes('build_app'),'build_app call should pass authorization without dev tools');
    assert.match(payloads.at(-1).messages[0].content,/\/storage\/emulated\/0\/测试项目/);
    await page.locator('#chat-more-btn').click();
    await page.locator('#chat-new-btn').click();
    await page.locator('#chat-add').click();
    await picker.click();
    await page.locator('[data-bind-proj="other"]').click();
    assert.equal((await activeThread()).projectId,'other');
    assert.notEqual((await activeThread()).id,originalId);
    assert.equal(await page.evaluate(id=>JSON.parse(localStorage.getItem('frame_relay_v1')).stations[0].threads.find(t=>t.id===id).projectId,originalId),'project-test');
    assert.equal(await page.evaluate(()=>window.__pocketNavigate('days')),true);
    await page.waitForFunction(()=>document.querySelector('#tool-stage')?.dataset.name==='days');
    assert.equal(await page.locator('#tool-title').innerText(),'纪念与倒数日');
    assert.equal(await page.evaluate(()=>window.frameBack()),true);
    assert.equal(await page.evaluate(()=>window.__pocketNavigate('monitor')),true);
    await page.waitForFunction(()=>document.querySelector('#tool-stage')?.dataset.name==='monitor');
    assert.equal(await page.evaluate(()=>window.frameBack()),true);
    assert.equal(await page.evaluate(()=>window.__pocketNavigate('gif')),true);
    await page.waitForFunction(()=>document.querySelector('#tool-stage')?.dataset.name==='gif');
    assert.equal(await page.locator('#tool-title').innerText(),'动图工坊');
    assert.deepEqual(errors,[]);
    console.log('PASS ask, read-only plan, project-scoped file tools and context, tool-box access, restricted batches, schedule and file routes, explicit approval');
  } finally { await browser.close(); }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
