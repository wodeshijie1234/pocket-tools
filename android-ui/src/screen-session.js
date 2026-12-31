// 屏幕会话：对话内实时画布（线条逐笔作画）+ 打印输出（逐字打印）
// card = { id, title, width, height, background, caption, ops: [...] }
// op = { op:'print'|'path'|'line'|'circle'|'ellipse'|'rect'|'dot'|'text'|'wait', ... }
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const num = (v, d, a, b) => {
  const n = Number(v);
  return Number.isFinite(n) ? clamp(n, a, b) : d;
};
const STROKE_OPS = new Set(['path', 'line', 'circle', 'ellipse', 'rect']);
const sessions = new Map();
const autoOpenArmed = new Set();
let bound = false;
let observer = null;

/** 对话里刚生成的屏幕会话：首次挂载到屏幕时自动全屏作画 */
export function armScreenAutoOpen(id) {
  const key = String(id || '').trim();
  if (key) autoOpenArmed.add(key);
}

function safeColor(v, fallback) {
  const s = String(v ?? '').trim();
  if (!s) return fallback;
  if (/^#[0-9a-fA-F]{3,8}$/.test(s)) return s;
  if (/^(?:rgb|rgba|hsl|hsla)\([0-9.,%\s/-]+\)$/i.test(s)) return s;
  if (/^[a-zA-Z]{3,20}$/.test(s)) return s;
  return fallback;
}

function safePath(v) {
  const s = String(v ?? '').replace(/[^0-9a-zA-Z.,+\-\s()]/g, ' ').replace(/\s+/g, ' ').trim();
  return s && /[Mm]/.test(s) ? s.slice(0, 20000) : '';
}

function normalizeOp(raw) {
  if (!raw || typeof raw !== 'object') return null;
  let kind = String(raw.op || raw.type || '').trim().toLowerCase();
  if (kind === 'stroke' || kind === 'draw') kind = 'path';
  if (kind === 'print' || kind === 'echo' || kind === 'log') {
    const text = String(raw.text ?? raw.line ?? '').replace(/\r\n?/g, '\n').slice(0, 600);
    if (!text) return null;
    const op = {
      op: 'print', text,
      align: ['left', 'center', 'right'].includes(raw.align) ? raw.align : 'left',
      speed: num(raw.speed, 1, 0.5, 4)
    };
    const color = safeColor(raw.color, '');
    if (color) op.color = color;
    return op;
  }
  if (kind === 'wait' || kind === 'sleep') return { op: 'wait', ms: num(raw.ms ?? raw.duration, 500, 40, 2500) };
  if (kind === 'rectangle' || kind === 'square') kind = 'rect';
  if (kind === 'oval') kind = 'ellipse';
  if (kind === 'point') kind = 'dot';
  if (kind === 'curve' || kind === 'bezier') kind = 'path';
  if (kind === 'polyline' || kind === 'polygon') {
    let pts = raw.points;
    if (typeof pts === 'string') {
      pts = pts.trim().replace(/[()]/g, ' ').split(/[\s;]+/).filter(Boolean).map(pair => {
        const parts = pair.split(',').map(Number);
        return parts.length >= 2 ? parts : pair.split(/\s+/).map(Number);
      }).filter(p => p.length >= 2 && p.every(Number.isFinite));
    } else if (Array.isArray(pts)) {
      pts = pts.map(p => Array.isArray(p) ? [Number(p[0]), Number(p[1])] : (p && typeof p === 'object' ? [Number(p.x), Number(p.y)] : null)).filter(p => p && p.every(Number.isFinite));
    } else pts = null;
    if (pts && pts.length >= 2) {
      const d = 'M ' + pts.map(p => `${p[0]} ${p[1]}`).join(' L ') + (kind === 'polygon' ? ' Z' : '');
      return normalizeOp({ ...raw, op: 'path', d });
    }
    if (!raw.d) return null;
    kind = 'path';
  }
  if (kind === 'text' || kind === 'label') {
    const text = String(raw.text ?? raw.content ?? '').slice(0, 120);
    if (!text) return null;
    return {
      op: 'text',
      x: num(raw.x, 0, -2000, 4000), y: num(raw.y, 0, -2000, 4000),
      text, size: num(raw.size ?? raw.fontSize, 16, 8, 96),
      color: safeColor(raw.color ?? raw.fill, '#0f172a'),
      anchor: ['start', 'middle', 'end'].includes(raw.anchor) ? raw.anchor : 'middle'
    };
  }
  if (kind === 'dot') {
    return {
      op: 'dot',
      cx: num(raw.cx ?? raw.x, 0, -2000, 4000), cy: num(raw.cy ?? raw.y, 0, -2000, 4000),
      r: num(raw.r ?? raw.radius, 5, 0.5, 120),
      fill: safeColor(raw.fill ?? raw.color ?? raw.stroke, '#334155')
    };
  }
  const stroke = safeColor(raw.stroke ?? raw.color, '#334155');
  const fillRaw = raw.fill;
  const fill = fillRaw && String(fillRaw).trim().toLowerCase() !== 'none' ? safeColor(fillRaw, 'none') : 'none';
  const width = num(raw.width ?? raw.strokeWidth, 4, 0.5, 40);
  if (kind === 'path') {
    const d = safePath(raw.d ?? raw.path);
    if (!d) return null;
    return { op: 'path', d, stroke, fill, width, duration: raw.duration != null ? num(raw.duration, 0, 80, 3000) : 0 };
  }
  if (kind === 'line') {
    return {
      op: 'line',
      x1: num(raw.x1, 0, -2000, 4000), y1: num(raw.y1, 0, -2000, 4000),
      x2: num(raw.x2, 0, -2000, 4000), y2: num(raw.y2, 0, -2000, 4000),
      stroke, fill: 'none', width, duration: raw.duration != null ? num(raw.duration, 0, 80, 3000) : 0
    };
  }
  if (kind === 'circle') {
    return {
      op: 'circle', cx: num(raw.cx, 0, -2000, 4000), cy: num(raw.cy, 0, -2000, 4000),
      r: num(raw.r, 20, 0.5, 1000), stroke, fill, width,
      duration: raw.duration != null ? num(raw.duration, 0, 80, 3000) : 0
    };
  }
  if (kind === 'ellipse') {
    return {
      op: 'ellipse', cx: num(raw.cx, 0, -2000, 4000), cy: num(raw.cy, 0, -2000, 4000),
      rx: num(raw.rx, 30, 0.5, 1000), ry: num(raw.ry, 20, 0.5, 1000), stroke, fill, width,
      duration: raw.duration != null ? num(raw.duration, 0, 80, 3000) : 0
    };
  }
  if (kind === 'rect') {
    const w = num(raw.w ?? raw.width, 0, 0.5, 2000), h = num(raw.h ?? raw.height, 0, 0.5, 2000);
    return {
      op: 'rect', x: num(raw.x, 0, -2000, 4000), y: num(raw.y, 0, -2000, 4000), w, h,
      rx: num(raw.rx ?? raw.r, 0, 0, 500), stroke, fill,
      width: num(raw.strokeWidth, width, 0.5, 40),
      duration: raw.duration != null ? num(raw.duration, 0, 80, 3000) : 0
    };
  }
  return null;
}

function normalizeCardDetailed(raw) {
  const rawOps = Array.isArray(raw?.ops) ? raw.ops : (Array.isArray(raw?.steps) ? raw.steps : []);
  const ops = [];
  const invalid = [];
  rawOps.slice(0, 160).forEach((o, i) => {
    const norm = normalizeOp(o);
    if (norm) { ops.push(norm); return; }
    const kind = o && typeof o === 'object' ? String(o.op ?? o.type ?? '?') : '?';
    let reason = '不是有效的操作对象';
    if (o && typeof o === 'object') {
      if (kind === 'path') reason = '缺少有效的路径 d';
      else if (kind === 'polyline' || kind === 'polygon') reason = '缺少有效的 points 坐标';
      else if (kind === 'print') reason = '缺少文字 text';
      else if (kind === 'text') reason = '缺少标注文字 text';
      else if (['line', 'circle', 'ellipse', 'rect', 'dot'].includes(kind)) reason = '缺少必要的坐标参数';
      else reason = `不支持的操作 ${kind}`;
    }
    invalid.push({ index: i + 1, op: kind, reason });
  });
  if (rawOps.length > 160) invalid.push({ index: 161, op: '…', reason: `操作超过 160 项，已截断剩余 ${rawOps.length - 160} 项` });
  if (!ops.length) return { card: null, invalid, bytes: 0 };
  const width = num(raw.width, 400, 200, 1000);
  const height = num(raw.height, 460, 160, 1200);
  const id = String(raw.id || '').trim() || ('scr_' + hashString(JSON.stringify([raw.title, width, height, rawOps])));
  const card = {
    id: id.slice(0, 64),
    title: String(raw.title || '屏幕会话').slice(0, 48),
    width, height,
    background: safeColor(raw.background, '#ffffff'),
    caption: String(raw.caption || '').slice(0, 160),
    ops
  };
  return { card, invalid, bytes: JSON.stringify(card).length };
}

function normalizeCard(raw) {
  return normalizeCardDetailed(raw).card;
}

export function normalizeScreenCard(raw) {
  return normalizeCard(raw);
}

export function analyzeScreenSession(raw) {
  return normalizeCardDetailed(raw);
}

function hashString(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36);
}

