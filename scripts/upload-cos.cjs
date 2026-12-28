const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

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
  const stageBucket = process.env.COS_STAGE_BUCKET || fileCreds.stageBucket || 'pocket-ota-1327013026';
  const stageRegion = process.env.COS_STAGE_REGION || fileCreds.stageRegion || 'ap-nanjing';
  if (!secretId || !secretKey) {
    throw new Error(`Missing COS credentials. Set COS_SECRET_ID/COS_SECRET_KEY or create ${credPath}`);
  }
  return { secretId: secretId.trim(), secretKey: secretKey.trim(), bucket: bucket.trim(), region: region.trim(), stageBucket: stageBucket.trim(), stageRegion: stageRegion.trim() };
}

function sha1Hex(str) {
  return crypto.createHash('sha1').update(str).digest('hex');
}

function hmacSha1Hex(key, str) {
  return crypto.createHmac('sha1', key).update(str).digest('hex');
}

function cosAuthHeader({ secretId, secretKey, method, pathname, host }) {
  const now = Math.floor(Date.now() / 1000);
  const keyTime = `${now - 60};${now + 600}`;
  const signKey = hmacSha1Hex(secretKey, keyTime);
  const httpString = `${method.toLowerCase()}\n${pathname}\n\nhost=${encodeURIComponent(host)}\n`;
  const stringToSign = `sha1\n${keyTime}\n${sha1Hex(httpString)}\n`;
  const signature = hmacSha1Hex(signKey, stringToSign);
  return [
    'q-sign-algorithm=sha1',
    `q-ak=${secretId}`,
    `q-sign-time=${keyTime}`,
    `q-key-time=${keyTime}`,
    'q-header-list=host',
    'q-url-param-list=',
    `q-signature=${signature}`
  ].join('&');
}

async function putObject(creds, bucket, region, localPath, objectKey, contentType, cacheControl) {
  const host = `${bucket}.cos.${region}.myqcloud.com`;
  const pathname = '/' + objectKey.replace(/^\/+/, '');
  const url = `https://${host}${pathname}`;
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
  const res = await fetch(url, { method: 'PUT', headers, body });
  const ms = Date.now() - t0;
  if (!res.ok) {
    throw new Error(`Upload ${objectKey} to ${bucket} failed (HTTP ${res.status}): ${(await res.text()).slice(0, 260)}`);
  }
  console.log(`[PUT] ${objectKey} (${(body.length / 1024).toFixed(1)} KB) -> ${bucket} (${ms}ms)`);
}

async function copyObjectServerSide(creds, srcBucket, srcRegion, dstBucket, dstRegion, objectKey, contentType, cacheControl) {
  const dstHost = `${dstBucket}.cos.${dstRegion}.myqcloud.com`;
  const pathname = '/' + objectKey.replace(/^\/+/, '');
  const url = `https://${dstHost}${pathname}`;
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
  const res = await fetch(url, { method: 'PUT', headers });
  const ms = Date.now() - t0;
  if (!res.ok) {
    throw new Error(`Server-side copy ${objectKey} failed (HTTP ${res.status}): ${(await res.text()).slice(0, 260)}`);
  }
  console.log(`[COPY] ${objectKey} (${srcRegion} -> ${dstRegion}) (${ms}ms)`);
}

async function fastPublishFile(creds, localPath, objectKey, contentType, cacheControl) {
  if (creds.stageBucket && creds.stageBucket !== creds.bucket) {
    await putObject(creds, creds.stageBucket, creds.stageRegion, localPath, objectKey, contentType, cacheControl);
    await copyObjectServerSide(creds, creds.stageBucket, creds.stageRegion, creds.bucket, creds.region, objectKey, contentType, cacheControl);
  } else {
    await putObject(creds, creds.bucket, creds.region, localPath, objectKey, contentType, cacheControl);
  }
}

async function main() {
  const tStart = Date.now();
  const creds = readCreds();
  const manifestPath = path.join(otaDir, 'version.json');
  if (!fs.existsSync(manifestPath)) throw new Error('ota-dist/version.json not found. Run node scripts/prepare-ota.cjs first.');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const apkName = path.basename(manifest.apkUrl || '');
  const apkPath = path.join(otaDir, apkName);
  if (!apkName || !fs.existsSync(apkPath)) throw new Error(`APK not found in ota-dist: ${apkName}`);

  await fastPublishFile(creds, apkPath, apkName, 'application/vnd.android.package-archive', 'public, max-age=31536000, immutable');
  await fastPublishFile(creds, manifestPath, 'version.json', 'application/json; charset=utf-8', 'no-store, max-age=0');
  const htmlPath = path.join(otaDir, 'index.html');
  if (fs.existsSync(htmlPath)) {
    await fastPublishFile(creds, htmlPath, 'index.html', 'text/html; charset=utf-8', 'no-cache');
  }
  console.log(`Published v${manifest.versionName} (code ${manifest.versionCode}) in ${((Date.now() - tStart) / 1000).toFixed(2)}s!`);
}

main().catch(err => {
  console.error(err.message || err);
  process.exit(1);
});
