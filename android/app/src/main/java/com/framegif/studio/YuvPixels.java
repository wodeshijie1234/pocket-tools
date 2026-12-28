package com.framegif.studio;

import java.nio.ByteBuffer;
import java.util.Arrays;

/** Scales and rotates flexible YUV420 directly into the GIF's working resolution. */
final class YuvPixels {
    static void render(ByteBuffer[] planes, int[] rows, int[] steps,
            int left, int top, int width, int height, int rotation,
            int outWidth, int outHeight, boolean crop, boolean full, int standard, int[] out) {
        render(planes,rows,steps,left,top,width,height,rotation,outWidth,outHeight,crop,full,standard,out,CropWindow.FULL);
    }

    static void render(ByteBuffer[] planes, int[] rows, int[] steps,
            int left, int top, int width, int height, int rotation,
            int outWidth, int outHeight, boolean crop, boolean full, int standard, int[] out,CropWindow window) {
        int rw = rotation % 180 == 0 ? width : height;
        int rh = rotation % 180 == 0 ? height : width;
        double cw=rw*window.width,ch=rh*window.height;
        double scale = crop ? Math.max(outWidth/cw,outHeight/ch) : Math.min(outWidth/cw,outHeight/ch);
        double dx = (outWidth-cw*scale)/2, dy = (outHeight-ch*scale)/2;
        Arrays.fill(out,0xfff5f6f2);
        // Android MediaFormat color standard values: 1 = BT.709, 6 = BT.2020.
        double kr = standard == 1 ? .2126 : standard == 6 ? .2627 : .299;
        double kb = standard == 1 ? .0722 : standard == 6 ? .0593 : .114;
        double kg = 1-kr-kb, chroma = full ? 1 : 255d/224;
        int cr=(int)Math.round(2*(1-kr)*chroma*256);
        int cb=(int)Math.round(2*(1-kb)*chroma*256);
        int gu=(int)Math.round(2*kb*(1-kb)/kg*chroma*256);
        int gv=(int)Math.round(2*kr*(1-kr)/kg*chroma*256);
        for (int y=0;y<outHeight;y++) {
            double oy=(y+.5-dy)/scale-.5+rh*window.y;
            if (oy<rh*window.y-.5 || oy>=rh*(window.y+window.height)-.5) continue;
            for (int x=0;x<outWidth;x++) {
                double ox=(x+.5-dx)/scale-.5+rw*window.x;
                if (ox<rw*window.x-.5 || ox>=rw*(window.x+window.width)-.5) continue;
                double sx,sy;
                if (rotation==90) { sx=oy; sy=height-1-ox; }
                else if (rotation==180) { sx=width-1-ox; sy=height-1-oy; }
                else if (rotation==270) { sx=width-1-oy; sy=ox; }
                else { sx=ox; sy=oy; }
                sx=Math.max(0,Math.min(width-1,sx))+left;
                sy=Math.max(0,Math.min(height-1,sy))+top;
                int yy=sample(planes[0],rows[0],steps[0],sx,sy,left+width-1,top+height-1);
                int u=sample(planes[1],rows[1],steps[1],sx/2,sy/2,(left+width-1)/2,(top+height-1)/2)-128;
                int v=sample(planes[2],rows[2],steps[2],sx/2,sy/2,(left+width-1)/2,(top+height-1)/2)-128;
                int luma=full ? yy*256 : (yy-16)*298;
                int r=clamp((luma+cr*v+128)>>8);
                int g=clamp((luma-gu*u-gv*v+128)>>8);
                int b=clamp((luma+cb*u+128)>>8);
                out[y*outWidth+x]=0xff000000 | r<<16 | g<<8 | b;
            }
        }
    }

    private static int sample(ByteBuffer data,int stride,int step,double x,double y,int right,int bottom) {
        int ix=(int)x, iy=(int)y, nx=Math.min(right,ix+1), ny=Math.min(bottom,iy+1);
        int fx=(int)((x-ix)*256), fy=(int)((y-iy)*256), base=data.position();
        int a=data.get(base+iy*stride+ix*step)&255, b=data.get(base+iy*stride+nx*step)&255;
        int c=data.get(base+ny*stride+ix*step)&255, d=data.get(base+ny*stride+nx*step)&255;
        return ((a*(256-fx)+b*fx)*(256-fy)+(c*(256-fx)+d*fx)*fy+32768)>>16;
    }

    private static int clamp(int value) { return Math.max(0,Math.min(255,value)); }
}
