import {createElement,ChevronRight,Clapperboard,SmilePlus,Video,Film,FileText,Flame,CalendarDays,QrCode,ShieldCheck,Trophy,Activity,Plus,Search,CheckCircle,ScanText,Clock} from 'lucide';
import {recentTools} from './tool-usage.js';
import {librarySummary} from './library.js';
import {prefs} from './system-preferences.js';
import {getLatestCinemaSummary} from './cinema-api.js';
const icon=shape=>createElement(shape,{'aria-hidden':'true','stroke-width':1.7}).outerHTML;
const esc=value=>String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const short=value=>String(value || '').replace(/\s+/g,' ').slice(0,80);
const clock=ts=>new Date(ts).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false});
const time=ts=>new Date(ts).toDateString()===new Date().toDateString() ? '今天 '+clock(ts) : new Date(ts).toLocaleDateString('zh-CN',{month:'numeric',day:'numeric'})+' '+clock(ts);
const tools=[
  ['cinema',Film,'口袋影院','热剧大片、动漫短剧与豆瓣TOP250，无广弹幕秒播','rose','探索'],
  ['aihot',Flame,'GitHub AI 热榜','每日高热度 AI 开源项目排行与速读','ochre','探索'],
  ['gif',Clapperboard,'动图工坊','截取视频，生成和分享动图','blue','创作'],
  ['stickerai',SmilePlus,'AI 表情包','输入 Prompt 秒出动态 GIF 表情包','ochre','创作'],
  ['douyin',Video,'全网去水印','支持抖音/小红书/快手/B站/微博等无水印下载','rose','创作'],
  ['docstudio',FileText,'文档转换','拍照/选图转 PDF 或 Word，支持 PDF ⇄ Word 互转','teal','创作'],
  ['ocrtool',ScanText,'图片识字','离线识别图片文字，不联网不传图零费用','teal','创作'],
  ['schedtask',Clock,'定时任务','到点自动执行手机操作或发提醒通知，清后台也触发','teal','创作'],
  ['days',CalendarDays,'纪念与倒数日','记录重要日子','violet','日常记录'],
  ['score',Trophy,'牌局计分器','麻将、斗地主与桌游计分','ochre','日常记录'],
  ['qrflow',QrCode,'跨屏快传码','生成二维码，传递文字与链接','teal','安全与传递'],
  ['vault',ShieldCheck,'加密暗盒','加密保存私密笔记','violet','安全与传递']
];

