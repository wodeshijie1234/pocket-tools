// Pure Model-Driven Animated GIF89a Sticker Renderer & Encoder

export const STICKER_BGS = [
  { id: 'white', label: '纯白' },
  { id: 'cream', label: '暖米' },
  { id: 'pop', label: '波普' },
  { id: 'gradient', label: '炫彩' }
];

export const CAPTION_THEMES = [
  { id: 'classic', label: '黑字白边', fill: '#14171c', stroke: '#ffffff' },
  { id: 'white', label: '白字黑边', fill: '#ffffff', stroke: '#111418' },
  { id: 'gold', label: '黄字黑边', fill: '#ffd43b', stroke: '#1a1204' },
  { id: 'crimson', label: '红字白边', fill: '#e63946', stroke: '#ffffff' }
];

export function sanitizeAiSvg(rawSvg) {
  let s = String(rawSvg || '').trim();
  const m = s.match(/<svg[\s\S]*<\/svg>/i);
  if (!m) return '';
  s = m[0]
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(?:xlink:)?href\s*=\s*["']\s*https?:[^"']*["']/gi, '');
  if (!/xmlns=/.test(s)) {
    s = s.replace(/<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  }
  return s;
}

export function loadSvgAsImage(svgText) {
  const clean = sanitizeAiSvg(svgText);
  if (!clean) return Promise.reject(new Error('模型未返回有效矢量画稿'));
  return new Promise((resolve, reject) => {
    const blob = new Blob([clean], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('SVG 渲染失败'));
    };
    img.src = url;
  });
}

export const ZIMAGE_DEFAULT_URL = 'https://itsupport.tail292872.ts.net';
export const ZIMAGE_DEFAULT_KEY = typeof __POCKET_ZIMAGE_KEY__ !== 'undefined' ? __POCKET_ZIMAGE_KEY__ : '';

export const ZIMAGE_RESOLUTIONS = [
  { id: '1024x1024', label: '1024×1024（方 · 推荐表情包）' },
  { id: '880x1184', label: '880×1184（竖 · 默认档）' },
  { id: '1184x880', label: '1184×880（横）' },
  { id: '1280x1280', label: '1280×1280（方高清）' },
  { id: '1920x1088', label: '1920×1088（直出最大横版）' },
  { id: '1088x1920', label: '1088×1920（直出最大竖版）' },
  { id: '2048x2048', label: '2048×2048（方 2K）' },
  { id: '2560x2560', label: '2560×2560（方 2.5K）' },
  { id: '3840x2176', label: '3840×2176（横 4K）' },
  { id: '2176x3840', label: '2176×3840（竖 4K）' }
];

export const MEME_EFFECTS = [
  { id: 'caption', label: '字幕动效' },
  { id: 'zoom', label: '镜头推进' },
  { id: 'still', label: '静态高清' }
];

export const DEFAULT_IMAGE_SKILL = `Expressive Chinese QQ/WeChat meme sticker, single clear centered subject filling the frame, vivid exaggerated hilarious facial expression, high quality, clean composition, no text, no watermark`;

export const DEFAULT_AGENT_DIRECTOR_SKILL = `你是中文 QQ/微信 热门表情包导演。严格忠实用户的提示词，绝不篡改用户想要的画风和主角（用户要真实猫就画真实搞笑猫特写、要3D卡通就画精致3D渲染、要熊猫头就画经典黑白熊猫头魔性脸），输出严格合法 JSON（不要任何解释）：
{"imagePrompt":"英文生图提示词","effect":"caption|zoom|still","topText":"","bottomText":"底部地道短配文(<=8字，贴合情绪，用户没要字也可留空)","captionTheme":"classic|white|gold|crimson","durationMs":960}
规则：
1. 必须生成【单张高质量、构图饱满、充满整个画面】的表情包主图，严禁画九宫格、四宫格、多格漫画或拼图！
2. 严禁在 imagePrompt 里要求画任何文字/汉字（中文配文由 bottomText 清晰渲染），保持主体表情极度夸张有戏、一眼看懂梗点；
3. effect 默认选 "caption"（画面 100% 稳固不抖动，底部配文弹跳出戏）；若无配文且适合特写拉近可用 "zoom"；不需要动效用 "still"。`;

export function isVideoGenModel(modelName) {
  return /(?:sora|veo|kling|wan2|wanx-?video|luma|vidu|seedance|cogvideo|hailuo|minimax.*video|runway|grok-?video|jimeng-?video)/i.test(String(modelName || ''));
}

export function buildAgentDirectorPrompt(targetFrames = 6) {
  if (targetFrames <= 1) return DEFAULT_AGENT_DIRECTOR_SKILL;
  const editCount = targetFrames - 1;
  return `你是中文 QQ/微信 动图表情包动画导演。我们采用「星型锚定多帧连拍」技术：先画第 1 帧高清基准图，再把第 1 帧作为参考图并行调用 ${editCount} 次图生图编辑，只微调局部动作和表情。
请严格忠实用户提示词（绝不篡改用户要的主角和画风），输出严格合法 JSON（不要任何解释）：
{"imagePrompt":"第1帧完整英文生图提示词（起势姿态，构图饱满充满画面，无文字，无多宫格）","editPrompts":[${Array.from({ length: editCount }, (_, i) => `"第${i + 2}帧英文局部动作编辑指令"`).join(',')}],"topText":"","bottomText":"底部地道短配文(<=8字，用户没要字也可留空)","captionTheme":"classic|white|gold|crimson","durationMs":${Math.round(targetFrames * 155)}}
核心要求：
1. imagePrompt 必须只画【单张高清满屏画面】（严禁九宫格/四宫格/拼图），严禁画面里出现文字；
2. editPrompts 必须正好有 ${editCount} 条，按时间顺序从第 2 帧递进到第 ${targetFrames} 帧，每条都用英文写清楚 "Keep the EXACT same characters, faces, clothing/fur, camera angle, lighting and background from the reference image. Change ONLY ..."，只描述这一帧相对第 1 帧的动作和表情变化（例如举起→蓄力→挥下→高潮表情→回落），让连续播放时像真实短视频一样丝滑！`;
}

