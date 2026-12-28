package com.framegif.studio;

import java.nio.ByteBuffer;
import java.util.Random;

public final class FeatureChecks {
    static void check(boolean ok,String message) { if(!ok) throw new AssertionError(message); }
    static int[] pixels(int rotation,CropWindow window,int w,int h) {
        byte[] yy=new byte[64],uv=new byte[16];
        for(int y=0;y<8;y++) for(int x=0;x<8;x++) yy[y*8+x]=(byte)(20+x*17+y*9);
        java.util.Arrays.fill(uv,(byte)128);
        int[] out=new int[w*h];
        YuvPixels.render(new ByteBuffer[]{ByteBuffer.wrap(yy),ByteBuffer.wrap(uv),ByteBuffer.wrap(uv)},
            new int[]{8,4,4},new int[]{1,1,1},0,0,8,8,rotation,w,h,false,true,4,out,window);
        return out;
    }
    public static void main(String[] args) {
        for(int rotation:new int[]{0,90,180,270}) {
            int[] full=pixels(rotation,CropWindow.FULL,8,8);
            int[] crop=pixels(rotation,new CropWindow(.25,.5,.5,.25),4,2);
            for(int y=0;y<2;y++) for(int x=0;x<4;x++) check(crop[y*4+x]==full[(y+4)*8+x+2],"Crop differs at rotation "+rotation);
        }
        Random rng=new Random(19);
        for(int i=0;i<10000;i++) {
            CropWindow box=new CropWindow(rng.nextDouble()*4-2,rng.nextDouble()*4-2,rng.nextDouble()*4-2,rng.nextDouble()*4-2);
            check(box.x>=0 && box.y>=0 && box.width>=.0499 && box.height>=.0499 && box.x+box.width<=1.000001 && box.y+box.height<=1.000001,"Crop outside source");
        }
        long mb=1048576;
        check(AdaptiveBudget.admit(0,0,500*mb,64*mb,20*mb,true,2),"First job must run");
        check(AdaptiveBudget.admit(1,45*mb,45*mb,256*mb,2048*mb,false,8),"Small jobs should overlap");
        check(!AdaptiveBudget.admit(1,120*mb,120*mb,256*mb,2048*mb,false,8),"Heap budget ignored");
        check(!AdaptiveBudget.admit(1,45*mb,45*mb,256*mb,2048*mb,true,8),"Low memory ignored");
        check(!AdaptiveBudget.admit(1,45*mb,45*mb,256*mb,2048*mb,false,2),"Low core count ignored");
        check(!AdaptiveBudget.admit(2,90*mb,45*mb,512*mb,2048*mb,false,8),"Concurrency exceeds two");
        check(AdaptiveBudget.estimate(3840,2160,0,512*mb)>AdaptiveBudget.estimate(640,480,0,512*mb),"Source size ignored");
        System.out.println("Normalized crop, four rotations, 10000 bounds cases and adaptive memory admission passed");
    }
}
