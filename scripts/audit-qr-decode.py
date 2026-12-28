from pathlib import Path
import json, os, sys
sys.path.insert(0, str(Path(os.environ['TEMP']) / 'gif-apk-tools/qr-validation'))
import zxingcpp
from PIL import Image, ImageDraw
root = Path(__file__).resolve().parents[1]
out = root / 'release/audit-2026-12-21'
results = []
for fixture in json.loads((out / 'qr-fixtures.json').read_text(encoding='utf-8')):
    modules = fixture['modules']
    scale = 6
    image = Image.new('L', ((len(modules)+8)*scale, (len(modules)+8)*scale), 255)
    draw = ImageDraw.Draw(image)
    for y, row in enumerate(modules):
        for x, cell in enumerate(row):
            if cell:
                left, top = (x+4)*scale, (y+4)*scale
                draw.rectangle((left, top, left+scale-1, top+scale-1), fill=0)
    decoded = zxingcpp.read_barcode(image)
    passed = decoded is not None and decoded.bytes == fixture['text'].encode('utf-8')
    results.append(dict(name=fixture['name'], passed=passed, version=fixture['version']))
    if not passed:
        image.save(out / (fixture['name']+'.png'))
        print('FAIL', fixture['name'], repr(decoded.text if decoded else None))
(out / 'qr-results.json').write_text(json.dumps(results, indent=2), encoding='utf-8')
print('Independent QR decoding', sum(result['passed'] for result in results), '/', len(results))
raise SystemExit(any(not result['passed'] for result in results))
