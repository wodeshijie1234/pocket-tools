package com.framegif.studio;

import java.io.*;
import java.nio.*;
import java.nio.channels.FileChannel;

/** Bounded, lossless per-job cache, discarded on success, cancellation or failure. */
final class FrameCache implements Closeable {
    private final File file;
    private final RandomAccessFile handle;
    private final FileChannel channel;
    private final ByteBuffer bytes;
    final int width,height;
    int size;

    static FrameCache create(File parent,int width,int height,int count) {
        long expected=(long)width*height*count*4;
        if(expected>192L*1024*1024 || parent.getUsableSpace()<expected+64L*1024*1024) return null;
        try { return new FrameCache(parent,width,height); }
        catch(IOException | OutOfMemoryError e) { return null; }
    }

    private FrameCache(File parent,int width,int height) throws IOException {
        this.width=width; this.height=height;
        bytes=ByteBuffer.allocate(width*height*4).order(ByteOrder.LITTLE_ENDIAN);
        file=File.createTempFile("gif-frames-",".tmp",parent);
        RandomAccessFile opened;
        try { opened=new RandomAccessFile(file,"rw"); }
        catch(IOException e) { file.delete();throw e; }
        handle=opened; channel=handle.getChannel();
    }

    void append(int[] pixels) throws IOException {
        bytes.clear();bytes.asIntBuffer().put(pixels);
        channel.position((long)size*bytes.capacity());
        while(bytes.hasRemaining()) channel.write(bytes);
        size++;
    }

    void read(int index,int[] pixels) throws IOException {
        if(index<0 || index>=size) throw new EOFException();
        bytes.clear(); channel.position((long)index*bytes.capacity());
        while(bytes.hasRemaining()) if(channel.read(bytes)<0) throw new EOFException();
        bytes.flip(); bytes.asIntBuffer().get(pixels);
    }

    @Override public void close() {
        try { handle.close(); } catch(IOException ignored) {}
        file.delete();
    }
}
