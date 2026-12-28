package com.framegif.studio;

import java.io.*;
import java.util.*;

/** Streaming GIF89a with a frame-local adaptive palette and 12-bit LZW. */
final class GifWriter {
    private final OutputStream out;
    private final int width, height;
    private final int[] histogram = new int[32768], palette = new int[256];
    private final int[] colors = new int[32768], splitCounts = new int[32];
    private final int[] dict = new int[8192], codes = new int[8192];
    private final byte[] block = new byte[255];
    private int[] previous, patch;
    private int cursor, bits, used;

    GifWriter(OutputStream out,int width,int height) throws IOException {
        this.out = out;
        this.width = width;
        this.height = height;
        out.write("GIF89a".getBytes("US-ASCII"));
        word(width); word(height);
        out.write(new byte[]{0x70,0,0,0x21,(byte)0xff,11});
        out.write("NETSCAPE2.0".getBytes("US-ASCII"));
        out.write(new byte[]{3,1,0,0,0});
    }

    private void word(int x) throws IOException { out.write(x); out.write(x>>8); }
    void finish() throws IOException { out.write(0x3b); out.flush(); }

    private static int bin(int color) {
        return ((color>>9)&31744) | ((color>>6)&992) | ((color>>3)&31);
    }
    private static int expand(int c) { return (c<<3) | (c>>2); }

    private final class Box {
        final int begin,end,weight,axis;
        final double score;
        Box(int[] colors,int start,int stop) {
            begin=start; end=stop;
            int r0=31,r1=0,g0=31,g1=0,b0=31,b1=0,total=0;
            for (int i=start;i<stop;i++) {
                int c=colors[i], r=c>>10, g=(c>>5)&31, b=c&31;
                r0=Math.min(r0,r); r1=Math.max(r1,r);
                g0=Math.min(g0,g); g1=Math.max(g1,g);
                b0=Math.min(b0,b); b1=Math.max(b1,b);
                total+=histogram[c];
            }
            weight=total;
            int dr=r1-r0,dg=g1-g0,db=b1-b0;
            axis=dg>=dr && dg>=db ? 5 : dr>=db ? 10 : 0;
            score=Math.sqrt(total)*Math.max(dr,Math.max(dg,db));
        }

        int split(int[] colors) {
            int[] counts = splitCounts;
            Arrays.fill(counts,0);
            for (int i=begin;i<end;i++) counts[(colors[i]>>axis)&31]+=histogram[colors[i]];
            int n=0, cut=0;
            for (;cut<32;cut++) {
                n+=counts[cut];
                if (n*2>=weight) { if (n==weight) cut--; break; }
            }
            int start=begin, stop=end;
            while (start<stop) {
                int c=colors[start];
                if (((c>>axis)&31)<=cut) start++;
                else { colors[start]=colors[--stop]; colors[stop]=c; }
            }
            return start;
        }
    }

    private void quantize(int[] pixels) {
        Arrays.fill(histogram,0);
        int size=0;
        for (int p:pixels) {
            int c=bin(p);
            if (histogram[c]++==0) colors[size++]=c;
        }
        PriorityQueue<Box> boxes=new PriorityQueue<>((a,b)->Double.compare(b.score,a.score));
        boxes.add(new Box(colors,0,size));
        while (boxes.size()<256 && boxes.peek().score>0) {
            Box box=boxes.remove();
            int middle=box.split(colors);
            boxes.add(new Box(colors,box.begin,middle));
            boxes.add(new Box(colors,middle,box.end));
        }
        int index=0;
        for (Box box:boxes) {
            long r=0,g=0,b=0;
            for (int i=box.begin;i<box.end;i++) {
                int c=colors[i],n=histogram[c];
                r+=(long)expand(c>>10)*n; g+=(long)expand((c>>5)&31)*n; b+=(long)expand(c&31)*n;
                histogram[c]=index;
            }
            palette[index++]=((int)(r/box.weight)<<16) | ((int)(g/box.weight)<<8) | (int)(b/box.weight);
        }
    }

    void frame(int[] pixels,int ticks) throws IOException {
        if (pixels.length!=width*height) throw new IllegalArgumentException();
        int left=0,top=0,frameWidth=width,frameHeight=height;
        boolean unchanged=false;
        int[] encoded=pixels;
        if(previous!=null) {
            int minX=width,minY=height,maxX=-1,maxY=-1;
            for(int y=0;y<height;y++) for(int x=0;x<width;x++) {
                int i=y*width+x;
                if(((pixels[i]^previous[i])&0xffffff)==0) continue;
                minX=Math.min(minX,x);maxX=Math.max(maxX,x);
                minY=Math.min(minY,y);maxY=Math.max(maxY,y);
            }
            if(maxX<0) { minX=minY=maxX=maxY=0;unchanged=true; }
            int area=(maxX-minX+1)*(maxY-minY+1);
            if(area<(long)width*height*.85) {
                left=minX;top=minY;frameWidth=maxX-minX+1;frameHeight=maxY-minY+1;
                if(patch==null || patch.length!=area) patch=new int[area];
                for(int y=0;y<frameHeight;y++) System.arraycopy(pixels,(top+y)*width+left,patch,y*frameWidth,frameWidth);
                encoded=patch;
            }
        } else previous=new int[pixels.length];
        System.arraycopy(pixels,0,previous,0,pixels.length);
        quantize(encoded);
        out.write(new byte[]{0x21,(byte)0xf9,4,(byte)(unchanged ? 5 : 4)});
        word(ticks);
        out.write(new byte[]{0,0,0x2c});
        word(left);word(top);
        word(frameWidth); word(frameHeight); out.write(0x87);
        for (int c:palette) { out.write(c>>16); out.write(c>>8); out.write(c); }
        out.write(8);
        Arrays.fill(dict,-1);
        int next=258, widthBits=9;
        code(256,widthBits);
        int prefix=histogram[bin(encoded[0])];
        for (int i=1;i<encoded.length;i++) {
            int symbol=histogram[bin(encoded[i])];
            int key=(prefix<<8)|symbol;
            int slot=(key*0x9e3779b9)>>>19;
            while (dict[slot]!=-1 && dict[slot]!=key) slot=(slot+1)&8191;
            if (dict[slot]==key) { prefix=codes[slot]; continue; }
            code(prefix,widthBits);
            if (next==(1<<widthBits) && widthBits<12) widthBits++;
            if (next<4096) { dict[slot]=key; codes[slot]=next++; }
            else {
                code(256,widthBits);
                Arrays.fill(dict,-1);
                widthBits=9; next=258;
            }
            prefix=symbol;
        }
        code(prefix,widthBits);
        if (next==(1<<widthBits) && widthBits<12) widthBits++;
        code(257,widthBits);
        if (used>0) emit(bits);
        used=bits=0;
        flushBlock();
        out.write(0);
    }
    private void code(int code,int width) throws IOException {
        bits|=code<<used;
        used+=width;
        while (used>=8) { emit(bits); bits>>>=8; used-=8; }
    }
    private void emit(int b) throws IOException {
        block[cursor++]=(byte)b;
        if (cursor==255) flushBlock();
    }
    private void flushBlock() throws IOException {
        if (cursor==0) return;
        out.write(cursor); out.write(block,0,cursor); cursor=0;
    }
}