export function buildFallbackEditPrompts(userPrompt, targetFrames = 6) {
  const count = Math.max(1, targetFrames - 1);
  const stages = [
    'slight start of motion, subtle anticipation expression, eyes widening slightly',
    'mid-action build-up, arms/body moving further into the pose, livelier facial expression',
    'stronger dynamic motion nearing the peak of the action, exaggerated expressive face',
    'peak climax of the action with maximum comic expression and energy',
    'follow-through motion right after the peak, playful reactive expression',
    'gentle easing back toward the resting pose, expressive finish',
    'smooth settle-down pose completing the natural motion loop'
  ];
  const out = [];
  for (let i = 0; i < count; i++) {
    const stageIdx = Math.min(stages.length - 1, Math.round((i / Math.max(1, count - 1)) * (stages.length - 1)));
    out.push(`Keep the EXACT same characters, faces, style, camera angle, lighting, and background from the reference image. Change ONLY the character's pose and facial expression to animation frame ${i + 2} of ${targetFrames} (${stages[stageIdx]}) for: ${userPrompt}. Full frame, no text, no borders.`);
  }
  return out;
}

export function parseAgentStickerPlan(rawText) {
  const obj = parseAiStickerJson(rawText);
  if (!obj || typeof obj.imagePrompt !== 'string' || !obj.imagePrompt.trim()) return null;
  const validEffect = MEME_EFFECTS.some(e => e.id === obj.effect) ? obj.effect : 'caption';
  const editPrompts = Array.isArray(obj.editPrompts)
    ? obj.editPrompts.map(s => String(s || '').trim()).filter(Boolean)
    : [];
  return {
    imagePrompt: obj.imagePrompt.trim(),
    editPrompts,
    effect: validEffect,
    topText: typeof obj.topText === 'string' ? obj.topText.trim().slice(0, 12) : '',
    bottomText: typeof obj.bottomText === 'string' ? obj.bottomText.trim().slice(0, 12) : '',
    bg: STICKER_BGS.some(b => b.id === obj.bg) ? obj.bg : 'white',
    captionTheme: CAPTION_THEMES.some(c => c.id === obj.captionTheme) ? obj.captionTheme : 'classic',
    particle: '',
    durationMs: Math.max(600, Math.min(2200, Number(obj.durationMs) || 960))
  };
}

export const DEFAULT_LLM_SKILL = `你是微信/QQ 逐帧动态 GIF 表情包设计师。完全根据用户提示词，输出一个合法 JSON（不要前后解释）：
{"topText":"顶部短词(可空)","bottomText":"底部配文(<=8字)","bg":"white|cream|pop|gradient","captionTheme":"classic|white|gold|crimson","particle":"1个贴合emoji或空","durationMs":880,"keyframes":[],"frames":["<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 512 512'>帧1</svg>","<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 512 512'>帧2</svg>","<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 512 512'>帧3</svg>","<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 512 512'>帧4</svg>"]}
要求：
1. frames 必须包含 4 个连续动作帧的 SVG（每帧真正改变角色的表情、眼神、手脚动作或特效，而不是整图平移抖动），keyframes 留空 []；
2. 每帧 SVG 透明背景，主体居中 y=90..410，粗描边 stroke="#181a1f" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"，严禁 <text>、<script> 或外链图片。`;

export function isImageGenModel(modelName) {
  return /(?:gpt-image|dall-e|flux|imagen|midjourney|cogview|sdxl|kolors|wanx|seedream|jimeng|recraft|ideogram|qwen-image|grok-2-image|flash-image|nano-banana)/i.test(String(modelName || ''));
}

export function inferEffectFromPrompt() {
  // Never shake the image! Default to rock-steady picture with crisp caption pop
  return 'caption';
}

export function keyframesForMemeEffect(effect = 'caption') {
  if (effect === 'zoom') {
    // Smooth, zero-jitter cinematic zoom-in (1.00 -> 1.08 -> 1.00), ZERO dx/dy shaking!
    return [
      { dx: 0, dy: 0, rot: 0, sx: 1.0, sy: 1.0, scale: 1, alpha: 1 },
      { dx: 0, dy: 0, rot: 0, sx: 1.08, sy: 1.08, scale: 1, alpha: 1 },
      { dx: 0, dy: 0, rot: 0, sx: 1.0, sy: 1.0, scale: 1, alpha: 1 }
    ];
  }
  // 'caption' and 'still': 100% rock-steady picture (ZERO dx, ZERO dy, ZERO shake!)
  return [{ dx: 0, dy: 0, rot: 0, sx: 1.0, sy: 1.0, scale: 1, alpha: 1 }];
}

export function inferKeyframesFromPrompt() {
  return keyframesForMemeEffect('caption');
}

/* ---------- 2x2 Animated Sprite Sheet Slicer & Auto Background Cutout ---------- */
function sampleCornerBg(data, w, h) {
  const pts = [
    [2, 2], [Math.max(0, w - 3), 2],
    [2, Math.max(0, h - 3)], [Math.max(0, w - 3), Math.max(0, h - 3)]
  ];
  let r = 0, g = 0, b = 0;
  for (const [x, y] of pts) {
    const i = (y * w + x) * 4;
    r += data[i]; g += data[i + 1]; b += data[i + 2];
  }
  return [Math.round(r / 4), Math.round(g / 4), Math.round(b / 4)];
}

function isBgColor(r, g, b, a, bgR, bgG, bgB, tol = 72) {
  if (a < 32) return true;
  const dist = Math.abs(r - bgR) + Math.abs(g - bgG) + Math.abs(b - bgB);
  if (dist <= tol) return true;
  if (bgR > 232 && bgG > 232 && bgB > 232 && r > 238 && g > 238 && b > 238) return true;
  return false;
}

