function escHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// 「对话展示图片」关闭时（renderChatMarkdown 传入 images:false）：Markdown 图片不渲染成 <img>，改成可点的文字链接
let allowImages = true;
// 图片上的「保存 / 分享」小按钮（导出静态 HTML 时传 imageActions:false 不输出按钮）
let allowImageActions = true;

function renderInline(raw) {
  let s = escHtml(raw);
  // 1) Extract inline code first so *, _, ~, URLs inside code are untouched
  const placeholders = [];
  const stash = html => {
    const idx = placeholders.length;
    placeholders.push(html);
    return `\u0000P${idx}\u0000`;
  };
  s = s.replace(/`([^`\n]+)`/g, (_, code) => stash(`<code class="md-inline-code">${code}</code>`));

  // 2) Markdown images ![alt](https://...)
  s = s.replace(/!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)/g, (_, alt, url) => {
    if (!allowImages) {
      return stash(`<a class="md-link md-img-off" href="${url}" target="_blank" rel="noopener noreferrer">${alt || '查看图片'}</a>`);
    }
    const acts = allowImageActions
      ? `<span class="md-img-acts"><button type="button" class="img-act-btn" data-img-save="1" aria-label="保存图片">保存</button><button type="button" class="img-act-btn" data-img-share="1" aria-label="分享图片">分享</button></span>`
      : '';
    return stash(`<span class="md-img-wrap"><img class="md-img" src="${url}" alt="${alt}" loading="lazy" decoding="async" referrerpolicy="no-referrer" />${acts}</span>`);
  });

  // 3) Extract Markdown links [label](https://...) into placeholders BEFORE bare-URL & italic rules
  //    so [https://a.com](https://a.com) never creates nested <a> tags and URLs with _/* stay intact!
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, url) =>
    stash(`<a class="md-link" href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`)
  );

  // 4) Extract bare URLs into placeholders too so _/* inside URLs never turn into <em>
  s = s.replace(/(^|[\s(>：:])(https?:\/\/[^\s<)"'，。！？；、]+)/g, (_, pre, url) =>
    `${pre}${stash(`<a class="md-link" href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`)}`
  );

  // 5) Bold+Italic, Bold, Highlight, Strikethrough, Italic
  s = s.replace(/\*\*\*([^\n]+?)\*\*\*/g, '<strong><em>$1</em></strong>');
  s = s.replace(/___([^\n]+?)___/g, '<strong><em>$1</em></strong>');
  s = s.replace(/\*\*([^\n]+?)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/__([^\n]+?)__/g, '<strong>$1</strong>');
  s = s.replace(/==([^\n=]+?)==/g, '<mark class="md-mark">$1</mark>');
  s = s.replace(/~~([^~\n]+?)~~/g, '<del>$1</del>');
  s = s.replace(/(^|[^*])\*([^*\n]+?)\*(?!\*)/g, '$1<em>$2</em>');
  s = s.replace(/(^|[\s(（【「『])_([^_\n]+?)_(?=$|[\s.,!?;:）】」』，。！？；：])/g, '$1<em>$2</em>');

  // 6) Restore placeholders
  s = s.replace(/\u0000P(\d+)\u0000/g, (_, i) => placeholders[Number(i)] || '');
  return s;
}

function isTableSepLine(line) {
  return /^\s*\|?[\s:=—─-]+\|[\s|:=—─-]*$/.test(line);
}

function splitTableRow(row) {
  const cleaned = row.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '');
  const cells = [];
  let cur = '';
  for (let i = 0; i < cleaned.length; i++) {
    if (cleaned[i] === '\\' && cleaned[i + 1] === '|') {
      cur += '|';
      i++;
    } else if (cleaned[i] === '|') {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += cleaned[i];
    }
  }
  cells.push(cur.trim());
  return cells;
}

function renderTable(lines) {
  if (lines.length < 2) return lines.map(l => `<p class="md-p">${renderInline(l)}</p>`).join('');
  const head = splitTableRow(lines[0]);
  const aligns = splitTableRow(lines[1]).map(cell => {
    const t = cell.replace(/\s+/g, '');
    if (t.startsWith(':') && t.endsWith(':')) return 'center';
    if (t.endsWith(':')) return 'right';
    return 'left';
  });
  const body = lines.slice(2).map(splitTableRow);
  // 长表格（≥6 行或 ≥4 列）右上角加「全屏查看」小按钮
  const isLong = body.length >= 6 || head.length >= 4;
  const fsBtn = isLong
    ? `<button type="button" class="md-table-fs-btn" aria-label="全屏查看表格" title="全屏查看表格"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg></button>`
    : '';
  // 单元格按文字长短给版式：短内容不折行（表头/数字/短语保持单行），长文本设最小宽度并换行，避免被挤成一字一行
  const cellCls = (txt) => {
    const plain = String(txt == null ? '' : txt).replace(/[*`~]/g, '').trim();
    return plain.length <= 15 ? ' md-cell-s' : ' md-cell-l';
  };
  return `<div class="md-table-wrap${isLong ? ' is-long' : ''}"${isLong ? ' data-table-fs="1"' : ''}>${fsBtn}<div class="md-table-scroll"><table class="md-table"><thead><tr>${
    head.map((h, i) => `<th class="${cellCls(h).trim()}" style="text-align:${aligns[i] || 'left'}">${renderInline(h)}</th>`).join('')
  }</tr></thead><tbody>${
    body.map(r => `<tr>${head.map((_, i) => `<td class="${cellCls(r[i]).trim()}" style="text-align:${aligns[i] || 'left'}">${renderInline(r[i] ?? '')}</td>`).join('')}</tr>`).join('')
  }</tbody></table></div></div>`;
}