export function createChengkongShell({navigate,showToast,getSummaries,getLifeSummaries,getHomeData,resumeConversation,loadAiHotPreview,openGif}) {
  const row=(name,glyph,title,note,tone='blue',sub='')=>`<button type="button" class="chengkong-row" data-q-tool="${name}" data-q-sub="${sub}"><span class="chengkong-symbol ${tone}">${icon(glyph)}</span><span class="chengkong-row-copy"><strong>${esc(title)}</strong><small>${esc(note)}</small></span>${icon(ChevronRight)}</button>`;
  function bind(root){
    for(const button of root.querySelectorAll('[data-q-tool]')) button.onclick=()=>navigate(button.dataset.qTool,button,button.dataset.qSub);
    for(const button of root.querySelectorAll('[data-q-gif]')) button.onclick=()=>openGif(button.dataset.qGif);
  }
  const formatStars=n=>n>=10000?(n/1000).toFixed(1)+'k':n>=1000?(n/1000).toFixed(2).replace(/\.?0+$/,'')+'k':String(n||0);
  let homeRevision=0;
  let aiHotLoaded=false;
  let aiHotFetching=false;
  async function refreshHome(){
    const revision=++homeRevision,data=getHomeData(),thread=prefs().preview?data.recentConversation:null;
    const info=getLifeSummaries();
    const daySubEl=document.querySelector('#b-day');
    if(daySubEl) daySubEl.textContent=info.daySummary || '添加重要日子';
    const cinInfo=getLatestCinemaSummary();
    const cinTitleEl=document.querySelector('#home-cinema-title');
    const cinSubEl=document.querySelector('#b-cinema');
    if(cinTitleEl) cinTitleEl.textContent=cinInfo.title;
    if(cinSubEl) cinSubEl.textContent=cinInfo.sub;
    const chatMini=document.querySelector('#home-chat-mini');
    if(chatMini){
      const lbl=document.querySelector('#home-chat-label');
      const titleEl=document.querySelector('#home-thread-title');
      const prevEl=document.querySelector('#home-thread-preview');
      if(thread){
        if(lbl) lbl.textContent='继续对话';
        if(titleEl) titleEl.textContent=short(thread.title) || '最近对话';
        if(prevEl) prevEl.textContent=short(thread.preview) || '点击继续对话';
      } else {
        if(lbl) lbl.textContent='AI 对话';
        if(titleEl) titleEl.textContent='开始新对话';
        if(prevEl) prevEl.textContent='直连你的中转站模型';
      }
      chatMini.onclick=e=>{
        if(thread) resumeConversation(thread.stationId,thread.threadId);
        navigate('relay',e.currentTarget,'chat');
      };
    }
    const recents=prefs().history?recentTools().slice(0,2):[],target=document.querySelector('#home-recents');
    if(target){
      target.innerHTML=recents.map(item=>{
        const found=tools.find(t=>t[0]===item.id);
        if(!found) return '';
        const [name,,title]=found;
        return `<button type="button" data-q-tool="${name}">${title}</button>`;
      }).join('');
      bind(target);
    }
    if(loadAiHotPreview && !aiHotLoaded && !aiHotFetching){
      aiHotFetching=true;
      const box=document.querySelector('#home-aihot-preview');
      const paintTop=list=>{
        if(!box || !list?.length) return;
        box.innerHTML=list.map((repo,i)=>`<button type="button" class="home-brief-row" data-q-tool="aihot"><span class="brief-rank top-${i+1}">#${i+1}</span><span class="brief-copy"><strong>${esc(repo.name)}</strong><small>${esc(repo.zhDescription || repo.description)}</small></span><span class="brief-star">★ ${formatStars(repo.stars)}</span></button>`).join('');
        bind(box);
      };
      loadAiHotPreview(3, paintTop).then(res=>{
        aiHotFetching=false;
        if(!box) return;
        if(!res?.items?.length){
          box.innerHTML=`<button type="button" class="home-brief-empty" data-q-tool="aihot"><span>暂未拉取到热榜，点击进入手动刷新</span>${icon(ChevronRight)}</button>`;
          bind(box);
          return;
        }
        aiHotLoaded=true;
        paintTop(res.items);
      }).catch(()=>{ aiHotFetching=false; });
    }
    let gifs;
    try{gifs=await librarySummary();}catch{}
    if(revision!==homeRevision)return;
    const records=data.activity.map(item=>({...item,route:'monitor',sub:item.kind}));
    if(gifs?.latest)records.push({title:'动图已生成 · '+gifs.latest.filename,ts:gifs.latest.created,state:'gif',route:'gif'});
    const list=records.sort((a,b)=>b.ts-a.ts).slice(0,3);
    const activity=document.querySelector('#home-activity');
    const recentSec=document.querySelector('#home-recent-section');
    if(recentSec) recentSec.hidden=!list.length && !recents.length;
    if(activity){
      activity.hidden=!list.length;
      activity.innerHTML=list.length?list.map(item=>`<button type="button" class="activity-row" data-q-tool="${item.route}" data-q-sub="${item.sub || ''}"><span class="activity-dot ${item.state}">${icon(item.state==='gif'?CheckCircle:Activity)}</span><span><strong>${esc(item.title)}</strong><small>${time(item.ts)}</small></span>${icon(ChevronRight)}</button>`).join(''):'';
      bind(activity);
    }
  }
  function renderTools(root){
    root.innerHTML=`<div class="chengkong-tools tool-pane"><p class="page-description">十个随身工具，按需取用。</p><label class="tool-search">${icon(Search)}<input id="tool-search" type="search" placeholder="搜索工具" aria-label="搜索工具" autocomplete="off" /></label><div id="tool-directory"></div><p id="tool-no-results" class="home-empty" hidden>没有找到匹配工具，试试“影院”或“表情包”。</p></div>`;
    const search=root.querySelector('#tool-search'),directory=root.querySelector('#tool-directory');
    const draw=()=>{
      const query=search.value.trim().toLowerCase(),matches=tools.filter(t=>[t[2],t[3],t[5]].join(' ').toLowerCase().includes(query));
      directory.innerHTML=['探索','创作','日常记录','安全与传递'].map(group=>{
        const items=matches.filter(t=>t[5]===group);
        return items.length ? `<section class="directory-section"><h3 class="chengkong-section">${group}</h3><div class="directory-group">${items.map(t=>row(...t.slice(0,5))).join('')}</div></section>` : '';
      }).join('');
      root.querySelector('#tool-no-results').hidden=matches.length>0;bind(directory);
    };
    search.oninput=draw;draw();
  }
  function renderGif(root){
    root.innerHTML=`<div class="tool-pane chengkong-gif"><div class="seg-tabs" aria-label="动图工坊页面"><button class="active" type="button" data-q-gif="select">创作</button><button type="button" data-q-gif="tasks">任务</button><button type="button" data-q-gif="library">画廊</button></div><section class="chengkong-import"><span class="chengkong-symbol">${icon(Clapperboard)}</span><h2>把片段，留成动图。</h2><p>选择一个视频，截取最喜欢的瞬间。</p><button type="button" class="accent-sm" data-q-gif="select">${icon(Plus)}选择视频</button></section><div class="tool-card"><h3>从视频到动图</h3><ol class="chengkong-steps"><li><strong>选好片段</strong><span>在时间轴上调整起止位置。</span></li><li><strong>调整画面</strong><span>裁剪、预览，再选择合适的导出参数。</span></li><li><strong>生成并分享</strong><span>作品自动保存在画廊，原视频保持不变。</span></li></ol></div></div>`;bind(root);
  }
  return {refreshHome,renderTools,renderGif};
}
