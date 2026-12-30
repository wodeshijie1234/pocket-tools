const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const https = require('node:https');

const rootDir = path.resolve(__dirname, '..');
const credPath = path.join(rootDir, 'signing', 'cos-credentials.json');
const otaDir = path.join(rootDir, 'ota-dist');

function readCreds() {
  let fileCreds = {};
  if (fs.existsSync(credPath)) {
    fileCreds = JSON.parse(fs.readFileSync(credPath, 'utf8'));
  }
  const secretId = process.env.COS_SECRET_ID || fileCreds.secretId || '';
  const secretKey = process.env.COS_SECRET_KEY || fileCreds.secretKey || '';
  const bucket = process.env.COS_BUCKET || fileCreds.bucket || 'pocket-ota-hk-1327013026';
  const region = process.env.COS_REGION || fileCreds.region || 'ap-hongkong';
  // Mainland China staging bucket: upload there first (fast), then COS server-side copy to HK.
  // Leave empty to upload directly to the HK bucket.
  const legacyStageBucket = process.env.COS_STAGE_BUCKET || fileCreds.stageBucket || '';
  const legacyStageRegion = process.env.COS_STAGE_REGION || fileCreds.stageRegion || '';
  if (!secretId || !secretKey) {
    throw new Error(`Missing COS credentials. Set COS_SECRET_ID/COS_SECRET_KEY or create ${credPath}`);
  }
  return {
    secretId: secretId.trim(),
    secretKey: secretKey.trim(),
    bucket: bucket.trim(),
    region: region.trim(),
    legacyStageBucket: legacyStageBucket.trim(),
    legacyStageRegion: legacyStageRegion.trim()
  };
}

function sha1Hex(str) {
  return crypto.createHash('sha1').update(str).digest('hex');
}

function hmacSha1Hex(key, str) {
  return crypto.createHmac('sha1', key).update(str).digest('hex');
}

function cosAuthHeader({ secretId, secretKey, method, pathname, query = '', host }) {
  const now = Math.floor(Date.now() / 1000);
  const keyTime = `${now - 60};${now + 600}`;
  const signKey = hmacSha1Hex(secretKey, keyTime);
  const params = [];
  if (query) {
    for (const pair of query.split('&')) {
      if (!pair) continue;
      const eq = pair.indexOf('=');
      const k = (eq >= 0 ? pair.slice(0, eq) : pair).toLowerCase();
      const v = eq >= 0 ? pair.slice(eq + 1) : '';
      params.push([k, v]);
    }
    params.sort((a, b) => a[0].localeCompare(b[0]));
  }
  const paramList = params.map(p => p[0]).join(';');
  const paramStr = params.map(p => `${p[0]}=${p[1]}`).join('&');
  const httpString = `${method.toLowerCase()}\n${pathname}\n${paramStr}\nhost=${encodeURIComponent(host)}\n`;
  const stringToSign = `sha1\n${keyTime}\n${sha1Hex(httpString)}\n`;
  const signature = hmacSha1Hex(signKey, stringToSign);
  return [
    'q-sign-algorithm=sha1',
    `q-ak=${secretId}`,
    `q-sign-time=${keyTime}`,
    `q-key-time=${keyTime}`,
    'q-header-list=host',
    `q-url-param-list=${paramList}`,
    `q-signature=${signature}`
  ].join('&');
}

function cosRequest({ method, host, pathname, query = '', headers = {}, body = null, timeoutMs = 60000 }) {
  return new Promise((resolve, reject) => {
    const reqPath = query ? `${pathname}?${query}` : pathname;
    const req = https.request({
      hostname: host,
      port: 443,
      path: reqPath,
      method,
      headers,
      timeout: timeoutMs
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        resolve({ status: res.statusCode || 0, text: Buffer.concat(chunks).toString('utf8') });
      });
    });
    req.on('timeout', () => req.destroy(new Error(`COS ${method} ${pathname} timed out after ${timeoutMs}ms`)));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

async function putObject(creds, bucket, region, localPath, objectKey, contentType, cacheControl) {
  const host = `${bucket}.cos.${region}.myqcloud.com`;
  const pathname = '/' + objectKey.replace(/^\/+/, '');
  const body = fs.readFileSync(localPath);
  const auth = cosAuthHeader({ secretId: creds.secretId, secretKey: creds.secretKey, method: 'PUT', pathname, host });
  const headers = {
    Host: host,
    Authorization: auth,
    'Content-Type': contentType,
    'Content-Length': String(body.length),
    'x-cos-acl': 'public-read'
  };
  if (cacheControl) headers['Cache-Control'] = cacheControl;
  const t0 = Date.now();
  let res;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      res = await cosRequest({ method: 'PUT', host, pathname, headers, body, timeoutMs: 240000 });
      if (res.status >= 200 && res.status < 300) break;
    } catch (err) {
      if (attempt === 2) throw err;
      console.log(`[PUT] retry ${objectKey} (${err.message})`);
    }
  }
  const ms = Date.now() - t0;
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`Upload ${objectKey} to ${bucket} failed (HTTP ${res.status}): ${res.text.slice(0, 260)}`);
  }
  console.log(`[PUT] ${objectKey} (${(body.length / 1024).toFixed(1)} KB) -> ${bucket} (${ms}ms)`);
}

