import {createElement} from 'lucide';
import {listGifs, readGif, removeGifs, setFavorites} from './library.js';
import './history.css';

const $ = selector => document.querySelector(selector);
const sizeLabel = bytes => bytes < 1048576
  ? Math.max(1, Math.round(bytes / 1024)) + ' KB'
  : (bytes / 1048576).toFixed(2) + ' MB';
const pad = n => String(n).padStart(2, '0');
function dateLabel(time) {
  const date = new Date(time);
  return date.getFullYear() + '年' + (date.getMonth() + 1) + '月' + date.getDate() + '日';
}
function timeLabel(time) {
  const date = new Date(time);
  return pad(date.getHours()) + ':' + pad(date.getMinutes());
}

export function initHistory({shareGif, shareMany, showToast, icons, toolBack, onRemove}) {
  const grid = $('#library-grid');
  const more = $('#library-more');
  const viewer = $('#viewer');
  const confirm = $('#remove-dialog');
  const state = $('#library-state');
  const nav = $('#tab-library');
  const maker = $('#tab-maker');
  const library = $('#library');
  const template = $('#history-template').content;
  template.querySelector('.item-favorite i').replaceWith(createElement(icons.Star));
  template.querySelector('.item-share i').replaceWith(createElement(icons.Share2));
  template.querySelector('.item-remove i').replaceWith(createElement(icons.Trash2));
  let active = false;
  let destination = 'maker';
  let revision = 0;
  let lastId = null;
  let viewed = null;
  let pending = null;
  let opening = 0;
  let deleting = false, selecting = false, favorites = false, batchBusy = false;
  const selected = new Map();
  function updateSelection() {
    $('#selection-bar').hidden = !selecting;
    $('#library-select').textContent = selecting ? '完成' : '多选';
    $('#selection-count').textContent = '已选 ' + selected.size + ' 张';
    grid.classList.toggle('selecting',selecting);
    for(const card of grid.querySelectorAll('article')) {
      const checked=selected.has(Number(card.dataset.id));
      card.classList.toggle('is-selected',checked);
      card.querySelector('.history-open').setAttribute('aria-pressed',String(checked));
    }
    for(const id of ['batch-favorite','batch-share','batch-remove']) $('#'+id).disabled=!selected.size || batchBusy;
  }
  function toggleSelection(item) { selected.has(item.id) ? selected.delete(item.id) : selected.set(item.id,item); updateSelection(); }
  async function favorite(items, value) {
    try {
      await setFavorites(items.map(item=>item.id),value);
      items.forEach(item=>{item.favorite=value ? 1 : 0;});
      if(viewed) updateViewerFavorite();
      await refresh(false,true);
    } catch { showToast('收藏未完成，请重试。',true); }
  }
  function updateViewerFavorite() {
    const value=Boolean(viewed?.item.favorite);
    const label=$('#viewer-favorite span') || $('#viewer-favorite');
    label.textContent=value ? '已收藏' : '收藏';
    $('#viewer-favorite').setAttribute('aria-pressed',String(value));
  }

  // The same two controls live on the GIF tile at home, and in the dock inside the editor.
  const dock = $('.tabs');
  const shortcuts = $('#gif-links');
  function syncNav() {
    const editing = document.body.classList.contains('has-source');
    const home = destination === 'maker' && !editing;
    dock.hidden = home;
    const parent = home ? shortcuts : dock;
    if (nav.parentNode !== parent) parent.append($('#tab-tasks'), nav);
    maker.lastElementChild.textContent = editing ? '剪辑' : '首页';
  }
  syncNav();

  function setTab(tab) {
    if (destination === tab) return;
    destination = tab;
    syncNav();
    active = tab === 'library';
    ++opening;
    for (const name of ['maker','tasks','library']) {
      const selected = tab === name;
      $('#' + name).inert = !selected;
      const button = $('#tab-' + name);
      if (selected) button.setAttribute('aria-current','page');
      else button.removeAttribute('aria-current');
      document.body.classList.toggle('in-' + name, selected);
    }
    if (tab !== 'maker') $('#video').pause();
    if (active) {
      library.scrollTop = 0;
      refresh();
    } else ++revision;
    if (tab === 'tasks') $('#tasks').scrollTop = 0;
  }

  function askRemove(item) {
    pending = Array.isArray(item) ? item : [item];
    $('#remove-title').textContent = pending.length>1 ? '删除选中的 '+pending.length+' 张动图？' : '删除这张动图？';
    $('#remove-name').textContent = pending.length>1 ? '共 '+pending.length+' 张' : pending[0].filename;
    confirm.showModal();
  }

  function disposePreview() {
    if (viewed) URL.revokeObjectURL(viewed.url);
    viewed = null;
    $('#viewer-gif').removeAttribute('src');
  }

  async function withFile(item, open) {
    const token = ++opening;
    try {
      const blob = await readGif(item.id);
      if (destination === "maker" || token !== opening) return;
      if (!blob?.size) throw new Error();
      if (!open) return await shareGif(blob, item.filename, item.id);
      const url = URL.createObjectURL(blob);
      viewed = {item, blob, url};
      $('#viewer-gif').src = url;
      $('#viewer-title').textContent = item.filename;
      $('#viewer-details').textContent = [item.width + ' × ' + item.height, item.seconds.toFixed(1) + ' 秒',
        item.rate.toFixed(1) + ' fps', sizeLabel(item.size)].join(' · ');
      $('#viewer-time').textContent = dateLabel(item.created) + '  ' + timeLabel(item.created);
      updateViewerFavorite();
      viewer.showModal();
    } catch {
      showToast('无法读取这张动图，请重新打开历史。', true);
    }
  }

  function addCard(item) {
    const day = dateLabel(item.created);
    if (grid.lastElementChild?.dataset.day !== day) {
      const label = document.createElement('h2');
      label.textContent = day === dateLabel(Date.now()) ? '今天' : day;
      grid.append(label);
    }
    const card = template.firstElementChild.cloneNode(true);
    card.dataset.day = day;
    card.dataset.id = item.id;
    card.querySelector('img').src = item.thumb;
    card.querySelector('.runtime').textContent = item.seconds.toFixed(1) + ' 秒';
    card.querySelector('.item-title').textContent = timeLabel(item.created) + '\n' + sizeLabel(item.size);
    const button = card.querySelector('.history-open');
    button.setAttribute('aria-label', '查看动图 ' + item.filename);
    button.onclick = () => selecting ? toggleSelection(item) : withFile(item, true);
    const star=card.querySelector('.item-favorite');
    star.setAttribute('aria-pressed',String(Boolean(item.favorite)));
    star.setAttribute('aria-label',item.favorite ? '取消收藏' : '收藏');
    star.onclick=()=>favorite([item],!item.favorite);
    card.querySelector('.item-share').onclick = () => withFile(item, false);
    card.querySelector('.item-remove').onclick = () => askRemove(item);
    grid.append(card);
  }

  function message(title, detail, button, action) {
    state.hidden = false;
    state.querySelector('h2').textContent = title;
    state.querySelector('p').textContent = detail;
    $('#library-start').textContent = button;
    $('#library-start').onclick = action;
  }

  async function refresh(append = false, keep = false) {
    if (!active) return;
    const token = ++revision;
    const loaded = grid.querySelectorAll('article').length;
    more.disabled = true;
    try {
      const {rows, count} = await listGifs(append ? lastId : null, keep ? Math.max(loaded,24) : 24, favorites);
      if (token !== revision) return;
      if (!append) grid.replaceChildren();
      state.hidden = true;
      for (const item of rows) addCard(item);
      lastId = rows[rows.length - 1]?.id;
      $('#library-count').textContent = count + ' 张';
      more.hidden = count <= grid.querySelectorAll('article').length;
      if (!count) message(favorites ? '还没有收藏' : '还没有动图', favorites ? '轻点动图旁的星标，就能在这里找到。' : '生成的 GIF 会自动出现在这里。', favorites ? '查看全部' : '去制作', () => favorites ? $('#filter-all').click() : setTab('maker'));
      updateSelection();
    } catch {
      if (token !== revision) return;
      if (append) return showToast('读取失败，请重试。', true);
      grid.replaceChildren();
      $('#library-count').textContent = '';
      more.hidden = true;
      message('历史暂时无法打开', '请检查手机的可用存储空间。', '重新加载', () => refresh());
    } finally {
      if (token === revision) more.disabled = false;
    }
  }

  $('#library-select').onclick=()=>{ selecting=!selecting; if(!selecting) selected.clear(); updateSelection(); };
  for(const [id,value] of [['filter-all',false],['filter-favorite',true]]) $('#'+id).onclick=()=>{
    favorites=value;selected.clear();
    for(const [name,checked] of [['filter-all',!value],['filter-favorite',value]]) { $('#'+name).classList.toggle('selected',checked); $('#'+name).setAttribute('aria-pressed',String(checked)); }
    refresh();
  };
  $('#select-all').onclick=async()=>{
    if(batchBusy) return;
    batchBusy=true;updateSelection();
    const filter=favorites;
    try {
      const {rows}=await listGifs(null,Infinity,filter);
      if(filter!==favorites || !selecting) return;
      if(selected.size===rows.length) selected.clear(); else rows.forEach(item=>selected.set(item.id,item));
    } catch { showToast('选择未完成，请重试。',true); }
    finally { batchBusy=false;updateSelection(); }
  };
  $('#batch-favorite').onclick=async()=>{
    if(batchBusy) return;batchBusy=true;updateSelection();
    try { const items=[...selected.values()];await favorite(items,!items.every(item=>item.favorite)); }
    finally { batchBusy=false;updateSelection(); }
  };
  $('#batch-share').onclick=()=>{if(selected.size) shareMany([...selected.values()]);};
  $('#batch-remove').onclick=()=>{if(selected.size) askRemove([...selected.values()]);};
  $('#viewer-favorite').onclick=()=>viewed && favorite([viewed.item],!viewed.item.favorite);
  nav.onclick = () => setTab('library');
  $('#tab-tasks').onclick = () => setTab('tasks');
  $('#task-start').onclick = () => setTab('maker');
  maker.onclick = () => setTab('maker');
  more.onclick = () => refresh(true);
  viewer.onclose = () => { if (!viewer.open) disposePreview(); };
  $('#viewer-close').onclick = () => viewer.close();
  $('#viewer-share').onclick = () => viewed && shareGif(viewed.blob, viewed.item.filename, viewed.item.id);
  $('#viewer-remove').onclick = () => viewed && askRemove(viewed.item);
  $('#cancel-remove').onclick = () => confirm.close();
  confirm.oncancel = event => { if (deleting) event.preventDefault(); };
  $('#confirm-remove').onclick = async () => {
    if (!pending || deleting) return;
    const items = pending;
    deleting = true;
    ++opening;
    $('#confirm-remove').disabled = $('#cancel-remove').disabled = true;
    try {
      await removeGifs(items.map(item=>item.id));
      items.forEach(item=>{selected.delete(item.id);onRemove(item);});
      pending = null;
      confirm.close();
      if (viewer.open) viewer.close();
      await refresh(false, true);
      showToast('已删除 ' + items.length + ' 张动图');
    } catch {
      showToast('删除失败，请重试。', true);
    } finally {
      deleting = false;
      $('#confirm-remove').disabled = $('#cancel-remove').disabled = false;
    }
  };

  // Close the innermost surface first on Android's system back gesture.
  window.frameBack = () => {
    const sdClose = document.querySelector('#skydive-overlay #sd-close-btn');
    if (sdClose) { sdClose.click(); return true; }
    const otaModal = document.querySelector('#ota-update-modal');
    if (otaModal) {
      const otaClose = otaModal.querySelector('#ota-close');
      if (otaClose) otaClose.click();
      return true; // Always consume Back while update modal (including force-update) is open
    }
    const clClose = document.querySelector('#app-changelog-modal #app-cl-close');
    if (clClose) { clClose.click(); return true; }
    // Dismiss full-screen tool overlays/modals mounted on document.body before exiting the tool!
    const bodyOverlayClose =
      document.querySelector('#doc-sig-modal #doc-sig-close, #doc-sig-modal [data-sig-close]') ||
      document.querySelector('#doc-editor-overlay #doc-ed-close') ||
      document.querySelector('#stk-preview-modal #stk-prev-close') ||
      document.querySelector('#stk-log-modal #stk-log-close') ||
      document.querySelector('#stk-cfg-modal #stk-cfg-close');
    if (bodyOverlayClose) { bodyOverlayClose.click(); return true; }
    if (document.querySelector('#doc-sig-modal, #doc-editor-overlay, #stk-preview-modal, #stk-log-modal, #stk-cfg-modal')) {
      return true;
    }
    if (toolBack() || deleting) return true;
    if ($('#crop-dialog').open) $('#crop-dialog').close();
    else if ($('#quality-dialog').open) $('#quality-dialog').close();
    else if ($('#share-dialog').open) $('#share-dialog').close();
    else if (confirm.open) confirm.close();
    else if (viewer.open) viewer.close();
    else if (selecting && destination==='library') { selecting=false;selected.clear();updateSelection(); }
    else if (destination !== 'maker') setTab('maker');
    else return false;
    return true;
  };
  return {setTab, syncNav, view: item => withFile(item,true), refresh: () => refresh(false, true)};
}