function renderListItem(text, indent) {
  const level = Math.min(3, Math.floor(indent / 2));
  const cls = level > 0 ? ` class="md-li-l${level}"` : '';
  const taskM = text.match(/^\[([ xX✓✔])\]\s+(.*)$/);
  if (taskM) {
    const checked = taskM[1] !== ' ';
    return `<li class="md-task-item${level > 0 ? ` md-li-l${level}` : ''}"><span class="md-task-box${checked ? ' is-checked' : ''}" aria-hidden="true">${checked ? '✓' : ''}</span><span>${renderInline(taskM[2])}</span></li>`;
  }
  return `<li${cls}>${renderInline(text)}</li>`;
}

function renderBlockquote(qLines) {
  const first = qLines[0] || '';
  const calloutM = first.match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i);
  if (calloutM) {
    const kind = calloutM[1].toLowerCase();
    const labelMap = { note: '说明', tip: '提示', important: '重点', warning: '注意', caution: '警告' };
    const title = calloutM[2] ? renderInline(calloutM[2]) : (labelMap[kind] || calloutM[1]);
    const body = qLines.slice(1).map(l => l ? renderInline(l) : '').join('<br />');
    return `<blockquote class="md-quote md-callout is-${kind}"><div class="md-callout-title">${title}</div>${body ? `<div class="md-callout-body">${body}</div>` : ''}</blockquote>`;
  }
  return `<blockquote class="md-quote">${qLines.map(renderInline).join('<br />')}</blockquote>`;
}

