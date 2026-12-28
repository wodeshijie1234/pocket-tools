import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {encodeQrMatrix, splitTextForQrStream} from '../android-ui/src/qr-encode.js';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const source=fs.readFileSync(path.join(root,'android-ui/src/qr-encode.js'),'utf8');
const fixtures=[];
for (const level of ['L','M']) {
  const literal=source.match(new RegExp('const VERSION_TABLE_'+level+' = (\\[[\\s\\S]*?\\n\\]);'))[1];
  const table=Function('return '+literal)();
  for (let version=1;version<=20;version++) {
    const maximum=table[version][0]-(version<=9?2:3);
    const previous=version===1?0:table[version-1][0]-(version-1<=9?2:3);
    for (const length of new Set([previous+1,maximum])) {
      const text=Array.from({length},(_,i)=>String.fromCharCode(33+(i*37)%90)).join('');
      const qr=encodeQrMatrix(text,level);
      assert.equal(qr.version,version);
      fixtures.push({name:level+'-v'+version+'-'+length,text,version:qr.version,level:qr.level,modules:qr.modules.map(row=>Array.from(row))});
    }
  }
}
for (const text of ['口袋妖怪 中文测试 🚀','WIFI:T:WPA;S:测试 WiFi;P:a\\;b\\:c;;', 'hello\nworld\n', '中文🚀\n'.repeat(120)]) {
  const chunks=splitTextForQrStream(text);
  const combined=chunks.length===1?chunks[0]:chunks.map(chunk=>chunk.replace(/^\[\d+\/\d+\]\n/,'')).join('');
  assert.equal(combined,text);
  for (const [i,chunk] of chunks.entries()) {
    const qr=encodeQrMatrix(chunk);
    fixtures.push({name:'unicode-stream-'+fixtures.length+'-'+i,text:chunk,version:qr.version,level:qr.level,modules:qr.modules.map(row=>Array.from(row))});
  }
}
const output=path.join(root,'release/audit-2026-12-21/qr-fixtures.json');
fs.writeFileSync(output,JSON.stringify(fixtures));
console.log('Generated',fixtures.length,'QR boundary and Unicode fixtures');
