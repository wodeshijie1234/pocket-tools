"""Run existing production Java checks while preserving earlier release artifacts."""
from pathlib import Path
import json, os, shutil, subprocess, tempfile, time

root = Path(__file__).resolve().parents[1]
out = root / 'release/audit-2026-12-21/native'
(out / 'branding').mkdir(parents=True, exist_ok=True)
java = Path(os.environ['TEMP']) / 'gif-apk-tools/jdk/zulu21.50.19-ca-jdk21.0.11-win_x64'
sdk = Path(os.environ['TEMP']) / 'gif-apk-tools/android-sdk'
for name in ['voyage-preview.png', 'one-piece.png', 'dusk-sample.jpg', 'quality-v18.gif']:
    shutil.copyfile(root / 'branding' / name, out / 'branding' / name)
results = []

def run(name, command):
    start = time.monotonic()
    result = subprocess.run(command, cwd=out, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                            text=True, encoding='utf-8', errors='replace', timeout=600)
    (out / (name + '.log')).write_text(result.stdout, encoding='utf-8')
    results.append(dict(name=name, exitCode=result.returncode, seconds=round(time.monotonic()-start, 2)))
    (out / 'results.json').write_text(json.dumps(results, indent=2), encoding='utf-8')
    print(results[-1], result.stdout[-1500:], flush=True)
    return result.returncode == 0

with tempfile.TemporaryDirectory(prefix='pocket-audit-java-') as directory:
    production = root / 'android/app/build/intermediates/javac/release/compileReleaseJavaWithJavac/classes'
    capacitor = root / 'node_modules/@capacitor/android/capacitor/build/intermediates/javac/release/compileReleaseJavaWithJavac/classes'
    cp = os.pathsep.join(map(str, [directory, production, capacitor, sdk / 'platforms/android-37/android.jar']))
    names = ['NativeChecks', 'FeatureChecks', 'PipelineChecks', 'SmartBudgetChecks', 'ShareFileChecks', 'GifCheck', 'PolicyChecks', 'GifReaderChecks']
    if run('compile', [str(java/'bin/javac.exe'), '-encoding', 'UTF-8', '-cp', cp, '-d', directory,
                       *[str(root/'scripts'/(name+'.java')) for name in names]]):
        for name in names[:-1]:
            run(name, [str(java/'bin/java.exe'), '-Xmx768m', '-cp', cp, 'com.framegif.studio.'+name])
        run('GifReaderChecks', [str(java/'bin/java.exe'), '-Xmx768m', '-cp', cp, 'com.framegif.studio.GifReaderChecks',
            'branding/policy-v115/text-still.gif', 'branding/policy-v115/animation.gif', 'branding/gifcheck-unchanged.gif', 'branding/quality-v18.gif'])
raise SystemExit(any(result['exitCode'] != 0 for result in results))