function renderTextBlocks(blockText) {
  const lines = blockText.replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) { i++; continue; }

    // Horizontal rule
    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      out.push('<hr class="md-hr" />');
      i++;
      continue;
    }

    // Heading (# ~ ######)
    const hm = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (hm) {
      const lvl = Math.min(6, hm[1].length);
      const tag = `h${Math.min(6, lvl + 2)}`;
      out.push(`<${tag} class="md-h md-h${Math.min(4, lvl)}">${renderInline(hm[2])}</${tag}>`);
      i++;
      continue;
    }

    // Markdown Table
    if (trimmed.includes('|') && i + 1 < lines.length && isTableSepLine(lines[i + 1])) {
      const tbl = [lines[i], lines[i + 1]];
      i += 2;
      while (i < lines.length && lines[i].trim().includes('|')) {
        tbl.push(lines[i]);
        i++;
      }
      out.push(renderTable(tbl));
      continue;
    }

    // Blockquote / Callout
    if (/^>\s?/.test(trimmed)) {
      const q = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        q.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      out.push(renderBlockquote(q));
      continue;
    }

    // Unordered list (supports indentation & task checkboxes)
    if (/^[-*+•]\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^[-*+•]\s+/.test(lines[i].trim())) {
        const indent = (lines[i].match(/^(\s*)/)?.[1] || '').replace(/\t/g, '  ').length;
        items.push(renderListItem(lines[i].trim().replace(/^[-*+•]\s+/, ''), indent));
        i++;
      }
      out.push(`<ul class="md-list">${items.join('')}</ul>`);
      continue;
    }

    // Ordered list (supports indentation)
    if (/^\d+[.)]\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^\d+[.)]\s+/.test(lines[i].trim())) {
        const indent = (lines[i].match(/^(\s*)/)?.[1] || '').replace(/\t/g, '  ').length;
        items.push(renderListItem(lines[i].trim().replace(/^\d+[.)]\s+/, ''), indent));
        i++;
      }
      out.push(`<ol class="md-list">${items.join('')}</ol>`);
      continue;
    }

    // 独立成行的图片：默认 1~2 张横排（1 张通栏；2 张两列；更多按每行 2 张排，不做 3 张以上横向拼图）
    if (allowImages && /^!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)$/.test(trimmed)) {
      const IMG_LINE_RE = /^!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)$/;
      const imgs = [];
      let j = i;
      while (j < lines.length && imgs.length < 6) {
        const t = lines[j].trim();
        if (IMG_LINE_RE.test(t)) { imgs.push(t); j++; continue; }
        let k = j + 1;
        while (k < lines.length && !lines[k].trim()) k++;
        if (k < lines.length && IMG_LINE_RE.test(lines[k].trim())) { j = k; continue; }
        break;
      }
      if (imgs.length) {
        out.push(`<div class="md-img-grid cols-${imgs.length === 1 ? 1 : 2}">${imgs.map(m => renderInline(m)).join('')}</div>`);
        i = j;
        continue;
      }
    }

    // Paragraph (group consecutive plain lines)
    const para = [line];
    i++;
    while (i < lines.length) {
      const nxt = lines[i].trim();
      if (!nxt || /^(#{1,6}\s+|[-*+•]\s+|\d+[.)]\s+|>\s?|-{3,}|\*{3,}|_{3,})/.test(nxt)) break;
      if (nxt.includes('|') && i + 1 < lines.length && isTableSepLine(lines[i + 1])) break;
      if (allowImages && /^!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)$/.test(nxt)) break;
      para.push(lines[i]);
      i++;
    }
    out.push(`<p class="md-p">${para.map(renderInline).join('<br />')}</p>`);
  }
  return out.join('');
}

let htmlFrameSeq = 0;

// iframe 内双指捏合缩放（HTML / SVG 预览）：缩放围绕双指中点，放大后单指拖动平移，双击缩放态复位
const HTML_PINCH_ZOOM_JS = `(function(){
  try{
    var body=document.body; if(!body) return;
    var s=1,tx=0,ty=0,s0=1,tx0=0,ty0=0,d0=0,m0=null,pan0=null,lastTap=0;
    function apply(){ body.style.transformOrigin='0 0'; body.style.transform=(s!==1||tx||ty)?('translate('+tx+'px,'+ty+'px) scale('+s+')'):''; document.documentElement.style.overflow=(s>1.02)?'hidden':''; }
    function clamp(){
      var vw=window.innerWidth||360, vh=window.innerHeight||640;
      var sw=vw*s, ch=Math.max(vh, body.scrollHeight||0)*s;
      if(s<=1.02){ tx=0; ty=0; return; }
      tx=Math.min(0, Math.max(vw-sw, tx));
      ty=Math.min(0, Math.max(Math.min(vh, vh-ch), Math.min(0, ty)));
    }
    function reset(){ s=1; tx=0; ty=0; apply(); }
    function dist(a,b){ var dx=a.clientX-b.clientX, dy=a.clientY-b.clientY; return Math.sqrt(dx*dx+dy*dy)||1; }
    function mid(a,b){ return {x:(a.clientX+b.clientX)/2, y:(a.clientY+b.clientY)/2}; }
    document.addEventListener('touchstart', function(e){
      if(e.touches.length===2){
        s0=s; tx0=tx; ty0=ty; d0=dist(e.touches[0],e.touches[1]); m0=mid(e.touches[0],e.touches[1]); pan0=null;
      } else if(e.touches.length===1){
        var t=e.touches[0], now=Date.now();
        if(now-lastTap<280 && s>1.05){ reset(); lastTap=0; if(e.cancelable) e.preventDefault(); return; }
        lastTap=now;
        if(s>1.02){ pan0={x:t.clientX, y:t.clientY, tx:tx, ty:ty}; }
        else pan0=null;
      }
    }, {passive:false});
    document.addEventListener('touchmove', function(e){
      if(e.touches.length===2 && m0){
        if(e.cancelable) e.preventDefault();
        var d=dist(e.touches[0],e.touches[1]), m=mid(e.touches[0],e.touches[1]);
        var ns=Math.max(1, Math.min(5, s0*d/d0));
        var k=ns/s0;
        s=ns; tx=m.x-k*(m0.x-tx0); ty=m.y-k*(m0.y-ty0); clamp(); apply();
      } else if(e.touches.length===1 && pan0 && s>1.02){
        if(e.cancelable) e.preventDefault();
        var t=e.touches[0];
        tx=pan0.tx+(t.clientX-pan0.x); ty=pan0.ty+(t.clientY-pan0.y); clamp(); apply();
      }
    }, {passive:false});
    function end(e){
      if(e.touches.length<2){ d0=0; m0=null; }
      if(e.touches.length===0){ pan0=null; if(s<1.03) reset(); }
    }
    document.addEventListener('touchend', end, {passive:true});
    document.addEventListener('touchcancel', end, {passive:true});
  }catch(err){}
})();`;

