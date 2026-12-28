from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

root=Path(__file__).resolve().parent
regular='C:/Windows/Fonts/msyh.ttc'
bold='C:/Windows/Fonts/msyhbd.ttc'
ink='#223650'
muted='#64768C'
blue='#3D649D'
green='#3A8074'
yellow='#AC7425'
red='#B44848'

def font(size,heavy=False): return ImageFont.truetype(bold if heavy else regular,size)
def label(draw,xy,text,size=24,color=ink,heavy=False,anchor=None):
    draw.text(xy,text,font=font(size,heavy),fill=color,anchor=anchor)
def clean(image,box,color): ImageDraw.Draw(image).rectangle(box,fill=color)

board=Image.open(root/'chengkong-five-pages.png').convert('RGB')
boxes=[('home',(24,230,606,1405)),('monitor',(633,230,1219,1405)),
       ('chat',(1247,230,1828,1405)),('tools',(1853,230,2440,1405)),
       ('settings',(2467,230,3047,1405))]
pages={name:board.crop(box) for name,box in boxes}

# Keep the actual chosen app artwork intact instead of the generated interpretation.
home=pages['home'];d=ImageDraw.Draw(home)
clean(home,(29,30,94,96),'#F4F7FC')
art=Image.open(root.parent.parent/'branding/pocket-source.png').convert('RGB').resize((55,55),Image.Resampling.LANCZOS)
mask=Image.new('L',(55,55));ImageDraw.Draw(mask).rounded_rectangle((0,0,54,54),radius=14,fill=255)
home.paste(art,(35,37),mask)

# The overview and detail screen must describe the same example state.
d.rounded_rectangle((30,197,548,434),radius=28,fill='#EDF5F7')
for x,h in [(57,15),(66,23),(75,31)]: d.rounded_rectangle((x,252-h,x+5,252),radius=1,fill=ink)
label(d,(93,221),'服务概览',27,heavy=True)
d.line([(509,225),(518,235),(509,245)],fill=ink,width=3)
d.ellipse((54,293,68,307),fill=red)
label(d,(82,281),'模型 1 正常 · 1 偏慢 · 1 异常',23)
d.ellipse((54,336,68,350),fill=green)
label(d,(82,324),'站点 2/2 正常',24)
d.line((56,375,521,375),fill='#D8E4EC',width=2)
label(d,(56,392),'最近检测 14:21',20,color=muted)

monitor=pages['monitor'];d=ImageDraw.Draw(monitor)
clean(monitor,(28,215,341,255),'#F7FAFD')
for x,color,text in [(39,green,'1 正常'),(139,yellow,'1 偏慢'),(240,red,'1 异常')]:
    d.ellipse((x-6,233-6,x+6,233+6),fill=color)
    label(d,(x+12,217),text,20)
for y,time,color,bg in [(440,'14:21',green,'#EFF7F5'),(641,'14:19',yellow,'#FBF6F0'),(842,'14:17',red,'#FCF2F3')]:
    clean(monitor,(45,y-7,330,y+26),bg)
    d.ellipse((53,y+4,66,y+17),fill=color)
    label(d,(76,y-5),'最新首字 · '+time,19,color=muted)
d.rounded_rectangle((28,896,556,977),radius=26,fill='#FFF0F0')
d.ellipse((50,920,78,948),outline='#EB8A8A',width=2)
label(d,(64,933),'!',23,color=red,heavy=True,anchor='mm')
label(d,(99,916),'首字超过 10 秒',25,color=red,heavy=True)
d.line([(525,926),(534,936),(525,946)],fill=red,width=3)

settings=pages['settings'];d=ImageDraw.Draw(settings)
clean(settings,(439,723,504,773),'#FBFCFF')
label(d,(451,731),'澄空',23,color=muted)
clean(settings,(98,1008,542,1046),'#F5F8FD')
label(d,(103,1016),'后台巡检可能受系统省电限制',20,color=muted)

# All five tab bars use exact Chinese labels and matching active state.
centers={
 'home':[74,184,297,408,519],
 'monitor':[76,186,293,406,516],
 'chat':[79,188,300,410,523],
 'tools':[83,191,301,415,522],
 'settings':[77,186,292,407,517]}
names=['首页','监控','对话','工具','设置']
for active,(name,box) in enumerate(boxes):
    page=pages[name];draw=ImageDraw.Draw(page)
    for index,x in enumerate(centers[name]):
        color='#E4EFFB' if index==active else '#F7FAFD'
        draw.rectangle((x-34,1133,x+34,1164),fill=color)
        label(draw,(x,1135),names[index],22,color=blue if index==active else muted,
              heavy=index==active,anchor='ma')
    page.save(root/(name+'.png'))
    board.paste(page,box[:2])

draw=ImageDraw.Draw(board)
draw.rectangle((1050,28,2090,109),fill='#EDF4FB')
label(draw,(1536,42),'口袋妖怪 · 澄空 · 页面分工',52,heavy=True,anchor='ma')
board.save(root/'chengkong-five-pages-reviewed.png')
print('Reviewed the overview counts, warning text, state colors, app artwork, theme name and tab labels.')