// Flood-fill transparent removal starting from the outer edges so interior white (eyes/teeth) is preserved!
function floodRemoveOuterBg(canvas) {
  const w = canvas.width;
  const h = canvas.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const imgData = ctx.getImageData(0, 0, w, h);
  const d = imgData.data;
  const [bgR, bgG, bgB] = sampleCornerBg(d, w, h);

  const visited = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  let head = 0, tail = 0;

  const tryPush = (x, y) => {
    const idx = y * w + x;
    if (visited[idx]) return;
    const p = idx * 4;
    if (isBgColor(d[p], d[p + 1], d[p + 2], d[p + 3], bgR, bgG, bgB, 78)) {
      visited[idx] = 1;
      queue[tail++] = idx;
    }
  };

  for (let x = 0; x < w; x++) { tryPush(x, 0); tryPush(x, h - 1); }
  for (let y = 0; y < h; y++) { tryPush(0, y); tryPush(w - 1, y); }

  while (head < tail) {
    const idx = queue[head++];
    const x = idx % w;
    const y = (idx - x) / w;
    d[idx * 4 + 3] = 0;
    if (x > 0) tryPush(x - 1, y);
    if (x + 1 < w) tryPush(x + 1, y);
    if (y > 0) tryPush(x, y - 1);
    if (y + 1 < h) tryPush(x, y + 1);
  }

  // 1px soft de-halo fringe pass on pixels bordering transparent background for silky-smooth cartoon edges
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const idx = y * w + x;
      const p = idx * 4;
      if (d[p + 3] === 0) continue;
      const touchesBg =
        d[(idx - 1) * 4 + 3] === 0 || d[(idx + 1) * 4 + 3] === 0 ||
        d[(idx - w) * 4 + 3] === 0 || d[(idx + w) * 4 + 3] === 0;
      if (touchesBg) {
        const dist = Math.abs(d[p] - bgR) + Math.abs(d[p + 1] - bgG) + Math.abs(d[p + 2] - bgB);
        if (dist < 120) {
          d[p + 3] = Math.round((dist / 120) * 210);
        }
      }
    }
  }

  // Find tight foreground bounding box & horizontal centroid for rock-steady multi-frame alignment
  let minX = w, minY = h, maxX = -1, maxY = -1;
  let sumX = 0, fgCount = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (d[(y * w + x) * 4 + 3] > 28) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        sumX += x;
        fgCount++;
      }
    }
  }
  ctx.putImageData(imgData, 0, 0);
  if (maxX < minX || maxY < minY || !fgCount) {
    return { canvas, bbox: { x: 0, y: 0, w, h }, cx: w / 2, bottomY: h };
  }
  return {
    canvas,
    bbox: { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 },
    cx: sumX / fgCount,
    bottomY: maxY + 1
  };
}

function downsampleForAlign(canvas, s = 64) {
  const c = document.createElement('canvas');
  c.width = s;
  c.height = s;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(canvas, 0, 0, s, s);
  const d = ctx.getImageData(0, 0, s, s).data;
  const lum = new Uint8Array(s * s);
  const alp = new Uint8Array(s * s);
  for (let i = 0, p = 0; i < s * s; i++, p += 4) {
    lum[i] = (d[p] * 77 + d[p + 1] * 150 + d[p + 2] * 29) >> 8;
    alp[i] = d[p + 3];
  }
  return { lum, alp, s };
}

// 2D pixel-correlation registration: locks torso/head to Frame 0 with 0px jitter even when arms/props move!
function findOptimalShift(ref, cur, maxShift = 10) {
  const s = ref.s;
  const scoreAt = (ox, oy) => {
    let err = 0, cnt = 0;
    const y0 = Math.max(0, -oy), y1 = Math.min(s, s - oy);
    const x0 = Math.max(0, -ox), x1 = Math.min(s, s - ox);
    for (let y = y0; y < y1; y++) {
      const rRow = y * s;
      const cRow = (y + oy) * s;
      for (let x = x0; x < x1; x++) {
        const ri = rRow + x;
        const ci = cRow + x + ox;
        const aDiff = Math.abs(ref.alp[ri] - cur.alp[ci]);
        const bothFg = ref.alp[ri] > 32 && cur.alp[ci] > 32;
        const lDiff = bothFg ? Math.abs(ref.lum[ri] - cur.lum[ci]) : 0;
        err += aDiff * 1.6 + lDiff * 0.7;
        cnt++;
      }
    }
    const mean = cnt ? err / cnt : 1e9;
    return mean + 0.08 * (ox * ox + oy * oy);
  };

  let bestOx = 0, bestOy = 0, bestScore = scoreAt(0, 0);
  for (let oy = -maxShift; oy <= maxShift; oy += 2) {
    for (let ox = -maxShift; ox <= maxShift; ox += 2) {
      const sc = scoreAt(ox, oy);
      if (sc < bestScore) { bestScore = sc; bestOx = ox; bestOy = oy; }
    }
  }
  const cOx = bestOx, cOy = bestOy;
  for (let oy = cOy - 1; oy <= cOy + 1; oy++) {
    for (let ox = cOx - 1; ox <= cOx + 1; ox++) {
      if (Math.abs(ox) > maxShift || Math.abs(oy) > maxShift) continue;
      const sc = scoreAt(ox, oy);
      if (sc < bestScore) { bestScore = sc; bestOx = ox; bestOy = oy; }
    }
  }
  return { dx: -bestOx / s, dy: -bestOy / s };
}

function normalizeCellUniform(srcCanvas, uBox, outSize = 512, shiftDx = 0, shiftDy = 0) {
  const out = document.createElement('canvas');
  out.width = outSize;
  out.height = outSize;
  const ctx = out.getContext('2d');
  const maxDim = Math.max(1, uBox.w, uBox.h);
  const target = Math.round(outSize * 0.86);
  const scale = target / maxDim;
  const dw = Math.round(uBox.w * scale);
  const dh = Math.round(uBox.h * scale);
  const dx = Math.round((outSize - dw) / 2 + shiftDx);
  const dy = Math.round((outSize - dh) / 2 + shiftDy);
  ctx.drawImage(srcCanvas, uBox.x, uBox.y, uBox.w, uBox.h, dx, dy, dw, dh);
  return out;
}