// 给独立 HTML 文档补上双指捏合缩放脚本（导出预览 / 交付物 HTML 预览用）
export function withHtmlPinchZoom(doc) {
  const html = String(doc || '');
  if (!html || /data-pocket-pinch-zoom/.test(html)) return html;
  const tag = `<script data-pocket-pinch-zoom="1">${HTML_PINCH_ZOOM_JS}<\/script>`;
  if (/<\/body>/i.test(html)) return html.replace(/<\/body>/i, `${tag}</body>`);
  return html + tag;
}

function buildHtmlSrcdoc(code, isSvg, frameId) {
  const resizeScript = `<script>(function(){var id=${JSON.stringify(frameId)};function send(){try{var b=document.body;if(!b)return;var h=Math.ceil(b.getBoundingClientRect().height||0);var ch=b.children;var maxB=0;for(var i=0;i<ch.length;i++){var r=ch[i].getBoundingClientRect();if(r.height>0&&r.bottom>maxB)maxB=r.bottom;}if(maxB>0&&maxB<h)h=Math.ceil(maxB);if(h<=0)h=Math.ceil(b.scrollHeight||0);if(h>0)parent.postMessage({type:'pocket-html-height',id:id,height:h},'*');}catch(e){}}window.addEventListener('load',function(){send();setTimeout(send,180);setTimeout(send,600);});if(window.ResizeObserver){try{new ResizeObserver(send).observe(document.body||document.documentElement);}catch(e){}}setTimeout(send,80);})();<\/script>`;
  const trimmed = String(code || '').trim();
  if (isSvg) {
    return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{margin:0;padding:0;width:100%;height:auto;min-height:0;background:transparent;overflow:hidden;box-sizing:border-box}svg{width:100%;max-width:100%;height:auto;display:block}</style></head><body>${trimmed}${resizeScript}</body></html>`;
  }
  const hasDocShell = /<!doctype\s+html|<html[\s>]/i.test(trimmed);
  if (hasDocShell) {
    let doc = trimmed;
    const fitStyle = `<style data-pocket-inline-fit>html,body{margin:0!important;padding:0!important;min-height:0!important;height:auto!important;max-width:100%!important;overflow-x:hidden!important}*,*::before,*::after{box-sizing:border-box}</style>`;
    if (!/<meta[^>]+name=["']viewport["']/i.test(doc)) {
      if (/<head[\s>]/i.test(doc)) {
        doc = doc.replace(/<head([^>]*)>/i, `<head$1><meta name="viewport" content="width=device-width,initial-scale=1">${fitStyle}`);
      } else {
        doc = `<meta name="viewport" content="width=device-width,initial-scale=1">${fitStyle}` + doc;
      }
    } else if (/<\/head>/i.test(doc)) {
      doc = doc.replace(/<\/head>/i, `${fitStyle}</head>`);
    }
    return /<\/body>/i.test(doc) ? doc.replace(/<\/body>/i, `${resizeScript}</body>`) : `${doc}${resizeScript}`;
  }
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{margin:0;padding:0;width:100%;height:auto;min-height:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:#0f172a;background:#fff;box-sizing:border-box;overflow-x:hidden}*,*::before,*::after{box-sizing:border-box}</style></head><body>${trimmed}${resizeScript}</body></html>`;
}

function renderHtmlCard(code, isSvg) {
  const frameId = `ph-${++htmlFrameSeq}`;
  const srcdoc = escHtml(withHtmlPinchZoom(buildHtmlSrcdoc(code, isSvg, frameId)));
  const label = isSvg ? 'SVG 预览' : 'HTML 预览';
  return `<div class="md-html-card" data-lang="${isSvg ? 'svg' : 'html'}">`
    + `<div class="md-html-head">`
      + `<span class="md-html-badge">${label}</span>`
      + `<div class="md-html-actions">`
        + `<button type="button" class="md-html-tab active" data-html-tab="preview">预览</button>`
        + `<button type="button" class="md-html-tab" data-html-tab="code">代码</button>`
        + `<button type="button" class="md-html-act" data-html-fullscreen="1">全屏</button>`
        + `<button type="button" class="md-html-act" data-html-save="1">保存</button>`
        + `<button type="button" class="md-html-act" data-html-share="1">分享</button>`
        + `<button type="button" class="md-code-copy" data-copy-code="1">复制</button>`
      + `</div>`
    + `</div>`
    + `<div class="md-html-preview">`
      + `<iframe class="md-html-frame" data-frame-id="${frameId}" sandbox="allow-scripts allow-forms allow-modals allow-popups" referrerpolicy="no-referrer" srcdoc="${srcdoc}"></iframe>`
    + `</div>`
    + `<pre class="md-html-code" hidden><code>${escHtml(code)}</code></pre>`
  + `</div>`;
}

// 模型用写文件工具生成 .svg（没在回复里直接贴 ```svg）时，App 自动把图渲染成同样的「SVG 预览」卡片
export function renderStandaloneSvgCard(code, title = '') {
  const src = String(code || '').trim();
  if (!/<svg[\s>]/i.test(src)) return '';
  const frameId = `ph-${++htmlFrameSeq}`;
  const srcdoc = escHtml(withHtmlPinchZoom(buildHtmlSrcdoc(src, true, frameId)));
  const label = `SVG 预览${title ? ' · ' + title : ''}`;
  return `<div class="md-html-card" data-lang="svg">`
    + `<div class="md-html-head">`
      + `<span class="md-html-badge">${escHtml(label)}</span>`
      + `<div class="md-html-actions">`
        + `<button type="button" class="md-html-tab active" data-html-tab="preview">预览</button>`
        + `<button type="button" class="md-html-tab" data-html-tab="code">代码</button>`
        + `<button type="button" class="md-html-act" data-html-fullscreen="1">全屏</button>`
        + `<button type="button" class="md-html-act" data-html-save="1">保存</button>`
        + `<button type="button" class="md-html-act" data-html-share="1">分享</button>`
        + `<button type="button" class="md-code-copy" data-copy-code="1">复制</button>`
      + `</div>`
    + `</div>`
    + `<div class="md-html-preview">`
      + `<iframe class="md-html-frame" data-frame-id="${frameId}" sandbox="allow-scripts allow-forms allow-modals allow-popups" referrerpolicy="no-referrer" srcdoc="${srcdoc}"></iframe>`
    + `</div>`
    + `<pre class="md-html-code" hidden><code>${escHtml(src)}</code></pre>`
  + `</div>`;
}

function isRenderableHtmlBlock(langRaw, code) {
  const lang = String(langRaw || '').trim().toLowerCase();
  const trimmed = String(code || '').trim();
  if (!trimmed) return { render: false, isSvg: false };
  if (lang === 'svg' || (!lang && /^<svg[\s>]/i.test(trimmed))) {
    return { render: /<svg[\s>]/i.test(trimmed), isSvg: true };
  }
  if (lang === 'html' || lang === 'htm') {
    return { render: /<[a-z!/]/i.test(trimmed), isSvg: false };
  }
  if (!lang && /^(?:<!doctype\s+html|<html[\s>])/i.test(trimmed)) {
    return { render: true, isSvg: false };
  }
  return { render: false, isSvg: false };
}

/**
 * Streaming-safe, XSS-safe lightweight Markdown renderer for AI chat replies.
 * Handles unclosed fenced code blocks gracefully mid-stream and auto-renders
 * completed HTML/SVG blocks inside sandboxed iframes!
 */
/**
 * 把历史消息里残留的文本工具调用标记（DSML / <tool_calls> / <invoke> / 竖线包标签名的
 * <｜tool_calls｜> 变体）以及模型从上下文学来的「[已调用工具]」占位文字一并删除，
 * 避免气泡里露原始标签、也避免把占位符再喂给模型形成模仿循环。
 */
// 模型自写的「工具名当标签名」XML 调用：<write_file><path>…</path><content>…</content></write_file>
const NAMED_TOOL_TAGS = 'get_current_time|web_search|search_images|fetch_webpage|search_github_ai|parse_watermark_free|search_cinema|generate_image|check_service_monitor|manage_countdown|control_phone|read_device_data|schedule_task|save_file|generate_qrcode|manage_scoreboard|open_app_tool|read_file|read_office|grep|apply_patch|write_file|list_files|build_app|load_skill|manage_skill|save_memory|todo_write|manage_thread|list_checkpoints|restore_checkpoint|logcat|diagnose_app|screencap|run_adb';
const NAMED_TOOL_OPEN_RE = new RegExp(`<\\s*\\/?(?:${NAMED_TOOL_TAGS})\\b`, 'i');
const NAMED_TOOL_BLOCK_RE = new RegExp(`<\\s*(${NAMED_TOOL_TAGS})\\s*(?:\\s[^>]*)?>[\\s\\S]*?<\\/\\s*\\1\\s*>`, 'gi');

// 模型偶发把工具返回 JSON 复述进正文：`read_file` + 空行 + `## 工具调用结果` + JSON（或 ```json 围栏）
// 识别为「工具结果回显」并整段删掉，避免气泡里出现 {ok:true,path:...} 这种原始返回。
const ECHO_HEAD_RE = /^[ \t]*(?:#{1,4}[ \t]*|\*\*)?(?:工具调用结果|工具返回结果|工具执行结果|工具结果)(?:\*\*)?[ \t]*[:：]?[ \t]*$/;
const ECHO_TOOL_NAME_RE = /^[ \t]*[a-z][a-z0-9_]{1,40}[ \t]*$/;
const ECHO_BRACKET_RE = /^[ \t]*【\s*工具[^】]*】/;

function braceBalance(str) {
  let depth = 0, inStr = false, esc = false;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') depth--;
  }
  return depth;
}

export function stripToolResultEchoes(rawText) {
  let s = String(rawText ?? '');
  if (!/工具调用结果|工具返回结果|工具执行结果|工具结果|【\s*工具/.test(s)) return s;
  const lines = s.split('\n');
  const out = [];
  let changed = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (ECHO_BRACKET_RE.test(line)) {
      // 【工具 xxx】...{json} 形式：整行 + 后续未闭合的 JSON 一起删
      changed = true;
      let j = i;
      let buf = line;
      const startAt = Math.max(buf.indexOf('{'), buf.indexOf('['));
      if (startAt >= 0 && braceBalance(buf.slice(startAt)) > 0) {
        while (j + 1 < lines.length && braceBalance(buf) > 0) { j++; buf += '\n' + lines[j]; }
      }
      i = j;
      continue;
    }
    if (ECHO_HEAD_RE.test(line)) {
      // 只有标题后面真的跟着 JSON / 代码围栏才算回显
      let j = i + 1;
      while (j < lines.length && lines[j].trim() === '') j++;
      if (j >= lines.length) { out.push(line); continue; }
      const nxt = lines[j].trim();
      const fenced = /^```/.test(nxt);
      const jsonStart = /^[{[]/.test(nxt);
      if (!fenced && !jsonStart) { out.push(line); continue; }
      changed = true;
      // 删除标题前紧邻的「工具名行」（例如 read_file）
      let k = out.length - 1;
      while (k >= 0 && out[k].trim() === '') k--;
      if (k >= 0 && ECHO_TOOL_NAME_RE.test(out[k])) out.splice(k, 1);
      if (fenced) {
        j++;
        while (j < lines.length && !/^```/.test(lines[j].trim())) j++;
        if (j < lines.length) j++;
        i = j - 1;
        continue;
      }
      let buf = '';
      for (; j < lines.length; j++) {
        buf += lines[j] + '\n';
        if (braceBalance(buf) <= 0) { j++; break; }
      }
      i = j - 1;
      continue;
    }
    out.push(line);
  }
  if (!changed) return s;
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function stripToolMarkup(rawText) {
  let src = String(rawText ?? '').replace(/\r\n?/g, '\n');
  // 先清掉「工具调用结果」回显（整段 JSON）
  const noEcho = stripToolResultEchoes(src);
  if (noEcho !== src) src = noEcho;
  if (!/DSML|<\s*\/?\s*[|｜]?\s*(?:(?:tool_)?calls|invoke|parameter)\b|\[已调用工具\]/i.test(src) && !NAMED_TOOL_OPEN_RE.test(src)) return src;
  src = src
    .replace(/&lt;(?=\s*\/?\s*[|｜]?\s*(?:DSML|(?:tool_)?calls|invoke|parameter)\b)/gi, '<')
    .replace(/<\s*(\/?)\s*[|｜]\s*(?=(?:DSML|(?:tool_)?calls|invoke|parameter)\b)/gi, '<$1')
    .replace(/(<\/?\s*(?:DSML|(?:tool_)?calls|invoke|parameter)\b[^>]*?)\s*[|｜]\s*>/gi, '$1>');
  src = src
    .replace(NAMED_TOOL_BLOCK_RE, '')
    .replace(new RegExp(`<\\s*\\/?(?:${NAMED_TOOL_TAGS})\\s*(?:\\s[^>]*)?>`, 'gi'), '')
    .replace(/<\s*\/?\s*DSML\s*[|｜][\s\S]*?<\s*\/\s*DSML\s*[|｜]\s*tool_calls\s*>/gi, '')
    .replace(/<\s*\/?\s*DSML\s*[|｜][\s\S]*$/i, '')
    .replace(/<(?:tool_)?calls\s*>[\s\S]*?(?:<\/\s*(?:tool_)?calls\s*>|$)/gi, '')
    .replace(/<invoke\s+name\s*=\s*(?:"[^"]+"|'[^']+')\s*>[\s\S]*?(?:<\/invoke>|$)/gi, '')
    .replace(/<\s*\/?\s*(?:(?:tool_)?calls|invoke|parameter)\b[^>]*>/gi, '')
    .replace(/^[ \t]*\[已调用工具\][ \t]*$/gm, '')
    .replace(/\[已调用工具\]/g, '')
    .replace(/\n{3,}/g, '\n\n').trim();
  return stripToolResultEchoes(src);
}

export function renderChatMarkdown(rawText, opts = {}) {
  allowImages = opts?.images !== false;
  allowImageActions = opts?.imageActions !== false;
  let src = String(rawText ?? '').replace(/\r\n?/g, '\n');
  if (!src.trim()) return '';
  // 历史消息/模型偶发：把 XML 风格的工具调用块 <tool_calls>…</tool_calls> / 裸 <invoke>…</invoke>
  // 清成一行占位，不在气泡里露原始标签（模型不再能调工具，展示为已完成调用）
  src = stripToolMarkup(src);
  if (!src.trim()) return '';
  const streaming = Boolean(opts?.streaming);

  // If the entire reply is a raw unfenced HTML document, render it directly once complete.
  if (!streaming && !src.includes('```') && /^\s*(?:<!doctype\s+html|<html[\s>])[\s\S]*<\/html>\s*$/i.test(src)) {
    return renderHtmlCard(src.trim(), false);
  }

  const parts = [];
  const fenceRe = /```([a-zA-Z0-9_+-]*)[ \t]*\n([\s\S]*?)(```|$)/g;
  let last = 0;
  let m;
  while ((m = fenceRe.exec(src)) !== null) {
    if (m.index > last) {
      parts.push(renderTextBlocks(src.slice(last, m.index)));
    }
    const langRaw = m[1] || '';
    const code = m[2].replace(/\n$/, '');
    const closed = m[3] === '```';
    const check = isRenderableHtmlBlock(langRaw, code);
    if (check.render && closed && !streaming) {
      parts.push(renderHtmlCard(code, check.isSvg));
    } else {
      const lang = escHtml(langRaw || 'code') + (check.render && streaming ? ' · 生成中，完成后自动渲染' : '');
      parts.push(
        `<div class="md-code-block"><div class="md-code-head"><span>${lang}</span><button type="button" class="md-code-copy" data-copy-code="1">复制</button></div><pre><code>${escHtml(code)}</code></pre></div>`
      );
    }
    last = fenceRe.lastIndex;
  }
  if (last < src.length) {
    parts.push(renderTextBlocks(src.slice(last)));
  }
  return parts.join('');
}