function pickBaseStroke(ops) {
  const strokeCount = ops.filter(o => STROKE_OPS.has(o.op)).length;
  return clamp(Math.round(3200 / Math.max(1, strokeCount)), 150, 560);
}

function computeTimeline(ops, opts = {}) {
  const skipCount = opts.skipCount || 0;
  const baseStroke = opts.baseStroke || pickBaseStroke(ops.slice(skipCount));
  let t = 0;
  const tl = ops.map((op, idx) => {
    if (skipCount && idx < skipCount) return { start: 0, dur: 0, end: 0, skip: true };
    let dur;
    if (op.op === 'wait') dur = op.ms;
    else if (op.op === 'print') dur = clamp(Math.round(op.text.length * 26 / (op.speed || 1)) + 140, 180, 3000);
    else if (op.op === 'dot') dur = 220;
    else if (op.op === 'text') dur = 360;
    else dur = op.duration > 0 ? op.duration : baseStroke;
    const item = { start: t, dur, end: t + dur };
    t += dur;
    return item;
  });
  const maxTotal = 12000;
  if (t > maxTotal) {
    const ratio = maxTotal / t;
    let cursor = 0;
    for (const item of tl) {
      if (item.skip) continue;
      item.dur = Math.max(60, Math.round(item.dur * ratio));
      item.start = cursor;
      cursor += item.dur;
      item.end = cursor;
    }
  }
  return tl;
}

