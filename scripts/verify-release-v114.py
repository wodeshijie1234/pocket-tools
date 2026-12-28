import hashlib
import json
import zipfile
import xml.etree.ElementTree as ET
from pathlib import Path

root = Path(__file__).resolve().parents[1]
apk = root / 'release/帧间.apk'
assets = root / 'android/app/src/main/assets/public'
with zipfile.ZipFile(apk) as package:
    files = [file for file in assets.rglob('*') if file.is_file()]
    for file in files:
        assert package.read('assets/public/' + file.relative_to(assets).as_posix()) == file.read_bytes(), str(file)
    dex = b''.join(package.read(name) for name in package.namelist() if name.endswith('.dex'))
    assert b'autoFps' in dex and b'autoLimit' in dex and b'shareGif' in dex
info = (root / 'release/apk-info.txt').read_text(encoding='utf-8-sig')
assert "versionCode='15'" in info and "versionName='1.14'" in info and "name='com.framegif.studio'" in info
lint = ET.parse(root / 'android/app/build/reports/lint-results-release.xml').getroot()
assert not any(issue.attrib.get('severity') in ['Error', 'Fatal'] for issue in lint)
source = (root / 'android/app/src/main/java/com/framegif/studio/VideoToGif.java').read_text(encoding='utf-8')
assert 'GifSmartPlan.initial' in source and 'plan.retry' in source
assert 'new Attempt(file,w,h,frameCount,ticks,limit,automatic)' in source
stress = json.loads((root / 'branding/smart-v114/verified.json').read_text())
assert len(stress) == 4 and all(row['bytes'] <= 50 * 1048576 for row in stress)
assert {row['seconds'] for row in stress} == {6, 12, 20}
assert all(row['durationMsVerified'] == row['seconds'] * 1000 for row in stress)
assert all(max(row['sampleColorErrors']) < 13 for row in stress)
verification = {
    'version': '1.14', 'versionCode': 15,
    'sha256': hashlib.sha256(apk.read_bytes()).hexdigest(),
    'certificateSha256': 'cf6e55584e40fc365cc32b97c58d3f9e2cb28466da5dc8a8ca69eb7bddfb2aec',
    'packagedAssetsVerified': len(files), 'lintErrors': 0,
    'lintWarnings': sum(issue.attrib.get('severity') == 'Warning' for issue in lint),
    'changes': [
        'Automatic mode preserves aspect ratio and crops, while planning an initial size up to a 960-pixel long edge.',
        'Measured overflow triggers bounded retries that adjust geometry and, when frame-rate mode is automatic, frame count. Total playback duration is preserved.',
        'Prefer a 640-pixel long edge. Extreme 20-second high-entropy content can reduce toward 384 squared pixels and 10 fps, with more pixels retained for wide or tall content.',
        'Adaptive 256-color palettes, filtered resizing, frame delta encoding and lossless cache are retained.',
        'Manual byte limits retain strict failure behavior. Original dimensions remain available with a manual limit.',
        'The original-size choice is explicitly labelled original aspect ratio with smart dimensions when the byte limit is automatic.'
    ],
    'stressFixtures': stress,
    'passed': [
        'Original 1920x1080 high-entropy frames exceeded the 50 MiB limit, reproducing the previous failure.',
        'Production Java byte-budget writer and smart plan completed landscape, portrait, square and deliberately underestimated cases.',
        'Independent Pillow decoding verified frame counts, durations, looping, animation changes, size bounds and mean color error against scaled reference images.',
        'Conservative entropy-bound planning, no upscaling, aspect ratio, memory ceiling, fixed manual rate and large frame-rate input.',
        'Production YUV rendering, cache isolation, crop and rotation checks, frame grouping, byte limits and cancellation.',
        'UI regression for smart defaults, original-ratio labels, manual controls, preview, crop, tasks, resume, history, favorites, batch operations and sharing.',
        'Share helper API-double tests, original GIF byte preservation, preference migration and icon checks.',
        'Release build, lint, v2/v3 original certificate, version and packaged assets.'
    ],
    'limitations': [
        'No Android device or emulator was used. Hardware decoding, speed and third-party app delivery remain unverified on a device.',
        'Stress tests execute the actual smart plan and GIF writer on the JVM with desktop filtered resizing. They do not execute the Android media decoder.',
        'Automatic mode may reduce resolution and frame rate for complex content. It does not provide lossless source quality.',
        'Manual size and frame-rate choices can still exceed the selected limit and require adjustment.'
    ],
    'inheritedShareBehavior': 'Android 10+ GIF sharing can retain a deduplicated original GIF in the system album even if the chooser is cancelled. Deleting app history does not remove that copy.'
}
(root / 'release/verification-v1.14.json').write_text(json.dumps(verification, ensure_ascii=False, indent=2), encoding='utf-8')
print(json.dumps({key: verification[key] for key in ['version', 'sha256', 'packagedAssetsVerified', 'lintErrors', 'lintWarnings']}))
