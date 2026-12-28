const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const ui=path.resolve(__dirname,'../android/app/src/main/assets/public');

async function verify(browser,mode) {
  const p=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,
    reducedMotion:mode==='reduced'?'reduce':'no-preference'});
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.setDefaultTimeout(6500);
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  let loads=0;
  await p.route('**/*',async route=>{
    const u=new URL(route.request().url());
    const f=path.join(ui,u.pathname==='/'?'index.html':u.pathname);
    if(u.origin!=='https://localhost'||!f.startsWith(ui+path.sep)||!fs.existsSync(f))return route.abort();
    if(u.pathname==='/voyage.webp'){
      ++loads;
      if(mode==='broken') return route.abort();
      if(mode==='delayed') await gate;
    }
    return route.fulfill({path:f});
  });
  await p.addInitScript(()=>{
    window.phases={};
    new MutationObserver(()=>{
      const splash=document.querySelector('#splash');
      if(splash?.classList.contains('ready')) window.phases.ready??=performance.now();
      if(splash?.classList.contains('out')) window.phases.out??=performance.now();
    }).observe(document,{attributes:true,subtree:true,attributeFilter:['class']});
    window.addEventListener('frame-ready',()=>{
      window.phases.done=performance.now();
      window.phases.count=(window.phases.count||0)+1;
    });
  });
  await p.goto('https://localhost',{waitUntil:'domcontentloaded'});
  const app=p.locator('#app');
  if(mode==='delayed') {
    await p.waitForTimeout(200);
    assert.equal(await app.evaluate(e=>getComputedStyle(e).opacity),'0');
    assert.equal(await p.locator('#splash').evaluate(e=>getComputedStyle(e).backgroundColor),'rgb(8, 9, 15)');
    assert.ok(await p.locator('.splash-mark').isHidden());
    await p.screenshot({path:path.resolve(__dirname,'../branding/before-image-v124.png')});
    release();
  }
  await p.locator('#splash.ready').waitFor();
  assert.ok(await app.evaluate(e=>e.inert && getComputedStyle(e).opacity==='0'));
  assert.equal(await p.locator('#splash img').count(),0);
  assert.equal(await p.locator('.splash-title').innerText(),'口袋妖怪');
  if(mode==='delayed') {
    await p.waitForTimeout(260);
    await p.screenshot({path:path.resolve(__dirname,'../branding/after-image-v124.png')});
  }
  await p.waitForFunction(()=>window.phases.done);
  const {ready,out,done,count}=await p.evaluate(()=>window.phases);
  assert.equal(count,1);
  assert.ok(out-ready>=2640 && done-ready>=2960 && done-ready<4300);
  assert.equal(await p.locator('#splash').count(),0);
  assert.ok(await app.evaluate(e=>!e.inert && getComputedStyle(e).opacity==='1'));
  assert.ok(await p.locator('.brand img').evaluate(e=>e.naturalWidth>0));
  if(mode!=='broken') assert.equal(loads,1,'Poster should load once');
  assert.deepEqual(errors,[]);
  await p.close();
  console.log(mode,'launch passed. Poster duration',Math.round(done-ready),'ms');
}

(async()=>{
  const b=await chromium.launch({channel:'chrome',headless:true});
  try {await Promise.all(['delayed','reduced','broken'].map(mode=>verify(b,mode)));}
  finally {await b.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