async function copyObjectServerSide(creds, srcBucket, srcRegion, dstBucket, dstRegion, objectKey, contentType, cacheControl) {
  const dstHost = `${dstBucket}.cos.${dstRegion}.myqcloud.com`;
  const pathname = '/' + objectKey.replace(/^\/+/, '');
  const copySource = `${srcBucket}.cos.${srcRegion}.myqcloud.com/${objectKey.replace(/^\/+/, '')}`;
  const auth = cosAuthHeader({ secretId: creds.secretId, secretKey: creds.secretKey, method: 'PUT', pathname, host: dstHost });
  const headers = {
    Host: dstHost,
    Authorization: auth,
    'x-cos-copy-source': copySource,
    'x-cos-metadata-directive': 'Replaced',
    'Content-Type': contentType,
    'x-cos-acl': 'public-read'
  };
  if (cacheControl) headers['Cache-Control'] = cacheControl;
  const t0 = Date.now();
  const res = await cosRequest({ method: 'PUT', host: dstHost, pathname, headers, timeoutMs: 120000 });
  const ms = Date.now() - t0;
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`Server-side copy ${objectKey} failed (HTTP ${res.status}): ${res.text.slice(0, 260)}`);
  }
  console.log(`[COPY] ${objectKey} (${srcRegion} -> ${dstRegion}) (${ms}ms)`);
}

// Upload to the mainland staging bucket first, then let COS copy it to Hong Kong server-side.
// Pass --direct (or leave stageBucket empty) to upload straight to the HK bucket.
async function publishFile(creds, localPath, objectKey, contentType, cacheControl, direct = false) {
  if (!direct && creds.legacyStageBucket && creds.legacyStageBucket !== creds.bucket) {
    await putObject(creds, creds.legacyStageBucket, creds.legacyStageRegion, localPath, objectKey, contentType, cacheControl);
    await copyObjectServerSide(creds, creds.legacyStageBucket, creds.legacyStageRegion, creds.bucket, creds.region, objectKey, contentType, cacheControl);
  } else {
    await putObject(creds, creds.bucket, creds.region, localPath, objectKey, contentType, cacheControl);
  }
}

async function listObjects(creds, bucket, region, prefix = '') {
  const host = `${bucket}.cos.${region}.myqcloud.com`;
  const items = [];
  let marker = '';
  for (let page = 0; page < 50; page++) {
    const qp = [];
    if (prefix) qp.push(`prefix=${encodeURIComponent(prefix)}`);
    if (marker) qp.push(`marker=${encodeURIComponent(marker)}`);
    qp.push('max-keys=1000');
    const query = qp.join('&');
    const auth = cosAuthHeader({ secretId: creds.secretId, secretKey: creds.secretKey, method: 'GET', pathname: '/', query, host });
    const res = await cosRequest({ method: 'GET', host, pathname: '/', query, headers: { Host: host, Authorization: auth }, timeoutMs: 30000 });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`List ${bucket} failed (HTTP ${res.status}): ${res.text.slice(0, 260)}`);
    }
    const contentRe = /<Contents>([\s\S]*?)<\/Contents>/g;
    let m;
    while ((m = contentRe.exec(res.text)) !== null) {
      const block = m[1];
      const key = (block.match(/<Key>([^<]+)<\/Key>/) || [])[1] || '';
      const lastModified = (block.match(/<LastModified>([^<]+)<\/LastModified>/) || [])[1] || '';
      const size = Number((block.match(/<Size>(\d+)<\/Size>/) || [])[1] || 0);
      if (key) items.push({ key, lastModified, size });
    }
    const truncated = /<IsTruncated>true<\/IsTruncated>/i.test(res.text);
    const nextMarker = (res.text.match(/<NextMarker>([^<]+)<\/NextMarker>/) || [])[1] || '';
    if (!truncated || !nextMarker) break;
    marker = nextMarker;
  }
  return items;
}

async function deleteObject(creds, bucket, region, objectKey) {
  const host = `${bucket}.cos.${region}.myqcloud.com`;
  const pathname = '/' + objectKey.replace(/^\/+/, '');
  const auth = cosAuthHeader({ secretId: creds.secretId, secretKey: creds.secretKey, method: 'DELETE', pathname, host });
  const res = await cosRequest({ method: 'DELETE', host, pathname, headers: { Host: host, Authorization: auth }, timeoutMs: 30000 });
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`Delete ${objectKey} in ${bucket} failed (HTTP ${res.status}): ${res.text.slice(0, 200)}`);
  }
}

