"""Repeatable desktop acceptance runner. Device tests are explicitly excluded."""
import datetime, json, os, subprocess, sys, tempfile, time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'release/acceptance-v115'
OUT.mkdir(parents=True, exist_ok=True)
JAVA = Path(os.environ['TEMP']) / 'gif-apk-tools/jdk/zulu21.50.19-ca-jdk21.0.11-win_x64'
SDK = Path(os.environ['TEMP']) / 'gif-apk-tools/android-sdk'
ENV = dict(os.environ, JAVA_HOME=str(JAVA), ANDROID_HOME=str(SDK), ANDROID_SDK_ROOT=str(SDK),
           GRADLE_USER_HOME=str(Path(os.environ['TEMP']) / 'gif-apk-tools/gradle-cache'))
ENV['PATH'] = str(JAVA / 'bin') + os.pathsep + ENV['PATH']
records = []

def run(name, command, timeout=600, extra_env=None):
    began = time.perf_counter()
    print('RUN', name, flush=True)
    try:
        result = subprocess.run(command, cwd=ROOT, env=dict(ENV, **(extra_env or {})), text=True, encoding='utf-8', errors='replace',
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=timeout)
        output, code = result.stdout, result.returncode
    except subprocess.TimeoutExpired as error:
        output, code = str(error), -1
    (OUT / (name + '.log')).write_text(output, encoding='utf-8')
    records.append(dict(name=name, passed=code == 0, exitCode=code, elapsedSeconds=round(time.perf_counter()-began, 3), command=command))
    (OUT / 'regression.json').write_text(json.dumps(dict(timestamp=datetime.datetime.now().astimezone().isoformat(), tests=records,
        environment='Windows desktop. Android APIs are replaced only in tests that explicitly say so. No attached phone.'), ensure_ascii=False, indent=2), encoding='utf-8')
    print(('PASS' if code == 0 else 'FAIL'), name, records[-1]['elapsedSeconds'], output[-1600:], flush=True)
    return code == 0

with tempfile.TemporaryDirectory(prefix='framegif-acceptance-') as folder:
    classes = ROOT / 'android/app/build/intermediates/javac/release/compileReleaseJavaWithJavac/classes'
    capacitor = ROOT / 'node_modules/@capacitor/android/capacitor/build/intermediates/javac/release/compileReleaseJavaWithJavac/classes'
    cp = os.pathsep.join(map(str, [folder, classes, capacitor, SDK / 'platforms/android-37/android.jar']))
    names = ['NativeChecks','FeatureChecks','PipelineChecks','SmartBudgetChecks','ShareFileChecks','GifCheck','PolicyChecks','GifReaderChecks']
    if run('compile-production-checks', [str(JAVA/'bin/javac.exe'), '-encoding','UTF-8','-cp',cp,'-d',folder,*[str(ROOT/f'scripts/{name}.java') for name in names]]):
        for name in names[:-1]:
            run(name, [str(JAVA/'bin/java.exe'),'-Xmx768m','-cp',cp,'com.framegif.studio.'+name])
        run('GifReaderChecks', [str(JAVA/'bin/java.exe'),'-Xmx768m','-cp',cp,'com.framegif.studio.GifReaderChecks',
            'branding/policy-v115/text-still.gif','branding/policy-v115/animation.gif',
            'branding/policy-v115/disposal.gif','branding/gifcheck-unchanged.gif','branding/quality-v18.gif'])
    for name in ['test-copy-native.py','verify-policy.py','verify-gifs.py','test-native-share.py']:
        run(name.removesuffix('.py'), [sys.executable,str(ROOT/'scripts'/name)])
    for name in ['test-preferences.cjs','check-native-share.cjs','verify-icons.cjs','test-features.cjs','test-app.cjs']:
        run(name.removesuffix('.cjs'), ['node',str(ROOT/'scripts'/name)])
    if '--full' in sys.argv:
        if run('full-pipeline', [sys.executable,'scripts/acceptance-pipeline.py']):
            run('pipeline-independent-quality', [sys.executable,'scripts/acceptance-quality.py'])
        run('copy-repeat-benchmark', [sys.executable,'scripts/test-copy-native.py','--benchmark'])
        run('real-large-share', ['node','scripts/check-native-share.cjs'], extra_env={
            'LARGE_SHARE_PATH':str(ROOT/'branding/policy-v115/complex-20s.gif'),
            'LARGE_SHARE_REPORT':str(OUT/'large-share.json')})
    run('gradle-release-lint', [str(Path(os.environ['TEMP'])/'gif-apk-tools/gradle/gradle-9.8.2/bin/gradle.bat'),
        '-p','android','assembleRelease','lintRelease','--offline','--console=plain','--no-daemon'], 900)
    run('verify-release-v115', [sys.executable,'scripts/verify-release-v115.py'])
print('TOTAL',len(records),'FAILED',sum(not r['passed'] for r in records),flush=True)
raise SystemExit(any(not r['passed'] for r in records))
