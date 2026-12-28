package com.framegif.studio;

import java.io.*;
import java.util.Arrays;
import java.util.concurrent.CancellationException;

/** Streaming GIF reader for producing a separate sharing copy. */
final class GifReader implements Closeable {
    static final class Frame {
        final int[] pixels;
        final int ticks;
        Frame(int[] pixels,int ticks) {this.pixels=pixels;this.ticks=ticks;}
    }
    final DataInputStream in;
    final int width,height,backgroundIndex;
    final int[] global,canvas;
    private int delay=10,disposal,transparent=-1;
    private int oldDisposal,oldLeft,oldTop,oldWidth,oldHeight,oldClear;
    private int[] restore;
    GifReader(File file) throws IOException {
        in=new DataInputStream(new BufferedInputStream(new FileInputStream(file),65536));
        try {
            byte[] header=new byte[6];in.readFully(header);
            String magic=new String(header,java.nio.charset.StandardCharsets.US_ASCII);
            if(!magic.equals("GIF89a")&&!magic.equals("GIF87a")) throw new IOException("Invalid GIF");
            width=word();height=word();
            if(width<1||height<1||(long)width*height>8400000) throw new IOException("Invalid GIF dimensions");
            int packed=in.readUnsignedByte();backgroundIndex=in.readUnsignedByte();in.readUnsignedByte();
            global=(packed&128)!=0?palette(2<<(packed&7)):null;
            canvas=new int[width*height];Arrays.fill(canvas,0xff000000);
        } catch(IOException|RuntimeException e) {in.close();throw e;}
    }
    private int word() throws IOException {return in.readUnsignedByte()|in.readUnsignedByte()<<8;}
    private int[] palette(int size) throws IOException {
        int[] colors=new int[size];for(int i=0;i<size;i++) colors[i]=0xff000000|in.readUnsignedByte()<<16|in.readUnsignedByte()<<8|in.readUnsignedByte();return colors;
    }
    private void skipBlocks() throws IOException {
        byte[] buffer=new byte[255];
        for(int size;(size=in.readUnsignedByte())!=0;) in.readFully(buffer,0,size);
    }
    Frame next(boolean decode) throws IOException {
        for(;;) {
            if(Thread.currentThread().isInterrupted()) throw new CancellationException();
            int marker=in.read();
            if(marker==0x3b) return null;
            if(marker<0) throw new EOFException("Incomplete GIF");
            if(marker==0x21) {
                int type=in.readUnsignedByte();
                if(type==0xf9) {
                    if(in.readUnsignedByte()!=4) throw new IOException("Invalid GIF control");
                    int flags=in.readUnsignedByte();delay=word();int index=in.readUnsignedByte();
                    transparent=(flags&1)!=0?index:-1;disposal=(flags>>2)&7;
                    if(in.readUnsignedByte()!=0) throw new IOException("Invalid GIF terminator");
                } else skipBlocks();
                continue;
            }
            if(marker!=0x2c) throw new IOException("Invalid GIF block");
            int left=word(),top=word(),w=word(),h=word(),packed=in.readUnsignedByte();
            if(w<1||h<1||left+w>width||top+h>height) throw new IOException("Invalid GIF frame");
            int[] colors=(packed&128)!=0?palette(2<<(packed&7)):global;
            if(colors==null) throw new IOException("Missing GIF palette");
            int minimum=in.readUnsignedByte();
            if(decode) {
                if(oldDisposal==2) for(int y=oldTop;y<oldTop+oldHeight;y++) Arrays.fill(canvas,y*width+oldLeft,y*width+oldLeft+oldWidth,oldClear);
                else if(oldDisposal==3&&restore!=null) System.arraycopy(restore,0,canvas,0,canvas.length);
                restore=disposal==3?canvas.clone():null;
                byte[] indices=indices(minimum,w*h);
                int row=0,pass=0,index=0;
                int[] starts={0,4,2,1},steps={8,8,4,2};
                for(int y=0;y<h;y++) {
                    int target=(top+row)*width+left;
                    for(int x=0;x<w;x++) {
                        int color=indices[index++]&255;
                        if(color!=transparent) {
                            if(color>=colors.length) throw new IOException("Invalid GIF color");
                            canvas[target+x]=colors[color];
                        }
                    }
                    if((packed&64)==0) row++;
                    else {row+=steps[pass];while(row>=h&&pass<3) row=starts[++pass];}
                }
                oldDisposal=disposal;oldLeft=left;oldTop=top;oldWidth=w;oldHeight=h;
                oldClear=transparent==backgroundIndex||global==null?0xff000000:global[Math.min(backgroundIndex,global.length-1)];
            } else skipBlocks();
            Frame result=new Frame(canvas,Math.max(1,delay));
            delay=10;disposal=0;transparent=-1;
            return result;
        }
    }
    private byte[] indices(int minimum,int length) throws IOException {
        if(minimum<2||minimum>8) throw new IOException("Invalid GIF code size");
        byte[] output=new byte[length],suffix=new byte[4096],stack=new byte[4097];
        int[] prefix=new int[4096];
        int clear=1<<minimum,end=clear+1,available=clear+2,size=minimum+1,old=-1,first=0,used=0;
        for(int i=0;i<clear;i++) suffix[i]=(byte)i;
        Blocks blocks=new Blocks();
        while(true) {
            int code=blocks.code(size);
            if(code<0) throw new EOFException("Incomplete GIF codes");
            if(code==clear) {available=clear+2;size=minimum+1;old=-1;continue;}
            if(code==end) break;
            if(code>available||code>=4096) throw new IOException("Invalid GIF code");
            int input=code,top=0;
            if(code==available) {
                if(old<0) throw new IOException("Invalid initial GIF code");
                stack[top++]=(byte)first;code=old;
            }
            while(code>=clear) {
                if(code>=available||top>=4096) throw new IOException("Invalid GIF dictionary");
                stack[top++]=suffix[code];code=prefix[code];
            }
            first=code;stack[top++]=(byte)first;
            while(top>0) {
                if(used>=length) throw new IOException("Too many GIF pixels");
                output[used++]=stack[--top];
            }
            if(old>=0&&available<4096) {
                prefix[available]=old;suffix[available++]=(byte)first;
                if(available==(1<<size)&&size<12) size++;
            }
            old=input;
        }
        blocks.finish();
        if(used!=length) throw new IOException("Missing GIF pixels");
        return output;
    }
    private final class Blocks {
        int remaining,bits,count;boolean ended;
        int octet() throws IOException {
            if(ended) return -1;
            if(remaining==0) {remaining=in.readUnsignedByte();if(remaining==0){ended=true;return -1;}}
            remaining--;return in.readUnsignedByte();
        }
        int code(int size) throws IOException {
            while(count<size) {int value=octet();if(value<0)return -1;bits|=value<<count;count+=8;}
            int value=bits&((1<<size)-1);bits>>>=size;count-=size;return value;
        }
        void finish() throws IOException {while(octet()>=0) {}}
    }
    @Override public void close() throws IOException {in.close();}
}
