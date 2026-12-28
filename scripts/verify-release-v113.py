import hashlib,json,zipfile,xml.etree.ElementTree as ET
from pathlib import Path
root=Path(__file__).resolve().parents[1]
apk=root/'release/帧间.apk'
assets=root/'android/app/src/main/assets/public'
with zipfile.ZipFile(apk) as z:
    files=[f for f in assets.rglob('*') if f.is_file()]
    for f in files: assert z.read('assets/public/'+f.relative_to(assets).as_posix())==f.read_bytes(),str(f)
    dex=b''.join(z.read(n) for n in z.namelist() if n.endswith('.dex'))
    assert b'autoFps' in dex and b'autoLimit' in dex and b'shareGif' in dex
info=(root/'release/apk-info.txt').read_text(encoding='utf-8-sig')
assert "versionCode='14'" in info and "versionName='1.13'" in info and "name='com.framegif.studio'" in info
lint=ET.parse(root/'android/app/build/reports/lint-results-release.xml').getroot()
assert not any(i.attrib.get('severity') in ['Error','Fatal'] for i in lint)
source=(root/'android/app/src/main/java/com/framegif/studio/VideoToGif.java').read_text(encoding='utf-8')
assert 'GifQuality.retry' not in source and 'GifQuality.initialScale' not in source
assert 'new Attempt(file,width,height,count,ticks,limit,automatic)' in source
verification={
 'version':'1.13','versionCode':14,'sha256':hashlib.sha256(apk.read_bytes()).hexdigest(),
 'certificateSha256':'cf6e55584e40fc365cc32b97c58d3f9e2cb28466da5dc8a8ca69eb7bddfb2aec',
 'packagedAssetsVerified':len(files),'lintErrors':0,'lintWarnings':sum(i.attrib.get('severity')=='Warning' for i in lint),
 'changes':[
 'Default frame-rate mode now follows source playback frame rate, capped at 30. Missing metadata uses sample timestamps; unknown rate defaults to 20.',
 'Default byte limit is smart. Three GIF frame probes estimate an initial allowance; encoded bytes can grow it up to 50 MiB.',
 'No byte-budget resize or frame dropping in automatic or manual mode. Impossible budgets fail visibly.',
 'Existing aspect ratio, original-size choice, crop, background, history and native sharing remain.',
 'Old frame-rate and byte-limit preferences migrate once to automatic; manual selections can still be saved.'],
 'passed':[
 'Release build, original v2/v3 certificate, APK version and all packaged assets',
 'Source-frame-rate policy including 23.976/29.97/60/120 fps and missing data',
 '10001 byte-estimate boundary and monotonicity cases, growth and nonfinite estimates',
 'Production GIF writer grew an underestimated allowance while preserving 320x240 and all 40 frames; independent decode confirmed 2000 ms',
 'Production grouping at 10/20/23/30 fps, strict manual-byte rejection and cancellation',
 'GIF share validation permits files above the previous 10 MiB boundary and rejects above 50 MiB',
 'Browser regression for defaults, manual controls, strict-limit failure, editor, queue, resume, history and sharing',
 'Settings migration, both automatic flags reaching native bridge, preview, crop, favorites, batch actions and retry',
 'Independent GIF quality/delta/timing decode, native sharing helpers and icon regression'],
 'limitations':[
 'No physical Android device attached. Hardware source-rate extraction, playback and QQ/WeChat delivery remain unverified on a device.',
 'GIF palette limitations remain. Preserving dimensions does not restore missing detail in a blurred source.',
 'Output above 50 MiB or beyond device pixel-memory budget fails with a request to adjust settings, instead of silently downscaling.',
 'Browser tests use a simulated native bridge. Native budget and GIF writer tests run production Java code on the JVM.'],
 'inheritedShareBehavior':'Android 10+ ordinary GIF sharing can retain a deduplicated original GIF in the system album even when the chooser is cancelled. Deleting app history does not remove that album copy.'
}
(root/'release/verification-v1.13.json').write_text(json.dumps(verification,ensure_ascii=False,indent=2),encoding='utf-8')
print(json.dumps({k:verification[k] for k in ['version','sha256','packagedAssetsVerified','lintErrors','lintWarnings']}))
