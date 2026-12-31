import {createRelayAndMonitorController} from './relay-monitor.js';
import {createLifeToolsController} from './life-tools.js';
import {createDouyinController} from './douyin-tool.js';
import {createDocStudioController} from './doc-studio.js';
import {createStickerStudioController} from './sticker-studio.js';
import {createGithubAiHotController} from './github-ai-hot.js';
import {createCinemaController} from './cinema-tool.js';
import {createVoiceAgentController} from './voice-agent.js';
import {onMonitorNotification} from './monitor-alerts.js';
import {dismissToolDialog} from './tool-dialogs.js';
import {createChengkongShell} from './chengkong-shell.js';
import {createScheduledTaskController} from './scheduled-task.js';
import {recordTool} from './tool-usage.js';
import {createSettings,settingsTitles} from './settings.js';
import {prefs} from './system-preferences.js';
import './workshop.css';
import './tools.css';
import './chat.css';

const $ = selector => document.querySelector(selector);

export function initWorkshop(showToast) {
  const stage = $('#tool-stage');
  stage.addEventListener('invalid',event=>{
    event.preventDefault();
    const input=event.target;
    if (input.form?.querySelector(':invalid')!==input) return;
    const label=input.closest('label')?.querySelector('span')?.textContent || input.getAttribute('aria-label') || '此项';
    const validity=input.validity;
    const message=input.id==='svc-timeout' ? '超时时间请填写 2 至 120 之间的整数' :
      input.id==='svc-apikey' ? '模型健康检测需要填写 API Key' :
      validity.badInput || validity.stepMismatch ? '请填写有效的整数' :
      validity.tooShort ? label+'至少需要 '+input.minLength+' 个字符' : '请填写'+label;
    input.focus();
    showToast(message,true);
  },true);
  let root = $('#tool-content');
  let suspended;
  const routeHistory=[];
  const savedRouteScroll = new Map();
  const routeScrollKey = (name, sub = '') => `${name || ''}::${sub || ''}`;
  const rememberCurrentScroll = () => {
    if (stage.hidden || !stage.dataset.name) return;
    const sub = stage.dataset.name === 'monitor' ? stage.dataset.monitor : (stage.dataset.view || '');
    savedRouteScroll.set(routeScrollKey(stage.dataset.name, sub), root.scrollTop);
  };
  const hooks = {showToast, onBentoUpdate: refresh};
  const net = createRelayAndMonitorController(hooks);
  const schedTool = createScheduledTaskController({ showToast });
  const life = createLifeToolsController(hooks);
  const douyin = createDouyinController(hooks);
  const docstudio = createDocStudioController(hooks);
  const stickerai = createStickerStudioController(hooks);
  const aihot = createGithubAiHotController(hooks);
  const cinema = createCinemaController(hooks);
  window.addEventListener('pocket-open-cinema-vod', e => {
    const vodId = Number(e?.detail?.vodId || 0);
    openRoute('cinema');
    if (vodId > 0) setTimeout(() => cinema.openVodById?.(vodId), 120);
  });
  const voiceAgent = createVoiceAgentController({
    showToast,
    openChat: () => openRoute('relay', document.querySelector('[data-pocket=chat]'), 'chat'),
    navigate: (route, sub) => openRoute(route, null, sub)
  });
  const renderers = {
    relay: net.renderRelay, cinema: cinema.renderCinema, douyin: douyin.renderDouyin, docstudio: docstudio.renderDocStudio, schedtask: schedTool.renderScheduled, stickerai: stickerai.renderStickerStudio, aihot: aihot.renderAiHot, days: life.renderDays,
    score: life.renderScore, vault: life.renderVault, qrflow: life.renderQrFlow
  };
  let opener;
  const pageTitles={relay:'大模型服务状态健康巡检',monitor:'服务状态监控',cinema:'口袋影院',douyin:'全网去水印',docstudio:'文档转换',schedtask:'定时任务',stickerai:'AI 表情包',aihot:'GitHub AI 热榜',days:'纪念与倒数日',score:'牌局计分器',vault:'加密暗盒',qrflow:'跨屏快传码',tools:'工具',gif:'动图工坊',...settingsTitles};
  const shell=createChengkongShell({showToast,getSummaries:net.getBentoSummaries,getLifeSummaries:life.getBentoSummaries,getHomeData:net.getHomeData,resumeConversation:net.resumeConversation,loadAiHotPreview:aihot.loadTopPreview,
    navigate(name,trigger,sub) {openRoute(name,trigger,sub);},
    openGif(tab) {
      if (tab==='select') {$('#file-input').click();return;}
      closeStage();
      window.dispatchEvent(new CustomEvent('frame-gif-tab',{detail:tab}));
    }
  });
  const settings=createSettings({net,life,showToast,navigate:openRoute,refresh,
    openGallery(){closeStage();window.dispatchEvent(new CustomEvent('frame-gif-tab',{detail:'library'}));}
  });
  Object.assign(renderers,{tools:shell.renderTools,gif:shell.renderGif,...settings.pages});
  const monitors = Array.from(document.querySelectorAll('.monitor-tile'), tile=>({
    kind:tile.dataset.monitor,tile,
    status:tile.querySelector('small'),
    bars:Array.from({length:12},()=>tile.querySelector('.b-bars').appendChild(document.createElement('i')))
  }));
  function refresh() {
    const {monitor:m, groups} = net.getBentoSummaries();
    const now = new Date();
    $('#home-date').textContent = `${now.getMonth()+1}月${now.getDate()}日  周${'日一二三四五六'[now.getDay()]}`;
    for (const {kind,tile,status,bars} of monitors) {
      const group=groups[kind];
      const timing=group.intervalSec ? '每'+group.intervalLabel : '手动';
      const online=!group.total ? (kind==='ai'?'添加模型':'添加站点') :
        group.activeCount ? group.upCount+'/'+group.activeCount+' 在线' : '已暂停';
      status.textContent=online+' · '+timing;
      bars.forEach((bar,i)=>bar.className='ubar '+group.bars[i]);
      const value=tile.querySelector('.home-latest b');
      const caption=tile.querySelector('.home-latest small');
      const updated=tile.querySelector('.monitor-info time');
      const latest=group.latest;
      const label=!latest ? '未检测' : latest.label==='首字' ? '最新首字' : latest.label==='思考首字' ? '思考首字' : kind==='http' ? '最新响应' : latest.label;
      if (value) value.textContent=!latest ? '—' : !latest.ok ? '失败' : latest.latencyMs>0 ? (kind==='ai' ? Number((latest.latencyMs/1000).toFixed(3))+' s' : latest.latencyMs+' ms') : latest.ok ? '—' : '失败';
      if (caption) caption.textContent=label;
      if (updated) updated.textContent=latest ? latest.name+' · '+new Date(latest.ts).toLocaleTimeString('zh-CN',{hour12:false})+' 更新' : '等待首次检测';
      tile.querySelector('.home-latest')?.setAttribute('data-state',latest?.state || 'idle');
      tile.title=latest ? `${latest.name} · ${new Date(latest.ts).toLocaleTimeString('zh-CN')} · ${label}` : '尚未巡检';
      if (latest) {
        const counts=[group.healthyCount+' 正常'];
        if(group.warnCount) counts.push(group.warnCount+' 偏慢');
        status.textContent=counts.join(' · ');
        if(group.redCount){
          const alert=document.createElement('em');
          alert.textContent=group.redCount+' 异常';
          status.append(' · ',alert);
        }
        const pending=group.activeCount-group.healthyCount-group.warnCount-group.redCount;
        if(pending) status.append(' · '+pending+' 待测');
      }
    }
    const state = !m.activeCount ? 'idle' : m.redCount ? 'err' :
      m.upCount < m.activeCount || Object.values(groups).some(group=>group.warnCount) ? 'warn' : 'ok';
    $('#home-status span:not(.dot)').textContent = !m.total ? '未设巡检' : !m.activeCount ? '已暂停' :
      m.redCount ? m.redCount + ' 项异常' : state === 'err' ? '响应过慢' : m.upCount < m.activeCount ? '等待检测' :
      state === 'warn' ? '响应较慢' : '服务正常';
    $('#home-status').setAttribute('aria-label',$('#home-status span:not(.dot)').textContent+'，查看所有服务');
    for (const el of document.querySelectorAll('#empty-state .dot')) el.className = 'dot ' + state;
    void shell.refreshHome();
    if (!stage.hidden && stage.dataset.name==='days') life.refreshDays(root);
    if (suspended?.name==='days') life.refreshDays(suspended.root);
  }

  function updateNavigation(name,sub='') {
    const active=name==='relay' && sub!=='probe' ? 'chat' : name==='monitor' ? 'home' : ['tools','cinema','gif','stickerai','douyin','docstudio','aihot','days','score','vault','qrflow','schedtask'].includes(name) ? 'tools' : Object.hasOwn(settingsTitles,name) ? 'settings' : 'home';
    for(const button of document.querySelectorAll('[data-pocket]')) {
      if(button.dataset.pocket===active) button.setAttribute('aria-current','page');
      else button.removeAttribute('aria-current');
    }
    stage.dataset.view=sub;
    for(const button of document.querySelectorAll('#monitor-scope-nav [data-scope]')) {
      button.classList.toggle('active',button.dataset.scope===stage.dataset.monitor);
      button.setAttribute('aria-pressed',String(button.dataset.scope===stage.dataset.monitor));
    }
  }
  function closeStage() {
    rememberCurrentScroll();
    for(const dialog of stage.querySelectorAll('dialog[open]')) dialog.close();
    net.unmountRelay();net.unmountMonitor();cinema.unmountCinema();douyin.unmountDouyin();docstudio.unmountDocStudio();stickerai.unmountStickerStudio();aihot.unmountAiHot();life.cleanupActiveTimers();
    if(suspended){suspended=null;}
    routeHistory.length=0;
    root.replaceChildren();stage.hidden=stage.inert=true;
    document.body.classList.remove('in-tool');$('#maker').inert=false;
    updateNavigation('home');refresh();
  }
  function focusToolHeader() {
    const target=stage.dataset.name==='relay' && stage.dataset.view==='chat'
      ? root.querySelector('#chat-list-btn') : $('#tool-back');
    target?.focus({preventScroll:true});
  }
  function openRoute(name,trigger,sub='') {
    rememberCurrentScroll();
    if(!stage.hidden && trigger?.closest?.('#tool-content')) routeHistory.push({name:stage.dataset.name,sub:stage.dataset.name==='monitor'?stage.dataset.monitor:stage.dataset.view,scroll:root.scrollTop});
    else routeHistory.length=0;
    if(!stage.hidden) {net.unmountRelay();net.unmountMonitor();cinema.unmountCinema();douyin.unmountDouyin();docstudio.unmountDocStudio();stickerai.unmountStickerStudio();aihot.unmountAiHot();life.cleanupActiveTimers();}
    suspended=null;
    const tile={dataset:{tool:name,monitor:name==='monitor'?(sub || 'all'):''},querySelector:()=>({textContent:pageTitles[name]})};
    const restoreScroll = Object.hasOwn(settingsTitles, name) ? (savedRouteScroll.get(routeScrollKey(name, sub)) || 0) : 0;
    open(tile,trigger || document.querySelector('[data-pocket=home]'),sub, restoreScroll);
  }
  // 通知栏小条点击 → 深链到手机助手的操作界面（聊天页）。MainActivity 原生层调用。
  window.__pocketNavigate = page => {
    try {
      if (page === 'chat') { openRoute('relay', null, 'chat'); return true; }
      if (page === 'gif') {
        document.querySelector('[data-pocket=tools]')?.click();
        setTimeout(() => document.querySelector('#tool-content [data-q-tool=gif]')?.click(), 30);
        return true;
      }
      if (['cinema','douyin','docstudio','schedtask','stickerai','aihot','monitor','days','score','qrflow','vault'].includes(page)) {
        openRoute(page, null, page === 'monitor' ? prefs().scope : '');
        return true;
      }
      return false;
    } catch { return false; }
  };
  // 定时任务通知栏点击 → 深链到该条定时任务的详情与日志弹窗。MainActivity 原生层调用。
  window.__pocketOpenScheduledTask = taskId => {
    try {
      const id = String(taskId || '');
      window.__pendingSchedTaskId = id || '__ALL__';
      openRoute('relay', null, 'chat');
      window.dispatchEvent(new CustomEvent('pocket-open-sched', { detail: { taskId: id } }));
      return true;
    } catch { return false; }
  };
  // 系统分享接收（微信/QQ/文件管理/相册转发到本 App）→ 自动切到智能体对话页，新开话题并将文件作为附件。
  window.__pocketReceiveShare = payload => {
    try {
      if (!payload || typeof payload !== 'object') return false;
      const hasFiles = Array.isArray(payload.files) && payload.files.length > 0;
      const hasText = Boolean(String(payload.text || '').trim());
      if (!hasFiles && !hasText) return false;
      window.__pendingPocketShare = payload;
      openRoute('relay', null, 'chat');
      window.dispatchEvent(new CustomEvent('pocket-incoming-share', { detail: payload }));
      return true;
    } catch { return false; }
  };
  // 冷启动兜底：主动拉取一次原生层缓存的待处理系统分享。
  setTimeout(() => {
    try {
      const pa = window.Capacitor?.Plugins?.PhoneAgent;
      if (pa && typeof pa.consumeIncomingShare === 'function') {
        pa.consumeIncomingShare().then(res => {
          if (res?.hasShare && res.payload) window.__pocketReceiveShare(res.payload);
        }).catch(() => {});
      }
    } catch { /* ignore */ }
  }, 450);

  function open(tile, trigger = tile, routeSub = '', restoreScrollTop = 0) {
    opener = trigger;
    $('#maker').inert = true;
    document.body.classList.add('in-tool');
    const name = tile.dataset.tool || 'monitor';
    if(prefs().history)recordTool(name);
    stage.dataset.name = name;
    const scope=tile.dataset.monitor || 'all';
    stage.dataset.monitor=scope;
    $('#tool-title').textContent = tile===document.getElementById('home-status') ? '服务状态监控' : (tile.querySelector('strong')?.textContent || pageTitles[name] || '');
    if(name==='monitor' && scope!=='all') $('#tool-title').textContent=scope==='ai'?'模型服务状态监控':'站点状态监控';
    stage.hidden = stage.inert = false;
    if (name === 'relay') net.openRelaySubTab(routeSub || trigger.dataset.homeRelay || 'probe');
    if (name==='relay' && (routeSub || trigger.dataset.homeRelay)==='chat') $('#tool-title').textContent='流式对话';
    if (name==='monitor') net.renderMonitor(root,scope);
    else renderers[name](root);
    const targetScroll = Number(restoreScrollTop) || 0;
    root.scrollTop = targetScroll;
    if (targetScroll > 0) {
      requestAnimationFrame(() => { root.scrollTop = targetScroll; });
      setTimeout(() => { if (stage.dataset.name === name) root.scrollTop = targetScroll; }, 60);
    }
    updateNavigation(name,routeSub || trigger.dataset.homeRelay || '');
    focusToolHeader();
  }
  function back() {
    if (stage.hidden) return false;
    if (dismissToolDialog()) return true;
    if (stage.dataset.name==='cinema' && cinema.cinemaBack()) return true;
    if (stage.dataset.name==='relay' && net.relayBack()) return true;
    const cancel = root.querySelector('#close-bar-detail, #mon-editor-cancel, #sc-round-cancel, #days-add-form, #aes-item-form');
    if (cancel) {
      const trigger = {'days-add-form':'days-open-add', 'aes-item-form':'aes-add-toggle'};
      (trigger[cancel.id] ? document.getElementById(trigger[cancel.id]) : cancel).click();
      return true;
    }
    if (suspended) {
      net.unmountMonitor();
      root.replaceWith(suspended.root);
      root=suspended.root;
      stage.dataset.name=suspended.name;
      stage.dataset.monitor=suspended.monitor;
      $('#tool-title').textContent=suspended.title;
      opener=suspended.opener;
      root.scrollTop=suspended.scroll;
      updateNavigation(suspended.name,suspended.view);
      suspended=null;
      focusToolHeader();
      return true;
    }
    if(routeHistory.length){
      rememberCurrentScroll();
      const previous=routeHistory.pop();
      net.unmountRelay();net.unmountMonitor();cinema.unmountCinema();douyin.unmountDouyin();docstudio.unmountDocStudio();stickerai.unmountStickerStudio();aihot.unmountAiHot();life.cleanupActiveTimers();
      const tile={dataset:{tool:previous.name,monitor:previous.name==='monitor'?previous.sub:''},querySelector:()=>({textContent:pageTitles[previous.name]})};
      const targetScroll = previous.scroll ?? savedRouteScroll.get(routeScrollKey(previous.name, previous.sub)) ?? 0;
      open(tile,document.querySelector('[data-pocket]'),previous.sub, targetScroll);
      return true;
    }
    closeStage();
    opener?.focus?.({preventScroll:true});
    return true;
  }
  for (const tile of document.querySelectorAll('#empty-state button[data-tool]')) tile.onclick = () => open(tile);
  $('#monitor-adjust').onclick=()=>{
    const panels=[...root.querySelectorAll('.monitor-settings')];
    const expand=panels.some(panel=>!panel.open);
    for(const panel of panels) panel.open=expand;
    root.scrollTop=0;
  };
  $('#home-status').onclick = e => open(e.currentTarget);
  if ($('#home-all-tools')) $('#home-all-tools').onclick=e=>openRoute('tools',e.currentTarget);
  for(const button of document.querySelectorAll('[data-pocket]')) button.onclick=()=>{
    const name=button.dataset.pocket;
    if(name==='voice'){voiceAgent.activate();return;}
    if(name==='home'){closeStage();window.dispatchEvent(new CustomEvent('frame-gif-tab',{detail:'maker'}));return;}
    if(name==='chat')openRoute('relay',button,'chat');
    else if(name==='monitor')openRoute('monitor',button,prefs().scope);
    else openRoute(name,button);
  };
  for(const button of document.querySelectorAll('#monitor-scope-nav [data-scope]')) button.onclick=()=>openRoute('monitor',button,button.dataset.scope);
  $('#file-input').addEventListener('change',()=>{if($('#file-input').files.length && !stage.hidden)closeStage();}, true);
  window.addEventListener('frame-video-loaded',()=>{if(!stage.hidden)closeStage();});
  new MutationObserver(()=>{
    if(stage.hidden || stage.dataset.name!=='relay')return;
    const sub=root.querySelector('.relay-pane')?.dataset.relayView;
    if(!sub)return;
    const title={chat:'流式对话',config:'对话服务配置',probe:pageTitles.relay}[sub];
    if($('#tool-title').textContent!==title) $('#tool-title').textContent=title;
    updateNavigation('relay',sub);
  }).observe(stage,{childList:true,subtree:true});
  $('.gif-tile').onclick = e => {
    if (!e.target.closest('button, #gif-links')) $('#select-button').click();
  };
  onMonitorNotification(()=>{
    // Keep any unsaved form or ongoing conversation intact when following an alert.
    for (const modal of document.querySelectorAll('dialog[open]')) modal.close();
    if (!stage.hidden && stage.dataset.name==='cinema') {
      // Stop playback and exit fullscreen/landscape before switching to Monitor!
      cinema.unmountCinema();
      closeStage();
    } else if (!stage.hidden && stage.dataset.name!=='monitor') {
      suspended={root,name:stage.dataset.name,title:$('#tool-title').textContent,opener,scroll:root.scrollTop,monitor:stage.dataset.monitor,view:stage.dataset.view};
      root=document.createElement('div');
      root.id='tool-content';
      suspended.root.replaceWith(root);
    }
    if (stage.hidden || stage.dataset.name!=='monitor') open($('#home-status'));
    else if (!root.querySelector('#mon-editor-form') && stage.dataset.monitor!=='all') {
      open($('#home-status'),opener);
    }
    root.querySelector('.service-card.state-err')?.scrollIntoView({block:'nearest'});
  });
  $('#tool-back').onclick = back;
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !stage.hidden) { e.preventDefault(); back(); }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      if (stage.dataset.name==='vault') dismissToolDialog();
      life.onPause(suspended?.root || root);
    }
    else refresh();
  });
  window.addEventListener('frame-resume', () => {
    refresh();
    voiceAgent.onResume();
    if (!stage.hidden) settings.resume(root,stage.dataset.name);
  });
  window.addEventListener('frame-start-page',()=>{
    const start=prefs().start;
    if(stage.hidden && start!=='home') {
      if (start === 'chat') openRoute('relay', document.querySelector('#home-chat-mini'), 'chat');
      else if (start === 'monitor') openRoute('monitor', null, prefs().scope);
      else document.querySelector('[data-pocket='+start+']')?.click();
    }
  },{once:true});
  window.addEventListener('frame-gif-tab', refresh);
  setInterval(refresh, 60000);
  refresh();
  return back;
}
