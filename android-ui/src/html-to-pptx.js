// HTML → PPTX：把「网页版幻灯片」HTML（每页一个 section.slide）提取成真正可编辑的 .pptx。
//
// 处理流程：
//   1. DOMParser 解析 HTML，按 section.slide / .slide / [data-slide] / section 找每一页（找不到就整页当一张）；
//   2. 每页抽取 eyebrow（编号/小标）、标题、导语、要点（b+span 卡片合并成「标题：说明」）、图注；
//   3. 每页最大的 SVG 光栅化成 PNG（把页面 <style> 一并注入，避免外部 CSS 样式丢失）；
//   4. 用 pptxgenjs（懒加载）排版成 16:9 深/浅色幻灯片：背景色、标题、要点、图片、页码。
//   5. 输出 base64，由调用方写入文件。
//
// 说明：pptxgenjs 只在真正转换时才 import，不增加主包体积与启动耗时。

import { rasterizeSvg, recordSvgGif, bakeSmil } from './svg-render.js';
import { downloadAuthedImageDataUrl } from './net-bridge.js';

const PREVIEW_W = 10;
const PREVIEW_H = 5.625;

function cleanText(s) {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

function isDecorative(t) {
  return !t || /^[\s\d+\-–—/·.%:：|→←↑↓•●○]+$/.test(t);
}

function hex6(v) {
  let h = String(v || '').trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(h)) h = h.split('').map(c => c + c).join('');
  if (!/^[0-9a-fA-F]{6}$/.test(h)) return '';
  return h.toUpperCase();
}

