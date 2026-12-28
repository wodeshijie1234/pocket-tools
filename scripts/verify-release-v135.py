"""Verify the release archive and exact packaged web assets without installing it."""
from pathlib import Path
import hashlib
import json
import sys
import zipfile

root = Path(__file__).resolve().parents[1]
apk = Path(sys.argv[1]) if len(sys.argv) > 1 else root / 'release/口袋妖怪.apk'
assets = root / 'android/app/src/main/assets'
checked = []
with zipfile.ZipFile(apk) as archive:
    corrupt = archive.testzip()
    if corrupt:
        raise SystemExit('Corrupt ZIP member: ' + corrupt)
    for source in sorted(assets.rglob('*')):
        if not source.is_file():
            continue
        name = 'assets/' + source.relative_to(assets).as_posix()
        data = source.read_bytes()
        if archive.read(name) != data:
            raise SystemExit('Packaged asset mismatch: ' + name)
        checked.append({'name': name, 'sha256': hashlib.sha256(data).hexdigest()})
result = {'zipCrcPassed': True, 'sha256': hashlib.sha256(apk.read_bytes()).hexdigest(),
          'packagedAssetsMatched': len(checked), 'assets': checked}
(root / 'release/package-checks-v1.35.json').write_text(json.dumps(result, indent=2), encoding='utf-8')
print(json.dumps({key: value for key, value in result.items() if key != 'assets'}))