function easeInOut(p) {
  return p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
}

function computeLogLines(ops, tl, elapsed) {
  const lines = [];
  let typing = false;
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    if (op.op !== 'print') continue;
    const item = tl[i];
    if (elapsed < item.start) continue;
    const base = { color: op.color || '', align: op.align || 'left' };
    if (elapsed >= item.end) lines.push({ ...base, text: op.text, typing: false });
    else {
      const p = clamp((elapsed - item.start) / Math.max(1, item.dur), 0, 1);
      lines.push({ ...base, text: op.text.slice(0, Math.floor(op.text.length * p)), typing: true });
      typing = true;
    }
  }
  return { lines, typing };
}

function logSignature(lines) {
  return lines.map(l => `${l.color || ''}|${l.align || 'left'}|${l.typing ? 1 : 0}|${l.text}`).join('\u0001');
}

function paintLogLines(logEl, lines) {
  if (!logEl) return false;
  const sig = logSignature(lines);
  if (logEl.dataset.logSig === sig) return false;
  logEl.dataset.logSig = sig;
  const near = logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight < 30;
  if (!lines.length) logEl.innerHTML = '';
  else {
    logEl.innerHTML = lines.map(l => {
      const style = (l.color ? `color:${esc(l.color)};` : '') + `text-align:${esc(l.align || 'left')}`;
      return `<div class="chat-screen-line${l.typing ? ' is-typing' : ''}" style="${style}">${esc(l.text)}${l.typing ? '▍' : ''}</div>`;
    }).join('');
  }
  if (near) logEl.scrollTop = logEl.scrollHeight;
  return true;
}

