const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');

const root = path.resolve(__dirname, '..');
const res = path.join(root, 'android/app/src/main/res');
const out = path.join(root, 'branding');
fs.mkdirSync(out, { recursive: true });

const source = path.join(out, 'pocket-source.png');
// Match the panda hat and snout in a single color for themed icons and notifications.
const monoPath = 'M32,44 C23,41 30,26 41,34 Q54,28 67,34 C78,26 85,41 76,44 Q81,49 81,58 Q81,76 54,77 Q27,76 27,58 Q27,49 32,44Z M35,47 C35,40 46,37 47,42 C48,48 35,54 35,47Z M73,47 C73,40 62,37 61,42 C60,48 73,54 73,47Z M31,57 Q54,46 77,57 Q54,53 31,57Z M38,60 A3,3 0 1 0 44,60 A3,3 0 1 0 38,60Z M64,60 A3,3 0 1 0 70,60 A3,3 0 1 0 64,60Z M45,67 C45,59 63,59 63,67 C63,74 45,74 45,67Z M49,66 A1.5,2 0 1 0 52,66 A1.5,2 0 1 0 49,66Z M56,66 A1.5,2 0 1 0 59,66 A1.5,2 0 1 0 56,66Z';
function vector(body, dp=108, viewport=108) {
  return '<?xml version="1.0" encoding="utf-8"?>\n'+
    '<vector xmlns:android="http://schemas.android.com/apk/res/android"\n'+
    '    xmlns:aapt="http://schemas.android.com/aapt"\n'+
    '    android:width="'+dp+'dp" android:height="'+dp+'dp"\n'+
    '    android:viewportWidth="'+viewport+'" android:viewportHeight="'+viewport+'">\n'+
    body+'\n</vector>\n';
}
const bgVector = '<shape xmlns:android="http://schemas.android.com/apk/res/android" android:shape="rectangle"><solid android:color="#101426"/></shape>';
// A single full-bleed photo prevents split edges when launcher layers move.
const fgVector = '<bitmap xmlns:android="http://schemas.android.com/apk/res/android" android:src="@drawable/pocket_photo" android:gravity="fill" android:filter="true"/>';
const maskPath='  <path android:pathData="'+monoPath+'" android:fillType="evenOdd" android:fillColor="#FFFFFFFF"/>';
const monochrome=vector(maskPath);
const task=vector('  <group android:translateX="-23" android:translateY="-23">\n  '+maskPath+'\n  </group>',24,62);

async function main() {
  const crop = side => sharp(source).resize(side,side,{fit:'cover',position:'center'});
  const clip = (side,r) => Buffer.from(`<svg width="${side}" height="${side}"><rect width="${side}" height="${side}" rx="${r}"/></svg>`);
  const photo = async (side,r) => crop(side).ensureAlpha().composite([{input:clip(side,r),blend:'dest-in'}]).png().toBuffer();
  const icon = await photo(1024,228);
  const round = await photo(1024,512);
  const thumb = await photo(256,57);
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="256" height="256" viewBox="0 0 256 256"><image width="256" height="256" xlink:href="data:image/png;base64,' + thumb.toString('base64') + '"/></svg>';
  // Android masks the central 72 of 108 units. Extend the outside pixels only.
  const draw = path.join(res,'drawable-nodpi');
  fs.mkdirSync(draw,{recursive:true});
  const square = await crop(432).png().toBuffer();
  await sharp(square).extend({top:108,left:108,bottom:108,right:108,extendWith:'copy'}).webp({quality:96}).toFile(path.join(draw,'pocket_photo.webp'));
  const foreground = await sharp({create:{width:432,height:432,channels:4,background:'#00000000'}})
    .composite([{input:await photo(258,129),gravity:'center'}]).png().toBuffer();
  fs.writeFileSync(path.join(out, 'icon.svg'), svg);
  fs.writeFileSync(path.join(root, 'android-ui/public/app-icon.svg'), svg);
  fs.writeFileSync(path.join(root, 'android-ui/public/favicon.svg'), svg);
  fs.writeFileSync(path.join(out,'口袋妖怪-icon.png'),icon);
  fs.writeFileSync(path.join(res, 'drawable/ic_brand.xml'), fgVector);
  fs.writeFileSync(path.join(res, 'drawable-v24/ic_launcher_foreground.xml'), fgVector);
  fs.writeFileSync(path.join(res, 'drawable/ic_brand_monochrome.xml'), monochrome);
  fs.writeFileSync(path.join(res, 'drawable/ic_task.xml'), task);
  fs.writeFileSync(path.join(res, 'drawable/ic_launcher_background.xml'), bgVector);
  for (const [density, scale] of Object.entries({ mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 })) {
    const dir = path.join(res, `mipmap-${density}`);
    await sharp(icon).resize(Math.round(48 * scale)).png().toFile(path.join(dir, 'ic_launcher.png'));
    await sharp(Buffer.from(round)).resize(Math.round(48 * scale)).png().toFile(path.join(dir, 'ic_launcher_round.png'));
    await sharp(Buffer.from(foreground)).resize(Math.round(108 * scale)).png().toFile(path.join(dir, 'ic_launcher_foreground.png'));
  }
  for (const name of ['ic_launcher', 'ic_launcher_round']) {
    fs.writeFileSync(path.join(res, `mipmap-anydpi-v26/${name}.xml`), '<?xml version="1.0" encoding="utf-8"?><adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android"><background android:drawable="@drawable/ic_launcher_background"/><foreground android:drawable="@drawable/ic_brand"/></adaptive-icon>');
    fs.mkdirSync(path.join(res, 'mipmap-anydpi-v33'), { recursive: true });
    fs.writeFileSync(path.join(res, `mipmap-anydpi-v33/${name}.xml`), '<?xml version="1.0" encoding="utf-8"?><adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android"><background android:drawable="@drawable/ic_launcher_background"/><foreground android:drawable="@drawable/ic_brand"/><monochrome android:drawable="@drawable/ic_brand_monochrome"/></adaptive-icon>');
  }
  fs.writeFileSync(path.join(res, 'values/ic_launcher_background.xml'), '<?xml version="1.0" encoding="utf-8"?><resources><color name="ic_launcher_background">#101426</color></resources>');
  for (const dir of fs.readdirSync(res).filter(n => n.startsWith('drawable'))) {
    const file = path.join(res, dir, 'splash.png');
    if (fs.existsSync(file)) {
      const { width, height } = await sharp(file).metadata();
      await sharp({ create: { width, height, channels: 4, background: '#08090F' } }).png().toFile(file + '.new');
      fs.renameSync(file + '.new', file);
    }
  }
  console.log('Pocket photo brand assets generated');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
