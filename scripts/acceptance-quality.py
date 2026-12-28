"""Independent Pillow/FFmpeg checks for integration outputs; compare source details explicitly."""
import hashlib, json, statistics, subprocess
from pathlib import Path
import numpy as np
from PIL import Image, ImageChops, ImageDraw, ImageFont, ImageStat

ROOT=Path(__file__).resolve().parents[1]
FOLDER=ROOT/'branding/acceptance-v115'
REPORT=ROOT/'release/acceptance-v115'
records=json.loads((FOLDER/'results.json').read_text())
quality=[]
panels=[]
for item in records:
    path=FOLDER/(item['name']+'.gif')
    with Image.open(path) as gif:
        assert gif.format=='GIF' and gif.info['loop']==0
        assert gif.size==(item['width'],item['height'])
        assert gif.n_frames==round(item['rate']*item['seconds'])
        duration=0
        for n in range(gif.n_frames):
            gif.seek(n);assert gif.info['duration']>=10
            duration+=gif.info['duration'];gif.convert('RGB').load()
        assert duration==round(item['seconds']*1000),(item['name'],duration)
        assert path.stat().st_size==item['bytes']
        # Original decoded media, before the app's resizing and GIF quantization.
        if item['name'].endswith('-0') and item['source']!='burst':
            props=dict(line.split('=') for line in (FOLDER/(item['source']+'.properties')).read_text().splitlines())
            w,h=int(props['width']),int(props['height']);rate=float(props['rate'])
            samples=[]
            with (FOLDER/(item['source']+'.rgb')).open('rb') as raw:
                for n in [0,gif.n_frames//4,gif.n_frames//2,3*gif.n_frames//4,gif.n_frames-1]:
                    # The controlled source supplies the closest preceding decoded frame.
                    frame=min(int(n/item['rate']*rate+1e-7),round(float(props['duration'])/1000*rate)-1)
                    raw.seek(frame*w*h*3)
                    original=Image.frombytes('RGB',(w,h),raw.read(w*h*3))
                    reference=original.resize(gif.size,Image.Resampling.BILINEAR)
                    gif.seek(n);decoded=gif.convert('RGB')
                    a,b=np.asarray(reference,dtype=np.float32),np.asarray(decoded,dtype=np.float32)
                    mae=float(np.abs(a-b).mean());mse=float(np.square(a-b).mean())
                    psnr=99.0 if mse==0 else float(10*np.log10(255**2/mse))
                    # Luma gradients show retained edges, in addition to palette error.
                    la=a@np.array([.299,.587,.114]);lb=b@np.array([.299,.587,.114])
                    ea=np.abs(np.diff(la,axis=0)).mean()+np.abs(np.diff(la,axis=1)).mean()
                    eb=np.abs(np.diff(lb,axis=0)).mean()+np.abs(np.diff(lb,axis=1)).mean()
                    samples.append(dict(frame=n,sourceFrame=frame,mae=round(mae,3),psnr=round(psnr,3),edgeRatio=round(float(eb/max(ea,1e-6)),3)))
                    assert mae<18,(item['name'],n,mae)
                    if n==gif.n_frames//2:
                        panel=Image.new('RGB',(720,264),'#f4f2ed');draw=ImageDraw.Draw(panel)
                        font=ImageFont.truetype('C:/Windows/Fonts/arial.ttf',16)
                        draw.text((10,8),item['source']+' | reference at export size / GIF',fill='#222222',font=font)
                        for im,x in [(reference,10),(decoded,365)]:
                            im.thumbnail((345,225));panel.paste(im,(x,34))
                        panels.append(panel)
                    if item['source']=='still-text' and n==0:
                        # Compare the source lettering and the same lettering after downscaling.
                        original.crop((20,20,800,220)).save(REPORT/'text-source.png')
                        box=(round(20*item['width']/w),round(20*item['height']/h),round(800*item['width']/w),round(220*item['height']/h))
                        reference.crop(box).resize((780,200)).save(REPORT/'text-resized.png')
                        decoded.crop(box).resize((780,200)).save(REPORT/'text-export.png')
            quality.append(dict(name=item['name'],samples=samples))
    # Independent FFmpeg structural check for all integrations, not just sampled pixels.
    result=subprocess.run(['ffmpeg','-hide_banner','-loglevel','error','-i',str(path),'-f','null','-'],capture_output=True,text=True)
    assert result.returncode==0 and not result.stderr.strip(),(path,result.stderr)

performance=[]
for name in ['motion','still-text','dark','portrait','low-rate','burst']:
    rows=[r for r in records if r['name'] in [name+'-'+str(n) for n in range(3)]]
    hashes=[hashlib.sha256((FOLDER/(r['name']+'.gif')).read_bytes()).hexdigest() for r in rows]
    assert len(set(hashes))==1,('Non-deterministic output',name)
    performance.append(dict(name=name,repeats=3,timesMs=[r['elapsedMs'] for r in rows],medianMs=statistics.median(r['elapsedMs'] for r in rows),
        maxMs=max(r['elapsedMs'] for r in rows),seconds=rows[0]['seconds'],rate=rows[0]['rate'],width=rows[0]['width'],height=rows[0]['height'],
        bytes=rows[0]['bytes'],attempts=rows[0]['attempts'],sha256=hashes[0]))
assert next(r for r in performance if r['name']=='burst')['attempts']>1,'Burst fixture did not exercise retry'
if panels:
    contact=Image.new('RGB',(720,264*len(panels)))
    for n,panel in enumerate(panels):contact.paste(panel,(0,n*264))
    contact.save(REPORT/'quality-contact.png')
(REPORT/'pipeline-verification.json').write_text(json.dumps(dict(outputsVerified=len(records),quality=quality,performance=performance,
    caveat='Desktop JVM with FFmpeg-predecoded frames and Android API doubles. These are not phone measurements. Source MAE includes resizing, color conversion and palette error.'),indent=2),encoding='utf-8')
print(json.dumps(performance,indent=2))
print('Independent Pillow full-frame timing, FFmpeg decode, deterministic output and source quality checks passed')
