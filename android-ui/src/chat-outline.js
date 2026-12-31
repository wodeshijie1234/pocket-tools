// 对话页右侧「提问目录」小条（WorkBuddy 同款交互）
// 手机上在聊天区右侧中间显示一条 40% 透明度的细条：长按浮出本会话的提问目录，
// 长按后目录保持打开（立即松手也不退出），之后列表跟手滚动、选中项固定在面板中间；
// 点击条目跳转，点击空白处关闭，再次长按可重新打开；面板纯悬浮覆盖，不挤压聊天内容。
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const HOLD_MS = 220;
const LIMIT = 8;

let cleanupActive = null;

export function bindChatOutline({ wrap, list, onJump } = {}) {
  if (!wrap || !list) return null;
  cleanupActive?.();
  let entries = [];
  let items = [];
  let active = -1;
  let holding = false;
  let pointerId = null;
  let pressTimer = 0;
  let pressStartY = 0;
  let pressStartX = 0;
  let pressing = false;
  let showAll = false;
  let observer = null;
  let lastPointerY = 0;
  let rafId = 0;
  let wheelOpen = false;
  let panelDragging = false;
  let suppressClickUntil = 0;

  const rail = document.createElement('button');
  rail.type = 'button';
  rail.id = 'chat-outline-rail';
  rail.className = 'chat-outline-rail';
  rail.setAttribute('aria-label', '长按查看提问目录');
  rail.setAttribute('aria-haspopup', 'listbox');
  rail.setAttribute('aria-expanded', 'false');
  rail.hidden = true;
  rail.innerHTML = '<span class="chat-outline-thumb" aria-hidden="true"></span>';

  const panel = document.createElement('div');
  panel.id = 'chat-outline-panel';
  panel.className = 'chat-outline-panel';
  panel.setAttribute('role', 'listbox');
  panel.setAttribute('aria-label', '提问目录');
  panel.hidden = true;

  wrap.appendChild(rail);
  wrap.appendChild(panel);

  function readEntries() {
    const out = [];
    for (const el of list.querySelectorAll('.chat-bubble.is-user')) {
      const textEl = el.querySelector('.chat-msg-text');
      let text = String(textEl?.textContent || '').replace(/\s+/g, ' ').trim();
      if (!text) {
        const files = [...el.querySelectorAll('.chat-attachments .chat-file b')].map(n => n.textContent.trim()).filter(Boolean);
        text = files.length ? '📎 ' + files.join('、') : '（空白提问）';
      }
      out.push({ el, text });
    }
    return out;
  }

  const rowEls = () => [...panel.querySelectorAll('.chat-outline-item')];

  function sync() {
    entries = readEntries();
    const show = entries.length >= 2;
    rail.hidden = !show;
    if (!show && !panel.hidden) closePanel();
  }

  function renderPanel(forceAll = false) {
    const total = entries.length;
    const collapsed = !forceAll && !showAll && total > LIMIT;
    items = collapsed ? entries.slice(total - LIMIT) : entries.slice();
    let html = '';
    if (collapsed) {
      html += `<button type="button" class="chat-outline-older" data-outline-older><span>加载更早的提问</span><small>共 ${total} 条</small></button>`;
    }
    html += items.map((it, i) =>
      `<button type="button" class="chat-outline-item" role="option" data-outline-index="${i}" aria-selected="false">` +
      `<span class="chat-outline-text">${esc(it.text)}</span><i class="chat-outline-dash" aria-hidden="true"></i></button>`).join('');
    panel.innerHTML = html;
    panel.scrollTop = panel.scrollHeight;
  }

  function centerRow(row) {
    if (!row) return;
    const pr = panel.getBoundingClientRect(), rr = row.getBoundingClientRect();
    panel.scrollTop += (rr.top + rr.height / 2) - (pr.top + pr.height / 2);
  }

  // 滚轮式选择：离面板垂直中心最近的条目即为当前选中项
  function centerRowIndex() {
    const rows = rowEls();
    if (!rows.length) return -1;
    const pr = panel.getBoundingClientRect();
    const cy = pr.top + pr.height / 2;
    let best = 0, bestDist = Infinity;
    rows.forEach((r, i) => {
      const b = r.getBoundingClientRect();
      const dist = Math.abs((b.top + b.bottom) / 2 - cy);
      if (dist < bestDist) { bestDist = dist; best = i; }
    });
    return best;
  }

  function setActive(index, center = false) {
    const rows = rowEls();
    if (!rows.length) { active = -1; return; }
    const i = Math.max(0, Math.min(rows.length - 1, index));
    active = i;
    rows.forEach((r, n) => {
      r.classList.toggle('is-active', n === i);
      r.setAttribute('aria-selected', String(n === i));
    });
    if (center) { centerRow(rows[i]); return; }
    // 固定打开（短按）时点击/浏览列表才需要把条目滚动进视野；滚轮目录里选中项本来就在中心
    if (!holding && !wheelOpen) {
      const row = rows[i], pr = panel.getBoundingClientRect(), rr = row.getBoundingClientRect();
      if (rr.top < pr.top + 6) panel.scrollTop -= (pr.top + 6 - rr.top);
      else if (rr.bottom > pr.bottom - 6) panel.scrollTop += (rr.bottom - pr.bottom + 6);
    }
  }

  function currentDomIndex() {
    const lr = list.getBoundingClientRect();
    let domIndex = 0;
    entries.forEach((it, i) => {
      const r = it.el.getBoundingClientRect();
      if (r.top <= lr.top + lr.height * 0.42) domIndex = i;
    });
    const base = entries.length - items.length;
    return Math.max(0, Math.min(items.length - 1, domIndex - base));
  }

  // 长按拖动模式：面板固定高度，上下留白让首尾条目也能滚到正中间
  function layoutWheel() {
    if (!wheelOpen) return;
    const rows = rowEls();
    if (!rows.length) return;
    const rowH = rows[0].getBoundingClientRect().height || 36;
    const pad = Math.max(6, Math.round(panel.clientHeight / 2 - rowH / 2 - 1));
    panel.style.paddingTop = pad + 'px';
    panel.style.paddingBottom = pad + 'px';
  }

  function stopAutoScroll() {
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
  }

  // 手指停在面板上下边缘（或拖出面板）时持续滚动列表
  function startAutoScroll() {
    stopAutoScroll();
    const step = () => {
      if (!holding && !panelDragging) { rafId = 0; return; }
      const pr = panel.getBoundingClientRect();
      const edge = Math.min(40, Math.max(18, pr.height * 0.1));
      const y = lastPointerY;
      let speed = 0;
      if (y < pr.top + edge) speed = -Math.min(16, Math.max(3, (pr.top + edge - y) * 0.35));
      else if (y > pr.bottom - edge) speed = Math.min(16, Math.max(3, (y - (pr.bottom - edge)) * 0.35));
      if (speed) {
        const before = panel.scrollTop;
        const max = Math.max(0, panel.scrollHeight - panel.clientHeight);
        panel.scrollTop = Math.max(0, Math.min(max, before + speed));
        if (panel.scrollTop !== before) setActive(centerRowIndex());
      }
      rafId = requestAnimationFrame(step);
    };
    rafId = requestAnimationFrame(step);
  }

  function onDocDown(e) {
    if (panel.hidden) return;
    if (e.target?.closest?.('#chat-outline-rail, #chat-outline-panel')) return;
    closePanel();
  }
  function onKey(e) {
    if (e.key !== 'Escape' || panel.hidden) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    closePanel();
  }

  function openPanel(activeIndex) {
    wheelOpen = false;
    panel.classList.remove('is-wheel');
    panel.style.paddingTop = '';
    panel.style.paddingBottom = '';
    renderPanel();
    panel.hidden = false;
    rail.classList.add('is-open');
    rail.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', onDocDown, true);
    document.addEventListener('keydown', onKey, true);
    setActive(activeIndex);
  }

  function closePanel() {
    holding = false;
    wheelOpen = false;
    panelDragging = false;
    pressing = false;
    pointerId = null;
    clearTimeout(pressTimer);
    stopAutoScroll();
    panel.classList.remove('is-wheel');
    panel.style.paddingTop = '';
    panel.style.paddingBottom = '';
    panel.hidden = true;
    rail.classList.remove('is-holding', 'is-pressing', 'is-open');
    rail.setAttribute('aria-expanded', 'false');
    active = -1;
    document.removeEventListener('pointerdown', onDocDown, true);
    document.removeEventListener('keydown', onKey, true);
  }

  function jumpTo(index) {
    const target = items[index];
    if (!target?.el?.isConnected) return;
    const lr = list.getBoundingClientRect(), br = target.el.getBoundingClientRect();
    const top = Math.max(0, list.scrollTop + (br.top - lr.top) - 12);
    list.scrollTo({ top, behavior: 'smooth' });
    target.el.classList.remove('is-outline-flash');
    void target.el.offsetWidth;
    target.el.classList.add('is-outline-flash');
    setTimeout(() => target.el.classList.remove('is-outline-flash'), 1100);
    onJump?.(index, target.el);
  }

  function cancelPress() {
    clearTimeout(pressTimer);
    pressing = false;
    const id = pointerId;
    pointerId = null;
    rail.classList.remove('is-pressing');
    try { if (id != null) rail.releasePointerCapture(id); } catch { /* ignore */ }
  }

  function beginHold() {
    if (!pressing || rail.hidden) return;
    holding = true;
    wheelOpen = true;
    entries = readEntries();
    // 长按浮出目录：定位到与当前阅读位置最接近的提问
    const total = entries.length;
    const start = Math.max(0, Math.min(total - 1, (() => {
      const lr = list.getBoundingClientRect();
      let idx = 0;
      entries.forEach((it, i) => { if (it.el.getBoundingClientRect().top <= lr.top + lr.height * 0.42) idx = i; });
      return idx;
    })()));
    // 拖动模式直接展示全部提问，靠滚轮式滚动选择，不需要「加载更早」
    renderPanel(true);
    panel.hidden = false;
    panel.classList.add('is-wheel');
    rail.classList.add('is-holding', 'is-open');
    rail.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', onDocDown, true);
    document.addEventListener('keydown', onKey, true);
    layoutWheel();
    setActive(start, true);
    lastPointerY = pressStartY;
    startAutoScroll();
    try { navigator.vibrate?.(12); } catch { /* ignore */ }
  }

  function onPointerDown(e) {
    if (rail.hidden) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    if (!panel.hidden && !holding) { closePanel(); return; }
    pressing = true;
    pointerId = e.pointerId;
    pressStartY = e.clientY;
    pressStartX = e.clientX;
    lastPointerY = e.clientY;
    try { rail.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    rail.classList.add('is-pressing');
    clearTimeout(pressTimer);
    pressTimer = setTimeout(beginHold, HOLD_MS);
  }

  function onPointerMove(e) {
    if (e.pointerId !== pointerId) return;
    if (!holding) {
      if (Math.abs(e.clientY - pressStartY) > 10 || Math.abs(e.clientX - pressStartX) > 10) cancelPress();
      return;
    }
    if (e.cancelable) e.preventDefault();
    // 滚轮式拖动：列表跟手滚动，选中项始终固定在面板中间
    const dy = e.clientY - lastPointerY;
    lastPointerY = e.clientY;
    if (dy) {
      panel.scrollTop -= dy;
      setActive(centerRowIndex());
    }
  }

  function onPointerUp(e) {
    if (e.pointerId !== pointerId) return;
    clearTimeout(pressTimer);
    try { rail.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    pointerId = null;
    if (holding) {
      // 长按进入目录后立即松手：目录保持打开，不退出也不跳转
      holding = false;
      pressing = false;
      stopAutoScroll();
      rail.classList.remove('is-holding', 'is-pressing');
      return;
    }
    if (pressing) {
      pressing = false;
      rail.classList.remove('is-pressing');
      // 短按：固定打开提问目录（再点一次关闭）
      if (panel.hidden) openPanel(currentDomIndex());
      else closePanel();
    }
  }

  function onPointerCancel(e) {
    if (e.pointerId !== pointerId) return;
    clearTimeout(pressTimer);
    pointerId = null;
    holding = false;
    pressing = false;
    closePanel();
  }

  rail.addEventListener('pointerdown', onPointerDown);
  rail.addEventListener('pointermove', onPointerMove);
  rail.addEventListener('pointerup', onPointerUp);
  rail.addEventListener('pointercancel', onPointerCancel);
  rail.addEventListener('contextmenu', e => e.preventDefault());

  // 目录打开后：列表跟手滚动（触摸与鼠标拖动都能滚），滚过中间选中带即更新选中项
  function onPanelPointerDown(e) {
    if (!wheelOpen || (e.pointerType === 'mouse' && e.button !== 0)) return;
    if (e.target?.closest?.('[data-outline-older]')) return;
    panelDragging = true;
    const id = e.pointerId, y0 = e.clientY, x0 = e.clientX, s0 = panel.scrollTop;
    let moved = false;
    lastPointerY = e.clientY;
    startAutoScroll();
    const move = ev => {
      if (ev.pointerId !== id) return;
      const dy = ev.clientY - y0, dx = ev.clientX - x0;
      if (!moved && Math.abs(dy) < 6 && Math.abs(dx) < 8) return;
      moved = true;
      if (ev.cancelable) ev.preventDefault();
      lastPointerY = ev.clientY;
      panel.scrollTop = s0 - (ev.clientY - y0);
      setActive(centerRowIndex());
    };
    const end = ev => {
      if (ev.pointerId !== id) return;
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', end);
      document.removeEventListener('pointercancel', end);
      panelDragging = false;
      stopAutoScroll();
      if (moved) suppressClickUntil = performance.now() + 380;
    };
    document.addEventListener('pointermove', move, { passive: false });
    document.addEventListener('pointerup', end);
    document.addEventListener('pointercancel', end);
  }
  panel.addEventListener('pointerdown', onPanelPointerDown);
  panel.addEventListener('wheel', e => {
    if (!wheelOpen) return;
    e.preventDefault();
    panel.scrollTop += e.deltaY;
    setActive(centerRowIndex());
  }, { passive: false });
  panel.addEventListener('scroll', () => {
    if (!wheelOpen || holding || panelDragging) return;
    const idx = centerRowIndex();
    if (idx >= 0 && idx !== active) setActive(idx);
  });

  panel.addEventListener('click', e => {
    if (performance.now() < suppressClickUntil) { e.preventDefault(); e.stopPropagation(); return; }
    const older = e.target.closest?.('[data-outline-older]');
    if (older) { showAll = true; renderPanel(); setActive(0); return; }
    const row = e.target.closest?.('[data-outline-index]');
    if (!row) return;
    const i = Number(row.dataset.outlineIndex);
    closePanel();
    if (Number.isFinite(i)) jumpTo(i);
  });

  // 用户滚动聊天区时，长按/短按会重新对齐当前阅读位置，这里无需额外处理
  observer = new MutationObserver(() => {
    if (!panel.hidden && (holding || wheelOpen)) return;
    sync();
  });
  observer.observe(list, { childList: true });
  sync();

  const cleanup = () => {
    observer?.disconnect();
    closePanel();
    rail.remove();
    panel.remove();
    if (cleanupActive === cleanup) cleanupActive = null;
  };
  cleanupActive = cleanup;
  return cleanup;
}
