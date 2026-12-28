const {clickEntry}=require('./ui-navigation.cjs');
const {chromium}=require('playwright');
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const root=path.resolve(__dirname,'..');
const publicRoot=path.join(root,'android/app/src/main/assets/public');
const fixture=fs.readFileSync(path.join(root,'branding/quality-v18.gif'));
const largeFixture=process.env.LARGE_SHARE_PATH ? fs.readFileSync(process.env.LARGE_SHARE_PATH) : null;

async function main() {
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try {
    const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true});
    await page.route('**/*',route=>{
      const url=new URL(route.request().url());
      if(url.origin!=='https://localhost')return route.abort();
      if(url.pathname==='/source-library.js')return route.fulfill({body:fs.readFileSync(path.join(root,'android-ui/src/library.js')),contentType:'text/javascript'});
      if(url.pathname==='/native.gif')return route.fulfill({body:fixture,contentType:'image/gif'});
      if(url.pathname.startsWith('/large-part-') && largeFixture){
        const index=Number(url.pathname.slice('/large-part-'.length));
        return route.fulfill({body:largeFixture.subarray(index*4*1048576,(index+1)*4*1048576),contentType:'application/octet-stream'});
      }
      const file=path.join(publicRoot,url.pathname==='/'?'index.html':url.pathname);
      if(!file.startsWith(publicRoot+path.sep)||!fs.existsSync(file))return route.abort();
      return route.fulfill({body:fs.readFileSync(file),contentType:({'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.webp':'image/webp'})[path.extname(file)]});
    });
    await page.addInitScript(()=>{
      window.nativeCalls=[];
      window.Capacitor={PluginHeaders:[
        {name:'GifQueue',methods:['status','submit','dismiss'].map(name=>({name,rtype:'promise'}))},
        {name:'Filesystem',methods:['writeFile','appendFile','deleteFile'].map(name=>({name,rtype:'promise'}))},
        {name:'Share',methods:[{name:'share',rtype:'promise'}]}
        ,{name:'GifFileShare',methods:['share','shareGif'].map(name=>({name,rtype:'promise'}))}
      ],nativePromise:async(plugin,method,args)=>{
        if(plugin==='GifQueue')return {jobs:[]};
        window.nativeCalls.push({plugin,method,args});
        if(method==='appendFile' && window.failAppend)throw new Error('写入失败');
        return plugin==='Filesystem'?{uri:'file:///cache/'+args.path.split('/').map(encodeURIComponent).join('/')}:{cancelled:false};
      }};
    });
    await page.goto('https://localhost');
    await page.locator('#splash').waitFor({state:'detached'});
    await page.evaluate(async()=>{
      const {archive}=await import('/source-library.js');
      const blob=await (await fetch('/native.gif')).blob();
      const image=new Image();image.src=URL.createObjectURL(blob);await image.decode();
      await archive(blob,image,{jobId:'native-share-fixture',filename:'中文 视频-表情.gif',width:240,height:480,seconds:6,rate:20,created:Date.now()});
      URL.revokeObjectURL(image.src);
    });
    await clickEntry(page,'#tab-library');
    await page.locator('.item-share').waitFor();
    await page.locator('.item-share').click();
    await page.locator('#share-dialog').waitFor();
    assert.doesNotMatch(await page.locator('#share-dialog').innerText(), /QQ|微信|不可用|不支持/);
    assert.equal(await page.evaluate(()=>window.nativeCalls.length),0);
    await page.locator('#share-close').click();
    assert.equal(await page.evaluate(()=>window.nativeCalls.length),0);
    await page.locator('.item-share').click();
    await page.locator('#share-as-image').click();
    await page.waitForFunction(()=>window.nativeCalls.some(c=>c.plugin==='GifFileShare' && c.method==='shareGif'));
    const calls=await page.evaluate(()=>window.nativeCalls);
    const written=calls.find(c=>c.method==='writeFile');
    assert.deepEqual(Buffer.from(written.args.data,'base64'),fixture);
    const sent=calls.find(c=>c.plugin==='GifFileShare' && c.method==='shareGif');
    assert.match(sent.args.uri,/^file:\/\/\/cache\/framegif\/\d+\/.*\.gif$/);
    assert.ok(!sent.args.uri.includes('.jpg'));
    assert.equal(typeof sent.args.uri,'string');
    await page.locator('.item-share').click();
    await page.setViewportSize({width:320,height:610});
    const bounds=await page.locator('#share-as-file').boundingBox();
    assert.ok(bounds.x>=0&&bounds.y>=0&&bounds.x+bounds.width<=320&&bounds.y+bounds.height<=610);
    await page.waitForTimeout(350);
    await page.screenshot({path:path.join(root,'branding/share-small-v1-12.png')});
    await page.locator('#share-as-file').click();
    await page.waitForFunction(()=>window.nativeCalls.some(c=>c.plugin==='GifFileShare' && c.method==='share'));
    const fileCalls=await page.evaluate(()=>window.nativeCalls);
    const writes=fileCalls.filter(c=>c.method==='writeFile');
    assert.equal(writes.length,2);
    assert.deepEqual(Buffer.from(writes[1].args.data,'base64'),fixture);
    assert.equal(fileCalls.find(c=>c.plugin==='GifFileShare' && c.method==='share').args.uri,sent.args.uri);
    await page.locator('.history-open').click();
    await page.locator('#viewer-share').click();
    await page.evaluate(()=>window.frameBack());
    assert.equal(await page.locator('#viewer').evaluate(el=>el.open),true);
    assert.equal(await page.locator('#share-dialog').evaluate(el=>el.open),false);
    await page.locator('#viewer-close').click();
    await page.evaluate(async(parts)=>{
      const {archive}=await import('/source-library.js');
      const buffers=[];
      for(let n=0;n<parts;n++)buffers.push(await (await fetch('/large-part-'+n)).arrayBuffer());
      const source=parts ? new Blob(buffers,{type:'image/gif'}) : await (await fetch('/native.gif')).blob();
      const blob=parts?source:new Blob([source,new Uint8Array(9*1048576)],{type:'image/gif'});
      const image=new Image();image.src=URL.createObjectURL(blob);await image.decode();
      await archive(blob,image,{jobId:'large-share',filename:'大动图.gif',width:parts?480:240,height:480,seconds:parts?20:6,rate:parts?15:20,created:Date.now()});
      URL.revokeObjectURL(image.src);window.largeExpected=blob.size;window.nativeCalls=[];
    },largeFixture?Math.ceil(largeFixture.length/(4*1048576)):0);
    await page.locator('#tab-maker').click();await clickEntry(page,'#tab-library');
    await page.waitForFunction(()=>document.querySelectorAll('.history-card').length===2);
    const began=Date.now();
    await page.locator('.item-share').first().click();await page.locator('#share-as-image').click();
    await page.waitForFunction(()=>window.nativeCalls.some(c=>c.method==='shareGif'),null,{timeout:120000});
    const large=await page.evaluate(()=>({count:window.nativeCalls.filter(c=>['writeFile','appendFile'].includes(c.method)).length,size:window.largeExpected}));
    const digest=crypto.createHash('sha256');let total=0;
    for(let n=0;n<large.count;n++) {
      const chunk=Buffer.from(await page.evaluate(index=>window.nativeCalls.filter(c=>['writeFile','appendFile'].includes(c.method))[index].args.data,n),'base64');
      assert.ok(chunk.length<=4*1048576);total+=chunk.length;digest.update(chunk);
    }
    const expected=largeFixture || Buffer.concat([fixture,Buffer.alloc(9*1048576)]);
    assert.equal(total,large.size);assert.ok(large.count>=3);
    const actualHash=digest.digest('hex');assert.equal(actualHash,crypto.createHash('sha256').update(expected).digest('hex'));
    const result={bytes:total,chunks:large.count,sha256:actualHash,elapsedMs:Date.now()-began,nativeBridge:'test double',receiverTested:false};
    if(process.env.LARGE_SHARE_REPORT)fs.writeFileSync(process.env.LARGE_SHARE_REPORT,JSON.stringify(result,null,2));
    console.log('Share payload verification',result);
    await page.evaluate(()=>{window.failAppend=true;window.nativeCalls=[];});
    await page.locator('.item-share').first().click();await page.locator('#share-as-image').click();
    await page.waitForFunction(()=>window.nativeCalls.some(c=>c.method==='deleteFile'));
    assert.ok(!(await page.evaluate(()=>window.nativeCalls)).some(c=>c.method==='shareGif'));
    console.log('Large GIF chunks preserve exact bytes; failed writes clean partial files before sharing');
    console.log('Native 120-frame GIF preserved byte-for-byte through archive, history and share bridge');
    console.log('Image and original-file modes, cancel, system back and 320px dialog layout passed');
    console.log('Unicode and spaced filename remains .gif. Receiver behavior requires device testing.');
  } finally { await browser.close(); }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