function finalLogLines(ops, tl) {
  return ops.map((op, i) => op.op === 'print' ? { color: op.color || '', align: op.align || 'left', text: op.text, typing: false, _order: tl[i].start } : null)
    .filter(Boolean)
    .sort((a, b) => a._order - b._order)
    .map(({ _order, ...rest }) => rest);
}

function opSvg(op, index) {
  const common = `data-screen-op="${index}"`;
  const lineAttrs = 'stroke-linecap="round" stroke-linejoin="round"';
  if (op.op === 'path') {
    return `<path ${common} class="screen-el screen-stroke" d="${esc(op.d)}" fill="${op.fill !== 'none' ? esc(op.fill) : 'none'}" stroke="${esc(op.stroke)}" stroke-width="${op.width}" ${lineAttrs}></path>`;
  }
  if (op.op === 'line') {
    return `<line ${common} class="screen-el screen-stroke" x1="${op.x1}" y1="${op.y1}" x2="${op.x2}" y2="${op.y2}" stroke="${esc(op.stroke)}" stroke-width="${op.width}" ${lineAttrs}></line>`;
  }
  if (op.op === 'circle') {
    return `<circle ${common} class="screen-el screen-stroke" cx="${op.cx}" cy="${op.cy}" r="${op.r}" fill="${op.fill !== 'none' ? esc(op.fill) : 'none'}" stroke="${esc(op.stroke)}" stroke-width="${op.width}"></circle>`;
  }
  if (op.op === 'ellipse') {
    return `<ellipse ${common} class="screen-el screen-stroke" cx="${op.cx}" cy="${op.cy}" rx="${op.rx}" ry="${op.ry}" fill="${op.fill !== 'none' ? esc(op.fill) : 'none'}" stroke="${esc(op.stroke)}" stroke-width="${op.width}"></ellipse>`;
  }
  if (op.op === 'rect') {
    return `<rect ${common} class="screen-el screen-stroke" x="${op.x}" y="${op.y}" width="${op.w}" height="${op.h}" rx="${op.rx}" fill="${op.fill !== 'none' ? esc(op.fill) : 'none'}" stroke="${esc(op.stroke)}" stroke-width="${op.width}" ${lineAttrs}></rect>`;
  }
  if (op.op === 'dot') {
    return `<circle ${common} class="screen-el screen-fill" cx="${op.cx}" cy="${op.cy}" r="${op.r}" fill="${esc(op.fill)}"></circle>`;
  }
  if (op.op === 'text') {
    return `<text ${common} class="screen-el screen-text" x="${op.x}" y="${op.y}" font-size="${op.size}" fill="${esc(op.color)}" text-anchor="${esc(op.anchor)}">${esc(op.text)}</text>`;
  }
  return '';
}

function hasDrawingOps(card) {
  return card.ops.some(o => o.op !== 'print' && o.op !== 'wait');
}

function svgMarkup(card, opts = {}) {
  const svgOps = card.ops.map((op, i) => opSvg(op, i)).filter(Boolean).join('\n');
  if (opts.standalone) {
    const scale = clamp(1080 / card.width, 1, 4);
    const w = Math.round(card.width * scale), h = Math.round(card.height * scale);
    return `<svg xmlns="http://www.w3.org/2000/svg" class="chat-screen-svg" width="${w}" height="${h}" viewBox="0 0 ${card.width} ${card.height}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="${esc(card.title)}">` +
      `<style>text{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}</style>` +
      `<rect class="chat-screen-bg" x="0" y="0" width="${card.width}" height="${card.height}" fill="${esc(card.background)}"></rect>${svgOps}</svg>`;
  }
  return `<svg class="chat-screen-svg" viewBox="0 0 ${card.width} ${card.height}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="${esc(card.title)}">` +
    `<rect class="chat-screen-bg" x="0" y="0" width="${card.width}" height="${card.height}" fill="${esc(card.background)}"></rect>${svgOps}</svg>`;
}

