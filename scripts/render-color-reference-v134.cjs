const {chromium}=require('playwright');
const sharp=require('sharp');
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');

const output=path.resolve(__dirname,'../design/color-explorations');
const palettes=[
  {id:'01-graphite-mint',name:'石墨薄荷',bg:'#F3F6F3',paper:'#FFFFFF',text:'#23342D',muted:'#62736B',accent:'#28765F',accentLo:'#205F4D',blue:'#58768B',blueSoft:'#E8EEF2',site:'#32816B',siteSoft:'#E6F1EC',amber:'#9D7024',amberSoft:'#F7F0DF',violet:'#736A80',violetSoft:'#EEEBF1',teal:'#367A66',tealSoft:'#E6F0EA',red:'#BA514A',redSoft:'#F7EAE8',stroke:'#DFE6E1',stroke2:'#CBD7D0',raise:'#EEF2EE',sage:'#E6EEE8',overview:'#E8EEE9',continue:'#E3ECE5',border:'#CBD8CE'},
  {id:'02-cloud-cobalt',name:'云雾钴蓝',bg:'#F3F6FA',paper:'#FFFFFF',text:'#26354A',muted:'#64758A',accent:'#416FAA',accentLo:'#325D95',blue:'#5E7E9C',blueSoft:'#E7EDF4',site:'#348477',siteSoft:'#E4F1EE',amber:'#A67227',amberSoft:'#F7F0E1',violet:'#746F91',violetSoft:'#EDEBF4',teal:'#347D73',tealSoft:'#E4F0EE',red:'#C04F50',redSoft:'#F8EBEB',stroke:'#E0E6ED',stroke2:'#CED9E4',raise:'#EBF0F5',sage:'#E4EBF5',overview:'#E9EEF4',continue:'#E5EDF6',border:'#CED9E4'},
  {id:'03-carbon-sage',name:'碳墨鼠尾草',bg:'#F2F5F2',paper:'#FFFFFF',text:'#202A27',muted:'#66746E',accent:'#355E4E',accentLo:'#294D3F',blue:'#647E8B',blueSoft:'#E9EEF0',site:'#3C795F',siteSoft:'#E6F0E9',amber:'#A2762C',amberSoft:'#F6F0E2',violet:'#746B7F',violetSoft:'#EFECF1',teal:'#487B61',tealSoft:'#E7F0E8',red:'#B84E49',redSoft:'#F7EAE8',stroke:'#DEE5E0',stroke2:'#CAD7CF',raise:'#EDF1EE',sage:'#E4EBE5',overview:'#E8EEE9',continue:'#E2EBE4',border:'#C9D6CD'},
  {id:'04-citrus-ink',name:'柑青墨绿',bg:'#F5F7F3',paper:'#FFFFFF',text:'#29362E',muted:'#68766B',accent:'#627F38',accentLo:'#4D672C',blue:'#5E7B8A',blueSoft:'#E9EFF0',site:'#2F8069',siteSoft:'#E4F0EA',amber:'#A97520',amberSoft:'#F8F0DC',violet:'#766E86',violetSoft:'#EFECF2',teal:'#3E7C67',tealSoft:'#E6F0E9',red:'#BF5149',redSoft:'#F8EAE7',stroke:'#E0E6DC',stroke2:'#CDD7C8',raise:'#EDF1E9',sage:'#E7EEDD',overview:'#EAEFE5',continue:'#E8EEDC',border:'#CBD6C1'},
  {id:'05-steel-orchid',name:'钢雾兰灰',bg:'#F5F5F8',paper:'#FFFFFF',text:'#302F3B',muted:'#707181',accent:'#68678B',accentLo:'#545472',blue:'#647D91',blueSoft:'#E9EEF3',site:'#3D7C72',siteSoft:'#E6F1EF',amber:'#A47835',amberSoft:'#F6F0E4',violet:'#77718D',violetSoft:'#EEEDF4',teal:'#4A7D70',tealSoft:'#E7F0ED',red:'#B95155',redSoft:'#F7EAEB',stroke:'#E2E3EB',stroke2:'#D0D2E0',raise:'#EEEEF3',sage:'#E9E9F2',overview:'#EAEBF0',continue:'#E9EAF2',border:'#D1D2E0'}
];