function hasUniformSolidBg(data, w, h) {
  const pts = [
    [2, 2], [Math.max(0, w - 3), 2],
    [2, Math.max(0, h - 3)], [Math.max(0, w - 3), Math.max(0, h - 3)]
  ];
  const samples = pts.map(([x, y]) => {
    const i = (y * w + x) * 4;
    return [data[i], data[i + 1], data[i + 2]];
  });
  let maxDiff = 0;
  for (let i = 0; i < samples.length; i++) {
    for (let j = i + 1; j < samples.length; j++) {
      const diff = Math.abs(samples[i][0] - samples[j][0]) + Math.abs(samples[i][1] - samples[j][1]) + Math.abs(samples[i][2] - samples[j][2]);
      if (diff > maxDiff) maxDiff = diff;
    }
  }
  return maxDiff <= 48;
}

function detectGridSpriteSheet(work, imgData, srcW, srcH, bgR, bgG, bgB, gridN, solidBg) {
  if (srcW < gridN * 32 || srcH < gridN * 32) return null;
  // Measure gutter uniformity along the grid dividing lines (works for white gutters, dark divider lines, OR colored gutters!)
  const bandHalf = Math.max(2, Math.floor(srcW * 0.025));
  let gutterMatch = 0, gutterTot = 0;
  for (let g = 1; g < gridN; g++) {
    const gy = Math.round((srcH * g) / gridN);
    // Sample line's own median/first pixel color to detect uniform dividing lines even when !solidBg
    const rowRefP = (gy * srcW + Math.floor(srcW * 0.1)) * 4;
    const rRef = solidBg ? bgR : imgData[rowRefP];
    const gRef = solidBg ? bgG : imgData[rowRefP + 1];
    const bRef = solidBg ? bgB : imgData[rowRefP + 2];
    for (let y = Math.max(0, gy - bandHalf); y <= Math.min(srcH - 1, gy + bandHalf); y++) {
      for (let x = 0; x < srcW; x += 2) {
        const p = (y * srcW + x) * 4;
        gutterTot++;
        if (isBgColor(imgData[p], imgData[p + 1], imgData[p + 2], imgData[p + 3], rRef, gRef, bRef, 82)) gutterMatch++;
      }
    }
    const gx = Math.round((srcW * g) / gridN);
    const colRefP = (Math.floor(srcH * 0.1) * srcW + gx) * 4;
    const crRef = solidBg ? bgR : imgData[colRefP];
    const cgRef = solidBg ? bgG : imgData[colRefP + 1];
    const cbRef = solidBg ? bgB : imgData[colRefP + 2];
    for (let x = Math.max(0, gx - bandHalf); x <= Math.min(srcW - 1, gx + bandHalf); x++) {
      for (let y = 0; y < srcH; y += 2) {
        const p = (y * srcW + x) * 4;
        gutterTot++;
        if (isBgColor(imgData[p], imgData[p + 1], imgData[p + 2], imgData[p + 3], crRef, cgRef, cbRef, 82)) gutterMatch++;
      }
    }
  }
  const gutterRatio = gutterTot ? gutterMatch / gutterTot : 0;
  const minRatio = gridN === 3 ? 0.48 : 0.54;
  if (gutterRatio < minRatio) return null;

  const cellW = Math.floor(srcW / gridN);
  const cellH = Math.floor(srcH / gridN);
  const padX = Math.max(2, Math.floor(cellW * 0.045));
  const padY = Math.max(2, Math.floor(cellH * 0.045));
  const coords = [];
  for (let row = 0; row < gridN; row++) {
    for (let col = 0; col < gridN; col++) {
      const qx = col * cellW;
      const qy = row * cellH;
      if (solidBg) {
        let fg = 0, tot = 0;
        for (let y = qy + padY; y < qy + cellH - padY; y += 3) {
          for (let x = qx + padX; x < qx + cellW - padX; x += 3) {
            const p = (y * srcW + x) * 4;
            tot++;
            if (!isBgColor(imgData[p], imgData[p + 1], imgData[p + 2], imgData[p + 3], bgR, bgG, bgB, 72)) fg++;
          }
        }
        if (!tot || fg / tot < 0.015) return null;
      }
      coords.push([qx, qy]);
    }
  }

  const cw = Math.max(16, cellW - padX * 2);
  const ch = Math.max(16, cellH - padY * 2);
  if (!solidBg) {
    // Colored/scene grid cells: slice cleanly edge-to-edge with zero white border!
    const frames = coords.map(([qx, qy]) => {
      const cell = document.createElement('canvas');
      cell.width = 512;
      cell.height = 512;
      cell.getContext('2d').drawImage(work, qx + padX, qy + padY, cw, ch, 0, 0, 512, 512);
      return cell;
    });
    return { frames, isSpriteSheet: true, hasCutout: false, gridN };
  }

  const cells = [];
  for (const [qx, qy] of coords) {
    const cell = document.createElement('canvas');
    cell.width = cw;
    cell.height = ch;
    cell.getContext('2d').drawImage(work, qx + padX, qy + padY, cw, ch, 0, 0, cw, ch);
    cells.push(floodRemoveOuterBg(cell));
  }
  const refSmall = downsampleForAlign(cells[0].canvas, 64);
  const shifts = [{ dx: 0, dy: 0 }];
  for (let i = 1; i < cells.length; i++) {
    const curSmall = downsampleForAlign(cells[i].canvas, 64);
    shifts.push(findOptimalShift(refSmall, curSmall, 10));
  }
  const b0 = cells[0].bbox;
  const padBox = Math.round(Math.max(b0.w, b0.h) * 0.1);
  const ux = Math.max(0, b0.x - padBox);
  const uy = Math.max(0, b0.y - padBox);
  const uBox = {
    x: ux,
    y: uy,
    w: Math.max(1, Math.min(cw - ux, b0.w + padBox * 2)),
    h: Math.max(1, Math.min(ch - uy, b0.h + padBox * 2))
  };
  const frames = cells.map((res, i) => normalizeCellUniform(res.canvas, uBox, 512, shifts[i].dx * 512, shifts[i].dy * 512));
  return { frames, isSpriteSheet: true, hasCutout: true, gridN };
}

