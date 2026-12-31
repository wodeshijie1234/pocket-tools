const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const root = path.resolve(__dirname, '..');
const res = path.join(root, 'android/app/src/main/res');
const read = name => fs.readFileSync(path.join(res, name), 'utf8');

async function main() {
  assert.match(read('values/styles.xml'), /windowSplashScreenAnimatedIcon">@drawable\/launch_blank/);
  assert.match(read('drawable/launch_blank.xml'), /android:fillColor="#00000000"/);
  for (const d of fs.readdirSync(res).filter(name => name.startsWith('drawable'))) {
    const file = path.join(res, d, 'splash.png');
    if (fs.existsSync(file)) {
      const data = await sharp(file).resize(60, 60).removeAlpha().raw().toBuffer();
      assert.ok(data.every((channel, i) => channel === [8, 9, 15][i % 3]));
    }
  }
  // 品牌标识：统一为极光声塔（Aurora Bars）矢量源
  const norm = file => Buffer.from(fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n'), 'utf8');
  const svg = norm(path.join(root, 'branding/icon.svg'));
  const source = norm(path.join(root, 'release/aurora-logos/no19-aurora-bars.svg'));
  assert.deepEqual(svg, source);
  assert.deepEqual(svg, norm(path.join(root, 'branding/aurora-source.svg')));
  assert.deepEqual(svg, norm(path.join(root, 'android-ui/public/app-icon.svg')));
  assert.deepEqual(svg, norm(path.join(root, 'android-ui/public/favicon.svg')));
  const rendered = await sharp(svg).png().toBuffer();
  const meta = await sharp(rendered).metadata();
  assert.equal(meta.width, 120); assert.equal(meta.height, 120);

  for (const asset of ['drawable/ic_brand.xml', 'drawable-v24/ic_launcher_foreground.xml']) {
    assert.match(read(asset), /@drawable\/pocket_photo/);
  }
  const photo = await sharp(path.join(res, 'drawable-nodpi/pocket_photo.webp')).metadata();
  assert.equal(photo.width, 648); assert.equal(photo.height, 648);
  const photoData = await sharp(path.join(res, 'drawable-nodpi/pocket_photo.webp')).raw().toBuffer();
  // 中心应为中间那根蓝色声波条（蓝通道明显高于红通道）
  const center = (324 * 648 + 324) * 3;
  assert.ok(photoData[center + 2] > photoData[center] + 40, 'center should be aurora bars');
  for (let c = 0; c < 3; c++) assert.ok(photoData[c] < 70, 'corner ' + c + ' should be dark background');

  const mono = read('drawable/ic_brand_monochrome.xml');
  assert.equal((mono.match(/<path /g) || []).length, 5, 'monochrome icon should have 5 sound bars');
  assert.ok(mono.includes('android:fillColor="#FFFFFFFF"'));
  const task = read('drawable/ic_task.xml');
  assert.match(task, /android:viewportWidth="24"/);
  assert.equal((task.match(/<path /g) || []).length, 5, 'notification icon should have 5 sound bars');
  assert.ok(task.includes('android:fillColor="#FFFFFFFF"'));

  for (const [density, scale] of Object.entries({ mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 })) {
    for (const name of ['ic_launcher', 'ic_launcher_round', 'ic_launcher_foreground']) {
      const file = path.join(res, `mipmap-${density}`, name + '.png');
      const side = Math.round((name.endsWith('foreground') ? 108 : 48) * scale);
      const m = await sharp(file).metadata();
      assert.equal(m.width, side); assert.equal(m.height, side);
      assert.equal(m.hasAlpha, true);
      const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      assert.equal(data[3], 0, name + ' should have transparent corners');
      if (name.endsWith('foreground')) {
        for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
          if (data[(y * side + x) * info.channels + 3] > 32) {
            assert.ok(Math.hypot((x + .5) / scale - 54, (y + .5) / scale - 54) <= 33,
              density + ' exceeds adaptive icon safe circle');
          }
        }
      }
    }
  }
  for (const variant of ['ic_launcher', 'ic_launcher_round']) {
    assert.match(read(`mipmap-anydpi-v26/${variant}.xml`), /@drawable\/ic_brand/);
    assert.match(read(`mipmap-anydpi-v33/${variant}.xml`), /monochrome android:drawable="@drawable\/ic_brand_monochrome"/);
  }
  assert.match(read('values/ic_launcher_background.xml'), /#0B111C/);
  assert.match(read('drawable/ic_launcher_background.xml'), /#0A0F19/);

  await sharp(path.join(root, 'branding/口袋妖怪-icon.png')).resize(320, 320).png().toFile(path.join(root, 'branding/口袋妖怪-icon-preview.png'));
  const icon = await sharp(svg).resize(160).png().toBuffer();
  const round = await sharp(path.join(res, 'mipmap-xxxhdpi/ic_launcher_round.png')).resize(160).png().toBuffer();
  const small = await sharp(svg).resize(48).png().toBuffer();
  const sheet = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="250"><rect width="640" height="250" fill="#edf1f5"/><g fill="#263a4c" font-family="Segoe UI" font-size="14"><text x="74" y="225">Standard</text><text x="279" y="225">Round</text><text x="488" y="225">48 px</text></g></svg>`;
  await sharp(Buffer.from(sheet)).composite([{ input: icon, left: 30, top: 30 }, { input: round, left: 235, top: 30 }, { input: small, left: 485, top: 86 }]).png().toFile(path.join(root, 'branding/icon-checks-v121.png'));
  console.log('Aurora Bars icons: 5 density sets, alpha masks, adaptive safe circle, monochrome and matching app logo passed');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
