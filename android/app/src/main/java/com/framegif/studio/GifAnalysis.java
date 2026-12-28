package com.framegif.studio;
import java.io.*;

/** Three short windows measure movement, detail and actual delta-encoded bytes. */
final class GifAnalysis {
    final double motion,detail,firstBytes,deltaBytes;
    GifAnalysis(double motion,double detail,double first,double delta) {
        this.motion=motion;this.detail=detail;firstBytes=first;deltaBytes=delta;
    }
    static GifAnalysis inspect(int[][] frames,int w,int h) throws IOException {
        double motion=0,detail=0,first=0,delta=0,largest=0;
        for(int group=0;group<3;group++) {
            ByteArrayOutputStream bytes=new ByteArrayOutputStream();
            GifWriter writer=new GifWriter(bytes,w,h);
            for(int n=0;n<3;n++) {
                int[] frame=frames[group*3+n];
                int before=bytes.size();writer.frame(frame,4);
                int added=bytes.size()-before;
                if(n==0) first+=added; else {delta+=added;largest=Math.max(largest,added);}
                detail+=detail(frame,w,h);
                if(n>0) motion+=motion(frames[group*3+n-1],frame,w,h);
            }
            writer.finish();
        }
        return new GifAnalysis(motion/6,detail/9,first/3,Math.max(delta/6,largest*.8));
    }
    private static double light(int color) {return (((color>>16)&255)*.299+((color>>8)&255)*.587+(color&255)*.114)/255;}
    private static double detail(int[] a,int w,int h) {
        double sum=0;int count=0,step=Math.max(1,Math.max(w,h)/180);
        for(int y=step;y<h;y+=step) for(int x=step;x<w;x+=step) {
            double value=light(a[y*w+x]);
            sum+=Math.abs(value-light(a[y*w+x-step]))+Math.abs(value-light(a[(y-step)*w+x]));count+=2;
        }
        return sum/Math.max(1,count);
    }
    private static double motion(int[] a,int[] b,int w,int h) {
        double sum=0;int count=0,step=Math.max(2,Math.max(w,h)/80);
        for(int y=0;y<h;y+=step) for(int x=0;x<w;x+=step) {
            double aa=0,bb=0;int samples=0;
            for(int dy=0;dy<step&&y+dy<h;dy+=2) for(int dx=0;dx<step&&x+dx<w;dx+=2) {
                int i=(y+dy)*w+x+dx;aa+=light(a[i]);bb+=light(b[i]);samples++;
            }
            sum+=Math.abs(aa-bb)/samples;count++;
        }
        return sum/Math.max(1,count);
    }
    int rate(double source) {
        int wanted=motion<.006 ? 15 : motion<.045 ? 20 : motion<.11 ? 24 : 30;
        return Math.min(GifExportBudget.frameRate(source),wanted);
    }
    int minimumRate(double source) {return Math.min(GifExportBudget.frameRate(source),motion>=.045 ? 24 : 15);}
    double estimate(int count) {return 33+firstBytes+Math.max(0,count-1)*deltaBytes*1.12;}
}
