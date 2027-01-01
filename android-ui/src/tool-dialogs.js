import {createElement, CalendarDays, Check, ChevronDown, ChevronLeft, ChevronRight, Search, Trash2, RotateCcw, X} from 'lucide';
import './tool-dialogs.css';

const icon = glyph => createElement(glyph, {'aria-hidden':'true','stroke-width':1.8}).outerHTML;
const plainButton = (text, action) => {
  const el=document.createElement('button');
  el.type='button';
  el.textContent=text;
  el.onclick=action;
  return el;
};

// Keep the active form or conversation list mounted under the topmost dialog.
function panel(kind,markup) {
  const dialog=document.createElement('dialog');
  dialog.className='tool-dialog '+kind;
  dialog.innerHTML=markup;
  document.querySelector('#tool-stage').append(dialog);
  dialog.querySelector('[data-dismiss]').onclick=()=>dialog.close();
  dialog.onclick=e=>{
    if (e.target!==dialog) return;
    const r=dialog.getBoundingClientRect();
    if (e.clientX<r.left || e.clientX>r.right || e.clientY<r.top || e.clientY>r.bottom) dialog.close();
  };
  dialog.addEventListener('close',()=>{
    const toast=dialog.querySelector('#toast');
    if (toast) document.querySelector('#app').append(toast);
    dialog.remove();
  },{once:true});
  return dialog;
}

export function dismissToolDialog() {
  const top=Array.from(document.querySelectorAll('.tool-dialog[open]')).at(-1);
  top?.close();
  return !!top;
}

export function confirmAction(heading,subject,detail,action='删除') {
  // 兼容对象入参：{title, message, confirmText, subject, action}
  if (heading && typeof heading === 'object') {
    const o=heading;
    action=o.confirmText || o.action || '确定';
    detail=o.message || o.detail || '';
    subject=o.subject || '';
    heading=o.title || o.heading || '请确认';
  }
  const reset=action==='更换' || action==='开始新局';
  const dialog=panel('action-dialog',`
    <span class="dialog-icon">${icon(reset ? RotateCcw : Trash2)}</span>
    <h2 id="action-heading"></h2>
    <strong id="action-subject" dir="auto"></strong>
    <p id="action-detail"></p>
    <div class="dialog-actions">
      <button type="button" data-dismiss autofocus>取消</button>
      <button type="button" data-accept></button>
    </div>`);
  dialog.setAttribute('role','alertdialog');
  dialog.setAttribute('aria-labelledby','action-heading');
  dialog.setAttribute('aria-describedby','action-subject action-detail');
  dialog.querySelector('h2').textContent=heading;
  dialog.querySelector('strong').textContent=subject || '';
  dialog.querySelector('p').textContent=detail;
  const accept=dialog.querySelector('[data-accept]');
  accept.textContent=action;
  return new Promise(resolve=>{
    dialog.addEventListener('close',()=>resolve(false),{once:true});
    accept.onclick=()=>{
      if (!dialog.open) return;
      dialog.close();
      resolve(true);
    };
    dialog.showModal();
  });
}

// The select stays hidden as the form's value and change-event source.
export function bindChoices(container) {
  for (const select of container.querySelectorAll('select:not([hidden])')) {
    const label=select.getAttribute('aria-label') || select.closest('label')?.querySelector('span')?.textContent || '选择';
    const trigger=plainButton('',()=>showChoices(select,label));
    trigger.className='choice-trigger';
    trigger.dataset.picker=select.id;
    trigger.setAttribute('aria-haspopup','dialog');
    trigger.innerHTML='<span></span>'+icon(ChevronDown);
    const sync=()=>{
      const opt=select.selectedOptions[0];
      const full=opt?.textContent || '请选择';
      trigger.querySelector('span').textContent=opt?.dataset?.short || full;
      trigger.setAttribute('aria-label',label+'，'+full);
      trigger.disabled=select.disabled;
    };
    select.before(trigger);
    select.hidden=true;
    select.addEventListener('change',sync);
    sync();
  }
}