export function screenCardMarkup(rawCard) {
  ensureBound();
  const card = normalizeCard(rawCard);
  if (!card) return '';
  const hasPrint = card.ops.some(o => o.op === 'print');
  const hasDrawing = hasDrawingOps(card);
  const json = JSON.stringify(card).replace(/</g, '\\u003c');
  return `<div class="chat-screen-card${hasDrawing ? '' : ' is-print-only'}" data-screen-id="${esc(card.id)}">
    <div class="chat-screen-head">
      <span class="chat-screen-brand"><i class="chat-screen-dot" aria-hidden="true"></i>屏幕会话</span>
      <strong class="chat-screen-title">${esc(card.title)}</strong>
      <span class="chat-screen-state">准备中…</span>
      <span class="chat-screen-tools">
        <button type="button" class="chat-screen-act" data-screen-replay aria-label="重播屏幕会话">重播</button>
        <button type="button" class="chat-screen-act" data-screen-expand aria-label="全屏查看屏幕会话">全屏</button>
      </span>
    </div>
    ${hasDrawing ? `<div class="chat-screen-stage">
      <div class="chat-screen-frame" style="aspect-ratio:${card.width}/${card.height};max-width:calc(360px * ${card.width} / ${card.height})">
        ${svgMarkup(card)}
      </div>
    </div>` : ''}
    <div class="chat-screen-print"${hasPrint ? '' : ' hidden'}>
      <div class="chat-screen-print-head"><span>打印输出</span><i class="chat-screen-print-dot" aria-hidden="true"></i></div>
      <div class="chat-screen-log" role="log" aria-live="polite"></div>
    </div>
    <div class="chat-screen-caption" hidden></div>
    <script type="application/json" class="chat-screen-data">${json}</script>
  </div>`;
}

function readCardData(cardEl) {
  try {
    const raw = cardEl.querySelector('script.chat-screen-data')?.textContent || '';
    return normalizeCard(JSON.parse(raw));
  } catch {
    return null;
  }
}

function ensureSession(card) {
  let sess = sessions.get(card.id);
  if (sess) {
    // 同一屏幕会话被模型分多次调用续画：新操作追加到旧操作后面，只对新增部分播放动画
    if (card.ops.length > sess.data.ops.length) {
      const prevCount = sess.data.ops.length;
      sess.skipCount = prevCount;
      sess.data = card;
      sess.timeline = computeTimeline(card.ops, { baseStroke: sess.baseStroke, skipCount: prevCount });
      sess.startedAt = 1;
      sess.done = false;
      try { sessionStorage.removeItem('pocket.screen.played.' + card.id); } catch { /* ignore */ }
    } else if (card.ops.length === sess.data.ops.length) {
      sess.data = { ...sess.data, ...card, ops: sess.data.ops };
    }
    return sess;
  }
  let played = false;
  try { played = sessionStorage.getItem('pocket.screen.played.' + card.id) === '1'; } catch { /* ignore */ }
  sess = {
    data: card,
    baseStroke: pickBaseStroke(card.ops),
    timeline: computeTimeline(card.ops),
    skipCount: 0,
    startedAt: played ? 1 : 0,
    done: played
  };
  sessions.set(card.id, sess);
  return sess;
}

function phaseLabel(ops, tl, elapsed) {
  let label = '作画中…';
  for (let i = 0; i < ops.length; i++) {
    if (elapsed >= tl[i].start && elapsed < tl[i].end) {
      label = ops[i].op === 'print' ? '输出中…' : '作画中…';
      break;
    }
  }
  return label;
}

