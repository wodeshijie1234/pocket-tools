"""Run production GIF copy code with AWT-backed Android graphics test doubles."""
import os, subprocess, tempfile, sys
from pathlib import Path
root=Path(__file__).resolve().parents[1]
java=Path(os.environ['TEMP'])/'gif-apk-tools/jdk/zulu21.50.19-ca-jdk21.0.11-win_x64/bin'
classes=root/'android/app/build/intermediates/javac/release/compileReleaseJavaWithJavac/classes'
android=Path(os.environ['TEMP'])/'gif-apk-tools/android-sdk/platforms/android-37/android.jar'
stubs={
'android/graphics/Bitmap.java': '''package android.graphics;
public class Bitmap {
 public enum Config {ARGB_8888} public java.awt.image.BufferedImage image;
 private Bitmap(int w,int h){image=new java.awt.image.BufferedImage(w,h,java.awt.image.BufferedImage.TYPE_INT_ARGB);}
 public static Bitmap createBitmap(int w,int h,Config c){return new Bitmap(w,h);}
 public void setPixels(int[] p,int o,int stride,int x,int y,int w,int h){image.setRGB(x,y,w,h,p,o,stride);}
 public void getPixels(int[] p,int o,int stride,int x,int y,int w,int h){image.getRGB(x,y,w,h,p,o,stride);}
 public int getWidth(){return image.getWidth();} public int getHeight(){return image.getHeight();} public void recycle(){}
}''',
'android/graphics/Canvas.java': '''package android.graphics;
public class Canvas {final Bitmap output; public Canvas(Bitmap bitmap){output=bitmap;}
 public void drawBitmap(Bitmap input,Rect src,Rect dst,Paint p){var g=output.image.createGraphics();
 g.setRenderingHint(java.awt.RenderingHints.KEY_INTERPOLATION,java.awt.RenderingHints.VALUE_INTERPOLATION_BILINEAR);
 g.drawImage(input.image,dst.left,dst.top,dst.right,dst.bottom,0,0,input.getWidth(),input.getHeight(),null);g.dispose();}
}''',
'android/graphics/Rect.java': '''package android.graphics; public class Rect {public int left,top,right,bottom;public Rect(int l,int t,int r,int b){left=l;top=t;right=r;bottom=b;}}''',
'android/graphics/Paint.java': '''package android.graphics; public class Paint {public static final int FILTER_BITMAP_FLAG=2;public Paint(int flags){}}''',
'com/getcapacitor/JSObject.java': '''package com.getcapacitor;
public class JSObject extends java.util.LinkedHashMap<String,Object>{
 public JSObject put(String k,Object v){super.put(k,v);return this;}
 public JSObject put(String k,int v){return put(k,(Object)v);} public JSObject put(String k,long v){return put(k,(Object)v);}
 public JSObject put(String k,double v){return put(k,(Object)v);} public JSObject put(String k,boolean v){return put(k,(Object)v);}
 public String toString(){var s=new java.util.StringJoiner(",","{","}");for(var e:entrySet())s.add("\\\""+e.getKey()+"\\\":"+e.getValue());return s.toString();}
}'''
}
with tempfile.TemporaryDirectory(prefix='framegif-copy-test-') as folder:
    folder=Path(folder)
    files=[]
    for name,body in stubs.items():
        path=folder/name;path.parent.mkdir(parents=True,exist_ok=True);path.write_text(body);files.append(str(path))
    cp=f'{classes};{android}'
    subprocess.run([str(java/'javac.exe'),'-encoding','UTF-8','-cp',cp,'-d',str(folder),*files,str(root/'scripts/GifCopyChecks.java')],check=True,cwd=root)
    subprocess.run([str(java/'java.exe'),'-Xmx768m','-cp',f'{folder};{cp}','com.framegif.studio.GifCopyChecks',*sys.argv[1:]],check=True,cwd=root)
print('Production GIF copy preserved originals and ran with bounded frame decoding. Android graphics calls were simulated.')
