from pathlib import Path
import json,hashlib,re,shutil,zipfile
from datetime import datetime
root=Path.cwd(); release=root/'release'; apk=release/'口袋妖怪.apk'
results=json.loads((release/'regression-v1.35/existing-tests.json').read_text(encoding='utf-8'))
assert len(results)==24 and len({r['test'] for r in results})==24
assert all(r['exitCode']==0 and r['durationMs']>0 and not r['signal'] for r in results)
assert all((release/'regression-v1.35'/(r['test']+'.log')).is_file() for r in results)
storage=json.loads((release/'regression-v1.35/storage-results.json').read_text(encoding='utf-8'))
assert len(storage)==6 and all(r['passed'] for r in storage)
lint=(root/'android/app/build/reports/lint-results-release.txt').read_text(encoding='utf-8')
counts=re.search(r'(\d+) errors?, (\d+) warnings?',lint)
assert counts and int(counts[1])==0
assert 'BUILD SUCCESSFUL' in (release/'gradle-v1.35.txt').read_text(encoding='utf8')
assert 'Live preview passed.' in (release/'live-preview-v1.35.txt').read_text(encoding='utf8')
assert 'test-navigation-v135.cjs' in {r['test'] for r in results}
package=json.loads((release/'package-checks-v1.35.json').read_text(encoding='utf-8'))
signature=(release/'signature-full-v1.35.txt').read_text(encoding='utf-8-sig')
cert='cf6e55584e40fc365cc32b97c58d3f9e2cb28466da5dc8a8ca69eb7bddfb2aec'
assert 'certificate SHA-256 digest: '+cert in signature
for scheme in ['v2','v3','v4']:
    assert re.search(r'Verified using '+scheme+r' scheme[^\n]+true',signature)
assert 'Verification successful' in (release/'alignment-v1.35.txt').read_text(encoding='utf-8-sig')
badging=(release/'badging-v1.35.txt').read_text(encoding='utf-8-sig')
assert "name='com.framegif.studio' versionCode='36' versionName='1.35'" in badging
with zipfile.ZipFile(apk) as current,zipfile.ZipFile(release/'backup-before-reference-ui-v1.35/口袋妖怪.apk') as previous:
    for name in ['assets/public/app-icon.svg','assets/public/favicon.svg','assets/public/voyage.webp']:
        assert current.read(name)==previous.read(name),name+' unexpectedly changed'
    resources={n for n in current.namelist() if n.startswith('res/')}
    assert resources=={n for n in previous.namelist() if n.startswith('res/')}
    assert all(current.read(n)==previous.read(n) for n in resources)
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
assert package['sha256']==sha(apk) and package['packagedAssetsMatched']==13 and package['zipCrcPassed']
desktop=Path.home()/'Desktop/口袋妖怪.apk'
backup=release/'backup-before-reference-ui-v1.35/口袋妖怪.apk'
assert sha(backup)=='7a996f866bb9fd6e9d570b926cbeebc25ba7d2514a107420bbd62a1e8422ba12'
assert sha(desktop) in {sha(backup),sha(apk)},'Desktop APK changed since backup'
assert sha(apk)==sha(release/'verified-v1.35.apk')
import tempfile
with tempfile.NamedTemporaryFile(dir=desktop.parent,delete=False,suffix='.apk.tmp') as tmp:
    stage=Path(tmp.name)
try:
    shutil.copy2(apk,stage)
    assert sha(stage)==sha(apk)
    stage.replace(desktop)
finally:
    stage.unlink(missing_ok=True)
assert sha(apk)==sha(desktop)
result={
'version':'1.35','versionCode':36,'theme':'澄空','verifiedOn':datetime.now().astimezone().isoformat(),
'sha256':sha(apk),'certificateSha256':cert,'originalCertificateVerified':True,
'signatureSchemes':['v2','v3','v4'],'alignment16KiB':True,'zipCrcPassed':True,'packagedAssetsMatched':13,
'regressionSuitesPassed':24,'storageScenariosPassed':6,'lintErrors':0,'lintWarnings':int(counts[2]),
'desktopPath':str(desktop),'desktopMatchesRelease':True,'iconUnchanged':True,'launchPosterUnchanged':True,
'nativeResourcesUnchanged':len(resources),'livePreviewVerified':True,'deviceTested':False,'realModelApiTested':False,
'probeMode':'first-output','navigationTabs':['首页','监控','对话','工具','设置'],'notes':[
'Reference palette and full-width model, website and GIF entries. The circled landscape was excluded.',
'Five navigation tabs, recent conversations, tool history, search, settings, schedules and service actions retained.',
'Model and reasoning controls remain beside the chat composer. No device or live provider comparison was performed.']}
(release/'verification-v1.35.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8')
print(json.dumps({k:v for k,v in result.items() if k!='notes'},ensure_ascii=False,indent=2))