function startAnimator(cardEl, sess) {
  if (typeof cardEl._screenStop === 'function') { try { cardEl._screenStop(); } catch { /* ignore */ } }
  const { data } = sess;
  const ops = data.ops;
  const tl = sess.timeline;
  const totalEnd = tl.length ? tl[tl.length - 1].end : 0;
  const els = new Map();
  cardEl.querySelectorAll('[data-screen-op]').forEach(el => els.set(Number(el.dataset.screenOp), el));
  const stateEl = cardEl.querySelector('.chat-screen-state');
  const printPanel = cardEl.querySelector('.chat-screen-print');
  const logEl = cardEl.querySelector('.chat-screen-log');
  const captionEl = cardEl.querySelector('.chat-screen-caption');
  const hasPrint = ops.some(o => o.op === 'print');
  if (printPanel && hasPrint) printPanel.hidden = false;
  if (logEl) { logEl.innerHTML = ''; logEl.dataset.logSig = ''; }
  if (captionEl) { captionEl.hidden = true; captionEl.textContent = ''; }
  cardEl.classList.remove('is-done');

  const lengthCache = new Map();
  const getLen = (el, idx) => {
    if (lengthCache.has(idx)) return lengthCache.get(idx);
    let len = 100;
    try { len = Number(el.getTotalLength?.()) || 100; } catch { len = 100; }
    lengthCache.set(idx, len);
    return len;
  };

  let stopped = false;
  let raf = 0;
  const stop = () => {
    stopped = true;
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
  };
  cardEl._screenStop = stop;

  const paintFinal = () => {
    els.forEach((el, idx) => {
      const op = ops[idx];
      el.style.opacity = '1';
      if (op && STROKE_OPS.has(op.op) && op.stroke && op.stroke !== 'none') el.style.strokeDashoffset = '0';
      if (op && STROKE_OPS.has(op.op) && op.fill && op.fill !== 'none') el.setAttribute('fill-opacity', '1');
    });
    if (logEl && hasPrint) {
      logEl.dataset.logSig = '';
      paintLogLines(logEl, finalLogLines(ops, tl));
    }
    if (stateEl) stateEl.textContent = '已完成';
    cardEl.classList.add('is-done');
    if (captionEl && data.caption) { captionEl.hidden = false; captionEl.textContent = data.caption; }
  };

  const frame = () => {
    if (stopped || !cardEl.isConnected) { stop(); return; }
    const elapsed = performance.now() - sess.startedAt;
    if (elapsed >= totalEnd) {
      paintFinal();
      sess.done = true;
      try { sessionStorage.setItem('pocket.screen.played.' + data.id, '1'); } catch { /* ignore */ }
      stop();
      return;
    }
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i], el = els.get(i), item = tl[i];
      if (!el) continue;
      if (item.skip) {
        el.style.opacity = '1';
        if (STROKE_OPS.has(op.op) && op.stroke && op.stroke !== 'none') el.style.strokeDashoffset = '0';
        if (STROKE_OPS.has(op.op) && op.fill && op.fill !== 'none') el.setAttribute('fill-opacity', '1');
        continue;
      }
      if (elapsed < item.start) {
        el.style.opacity = '0';
        if (STROKE_OPS.has(op.op) && op.stroke && op.stroke !== 'none') el.style.strokeDashoffset = String(getLen(el, i));
        continue;
      }
      const p = item.dur > 0 ? clamp((elapsed - item.start) / item.dur, 0, 1) : 1;
      if (op.op === 'text' || op.op === 'dot') {
        el.style.opacity = String(clamp(p * 1.5, 0, 1));
        continue;
      }
      const e = easeInOut(p);
      const hasStroke = Boolean(op.stroke && op.stroke !== 'none');
      const hasFill = Boolean(op.fill && op.fill !== 'none');
      if (hasStroke) {
        el.style.opacity = p > 0 ? '1' : '0';
        const len = getLen(el, i);
        el.style.strokeDasharray = `${len} ${len}`;
        el.style.strokeDashoffset = String(len * (1 - e));
      }
      if (hasFill) {
        el.setAttribute('fill-opacity', String(e));
        if (!hasStroke) el.style.opacity = p > 0 ? '1' : '0';
      }
      if (!hasStroke && !hasFill) el.style.opacity = String(e);
    }
    if (hasPrint && logEl) {
      paintLogLines(logEl, computeLogLines(ops, tl, elapsed).lines);
    }
    if (stateEl) stateEl.textContent = phaseLabel(ops, tl, elapsed);
    raf = requestAnimationFrame(frame);
  };
  frame();
}

