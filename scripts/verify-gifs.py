"""Validate generated JVM regression fixtures with an independent GIF decoder."""
from pathlib import Path
from PIL import Image, ImageChops, ImageStat

root = Path(__file__).resolve().parents[1]
branding = root / "branding"

for seed in range(4):
    with Image.open(branding / f"gifcheck-{seed}.gif") as gif:
        assert gif.n_frames == 9
        assert gif.info["loop"] == 0
        for index in range(9):
            gif.seek(index)
            assert gif.info["duration"] == [30, 40, 30][index % 3]
            frame = gif.convert("RGB")
            if index == 0:
                with Image.open(branding / "voyage-preview.png") as reference:
                    error = ImageStat.Stat(ImageChops.difference(frame, reference.convert("RGB")))
                    assert sum(error.mean) / 3 < 12
            elif index == 1:
                assert frame.getextrema() == ((255, 255),) * 3
            elif index == 2:
                assert frame.getpixel((0, 0)) == (0, 0, 0)
                frame.putpixel((0, 0), (255, 255, 255))
                assert frame.getextrema() == ((255, 255),) * 3

with Image.open(branding / "gifcheck-unchanged.gif") as gif:
    assert gif.n_frames == 6
    for index in range(6):
        gif.seek(index)
        assert gif.info["duration"] == 50
        expected = Image.new("RGB", (64, 48))
        if index in (2, 3):
            expected.paste((255, 255, 255), (12, 10, 24, 20))
        assert ImageChops.difference(gif.convert("RGB"), expected).getbbox() is None

quality = branding / "quality-v18.gif"
assert quality.stat().st_size <= 5 * 1048576
with Image.open(quality) as gif:
    assert gif.n_frames == 120
    assert max(gif.size) >= 320
    duration = 0
    for index in range(gif.n_frames):
        gif.seek(index)
        duration += gif.info["duration"]
        frame = gif.convert("RGB")
        if index in (0, 1, 59, 119):
            with Image.open(branding / f"quality-reference-{index}.png") as reference:
                error = ImageStat.Stat(ImageChops.difference(frame, reference.convert("RGB")))
                average = sum(error.mean) / 3
                assert average < 12, (index, average)
                print(f"Composited frame {index} mean color error {average:.3f}")
    assert duration == 6000

for fps in (10, 20, 23, 30):
    with Image.open(branding / f"pipeline-{fps}.gif") as gif:
        assert gif.n_frames == fps * 3
        duration = 0
        for index in range(gif.n_frames):
            gif.seek(index)
            duration += gif.info["duration"]
            gif.convert("RGB").load()
        assert duration == 3000

print("Independent GIF decoding, unchanged frames, delta restoration, timing and file limits passed")
