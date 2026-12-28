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
manifest=(root/'android/app/build.gradle').read_text()
assert 'versionCode 12' in manifest and 'versionName "1.11"' in manifest
lint=ET.parse(root/'android/app/build/reports/lint-results-release.xml').getroot()
assert not any(i.attrib.get('severity') in ['Error','Fatal'] for i in lint)
data={
 'version':'1.11','versionCode':12,'sha256':hashlib.sha256(apk.read_bytes()).hexdigest(),
 'certificateSha256':'cf6e55584e40fc365cc32b97c58d3f9e2cb28466da5dc8a8ca69eb7bddfb2aec',
 'packagedAssetsVerified':len(files),'lintErrors':0,'lintWarnings':sum(i.attrib.get('severity')=='Warning' for i in lint),
 'passed':['Release build and v2/v3 original signing certificate','Full editor, queue, history and share regression','Database v2 to v3 migration retaining old records','Preview generation and cancellation without history insertion','Remembered FPS, size, limit, fit and share preference','Drag/zoom crop and four native rotation mappings','Favorites, select all, both multiple-file share paths and atomic batch delete','Failed job retry UI and new persistent source grants','Adaptive admission budget, YUV/cache tests and 10000 crop boundary cases','Production GIF pipeline 10/20/23/30 fps and independent Pillow decode','Native-generated 120-frame GIF byte equality through history/share'],
 'limitations':['No physical Android device attached. Hardware decoding, persistent provider grants and foreground service retry need real-device confirmation.','Short preview uses up to 1.2 seconds and proportional size allowance, so full-clip compression can differ.','Retry restarts the job and requires an accessible source. Old tasks without source metadata and removed or revoked sources require reselection.','Receiver handling of multiple GIFs and inline animation depends on receiver. QQ issue from prior version is not confirmed fixed.'],
 'lintReporterWorkaround':'Disabled only SARIF output due installed reporter crash. Lint analysis, HTML, XML and text remain enabled.'
}
(root/'release/verification-v1.11.json').write_text(json.dumps(data,ensure_ascii=False,indent=2),encoding='utf-8')
print(json.dumps({'assets':len(files),'sha256':data['sha256'],'lintErrors':0,'lintWarnings':data['lintWarnings']}))
