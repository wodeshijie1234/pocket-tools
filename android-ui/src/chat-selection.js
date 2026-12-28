// The Android WebView queries the same predicate before showing a system text menu.
function messageSelection(list) {
  const sel = window.getSelection();
  if (!sel?.rangeCount || sel.isCollapsed || !list.isConnected) return null;
  const message = node => (node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement)
    ?.closest('.chat-msg-text');
  const start = message(sel.anchorNode);
  const end = message(sel.focusNode);
  if (!start || !end || !list.contains(start) || !list.contains(end)) return null;
  return sel.toString().trim() ? sel : null;
}

function positionMenu(bar, list, range) {
  const view = window.visualViewport;
  const box = list.getBoundingClientRect();
  const x = view?.offsetLeft || 0, y = view?.offsetTop || 0;
  const left = Math.max(x + 8, box.left), right = Math.min(x + (view?.width || innerWidth) - 8, box.right);
  const top = Math.max(y + 6, box.top), bottom = Math.min(y + (view?.height || innerHeight) - 6, box.bottom);
  const lines = Array.from(range.getClientRects()).filter(r => r.width > 0 && r.height > 0 &&
    r.bottom > top && r.top < bottom && r.right > left && r.left < right);
  if (!lines.length || right <= left || bottom <= top) {
    bar.hidden = true;
    return;
  }

  bar.hidden = false;
  const {width, height} = bar.getBoundingClientRect();
  const first = lines[0], last = lines[lines.length - 1];
  // Both Android drag handles extend below the selected line.
  const above = first.top - height - 10, below = last.bottom + 30;
  const flip = above < top && below + height <= bottom;
  const anchor = flip ? last : first;
  const center = (Math.max(left, anchor.left) + Math.min(right, anchor.right)) / 2;
  const clamp = (v, min, max) => Math.max(min, Math.min(v, max));
  const menuX = clamp(center - width / 2, left, right - width);
  const menuY = clamp(flip ? below : above, top, bottom - height);
  bar.style.left = Math.round(menuX) + 'px';
  bar.style.top = Math.round(menuY) + 'px';
  bar.style.setProperty('--arrow-x', clamp(center - menuX, 16, width - 16) + 'px');
  bar.classList.toggle('below', flip);
  bar.classList.toggle('overlap', !flip && above < top);
}

// Desktop touch previews can deliver a long press as a plain click. Never replace
// the WebView's native selection gesture or its draggable handles.
function previewLongPress(list, signal) {
  if (window.androidBridge || !document.caretRangeFromPoint || !Intl.Segmenter) return;
  let timer, selected = false;
  const cancel = () => clearTimeout(timer);
  list.addEventListener('pointerdown', e => {
    cancel();
    selected = false;
    const text = e.target.closest('.chat-msg-text');
    if (!text || e.pointerType !== 'touch' || !e.isPrimary || e.target.closest('button,a')) return;
    timer = setTimeout(() => {
      const sel = window.getSelection();
      if (!sel?.isCollapsed || !text.isConnected) return;
      const range = document.caretRangeFromPoint(e.clientX,e.clientY);
      const node = range?.startContainer;
      if (node?.nodeType !== Node.TEXT_NODE || !text.contains(node)) return;
      const words = new Intl.Segmenter('zh',{granularity:'word'}).segment(node.data);
      const word = words.containing(Math.min(node.length - 1,range.startOffset));
      if (!word?.segment.trim()) return;
      sel.setBaseAndExtent(node,word.index,node,word.index+word.segment.length);
      selected = true;
    }, 550);
  }, {signal});
  for (const type of ['pointerup','pointercancel','pointermove']) {
    list.addEventListener(type, cancel, {signal});
  }
  list.addEventListener('touchend', e => {
    if (selected && e.cancelable) e.preventDefault();
    selected = false;
  }, {signal,passive:false});
  signal.addEventListener('abort',cancel,{once:true});
}

export function bindChatSelection(list, bar, onAsk, showToast) {
  const controller = new AbortController();
  const {signal} = controller;
  previewLongPress(list,signal);
  let frame = 0;
  // Replacing innerHTML during a stream destroys Chromium's live Range and drag handles.
  let held = null;
  const deferRender = (article, render) => {
    const sel = messageSelection(list);
    if (!sel || !sel.getRangeAt(0).intersectsNode(article)) return false;
    held = {article, render};
    return true;
  };
  const refresh = () => {
    frame = 0;
    const sel = messageSelection(list);
    if (held && !sel?.getRangeAt(0).intersectsNode(held.article)) {
      const {article, render} = held;
      held = null;
      if (article.isConnected) render();
    }
    if (sel) positionMenu(bar, list, sel.getRangeAt(0));
    else bar.hidden = true;
  };
  const schedule = () => {
    if (!frame && (held || !bar.hidden || !window.getSelection()?.isCollapsed)) frame = requestAnimationFrame(refresh);
  };
  const dismiss = () => {
    const sel = messageSelection(list);
    bar.hidden = true;
    sel?.removeAllRanges();
    return Boolean(sel);
  };
  bar.ownsSelection = () => Boolean(messageSelection(list));
  bar.addEventListener('pointerdown', e => e.preventDefault(), {signal});
  bar.addEventListener('click', async e => {
    const btn = e.target.closest('button');
    if (!btn) return;
    const picked = messageSelection(list)?.toString();
    dismiss();
    if (!picked) return;
    if (btn.id === 'chat-sel-ask') return onAsk(picked.trim());
    try {
      await navigator.clipboard.writeText(picked);
      showToast('已复制选中内容');
    } catch { showToast('复制失败', true); }
  }, {signal});
  list.addEventListener('contextmenu', e => {
    // Let Android start text selection. ChatWebView suppresses only its floating actions.
    if (window.androidBridge && e.pointerType !== 'mouse') return;
    if (e.target.closest('.chat-msg-text') && !e.target.closest('input,textarea,[contenteditable=true]')) e.preventDefault();
  }, {signal});
  document.addEventListener('selectionchange', schedule, {signal});
  document.addEventListener('pointerdown', e => {
    if (!bar.hidden && !bar.contains(e.target) && !list.contains(e.target)) dismiss();
  }, {signal, capture:true});
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && dismiss()) e.preventDefault();
  }, {signal});
  document.addEventListener('scroll', schedule, {signal, capture:true, passive:true});
  window.addEventListener('resize', schedule, {signal});
  window.visualViewport?.addEventListener('resize', schedule, {signal});
  window.visualViewport?.addEventListener('scroll', schedule, {signal});
  const observer = new ResizeObserver(() => {
    if (!list.isConnected) dispose();
    else schedule();
  });
  observer.observe(list);
  function dispose() {
    observer.disconnect();
    controller.abort();
    cancelAnimationFrame(frame);
    held = null;
    delete bar.ownsSelection;
    bar.hidden = true;
  }
  return {dispose, dismiss, deferRender};
}
