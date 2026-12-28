const {clickEntry}=require('./ui-navigation.cjs');
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const root = path.resolve(__dirname, '..');
const types = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml', '.webp': 'image/webp' };
const ui = path.join(root,'android','app','src','main','assets','public');
async function main() {
  const url = 'https://localhost/';
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const context = await browser.newContext({viewport:{width:390,height:844},hasTouch:true});
    // Serve only APK asset bytes from memory. No localhost process or TCP port.
    await context.route('**/*', route => {
      const parsed = new URL(route.request().url());
      if (parsed.origin !== 'https://localhost') return route.abort();
      if (parsed.pathname === '/test-worker.js') return route.fulfill({body:fs.readFileSync(require.resolve('gif.js/dist/gif.worker.js')),contentType:types['.js']});
      const file = path.join(ui,parsed.pathname==='/' ? 'index.html' : parsed.pathname);
      if (!file.startsWith(ui + path.sep) || !fs.existsSync(file)) return route.abort();
      return route.fulfill({body:fs.readFileSync(file),contentType:types[path.extname(file)]});
    });
      const encoder = fs.readFileSync(path.join(__dirname,'test-encoder.js'),'utf8')
        .replace(/^import workerUrl .*$/m,"const workerUrl='/test-worker.js';").replace('export async function exportGif','window.testEncode = async function exportGif');
      await context.addInitScript({content:encoder});
      await context.addInitScript(() => {
        // Simulate Android callbacks independently of the editor DOM.
        let files = [];
        window.addEventListener('change',e=>{ if(e.target.id==='file-input') files=Array.from(e.target.files); },true);
        const jobs = window.jobs = JSON.parse(sessionStorage.pending || '[]');
        window.encodeTest = async (job,file) => {
          const video = document.createElement('video');
          video.muted = true;
          video.src=URL.createObjectURL(file);
          await new Promise(resolve=> video.onloadeddata=resolve);
          const result = await window.testEncode({...job,video,
            width:job.side || video.videoWidth,height:job.side || video.videoHeight,
            seek: t => new Promise(resolve=>{video.onseeked=resolve;video.currentTime=t;}),
            paint:(ctx,canvas,w,h)=>ctx.drawImage(video,0,0,w,h),
            progress:(n,label)=>{job.progress=n;job.label=label}
          });
          Object.assign(job,{state:'ready',progress:100,label:'整理中',uri:URL.createObjectURL(result.blob),width:result.width,height:result.height,rate:result.rate,finished:Date.now()});
          URL.revokeObjectURL(video.src);
        };
        window.androidBridge = {};
        window.nativeCalls = [];
        window.Capacitor = {
          convertFileSrc: uri => uri,
          PluginHeaders: [
            {name:'GifQueue', methods:['submit','status','dismiss'].map(name=>({name,rtype:'promise'}))},
            { name: 'Filesystem', methods: [{ name: 'writeFile', rtype: 'promise' }, { name: 'deleteFile', rtype:'promise' }] },
            { name: 'GifFileShare', methods: ['share','shareGif'].map(name=>({name,rtype:'promise'})) }
          ],
          nativePromise: async (plugin, method, args) => {
            if (plugin==='GifQueue') {
              if (method==='submit') {
                const batch=args.jobs.map((item,i)=>({...item,jobId:crypto.randomUUID(),state:i<2?'running':'queued',label:i<2?'生成动图':'排队中',progress:i<2?58-i*31:0}));
                jobs.push(...batch);
                if (batch.length===1) window.encodeTest(batch[0],files[0]).catch(error=>Object.assign(batch[0],{state:'failed',label:error.message}));
                else sessionStorage.pending=JSON.stringify(jobs);
                return {keys:batch.map(j=>j.jobId)};
              }
              if (method==='status') return {jobs:structuredClone(jobs)};
              if (method==='dismiss') {
                const i=jobs.findIndex(j=>j.jobId===args.jobId);
                if(i>=0){ if (jobs[i].uri) URL.revokeObjectURL(jobs[i].uri); jobs.splice(i,1); }
                sessionStorage.pending=JSON.stringify(jobs);
                return {};
              }
            }
            window.nativeCalls.push({ plugin, method, args });
            return plugin === 'Filesystem' ? { uri: 'file:///cache/test.gif' } : { cancelled: false };
          }
        };
      });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', e => console.log('PAGE ERROR',e.message));
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(url);
      await page.waitForTimeout(1250);
      assert.ok(await page.locator('#splash').isVisible());
      assert.equal(await page.locator('#splash img').count(),0);
      assert.equal(await page.locator('.brand img').getAttribute('src'),'/app-icon.svg');
      await page.screenshot({path:path.join(root,'branding/splash-v1-15.png')});
      await page.locator('#splash').waitFor({state:'detached'});
      assert.ok(await page.evaluate(()=>performance.now()>=2950));
      assert.doesNotMatch(await page.locator('body').innerText(),/本机|本地|上传/);
      assert.equal(await page.locator('.brand-name').innerText(), '口袋妖怪');
      assert.equal(await page.locator('#download-button').count(), 0);
      assert.equal(await page.locator('#size-select').inputValue(), 'original');
      assert.equal(await page.locator('#fps-mode').inputValue(), 'auto');
      assert.ok(await page.locator('.fps-control').isHidden());
      assert.equal(await page.locator('#limit-select').inputValue(), 'auto');
      await page.waitForTimeout(320);
      await page.screenshot({path:path.join(root, `branding/android-empty-v1-15.png`), fullPage:true});
      assert.equal(await page.locator('.target-option, [data-target], [data-fps]').count(),0);
      await clickEntry(page,'#tab-library');
      await page.locator('#library-start').waitFor();
      await page.waitForTimeout(360);
      await page.screenshot({path:path.join(root,'branding/empty-library-v1-15.png')});
      await page.locator('#library-start').tap();
      const range = page.locator('#fps-range');
      assert.deepEqual(await range.evaluate(el => [el.min,el.max,el.step,el.value]),['10','30','1','20']);
      {
        await page.locator('#file-input').setInputFiles(path.join(root,'branding/海上日落.mp4'));
        await page.waitForFunction(() => document.querySelectorAll('#filmstrip.ready canvas').length === 10);
        assert.equal(await page.locator('#end-time').inputValue(),'5.0','New imports default to five seconds');
        assert.equal(await page.locator('#advanced-content').evaluate(e=>e.inert),true,'Detailed controls start collapsed');
        await page.locator('.advanced-toggle').click();
        await page.locator('#fps-mode').selectOption('manual');
        await page.locator('.advanced-toggle').click();
        await page.waitForTimeout(500);
        await page.screenshot({path:path.join(root,'branding/studio-v1-15.png')});
        await page.locator('.advanced-toggle').click();
        await page.waitForTimeout(600);
        await page.screenshot({path:path.join(root,'branding/options-v1-15.png')});
        assert.ok(await page.evaluate(()=>document.querySelector('#advanced-content').getBoundingClientRect().bottom <= document.querySelector('.action-dock').getBoundingClientRect().top),'Settings covered by action dock');
        await page.locator('.advanced-toggle').click();
        await page.waitForTimeout(350);
        await page.setViewportSize({width:320,height:610});
        await page.waitForTimeout(350);
        assert.ok(await page.evaluate(() => document.querySelector('.advanced-toggle').getBoundingClientRect().bottom <= document.querySelector('.action-dock').getBoundingClientRect().top - 20), 'Small screen export settings are covered');
        await page.screenshot({path:path.join(root,'branding/small-v1-15.png')});
        await page.locator('.advanced-toggle').click();
        await page.waitForTimeout(650);
        assert.ok(await page.evaluate(() => document.querySelector('#advanced-content').getBoundingClientRect().bottom <= document.querySelector('.action-dock').getBoundingClientRect().top - 20), 'Expanded small screen settings are covered');
        assert.ok(await page.locator('#make-button').evaluate(el => {
          const button = el.getBoundingClientRect();
          const tabs = document.querySelector('.tabs').getBoundingClientRect();
          return button.top >= 0 && button.bottom <= tabs.top && button.width > 0;
        }), 'Expanded small screen generate button is covered');
        await page.screenshot({path:path.join(root,'branding/options-small-v1-15.png')});
        await page.locator('.advanced-toggle').click();
        await page.setViewportSize({width:390,height:844});
        await page.evaluate(() => window.scrollTo(0,0));
        await page.waitForTimeout(350);
        await page.locator('#end-time').fill('1.0');
        await page.locator('#end-time').dispatchEvent('change');
        await page.locator('#make-button').click();
        await clickEntry(page,'#tab-library');
        await page.waitForFunction(()=>document.querySelectorAll('.history-card').length===1);
        await page.waitForFunction(()=>!document.body.classList.contains('is-converting'));
        await page.waitForTimeout(350);
        await page.screenshot({path:path.join(root,'branding/gallery-v1-15.png')});
        await page.locator('.history-open').first().tap();
        await page.waitForFunction(()=>document.querySelector('#viewer-gif').naturalWidth>0);
        await page.waitForTimeout(350);
        await page.screenshot({path:path.join(root,'branding/preview-v1-15.png')});
        await page.locator('#viewer-remove').tap();
        await page.waitForTimeout(350);
        await page.screenshot({path:path.join(root,'branding/confirm-v1-15.png')});
        await page.locator('#cancel-remove').tap();
        assert.ok(await page.locator('#viewer').isVisible());
        await page.evaluate(()=>window.frameBack());
        assert.ok(await page.locator('#viewer').isHidden());
        await page.evaluate(()=>window.frameBack());
        await page.waitForTimeout(300);
        assert.equal(await page.locator('#end-time').inputValue(),'1.0');
        assert.ok(await page.locator('#share-button').isVisible());
        await page.locator('#reset-button').click();
        await page.waitForTimeout(400);
      }
      await page.locator('#file-input').setInputFiles(path.join(root, 'test-sample.mp4'));
      await page.locator('#make-button').waitFor({ state: 'visible' });
      await page.waitForFunction(() => !document.querySelector('#make-button').disabled);
      const originalDimensions = await page.locator('#video').evaluate(video => ({ width: video.videoWidth, height: video.videoHeight }));
      assert.ok(await page.locator('.crop-switch').isHidden());
      await page.waitForFunction(() => document.querySelectorAll('#filmstrip.ready canvas').length === 10);
      assert.equal(await page.locator('#video').evaluate(v => v.currentTime), 0, 'Timeline decoding must not seek the preview');
      assert.ok(await page.locator('#preview-toggle').isDisabled());
      const collapsed = await page.locator('#advanced-content').evaluate(e => e.getBoundingClientRect().height);
      await page.locator('.advanced-toggle').click();
      await page.waitForTimeout(70);
      const growing = await page.locator('#advanced-content').evaluate(e => e.getBoundingClientRect().height);
      await page.waitForTimeout(300);
      const expanded = await page.locator('#advanced-content').evaluate(e => e.getBoundingClientRect().height);
      assert.ok(collapsed === 0 && growing > 0 && growing < expanded, 'Settings should expand progressively');
      await page.locator('.advanced-toggle').click();
      await page.waitForTimeout(320);
      {
        await page.locator('.advanced-toggle').click();
        await page.locator('#limit-select').selectOption('10');
        await page.locator('.advanced-toggle').click();
      }
      await page.locator('#end-time').fill('3.0');
      await page.locator('#end-time').dispatchEvent('change');
      await page.waitForTimeout(350);
      await page.screenshot({path:path.join(root, `branding/android-edit-v1-15.png`), fullPage:true});
      const dockHeight = await page.locator('.action-dock').evaluate(e => e.getBoundingClientRect().height);
      await page.locator('#make-button').click();
      await page.locator('#result-strip').waitFor({ state: 'visible', timeout: 120000 });
      await page.waitForTimeout(350);
      assert.equal(await page.locator('.action-dock').evaluate(e => e.getBoundingClientRect().height), dockHeight, 'Result actions must not change dock height');
      assert.ok(await page.locator('#play-button').isDisabled(), 'GIF playback controls should be disabled');
      await page.locator('#preview-toggle').click();
      await page.waitForTimeout(320);
      assert.ok(await page.locator('#video').isVisible());
      assert.ok(await page.locator('#play-button').isEnabled());
      await page.locator('#preview-toggle').click();
      await page.waitForTimeout(320);
      assert.ok(await page.locator('#gif-preview').isVisible());
      {
        await page.locator('#share-button').click();
        await page.locator('#share-as-image').click();
        await page.waitForFunction(() => window.nativeCalls.some(c => c.plugin === 'GifFileShare' && c.method === 'shareGif'));
        const calls = await page.evaluate(() => window.nativeCalls);
        assert.ok(!calls.some(c => c.plugin === 'GifExport'));
        const written = calls.find(c => c.plugin === 'Filesystem');
        assert.match(written.args.path, /^framegif\/\d+\/test-sample-表情\.gif$/);
        assert.match(calls.find(c=>c.plugin==='GifFileShare' && c.method==='shareGif').args.uri, /\.gif$/);
        assert.equal(Buffer.from(written.args.data, 'base64').subarray(0, 6).toString(), 'GIF89a');
        const originalGif = await sharp(Buffer.from(written.args.data, 'base64'), { animated: true }).metadata();
        assert.equal(originalGif.pages,60);
        assert.equal(originalGif.delay.reduce((a,b)=>a+b),3000);
        assert.equal(originalGif.width, originalDimensions.width);
        assert.equal(originalGif.pageHeight, originalDimensions.height);
        assert.ok(!('encoding' in calls.find(c => c.plugin === 'Filesystem').args));
        await page.screenshot({ path: path.join(root, 'branding/android-result-v1-15.png'), fullPage: true });
      }
      for (const width of [320, 390, 1280]) {
        await page.setViewportSize({ width, height: 844 });
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `overflow at ${width}`);
      }
      await page.setViewportSize({width:390,height:844});
      await page.locator('.advanced-toggle').click();
      await page.locator('#size-select').selectOption('320');
      await page.waitForTimeout(320);
      assert.ok(await page.locator('#share-button').isHidden());
      assert.equal(await page.locator('#advanced-summary').innerText(), '320 px · 10 MB');
      assert.ok(await page.locator('#make-button').isEnabled());
      await page.locator('.advanced-toggle').click();
      await page.waitForTimeout(360);
      {
        await page.locator('.advanced-toggle').click();
        await page.locator('#fps-plus').click();
        assert.equal(await range.inputValue(),'21');
        await page.locator('#fps-minus').click();
        assert.equal(await range.inputValue(),'20');
        for(const [fps,expected] of [[10,30],[23,69],[30,90]]) {
          await range.focus();
          if(fps===10) await range.press('Home');
          if(fps===23) await range.fill('23');
          if(fps===30) await range.press('End');
          assert.equal(await page.locator('#fps-note').innerText(),String(fps));
          assert.ok(await page.locator('#share-button').isDisabled() || await page.locator('#share-button').evaluate(e=>e.hidden));
          await page.locator('#make-button').click();
          await page.waitForFunction(()=>document.body.classList.contains('has-result') && !document.body.classList.contains('is-converting'),null,{timeout:90000});
          const bytes = await page.evaluate(async () => {
            const blob = await (await fetch(document.querySelector('#gif-preview').src)).blob();
            const reader = new FileReader();
            return new Promise(resolve => {
              reader.onload = () => resolve(reader.result.split(',')[1]);
              reader.readAsDataURL(blob);
            });
          });
          const gif=await sharp(Buffer.from(bytes,'base64'),{animated:true}).metadata();
          const duration=gif.delay.reduce((a,b)=>a+b,0);
          console.log('Sample fps, output frames, duration ms',fps,gif.pages,duration);
          assert.equal(gif.pages,expected);
          assert.equal(duration,3000);
          assert.ok(Math.min(...gif.delay)>=20);
        }
        await range.fill('30');
        await page.locator('#limit-select').selectOption('1');
        await page.locator('.advanced-toggle').click();
        await page.locator('#make-button').click();
        await page.waitForFunction(()=>window.jobs.some(j=>j.state==='failed'),null,{timeout:90000});
        await clickEntry(page,'#tab-tasks');
        await page.locator('.job[data-state=failed] .job-remove').click();
        await page.locator('#tab-maker').click();
        await page.locator('.advanced-toggle').click();
        await page.locator('#limit-select').selectOption('auto');
        await page.locator('.advanced-toggle').click();
        await page.locator('#make-button').click();
        await page.waitForFunction(()=>document.body.classList.contains('has-result'),null,{timeout:90000});
        const dimensions=await page.locator('#gif-preview').evaluate(i=>({width:i.naturalWidth,height:i.naturalHeight}));
        assert.deepEqual(dimensions,{width:320,height:320});
        console.log('Too-small manual limit rejected, automatic mode retained selected dimensions');
      }
      await clickEntry(page,'#tab-library');
      await page.waitForFunction(()=>document.querySelectorAll('.history-card').length===6);
      await page.locator('.item-remove').first().tap();
      await page.locator('#confirm-remove').tap();
      await page.waitForFunction(()=>document.querySelectorAll('.history-card').length===5);
      await page.locator('#tab-maker').tap();
      assert.ok(await page.locator('#share-button').evaluate(e=>e.hidden));
      assert.equal(await page.locator('#end-time').inputValue(),'3.0');
      await page.locator('#reset-button').click();
      await page.waitForTimeout(400);
      assert.ok(await page.locator('#make-button').isDisabled());
      assert.ok(await page.locator('#share-button').isHidden());
      assert.equal(await page.locator('#editor-reveal').evaluate(e => e.getBoundingClientRect().height), 0);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      const motion = await page.locator('#advanced-content').evaluate(e => parseFloat(getComputedStyle(e).transitionDuration));
      assert.ok(motion < 0.001, 'Reduced motion should suppress transition duration');
      await page.locator('#file-input').setInputFiles(path.join(root, 'test-sample.mp4'));
      await page.waitForFunction(() => !document.querySelector('#make-button').disabled);
      await page.locator('#reset-button').click();
      await page.locator('#file-input').setInputFiles(path.join(root, 'test-sample.mp4'));
      await page.waitForTimeout(500);
      assert.ok(await page.locator('#make-button').isEnabled(), 'Rapid reset/import should retain the new source');
      await page.locator('#file-input').setInputFiles({ name: 'invalid.mp4', mimeType: 'video/mp4', buffer: Buffer.from('invalid') });
      await page.waitForFunction(() => !document.body.classList.contains('has-source'));
      assert.ok(await page.locator('#make-button').isDisabled());
      await page.waitForFunction(()=>document.querySelector('#toast.visible')?.innerText.includes('无法读取'));
      assert.match(await page.locator('#toast').innerText(), /无法读取/);
      await page.reload();
      await clickEntry(page,'#tab-library');
      await page.waitForFunction(()=>document.querySelectorAll('.history-card').length===5);
      await page.waitForTimeout(340);
      await page.screenshot({path:path.join(root,'branding/history-test-v1-15.png')});
      await page.locator('.item-share').first().tap();
      await page.locator('#share-as-image').tap();
      await page.waitForFunction(()=>window.nativeCalls.some(c=>c.plugin==='GifFileShare' && c.method==='shareGif'));
      await page.locator('.history-open').nth(1).tap();
      await page.locator('#viewer-share').tap();
      await page.locator('#share-as-image').tap();
      await page.waitForFunction(()=>window.nativeCalls.filter(c=>c.plugin==='GifFileShare' && c.method==='shareGif').length===2);
      const records=await page.evaluate(()=>window.nativeCalls.filter(c=>c.method==='writeFile').map(c=>c.args));
      assert.notEqual(records[0].path,records[1].path);
      for(const [i,n] of [[0,90],[1,69]]) {
        const meta = await sharp(Buffer.from(records[i].data,'base64'),{animated:true}).metadata();
        assert.equal(meta.pages,n);
      }
      await page.locator('#viewer-remove').tap();
      await page.locator('#confirm-remove').tap();
      await page.waitForFunction(()=>!document.querySelector('#viewer').open && document.querySelectorAll('.history-card').length===4);
      assert.ok(await page.evaluate(()=>window.nativeCalls.some(c=>c.method==='deleteFile')));
      await page.reload();
      await clickEntry(page,'#tab-library');
      await page.waitForFunction(()=>document.querySelectorAll('.history-card').length===4);
      await page.setViewportSize({width:320,height:610});
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth && document.querySelector('#library').scrollWidth<=innerWidth));
      for(const left of [3,2,1,0]) {
        await page.locator('.item-remove').first().tap();
        await page.locator('#confirm-remove').tap();
        await page.waitForFunction(count=>document.querySelectorAll('.history-card').length===count,left);
      }
      assert.ok(await page.locator('#library-start').isVisible());
      const stored = await page.evaluate(async()=>new Promise((resolve,reject)=>{
        const req=indexedDB.open('framegif-library');
        req.onsuccess=()=>{
          const tx=req.result.transaction(['files','items']);
          const files=tx.objectStore('files').count();
          const items=tx.objectStore('items').count();
          tx.oncomplete=()=>resolve([files.result,items.result]);
          tx.onabort=()=>reject(tx.error);
        };
      }));
      assert.deepEqual(stored,[0,0]);
      await page.setViewportSize({width:390,height:844});
      await page.locator('#tab-maker').tap();
      const bytes = fs.readFileSync(path.join(root,'branding/海上日落.mp4'));
      const clips = ['海上日落.mp4','傍晚的帆船.mp4','海风.mp4'].map(name=>({name,mimeType:'video/mp4',buffer:bytes}));
      await page.locator('#file-input').setInputFiles(clips);
      await page.waitForFunction(()=> !document.querySelector('#make-button').disabled);
      await page.waitForFunction(()=>document.querySelector('#make-button').innerText.includes('3'));
      assert.match(await page.locator('#make-button').innerText(),/3/);
      await page.locator('#make-button').tap();
      await page.waitForFunction(()=> document.querySelectorAll('.job').length===3);
      assert.equal(await page.locator('.job[data-state="running"]').count(),2);
      assert.equal(await page.locator('.job[data-state="queued"]').count(),1);
      await page.waitForTimeout(520);
      if (await page.locator('#toast.visible').count()) await page.locator('#toast button').click();
      await page.waitForTimeout(250);
      await page.screenshot({path:path.join(root,'branding/tasks-v1-15.png')});
      await page.locator('#tab-maker').tap();
      await page.evaluate(()=>{window.jobs[0].progress=76;window.dispatchEvent(new Event('frame-resume'));});
      await page.waitForFunction(()=>document.body.classList.contains('in-tasks') && document.querySelector('.job b').innerText==='76%');
      assert.equal(await page.locator('#splash').count(),0);
      await page.reload();
      await page.locator('#splash').waitFor({state:'detached'});
      assert.ok(await page.locator('#tasks').isVisible());
      for (const n of [2,1,0]) {
        await page.locator('.job-line button:not([hidden])').last().tap();
        await page.waitForFunction(m=>document.querySelectorAll('.job').length===m,n);
      }
      assert.ok(await page.locator('#task-empty').isVisible());
      console.log('Batch submit, multiple running, queued, resume, reload, cancellation and splash passed');
      console.log('History after reload, tab switching, share, delete, cancel, filenames passed');
      assert.deepEqual(errors, []);
      console.log('APK UI, timing and mocked Android sharing passed');
      await context.close();
  } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
