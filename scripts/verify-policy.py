import json,zlib
from pathlib import Path
from PIL import Image,ImageChops,ImageStat
root=Path(__file__).resolve().parents[1]
folder=root/'branding/policy-v115'
records=json.loads((folder/'results.json').read_text())
for item in records:
    with Image.open(folder/(item['name']+'.gif')) as gif:
        assert gif.size==(item['width'],item['height']) and gif.n_frames==item['frames']
        assert gif.info['loop']==0
        milliseconds=0;errors=[]
        for n in range(gif.n_frames):
            gif.seek(n);milliseconds+=gif.info['duration']
            if n in (0,gif.n_frames//2,gif.n_frames-1):
                ref=Image.open(folder/f"{item['name']}-{n}.png").convert('RGB')
                error=sum(ImageStat.Stat(ImageChops.difference(gif.convert('RGB'),ref)).mean)/3
                assert error<14,(item['name'],n,error);errors.append(round(error,3))
        assert milliseconds==item['seconds']*1000
        item['verifiedMs']=milliseconds;item['colorErrors']=errors
    print(item)
for manifest in list(folder.glob('*.reader.json'))+[root/'branding/gifcheck-unchanged.gif.reader.json',root/'branding/quality-v18.gif.reader.json']:
    data=json.loads(manifest.read_text())
    path=Path(str(manifest).removesuffix('.reader.json'))
    with Image.open(path) as gif:
        assert gif.size==(data['width'],data['height']) and gif.n_frames==len(data['frames'])
        for n,(ticks,crc) in enumerate(data['frames']):
            gif.seek(n)
            rgba=gif.convert('RGBA');background=Image.new('RGBA',gif.size,(0,0,0,255));background.alpha_composite(rgba)
            assert zlib.crc32(background.convert('RGB').tobytes())==crc,(path,n)
            assert gif.info['duration']==ticks*10,(path,n,'duration')
    print('Reader pixels and timings match Pillow',path.name)
for name in ['complex-20s','text-still']:
    path=folder/(name+'-copy.gif');result=json.loads(Path(str(path)+'.result.json').read_text())
    with Image.open(path) as gif:
        duration=0
        for n in range(gif.n_frames):gif.seek(n);duration+=gif.info['duration'];gif.convert('RGB').load()
        assert duration==round(result['seconds']*1000)
        assert gif.size==(result['width'],result['height'])
        assert gif.n_frames==round(result['rate']*result['seconds'])
    if name=='complex-20s':assert path.stat().st_size<(folder/(name+'.gif')).stat().st_size
    print('Independent copy decode passed',name,result)
(folder/'verified.json').write_text(json.dumps(records,indent=2))
print('Independent policy, timing, palette quality, streaming reader and separate-copy checks passed')