async function pruneOldApks(creds, keepApkNames, keepCount = 2) {
  const all = await listObjects(creds, creds.bucket, creds.region, 'pocket-tools-v');
  const apks = all.filter(it => /\.apk$/i.test(it.key));
  apks.sort((a, b) => b.lastModified.localeCompare(a.lastModified));
  const exists = new Set(apks.map(it => it.key));
  const keepSet = new Set();
  for (const name of [].concat(keepApkNames || [])) {
    if (name && exists.has(name)) keepSet.add(name);
  }
  for (const it of apks) {
    if (keepSet.size >= keepCount) break;
    keepSet.add(it.key);
  }
  let deleted = 0;
  let freedBytes = 0;
  for (const it of apks) {
    if (keepSet.has(it.key)) continue;
    await deleteObject(creds, creds.bucket, creds.region, it.key);
    deleted++;
    freedBytes += it.size;
  }
  console.log(`[PRUNE] ${creds.bucket}: kept ${keepSet.size} APK(s), deleted ${deleted} old APK(s) (${(freedBytes / 1048576).toFixed(2)} MB freed)`);
}

async function emptyLegacyStageBucket(creds) {
  if (!creds.legacyStageBucket || creds.legacyStageBucket === creds.bucket) {
    console.log('[CLEAN-STAGE] No separate legacy stage bucket configured.');
    return;
  }
  const all = await listObjects(creds, creds.legacyStageBucket, creds.legacyStageRegion, '');
  let deleted = 0;
  let freedBytes = 0;
  for (const it of all) {
    await deleteObject(creds, creds.legacyStageBucket, creds.legacyStageRegion, it.key);
    deleted++;
    freedBytes += it.size;
  }
  console.log(`[CLEAN-STAGE] ${creds.legacyStageBucket} (${creds.legacyStageRegion}): deleted ${deleted} object(s) (${(freedBytes / 1048576).toFixed(2)} MB freed)`);
}

// In --clean-only mode (run in the cloud, without local ota-dist), fetch the live manifest
// so the APK currently served to users is never pruned.
function fetchLiveApkName() {
  return new Promise(resolve => {
    const req = https.get({ hostname: 'ota.poolcode.top', path: '/version.json', timeout: 10000 }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        try {
          const manifest = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          resolve(path.basename(manifest.apkUrl || ''));
        } catch {
          resolve('');
        }
      });
    });
    req.on('timeout', () => { req.destroy(); resolve(''); });
    req.on('error', () => resolve(''));
  });
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const creds = readCreds();

  if (args.has('--clean-only')) {
    const manifestPath = path.join(otaDir, 'version.json');
    const localApk = fs.existsSync(manifestPath)
      ? path.basename(JSON.parse(fs.readFileSync(manifestPath, 'utf8')).apkUrl || '')
      : '';
    const liveApk = await fetchLiveApkName();
    const keepApkNames = [localApk, liveApk].filter(Boolean);
    console.log(`[CLEAN] keep guard: local=${localApk || '-'} live=${liveApk || '-'}`);
    await emptyLegacyStageBucket(creds);
    await pruneOldApks(creds, keepApkNames, 2);
    return;
  }

  const tStart = Date.now();
  const manifestPath = path.join(otaDir, 'version.json');
  if (!fs.existsSync(manifestPath)) throw new Error('ota-dist/version.json not found. Run node scripts/prepare-ota.cjs first.');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const apkName = path.basename(manifest.apkUrl || '');
  const apkPath = path.join(otaDir, apkName);
  if (!apkName || !fs.existsSync(apkPath)) throw new Error(`APK not found in ota-dist: ${apkName}`);

  const direct = args.has('--direct');
  await publishFile(creds, apkPath, apkName, 'application/vnd.android.package-archive', 'public, max-age=31536000, immutable', direct);
  await publishFile(creds, manifestPath, 'version.json', 'application/json; charset=utf-8', 'no-store, max-age=0', direct);
  const htmlPath = path.join(otaDir, 'index.html');
  if (fs.existsSync(htmlPath)) {
    await publishFile(creds, htmlPath, 'index.html', 'text/html; charset=utf-8', 'no-cache', direct);
  }
  await pruneOldApks(creds, apkName, 2);
  if (!direct) await emptyLegacyStageBucket(creds);
  console.log(`Published v${manifest.versionName} (code ${manifest.versionCode}) to ${creds.bucket} in ${((Date.now() - tStart) / 1000).toFixed(2)}s!`);
}

main().catch(err => {
  console.error(err.message || err);
  process.exit(1);
});
