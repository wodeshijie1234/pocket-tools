package com.framegif.studio;

import android.content.Context;
import android.graphics.ImageFormat;
import android.graphics.Rect;
import android.media.*;
import android.net.Uri;
import android.os.SystemClock;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.util.concurrent.CancellationException;

/** One seek, then sequential codec output. No repeated GOP decode per GIF frame. */
final class VideoFrames {
    interface Sink { void frame(int index,int[] pixels) throws Exception; }

    static double frameRate(Context context,Uri uri,int startMillis) {
        MediaExtractor extractor=new MediaExtractor();
        try {
            extractor.setDataSource(context,uri,null);
            for(int i=0;i<extractor.getTrackCount();i++) {
                MediaFormat format=extractor.getTrackFormat(i);
                String mime=format.getString(MediaFormat.KEY_MIME);
                if(mime==null || !mime.startsWith("video/")) continue;
                if(format.containsKey(MediaFormat.KEY_FRAME_RATE)) {
                    double rate=0;
                    try { rate=format.getInteger(MediaFormat.KEY_FRAME_RATE); }
                    catch(ClassCastException differentNumberType) { rate=format.getFloat(MediaFormat.KEY_FRAME_RATE); }
                    if(Double.isFinite(rate) && rate>0) return rate;
                }
                // Missing metadata: sample presentation timestamps without decoding pixels.
                extractor.selectTrack(i);
                extractor.seekTo(startMillis*1000L,MediaExtractor.SEEK_TO_PREVIOUS_SYNC);
                long low=Long.MAX_VALUE,high=Long.MIN_VALUE;
                int count=0;
                for(int n=0;n<120;n++) {
                    long time=extractor.getSampleTime();
                    if(time<0) break;
                    if(time>=startMillis*1000L) {low=Math.min(low,time);high=Math.max(high,time);count++;}
                    if(count>=60 || (count>1 && high-low>=1000000L)) break;
                    if(!extractor.advance()) break;
                }
                if(count>1 && high>low) return (count-1)*1000000d/(high-low);
                return 0;
            }
        } catch(Exception ignored) { /* The encoder can still use its safe default rate. */ }
        finally { extractor.release(); }
        return 0;
    }

    static void read(Context context,Uri uri,int start,int duration,int count,
            int width,int height,boolean crop,Sink sink) throws Exception {
        read(context,uri,start,duration,count,width,height,crop,CropWindow.FULL,sink);
    }

    static void read(Context context,Uri uri,int start,int duration,int count,
            int width,int height,boolean crop,CropWindow window,Sink sink) throws Exception {
        MediaExtractor extractor=new MediaExtractor();
        MediaCodec codec=null;
        boolean started=false;
        try {
            extractor.setDataSource(context,uri,null);
            int track=-1;
            MediaFormat format=null;
            for (int i=0;i<extractor.getTrackCount();i++) {
                MediaFormat f=extractor.getTrackFormat(i);
                if (f.getString(MediaFormat.KEY_MIME).startsWith("video/")) { track=i; format=f; break; }
            }
            if (track<0) throw new IOException("No video track");
            int rotation=get(format,MediaFormat.KEY_ROTATION,0);
            int transfer=get(format,MediaFormat.KEY_COLOR_TRANSFER,3);
            // Let the platform retriever handle HDR tone mapping on the compatibility path.
            if (transfer==6 || transfer==7) throw new IOException("HDR compatibility decoder required");
            extractor.selectTrack(track);
            extractor.seekTo(start*1000L,MediaExtractor.SEEK_TO_PREVIOUS_SYNC);
            format.setInteger(MediaFormat.KEY_COLOR_FORMAT,MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Flexible);
            codec=MediaCodec.createDecoderByType(format.getString(MediaFormat.KEY_MIME));
            codec.configure(format,null,null,0);
            codec.start();
            started=true;
            MediaCodec.BufferInfo info=new MediaCodec.BufferInfo();
            int next=0;
            boolean inputEnded=false, outputEnded=false, haveFrame=false;
            int[] pixels=new int[width*height];
            long lastActivity=SystemClock.elapsedRealtime();
            MediaFormat output=format;
            while (next<count && !outputEnded) {
                if (Thread.currentThread().isInterrupted()) throw new CancellationException();
                if (!inputEnded) {
                    int in=codec.dequeueInputBuffer(0);
                    if (in>=0) {
                        ByteBuffer buffer=codec.getInputBuffer(in);
                        int size=extractor.readSampleData(buffer,0);
                        if (size<0) {
                            codec.queueInputBuffer(in,0,0,0,MediaCodec.BUFFER_FLAG_END_OF_STREAM);
                            inputEnded=true;
                        } else {
                            codec.queueInputBuffer(in,0,size,extractor.getSampleTime(),0);
                            extractor.advance();
                        }
                        lastActivity=SystemClock.elapsedRealtime();
                    }
                }
                int index=codec.dequeueOutputBuffer(info,10000);
                if (index==MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) output=codec.getOutputFormat();
                if (index>=0) {
                    lastActivity=SystemClock.elapsedRealtime();
                    try {
                        long target=start*1000L+(long)next*duration*1000/count;
                        if (info.size>0 && info.presentationTimeUs>=target &&
                                (info.flags&MediaCodec.BUFFER_FLAG_CODEC_CONFIG)==0) {
                            try (Image image=codec.getOutputImage(index)) {
                                if (image==null || image.getFormat()!=ImageFormat.YUV_420_888)
                                    throw new IOException("Flexible YUV output unavailable");
                                Image.Plane[] source=image.getPlanes();
                                if (source.length!=3) throw new IOException("Invalid YUV planes");
                                ByteBuffer[] data=new ByteBuffer[3];
                                int[] rows=new int[3],steps=new int[3];
                                for(int p=0;p<3;p++) {
                                    data[p]=source[p].getBuffer();rows[p]=source[p].getRowStride();steps[p]=source[p].getPixelStride();
                                }
                                Rect rect=image.getCropRect();
                                YuvPixels.render(data,rows,steps,rect.left,rect.top,rect.width(),rect.height(),rotation,
                                    width,height,crop,get(output,MediaFormat.KEY_COLOR_RANGE,2)==1,
                                    get(output,MediaFormat.KEY_COLOR_STANDARD,get(format,MediaFormat.KEY_COLOR_STANDARD,rect.width()>=1280 ? 1 : 4)),pixels,window);
                            }
                            haveFrame=true;
                            do {
                                sink.frame(next++,pixels);
                                target=start*1000L+(long)next*duration*1000/count;
                            } while(next<count && info.presentationTimeUs>=target);
                        }
                        outputEnded=(info.flags&MediaCodec.BUFFER_FLAG_END_OF_STREAM)!=0;
                    } finally { codec.releaseOutputBuffer(index,false); }
                }
                if (SystemClock.elapsedRealtime()-lastActivity>15000) throw new IOException("Video decoder stalled");
            }
            if (!haveFrame) throw new IOException("No decoded video frames");
            while(next<count) sink.frame(next++,pixels);
        } finally {
            if(codec!=null) {
                try { if(started) codec.stop(); } catch(RuntimeException ignored) {}
                codec.release();
            }
            extractor.release();
        }
    }

    private static int get(MediaFormat format,String key,int fallback) {
        return format.containsKey(key) ? format.getInteger(key) : fallback;
    }
}
