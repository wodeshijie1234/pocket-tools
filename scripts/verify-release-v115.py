import hashlib,json,zipfile
import xml.etree.ElementTree as ET
from pathlib import Path

root=Path(__file__).resolve().parents[1]
apk=root/'release/帧间.apk'
assets=root/'android/app/src/main/assets/public'
with zipfile.ZipFile(apk) as package:
    files=[file for file in assets.rglob('*') if file.is_file()]
    for file in files:
        assert package.read('assets/public/'+file.relative_to(assets).as_posix())==file.read_bytes(),str(file)
    dex=b''.join(package.read(name) for name in package.namelist() if name.endswith('.dex'))
    assert all(value in dex for value in [b'autoFps',b'autoLimit',b'shareGif',b'parentRecord',b'unchanged'])
info=(root/'release/apk-info.txt').read_text(encoding='utf-8-sig')
assert "versionCode='16'" in info and "versionName='1.15'" in info and "name='com.framegif.studio'" in info
lint=ET.parse(root/'android/app/build/reports/lint-results-release.xml').getroot()
assert not any(issue.attrib.get('severity') in ['Error','Fatal'] for issue in lint)
native=root/'android/app/src/main/java/com/framegif/studio'
assert 'Long.MAX_VALUE' in (native/'VideoToGif.java').read_text(encoding='utf-8')
assert 'file.length() > GifExportBudget.MAX_BYTES' not in (native/'GifFileValidation.java').read_text(encoding='utf-8')
ui=(root/'android-ui/src/main.js').read_text(encoding='utf-8')
assert 'Math.min(5, mediaDuration)' in ui and 'Filesystem.appendFile' in ui and 'tasks.copy' in ui
stress=json.loads((root/'branding/policy-v115/verified.json').read_text())
assert len(stress)==5
assert any(item['bytes']>50*1048576 for item in stress)
assert all(item['verifiedMs']==item['seconds']*1000 for item in stress)
assert all(480<=max(item['width'],item['height'])<=720 for item in stress)
copies={name:json.loads((root/f'branding/policy-v115/{name}-copy.gif.result.json').read_text()) for name in ['complex-20s','text-still']}
verification={
    'version':'1.15','versionCode':16,'sha256':hashlib.sha256(apk.read_bytes()).hexdigest(),
    'certificateSha256':'cf6e55584e40fc365cc32b97c58d3f9e2cb28466da5dc8a8ca69eb7bddfb2aec',
    'packagedAssetsVerified':len(files),'lintErrors':0,'lintWarnings':sum(issue.attrib.get('severity')=='Warning' for issue in lint),
    'implemented':[
        'Default five-second selection and collapsed detailed settings; original aspect ratio and crop retained.',
        'Three windows of consecutive frames measure movement, spatial detail and actual delta-encoded bytes before full export.',
        'Source-aware 15/20/24/30 fps selection and a 480–720 pixel long-edge quality range, without upscaling small sources.',
        '15 MiB optimization target. A larger clear file is allowed at the quality floor; automatic export no longer fails at 50 MiB.',
        'Separate smaller GIF copy from any archived output, preserving the original file and duration. Copy jobs use the existing queue.',
        '4 MiB maximum chunks when passing GIF bytes through the filesystem bridge, with partial-file cleanup on errors.'
    ],
    'policyFixtures':stress,'copyFixtures':copies,
    'passed':[
        'Production Java smart policy and byte writer, including a 20-second file over 50 MiB at the quality floor.',
        'Independent Pillow frame count, exact duration, looping and color-error checks for still text, illustration, low-light, fast translation and synthetic high entropy.',
        'Streaming GIF reader pixel CRCs match Pillow for local updates, unchanged frames, transparency and disposal methods; truncated input and cancellation checks.',
        'Production GIF copy with AWT-backed Android graphics test doubles. Original SHA-256 unchanged, output smaller, duration preserved.',
        'UI default five seconds, collapsed settings, manual frame controls, crop, preview, queue, history, favorites, retry and small screens.',
        'Copy submission, original archive retention, unchanged-copy handling, preparation failures and history placement through a simulated native bridge.',
        'Single and multiple share paths, exact payload bytes, chunk concatenation, failed-write cleanup and Android share helper API-double tests.',
        'Release build, original signing certificate, APK version, asset equality and zero lint errors.'
    ],
    'limitations':[
        'No physical Android device attached. Installation, hardware decoding, device speed, background execution and receiver playback remain unverified.',
        'The quality fixtures are controlled image-derived animations and synthetic frames, not representative real-person camera footage.',
        'The 15 MiB target is soft. High-entropy long clips and their smaller copies may still be large.',
        'Smaller copies intentionally reduce dimensions/frame count. The clear original remains available.',
        'Manual byte limits can still reject outputs that cannot fit while respecting selected geometry and frame rate.',
        'Android 10+ image sharing can retain an album copy even if sharing is cancelled; deleting app history does not delete that copy.'
    ]
}
(root/'release/verification-v1.15.json').write_text(json.dumps(verification,ensure_ascii=False,indent=2),encoding='utf-8')
print(json.dumps({key:verification[key] for key in ['version','sha256','packagedAssetsVerified','lintErrors','lintWarnings']}))