function paletteCss(p){
 const vars={'bg':p.bg,'paper':p.paper,'surface':p.paper,'surface-solid':p.paper,'text':p.text,'text-2':p.muted,'text-3':p.muted,'accent':p.accent,'accent-lo':p.accentLo,'champagne':p.accent,'iris':p.violet,'raise':p.raise,'raise-2':p.blueSoft,'sage':p.sage,'stroke':p.stroke,'stroke-2':p.stroke2,'blue':p.blue,'blue-soft':p.blueSoft,'site':p.site,'site-soft':p.siteSoft,'apricot':p.amber,'apricot-soft':p.amberSoft,'violet':p.violet,'violet-soft':p.violetSoft,'teal':p.teal,'teal-soft':p.tealSoft,'rose':p.red,'rose-soft':p.redSoft,'ochre':p.amber,'ochre-soft':p.amberSoft,'danger':p.red};
 const declarations=Object.entries(vars).map(([key,value])=>`--${key}:${value}`).join(';');
 return `:root{${declarations}}#app{--healthy:${p.site};--delayed:${p.amber};--critical:${p.red}}\n#tool-stage[data-name=relay]{--accent:${p.accent};--accent-lo:${p.accentLo}}\n.home-overview{background:${p.overview}!important;border-color:${p.border}!important}\n.home-continue{background:${p.continue}!important}\n.home-empty{background:${p.paper}!important;border-color:${p.stroke2}!important}\n.home-section-head h2 svg{color:${p.accent}!important}\n#pocket-nav button[aria-current]{background:${p.sage}!important;color:${p.accent}!important}\n#tool-content .relay-model-picker,#tool-content .chat-actions [data-picker=chat-effort]{background:${p.blueSoft}!important}\n.directory-group .chengkong-row{background:${p.blueSoft}!important}\n.directory-group .chengkong-row[data-q-tool=days],.directory-group .chengkong-row[data-q-tool=vault]{background:${p.violetSoft}!important}\n.directory-group .chengkong-row[data-q-tool=score]{background:${p.amberSoft}!important}\n.directory-group .chengkong-row[data-q-tool=qrflow]{background:${p.tealSoft}!important}\n.theme-swatch i{background:${p.blueSoft}!important}.theme-swatch i:nth-child(2){background:${p.siteSoft}!important}.theme-swatch i:nth-child(3){background:${p.amberSoft}!important}`;
}

