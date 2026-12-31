const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const ui=path.resolve(__dirname,'../android/app/src/main/assets/public');
const out=path.join(process.env.APP_AUDIT_DIR || path.resolve(__dirname,'../release/regression-v1.35'),'screenshots');
const longModel='model-with-a-very-long-name-reasoning-preview-2026';
async function main(){
  fs.mkdirSync(out,{recursive:true});
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
    const errors=[],requests=[];
    page.on('pageerror',e=>{if(!/plugin is not implemented on web/.test(e.message))errors.push(e.message);});
    await page.route('**/*',route=>{
      const u=new URL(route.request().url());
      if(u.hostname==='fixture.invalid'){
        const body=route.request().postDataJSON();
        // 只记录主对话流式请求；PR 版完成后的短标题/追问建议（stream:false）不计入
        if(body && body.stream===true) requests.push(body);
        return route.fulfill({contentType:'text/event-stream',body:'data: {"choices":[{"delta":{"content":"**布局测试回复**"}}]}\n\ndata: [DONE]\n\n'});
      }
      const file=path.join(ui,u.pathname==='/'?'index.html':u.pathname);
      if(u.origin!=='https://localhost'||!file.startsWith(ui+path.sep)||!fs.existsSync(file))return route.abort();
      return route.fulfill({path:file});
    });
    await page.addInitScript(({longModel})=>{
      localStorage.setItem('frame_relay_v1',JSON.stringify({activeStationId:'a',stations:[
        {id:'a',name:'我的对话服务',baseUrl:'https://fixture.invalid',apiKey:'test-only',models:['model-alpha',longModel],activeModel:'model-alpha'},
        {id:'b',name:'备用服务',baseUrl:'https://fixture.invalid',apiKey:'test-only-2',models:['backup-model'],activeModel:'backup-model'}
      ]}));
    },{longModel});
    await page.goto('https://localhost');await page.locator('#splash').waitFor({state:'detached'});
    await page.locator('#home-chat-mini').click();
    assert.equal(await page.evaluate(()=>document.activeElement.id),'chat-list-btn');
    const picker=page.locator('#chat-model-btn');
    assert.equal(await page.locator('.chat-top .relay-model-picker').count(),0);
    assert.equal(await page.locator('.relay-pane>.seg-tabs').isVisible(),false);
    assert.equal(await picker.evaluate(n=>!!n.closest('#relay-chat-form')),true);
    const shot=async name=>{await page.waitForTimeout(250);await page.screenshot({path:path.join(out,name+'.png')});};
    const layout=async()=>{
      assert.deepEqual(await page.evaluate(()=>[document.documentElement,...document.querySelectorAll('#tool-content,.relay-composer,.chat-actions')].filter(n=>n.clientWidth&&n.scrollWidth>n.clientWidth+1).map(n=>n.id||n.className)),[]);
      assert.equal(await page.locator('.chat-actions').evaluate(n=>{
        const r=n.getBoundingClientRect();
        return [...n.querySelectorAll('button')].filter(e=>e.getClientRects().length).every(e=>{const a=e.getBoundingClientRect();return a.left>=r.left-1&&a.right<=r.right+1&&a.top>=r.top-1&&a.bottom<=r.bottom+1;});
      }),true);
      const input=await page.locator('#relay-chat-input').boundingBox(),model=await picker.boundingBox();
      assert.ok(model.y>=input.y+input.height-1);
    };
    await layout();await shot('chat-bottom-model');
    await page.locator('#relay-chat-input').fill('保留输入中的草稿');
    await picker.click();
    await page.locator('#chat-model-search').fill('missing');
    assert.equal(await page.locator('#chat-model-dialog .chat-model-empty').isVisible(),true);
    await page.locator('#chat-model-search').fill('very-long');
    await shot('chat-model-picker');
    await page.locator('#chat-model-dialog [data-choice="'+longModel+'"]').click();
    assert.equal(await page.locator('#relay-chat-input').inputValue(),'保留输入中的草稿');
    assert.equal(await picker.getAttribute('title'),longModel);
    for(const [width,height] of [[320,720],[360,800],[390,844],[430,932],[800,844],[390,480]]){
      await page.setViewportSize({width,height});await layout();
      await picker.click();
      assert.equal(await page.locator('#chat-model-dialog').evaluate(e=>e.scrollWidth<=e.clientWidth+1),true);
      await page.locator('#chat-model-dialog [data-close-model]').click();
    }
    await page.setViewportSize({width:390,height:844});
    await page.locator('#chat-add').click();
    assert.equal(await page.locator('#chat-add-menu .chat-menu-caption').filter({hasText:'添加文件'}).count(),0);
    await page.locator('#chat-add-menu .chat-menu-shade').click();
    await page.locator('#chat-params-btn').click();
    await page.locator('#chat-params-dialog [data-param-effort=high]').click();
    await page.locator('#chat-params-dialog [data-close-params]').click();
    await page.locator('#relay-send-btn').click();
    await page.waitForFunction(()=>document.querySelector('.chat-bubble.is-ai .chat-msg-text')?.textContent==='布局测试回复');
    assert.equal(requests.at(-1).model,longModel);assert.equal(requests.at(-1).reasoning_effort,'high');
    await page.locator('#chat-search-toggle').click();
    await page.locator('#chat-search-input').fill('布局测试回复');
    assert.equal(await page.locator('#chat-search-count').innerText(),'1 / 1');
    assert.equal(await page.locator('.chat-search-hit.is-current').innerText(),'布局测试回复');
    await page.locator('#chat-search-next').click();
    assert.equal(await page.locator('#chat-search-count').innerText(),'1 / 1');
    await page.locator('#chat-search-close').click();
    assert.equal(await page.locator('.chat-search-hit').count(),0);
    await page.locator('#chat-more-btn').click();
    assert.equal(await page.locator('#chat-new-btn').isVisible(),true);
    assert.equal(await page.locator('#chat-config-btn').isVisible(),true);
    assert.equal(await page.locator('#relay-clear-chat').isVisible(),true);
    await page.locator('#chat-header-menu .chat-header-menu-shade').click();
    for(const theme of ['sky','lake','honey']){
      await page.evaluate(value=>document.documentElement.dataset.theme=value,theme);
      await page.locator('#chat-share-btn').click();
      assert.notEqual(await page.locator('#chat-share-menu .chat-header-menu-panel').evaluate(e=>getComputedStyle(e).backgroundColor),'rgba(0, 0, 0, 0)');
      await page.locator('#chat-share-menu .chat-header-menu-shade').click();
    }
    await page.evaluate(()=>{
      navigator.canShare=()=>true;
      navigator.share=async()=>{throw new DOMException('Permission denied','NotAllowedError');};
    });
    const mdDownloadPromise=page.waitForEvent('download');
    await page.locator('#chat-share-btn').click();
    await page.locator('[data-share-format=md]').click();
    const mdDownload=await mdDownloadPromise;
    const sharedMd=fs.readFileSync(await mdDownload.path(),'utf8');
    assert.match(mdDownload.suggestedFilename(),/\.md$/);
    assert.match(sharedMd,/布局测试回复/);
    assert.match(sharedMd,new RegExp('## 助手（'+longModel+'）'));
    await page.evaluate(()=>{navigator.canShare=()=>false;});
    const htmlDownloadPromise=page.waitForEvent('download');
    await page.locator('#chat-share-btn').click();
    await page.locator('[data-share-format=html]').click();
    const htmlDownload=await htmlDownloadPromise;
    const sharedHtml=fs.readFileSync(await htmlDownload.path(),'utf8');
    assert.match(htmlDownload.suggestedFilename(),/\.html$/);
    assert.match(sharedHtml,/布局测试回复/);
    assert.match(sharedHtml,/<!doctype html>/i);
    // 导出话题：所见即所得，直接复用 App 内已渲染的聊天气泡与样式表
    assert.match(sharedHtml,/<strong>布局测试回复<\/strong>/);
    assert.ok(sharedHtml.includes('<span>'+longModel+'</span>'));
    assert.match(sharedHtml,/<p>导出自 口袋妖怪 · \d+ 条消息 · 模型：/);
    assert.match(sharedHtml,/chat-sent-time/);
    assert.match(sharedHtml,/\.md-code-block/);
    assert.ok(sharedHtml.includes('class="chat-bubble is-ai"'));
    await page.locator('#relay-chat-input').fill('留在第一个服务的草稿');
    await picker.click();await page.locator('[data-picker=relay-quick-station]').click();
    await page.locator('.choice-dialog[open]').last().locator('[data-choice=b]').click();
    assert.equal(await page.locator('#chat-model-dialog').isVisible(),true);
    assert.equal(await page.locator('#chat-model-dialog [data-choice=backup-model]').isVisible(),true);
    await page.locator('[data-picker=relay-quick-station]').click();
    await page.locator('.choice-dialog[open]').last().locator('[data-choice=a]').click();
    await page.locator('#chat-model-dialog [data-close-model]').click();
    assert.equal(await page.locator('#relay-chat-input').inputValue(),'留在第一个服务的草稿');
    assert.equal(await page.locator('#chat-effort').inputValue(),'high');
    await shot('chat-conversation');
    await picker.click();await page.locator('#relay-custom-model-btn').click();
    assert.equal(await page.locator('.station-list').isVisible(),true);
    assert.deepEqual(errors,[]);
    console.log('Chat layout passed: bottom model selector and plus menu, conversation search, HTML/Markdown sharing, three color themes, long names, independent effort, service switch, retained drafts and six viewport sizes.');
  }finally{await browser.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
