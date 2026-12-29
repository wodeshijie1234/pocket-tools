import {registerPlugin} from '@capacitor/core';
import {createElement,ChevronRight,Clapperboard,SmilePlus,Video,Film,FileText,Flame,CalendarDays,QrCode,ShieldCheck,Trophy,Activity,Plus,Search,Check,CheckCircle,ScanText,Clock,MessagesSquare} from 'lucide';
import {librarySummary} from './library.js';
import {prefs} from './system-preferences.js';
import {getLatestCinemaSummary} from './cinema-api.js';

const ScheduledTask = registerPlugin('ScheduledTask');
const icon=shape=>createElement(shape,{'aria-hidden':'true','stroke-width':1.7}).outerHTML;
const esc=value=>String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const clock=ts=>new Date(ts).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false});
const time=ts=>new Date(ts).toDateString()===new Date().toDateString() ? '今天 '+clock(ts) : new Date(ts).toLocaleDateString('zh-CN',{month:'numeric',day:'numeric'})+' '+clock(ts);
const repeatLabel=r=>r==='daily'?'每天':r==='weekly'?'每周':'仅一次';
const relCountdown=ts=>{
  const diff=Math.max(0,Number(ts)-Date.now());
  const mins=Math.round(diff/60000);
  if(mins<1) return '即将触发';
  if(mins<60) return `距现在 ${mins} 分钟`;
  const hrs=Math.floor(mins/60), rm=mins%60;
  if(hrs<24) return rm ? `距现在 ${hrs} 小时 ${rm} 分` : `距现在 ${hrs} 小时`;
  return `距现在 ${Math.floor(hrs/24)} 天`;
};
const tools=[
  ['cinema',Film,'口袋影院','热剧大片、动漫短剧与豆瓣TOP250，无广弹幕秒播','rose','探索'],
  ['aihot',Flame,'GitHub AI 热榜','每日高热度 AI 开源项目排行与速读','ochre','探索'],
  ['monitor',Activity,'服务监控','模型服务首字耗时与站点可用性实时巡检','blue','探索'],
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
  function bind(root){
    for(const button of root.querySelectorAll('[data-q-tool]')) button.onclick=()=>navigate(button.dataset.qTool,button,button.dataset.qSub);
    for(const button of root.querySelectorAll('[data-q-gif]')) button.onclick=()=>openGif(button.dataset.qGif);
  }
  const formatStars=n=>n>=10000?(n/1000).toFixed(1)+'k':n>=1000?(n/1000).toFixed(2).replace(/\.?0+$/,'')+'k':String(n||0);
  let homeRevision=0;
  let aiHotLoaded=false;
  let aiHotFetching=false;
  let activeToolsFilter='全部';

  let scheduleRevision=0;
  window.addEventListener('pocket-schedule-changed', refreshSchedCard);
  async function refreshSchedCard(){
    const request=++scheduleRevision;
    const card=document.querySelector('#home-sched-card');
    const cntEl=document.querySelector('#home-sched-count');
    if(!card) return;
    let list=[];
    try {
      const hasNative=Array.isArray(window.Capacitor?.PluginHeaders) && window.Capacitor.PluginHeaders.some(p=>p.name==='ScheduledTask');
      if(hasNative){
        const r=await ScheduledTask.list();
        if(Array.isArray(r?.tasks)) list=r.tasks.filter(t=>t && t.status!=='cancelled');
      }
    } catch { return; }
    if (request!==scheduleRevision) return;
    if(cntEl) cntEl.textContent=list.length ? `全部 ${list.length} 个` : '新建';
    if(!list.length){
      card.innerHTML=`<button type="button" class="wb-sched-row is-empty" data-q-tool="schedtask"><span class="wb-sched-tm">--:--</span><span class="wb-sched-meta"><strong>暂无待执行任务</strong><small>点击新建定时控机或提醒，清后台也能触发</small></span><span class="wb-tag blue">新建</span></button>`;
      bind(card);
      return;
    }
    const pending=list.filter(x=>['pending','executing','paused'].includes(x.status)).sort((a,b)=>(a.triggerAt||0)-(b.triggerAt||0));
    const done=list.filter(x=>['done','failed'].includes(x.status)).sort((a,b)=>(b.triggerAt||0)-(a.triggerAt||0));
    const shown=[...pending, ...done].slice(0,3);
    const tagHtml=t=>{
      if(t.status==='failed' || t.lastFailed) return '<span class="wb-tag err">执行失败</span>';
      if(t.status==='paused') return '<span class="wb-tag warn">已暂停</span>';
      if(t.status==='executing') return '<span class="wb-tag blue">执行中</span>';
      if(t.status==='done') return '<span class="wb-tag gray">已执行</span>';
      return t.type==='notify' ? '<span class="wb-tag blue">提醒</span>' : '<span class="wb-tag teal">执行</span>';
    };
    card.innerHTML=shown.map(r=>{
      const tp=r.type==='notify'?'提醒':'执行';
      const sub=r.status==='failed'
        ? (r.lastSummary || '上次失败 · 点进去看详细日志')
        : (r.status==='pending' ? `${repeatLabel(r.repeat)} · ${relCountdown(r.triggerAt)}` : `${repeatLabel(r.repeat)} · ${tp}`);
      return `<button type="button" class="wb-sched-row" data-q-tool="schedtask">
        <span class="wb-sched-tm">${clock(r.triggerAt||Date.now())}</span>
        <span class="wb-sched-meta"><strong>${esc(r.goal||'定时任务')}</strong><small>${esc(sub)}</small></span>
        ${tagHtml(r)}
      </button>`;
    }).join('');
    bind(card);
  }

  async function refreshHome(){
    const revision=++homeRevision,data=getHomeData(),thread=prefs().preview?data.recentConversation:null;
    const info=getLifeSummaries();
    const cinInfo=getLatestCinemaSummary();
    void refreshSchedCard();

    // Render dual bento monitor pulse cards with real live monitor summaries
    const monBento=document.querySelector('#home-mon-bento');
    if(monBento && getSummaries){
      const sums=getSummaries();
      const aiG=sums?.groups?.ai || {total:0,activeCount:0,upCount:0,downCount:0,redCount:0,bars:[],intervalSec:0};
      const httpG=sums?.groups?.http || {total:0,activeCount:0,upCount:0,downCount:0,redCount:0,bars:[],intervalSec:0};
      const fmtIntv=(sec,lbl)=>!sec?'按需巡检':(lbl?`每 ${lbl} 巡检`:(sec<60?`每 ${sec} 秒巡检`:`每 ${Math.round(sec/60)} 分钟巡检`));
      const barsHtml=arr=>{
        const list=(Array.isArray(arr) && arr.length ? arr : Array(8).fill('idle')).slice(-8);
        return list.map(st=>`<i class="${st==='down'?'err':st==='warn'?'warn':st==='up'?'ok':'idle'}"></i>`).join('');
      };
      const fmtSub=(kind,g,emptyHint)=>{
        if(!g.total) return emptyHint;
        const lat=g.latest;
        if(lat && lat.ok && lat.latencyMs>0){
          const msTxt=kind==='ai' ? `${(lat.latencyMs/1000).toFixed(2)}s` : `${lat.latencyMs}ms`;
          return `最新 ${msTxt} · ${fmtIntv(g.intervalSec, g.intervalLabel)}`;
        }
        if(lat && !lat.ok) return `最近检测异常 · ${fmtIntv(g.intervalSec, g.intervalLabel)}`;
        return fmtIntv(g.intervalSec, g.intervalLabel);
      };
      const mkTile=(kind,ico,cls,title,g,sub)=>{
        const errCnt=g.redCount || g.downCount || 0;
        const denom=g.activeCount || g.total;
        const tagCls=g.total===0?'gray':(errCnt>0?'err':(g.warnCount>0?'warn':(g.upCount>0?'ok':'gray')));
        const tagTxt=g.total===0?'未配置':(!g.activeCount?'已暂停':(errCnt>0?`${errCnt} 项异常`:(g.upCount>0?`${g.upCount}/${denom} 在线`:'待检测')));
        return `<button type="button" class="wb-mon-mini" data-q-tool="monitor" data-q-sub="${kind}">
          <div class="wb-mon-head"><span class="wb-mon-ico ${cls}">${ico}</span><span class="wb-tag ${tagCls}">${tagTxt}</span></div>
          <strong>${title}</strong>
          <small>${esc(sub)}</small>
          <div class="wb-pulse-bars">${barsHtml(g.bars)}</div>
        </button>`;
      };
      const aiSub=fmtSub('ai', aiG, '添加模型 · 测首字耗时');
      const httpSub=fmtSub('http', httpG, '添加站点 · 测可用性');
      monBento.innerHTML=
        mkTile('ai','⚡','blue','模型服务监控',aiG,aiSub)+
        mkTile('http','🌐','teal','站点状态监控',httpG,httpSub);
      bind(monBento);
    }

    if(loadAiHotPreview && !aiHotLoaded && !aiHotFetching){
      aiHotFetching=true;
      const box=document.querySelector('#home-aihot-preview');
      const paintTop=list=>{
        if(!box || !list?.length) return;
        box.innerHTML=list.map((repo,i)=>`<button type="button" class="home-hrow3" data-q-tool="aihot"><span class="brief-rank top-${i+1}">#${i+1}</span><strong>${esc(repo.name)}</strong><span class="brief-star">★ ${formatStars(repo.stars)}</span></button>`).join('');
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

    // Build real recent activity cards sorted strictly by actual timestamp (no hardcoded fake placeholders!)
    const events=[];
    const convList=prefs().preview ? (data.recentConversations || (thread ? [thread] : [])) : [];
    for(const c of convList.slice(0,3)){
      if(!c?.ts) continue;
      events.push({
        ts:Number(c.ts) || 0,
        tone:c.source==='voice' ? 'violet' : 'teal',
        glyph:MessagesSquare,
        title:c.title || (c.source==='voice' ? '语音任务' : '最近对话'),
        sub:`${c.source==='voice' ? '语音' : '对话'} · ${time(c.ts)}`,
        route:'relay',
        subRoute:'chat',
        stationId:c.stationId,
        threadId:c.threadId
      });
    }
    for(const a of (data.activity || []).slice(0,2)){
      if(!a?.ts) continue;
      events.push({
        ts:Number(a.ts) || 0,
        tone:'blue',
        glyph:Activity,
        title:a.title,
        sub:time(a.ts),
        route:'monitor',
        subRoute:a.kind || ''
      });
    }
    if(gifs?.latest?.created){
      events.push({
        ts:Number(gifs.latest.created) || 0,
        tone:'ochre',
        glyph:Clapperboard,
        title:'动图已生成',
        sub:time(gifs.latest.created),
        route:'gif',
        subRoute:''
      });
    }
    events.sort((a,b)=>b.ts-a.ts);

    const activity=document.querySelector('#home-activity');
    if(activity){
      const top=events.slice(0,2);
      if(!top.length){
        activity.innerHTML=`<button type="button" class="home-brief-empty" style="grid-column:1/-1" data-q-tool="relay" data-q-sub="chat"><span>暂无最近动态 · 去和智能体聊一句试试</span>${icon(ChevronRight)}</button>`;
        bind(activity);
      } else {
        activity.innerHTML=top.map((c,idx)=>`
          <button type="button" class="home-dc" data-recent-idx="${idx}" data-q-tool="${c.route}" data-q-sub="${c.subRoute}">
            <span class="dc-s ${c.tone}">${icon(c.glyph)}</span>
            <strong>${esc(c.title)}</strong>
            <small>${esc(c.sub)}</small>
          </button>`).join('');
        for(const btn of activity.querySelectorAll('[data-recent-idx]')){
          const item=top[Number(btn.dataset.recentIdx)];
          btn.onclick=()=>{
            if(item?.stationId && item?.threadId && resumeConversation) resumeConversation(item.stationId, item.threadId);
            navigate(item.route, btn, item.subRoute);
          };
        }
      }
    }
  }

  function renderTools(root){
    const groups=['全部','探索','创作','日常记录','安全与传递'];
    root.innerHTML=`<div class="chengkong-tools tool-pane tools-3d">
      <label class="tool-search">${icon(Search)}<input id="tool-search" type="search" placeholder="搜索工具" aria-label="搜索工具" autocomplete="off" /></label>
      <div class="tools-chips" id="tools-chips">${groups.map(g=>`<button type="button" class="chipx ${g===activeToolsFilter?'on':''}" data-g="${g}">${g}</button>`).join('')}</div>
      <div class="tgrid" id="tool-directory"></div>
      <p id="tool-no-results" class="home-empty" hidden>没有找到匹配工具，试试“影院”或“表情包”。</p>
    </div>`;
    const search=root.querySelector('#tool-search'),directory=root.querySelector('#tool-directory'),chips=root.querySelector('#tools-chips');
    const draw=()=>{
      const query=search.value.trim().toLowerCase();
      const matches=tools.filter(t=>(activeToolsFilter==='全部' || t[5]===activeToolsFilter) && [t[2],t[3],t[5]].join(' ').toLowerCase().includes(query));
      directory.innerHTML=matches.map(([id,glyph,title,desc,tn])=>{
        return `<button type="button" class="wb-tool-tile" data-q-tool="${id}">
          <span class="tsym ${tn}">${icon(glyph)}</span>
          <strong>${esc(title)}</strong>
          <small>${esc(desc)}</small>
        </button>`;
      }).join('');
      root.querySelector('#tool-no-results').hidden=matches.length>0;
      bind(directory);
    };
    chips.onclick=e=>{
      const b=e.target.closest('[data-g]');
      if(!b) return;
      activeToolsFilter=b.dataset.g;
      for(const x of chips.querySelectorAll('.chipx')) x.classList.toggle('on', x===b);
      draw();
    };
    search.oninput=draw;draw();
  }
  function renderGif(root){
    root.innerHTML=`<div class="tool-pane chengkong-gif"><div class="seg-tabs" aria-label="动图工坊页面"><button class="active" type="button" data-q-gif="select">创作</button><button type="button" data-q-gif="tasks">任务</button><button type="button" data-q-gif="library">画廊</button></div><section class="chengkong-import"><span class="chengkong-symbol">${icon(Clapperboard)}</span><h2>把片段，留成动图。</h2><p>选择一个视频，截取最喜欢的瞬间。</p><button type="button" class="accent-sm" data-q-gif="select">${icon(Plus)}选择视频</button></section><div class="tool-card"><h3>从视频到动图</h3><ol class="chengkong-steps"><li><strong>选好片段</strong><span>在时间轴上调整起止位置。</span></li><li><strong>调整画面</strong><span>裁剪、预览，再选择合适的导出参数。</span></li><li><strong>生成并分享</strong><span>作品自动保存在画廊，原视频保持不变。</span></li></ol></div></div>`;bind(root);
  }
  return {refreshHome,renderTools,renderGif};
}