export function extractAnimatedStickerFrames(img) {
  const srcW = Math.min(1024, img.naturalWidth || img.width || 512);
  const srcH = Math.min(1024, img.naturalHeight || img.height || 512);
  const work = document.createElement('canvas');
  work.width = srcW;
  work.height = srcH;
  const wctx = work.getContext('2d', { willReadFrequently: true });
  wctx.drawImage(img, 0, 0, srcW, srcH);

  const imgData = wctx.getImageData(0, 0, srcW, srcH).data;
  const [bgR, bgG, bgB] = sampleCornerBg(imgData, srcW, srcH);
  const solidBg = hasUniformSolidBg(imgData, srcW, srcH);

  // ALWAYS check 3x3 and 2x2 grids even if the image has colored/scene cell backgrounds!
  const g3 = detectGridSpriteSheet(work, imgData, srcW, srcH, bgR, bgG, bgB, 3, solidBg);
  if (g3) return g3;
  const g2 = detectGridSpriteSheet(work, imgData, srcW, srcH, bgR, bgG, bgB, 2, solidBg);
  if (g2) return g2;

  if (solidBg) {
    const { canvas: cleanSingle, bbox } = floodRemoveOuterBg(work);
    return {
      frames: [normalizeCellUniform(cleanSingle, bbox, 512, 0, 0)],
      isSpriteSheet: false,
      hasCutout: true,
      gridN: 1
    };
  }
  return { frames: [work], isSpriteSheet: false, hasCutout: false, gridN: 1 };
}

export function imageToPngBase64(img, maxSide = 768) {
  const w = img.naturalWidth || img.width || 512;
  const h = img.naturalHeight || img.height || 512;
  const side = Math.min(maxSide, Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = side;
  c.height = side;
  const ctx = c.getContext('2d');
  // Center-crop square so /images/edits always gets a clean 1:1 PNG
  const crop = Math.min(w, h);
  const sx = Math.floor((w - crop) / 2);
  const sy = Math.floor((h - crop) / 2);
  ctx.drawImage(img, sx, sy, crop, crop, 0, 0, side, side);
  return c.toDataURL('image/png').split(',')[1] || '';
}

// Micro-stabilize Star-Anchor edited frames against Frame 1 (corrects small camera drift with 1.05x overscan -> 0px white border!)
export function alignFramesToAnchor(images, outSize = 512) {
  if (!Array.isArray(images) || !images.length) return [];
  const toCanvas = (img, shiftX = 0, shiftY = 0) => {
    const c = document.createElement('canvas');
    c.width = outSize;
    c.height = outSize;
    const ctx = c.getContext('2d');
    const w = img.naturalWidth || img.width || outSize;
    const h = img.naturalHeight || img.height || outSize;
    const crop = Math.min(w, h);
    const sx = Math.floor((w - crop) / 2);
    const sy = Math.floor((h - crop) / 2);
    const overscan = 1.05;
    const dw = Math.round(outSize * overscan);
    const dh = Math.round(outSize * overscan);
    const dx = Math.round((outSize - dw) / 2 + shiftX);
    const dy = Math.round((outSize - dh) / 2 + shiftY);
    ctx.drawImage(img, sx, sy, crop, crop, dx, dy, dw, dh);
    return c;
  };

  const base = toCanvas(images[0], 0, 0);
  if (images.length === 1) return [base];
  const refSmall = downsampleForAlign(base, 64);
  const out = [base];
  const maxPx = Math.round(outSize * 0.024);
  for (let i = 1; i < images.length; i++) {
    const raw = toCanvas(images[i], 0, 0);
    const curSmall = downsampleForAlign(raw, 64);
    const shift = findOptimalShift(refSmall, curSmall, 3);
    const clampedX = Math.max(-maxPx, Math.min(maxPx, Math.round(shift.dx * outSize)));
    const clampedY = Math.max(-maxPx, Math.min(maxPx, Math.round(shift.dy * outSize)));
    out.push(toCanvas(images[i], clampedX, clampedY));
  }
  return out;
}

// Extract continuous high-FPS frames from a generated video URL into 360x360 canvases (full 5.2s capture, zero seek-0 hang!)
export async function extractVideoFramesToCanvases(videoUrl, targetFrames = 48, onProgress = null) {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    video.crossOrigin = 'anonymous';
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    const cleanup = () => {
      video.onloadeddata = null;
      video.onerror = null;
      video.removeAttribute('src');
      try { video.load(); } catch { /* ignore */ }
    };
    const timer = setTimeout(() => { cleanup(); reject(new Error('视频解码超时')); }, 60000);
    video.onerror = () => { clearTimeout(timer); cleanup(); reject(new Error('视频加载失败')); };
    video.onloadeddata = async () => {
      try {
        const rawDur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 3.0;
        const dur = Math.min(5.2, Math.max(0.6, rawDur));
        const vw = video.videoWidth || 360;
        const vh = video.videoHeight || 360;
        const side = Math.min(vw, vh);
        const sx = Math.floor((vw - side) / 2);
        const sy = Math.floor((vh - side) / 2);
        const outSide = 360;
        const frames = [];
        const maxT = Math.max(0, dur - 0.04);
        for (let i = 0; i < targetFrames; i++) {
          const t = targetFrames > 1 ? (i / (targetFrames - 1)) * maxT : 0;
          // CRITICAL: if currentTime is already at t (especially i=0 where currentTime===0), WebView won't fire 'seeked'!
          if (Math.abs((video.currentTime || 0) - t) >= 0.005) {
            await new Promise(res => {
              let done = false;
              const finish = () => {
                if (done) return;
                done = true;
                clearTimeout(seekTimer);
                video.removeEventListener('seeked', finish);
                res();
              };
              const seekTimer = setTimeout(finish, 1500);
              video.addEventListener('seeked', finish);
              try { video.currentTime = t; } catch { finish(); }
            });
          }
          const c = document.createElement('canvas');
          c.width = outSide;
          c.height = outSide;
          c.getContext('2d').drawImage(video, sx, sy, side, side, 0, 0, outSide, outSide);
          frames.push(c);
          if (onProgress && (i % 6 === 0 || i === targetFrames - 1)) onProgress(i + 1, targetFrames);
        }
        clearTimeout(timer);
        cleanup();
        resolve(frames);
      } catch (err) {
        clearTimeout(timer);
        cleanup();
        reject(err);
      }
    };
    video.src = videoUrl;
  });
}

