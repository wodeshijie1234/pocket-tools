// 所见即所得 HTML 导出：直接复用应用内真实渲染的对话 DOM 与真实样式表，
// 让导出的文件在浏览器 / 手机上打开时与 App 内看到的效果保持一致。
import { renderChatMarkdown } from './chat-markdown.js';

function escapeExportHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** 收集当前页面已生效的全部 CSS（Vite 开发态 style 标签与打包后的同源样式表均可读取）。 */
export function collectAppCss() {
  const chunks = [];
  for (const sheet of Array.from(document.styleSheets || [])) {
    let rules = null;
    try { rules = sheet.cssRules; } catch { continue; }
    if (!rules) continue;
    const lines = [];
    for (const rule of Array.from(rules)) {
      try { lines.push(rule.cssText); } catch { /* skip unreadable rule */ }
    }
    if (lines.length) chunks.push(lines.join('\n'));
  }
  return chunks.join('\n');
}

// 独立页面布局修正：沿用 App 的视觉变量与气泡样式，去掉 App 固定定位 / 内部滚动，
// 让整份对话按文档流自然展开、整页滚动。
const STANDALONE_CSS = `
html,body{margin:0!important;padding:0!important;height:auto!important;min-height:100%!important;max-width:none!important;overflow-x:hidden!important;overflow-y:auto!important;overscroll-behavior:auto!important;}
body{padding:0!important;background:var(--bg)!important;color:var(--text)!important;}
.pocket-export-page{width:100%;max-width:860px;margin:0 auto;padding:16px 0 28px;}
.pocket-export-head{margin:0 clamp(14px,3.2vw,24px) 12px;padding:2px 2px 12px;border-bottom:1px solid var(--stroke);}
.pocket-export-head h1{margin:0;font-size:1.08rem;font-weight:650;line-height:1.45;color:var(--text);letter-spacing:-.2px;}
.pocket-export-head p{margin:4px 0 0;font-size:.74rem;line-height:1.55;color:var(--text-3);}
#pocket-export-page #tool-stage,.pocket-export-page #tool-stage{position:static!important;inset:auto!important;bottom:auto!important;z-index:auto!important;display:block!important;width:100%!important;height:auto!important;min-height:0!important;max-width:none!important;overflow:visible!important;background:transparent!important;}
.pocket-export-page #tool-content{flex:none!important;display:block!important;width:100%!important;height:auto!important;min-height:0!important;max-height:none!important;max-width:none!important;overflow:visible!important;padding:0 clamp(14px,3.2vw,24px) 8px!important;scroll-padding:0!important;}
.pocket-export-page .relay-pane{display:block!important;width:100%!important;height:auto!important;min-height:0!important;max-height:none!important;overflow:visible!important;gap:0!important;padding:0!important;}
.pocket-export-page .chat-scroll-wrap{display:block!important;position:static!important;flex:none!important;width:100%!important;height:auto!important;min-height:0!important;max-height:none!important;overflow:visible!important;}
.pocket-export-page .relay-chat-scroll{display:block!important;flex:none!important;width:100%!important;height:auto!important;min-height:0!important;max-height:none!important;overflow:visible!important;overscroll-behavior:auto!important;scrollbar-width:auto!important;}
.pocket-export-page .relay-chat-scroll>.chat-bubble{flex:none!important;}
.pocket-export-page .chat-bubble.is-user{width:fit-content!important;max-width:86%!important;margin-left:auto!important;margin-right:0!important;}
.pocket-export-page .chat-bubble.is-ai{width:100%!important;max-width:100%!important;margin-left:0!important;margin-right:0!important;}
.pocket-export-page .chat-bubble.is-outline-flash{animation:none!important;}
`;

