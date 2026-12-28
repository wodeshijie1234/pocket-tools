"""Production VideoToGif integration on JVM, using decoded FFmpeg frames and Android API doubles.
This validates planning, caching, encoding and fallbacks, NOT Android codecs or phone speed.
"""
import json, os, subprocess, tempfile, time
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
OUT=ROOT/'branding/acceptance-v115'
OUT.mkdir(parents=True,exist_ok=True)
JAVA=Path(os.environ['TEMP'])/'gif-apk-tools/jdk/zulu21.50.19-ca-jdk21.0.11-win_x64/bin'
CLASSES=ROOT/'android/app/build/intermediates/javac/release/compileReleaseJavaWithJavac/classes'
ANDROID=Path(os.environ['TEMP'])/'gif-apk-tools/android-sdk/platforms/android-37/android.jar'

def command(args):
    subprocess.run([str(a) for a in args],cwd=ROOT,check=True)

def fixture(name,inputs,filters,seconds,rate):
    movie=OUT/(name+'.mp4')
    if not movie.exists():
        command(['ffmpeg','-hide_banner','-loglevel','error','-y',*inputs,'-vf',filters,'-t',seconds,'-r',rate,
                 '-c:v','libx264','-preset','fast','-crf','18','-pix_fmt','yuv420p',movie])
    info=json.loads(subprocess.check_output(['ffprobe','-v','error','-show_entries','stream=width,height,r_frame_rate:format=duration','-of','json',str(movie)]))
    s=info['streams'][0];a,b=map(int,s['r_frame_rate'].split('/'));fps=a/b
    for fmt,ext in [('yuv420p','.yuv'),('rgb24','.rgb')]:
        path=OUT/(name+ext)
        if not path.exists():command(['ffmpeg','-hide_banner','-loglevel','error','-y','-i',movie,'-pix_fmt',fmt,'-f','rawvideo',path])
    (OUT/(name+'.properties')).write_text(f"width={s['width']}\nheight={s['height']}\nrate={fps}\nduration={round(float(info['format']['duration'])*1000)}\n",encoding='ascii')

fixture('motion',['-f','lavfi','-i','testsrc2=size=720x406:rate=30'],'null','6','30')
fixture('still-text',['-loop','1','-i','branding/dusk-sample.jpg'],"scale=1280:720,drawbox=x=30:y=30:w=750:h=180:color=black@0.7:t=fill,drawtext=fontfile='C\\:/Windows/Fonts/arial.ttf':text='FRAME 0123456789':x=50:y=60:fontsize=44:fontcolor=white,drawtext=fontfile='C\\:/Windows/Fonts/arial.ttf':text='Small text 24 px':x=50:y=130:fontsize=24:fontcolor=white",'5','30')
fixture('dark',['-f','lavfi','-i','testsrc2=size=640x360:rate=30'],'eq=brightness=-0.30:saturation=0.55','5','30')
fixture('portrait',['-f','lavfi','-i','testsrc2=size=360x640:rate=24'],'null','3','24')
fixture('low-rate',['-f','lavfi','-i','testsrc2=size=320x240:rate=7'],'null','3','7')
fixture('burst',['-f','lavfi','-i','color=c=gray:size=720x480:rate=30'],"noise=alls=100:allf=t+u:enable='between(t,0.2,2.25)+between(t,2.7,4.7)'",'5','30')
fixture('tiny-long',['-f','lavfi','-i','testsrc2=size=128x96:rate=15'],'null','21','15')
fixture('high-rate',['-f','lavfi','-i','testsrc2=size=640x360:rate=60'],'null','1','60')
for ext in ['.yuv','.rgb']:
    link=OUT/('rotated'+ext)
    if not link.exists():os.link(OUT/('low-rate'+ext),link)
(OUT/'rotated.properties').write_text((OUT/'low-rate.properties').read_text()+'rotation=90\n')