export function showChoices(select,label) {
  const options=Array.from(select.options).filter(o=>!o.disabled);
  const dialog=panel('choice-dialog',`
    <header><h2></h2><button type="button" data-dismiss autofocus aria-label="关闭">${icon(X)}</button></header>
    <label class="choice-search" hidden>${icon(Search)}<input type="search" aria-label="搜索选项" placeholder="搜索" /></label>
    <div class="choice-list"></div>`);
  dialog.setAttribute('aria-label',label);
  dialog.querySelector('h2').textContent=label;
  const list=dialog.querySelector('.choice-list');
  if (select.dataset.help) {
    const help=document.createElement('p');
    help.className='choice-help';
    help.textContent=select.dataset.help;
    list.before(help);
  }
  const search=dialog.querySelector('input');
  search.parentElement.hidden=options.length<=8 && !select.dataset.search;
  if (select.dataset.search) {
    search.placeholder=select.dataset.search;
    search.setAttribute('aria-label',select.dataset.search);
  }
  const redraw=()=>{
    list.replaceChildren();
    const query=search.value.trim().toLowerCase();
    const fragment=document.createDocumentFragment();
    for (const option of options) {
      if (!option.textContent.toLowerCase().includes(query)) continue;
      const item=plainButton('',()=>{
        dialog.close();
        if (option.selected || !select.isConnected) return;
        select.selectedIndex=option.index;
        select.dispatchEvent(new Event('change',{bubbles:true}));
      });
      item.dataset.choice=option.value;
      item.setAttribute('aria-pressed',String(option.selected));
      if (select.id==='day-tone-inp') {
        const dot=document.createElement('i');
        dot.className='tone-'+option.value;
        item.append(dot);
      }
      const text=document.createElement('span');
      text.textContent=option.textContent;
      item.append(text);
      if (option.dataset.hint) {
        const hint=document.createElement('small');
        hint.textContent=option.dataset.hint;
        item.append(hint);
      }
      if (option.selected) item.insertAdjacentHTML('beforeend',icon(Check));
      fragment.append(item);
    }
    list.append(fragment);
    if (!list.childElementCount) {
      const hint=document.createElement('p');
      hint.textContent=query ? '未找到匹配项' : '还没有可选模型，请先在接口配置中添加。';
      list.append(hint);
    }
  };
  search.oninput=redraw;
  redraw();
  dialog.showModal();
  list.querySelector('[aria-pressed=true]')?.scrollIntoView({block:'nearest'});
}

const pad=n=>String(n).padStart(2,'0');
const iso=(year,month,day)=>String(year).padStart(4,'0')+'-'+pad(month)+'-'+pad(day);
function localToday() {
  const now=new Date();
  return iso(now.getFullYear(),now.getMonth()+1,now.getDate());
}

export function bindDate(button) {
  const set=value=>{
    button.value=value;
    button.setAttribute('aria-label','目标日期，'+value);
    button.innerHTML='<span></span>'+icon(CalendarDays);
    button.querySelector('span').textContent=value;
  };
  set(button.value || localToday());
  button.onclick=()=>showCalendar(button.value,set);
}

