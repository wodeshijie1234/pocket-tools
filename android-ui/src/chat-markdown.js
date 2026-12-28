function escHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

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

  // 2) Extract Markdown links [label](https://...) into placeholders BEFORE bare-URL & italic rules
  //    so [https://a.com](https://a.com) never creates nested <a> tags and URLs with _/* stay intact!
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, url) =>
    stash(`<a class="md-link" href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`)
  );

  // 3) Extract bare URLs into placeholders too so _/* inside URLs never turn into <em>
  s = s.replace(/(^|[\s(>：:])(https?:\/\/[^\s<)"'，。！？；、]+)/g, (_, pre, url) =>
    `${pre}${stash(`<a class="md-link" href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`)}`
  );

  // 4) Bold, strikethrough, italic
  s = s.replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/~~([^~\n]+?)~~/g, '<del>$1</del>');
  s = s.replace(/(^|[^*])\*([^*\n]+?)\*(?!\*)/g, '$1<em>$2</em>');

  // 5) Restore placeholders
  s = s.replace(/\u0000P(\d+)\u0000/g, (_, i) => placeholders[Number(i)] || '');
  return s;
}

function renderTable(lines) {
  if (lines.length < 2) return lines.map(l => `<p>${renderInline(l)}</p>`).join('');
  const splitRow = row => row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
  const head = splitRow(lines[0]);
  const body = lines.slice(2).map(splitRow);
  return `<div class="md-table-wrap"><table class="md-table"><thead><tr>${
    head.map(h => `<th>${renderInline(h)}</th>`).join('')
  }</tr></thead><tbody>${
    body.map(r => `<tr>${head.map((_, i) => `<td>${renderInline(r[i] ?? '')}</td>`).join('')}</tr>`).join('')
  }</tbody></table></div>`;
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

    // Heading (# ~ ####)
    const hm = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (hm) {
      const lvl = Math.min(4, hm[1].length);
      out.push(`<h${lvl + 2} class="md-h md-h${lvl}">${renderInline(hm[2])}</h${lvl + 2}>`);
      i++;
      continue;
    }

    // Markdown Table
    if (trimmed.includes('|') && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])) {
      const tbl = [lines[i], lines[i + 1]];
      i += 2;
      while (i < lines.length && lines[i].trim().includes('|')) {
        tbl.push(lines[i]);
        i++;
      }
      out.push(renderTable(tbl));
      continue;
    }

    // Blockquote
    if (/^>\s?/.test(trimmed)) {
      const q = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        q.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      out.push(`<blockquote class="md-quote">${q.map(renderInline).join('<br />')}</blockquote>`);
      continue;
    }

    // Unordered list
    if (/^[-*+•]\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^[-*+•]\s+/.test(lines[i].trim())) {
        items.push(`<li>${renderInline(lines[i].trim().replace(/^[-*+•]\s+/, ''))}</li>`);
        i++;
      }
      out.push(`<ul class="md-list">${items.join('')}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\d+[.)]\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^\d+[.)]\s+/.test(lines[i].trim())) {
        items.push(`<li>${renderInline(lines[i].trim().replace(/^\d+[.)]\s+/, ''))}</li>`);
        i++;
      }
      out.push(`<ol class="md-list">${items.join('')}</ol>`);
      continue;
    }

    // Paragraph (group consecutive plain lines)
    const para = [line];
    i++;
    while (i < lines.length) {
      const nxt = lines[i].trim();
      if (!nxt || /^(#{1,4}\s+|[-*+•]\s+|\d+[.)]\s+|>\s?|-{3,}|\*{3,})/.test(nxt)) break;
      if (nxt.includes('|') && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])) break;
      para.push(lines[i]);
      i++;
    }
    out.push(`<p class="md-p">${para.map(renderInline).join('<br />')}</p>`);
  }
  return out.join('');
}

/**
 * Streaming-safe, XSS-safe lightweight Markdown renderer for AI chat replies.
 * Handles unclosed fenced code blocks gracefully mid-stream, and renders closed
 * ```html / ```svg blocks as sandboxed interactive iframe previews once ready.
 */
export function renderChatMarkdown(rawText, { streaming = false } = {}) {
  const src = String(rawText ?? '').replace(/\r\n?/g, '\n');
  if (!src.trim()) return '';
  const parts = [];
  const fenceRe = /```([a-zA-Z0-9_+-]*)[ \t]*\n([\s\S]*?)(```|$)/g;
  let last = 0;
  let m;
  while ((m = fenceRe.exec(src)) !== null) {
    if (m.index > last) {
      parts.push(renderTextBlocks(src.slice(last, m.index)));
    }
    const rawLang = (m[1] || '').trim().toLowerCase();
    const lang = escHtml(rawLang || 'code');
    const code = m[2].replace(/\n$/, '');
    const isClosed = m[3] === '```';
    const isHtmlPreview = (rawLang === 'html' || rawLang === 'htm' || rawLang === 'svg') && code.trim().length > 0;
    if (isHtmlPreview && isClosed && !streaming) {
      const doc = rawLang === 'svg'
        ? `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{margin:0;padding:12px;display:grid;place-items:center;min-height:100%;background:#fff;box-sizing:border-box}svg{max-width:100%;height:auto}</style></head><body>${code}</body></html>`
        : code;
      parts.push(
        `<div class="md-html-card md-code-block">` +
          `<div class="md-html-head">` +
            `<span class="md-html-title">🌐 ${rawLang === 'svg' ? 'SVG 图形' : 'HTML 实时预览'}</span>` +
            `<div class="md-html-actions">` +
              `<button type="button" class="md-html-tab is-active" data-html-tab="preview">预览</button>` +
              `<button type="button" class="md-html-tab" data-html-tab="code">源码</button>` +
              `<button type="button" class="md-code-copy" data-html-full="1">全屏</button>` +
              `<button type="button" class="md-code-copy" data-copy-code="1">复制</button>` +
            `</div>` +
          `</div>` +
          `<div class="md-html-preview"><iframe class="md-html-frame" sandbox="allow-scripts" referrerpolicy="no-referrer" srcdoc="${escHtml(doc)}"></iframe></div>` +
          `<pre class="md-html-code" hidden><code>${escHtml(code)}</code></pre>` +
        `</div>`
      );
    } else {
      const headLabel = isHtmlPreview ? `${lang} · 生成中，完成后自动预览` : lang;
      parts.push(
        `<div class="md-code-block"><div class="md-code-head"><span>${headLabel}</span><button type="button" class="md-code-copy" data-copy-code="1">复制</button></div><pre><code>${escHtml(code)}</code></pre></div>`
      );
    }
    last = fenceRe.lastIndex;
  }
  if (last < src.length) {
    parts.push(renderTextBlocks(src.slice(last)));
  }
  return parts.join('');
}