STUBS={
'android/content/Context.java':'''package android.content; public class Context {
 public java.io.File cache;public Context(java.io.File c){cache=c;}public java.io.File getCacheDir(){return cache;}}
''',
'android/net/Uri.java':'''package android.net; public record Uri(String path){public static Uri parse(String p){return new Uri(p);}public String getPath(){return path;}}''',
'android/os/Build.java':'''package android.os; public class Build {public static class VERSION{public static int SDK_INT=37;}}''',
'android/util/Log.java':'''package android.util;public class Log {
public static int i(String tag,String text){return 0;}public static int w(String tag,String text){return 0;}public static int w(String tag,String text,Throwable t){return 0;}}''',
'org/json/JSONObject.java':'''package org.json; public class JSONObject extends java.util.LinkedHashMap<String,Object>{
public JSONObject put(String k,Object v){super.put(k,v);return this;} public double getDouble(String k){return ((Number)get(k)).doubleValue();}
public int getInt(String k){return ((Number)get(k)).intValue();} public long getLong(String k){return ((Number)get(k)).longValue();}
public boolean optBoolean(String k){return Boolean.TRUE.equals(get(k));}public int optInt(String k){return containsKey(k)?getInt(k):0;}
public double optDouble(String k){return optDouble(k,Double.NaN);}public double optDouble(String k,double d){return containsKey(k)?getDouble(k):d;}
public JSONObject optJSONObject(String k){return (JSONObject)get(k);}
public String toString(){var j=new java.util.StringJoiner(",","{","}");for(var e:entrySet()){Object v=e.getValue();j.add("\\\""+e.getKey()+"\\\":"+(v instanceof String?"\\\""+v+"\\\"":v));}return j.toString();}}
''',
'com/getcapacitor/JSObject.java':'''package com.getcapacitor; public class JSObject extends org.json.JSONObject{
public JSObject put(String k,Object v){super.put(k,v);return this;}public JSObject put(String k,String v){return put(k,(Object)v);}public JSObject put(String k,int v){return put(k,(Object)v);}
public JSObject put(String k,long v){return put(k,(Object)v);}public JSObject put(String k,double v){return put(k,(Object)v);}
public JSObject put(String k,boolean v){return put(k,(Object)v);}}
''',
'android/graphics/Bitmap.java':'''package android.graphics;public class Bitmap{
public enum Config{ARGB_8888} public java.awt.image.BufferedImage image;
private Bitmap(int w,int h){image=new java.awt.image.BufferedImage(w,h,java.awt.image.BufferedImage.TYPE_INT_ARGB);}
public static Bitmap createBitmap(int w,int h,Config c){return new Bitmap(w,h);}
public void setPixels(int[]p,int o,int s,int x,int y,int w,int h){image.setRGB(x,y,w,h,p,o,s);}
public void getPixels(int[]p,int o,int s,int x,int y,int w,int h){image.getRGB(x,y,w,h,p,o,s);}
public int getWidth(){return image.getWidth();}public int getHeight(){return image.getHeight();}public void recycle(){image.flush();}}
''',
'android/graphics/Rect.java':'''package android.graphics;public record Rect(int left,int top,int right,int bottom){}''',
'android/graphics/Paint.java':'''package android.graphics;public class Paint {public static final int FILTER_BITMAP_FLAG=2;public Paint(int flags){}}''',
'android/graphics/Canvas.java':'''package android.graphics;public class Canvas{
java.awt.Graphics2D g; java.util.Stack<java.awt.geom.AffineTransform> transforms=new java.util.Stack<>();
public Canvas(Bitmap b){g=b.image.createGraphics();g.setRenderingHint(java.awt.RenderingHints.KEY_INTERPOLATION,java.awt.RenderingHints.VALUE_INTERPOLATION_BILINEAR);}
public void drawBitmap(Bitmap b,Rect src,Rect dst,Paint p){g.drawImage(b.image,dst.left(),dst.top(),dst.right(),dst.bottom(),0,0,b.getWidth(),b.getHeight(),null);}
public void drawBitmap(Bitmap b,float x,float y,Paint p){g.drawImage(b.image,(int)x,(int)y,null);}
public void drawColor(int color){g.setColor(new java.awt.Color(color,true));g.fillRect(0,0,10000,10000);}
public int save(){transforms.push(g.getTransform());return transforms.size();}public void restore(){g.setTransform(transforms.pop());g.setClip(null);}
public boolean clipRect(float x,float y,float r,float b){g.clip(new java.awt.geom.Rectangle2D.Float(x,y,r-x,b-y));return true;}
public void translate(float x,float y){g.translate(x,y);}public void scale(float x,float y){g.scale(x,y);}}
''',
'com/framegif/studio/FrameSource.java':'''package com.framegif.studio;
import java.io.*;import java.nio.*;import java.util.*;
public class FrameSource implements AutoCloseable {
public final int w,h,duration,rotation;public final double rate;final RandomAccessFile input;final byte[][] data;final int frames;int last=-1;
public static int failAfter=-1;public static boolean forceFailure=false;public static int reads;
public FrameSource(String path)throws Exception{Properties p=new Properties();try(var r=new FileInputStream(path+".properties")){p.load(r);}w=Integer.parseInt(p.getProperty("width"));h=Integer.parseInt(p.getProperty("height"));duration=Integer.parseInt(p.getProperty("duration"));rate=Double.parseDouble(p.getProperty("rate"));rotation=Integer.parseInt(p.getProperty("rotation","0"));input=new RandomAccessFile(path+".yuv","r");data=new byte[][]{new byte[w*h],new byte[w*h/4],new byte[w*h/4]};frames=(int)(input.length()/(w*h*3/2));}
public int[] fullFrame(double time,int width,int height)throws Exception{return frame((Math.round(time*rate/1000)+.00001)*1000/rate,width,height,false,CropWindow.FULL);}
public int[] frame(double time,int width,int height,boolean crop,CropWindow window)throws Exception{
int n=Math.max(0,Math.min(frames-1,(int)Math.floor(time*rate/1000+1e-6)));
if(n!=last){input.seek((long)n*w*h*3/2);for(byte[] a:data)input.readFully(a);last=n;reads++;}
int[] result=new int[width*height];YuvPixels.render(new ByteBuffer[]{ByteBuffer.wrap(data[0]),ByteBuffer.wrap(data[1]),ByteBuffer.wrap(data[2])},new int[]{w,w/2,w/2},new int[]{1,1,1},0,0,w,h,rotation,width,height,crop,false,1,result,window);return result;}
public void close()throws IOException{input.close();}}
''',
'android/media/MediaMetadataRetriever.java':'''package android.media;
import com.framegif.studio.*;import android.graphics.*;public class MediaMetadataRetriever{
public static final int METADATA_KEY_DURATION=9,METADATA_KEY_VIDEO_WIDTH=18,METADATA_KEY_VIDEO_HEIGHT=19,METADATA_KEY_VIDEO_ROTATION=24,OPTION_CLOSEST=3;
FrameSource source;public void setDataSource(android.content.Context c,android.net.Uri uri){try{source=new FrameSource(uri.getPath());}catch(Exception e){throw new IllegalArgumentException(e);}}
public String extractMetadata(int key){return ""+switch(key){case 9->source.duration;case 18->source.w;case 19->source.h;case 24->source.rotation;default->0;};}
public Bitmap getScaledFrameAtTime(long t,int option,int w,int h){try{Bitmap b=Bitmap.createBitmap(w,h,Bitmap.Config.ARGB_8888);b.setPixels(source.fullFrame(t/1000d,w,h),0,w,0,0,w,h);return b;}catch(Exception e){throw new IllegalStateException(e);}}
public Bitmap getFrameAtTime(long t,int option){return getScaledFrameAtTime(t,option,source.rotation%180==0?source.w:source.h,source.rotation%180==0?source.h:source.w);}
public void release(){try{if(source!=null)source.close();}catch(Exception e){throw new IllegalStateException(e);}}}
''',
'com/framegif/studio/VideoFrames.java':'''package com.framegif.studio;public class VideoFrames{
interface Sink{void frame(int n,int[] p)throws Exception;}
static double frameRate(android.content.Context c,android.net.Uri u,int s){try(var f=new FrameSource(u.getPath())){return f.rate;}catch(Exception e){return 0;}}
static void read(android.content.Context c,android.net.Uri u,int start,int duration,int count,int w,int h,boolean crop,CropWindow box,Sink sink)throws Exception{
try(var f=new FrameSource(u.getPath())){for(int i=0;i<count;i++){if(FrameSource.forceFailure||i==FrameSource.failAfter)throw new java.io.IOException("Injected codec failure");sink.frame(i,f.frame(start+(double)i*duration/count,w,h,crop,box));}}}}
'''
}

with tempfile.TemporaryDirectory(prefix='framegif-full-pipeline-') as tmp:
    tmp=Path(tmp);files=[]
    for path,source in STUBS.items():
        dest=tmp/path;dest.parent.mkdir(parents=True,exist_ok=True);dest.write_text(source,encoding='utf-8');files.append(dest)
    cp=os.pathsep.join(map(str,[tmp,CLASSES,ANDROID]))
    command([JAVA/'javac.exe','-encoding','UTF-8','-cp',cp,'-d',tmp,*files,ROOT/'scripts/AcceptancePipeline.java'])
    command([JAVA/'java.exe','-Xmx768m','-cp',cp,'com.framegif.studio.AcceptancePipeline',OUT])