const EXPORT_SCRIPT = `(function(){
  window.addEventListener('message',function(e){
    var d=e.data;
    if(!d||d.type!=='pocket-html-height'||!d.id)return;
    var frames=document.querySelectorAll('iframe.md-html-frame');
    for(var i=0;i<frames.length;i++){
      if(frames[i].getAttribute('data-frame-id')===String(d.id)){
        if(d.height>0)frames[i].style.height=Math.min(2000,Math.ceil(d.height)+2)+'px';
        break;
      }
    }
  });
  document.addEventListener('click',function(e){
    var t=e.target&&e.target.closest?e.target.closest('[data-html-tab],[data-copy-msg],[data-copy-code]'):null;
    if(!t)return;
    if(t.hasAttribute('data-html-tab')){
      var card=t.closest('.md-html-card');
      if(!card)return;
      var mode=t.getAttribute('data-html-tab');
      var tabs=card.querySelectorAll('[data-html-tab]');
      for(var i=0;i<tabs.length;i++)tabs[i].classList.toggle('active',tabs[i]===t);
      var pv=card.querySelector('.md-html-preview');
      var cd=card.querySelector('.md-html-code');
      if(pv)pv.hidden=mode!=='preview';
      if(cd)cd.hidden=mode!=='code';
      return;
    }
    var text='';
    if(t.hasAttribute('data-copy-msg')){
      var bubble=t.closest('.chat-bubble');
      var msg=bubble?bubble.querySelector('.chat-msg-text'):null;
      text=msg?msg.innerText:'';
    }else{
      var block=t.closest('.md-code-block,.md-html-card');
      var code=block?block.querySelector('code'):null;
      text=code?code.textContent:'';
    }
    if(!text||!navigator.clipboard||!navigator.clipboard.writeText)return;
    var prev=t.innerHTML;
    navigator.clipboard.writeText(text).then(function(){
      t.textContent='已复制';
      setTimeout(function(){t.innerHTML=prev;},1200);
    }).catch(function(){});
  });
})();`;

function rootThemeAttrs() {
  const root = document.documentElement;
  let attrs = '';
  for (const key of ['data-theme', 'data-mode', 'dir']) {
    const val = root.getAttribute(key);
    if (val) attrs += ` ${key}="${escapeExportHtml(val)}"`;
  }
  return attrs;
}

/** 生成独立的所见即所得 HTML 文档。bodyHtml 应为对话气泡或单个气泡的内部 HTML。 */
export function buildStandaloneExport({ title, meta = '', bodyHtml = '' }) {
  const safeTitle = escapeExportHtml(title || '导出内容');
  const css = collectAppCss() + '\n' + STANDALONE_CSS;
  const metaHtml = meta ? `<p>${escapeExportHtml(meta)}</p>` : '';
  return `<!doctype html>
<html lang="zh-CN"${rootThemeAttrs()}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${safeTitle}</title>
<style>
${css}
</style>
</head>
<body>
<div class="pocket-export-page">
  <header class="pocket-export-head"><h1>${safeTitle}</h1>${metaHtml}</header>
  <div id="tool-stage" data-name="relay" data-view="chat">
    <div id="tool-content">
      <div class="tool-pane relay-pane" data-relay-view="chat">
        <div class="chat-scroll-wrap">
          <div class="relay-chat-scroll" id="relay-chat-scroll">
${bodyHtml}
          </div>
        </div>
      </div>
    </div>
  </div>
</div>
<script>${EXPORT_SCRIPT}<\/script>
</body>
</html>`;
}

/** 取当前对话页里已渲染的气泡 DOM（所见即所得），去掉临时高亮等一次性状态。 */
export function snapshotRenderedBubbles(root) {
  const live = root?.querySelector?.('#relay-chat-scroll');
  if (!live) return '';
  const nodes = Array.from(live.children).filter(node => node.nodeType === 1 && node.classList.contains('chat-bubble'));
  if (!nodes.length) return '';
  return nodes.map(node => {
    const clone = node.cloneNode(true);
    clone.classList.remove('is-outline-flash');
    clone.querySelectorAll('.is-outline-flash').forEach(el => el.classList.remove('is-outline-flash'));
    clone.querySelectorAll('.chat-search-hit').forEach(el => {
      const text = document.createTextNode(el.textContent || '');
      el.replaceWith(text);
    });
    return clone.outerHTML;
  }).join('\n');
}

/** 把 Markdown 渲染成与 App 对话内完全一致的 HTML 文档（供智能体 save_file 导出使用）。 */
export function buildMarkdownExportHtml(title, mdText) {
  const body = `<article class="chat-bubble is-ai"><div class="chat-msg-text is-md">${renderChatMarkdown(String(mdText || ''))}</div></article>`;
  return buildStandaloneExport({ title: title || '导出文档', meta: '导出自 口袋妖怪', bodyHtml: body });
}
