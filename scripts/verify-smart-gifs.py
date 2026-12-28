"""Decode the production-encoded large-input fixtures with Pillow."""
import json
from pathlib import Path
from PIL import Image, ImageChops, ImageStat

root = Path(__file__).resolve().parents[1] / 'branding/smart-v114'
records = json.loads((root / 'results.json').read_text())
for item in records:
    path = root / (item['name'] + '.gif')
    assert path.stat().st_size == item['bytes'] <= 50 * 1048576
    with Image.open(path) as gif:
        assert gif.size == (item['width'], item['height'])
        assert gif.n_frames == item['frames']
        assert gif.info['loop'] == 0
        milliseconds = 0
        sampled = []
        errors = []
        for index in range(gif.n_frames):
            gif.seek(index)
            milliseconds += gif.info['duration']
            frame = gif.convert('RGB')
            frame.load()
            if index in (0, gif.n_frames // 2, gif.n_frames - 1):
                reference = Image.open(root / f"{item['name']}.gif-{index}.png").convert('RGB')
                error = sum(ImageStat.Stat(ImageChops.difference(frame, reference)).mean) / 3
                assert error < 13, (item['name'], index, error)
                errors.append(round(error, 3))
                sampled.append(frame.copy())
        assert milliseconds == item['seconds'] * 1000
        assert ImageChops.difference(sampled[0], sampled[1]).getbbox()
        item['durationMsVerified'] = milliseconds
        item['sampleColorErrors'] = errors
        print(item)
(root / 'verified.json').write_text(json.dumps(records, indent=2), encoding='utf-8')
print('Independent dimensions, animation frames, exact duration, looping, byte limit and color-error checks passed')