function prefersReducedMotion() {
  try { return window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true; } catch { return false; }
}

function hydrateCard(cardEl) {
  if (!cardEl || cardEl.dataset.screenReady === '1') return;
  const data = readCardData(cardEl);
  if (!data) return;
  cardEl.dataset.screenReady = '1';
  const sess = ensureSession(data);
  const appended = sess.startedAt === 1 && sess.skipCount > 0;
  if (!sess.startedAt || appended) {
    sess.startedAt = prefersReducedMotion() ? performance.now() - 1e6 : performance.now();
  } else if (sess.startedAt === 1) {
    sess.startedAt = performance.now() - 1e6;
  }
  cardEl._screenSession = sess;
  startAnimator(cardEl, sess);
  if (autoOpenArmed.has(sess.data.id)) {
    autoOpenArmed.delete(sess.data.id);
    openFullscreen(cardEl, { live: true, session: sess });
  }
}

function scanScreens(root) {
  if (!root || root.nodeType !== 1) return;
  if (root.matches?.('.chat-screen-card')) hydrateCard(root);
  root.querySelectorAll?.('.chat-screen-card').forEach(hydrateCard);
}

let fsDialog = null;

function svgToPngBlob(svgString, width, height, background) {
  return new Promise((resolve, reject) => {
    const blob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      try {
        const scale = clamp(1080 / Math.max(1, width), 1, 4);
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(width * scale);
        canvas.height = Math.round(height * scale);
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = background || '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        URL.revokeObjectURL(url);
        canvas.toBlob(b => b ? resolve(b) : reject(new Error('图片生成失败')), 'image/png');
      } catch (err) { URL.revokeObjectURL(url); reject(err); }
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('图片渲染失败')); };
    img.src = url;
  });
}

async function saveScreenImage(dialog, data) {
  const statusEl = dialog.querySelector('.screen-fs-head .chat-screen-state');
  const setStatus = text => { if (statusEl) statusEl.textContent = text; };
  const baseName = String(data.title || '屏幕会话').replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 40) || '屏幕会话';
  setStatus('正在保存…');
  try {
    const svgString = svgMarkup(data, { standalone: true });
    if (typeof window !== 'undefined' && window.PhoneAgent?.saveDeliverable) {
      const res = await window.PhoneAgent.saveDeliverable({ filename: `${baseName}.svg`, content: svgString, docType: 'svg', shareAfter: false });
      if (!res?.ok || res.savedToDownloads !== true) throw new Error(res?.error || '文件未写入下载目录');
      setStatus('已保存到下载目录');
      return;
    }
    const blob = await svgToPngBlob(svgString, data.width, data.height, data.background);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `${baseName}.png`; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1600);
    setStatus('已保存图片');
  } catch (err) {
    setStatus('保存失败');
  }
}

