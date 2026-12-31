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

async function rasterizeSvg(svgEl, css, maxW = 1400) {
  const clone = svgEl.cloneNode(true);
  let w = parseFloat(clone.getAttribute('width')) || 0;
  let h = parseFloat(clone.getAttribute('height')) || 0;
  const vb = String(clone.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
  if ((!w || !h) && vb.length === 4 && vb[2] > 0 && vb[3] > 0) { w = vb[2]; h = vb[3]; }
  if (!w || !h) { w = 1200; h = 675; }
  const scale = Math.min(1, maxW / w);
  const cw = Math.max(2, Math.round(w * scale));
  const ch = Math.max(2, Math.round(h * scale));
  clone.setAttribute('width', String(cw));
  clone.setAttribute('height', String(ch));
  if (!clone.getAttribute('xmlns')) clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  // 页面里的 <style> 注入到 SVG 内，避免 class / CSS 变量样式丢失
  const styleText = String(css || '').trim();
  if (styleText) {
    const st = document.createElementNS('http://www.w3.org/2000/svg', 'style');
    st.textContent = styleText;
    clone.insertBefore(st, clone.firstChild);
  }
  const xml = new XMLSerializer().serializeToString(clone);
  const url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);
  const img = new Image();
  await new Promise((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error('SVG 渲染失败'));
    img.src = url;
  });
  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法创建画布');
  ctx.drawImage(img, 0, 0, cw, ch);
  return { dataUrl: canvas.toDataURL('image/png'), w: cw, h: ch };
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
export async function convertHtmlToPptx(html, opts = {}) {
  const src = String(html || '');
  if (!src.trim()) throw new Error('HTML 内容为空');
  const doc = new DOMParser().parseFromString(src, 'text/html');
  const css = [...doc.querySelectorAll('style')].map(s => s.textContent || '').join('\n');
  const theme = detectTheme(css, doc);
  const els = pickSlideEls(doc);
  if (!els.length) throw new Error('HTML 里没有可转换的幻灯片内容');

  const pages = [];
  for (const el of els) {
    const info = extractSlide(el);
    let image = null;
    if (info.svgEl) {
      try { image = await rasterizeSvg(info.svgEl, css); } catch { image = null; }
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
    slides: pages.map(p => ({ title: p.title || p.kicker || '', bullets: p.bullets.length, hasImage: Boolean(p.image) }))
  };
}

// App 内调试钩子（不影响功能；生成器本身只由工具/界面调用）
if (typeof window !== 'undefined') {
  try { (window.__pocketDebug = window.__pocketDebug || {}).convertHtmlToPptx = convertHtmlToPptx; } catch { /* ignore */ }
}
