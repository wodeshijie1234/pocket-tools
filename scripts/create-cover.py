"""Render the app's offline dusk landscape and the small sample used in UI checks."""
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw
root=Path(__file__).resolve().parents[1]
rng=np.random.default_rng(178)
w,h=2304,1800
Y,X=np.mgrid[0:h,0:w].astype("float32")
x=(X-w/2)/h
y=Y/h
def noise(a,b):
    return np.asarray(Image.fromarray(rng.normal(size=(b,a)).astype('float32')).resize((w,h),Image.Resampling.BICUBIC))
def ramp(t,stops):
    return np.stack([np.interp(t,[s[0] for s in stops],[s[1][i] for s in stops]) for i in range(3)],axis=-1).astype('float32')
def blend(base,c,m):
    m=np.clip(m,0,1)[:,:,None]
    base[:]=base*(1-m)+np.float32(c)*m
sky=ramp(y,[(0,[29,54,94]),(.135,[84,119,158]),(.245,[169,181,192]),(.322,[240,176,149]),(.393,[255,184,119]),(.46,[254,203,141])])
clouds=noise(5,35)+.36*noise(18,135)+.15*noise(68,450)
blend(sky,[255,208,175],np.maximum(clouds-.45,0)*.20*np.exp(-((y-.23)/.125)**2))
sun=(-.048,.335)
r=np.hypot(x-sun[0],y-sun[1])
blend(sky,[255,171,108],np.exp(-r*12)*.75)
blend(sky,[255,211,128],np.exp(-r*37)*.76)
blend(sky,[255,246,201],(.043-r)*1800)
def ridge(keys,col,amp,level):
    line=np.interp(x[0],[k[0] for k in keys],[k[1] for k in keys])
    for i in range(8):
        a=19*2**i
        line+=np.interp(x[0],np.linspace(-.64,.64,a),rng.normal(size=a))*amp*.56**i
    blend(sky,col,(y-line)*1800)
    blend(sky,[255,167,119],np.exp(-((x+.04)/.17)**2)*level*(y>line))
ridge([(-.64,.25),(-.19,.35),(-.09,.39),(.03,.37),(.1,.335),(.23,.308),(.64,.23)],[148,119,137],.013,.59)
ridge([(-.64,.16),(-.28,.283),(-.22,.32),(-.12,.373),(-.045,.415),(.005,.41),(.14,.348),(.29,.32),(.64,.31)],[85,92,131],.009,.47)
ridge([(-.64,.21),(-.27,.34),(-.16,.389),(-.085,.403),(-.018,.437),(.06,.416),(.14,.366),(.25,.319),(.64,.17)],[49,72,111],.009,.24)
ridge([(-.64,.15),(-.25,.367),(-.16,.408),(-.108,.417),(-.07,.447),(.021,.442),(.137,.399),(.32,.295),(.64,.24)],[22,46,80],.007,.15)
line=.434
waves=.65*noise(70,1100)+.32*noise(245,1400)+noise(19,520)*.22
u=np.maximum(y-line,0)
ref=(np.clip(line-u*.89+waves*(.001+u*.16),0,line)*h).astype('int32')
water=sky[ref,X.astype('int32')].copy()
water*=np.clip(.84+waves[:,:,None]*.047,0,1)
blend(water,[45,86,131],.15+np.sqrt(u)*.91)
reflection=np.abs(x-sun[0]+waves*(.006+.23*u))
blend(water,[255,166,102],np.exp(-reflection/(.016+.17*u))*np.exp(-u*7)*.81)
blend(water,[255,220,150],(reflection<(.002+.038*u))*(waves>-.28)*np.exp(-u*6))
blend(water,[13,29,51],np.clip((u-.036)/.235,0,1)**.85)
blend(sky,water,y>=line)
img=Image.fromarray(np.clip(sky,0,255).astype('uint8'))
d=ImageDraw.Draw(img)
def points(coords,cx,cy,scale):
    return [(round(w/2+h*(cx+a*scale)),round(h*(cy+b*scale))) for a,b in coords]
for a,b,c in [(-.115,.248,.018),(-.084,.23,.011),(.106,.274,.009),(.126,.255,.015),(.153,.261,.008)]:
    d.polygon(points([(-.6,-.08),(-.26,-.07),(0,.05),(.24,-.22),(.6,-.32),(.22,-.12),(.04,.15),(-.08,.14),(-.27,.01)],a,b,c),fill=(31,46,70))
a,b,c=.059,.49,.069
def boat(coords,color):
    d.polygon(points(coords,a,b,c),fill=color)
boat([(-.42,-.07),(.36,-.07),(.26,0),(-.29,0)],'#101f32')
boat([(-.03,-1),(-.016,-1),(-.016,-.06),(-.03,-.06)],'#192237')
boat([(-.05,-.93),(-.05,-.11),(-.36,-.14),(-.31,-.4)],'#fff1cd')
boat([(0,-.84),(.03,-.13),(.29,-.16)],'#f69a6f')
boat([(-.03,-.98),(-.17,-.94),(-.03,-.91)],'#d95336')
for i in range(50):
    p=i/50
    cx=a+rng.normal()*.002
    length=(1-p)*rng.random()*.018
    d.line(points([(-length,0),(length,0)],cx,b+.002+p*.043,1),fill=(180,157,138) if i%3 else (37,53,77))
pixels=np.asarray(img).astype('float32')
pixels+=rng.normal(size=(h,w,1))*(1.7+3.6*np.clip(1-(y-.53)*9,0,1))[:,:,None]
out=Image.fromarray(np.clip(pixels,0,255).astype('uint8'))
out.save(root/'android-ui'/'public'/'dusk.webp',quality=89,method=5)
out.crop((752,0,1552,1710)).resize((390,834)).save(root/'branding'/'dusk-check.png')
out.crop((656,278,1656,1028)).save(root/'branding'/'dusk-sample.jpg',quality=94)
