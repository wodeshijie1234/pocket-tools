const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const rootDir = path.resolve(__dirname, '..');
const gradlePath = path.join(rootDir, 'android', 'app', 'build.gradle');
const notesPath = path.join(rootDir, 'android-ui', 'src', 'release-notes.js');
const apkSrc = process.argv[2] || 'C:\\Users\\33078\\Desktop\\口袋妖怪.apk';
const outDir = path.join(rootDir, 'ota-dist');

function main() {
  if (!fs.existsSync(apkSrc)) {
    throw new Error(`APK not found: ${apkSrc}`);
  }
  const gradle = fs.readFileSync(gradlePath, 'utf8');
  const versionCode = Number(gradle.match(/versionCode\s+(\d+)/)?.[1] || 0);
  const versionName = gradle.match(/versionName\s+"([^"]+)"/)?.[1] || '';
  if (!versionCode || !versionName) {
    throw new Error('Failed to parse versionCode / versionName from android/app/build.gradle');
  }

  const notesSrc = fs.readFileSync(notesPath, 'utf8');
  const firstEntryMatch = notesSrc.match(/version:\s*'([^']+)'[\s\S]*?date:\s*'([^']+)'[\s\S]*?title:\s*'([^']+)'[\s\S]*?items:\s*\[([\s\S]*?)\]/);
  const date = firstEntryMatch?.[2] || new Date().toISOString().slice(0, 10);
  const title = firstEntryMatch?.[3] || `口袋妖怪 v${versionName}`;
  const notes = [];
  if (firstEntryMatch?.[4]) {
    const re = /'([^'\\]*(?:\\.[^'\\]*)*)'/g;
    let m;
    while ((m = re.exec(firstEntryMatch[4])) !== null) {
      notes.push(m[1].replace(/\\'/g, "'"));
    }
  }

  const apkBuf = fs.readFileSync(apkSrc);
  const sha256 = crypto.createHash('sha256').update(apkBuf).digest('hex');
  const sizeBytes = apkBuf.length;
  const apkFileName = `pocket-tools-v${versionName}.apk`;

  fs.mkdirSync(outDir, { recursive: true });
  // Remove previous APKs in ota-dist so deployment stays tiny
  for (const f of fs.readdirSync(outDir)) {
    if (f.endsWith('.apk')) fs.unlinkSync(path.join(outDir, f));
  }
  fs.writeFileSync(path.join(outDir, apkFileName), apkBuf);

  const manifest = {
    versionCode,
    versionName,
    date,
    title,
    notes,
    apkUrl: `./${apkFileName}`,
    sha256,
    sizeBytes,
    force: false
  };
  fs.writeFileSync(path.join(outDir, 'version.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  const headersTxt = [
    '/version.json',
    '  Cache-Control: no-store, max-age=0',
    '  Access-Control-Allow-Origin: *',
    '',
    '/*.apk',
    '  Content-Type: application/vnd.android.package-archive',
    '  Cache-Control: public, max-age=31536000, immutable',
    '  Access-Control-Allow-Origin: *',
    ''
  ].join('\n');
  fs.writeFileSync(path.join(outDir, '_headers'), headersTxt, 'utf8');

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>口袋妖怪 v${versionName} 下载</title>
  <style>
    body{font-family:system-ui,-apple-system,sans-serif;background:#0b0e14;color:#eef2f7;margin:0;padding:24px;display:grid;place-items:center;min-height:100vh}
    .card{max-width:440px;width:100%;background:#141923;border:1px solid #263042;border-radius:20px;padding:24px;box-sizing:border-box}
    h1{margin:0 0 6px;font-size:1.4rem}
    .meta{color:#9aa7bd;font-size:.86rem;margin:0 0 14px}
    ul{padding-left:18px;line-height:1.65;color:#cfd8e6;font-size:.9rem}
    a.btn{display:block;text-align:center;margin-top:18px;padding:12px 16px;border-radius:12px;background:#3b82f6;color:#fff;text-decoration:none;font-weight:700}
    code{display:block;margin-top:12px;font-size:.72rem;color:#8a98b0;word-break:break-all}
  </style>
</head>
<body>
  <main class="card">
    <h1>口袋妖怪 v${versionName}</h1>
    <p class="meta">versionCode ${versionCode} · ${(sizeBytes / 1048576).toFixed(2)} MB · ${date}</p>
    <p><strong>${title}</strong></p>
    <ul>${notes.map(n => `<li>${n.replace(/</g, '&lt;')}</li>`).join('')}</ul>
    <a class="btn" href="./${apkFileName}">下载最新 APK 安装包</a>
    <code>SHA-256: ${sha256}</code>
  </main>
</body>
</html>
`;
  fs.writeFileSync(path.join(outDir, 'index.html'), html, 'utf8');

  console.log(`OTA package ready in: ${outDir}`);
  console.log(`  version: v${versionName} (versionCode ${versionCode})`);
  console.log(`  apk: ${apkFileName} (${(sizeBytes / 1048576).toFixed(2)} MB)`);
  console.log(`  sha256: ${sha256}`);
}

main();
