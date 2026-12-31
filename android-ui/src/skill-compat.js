// 技能可运行性评估：判断一份 SKILL.md 说明在我们这台手机上「能直接用 / 能转译 / 用不了」。
// 背景：技能市场里很多技能是给电脑上的 Claude Code / Codex 写的，里面写的是 Python、Node、Playwright、Shell 命令。
// 本机（安卓 WebView）没有 Python 解释器、没有 Node、没有浏览器自动化环境，跑不了这些脚本。
// 三档结论：
//   native       —— 纯说明/方法论文档，不依赖外部运行时，直接可用
//   adaptable    —— 依赖 Python/Shell 等，但目的能由手机现有工具完成，由助手把做法转译成手机工具步骤
//   incompatible —— 核心依赖手机没有也替代不了，装了也用不上 → 建议不装，如实告知
// 只做静态文本判断，不执行技能里的任何命令。

const NEED_RULES = [
  { id: 'playwright', label: 'Playwright / Puppeteer 浏览器自动化', re: /\b(playwright|puppeteer|selenium|webdriver|chromium)\b/i },
  { id: 'python', label: 'Python 解释器（python / pip / uv）', re: /(?:^|[\s`$])(python3?|pip3?|uv\s+(?:run|pip|venv)|poetry)\b|^\s*(?:import|from)\s+[A-Za-z_][\w.]*\s+import\b|requirements\.txt|pyproject\.toml/im },
  { id: 'node', label: 'Node.js / npm', re: /(?:^|[\s`$])(node(?:js)?|npm|npx|pnpm|yarn|bun)\s+(?:install|run|exec|init|\.|-v|--)/im },
  { id: 'shell', label: 'Shell 命令行脚本（bash/sh）', re: /```[ \t]*(bash|sh|zsh|shell|console)\b|(?:^|\s)(bash|sh)\s+-[ce]\b|^\s*\$\s+\S/m },
  { id: 'ffmpeg', label: 'ffmpeg 音视频处理', re: /\bffmpeg\b/i },
  { id: 'pandoc', label: 'pandoc 文档转换', re: /\bpandoc\b/i },
  { id: 'libreoffice', label: 'LibreOffice（soffice）办公文档转换', re: /\blibreoffice\b|\bsoffice\b/i },
  { id: 'tesseract', label: 'Tesseract OCR', re: /\btesseract\b/i },
  { id: 'imagemagick', label: 'ImageMagick（convert/magick）', re: /\b(imagemagick|magick\b)/i },
  { id: 'docker', label: 'Docker 容器', re: /\bdocker\b/i },
  { id: 'git', label: 'git 仓库操作', re: /\bgit\s+(?:clone|checkout|commit|push|status|diff|branch)\b/i },
  { id: 'gh', label: 'GitHub CLI（gh）', re: /\bgh\s+(?:pr|issue|repo|auth|release)\b/i },
  { id: 'curl', label: 'curl / wget 发请求', re: /\b(curl|wget)\s/i },
  { id: 'jq', label: 'jq 处理 JSON', re: /\bjq\s+['".-]/i },
  { id: 'browser', label: '本地浏览器 / 网页应用自动化', re: /\b(localhost|127\.0\.0\.1|dev server|web app|browser automation)\b/i }
];

// 手机现有能力能替代的「任务意图」：命中说明这段依赖只是在做这些事，改走手机工具即可
const SUBSTITUTES = [
  { test: /\b(pdf|pypdf|pdfplumber|pdfminer|pdftotext|pdf-parse)\b|\.pdf\b/i, tool: 'read_office', note: '读/提取 PDF 文字与扫描件识图直接用 read_office（本机解析 + 视觉模型 OCR，支持分段续读）' },
  { test: /\b(docx|python-docx|docx2|openpyxl|xlsx|pptx|python-pptx|excel|word|powerpoint)\b/i, tool: 'read_office / save_file', note: '读 Word/Excel/PPT 用 read_office；生成或导出文档用 save_file' },
  { test: /\b(ocr|tesseract|image text|scanned|识图|识别文字)\b/i, tool: 'read_office（视觉识图）', note: '图片/扫描件文字识别由 read_office 走视觉模型 OCR（PaddleOCR-VL）' },
  { test: /\bweb[_ ]search\b|search the web|联网搜索|搜资料|上网查/i, tool: 'web_search', note: '联网查资料用 web_search，读网页正文用 fetch_webpage' },
  { test: /\b(screenshot|screen capture)\b|截图/i, tool: 'screencap', note: '截图用 screencap' },
  { test: /\b(reminder|schedule|cron)\b|定时|提醒/i, tool: 'schedule_task', note: '定时提醒/定时执行用 schedule_task' },
  { test: /\b(android|wechat)\b|手机|微信|无障碍/i, tool: 'control_phone', note: '操作手机上的 App 用 control_phone（无障碍/虚拟屏）' },
  { test: /\b(image generation|generate (?:an? )?image)\b|生成图片|画图|配图/i, tool: 'generate_image', note: '生成图片用 generate_image' },
  { test: /\b(file (?:read|write|save)|read (?:a |the )?file|save (?:to|as) (?:a )?file)\b|保存文件|导出文件/i, tool: 'read_file / write_file / save_file', note: '读写工作区文件用 read_file / write_file，保存到手机用 save_file' }
];

const BLOCKING_IDS = new Set(['playwright', 'docker', 'ffmpeg', 'gh', 'browser']);

function countHits(re, text) {
  const flags = re.flags.includes('g') ? re.flags : re.flags + 'g';
  const m = text.match(new RegExp(re.source, flags));
  return m ? m.length : 0;
}

// 分析 SKILL.md 正文 → { level, needs, mapped, summary, advice }
export function analyzeSkillText(text, name = '') {
  const t = String(text || '');
  const needs = [];
  for (const rule of NEED_RULES) {
    const hits = countHits(rule.re, t);
    if (hits > 0) needs.push({ id: rule.id, label: rule.label, hits });
  }
  const seenTools = new Set();
  const mapped = [];
  for (const sub of SUBSTITUTES) {
    if (!sub.test.test(t)) continue;
    const key = sub.tool.split(' ')[0];
    if (seenTools.has(key)) continue;
    seenTools.add(key);
    mapped.push({ tool: sub.tool, note: sub.note });
  }
  // 文档类技能：只要提到 Office/PDF 就算能被 read_office 替代（很多技能是「创建/编辑文档」而非只读）
  if (/\b(docx|xlsx|pptx|word|excel|powerpoint|pdf)\b/i.test(t) && !seenTools.has('read_office')) {
    seenTools.add('read_office');
    mapped.unshift({ tool: 'read_office / save_file', note: '读 Word/Excel/PPT/PDF 用 read_office（含扫描件视觉识图）；生成或导出 docx/xlsx/pdf 用 save_file' });
  }
  const hardBlocking = needs.filter(n => BLOCKING_IDS.has(n.id));
  const softNeeds = needs.filter(n => !BLOCKING_IDS.has(n.id));
  let level = 'native';
  if (hardBlocking.length) level = 'incompatible';
  else if (softNeeds.length) level = mapped.length ? 'adaptable' : 'incompatible';

  const needTxt = needs.map(n => n.label).join('、');
  let summary = '';
  if (level === 'native') summary = '纯说明/方法论文档，不依赖 Python/Node/浏览器等外部运行时，可直接用' + (name ? '（' + name + '）' : '');
  else if (level === 'adaptable') summary = '依赖外部运行时（' + softNeeds.map(n => n.label).join('、') + '），但它的目的能用手机现有工具完成：' + mapped.map(m => m.tool).join('、');
  else summary = '核心依赖手机没有也替代不了：' + (hardBlocking.length ? hardBlocking : softNeeds).map(n => n.label).join('、') + (mapped.length ? '（部分步骤可用手机工具替代：' + mapped.map(m => m.tool).join('、') + '）' : '');

  let advice = '';
  if (level === 'native') advice = '直接安装即可，按说明照做。';
  else if (level === 'adaptable') advice = '可以安装；执行时把依赖脚本的步骤转译成手机工具步骤（见 mapped），不执行原脚本。';
  else advice = '不要安装——装了也用不上。先按同类型找「不需要 Python/Playwright 等运行时」的技能（action=find_runnable）；找不到就如实告诉用户本机做不了，并说明原因。';

  return { ok: true, name, level, needs, mapped, needTxt, summary, advice };
}

// 给模型的「手机转译版做法」提示块
export function buildAdaptationNote(analysis) {
  if (!analysis || analysis.level !== 'adaptable') return '';
  const lines = [
    '【手机转译版做法】这份技能原文依赖：' + analysis.needs.map(n => n.label).join('、') + '。本机没有这些运行时，请按下面的对应关系、用手机现有工具来做：',
    ...analysis.mapped.map(m => '- ' + m.note + '（工具：' + m.tool + '）')
  ];
  lines.push('- 技能里的代码块 / 命令只是参考写法，不要照抄执行，也不要声称「已跑了脚本」。');
  lines.push('- 做完向用户说明：是按该技能的方法、用手机工具一步步完成的；哪一步无法在手机上等价做到，如实说明。');
  return lines.join('\n');
}