function openFullscreen(cardEl, opts = {}) {
  const sess = opts.session || cardEl._screenSession;
  const data = opts.data || sess?.data || readCardData(cardEl);
  if (!data) return;
  if (!fsDialog) {
    fsDialog = document.createElement('dialog');
    fsDialog.className = 'screen-fs-dialog';
    fsDialog.setAttribute('aria-label', '屏幕会话全屏');
    document.body.appendChild(fsDialog);
    fsDialog.addEventListener('close', () => {
      try { fsDialog._fsRoot?._screenStop?.(); } catch { /* ignore */ }
      fsDialog._fsRoot = null;
      fsDialog._live = false;
      fsDialog._liveCardId = '';
    });
    fsDialog.addEventListener('click', async e => {
      if (e.target === fsDialog || e.target.closest?.('[data-screen-fs-close]')) { fsDialog.close(); return; }
      if (e.target.closest?.('[data-screen-fs-replay]')) {
        const root = fsDialog._fsRoot, d = fsDialog._data;
        if (!root || !d) return;
        const fresh = { data: d, timeline: computeTimeline(d.ops), startedAt: performance.now(), done: false };
        fsDialog._fsSess = fresh;
        startAnimator(root, fresh);
        return;
      }
      if (e.target.closest?.('[data-screen-fs-save]')) {
        if (fsDialog._data) saveScreenImage(fsDialog, fsDialog._data);
      }
    });
  }
  const hasPrint = data.ops.some(o => o.op === 'print');
  const hasDrawing = hasDrawingOps(data);
  try { fsDialog._fsRoot?._screenStop?.(); } catch { /* ignore */ }
  fsDialog._data = data;
  const isLive = Boolean(opts.live && opts.session);
  fsDialog._live = isLive;
  fsDialog._liveCardId = isLive ? data.id : '';
  fsDialog.innerHTML = `<div class="screen-fs-card${hasDrawing ? '' : ' is-print-only'}${isLive ? ' is-live' : ''}">
    <div class="screen-fs-head">
      <span class="chat-screen-brand"><i class="chat-screen-dot" aria-hidden="true"></i>屏幕会话</span>
      <strong>${esc(data.title)}</strong>
      <span class="chat-screen-state">${isLive ? '准备作画…' : '已完成'}</span>
      <span class="screen-fs-actions">
        <button type="button" class="chat-screen-act" data-screen-fs-replay>重播</button>
        ${hasDrawing ? '<button type="button" class="chat-screen-act" data-screen-fs-save>保存图片</button>' : ''}
        <button type="button" class="chat-screen-act" data-screen-fs-close>${isLive ? '返回对话' : '关闭'}</button>
      </span>
    </div>
    <div class="screen-fs-body">
      ${hasDrawing ? `<div class="screen-fs-stage"><div class="chat-screen-frame" style="aspect-ratio:${data.width}/${data.height};max-width:calc(68dvh * ${data.width} / ${data.height})">${svgMarkup(data)}</div></div>` : ''}
      ${hasPrint ? '<div class="chat-screen-print"><div class="chat-screen-print-head"><span>打印输出</span><i class="chat-screen-print-dot" aria-hidden="true"></i></div><div class="chat-screen-log" role="log" aria-live="polite"></div></div>' : ''}
      ${data.caption ? '<div class="chat-screen-caption"></div>' : ''}
    </div>
  </div>`;
  const root = fsDialog.querySelector('.screen-fs-card');
  fsDialog._fsRoot = root;
  const fsSess = opts.session || { data, timeline: computeTimeline(data.ops), startedAt: performance.now() - 1e6, done: true };
  fsDialog._fsSess = fsSess;
  startAnimator(root, fsSess);
  if (!fsDialog.open) {
    if (typeof fsDialog.showModal === 'function') fsDialog.showModal();
    else fsDialog.setAttribute('open', '');
  }
}

function onClick(e) {
  const replay = e.target?.closest?.('[data-screen-replay]');
  if (replay) {
    const cardEl = replay.closest('.chat-screen-card');
    const sess = cardEl?._screenSession;
    if (cardEl && sess) {
      sess.startedAt = performance.now();
      sess.done = false;
      try { sessionStorage.removeItem('pocket.screen.played.' + sess.data.id); } catch { /* ignore */ }
      startAnimator(cardEl, sess);
    }
    return;
  }
  const expand = e.target?.closest?.('[data-screen-expand]');
  if (expand) {
    const cardEl = expand.closest('.chat-screen-card');
    if (cardEl) openFullscreen(cardEl);
  }
}

function ensureBound() {
  if (bound || typeof document === 'undefined') return;
  bound = true;
  document.addEventListener('click', onClick);
  const attach = () => {
    if (!document.body) return;
    observer = new MutationObserver(muts => {
      for (const m of muts) for (const node of m.addedNodes) {
        if (node.nodeType === 1) scanScreens(node);
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    scanScreens(document.body);
  };
  if (document.body) attach();
  else document.addEventListener('DOMContentLoaded', attach, { once: true });
}

/** 供测试 / 外部在需要时主动挂载 */
export function bindScreenSessions(root) {
  ensureBound();
  if (root) scanScreens(root);
}
