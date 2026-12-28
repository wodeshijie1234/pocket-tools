import hashlib,json,zipfile,xml.etree.ElementTree as ET
from pathlib import Path
root=Path(__file__).resolve().parents[1]
apk=root/'release/帧间.apk'
assets=root/'android/app/src/main/assets/public'
with zipfile.ZipFile(apk) as archive:
    files=[f for f in assets.rglob('*') if f.is_file()]
    for f in files:
        name='assets/public/'+f.relative_to(assets).as_posix()
        assert archive.read(name)==f.read_bytes(), 'Packaged asset mismatch '+name
    dex=b''.join(archive.read(n) for n in archive.namelist() if n.endswith('.dex'))
    assert b'shareGif' in dex and b'gif-share-media' in dex
manifest=(root/'android/app/build.gradle').read_text()
assert 'versionCode 13' in manifest and 'versionName "1.12"' in manifest
badging=(root/'release/apk-info.txt').read_text(encoding='utf-8-sig')
assert "versionCode='13'" in badging and "versionName='1.12'" in badging
assert "name='com.framegif.studio'" in badging and "sdkVersion:'26'" in badging
lint=ET.parse(root/'android/app/build/reports/lint-results-release.xml').getroot()
assert not any(i.attrib.get('severity') in ['Error','Fatal'] for i in lint)
data={
 'version':'1.12','versionCode':13,'sha256':hashlib.sha256(apk.read_bytes()).hexdigest(),
 'certificateSha256':'cf6e55584e40fc365cc32b97c58d3f9e2cb28466da5dc8a8ca69eb7bddfb2aec',
 'packagedAssetsVerified':len(files),'lintErrors':0,'lintWarnings':sum(i.attrib.get('severity')=='Warning' for i in lint),
 'passed':[
 'Release build and original v2/v3 signing certificate',
 'Device instrumentation test APK compiled successfully; execution requires an Android device',
 'All packaged web assets equal tested assets; new share method present in release DEX',
 'Editor, GIF timing/quality, queue, resume, history, share and cancellation browser regression',
 'Database migration, favorites, batch actions, crop, trial preview, settings and retry regression',
 'Native-generated 120-frame GIF unchanged through history and both share bridge methods',
 'Production native media helper executed against in-memory Android API test doubles: bytes, MIME, deduplication, deleted/corrupt recovery and failure cleanup',
 'Production native Intent helper executed against test doubles: single/multiple streams, MIME, ClipData grants',
 'GIF file validator: Unicode names, size, signature, extension and cache confinement',
 'Independent Pillow GIF quality/delta/timing decode and icon verification'],
 'changes':[
 'Ordinary GIF sharing now calls a dedicated native method with explicit image/gif for Intent, ClipData and provider',
 'Android 10+ publishes verified original GIF bytes through MediaStore Images, using content hash deduplication',
 'Android 8/9 and media-publication failures use a MIME-explicit FileProvider fallback',
 'Original-file sharing retains application/octet-stream and remains separate'],
 'sideEffects':[
 'On Android 10+ the normal GIF share creates an album copy in Pictures/帧间, including if the share sheet is cancelled. Repeated identical content reuses its existing copy.',
 'Deleting app history does not remove the album copy. The copy can be deleted in the gallery.',
 'No new storage permission, platform selector or platform-unavailable message was introduced.'],
 'limitations':[
 'No physical Android device attached. QQ and WeChat recipient behavior is unverified. This release addresses sender-side MIME and URI compatibility; inline QQ playback is not guaranteed.',
 'Native helper tests use in-memory Android API test doubles and do not emulate the real MediaProvider.',
 'The instrumented Android test suite is provided for actual provider/metadata validation on a device.'],
 'lintReporterWorkaround':'Only SARIF output disabled due installed reporter crash; lint analysis and other reports remain enabled.'
}
(root/'release/verification-v1.12.json').write_text(json.dumps(data,ensure_ascii=False,indent=2),encoding='utf-8')
print(json.dumps({'assets':len(files),'sha256':data['sha256'],'lintErrors':0,'lintWarnings':data['lintWarnings']}))
