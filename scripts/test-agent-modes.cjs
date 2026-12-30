const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const ui = path.resolve(__dirname, '../android/app/src/main/assets/public');

async function main() {
  const browser = await chromium.launch({channel:'chrome',headless:true});
  try {
    const page = await browser.newPage({viewport:{width:390,height:844}});
    page.setDefaultTimeout(8000);
    const errors = [], payloads = [];
    page.on('pageerror', e=>errors.push(e.message));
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
      localStorage.setItem('frame_relay_v1', JSON.stringify({activeStationId:'a',stations:[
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
    assert.deepEqual(errors,[]);
    console.log('PASS ask, read-only plan, restricted batches, schedule and file routes, explicit approval');
  } finally { await browser.close(); }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