function luminance(hex) {
  const h = hex6(hex);
  if (!h) return 0;
  const r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

function pickSlideEls(doc) {
  const selectors = ['section.slide', '.slide', '[data-slide]', 'main > section', 'section', '.page', 'article'];
  for (const sel of selectors) {
    let els = [];
    try { els = [...doc.querySelectorAll(sel)]; } catch { continue; }
    els = els.filter(el => !el.closest('svg'));
    if (!els.length) continue;
    // 过滤掉把其它幻灯片包在里面的外层容器（例如 <section> 包着多个 section.slide）
    const inner = els.filter(el => els.some(other => other !== el && el.contains(other)));
    const picked = els.filter(el => !inner.includes(el));
    if (picked.length) return picked;
  }
  return doc.body ? [doc.body] : [];
}

function extractSlide(el) {
  const used = new Set();
  const isUi = (n) => Boolean(n.closest('.dot-nav,.dots,.nav,.pager,.pagination,.progress,.controls,.indicator,[class*=dotnav],[class*=pager],[class*=indicator]'));
  const clean = (n) => {
    if (!n || isUi(n) || n.closest('svg,script,style')) return null;
    const t = cleanText(n.textContent);
    if (!t) return null;
    return t;
  };
  const byClass = (names) => {
    for (const n of el.querySelectorAll(names)) {
      if (n.closest('svg,script,style') || isUi(n)) continue;
      return n;
    }
    return null;
  };

  // 标题
  let titleEl = el.querySelector('h1') || el.querySelector('h2') || el.querySelector('h3');
  if (titleEl && isUi(titleEl)) titleEl = null;
  let title = clean(titleEl);
  if (titleEl) used.add(titleEl);

  // eyebrow / kicker
  let kickerEl = byClass('.eyebrow,.kicker,.overline,.slide-no,[class*=eyebrow],[class*=kicker],[class*=overline]');
  let kicker = kickerEl ? clean(kickerEl) : '';
  if (kickerEl) used.add(kickerEl);
  if (!kicker) {
    // 文本形如「01 / 封面」的第一段
    for (const p of el.querySelectorAll('p,div,span,small')) {
      if (p.closest('svg,script,style') || isUi(p)) continue;
      if (p.querySelector('p,div,span,small,h1,h2,h3')) continue;
      const t = clean(p);
      if (t && t.length <= 20 && /^\d{1,2}\s*\/\s*\S+/.test(t)) { kicker = t; used.add(p); break; }
    }
  }

  // 导语
  let ledeEl = byClass('.lede,.lead,.subtitle,[class*=lede],[class*=lead],[class*=subtitle]');
  let lede = ledeEl ? clean(ledeEl) : '';
  if (ledeEl) used.add(ledeEl);
  if (!lede) {
    for (const p of el.querySelectorAll('p')) {
      if (used.has(p) || isUi(p)) continue;
      const cls = String(p.className || '');
      if (/cap|caption|note|foot/i.test(cls)) continue;
      const t = clean(p);
      if (t && t !== kicker && t !== title && t.length >= 8) { lede = t; used.add(p); break; }
    }
  }

  // 图注
  const capEl = byClass('.cap,.caption,.footnote,[class*=caption],[class*=footnote]');
  let caption = capEl ? clean(capEl) : '';
  if (capEl) used.add(capEl);

  // 要点：按叶子文本块顺序收集，b/strong 后紧跟 span/small 合并为「前缀：说明」
  const leafSel = 'b,strong,span,small,em,li,p,h4,h5,h6,dt,dd,td,th,figcaption,label';
  const leaves = [...el.querySelectorAll(leafSel)].filter(n => {
    if (n.closest('svg,script,style') || isUi(n)) return false;
    if (n.querySelector(leafSel)) return false;
    for (const u of used) if (u === n || u.contains(n) || n.contains(u)) return false;
    return true;
  });
  const bullets = [];
  const seen = new Set();
  const pushBullet = (head, body) => {
    const h = cleanText(head).replace(/[：:]\s*$/, '');
    const b = cleanText(body);
    const text = h && b ? `${h}：${b}` : (h || b);
    if (isDecorative(text) || text.length < 2) return;
    const key = text.slice(0, 40);
    if (seen.has(key)) return;
    seen.add(key);
    bullets.push({ head: h && b ? h : '', body: h && b ? b : text, raw: text });
  };
  for (let i = 0; i < leaves.length; i++) {
    const n = leaves[i];
    const tag = n.tagName.toLowerCase();
    const t = clean(n);
    if (!t || isDecorative(t)) continue;
    const isHead = tag === 'b' || tag === 'strong';
    const isDesc = tag === 'span' || tag === 'small' || tag === 'em';
    if (isHead) {
      const next = leaves[i + 1];
      const nextTag = next ? next.tagName.toLowerCase() : '';
      if (next && (nextTag === 'span' || nextTag === 'small') && !isDecorative(clean(next))) {
        pushBullet(t, clean(next));
        i++;
        continue;
      }
      pushBullet('', t);
      continue;
    }
    if (isDesc) { pushBullet('', t); continue; }
    pushBullet('', t);
  }

  // 最大 SVG（按 viewBox 面积/元素数）
  let svgEl = null;
  let bestScore = 0;
  for (const s of el.querySelectorAll('svg')) {
    if (s.parentElement && s.parentElement.closest('svg')) continue;
    const vb = String(s.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
    const area = vb.length === 4 && vb[2] > 0 && vb[3] > 0 ? vb[2] * vb[3] : 0;
    const score = area + s.querySelectorAll('*').length * 300;
    if (score > bestScore) { bestScore = score; svgEl = s; }
  }
  // 太小的装饰性 svg（没有 viewBox 且元素很少）不算主图
  if (svgEl && svgEl.querySelectorAll('*').length < 6) svgEl = null;

  return { kicker: kicker || '', title: title || '', lede: lede || '', caption: caption || '', bullets: bullets.slice(0, 8), svgEl };
}

function detectTheme(css, doc) {
  let bg = '0B1220';
  let ink = 'EAF1FF';
  let muted = '93A4C4';
  let dim = '5F7397';
  let brand = '3EA6FF';
  let dark = true;

  const varOf = (name) => {
    const m = new RegExp(`--${name}\\s*:\\s*(#[0-9a-fA-F]{3,6})`).exec(css);
    return m ? hex6(m[1]) : '';
  };
  // body / .slide 背景：优先取径向/线性渐变里居中的色标，否则取首个背景色
  const bgRule = /(?:body|\.slide|\.deck)\s*\{[^}]*?background(?:-color)?\s*:\s*([^;}]+)/i.exec(css);
  if (bgRule) {
    const stops = [...bgRule[1].matchAll(/(#[0-9a-fA-F]{3,6})\s+(\d+)%/g)].map(m => ({ hex: hex6(m[1]), pos: Number(m[2]) }));
    if (stops.length) {
      stops.sort((a, b) => Math.abs(a.pos - 50) - Math.abs(b.pos - 50));
      bg = stops[0].hex || bg;
    } else {
      const single = /(#[0-9a-fA-F]{3,6})/.exec(bgRule[1]);
      if (single) bg = hex6(single[1]) || bg;
    }
  }
  dark = luminance(bg) < 0.55;
  if (!dark) { ink = '0F172A'; muted = '475569'; dim = '64748B'; brand = '2563EB'; }
  ink = varOf('ink') || ink;
  muted = varOf('muted') || varOf('sub') || muted;
  dim = varOf('dim') || dim;
  brand = varOf('brand') || varOf('accent') || varOf('primary') || brand;
  // 若 ink 与 bg 亮度太接近（主题没定义变量但底色特别），强制反色
  if (Math.abs(luminance(ink) - luminance(bg)) < 0.35) ink = dark ? 'F1F5F9' : '0F172A';
  return { bg, ink, muted, dim, brand, dark };
}

function titleSize(title) {
  const n = String(title || '').length;
  if (n <= 10) return 26;
  if (n <= 16) return 22;
  if (n <= 24) return 19;
  return 17;
}

/**
 * 把 HTML 转成 PPTX。
 * @param {string} html HTML 文本
 * @param {{ title?: string }} [opts]
 * @returns {Promise<{ ok: boolean, base64: string, slideCount: number, slides: Array<{title:string, bullets:number, hasImage:boolean}>, title: string }>}
 */
async function convertHtmlToPptxLegacy(html, opts = {}) {
  const src = String(html || '');
  if (!src.trim()) throw new Error('HTML 内容为空');
  const doc = new DOMParser().parseFromString(src, 'text/html');
  const css = [...doc.querySelectorAll('style')].map(s => s.textContent || '').join('\n');
  const theme = detectTheme(css, doc);
  const els = pickSlideEls(doc);
  if (!els.length) throw new Error('HTML 里没有可转换的幻灯片内容');

  const pages = [];
  const wantAnim = opts.animate !== false;
  // GIF 会撑大 pptx（原生写入上限 8MB），总 GIF 预算 4.5MB；超预算的页退回静帧 PNG
  const MAX_GIF_TOTAL = Number(opts.maxGifBytes) > 0 ? Number(opts.maxGifBytes) : 4.5 * 1024 * 1024;
  let gifTotal = 0;
  for (const el of els) {
    const info = extractSlide(el);
    let image = null;
    if (info.svgEl) {
      try {
        const hasAnim = wantAnim && gifTotal < MAX_GIF_TOTAL && Boolean(info.svgEl.querySelector('animate, animateTransform, animateMotion'));
        if (hasAnim) {
          const g = await recordSvgGif(info.svgEl, css, theme, {
            maxW: opts.gifWidth || 640, fps: opts.fps || 8, durCap: opts.gifDuration || 3.2, colors: opts.colors || 128
          });
          if (g) { image = { dataUrl: g.dataUrl, w: g.w, h: g.h, gif: true, frames: g.frames }; gifTotal += g.bytes; }
        }
        if (!image) {
          const png = await rasterizeSvg(info.svgEl, css);
          image = { dataUrl: png.dataUrl, w: png.w, h: png.h, gif: false };
        }
      } catch { image = null; }
    }
    delete info.svgEl;
    if (!info.title && !info.lede && !info.bullets.length && !info.caption && !image) continue;
    pages.push({ ...info, image });
  }
  if (!pages.length) throw new Error('没有可提取的文字或图形');

  const PptxGenJS = (await import('pptxgenjs')).default;
  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_16x9';
  pptx.author = '口袋妖怪';
  pptx.company = '口袋妖怪';
  pptx.title = opts.title || doc.title || 'HTML 转 PPTX';

  const W = PREVIEW_W, H = PREVIEW_H;
  const M = 0.55;
  const innerW = W - M * 2;

  pages.forEach((p, idx) => {
    const slide = pptx.addSlide();
    slide.background = { color: theme.bg };
    let y = 0.32;

    if (p.kicker) {
      slide.addText(p.kicker, { x: M, y, w: innerW, h: 0.3, fontSize: 10.5, bold: true, color: theme.brand, charSpacing: 1, margin: 0, valign: 'middle', fontFace: 'Microsoft YaHei' });
      y += 0.34;
    }
    if (p.title) {
      slide.addText(p.title, { x: M, y, w: innerW, h: 0.82, fontSize: titleSize(p.title), bold: true, color: theme.ink, margin: 0, valign: 'middle', fit: 'shrink', fontFace: 'Microsoft YaHei' });
      y += 0.88;
    }
    if (p.lede) {
      slide.addText(p.lede, { x: M, y, w: innerW, h: 0.5, fontSize: 11.5, color: theme.muted, margin: 0, valign: 'top', fit: 'shrink', fontFace: 'Microsoft YaHei' });
      y += 0.56;
    } else {
      y += 0.06;
    }

    const hasBullets = p.bullets.length > 0;
    const hasCaption = Boolean(p.caption);
    const bulletAreaH = !hasBullets ? 0 : (p.bullets.length > 2 ? 1.12 : 0.56);
    const bottomLimit = H - 0.42 - bulletAreaH - (hasCaption ? 0.24 : 0);
    const imageTop = y;
    const imageBottom = hasBullets ? bottomLimit : (hasCaption ? H - 0.62 : H - 0.28);
    if (p.image && imageBottom - imageTop > 0.8) {
      const boxH = imageBottom - imageTop;
      slide.addImage({
        data: p.image.dataUrl,
        x: M, y: imageTop, w: innerW, h: boxH,
        sizing: { type: 'contain', w: innerW, h: boxH }
      });
    }

    if (hasBullets) {
      const startY = imageBottom + 0.08;
      if (p.bullets.length > 2) {
        const perCol = Math.ceil(p.bullets.length / 2);
        const colW = (innerW - 0.25) / 2;
        p.bullets.forEach((b, i) => {
          const col = i < perCol ? 0 : 1;
          const row = i < perCol ? i : i - perCol;
          const runs = b.head
            ? [{ text: `${b.head}：`, options: { bold: true, color: theme.ink } }, { text: b.body, options: { color: theme.muted } }]
            : [{ text: b.raw, options: { color: theme.muted } }];
          slide.addText(runs, {
            x: M + col * (colW + 0.25), y: startY + row * 0.34, w: colW, h: 0.32,
            fontSize: 9.5, margin: 0, valign: 'middle', fit: 'shrink', fontFace: 'Microsoft YaHei'
          });
        });
      } else {
        p.bullets.forEach((b, i) => {
          const runs = b.head
            ? [{ text: `${b.head}：`, options: { bold: true, color: theme.ink } }, { text: b.body, options: { color: theme.muted } }]
            : [{ text: b.raw, options: { color: theme.muted } }];
          slide.addText(runs, {
            x: M, y: startY + i * 0.3, w: innerW, h: 0.28,
            fontSize: 10, margin: 0, valign: 'middle', fit: 'shrink', fontFace: 'Microsoft YaHei'
          });
        });
      }
    }

    if (hasCaption) {
      slide.addText(p.caption, {
        x: M, y: H - 0.56, w: innerW - 0.55, h: 0.24, fontSize: 9, color: theme.dim,
        margin: 0, valign: 'middle', fit: 'shrink', fontFace: 'Microsoft YaHei'
      });
    }
    slide.addText(`${idx + 1} / ${pages.length}`, {
      x: W - 1.0, y: H - 0.3, w: 0.55, h: 0.2, fontSize: 8.5, color: theme.dim,
      align: 'right', margin: 0, valign: 'middle', fontFace: 'Microsoft YaHei'
    });
  });

  const base64 = await pptx.write({ outputType: 'base64' });
  return {
    ok: true,
    base64: String(base64 || '').replace(/^data:[^,]*,/, ''),
    slideCount: pages.length,
    title: opts.title || doc.title || '',
    slides: pages.map(p => ({ title: p.title || p.kicker || '', bullets: p.bullets.length, hasImage: Boolean(p.image), animated: Boolean(p.image?.gif), frames: p.image?.frames || 0 })),
    animatedCount: pages.filter(p => p.image?.gif).length
  };
}

// ===== v2：离屏渲染 + 逐元素几何转换（高保真）=====
// 旧版只抽「标题/要点/最大 SVG」再套通用模板，卡片、渐变、KPI、多列等版式全丢——PPT 和 HTML 预览长得不一样。
// v2 把 HTML 放进离屏 iframe（1280×720）真实布局，再按每个元素的 DOM 矩形与 computed style 映射成
// PPT 的形状/文本/图片：背景色、圆角、边框、字号字色对齐、图片与 SVG 光栅，尽量做到「转完就是预览的样子」。

const V2_W = 1280;
const V2_H = 720;

function rgbaParse(cs) {
  // 'rgba(11, 18, 32, 0.35)' / '#0B1220' / 'rgb(11,18,32)'
  const s = String(cs || '').trim().toLowerCase();
  let m = /^rgba?\(([^)]+)\)$/.exec(s);
  if (m) {
    const parts = m[1].split(',').map(x => parseFloat(x.trim()));
    if (parts.length >= 3 && parts.every(n => Number.isFinite(n))) {
      const hex = [parts[0], parts[1], parts[2]].map(n => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')).join('').toUpperCase();
      return { hex, alpha: parts.length > 3 ? parts[3] : 1 };
    }
    return null;
  }
  const hex = hex6(s);
  return hex ? { hex, alpha: 1 } : null;
}

function gradientMid(bgImage) {
  // 从 linear/radial-gradient 里取最靠近 50% 的色标作为近似主色
  const s = String(bgImage || '');
  if (!/gradient/i.test(s)) return '';
  const stops = [...s.matchAll(/(#[0-9a-fA-F]{3,6}|rgba?\([^)]+\))\s+(\d+(?:\.\d+)?)%/g)]
    .map(m => ({ hex: (rgbaParse(m[1]) || {}).hex || '', pos: Number(m[2]) }))
    .filter(x => x.hex);
  if (!stops.length) {
    const any = /(#[0-9a-fA-F]{6})/i.exec(s);
    return any ? hex6(any[1]) : '';
  }
  stops.sort((a, b) => Math.abs(a.pos - 50) - Math.abs(b.pos - 50));
  return stops[0].hex;
}

function firstUrl(bgImage) {
  const m = /url\(["']?(https?:\/\/[^"')]+)["']?\)/i.exec(String(bgImage || ''));
  return m ? m[1] : '';
}

function isHidden(cs) {
  return cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') === 0;
}

function isUiEl(el) {
  return Boolean(el.closest('.dot-nav,.dots,.nav,.pager,.pagination,.progress,.controls,.indicator,[class*=dotnav],[class*=pager],[class*=indicator],[class*=scrollbar]'));
}

function directText(el) {
  let out = '';
  for (const n of el.childNodes) {
    if (n.nodeType === 3) out += n.nodeValue || '';
    else if (n.nodeType === 1 && n.tagName === 'BR') out += '\n';
  }
  return out;
}

async function convertHtmlToPptxV2(html, opts = {}) {
  const src = String(html || '');
  if (!src.trim() || typeof document === 'undefined' || typeof DOMParser === 'undefined') return null;
  // 脚本会切换/隐藏页面，去掉后才能把每一页都量出来
  const staticHtml = src.replace(/<script[\s\S]*?<\/script>/gi, '');
  const iframe = document.createElement('iframe');
  iframe.setAttribute('sandbox', 'allow-same-origin');
  iframe.style.cssText = `position:fixed;left:0;top:0;width:${V2_W}px;height:${V2_H}px;border:0;visibility:hidden;pointer-events:none;`;
  document.body.appendChild(iframe);
  try {
    const loaded = new Promise((resolve) => {
      iframe.addEventListener('load', resolve, { once: true });
      setTimeout(resolve, 4000);
    });
    iframe.srcdoc = staticHtml;
    await loaded;
    const win = iframe.contentWindow, doc = iframe.contentDocument;
    if (!win || !doc || !doc.body) return null;
    try { await Promise.race([win.document.fonts?.ready, new Promise(r => setTimeout(r, 1500))]); } catch { /* ignore */ }
    try { await Promise.allSettled([...doc.images].map(i => i.decode ? i.decode().catch(() => {}) : Promise.resolve())); } catch { /* ignore */ }
    await new Promise(r => setTimeout(r, 260));

    const els = pickSlideEls(doc);
    if (!els.length) return null;
    const wantAnim = opts.animate !== false;
    // GIF 会撑大 pptx（原生写入上限 8MB），总 GIF 预算 4.5MB
    const MAX_GIF_TOTAL = Number(opts.maxGifBytes) > 0 ? Number(opts.maxGifBytes) : 4.5 * 1024 * 1024;
    let gifTotal = 0;
    const slides = els.filter(el => { const r = el.getBoundingClientRect(); return r.width > 120 && r.height > 60; });
    if (!slides.length) return null;

    // 预下载远程图片（HTML 预览里的配图 / 背景图）
    const urlCache = new Map();
    const remoteUrls = new Set();
    for (const el of slides) {
      for (const img of el.querySelectorAll('img')) {
        const u = img.getAttribute('src') || '';
        if (/^https?:\/\//i.test(u) && !urlCache.has(u) && remoteUrls.size < 14) remoteUrls.add(u);
      }
    }
    for (const u of remoteUrls) {
      try {
        const dl = await downloadAuthedImageDataUrl({ url: u, timeoutMs: 30000 });
        if (dl?.ok && dl.dataUrl) urlCache.set(u, dl.dataUrl);
      } catch { urlCache.set(u, ''); }
    }

    const pages = [];
    for (const el of slides) {
      const rect = el.getBoundingClientRect();
      const k = PREVIEW_W / rect.width; // px → inch
      const cssAll = [...doc.querySelectorAll('style')].map(s => s.textContent || '').join('\n');
      const csOf = (n) => win.getComputedStyle(n);
      const rel = (r) => ({ x: Math.max(0, (r.left - rect.left) * k), y: Math.max(0, (r.top - rect.top) * k), w: r.width * k, h: r.height * k });
      const nodes = [];
      let imageCount = 0;

      // 页面背景：slide 元素自身的背景色/渐变/背景图
      const elCs = csOf(el);
      let slideBg = rgbaParse(elCs.backgroundColor);
      if (!slideBg || slideBg.alpha < 0.05) {
        const g = gradientMid(elCs.backgroundImage);
        slideBg = g ? { hex: g, alpha: 1 } : rgbaParse(csOf(doc.body).backgroundColor);
      }
      const bgUrl = firstUrl(elCs.backgroundImage);
      if (bgUrl && urlCache.get(bgUrl)) {
        nodes.push({ type: 'image', rect: { x: 0, y: 0, w: PREVIEW_W, h: PREVIEW_H }, dataUrl: urlCache.get(bgUrl), cover: true });
        slideBg = null;
      }

      const pushShape = (r2, cs, radiusPx) => {
        const rr = rel(r2);
        if (rr.w < 0.06 || rr.h < 0.06) return;
        let fill = null;
        const bgc = rgbaParse(cs.backgroundColor);
        const grad = gradientMid(cs.backgroundImage);
        if (grad) fill = { hex: grad, transparency: 0 };
        else if (bgc && bgc.alpha > 0.04) fill = { hex: bgc.hex, transparency: Math.round((1 - bgc.alpha) * 100) };
        let line = null;
        const bw = parseFloat(cs.borderTopWidth) || 0;
        if (cs.borderTopStyle !== 'none' && bw > 0) {
          const bc = rgbaParse(cs.borderTopColor);
          line = { hex: bc?.hex || '94A3B8', pt: Math.max(0.75, bw * k * 72) };
        }
        if (!fill && !line) return;
        const radiusIn = Math.max(0, Math.min(rr.h / 2, rr.w / 2, (radiusPx || 0) * k));
        nodes.push({ type: 'shape', rect: rr, fill, line, radius: radiusIn });
      };

      const pushText = (el2, r2, cs, text) => {
        const rr = rel(r2);
        if (rr.w < 0.15 || rr.h < 0.1) return;
        const c = rgbaParse(cs.color);
        const fs = Math.max(7, Math.round(parseFloat(cs.fontSize) * k * 72 * 10) / 10);
        const lhRaw = parseFloat(cs.lineHeight);
        const lh = Number.isFinite(lhRaw) && parseFloat(cs.fontSize) > 0 ? Math.max(0.9, Math.min(2.2, lhRaw / parseFloat(cs.fontSize))) : 1.15;
        nodes.push({
          type: 'text', rect: rr, text,
          fontSize: fs, bold: parseInt(cs.fontWeight || '400') >= 600, italic: cs.fontStyle === 'italic',
          color: c?.hex || (1 ? '111827' : ''), align: cs.textAlign === 'center' ? 'center' : cs.textAlign === 'right' ? 'right' : 'left',
          lh
        });
      };

      const hasDecoratedDescendant = (el2) => {
        const list = el2.querySelectorAll('*');
        for (let i = 0; i < Math.min(list.length, 60); i++) {
          const n = list[i];
          if (n.tagName === 'IMG' || n.tagName === 'SVG') return true;
          const cs = csOf(n);
          if (cs.display === 'none' || cs.visibility === 'hidden') continue;
          const bgc = rgbaParse(cs.backgroundColor);
          if (bgc && bgc.alpha > 0.04) return true;
          if (/gradient/i.test(cs.backgroundImage)) return true;
          if (cs.borderTopStyle !== 'none' && (parseFloat(cs.borderTopWidth) || 0) > 0) return true;
        }
        return false;
      };

      const visit = (el2, clipTop, clipBottom) => {
        if (nodes.length > 220) return;
        if (el2.closest('script,style')) return;
        if (isUiEl(el2)) return;
        const cs = csOf(el2);
        if (isHidden(cs)) return;
        if (cs.position === 'fixed') return;
        const r2 = el2.getBoundingClientRect();
        if (r2.width < 3 || r2.height < 3) return;
        if (r2.bottom <= clipTop + 2 || r2.top >= clipBottom - 2) return;
        if (r2.top < clipTop - 4 || r2.bottom > clipBottom + 4) {
          // 超出页面的元素（比如另一页溢进来的）整体跳过
          return;
        }

        const tag = el2.tagName;
        if (tag === 'IMG') {
          const src = el2.getAttribute('src') || '';
          let dataUrl = '';
          if (/^data:image\//i.test(src)) dataUrl = src;
          else if (urlCache.has(src)) dataUrl = urlCache.get(src);
          else if (/^https?:\/\//i.test(src)) {
            urlCache.set(src, '');
            downloadAuthedImageDataUrl({ url: src, timeoutMs: 30000 }).then(dl => {
              if (dl?.ok && dl.dataUrl) urlCache.set(src, dl.dataUrl);
            }).catch(() => {});
          }
          const rr = rel(r2);
          if (dataUrl && rr.w > 0.15 && rr.h > 0.15) {
            nodes.push({ type: 'image', rect: rr, dataUrl, cover: cs.objectFit === 'cover' });
            imageCount++;
          }
          return;
        }
        if (tag === 'svg') {
          return; // svg 单独异步光栅化（见下）
        }

        // 形状（背景 / 边框 / 渐变）
        const radiusPx = parseFloat(cs.borderTopLeftRadius) || 0;
        pushShape(r2, cs, radiusPx);

        // 文本叶子：没有块级/装饰后代时用 innerText 整块输出，保留换行
        const kids = [...el2.children].filter(c => c.tagName !== 'BR' && c.tagName !== 'SVG' && !c.closest('svg'));
        const allInline = kids.length === 0 || kids.every(c => { const ccs = csOf(c); return ccs.display.startsWith('inline') || ccs.display === 'inline-block'; });
        if (!hasDecoratedDescendant(el2) && allInline && !el2.querySelector('img,svg')) {
          const text = String(el2.innerText || '').replace(/\u00a0/g, ' ').trim();
          if (text) { pushText(el2, r2, cs, text); return; }
        }
        // 直接文本节点（块级容器里散落的文字）
        const dt = directText(el2).replace(/\u00a0/g, ' ').trim();
        if (dt && dt.length > 1) {
          const pr = { left: r2.left + (parseFloat(cs.paddingLeft) || 0), top: r2.top + (parseFloat(cs.paddingTop) || 0), width: Math.max(10, r2.width - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0)), height: Math.max(10, r2.height - (parseFloat(cs.paddingTop) || 0) - (parseFloat(cs.paddingBottom) || 0)) };
          pushText(el2, pr, cs, dt);
        }
        for (const c of kids) visit(c, clipTop, clipBottom);
      };

      visit(el, rect.top, rect.bottom);

      // 收集 svg 并光栅化（含动画的仍走 GIF 预算逻辑）
      const svgs = [...el.querySelectorAll('svg')].filter(s => !s.closest('svg') && s.getBoundingClientRect().width > 6);
      for (const s of svgs) {
        try {
          const r2 = s.getBoundingClientRect();
          const rr = rel(r2);
          if (rr.w < 0.15 || rr.h < 0.15) continue;
          const hasAnim = wantAnim !== false && /<animate|animateTransform|animateMotion/i.test(s.outerHTML);
          let image = null;
          if (hasAnim && gifTotal < MAX_GIF_TOTAL) {
            const g = await recordSvgGif(s, cssAll, { bg: slideBg?.hex || '0B1220' }, { maxW: 640, fps: 8, durCap: 3.2, colors: 128 });
            if (g) { image = { dataUrl: g.dataUrl, gif: true }; gifTotal += g.bytes; }
          }
          if (!image) {
            const png = await rasterizeSvg(s, cssAll);
            if (png?.dataUrl) image = { dataUrl: png.dataUrl };
          }
          if (image) {
            nodes.push({ type: 'image', rect: rr, dataUrl: image.dataUrl, contain: true });
            imageCount++;
          }
        } catch { /* ignore */ }
      }

      // 标题猜测：字号最大的文本
      let titleGuess = '';
      let bestFs = 0;
      for (const n of nodes) if (n.type === 'text' && n.fontSize > bestFs) { bestFs = n.fontSize; titleGuess = n.text.slice(0, 40); }
      pages.push({ nodes, titleGuess, imageCount });
    }

    if (!pages.length) return null;

    // ===== 组装 PPTX =====
    const PptxGenJS = (await import('pptxgenjs')).default;
    const pptx = new PptxGenJS();
    pptx.layout = 'LAYOUT_16x9';
    pptx.author = '口袋妖怪';
    pptx.company = '口袋妖怪';
    pptx.title = opts.title || 'HTML 转 PPTX';
    const W = PREVIEW_W, H = PREVIEW_H;
    pages.forEach((p, idx) => {
      const slide = pptx.addSlide();
      // 背景：页面背景色
      // （背景图/渐变已作为最底层 image/shape 出现在 nodes 里）
      for (const n of p.nodes) {
        const r = n.rect;
        const cl = { x: Math.min(Math.max(0, r.x), W), y: Math.min(Math.max(0, r.y), H), w: Math.min(r.w, W), h: Math.min(r.h, H) };
        if (n.type === 'shape') {
          const shapeOpts = { x: cl.x, y: cl.y, w: cl.w, h: cl.h, line: n.line || { type: 'none' } };
          if (n.fill) shapeOpts.fill = { color: n.fill.hex, transparency: Math.max(0, Math.min(100, n.fill.transparency || 0)) };
          if (n.radius > 0.005) { shapeOpts.rectRadius = n.radius; slide.addShape('roundRect', shapeOpts); }
          else slide.addShape('rect', shapeOpts);
        } else if (n.type === 'image' && n.dataUrl) {
          slide.addImage({
            data: n.dataUrl, x: cl.x, y: cl.y, w: cl.w, h: cl.h,
            sizing: { type: n.cover ? 'cover' : 'contain', w: cl.w, h: cl.h }
          });
        } else if (n.type === 'text' && n.text) {
          slide.addText(n.text, {
            x: cl.x, y: cl.y, w: Math.max(0.2, cl.w), h: Math.max(0.12, cl.h),
            fontSize: Math.min(40, n.fontSize), bold: n.bold, italic: n.italic,
            color: n.color, align: n.align, valign: 'top', margin: 0,
            lineSpacingMultiple: n.lh, fit: 'shrink', fontFace: 'Microsoft YaHei', wrap: true
          });
        }
      }
      slide.addText(`${idx + 1} / ${pages.length}`, {
        x: W - 1.0, y: H - 0.3, w: 0.55, h: 0.2, fontSize: 8.5,
        color: 'FFFFFF', transparency: 60, align: 'right', margin: 0, valign: 'middle', fontFace: 'Microsoft YaHei'
      });
    });

    const base64 = await pptx.write({ outputType: 'base64' });
    return {
      ok: true,
      base64: String(base64 || '').replace(/^data:[^,]*,/, ''),
      slideCount: pages.length,
      title: opts.title || '',
      slides: pages.map(p => ({ title: p.titleGuess || '', bullets: p.nodes.filter(n => n.type === 'text').length, hasImage: p.nodes.some(n => n.type === 'image') })),
      animatedCount: 0
    };
  } catch { return null; }
  finally {
    try { iframe.remove(); } catch { /* ignore */ }
  }
}

/** 转换入口：优先 v2（高保真几何转换），失败/空结果回落到旧版文本抽取。 */
export async function convertHtmlToPptx(html, opts = {}) {
  try {
    const v2 = await convertHtmlToPptxV2(html, opts);
    if (v2 && v2.base64 && v2.slideCount > 0) return v2;
  } catch { /* fall through */ }
  return convertHtmlToPptxLegacy(html, opts);
}

// App 内调试钩子（不影响功能；生成器本身只由工具/界面调用）
if (typeof window !== 'undefined') {
  try {
    const dbg = (window.__pocketDebug = window.__pocketDebug || {});
    dbg.convertHtmlToPptx = convertHtmlToPptx;
    dbg.recordSvgGif = recordSvgGif;
    dbg.bakeSmil = bakeSmil;
  } catch { /* ignore */ }
}
