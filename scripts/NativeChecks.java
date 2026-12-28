package com.framegif.studio;

import java.io.*;
import java.nio.*;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.*;

/** Desktop checks of the same pixel conversion, cache and GIF encoder used by the APK. */
public final class NativeChecks {
    static int assertions;
    static void check(boolean condition,String message) {
        assertions++;
        if(!condition) throw new AssertionError(message);
    }
    static int[] render(int[] luma,int w,int h,int u,int v,boolean full,int standard,int rotation,int dw,int dh,boolean crop) {
        ByteBuffer y=ByteBuffer.allocate(w*h+5),cb=ByteBuffer.allocate(((w+1)/2)*((h+1)/2)*2+7),cr=ByteBuffer.allocate(cb.capacity());
        y.position(3);cb.position(5);cr.position(5);
        for(int i=0;i<luma.length;i++) y.put(3+i,(byte)luma[i]);
        for(int i=0;i<((w+1)/2)*((h+1)/2);i++) { cb.put(5+i*2,(byte)u);cr.put(5+i*2,(byte)v); }
        int[] out=new int[dw*dh];
        YuvPixels.render(new ByteBuffer[]{y,cb,cr},new int[]{w,((w+1)/2)*2,((w+1)/2)*2},new int[]{1,2,2},
            0,0,w,h,rotation,dw,dh,crop,full,standard,out);
        return out;
    }
    static void colors() {
        for(boolean full:new boolean[]{false,true}) for(int standard:new int[]{1,4,6}) {
            int low=full?0:16,high=full?255:235;
            int[] out=render(new int[]{low,high,low,high},2,2,128,128,full,standard,0,2,2,false);
            check((out[0]&0xffffff)==0,"Black level");
            check((out[1]&0xffffff)==0xffffff,"White level");
        }
        int red=render(new int[]{81,81,81,81},2,2,90,240,false,4,0,2,2,false)[0];
        check(((red>>16)&255)>=250 && ((red>>8)&255)<5 && (red&255)<5,"BT601 red");
        int blue=render(new int[]{32,32,32,32},2,2,240,118,false,1,0,2,2,false)[0];
        check((blue&255)>250 && ((blue>>16)&255)<5 && ((blue>>8)&255)<5,"BT709 blue");
    }
    static void geometry() {
        int[] luma={16,40,70,100,130,160,200,235};
        int[] original=render(luma,4,2,128,128,false,4,0,4,2,false);
        for(int rotation:new int[]{0,90,180,270}) {
            int dw=rotation%180==0 ? 4:2,dh=rotation%180==0 ? 2:4;
            int[] out=render(luma,4,2,128,128,false,4,rotation,dw,dh,false);
            for(int y=0;y<dh;y++) for(int x=0;x<dw;x++) {
                int sx=rotation==90 ? y:rotation==180 ? 3-x:rotation==270 ? 3-y:x;
                int sy=rotation==90 ? 1-x:rotation==180 ? 1-y:rotation==270 ? x:y;
                check(out[y*dw+x]==original[sy*4+sx],"Rotation "+rotation);
            }
        }
        int[] fit=render(luma,4,2,128,128,false,4,0,4,4,false);
        for(int i=0;i<4;i++) check(fit[i]==0xfff5f6f2 && fit[12+i]==0xfff5f6f2,"Letterbox");
        int[] cropped=render(luma,4,2,128,128,false,4,0,2,2,true);
        check(cropped[0]==original[1] && cropped[1]==original[2] && cropped[2]==original[5] && cropped[3]==original[6],"Center crop");
        // Padded planes and a nonzero crop rectangle are common on hardware decoders.
        ByteBuffer y=ByteBuffer.allocate(64),u=ByteBuffer.allocate(32),v=ByteBuffer.allocate(32);
        Arrays.fill(u.array(),(byte)128);Arrays.fill(v.array(),(byte)128);
        y.put(2*8+2,(byte)16);y.put(2*8+3,(byte)235);y.put(3*8+2,(byte)235);y.put(3*8+3,(byte)16);
        int[] out=new int[4];
        YuvPixels.render(new ByteBuffer[]{y,u,v},new int[]{8,8,8},new int[]{1,2,2},2,2,2,2,0,2,2,false,false,4,out);
        check(out[0]==0xff000000 && out[1]==0xffffffff && out[2]==0xffffffff && out[3]==0xff000000,"Padded cropped planes");
    }
    static void cache() throws Exception {
        File dir=Files.createTempDirectory("gif-cache-check-").toFile();
        try {
            check(FrameCache.create(dir,4096,4096,180)==null,"Cache upper bound");
            try(FrameCache cache=FrameCache.create(dir,16,8,5)) {
                check(cache!=null,"Cache created");
                Random random=new Random(42);int[][] frames=new int[5][128];
                for(int[] frame:frames) { for(int i=0;i<frame.length;i++) frame[i]=random.nextInt();cache.append(frame); }
                int[] out=new int[128];
                for(int i:new int[]{4,0,2,1,3}) { cache.read(i,out);check(Arrays.equals(out,frames[i]),"Lossless random cache read"); }
            }
            check(dir.list().length==0,"Cache removed");
        } finally { dir.delete(); }
    }
    static void benchmark() throws Exception {
        int w=320,h=240,frames=180;
        byte[] y=new byte[w*h],u=new byte[w*h/4],v=new byte[u.length];
        new Random(6).nextBytes(y);Arrays.fill(u,(byte)128);Arrays.fill(v,(byte)128);
        int[] pixels=new int[w*h];
        ByteBuffer[] data={ByteBuffer.wrap(y),ByteBuffer.wrap(u),ByteBuffer.wrap(v)};
        long began=System.nanoTime();
        for(int i=0;i<frames;i++) YuvPixels.render(data,new int[]{w,w/2,w/2},new int[]{1,1,1},0,0,w,h,0,w,h,false,false,4,pixels);
        System.out.println("Desktop YUV conversion 180 x 320x240 ms="+(System.nanoTime()-began)/1000000);
    }
    public static void main(String[] args) throws Exception {
        colors();geometry();cache();benchmark();
        ExecutorService workers=Executors.newFixedThreadPool(2);
        try { List<Future<?>> jobs=new ArrayList<>();for(int i=0;i<4;i++) jobs.add(workers.submit(()->{cache();return null;}));for(Future<?> job:jobs) job.get(); }
        finally { workers.shutdownNow(); }
        System.out.println("Native pixel geometry, colors, cache bounds and concurrent isolation passed");
    }
}
