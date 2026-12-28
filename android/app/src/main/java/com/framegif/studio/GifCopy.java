package com.framegif.studio;

import android.graphics.*;
import com.getcapacitor.JSObject;
import java.io.*;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.util.concurrent.CancellationException;

final class GifCopy {
    static JSObject encode(File input,File output,VideoToGif.Progress progress) throws Exception {
        long began=System.nanoTime();int ticks=0,originalFrames=0,sw,sh;
        try(GifReader reader=new GifReader(input)) {
            sw=reader.width;sh=reader.height;
            for(GifReader.Frame f;(f=reader.next(false))!=null;) {ticks+=f.ticks;originalFrames++;}
        }
        if(ticks==0||originalFrames==0) throw new IOException("Empty GIF");
        int w=sw,h=sh,count=originalFrames,prevW=-1,prevH=-1,prevCount=-1;
        int[] edges={480,360,320,240},rates={15,12,10,10};
        int attempt;
        for(attempt=0;attempt<edges.length;attempt++) {
            double scale=Math.min(1,edges[attempt]/(double)Math.max(sw,sh));
            int nextW=Math.max(1,(int)Math.round(sw*scale)),nextH=Math.max(1,(int)Math.round(sh*scale));
            int nextCount=Math.min(originalFrames,Math.max(1,(int)Math.round(ticks/100d*rates[attempt])));
            if(attempt>0 && nextW==prevW && nextH==prevH && nextCount==prevCount) {attempt--;break;}
            w=prevW=nextW;h=prevH=nextH;count=prevCount=nextCount;
            Bitmap src=Bitmap.createBitmap(sw,sh,Bitmap.Config.ARGB_8888),dst=Bitmap.createBitmap(w,h,Bitmap.Config.ARGB_8888);
            try(GifReader reader=new GifReader(input);OutputStream stream=new BufferedOutputStream(new FileOutputStream(output),65536)) {
                Canvas canvas=new Canvas(dst);Paint paint=new Paint(Paint.FILTER_BITMAP_FLAG);int[] pixels=new int[w*h];
                GifWriter writer=new GifWriter(stream,w,h);
                GifReader.Frame frame=reader.next(true);int frameEnd=frame.ticks;
                for(int n=0;n<count;n++) {
                    if(Thread.currentThread().isInterrupted()) throw new CancellationException();
                    int target=Math.round(n*ticks/(float)count);
                    while(frameEnd<=target) {
                        GifReader.Frame next=reader.next(true);if(next==null) break;
                        frame=next;frameEnd+=frame.ticks;
                    }
                    src.setPixels(frame.pixels,0,sw,0,0,sw,sh);
                    canvas.drawBitmap(src,null,new Rect(0,0,w,h),paint);
                    dst.getPixels(pixels,0,w,0,0,w,h);
                    writer.frame(pixels,Math.round((n+1)*ticks/(float)count)-target);
                    progress.update(5+(int)(92L*(n+1)/count),attempt==0?"生成分享副本":"优化分享副本");
                }
                writer.finish();
            } finally {src.recycle();dst.recycle();}
            if(output.length()<=GifExportBudget.TARGET_BYTES) break;
        }
        boolean unchanged=output.length()>=input.length();
        if(unchanged) {Files.copy(input.toPath(),output.toPath(),StandardCopyOption.REPLACE_EXISTING);w=sw;h=sh;count=originalFrames;}
        return new JSObject().put("width",w).put("height",h).put("rate",count/(ticks/100d)).put("seconds",ticks/100d)
            .put("bytes",output.length()).put("largeFile",output.length()>GifExportBudget.WECHAT_BYTES).put("unchanged",unchanged)
            .put("elapsedMs",(System.nanoTime()-began)/1000000).put("attempts",Math.min(edges.length,attempt+1));
    }
}