// Operate on civil dates. A local midnight or a UTC string conversion can shift
// a selected date at a time-zone boundary.
function showCalendar(initial,commit) {
  const today=localToday();
  let [year,month,day]=initial.split('-').map(Number);
  let pageStart=year-year%12;
  let view='days';
  const dialog=panel('calendar-dialog',`
    <header><h2>选择日期</h2><button type="button" data-today>今天</button></header>
    <div class="calendar-nav">
      <button type="button" data-prev>${icon(ChevronLeft)}</button>
      <div aria-live="polite"></div>
      <button type="button" data-next>${icon(ChevronRight)}</button>
    </div>
    <div class="calendar-grid"></div>
    <div class="dialog-actions">
      <button type="button" data-dismiss>取消</button>
      <button type="button" data-accept>确定</button>
    </div>`);
  dialog.setAttribute('aria-label','选择日期');
  const grid=dialog.querySelector('.calendar-grid');
  const nav=dialog.querySelector('.calendar-nav div');
  const prev=dialog.querySelector('[data-prev]');
  const next=dialog.querySelector('[data-next]');
  const accept=dialog.querySelector('[data-accept]');
  function monthDate(offset,date) {
    const d=new Date(0);
    d.setUTCFullYear(year,month-1+offset,date);
    return d;
  }
  function shift(delta) {
    if (view==='years') pageStart+=delta*12;
    else if (view==='months') year+=delta;
    else {
      const target=monthDate(delta,1);
      year=target.getUTCFullYear();
      month=target.getUTCMonth()+1;
    }
    draw();
  }
  prev.onclick=()=>shift(-1);
  next.onclick=()=>shift(1);
  dialog.querySelector('[data-today]').onclick=()=>{
    [year,month,day]=today.split('-').map(Number);
    view='days';
    draw();
  };
  accept.onclick=()=>{
    if (view!=='days') {view='days';draw();return;}
    commit(iso(year,month,day));
    dialog.close();
  };
  function navButton(text,mode) {
    const btn=plainButton(text,()=>{
      view=mode;
      pageStart=year-year%12;
      draw();
    });
    btn.dataset.view=mode;
    if (mode!=='days') btn.insertAdjacentHTML('beforeend',icon(ChevronDown));
    nav.append(btn);
  }
  function draw() {
    const years=view==='years', months=view==='months';
    const last=monthDate(1,0).getUTCDate();
    day=Math.min(day,last);
    const unit=years?'组年份':months?'年':'个月';
    prev.setAttribute('aria-label','上一'+unit);
    next.setAttribute('aria-label','下一'+unit);
    prev.disabled=years ? pageStart<=1 : year===1 && (months || month===1);
    next.disabled=years ? pageStart+11>=9999 : year===9999 && (months || month===12);
    nav.replaceChildren();
    grid.replaceChildren();
    grid.dataset.view=view;
    accept.textContent=years || months ? '返回日期' : '确定';
    if (years || months) {
      if (years) navButton(Math.max(1,pageStart)+' – '+Math.min(9999,pageStart+11),'days');
      else navButton(year+'年','years');
      for (let i=0;i<12;i++) {
        const n=years ? pageStart+i : i+1;
        const option=plainButton(years ? String(n) : n+'月',()=>{
          if (years) {year=n; view='months';}
          else {month=n; view='days';}
          draw();
        });
        option.disabled=n<1 || n>9999;
        if (option.disabled) option.textContent='';
        option.dataset.period=String(n);
        option.setAttribute('aria-pressed',String(n===(years ? year : month)));
        grid.append(option);
      }
      return;
    }
    navButton(year+'年','years');
    navButton(month+'月','months');
    for (const name of '一二三四五六日') {
      const weekday=document.createElement('span');
      weekday.textContent=name;
      grid.append(weekday);
    }
    const offset=(monthDate(0,1).getUTCDay()+6)%7;
    for (let i=1;i<=last;i++) {
      const date=iso(year,month,i);
      const btn=plainButton(String(i),()=>{
        grid.querySelector('[aria-pressed=true]')?.setAttribute('aria-pressed','false');
        btn.setAttribute('aria-pressed','true');
        day=i;
      });
      if (i===1) btn.style.gridColumnStart=String(offset+1);
      btn.dataset.day=date;
      btn.setAttribute('aria-label',year+'年'+month+'月'+i+'日');
      if (today===date) btn.setAttribute('aria-current','date');
      btn.setAttribute('aria-pressed',String(i===day));
      grid.append(btn);
    }
  }
  draw();
  dialog.showModal();
}
