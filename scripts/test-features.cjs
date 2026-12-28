const {clickEntry}=require('./ui-navigation.cjs');
const {chromium}=require('playwright');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),assets=path.join(root,'android/app/src/main/assets/public');
const gif=fs.readFileSync(path.join(root,'branding/quality-v18.gif'));
async function main(){
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try {
    const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true});
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/*',route=>{
      const u=new URL(route.request().url());
      if(u.origin!=='https://localhost') return route.abort();
      if(u.pathname==='/blank') return route.fulfill({body:'<!doctype html><title>Migration fixture</title>',contentType:'text/html'});
      if(u.pathname==='/native.gif') return route.fulfill({body:gif,contentType:'image/gif'});
      if(u.pathname==='/library.js') return route.fulfill({body:fs.readFileSync(path.join(root,'android-ui/src/library.js')),contentType:'text/javascript'});
      const file=path.join(assets,u.pathname==='/'?'index.html':u.pathname);
      if(!file.startsWith(assets+path.sep)||!fs.existsSync(file)) return route.abort();
      return route.fulfill({body:fs.readFileSync(file),contentType:({'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.webp':'image/webp'})[path.extname(file)]});
    });
    await page.addInitScript(()=>{
      window.nativeCalls=[];window.jobs=[];
      const finish=job=>setTimeout(()=>{
        if(!window.jobs.includes(job)) return;
        Object.assign(job,{state:'ready',label:'正在整理',progress:100,uri:'https://localhost/native.gif',width:240,height:480,rate:20,seconds:job.seconds||6,finished:Date.now()});
      },window.previewDelay||250);
      window.Capacitor={convertFileSrc:u=>u,PluginHeaders:[
        {name:'GifQueue',methods:['status','submit','dismiss','retry','copy'].map(name=>({name,rtype:'promise'}))},
        {name:'Filesystem',methods:['writeFile','deleteFile'].map(name=>({name,rtype:'promise'}))},
        {name:'GifFileShare',methods:['share','shareGif'].map(name=>({name,rtype:'promise'}))},
        {name:'Share',methods:[{name:'share',rtype:'promise'}]}
      ],nativePromise:async(plugin,method,args)=>{
        window.nativeCalls.push({plugin,method,args});
        if(plugin==='GifQueue'){
          if(method==='copy'){
            if(window.copyFailure) throw new Error('测试存储不足');
            const job={...args,jobId:crypto.randomUUID(),name:args.filename,variant:'sharing',state:'running',progress:10,label:'生成分享副本',unchanged:window.copyUnchanged};
            window.jobs.push(job);finish(job);return {jobId:job.jobId};
          }
          if(method==='status') return {jobs:structuredClone(window.jobs)};
          if(method==='dismiss'){window.jobs=window.jobs.filter(j=>j.jobId!==args.jobId);return {};}
          if(method==='submit'){
            const batch=args.jobs.map(j=>({...j,jobId:crypto.randomUUID(),state:'running',progress:15,label:'生成预览'}));
            window.jobs.push(...batch);batch.forEach(finish);return {keys:batch.map(j=>j.jobId)};
          }
          if(method==='retry'){
            if(window.sourceMissing) throw new Error('原视频无法读取，请重新选择视频。');
            const old=window.jobs.find(j=>j.jobId===args.jobId);
            const job={...old,jobId:crypto.randomUUID(),state:'running',progress:0,label:'读取视频'};
            window.jobs=window.jobs.filter(j=>j!==old);window.jobs.push(job);finish(job);return {jobId:job.jobId};
          }
        }
        return plugin==='Filesystem'?{uri:'file:///cache/'+args.path}:{};
      }};
    });
    // Existing v2 records must survive the favorite-index migration.
    await page.goto('https://localhost/blank');
    await page.evaluate(async()=>{
      const blob=await (await fetch('/native.gif')).blob();
      const image=new Image();image.src=URL.createObjectURL(blob);await image.decode();
      const canvas=document.createElement('canvas');canvas.width=24;canvas.height=48;canvas.getContext('2d').drawImage(image,0,0,24,48);
      const thumb=canvas.toDataURL('image/jpeg');URL.revokeObjectURL(image.src);
      await new Promise((resolve,reject)=>{
        const r=indexedDB.open('framegif-library',2);
        r.onupgradeneeded=()=>{r.result.createObjectStore('items',{keyPath:'id',autoIncrement:true}).createIndex('jobId','jobId',{unique:true});r.result.createObjectStore('files');};
        r.onsuccess=()=>{
          const tx=r.result.transaction(['items','files'],'readwrite');
          for(let id=1;id<=3;id++){
            tx.objectStore('items').add({id,jobId:'old-'+id,filename:'旧动图 '+id+'.gif',width:240,height:480,rate:20,seconds:6,size:blob.size,thumb,created:Date.now()+id});
            tx.objectStore('files').add(blob,id);
          }
          tx.oncomplete=()=>{r.result.close();resolve();};tx.onabort=()=>reject(tx.error);
        };
      });
    });
    await page.goto('https://localhost');await page.locator('#splash').waitFor({state:'detached'});
    await clickEntry(page,'#tab-library');await page.waitForFunction(()=>document.querySelectorAll('.history-card').length===3);
    await page.locator('.item-favorite').first().click();
    await page.waitForFunction(()=>document.querySelector('.item-favorite[aria-pressed=true]'));
    await page.locator('#filter-favorite').click();await page.waitForFunction(()=>document.querySelectorAll('.history-card').length===1);
    await page.locator('.history-open').click();assert.equal(await page.locator('#viewer-favorite').innerText(),'已收藏');
    await page.locator('#viewer-close').click();await page.locator('#filter-all').click();
    await page.waitForFunction(()=>document.querySelectorAll('.history-card').length===3);
    await page.locator('#library-select').click();await page.locator('#select-all').click();
    await page.waitForFunction(()=>document.querySelector('#selection-count').textContent==='已选 3 张');
    await page.locator('#batch-share').click();await page.locator('#share-as-image').click();
    await page.waitForFunction(()=>window.nativeCalls.some(c=>c.plugin==='GifFileShare' && c.method==='shareGif'));
    assert.equal(await page.evaluate(()=>window.nativeCalls.find(c=>c.plugin==='GifFileShare' && c.method==='shareGif').args.uris.length),3);
    await page.locator('#batch-share').click();await page.locator('#share-as-file').click();
    await page.waitForFunction(()=>window.nativeCalls.some(c=>c.plugin==='GifFileShare' && c.method==='share'));
    assert.equal(await page.evaluate(()=>window.nativeCalls.find(c=>c.plugin==='GifFileShare' && c.method==='share').args.uris.length),3);
    await page.locator('#batch-favorite').click();
    await page.waitForFunction(()=>document.querySelectorAll('.item-favorite[aria-pressed=true]').length===3);
    await page.screenshot({path:path.join(root,'branding/history-batch-v1-15.png')});
    await page.locator('#batch-remove').click();await page.locator('#cancel-remove').click();assert.equal(await page.locator('.history-card').count(),3);
    await page.locator('#library-select').click();await page.locator('#tab-maker').click();
    await page.locator('#file-input').setInputFiles(path.join(root,'test-sample.mp4'));
    await page.waitForFunction(()=>!document.querySelector('#make-button').disabled);
    assert.equal(await page.locator('#limit-select').inputValue(),'auto');
    assert.equal(await page.locator('#fps-mode').inputValue(),'auto');
    assert.equal(await page.locator('#size-select option[value=original]').textContent(),'原比例 · 智能尺寸');
    await page.locator('.advanced-toggle').click();await page.locator('#fps-mode').selectOption('manual');await page.locator('#fps-range').fill('23');
    await page.locator('#size-select').selectOption('320');await page.locator('#limit-select').selectOption('10');
    assert.match(await page.locator('#size-select option[value=original]').textContent(),/^原图 · \d+×\d+$/);
    await page.locator('[data-fit=contain]').click();await page.locator('.advanced-toggle').click();
    await page.locator('#crop-button').click();
    await page.locator('#crop-zoom').fill('2');
    const crop=await page.locator('#crop-box').boundingBox();
    await page.mouse.move(crop.x+crop.width/2,crop.y+crop.height/2);await page.mouse.down();
    await page.mouse.move(crop.x+crop.width/2+12,crop.y+crop.height/2+8);await page.mouse.up();
    await page.screenshot({path:path.join(root,'branding/crop-v1-15.png')});
    await page.locator('#crop-apply').click();
    await page.locator('#quality-button').click();
    await page.waitForFunction(()=>!document.querySelector('#quality-image').hidden);
    const job=await page.evaluate(()=>window.nativeCalls.find(c=>c.method==='submit').args.jobs[0]);
    assert.equal(job.autoFps,false);assert.equal(job.autoLimit,false);assert.equal(job.preview,true);assert.equal(job.fps,23);assert.equal(job.side,320);assert.equal(job.crop,false);
    assert.ok(job.cropBox.width<.51&&job.cropBox.x>.25);assert.equal(job.seconds,1.2);
    await page.screenshot({path:path.join(root,'branding/quality-preview-v1-15.png')});
    await page.locator('#quality-close').click();
    const count=await page.evaluate(async()=> (await (await import('/library.js')).listGifs()).count);assert.equal(count,3,'Preview was added to history');
    await page.locator('.advanced-toggle').click();await page.locator('#limit-select').selectOption('auto');await page.locator('#fps-mode').selectOption('auto');await page.locator('.advanced-toggle').click();
    await page.locator('#quality-button').click();await page.waitForFunction(()=>!document.querySelector('#quality-image').hidden);
    assert.equal(await page.evaluate(()=>window.nativeCalls.filter(c=>c.method==='submit').at(-1).args.jobs[0].autoLimit),true);
    assert.equal(await page.evaluate(()=>window.nativeCalls.filter(c=>c.method==='submit').at(-1).args.jobs[0].autoFps),true);
    await page.locator('#quality-close').click();
    await page.evaluate(()=>window.previewDelay=2000);await page.locator('#quality-button').click();await page.locator('#quality-close').click();
    await page.waitForFunction(()=>window.jobs.length===0);
    for(const [width,height] of [[320,610],[390,844]]){
      await page.setViewportSize({width,height});await page.waitForTimeout(300);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      assert.ok(await page.locator('#quality-button').evaluate(e=>e.getBoundingClientRect().height<=44),'Preview controls cover the image');
      await page.locator('#crop-button').click();
      assert.ok(await page.locator('#crop-apply').evaluate(e=>e.getBoundingClientRect().bottom<=innerHeight));
      await page.locator('#crop-cancel').click();
      await page.screenshot({path:path.join(root,`branding/editor-${width}-v1-15.png`)});
    }
    await page.reload();await page.locator('#splash').waitFor({state:'detached'});
    assert.equal(await page.locator('#fps-range').inputValue(),'23');assert.equal(await page.locator('#fps-mode').inputValue(),'auto');assert.equal(await page.locator('#size-select').inputValue(),'320');
    assert.equal(await page.locator('#limit-select').inputValue(),'auto');assert.equal(await page.locator('[data-fit=contain]').getAttribute('aria-pressed'),'true');
    await clickEntry(page,'#tab-library');await page.locator('.item-share').first().click();
    assert.ok(await page.locator('#share-as-file').evaluate(e=>e.classList.contains('preferred')));
    await page.locator('#share-close').click();
    await page.evaluate(()=>{
      window.previewDelay=250;
      window.jobs=[{jobId:'failed-1',name:'待重试.mp4',filename:'重试.gif',seconds:1,fps:20,state:'failed',progress:0,label:'任务已中断，可以重试'}];
      window.dispatchEvent(new Event('frame-resume'));
    });
    await clickEntry(page,'#tab-tasks');await page.locator('.job[data-state=failed]').waitFor();
    await page.locator('.job-line button').first().click();
    await page.waitForFunction(()=>window.nativeCalls.some(c=>c.method==='retry'));
    await page.waitForFunction(()=>window.jobs.length===0);
    await clickEntry(page,'#tab-library');await page.waitForFunction(()=>document.querySelectorAll('.history-card').length===4);
    await page.locator('#library-select').click();await page.locator('#select-all').click();
    await page.waitForFunction(()=>document.querySelector('#selection-count').textContent==='已选 4 张');
    await page.locator('#batch-remove').click();await page.locator('#confirm-remove').click();
    await page.waitForFunction(()=>document.querySelectorAll('.history-card').length===0);
    assert.equal(await page.evaluate(async()=> (await (await import('/library.js')).listGifs()).count),0);
    // A separate sharing copy must preserve the original archive and its bytes.
    await page.evaluate(async()=>{
      const {archive}=await import('/library.js');const blob=await (await fetch('/native.gif')).blob();
      const image=new Image();image.src=URL.createObjectURL(blob);await image.decode();
      window.originalRecord=await archive(blob,image,{jobId:'copy-original',filename:'清晰版.gif',width:240,height:480,rate:20,seconds:6,created:Date.now()});
      URL.revokeObjectURL(image.src);
    });
    await page.locator('#tab-maker').click();await clickEntry(page,'#tab-library');
    await page.waitForFunction(()=>document.querySelectorAll('.history-card').length===1);
    if(await page.locator('#library-select').textContent()==='完成') await page.locator('#library-select').click();
    await page.locator('.item-share').first().click();await page.locator('#share-copy').click();
    await page.waitForFunction(()=>window.nativeCalls.some(c=>c.method==='copy'));
    const copyCall=await page.evaluate(()=>window.nativeCalls.find(c=>c.method==='copy').args);
    assert.match(copyCall.filename,/-分享副本\.gif$/);assert.ok(copyCall.parentRecord);
    await page.waitForFunction(()=>window.jobs.length===0);
    await clickEntry(page,'#tab-library');await page.waitForFunction(()=>document.querySelectorAll('.history-card').length===2);
    assert.equal(await page.evaluate(async()=>{const {readGif}=await import('/library.js');return (await readGif(window.originalRecord)).size;}),gif.length);
    await page.evaluate(()=>window.copyUnchanged=true);
    await page.locator('.item-share').last().click();await page.locator('#share-copy').click();
    await page.waitForFunction(()=>window.nativeCalls.filter(c=>c.method==='copy').length===2);
    await page.waitForFunction(()=>window.jobs.length===0);
    assert.equal(await page.evaluate(async()=> (await (await import('/library.js')).listGifs()).count),2);
    await clickEntry(page,'#tab-library');
    await page.evaluate(()=>{window.copyUnchanged=false;window.copyFailure=true;});
    await page.locator('.item-share').first().click();await page.locator('#share-copy').click();
    await page.waitForFunction(()=>document.querySelector('#toast').innerText.includes('测试存储不足'));
    assert.equal(await page.evaluate(async()=> (await (await import('/library.js')).listGifs()).count),2);
    await page.screenshot({path:path.join(root,'branding/copy-result-v1-15.png')});
    assert.deepEqual(errors,[]);
    console.log('v2 migration, favorites, multi-share, atomic batch deletion, crop drag/zoom, preview/cancel, settings restore and failed-job retry passed');
  } finally {await browser.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