export function parseAiStickerResult(rawText) {
  const parsed = parseAiStickerJson(rawText);
  if (parsed && (parsed.svg || Array.isArray(parsed.frames))) return parsed;
  // Resilient fallback: if model output raw <svg>...</svg> directly without JSON wrapper
  const cleanSvg = sanitizeAiSvg(rawText);
  if (cleanSvg) return { svg: cleanSvg };
  return null;
}

export function parseAiStickerJson(rawText) {
  const txt = String(rawText || '').trim();
  const fenced = txt.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : txt;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    return null;
  }
}

function drawBackground(ctx, size, bgId, phase) {
  ctx.clearRect(0, 0, size, size);
  if (bgId === 'cream') {
    ctx.fillStyle = '#fff9ec';
    ctx.fillRect(0, 0, size, size);
    return;
  }
  if (bgId === 'gradient') {
    const g = ctx.createLinearGradient(0, 0, size, size);
    g.addColorStop(0, '#fff3d6');
    g.addColorStop(0.5, '#ffe1ec');
    g.addColorStop(1, '#d8f3ff');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
    return;
  }
  if (bgId === 'pop') {
    ctx.fillStyle = '#fff7e0';
    ctx.fillRect(0, 0, size, size);
    ctx.save();
    ctx.translate(size / 2, size / 2);
    ctx.rotate(phase * 0.15);
    const rays = 14;
    ctx.fillStyle = 'rgba(245, 158, 11, 0.14)';
    for (let i = 0; i < rays; i++) {
      const a0 = (i / rays) * Math.PI * 2;
      const a1 = ((i + 0.45) / rays) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, size * 0.8, a0, a1);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
    return;
  }
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, size, size);
}

