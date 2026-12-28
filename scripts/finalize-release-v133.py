from pathlib import Path
import json,hashlib,re,shutil,zipfile
from datetime import datetime
root=Path.cwd(); release=root/'release'; apk=release/'口袋妖怪.apk'
results=json.loads((release/'regression-v1.33/existing-tests.json').read_text(encoding='utf-8'))
assert len(results)==23 and all(r['exitCode']==0 for r in results),'All 23 regression suites must pass before Desktop overwrite'
package=json.loads((release/'package-checks-v1.33.json').read_text(encoding='utf-8'))
signature=(release/'signature-full-v1.33.txt').read_text(encoding='utf-8-sig')
cert='cf6e55584e40fc365cc32b97c58d3f9e2cb28466da5dc8a8ca69eb7bddfb2aec'
assert 'certificate SHA-256 digest: '+cert in signature
for scheme in ['v2','v3','v4']:
    assert re.search(r'Verified using '+scheme+r' scheme[^\n]+true',signature)
assert 'Verification successful' in (release/'alignment-v1.33.txt').read_text(encoding='utf-8-sig')
badging=(release/'badging-v1.33.txt').read_text(encoding='utf-8-sig')
assert "name='com.framegif.studio' versionCode='34' versionName='1.33'" in badging
with zipfile.ZipFile(apk) as current,zipfile.ZipFile(release/'backup-before-probe-v1.33/口袋妖怪.apk') as previous:
    for name in ['assets/public/app-icon.svg','assets/public/favicon.svg','assets/public/voyage.webp']:
        assert current.read(name)==previous.read(name),name+' unexpectedly changed'
    resources={n for n in current.namelist() if n.startswith('res/')}
    assert resources=={n for n in previous.namelist() if n.startswith('res/')}
    assert all(current.read(n)==previous.read(n) for n in resources)
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
assert package['sha256']==sha(apk) and package['packagedAssetsMatched']==13 and package['zipCrcPassed']
desktop=Path('C:/Users/33078/Desktop/口袋妖怪.apk');shutil.copy2(apk,desktop)
assert sha(apk)==sha(desktop)
result={
'version':'1.33','versionCode':34,'theme':'澄空','verifiedOn':datetime.now().astimezone().isoformat(),
'sha256':sha(apk),'certificateSha256':cert,'originalCertificateVerified':True,
'signatureSchemes':['v2','v3','v4'],'alignment16KiB':True,'zipCrcPassed':True,'packagedAssetsMatched':13,
'regressionSuitesPassed':23,'storageScenariosPassed':6,'lintErrors':0,'lintWarnings':21,
'desktopPath':str(desktop),'desktopMatchesRelease':True,'iconUnchanged':True,'launchPosterUnchanged':True,
'nativeResourcesUnchanged':len(resources),'livePreviewVerified':True,'deviceTested':False,'realModelApiTested':False,
'probeMode':'first-output','notes':[
'An unfinished response after valid first output previously caused a false timeout. This was reproduced before the fix.',
'Health monitoring and model benchmarks now finish after the first valid content or reasoning text. Full-response completeness is outside these probes.',
'The four-token monitoring budget and sixteen-token benchmark budget were removed. Foreground and background send the same short prompt without forced sampling parameters.',
'First data frame is diagnostic only. Role and whitespace frames never substitute for model first output.',
'Chat retains normal full streaming. Existing history is preserved and new results use the corrected probe.',
'One added UI test reset its fixture during reload. The fixture was fixed and the complete test was rerun, retaining the initial failure record.',
'No physical Xiaomi or actual relay comparison was performed. Client timings include network transit.',
'The existing 21 Android lint warnings remain.']}
(release/'verification-v1.33.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8')
print(json.dumps({k:v for k,v in result.items() if k!='notes'},ensure_ascii=False,indent=2))
