// 应用图标生成：统一以「极光声塔 / Aurora Bars」为品牌标识（应用名保持「口袋妖怪」）
const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');

const root = path.resolve(__dirname, '..');
const res = path.join(root, 'android/app/src/main/res');
const out = path.join(root, 'branding');
fs.mkdirSync(out, { recursive: true });

const sourcePath = path.join(root, 'release/aurora-logos/no19-aurora-bars.svg');
const sourceSvg = fs.readFileSync(sourcePath, 'utf8');
const inner = sourceSvg.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '').trim();
const defs = inner.match(/<defs>[\s\S]*?<\/defs>/)[0];
// 去掉整块背景与光晕，只留下 5 根声波条（用于自适应前景、单色图标与通知图标）
const content = inner
  .replace(defs, '')
  .replace(/<rect[^>]*fill="url\(#a19bg\)"[^>]*\/>\r?\n?/, '')
  .replace(/<rect[^>]*fill="url\(#a19glow\)"[^>]*\/>\r?\n?/, '')
  .trim();

const doc = (px, viewBox, body) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="${viewBox}">\n${defs}\n${body}\n</svg>`;

// 声波条几何（120 画布）：中心 x=60，5 根等距，中间最高，两侧递减
const BARS = [
  { x: 27.2, y: 50, w: 8.6, h: 20 },
  { x: 41.45, y: 37.5, w: 8.6, h: 45 },
  { x: 55.7, y: 25, w: 8.6, h: 70 },
  { x: 69.95, y: 37.5, w: 8.6, h: 45 },
  { x: 84.2, y: 50, w: 8.6, h: 20 }
];

// Android 自适应图标：可视安全圆半径 33（108 单位画布），声波条按 K 缩放居中
const K = 0.8;
const adaptiveContent = `<g transform="translate(54 54) scale(${K}) translate(-60 -60)">\n${content}\n</g>`;
const bgRect = '<rect width="108" height="108" fill="url(#a19bg)"/>\n<rect width="108" height="108" fill="url(#a19glow)"/>';
const adaptiveSvg = doc(432, '0 0 108 108', `${bgRect}\n${adaptiveContent}`);
const foregroundSvg = doc(432, '0 0 108 108', adaptiveContent);
const roundSvg = doc(1024, '0 0 120 120',
  `<rect width="120" height="120" rx="60" fill="url(#a19bg)"/>\n<rect width="120" height="120" rx="60" fill="url(#a19glow)"/>\n${content}`);
const roundedSvg = sourceSvg.replace('width="120" height="120"', 'width="1024" height="1024"');

const bgVector = '<shape xmlns:android="http://schemas.android.com/apk/res/android" android:shape="rectangle"><gradient android:angle="270" android:startColor="#151D2D" android:centerColor="#0F1624" android:endColor="#0A0F19"/></shape>';
// 单个全出血前景避免启动器分层位移时出现拼缝
const fgVector = '<bitmap xmlns:android="http://schemas.android.com/apk/res/android" android:src="@drawable/pocket_photo" android:gravity="fill" android:filter="true"/>';

function vector(body, dp = 108, viewport = 108) {
  return '<?xml version="1.0" encoding="utf-8"?>\n' +
    '<vector xmlns:android="http://schemas.android.com/apk/res/android"\n' +
    '    android:width="' + dp + 'dp" android:height="' + dp + 'dp"\n' +
    '    android:viewportWidth="' + viewport + '" android:viewportHeight="' + viewport + '">\n' +
    body + '\n</vector>\n';
}

const f2 = n => Number(n.toFixed(2));
function roundRectPath(x, y, w, h, r) {
  return `M${f2(x + r)} ${f2(y)} h${f2(w - 2 * r)} a${f2(r)} ${f2(r)} 0 0 1 ${f2(r)} ${f2(r)} v${f2(h - 2 * r)} a${f2(r)} ${f2(r)} 0 0 1 ${-f2(r)} ${f2(r)} h${-f2(w - 2 * r)} a${f2(r)} ${f2(r)} 0 0 1 ${-f2(r)} ${-f2(r)} v${-f2(h - 2 * r)} a${f2(r)} ${f2(r)} 0 0 1 ${f2(r)} ${-f2(r)} Z`;
}
function barsPaths(map) {
  return BARS.map(b => {
    const p = map(b);
    return '  <path android:pathData="' + roundRectPath(p.x, p.y, p.w, p.h, p.r) + '" android:fillColor="#FFFFFFFF"/>';
  }).join('\n');
}

// 单色主题图标：5 根声波条剪影（108 画布，与自适应前景同一 K 映射）
const to108 = b => ({ x: 54 + (b.x - 60) * K, y: 54 + (b.y - 60) * K, w: b.w * K, h: b.h * K, r: (b.w / 2) * K });
const monochrome = vector(barsPaths(to108));

// 状态栏通知小图标（24dp）：同一构型等比缩到 24 画布
const to24 = b => ({ x: 12 + (b.x - 60) * 0.26, y: 12 + (b.y - 60) * 0.26, w: b.w * 0.26, h: b.h * 0.26, r: (b.w / 2) * 0.26 });
const task = vector(barsPaths(to24), 24, 24);

async function main() {
  const icon = await sharp(Buffer.from(roundedSvg)).png().toBuffer();
  const round = await sharp(Buffer.from(roundSvg)).png().toBuffer();
  const fg = await sharp(Buffer.from(foregroundSvg)).png().toBuffer();

  // 全出血 432 画布 + 四周复制延展 108 → 648 (108dp 图层，4x)
  const central = await sharp(Buffer.from(adaptiveSvg)).png().toBuffer();
  const draw = path.join(res, 'drawable-nodpi');
  fs.mkdirSync(draw, { recursive: true });
  await sharp(central).extend({ top: 108, left: 108, bottom: 108, right: 108, extendWith: 'copy' })
    .webp({ quality: 96 }).toFile(path.join(draw, 'pocket_photo.webp'));

  // Web / 应用内品牌标识：直接使用极光声塔矢量源
  fs.writeFileSync(path.join(out, 'aurora-source.svg'), sourceSvg);
  fs.writeFileSync(path.join(out, 'icon.svg'), sourceSvg);
  fs.writeFileSync(path.join(root, 'android-ui/public/app-icon.svg'), sourceSvg);
  fs.writeFileSync(path.join(root, 'android-ui/public/favicon.svg'), sourceSvg);
  fs.writeFileSync(path.join(out, '口袋妖怪-icon.png'), icon);

  fs.writeFileSync(path.join(res, 'drawable/ic_brand.xml'), fgVector);
  fs.writeFileSync(path.join(res, 'drawable-v24/ic_launcher_foreground.xml'), fgVector);
  fs.writeFileSync(path.join(res, 'drawable/ic_brand_monochrome.xml'), monochrome);
  fs.writeFileSync(path.join(res, 'drawable/ic_task.xml'), task);
  fs.writeFileSync(path.join(res, 'drawable/ic_launcher_background.xml'), bgVector);
  fs.writeFileSync(path.join(res, 'values/ic_launcher_background.xml'), '<?xml version="1.0" encoding="utf-8"?><resources><color name="ic_launcher_background">#0B111C</color></resources>');

  for (const [density, scale] of Object.entries({ mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 })) {
    const dir = path.join(res, `mipmap-${density}`);
    await sharp(icon).resize(Math.round(48 * scale)).png().toFile(path.join(dir, 'ic_launcher.png'));
    await sharp(round).resize(Math.round(48 * scale)).png().toFile(path.join(dir, 'ic_launcher_round.png'));
    await sharp(fg).resize(Math.round(108 * scale)).png().toFile(path.join(dir, 'ic_launcher_foreground.png'));
  }
  for (const name of ['ic_launcher', 'ic_launcher_round']) {
    fs.writeFileSync(path.join(res, `mipmap-anydpi-v26/${name}.xml`), '<?xml version="1.0" encoding="utf-8"?><adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android"><background android:drawable="@drawable/ic_launcher_background"/><foreground android:drawable="@drawable/ic_brand"/></adaptive-icon>');
    fs.mkdirSync(path.join(res, 'mipmap-anydpi-v33'), { recursive: true });
    fs.writeFileSync(path.join(res, `mipmap-anydpi-v33/${name}.xml`), '<?xml version="1.0" encoding="utf-8"?><adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android"><background android:drawable="@drawable/ic_launcher_background"/><foreground android:drawable="@drawable/ic_brand"/><monochrome android:drawable="@drawable/ic_brand_monochrome"/></adaptive-icon>');
  }
  // 启动图保持纯底色，由前端 Web 启动页展示品牌名
  for (const dir of fs.readdirSync(res).filter(n => n.startsWith('drawable'))) {
    const file = path.join(res, dir, 'splash.png');
    if (fs.existsSync(file)) {
      const { width, height } = await sharp(file).metadata();
      await sharp({ create: { width, height, channels: 4, background: '#08090F' } }).png().toFile(file + '.new');
      fs.renameSync(file + '.new', file);
    }
  }
  console.log('Aurora Bars brand assets generated');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