function drawOutlinedText(ctx, text, x, y, maxWidth, fontSize, theme) {
  if (!text) return;
  ctx.save();
  ctx.font = `900 ${fontSize}px "PingFang SC","Microsoft YaHei","Noto Sans SC",sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(8, Math.round(fontSize * 0.22));
  ctx.strokeStyle = theme.stroke;
  ctx.fillStyle = theme.fill;
  ctx.strokeText(text, x, y, maxWidth);
  ctx.fillText(text, x, y, maxWidth);
  ctx.restore();
}

// Interpolate model-generated keyframes [{ dx, dy, rot, scale, alpha }] smoothly across phase [0..1)
function sampleKeyframe(keyframes, phase) {
  if (!Array.isArray(keyframes) || !keyframes.length) {
    return { dx: 0, dy: 0, rot: 0, sx: 1, sy: 1, scale: 1, alpha: 1 };
  }
  if (keyframes.length === 1) {
    const k = keyframes[0];
    return {
      dx: Number(k.dx) || 0,
      dy: Number(k.dy) || 0,
      rot: Number(k.rot) || 0,
      sx: Number(k.sx) > 0 ? Number(k.sx) : 1,
      sy: Number(k.sy) > 0 ? Number(k.sy) : 1,
      scale: Number(k.scale) > 0 ? Number(k.scale) : 1,
      alpha: Number(k.alpha) > 0 ? Math.min(1, Number(k.alpha)) : 1
    };
  }
  const pos = phase * keyframes.length;
  const i0 = Math.floor(pos) % keyframes.length;
  const i1 = (i0 + 1) % keyframes.length;
  const t = pos - Math.floor(pos);
  const a = keyframes[i0] || {};
  const b = keyframes[i1] || {};
  const lerp = (v0, v1, def) => (Number(v0 ?? def) * (1 - t)) + (Number(v1 ?? def) * t);
  return {
    dx: lerp(a.dx, b.dx, 0),
    dy: lerp(a.dy, b.dy, 0),
    rot: lerp(a.rot, b.rot, 0),
    sx: Math.max(0.7, Math.min(1.3, lerp(a.sx, b.sx, 1))),
    sy: Math.max(0.7, Math.min(1.3, lerp(a.sy, b.sy, 1))),
    scale: Math.max(0.5, Math.min(1.4, lerp(a.scale, b.scale, 1))),
    alpha: Math.max(0.2, Math.min(1, lerp(a.alpha, b.alpha, 1)))
  };
}

export function renderStickerFrame(canvas, opts, phase = 0) {
  const size = opts.size || 512;
  if (canvas.width !== size) canvas.width = size;
  if (canvas.height !== size) canvas.height = size;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  const bgId = opts.bg || 'white';
  const theme = CAPTION_THEMES.find(t => t.id === opts.captionTheme) || CAPTION_THEMES[0];
  const fontScale = opts.fontSize === 'sm' ? 0.084 : (opts.fontSize === 'lg' ? 0.12 : 0.102);
  const fontSize = Math.round(size * fontScale);
  const topTxt = String(opts.topText || '').trim();
  const botTxt = String(opts.bottomText || '').trim();

  drawBackground(ctx, size, bgId, phase);

  // Support seamless ping-pong multi-frame sequence (0->1->2->3->2->1) so loops feel fluid without snap-back jerk!
  const safePhase = (((Number(phase) || 0) % 1) + 1) % 1;
  const rawFrames = (Array.isArray(opts.aiFrames) && opts.aiFrames.length ? opts.aiFrames : (opts.aiImage ? [opts.aiImage] : [])).filter(Boolean);
  const frames = (rawFrames.length >= 3 && opts.pingPong !== false)
    ? [...rawFrames, ...rawFrames.slice(1, -1).reverse()]
    : rawFrames;
  if (frames.length) {
    const fIdx = Math.min(frames.length - 1, Math.floor(safePhase * frames.length));
    const img = frames[fIdx];
    const hasKeyframes = Array.isArray(opts.keyframes) && opts.keyframes.length > 0;
    const kf = (rawFrames.length >= 2 && !hasKeyframes)
      ? { dx: 0, dy: 0, rot: 0, sx: 1, sy: 1, scale: 1, alpha: 1 }
      : sampleKeyframe(opts.keyframes, safePhase);
    const fullBleed = opts.fullBleed === true;
    const hasCaptionShift = (!fullBleed && botTxt) ? -Math.round(size * 0.05) : 0;
    const drawSize = fullBleed ? size : Math.round(size * (botTxt ? 0.86 : 0.96));
    const scaleUnit = size / 512;

    ctx.save();
    if (fullBleed) {
      // Full-bleed edge-to-edge rendering (0px white border around all 4 sides!)
      ctx.translate(size / 2 + kf.dx * scaleUnit, size / 2 + kf.dy * scaleUnit);
      if (kf.rot) ctx.rotate((kf.rot * Math.PI) / 180);
      ctx.scale(kf.scale * kf.sx, kf.scale * kf.sy);
      ctx.globalAlpha = kf.alpha;
      ctx.drawImage(img, -drawSize / 2, -drawSize / 2, drawSize, drawSize);
    } else {
      const anchorY = size / 2 + hasCaptionShift + drawSize / 2;
      ctx.translate(size / 2 + kf.dx * scaleUnit, anchorY + kf.dy * scaleUnit);
      if (kf.rot) ctx.rotate((kf.rot * Math.PI) / 180);
      ctx.scale(kf.scale * kf.sx, kf.scale * kf.sy);
      ctx.globalAlpha = kf.alpha;
      ctx.drawImage(img, -drawSize / 2, -drawSize, drawSize, drawSize);
    }
    ctx.restore();
  }

  const captionPop = opts.effect === 'caption' ? (1 + 0.08 * Math.sin(safePhase * Math.PI * 2)) : 1;
  if (topTxt) {
    ctx.save();
    ctx.translate(size / 2, size * 0.11);
    if (captionPop !== 1) ctx.scale(captionPop, captionPop);
    drawOutlinedText(ctx, topTxt, 0, 0, size * 0.9, fontSize, theme);
    ctx.restore();
  }
  if (botTxt) {
    ctx.save();
    ctx.translate(size / 2, size * 0.89);
    if (captionPop !== 1) ctx.scale(captionPop, captionPop);
    drawOutlinedText(ctx, botTxt, 0, 0, size * 0.9, fontSize, theme);
    ctx.restore();
  }
  return canvas;
}

/* ---------- Pure-JS Adaptive 256-Color Median-Cut GIF89a Encoder ---------- */
function buildAdaptivePalette(frameRgbas) {
  // 5-bit per channel histogram (32*32*32 = 32768 bins) across all frames for studio-quality GIF color fidelity
  const counts = new Int32Array(32768);
  for (const rgba of frameRgbas) {
    for (let i = 0; i < rgba.length; i += 8) {
      if (rgba[i + 3] < 128) continue;
      const bin = ((rgba[i] >> 3) << 10) | ((rgba[i + 1] >> 3) << 5) | (rgba[i + 2] >> 3);
      counts[bin]++;
    }
  }

  const entries = [];
  for (let bin = 0; bin < 32768; bin++) {
    const c = counts[bin];
    if (c > 0) {
      entries.push({
        r: ((bin >> 10) & 31) * 8 + 4,
        g: ((bin >> 5) & 31) * 8 + 4,
        b: (bin & 31) * 8 + 4,
        c
      });
    }
  }

  // Median-cut into up to 254 adaptive buckets (+ pure white & pure black reserved)
  const boxes = entries.length ? [entries] : [];
  while (boxes.length < 254 && boxes.length > 0) {
    let bestIdx = -1, bestSpan = -1, bestAxis = 'r';
    for (let i = 0; i < boxes.length; i++) {
      const box = boxes[i];
      if (box.length <= 1) continue;
      let r0 = 255, r1 = 0, g0 = 255, g1 = 0, b0 = 255, b1 = 0;
      for (const e of box) {
        if (e.r < r0) r0 = e.r; if (e.r > r1) r1 = e.r;
        if (e.g < g0) g0 = e.g; if (e.g > g1) g1 = e.g;
        if (e.b < b0) b0 = e.b; if (e.b > b1) b1 = e.b;
      }
      const sr = r1 - r0, sg = g1 - g0, sb = b1 - b0;
      const span = Math.max(sr, sg, sb);
      if (span > bestSpan) {
        bestSpan = span;
        bestIdx = i;
        bestAxis = sr >= sg && sr >= sb ? 'r' : (sg >= sb ? 'g' : 'b');
      }
    }
    if (bestIdx === -1 || bestSpan <= 0) break;
    const box = boxes[bestIdx];
    box.sort((a, b) => a[bestAxis] - b[bestAxis]);
    let total = 0;
    for (const e of box) total += e.c;
    let acc = 0, split = 1;
    for (let i = 0; i < box.length - 1; i++) {
      acc += box[i].c;
      if (acc >= total / 2) { split = i + 1; break; }
    }
    boxes.splice(bestIdx, 1, box.slice(0, split), box.slice(split));
  }

  const pal = new Uint8Array(256 * 3);
  // Index 0 = pure white, Index 1 = crisp dark outline
  pal[0] = 255; pal[1] = 255; pal[2] = 255;
  pal[3] = 20; pal[4] = 22; pal[5] = 26;
  let palCount = 2;
  for (const box of boxes) {
    if (palCount >= 256) break;
    let sr = 0, sg = 0, sb = 0, sc = 0;
    for (const e of box) { sr += e.r * e.c; sg += e.g * e.c; sb += e.b * e.c; sc += e.c; }
    if (!sc) continue;
    pal[palCount * 3] = Math.round(sr / sc);
    pal[palCount * 3 + 1] = Math.round(sg / sc);
    pal[palCount * 3 + 2] = Math.round(sb / sc);
    palCount++;
  }
  return { pal, palCount };
}

function quantizeFrameWithPalette(rgba, pal, palCount, lut, width = 320) {
  const n = rgba.length >> 2;
  const out = new Uint8Array(n);
  // Subtle 2x2 Bayer ordered dither (+/-3) eliminates smooth shading banding without adding grain to flat comic fills
  const bayer = [-3, 2, 3, -2];
  const clamp = v => (v < 0 ? 0 : (v > 255 ? 255 : v));
  for (let p = 0, i = 0; p < n; p++, i += 4) {
    if (rgba[i + 3] < 128) { out[p] = 0; continue; }
    const x = p % width;
    const y = (p - x) / width;
    const d = bayer[((y & 1) << 1) | (x & 1)];
    const r = clamp(rgba[i] + d);
    const g = clamp(rgba[i + 1] + d);
    const b = clamp(rgba[i + 2] + d);
    const bin = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    let idx = lut[bin];
    if (idx === -1) {
      let best = 0, bestDist = 1e9;
      for (let k = 0; k < palCount; k++) {
        const dr = r - pal[k * 3];
        const dg = g - pal[k * 3 + 1];
        const db = b - pal[k * 3 + 2];
        const dist = dr * dr * 2 + dg * dg * 4 + db * db;
        if (dist < bestDist) { bestDist = dist; best = k; }
      }
      idx = best;
      lut[bin] = idx;
    }
    out[p] = idx;
  }
  return out;
}

function lzwEncode(indices, minCodeSize = 8) {
  const clearCode = 1 << minCodeSize;
  const eoiCode = clearCode + 1;
  let codeSize = minCodeSize + 1;
  let nextCode = eoiCode + 1;
  const dict = new Int32Array(4096 * 256);
  dict.fill(-1);

  const out = [];
  let bitBuf = 0;
  let bitCount = 0;
  const emit = code => {
    bitBuf |= (code << bitCount);
    bitCount += codeSize;
    while (bitCount >= 8) {
      out.push(bitBuf & 0xff);
      bitBuf >>= 8;
      bitCount -= 8;
    }
  };

  emit(clearCode);
  let prefix = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i];
    const key = (prefix << 8) | k;
    const found = dict[key];
    if (found !== -1) {
      prefix = found;
    } else {
      emit(prefix);
      if (nextCode < 4096) {
        dict[key] = nextCode++;
        if (nextCode > (1 << codeSize) && codeSize < 12) codeSize++;
      } else {
        emit(clearCode);
        dict.fill(-1);
        codeSize = minCodeSize + 1;
        nextCode = eoiCode + 1;
      }
      prefix = k;
    }
  }
  emit(prefix);
  emit(eoiCode);
  if (bitCount > 0) out.push(bitBuf & 0xff);

  const blocks = [minCodeSize];
  for (let i = 0; i < out.length; i += 255) {
    const len = Math.min(255, out.length - i);
    blocks.push(len);
    for (let j = 0; j < len; j++) blocks.push(out[i + j]);
  }
  blocks.push(0);
  return blocks;
}

export function encodeStickerGifBlob(opts, frameCount = 10, delayCs = 9, size = 320) {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d', { willReadFrequently: true });

  // Render all frames first so we can build a crisp 256-color adaptive palette tailored to this sticker
  const frameRgbas = [];
  for (let f = 0; f < frameCount; f++) {
    const phase = f / frameCount;
    renderStickerFrame(c, { ...opts, size }, phase);
    frameRgbas.push(new Uint8ClampedArray(ctx.getImageData(0, 0, size, size).data));
  }

  const { pal, palCount } = buildAdaptivePalette(frameRgbas);
  const lut = new Int16Array(32768);
  lut.fill(-1);

  const bytes = [];
  const pushStr = s => { for (let i = 0; i < s.length; i++) bytes.push(s.charCodeAt(i)); };
  const pushU16 = v => { bytes.push(v & 0xff, (v >> 8) & 0xff); };

  pushStr('GIF89a');
  pushU16(size);
  pushU16(size);
  bytes.push(0xf7, 0, 0);
  for (let i = 0; i < pal.length; i++) bytes.push(pal[i]);

  pushStr('!');
  bytes.push(0xff, 0x0b);
  pushStr('NETSCAPE2.0');
  bytes.push(0x03, 0x01, 0x00, 0x00, 0x00);

  for (let f = 0; f < frameCount; f++) {
    const indexed = quantizeFrameWithPalette(frameRgbas[f], pal, palCount, lut, size);
    const lzw = lzwEncode(indexed, 8);

    bytes.push(0x21, 0xf9, 0x04, 0x04);
    pushU16(delayCs);
    bytes.push(0x00, 0x00);

    bytes.push(0x2c);
    pushU16(0);
    pushU16(0);
    pushU16(size);
    pushU16(size);
    bytes.push(0x00);
    for (let i = 0; i < lzw.length; i++) bytes.push(lzw[i]);
  }
  bytes.push(0x3b);
  return new Blob([new Uint8Array(bytes)], { type: 'image/gif' });
}