async function main(){
 fs.mkdirSync(output,{recursive:true});
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  for(const p of palettes){
   const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
   const errors=[];page.on('pageerror',error=>errors.push(error.message));
   await page.addInitScript(()=>{
    const now=Date.now();
    const sample=(ms,ts)=>({ok:true,ts,latencyMs:ms,measurement:'ttft',timingVersion:2,ttftMs:ms,firstOutputKind:'content'});
    localStorage.setItem('frame_relay_v1',JSON.stringify({activeStationId:'demo',stations:[{id:'demo',name:'服务接口',baseUrl:'https://fixture.invalid',apiKey:'fixture-only',activeModel:'model-a',models:['model-a'],chatId:'latest',threads:[{id:'latest',title:'接口故障排查',updated:now,messages:[{role:'user',content:'检查模型服务的首字速度',ts:now-1000},{role:'assistant',content:'接口可正常连接，模型响应稳定。',ts:now}]}]}]}));
    localStorage.setItem('frame_monitor_v1',JSON.stringify({intervals:{ai:0,http:0},alerts:{ai:true,http:true},services:[
     {id:'a',name:'通用对话',kind:'ai',baseUrl:'https://fixture.invalid',apiKey:'fixture-only',model:'model-a',enabled:true,history:[sample(1280,now)]},
     {id:'b',name:'快速推理',kind:'ai',baseUrl:'https://fixture.invalid',apiKey:'fixture-only',model:'model-b',enabled:true,history:[sample(6400,now-1000)]},
     {id:'c',name:'备用服务',kind:'ai',baseUrl:'https://fixture.invalid',apiKey:'fixture-only',model:'model-c',enabled:true,history:[sample(11200,now-2000)]},
     {id:'d',name:'主站',kind:'http',url:'https://fixture.invalid/health',method:'GET',enabled:true,history:[{ts:now,ok:true,status:200,latencyMs:186,measurement:'response'}]}
    ]}));
    localStorage.setItem('pocket.tool-usage.v1',JSON.stringify([{id:'gif',ts:now},{id:'days',ts:now-2000}]));
   });
   await page.goto('http://127.0.0.1:5210/');
   await page.locator('#splash').waitFor({state:'detached',timeout:10000});
   const textBefore=await page.locator('#maker').innerText();
   const layoutBefore=await page.locator('#home-page-title,.home-page-title,.home-overview,#home-continue,#home-recents,#home-activity,#pocket-nav').evaluateAll(nodes=>nodes.map(node=>[node.id||node.className,Math.round(node.getBoundingClientRect().x),Math.round(node.getBoundingClientRect().y),Math.round(node.getBoundingClientRect().width),Math.round(node.getBoundingClientRect().height)]));
   await page.addStyleTag({content:paletteCss(p)});
   await page.screenshot({path:path.join(output,p.id+'-home.png'),fullPage:true});
   await page.locator('[data-pocket=monitor]').click();
   await page.screenshot({path:path.join(output,p.id+'-monitor.png'),fullPage:true});
   assert.deepEqual(errors,[],p.name+' has a browser error');
   await page.locator('[data-pocket=home]').click();
   assert.equal(await page.locator('#maker').innerText(),textBefore,p.name+' changed UI text');
   const layoutAfter=await page.locator('#home-page-title,.home-page-title,.home-overview,#home-continue,#home-recents,#home-activity,#pocket-nav').evaluateAll(nodes=>nodes.map(node=>[node.id||node.className,Math.round(node.getBoundingClientRect().x),Math.round(node.getBoundingClientRect().y),Math.round(node.getBoundingClientRect().width),Math.round(node.getBoundingClientRect().height)]));
   assert.deepEqual(layoutAfter,layoutBefore,p.name+' changed layout geometry');
   await page.close();
  }
  const contact=sharp({create:{width:1600,height:900,channels:3,background:'#F5F6F4'}});
  const composites=[];
  for(let i=0;i<palettes.length;i++){
   const x=i*320;
   const thumb=await sharp(path.join(output,palettes[i].id+'-home.png')).resize(320,692,{fit:'contain',background:'#FFFFFF'}).png().toBuffer();
   composites.push({input:thumb,left:x,top:72});
   const color=palettes[i].accent.replace('#','');
   const label=Buffer.from(`<svg width="320" height="54"><rect width="320" height="54" rx="0" fill="#F5F6F4"/><text x="160" y="35" text-anchor="middle" font-family="Microsoft YaHei, sans-serif" font-size="22" font-weight="600" fill="#25312D">${palettes[i].name}</text><rect x="136" y="47" width="48" height="4" rx="2" fill="#${color}"/></svg>`);
   composites.push({input:label,left:x,top:10});
  }
  await contact.composite(composites).png().toFile(path.join(output,'five-modern-color-schemes.png'));
  const monitorContact=sharp({create:{width:1600,height:900,channels:3,background:'#F5F6F4'}});
  const monitorComposites=[];
  for(let i=0;i<palettes.length;i++){
   const x=i*320;
   const thumb=await sharp(path.join(output,palettes[i].id+'-monitor.png')).resize(320,692,{fit:'contain',background:'#FFFFFF'}).png().toBuffer();
   monitorComposites.push({input:thumb,left:x,top:72});
   const label=Buffer.from(`<svg width="320" height="54"><rect width="320" height="54" fill="#F5F6F4"/><text x="160" y="35" text-anchor="middle" font-family="Microsoft YaHei, sans-serif" font-size="22" font-weight="600" fill="#25312D">${palettes[i].name}</text><rect x="136" y="47" width="48" height="4" rx="2" fill="${palettes[i].accent}"/></svg>`);
   monitorComposites.push({input:label,left:x,top:10});
  }
  await monitorContact.composite(monitorComposites).png().toFile(path.join(output,'five-modern-monitor-colors.png'));
  fs.writeFileSync(path.join(output,'palette-list.json'),JSON.stringify(palettes.map(({id,name,bg,paper,text,muted,accent,blue,site,amber,red})=>({id,name,bg,paper,text,muted,accent,blue,site,amber,red})),null,2));
  console.log('Rendered five modern palette references. Exact UI wording and layout geometry were checked across every version.');
 }finally{await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
