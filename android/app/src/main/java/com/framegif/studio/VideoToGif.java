package com.framegif.studio;

import android.content.Context;
import android.graphics.*;
import android.media.MediaMetadataRetriever;
import android.net.Uri;
import android.os.Build;
import android.util.Log;
import com.getcapacitor.JSObject;
import org.json.JSONObject;
import java.io.*;
import java.util.concurrent.CancellationException;
import static android.media.MediaMetadataRetriever.*;

final class VideoToGif {
    interface Progress { void update(int value,String label); }
    static final class MediaError extends IOException { MediaError(String msg) { super(msg); } }
    private static final class SinkFailure extends Exception {
        final Exception error;
        SinkFailure(Exception error) { this.error=error; }
    }
    private static final class BudgetExceeded extends IOException {
        final double estimate;
        BudgetExceeded(double estimate) { this.estimate=estimate; }
    }

    static JSObject encode(Context ctx,Uri src,JSONObject opts,File file,Progress progress) throws Exception {
        long began=System.nanoTime(),decodeNanos=0,encodeNanos=0;
        MediaMetadataRetriever reader=new MediaMetadataRetriever();
        FrameCache cache=null;
        try {
            reader.setDataSource(ctx,src);
            int millis=Integer.parseInt(reader.extractMetadata(METADATA_KEY_DURATION));
            int start=(int)Math.round(opts.getDouble("start")*1000);
            int duration=Math.min(millis-start,(int)Math.round(opts.getDouble("seconds")*1000));
            if(duration<295) throw new MediaError("片段太短，请调整起点");
            boolean autoFps=opts.optBoolean("autoFps");
            double sourceRate=autoFps?VideoFrames.frameRate(ctx,src,start):opts.getInt("fps");
            int fps=autoFps?GifExportBudget.frameRate(sourceRate):Math.min(30,Math.max(10,opts.getInt("fps")));
            int side=Math.max(0,Math.min(480,opts.optInt("side")));
            boolean crop=side!=0 && opts.optBoolean("crop");
            boolean automatic=opts.optBoolean("autoLimit");
            long limit=opts.getLong("limit");
            if(limit<=0 || limit>GifExportBudget.MAX_BYTES || duration>20000 || start<0) throw new MediaError("请调整导出设置");
            int vw=Integer.parseInt(reader.extractMetadata(METADATA_KEY_VIDEO_WIDTH));
            int vh=Integer.parseInt(reader.extractMetadata(METADATA_KEY_VIDEO_HEIGHT));
            String rotate=reader.extractMetadata(METADATA_KEY_VIDEO_ROTATION);
            if("90".equals(rotate) || "270".equals(rotate)) { int tmp=vw;vw=vh;vh=tmp; }
            JSONObject box=opts.optJSONObject("cropBox");
            CropWindow window=box==null ? CropWindow.FULL : new CropWindow(box.optDouble("x"),box.optDouble("y"),box.optDouble("width",1),box.optDouble("height",1));
            int width=side==0 ? Math.max(1,(int)Math.round(vw*window.width)) : side;
            int height=side==0 ? Math.max(1,(int)Math.round(vh*window.height)) : side;
            int ticks=Math.round(duration/10f);
            double seconds=ticks/100d;
            long maxPixels=Math.min(8400000,Runtime.getRuntime().maxMemory()/50);
            if(!automatic && (long)width*height>maxPixels)
                throw new MediaError("所选尺寸超出当前设备处理能力，请选择智能推荐或较小尺寸");
            progress.update(0,"分析画面");
            GifAnalysis analysis=(automatic||autoFps)?analyze(reader,start,duration,width,height,vw,vh,crop,window,maxPixels,progress):null;
            if(autoFps) fps=analysis.rate(sourceRate);
            int count=Math.max(2,(int)Math.round(fps*seconds));
            int minimumCount=autoFps?Math.max(2,(int)Math.round(analysis.minimumRate(sourceRate)*seconds)):count;
            double probeScale=Math.min(1,Math.min(720d/Math.max(width,height),Math.sqrt(maxPixels/(double)((long)width*height))));
            double estimate=analysis==null?0:analysis.estimate(count)/(probeScale*probeScale);
            GifSmartPlan plan=automatic?GifSmartPlan.choose(width,height,count,minimumCount,estimate,maxPixels,analysis.detail):new GifSmartPlan(1,count);
            // Plan before extracting the full clip. Larger files are allowed at the quality floor.
            double plannedBytes=estimate*plan.scale*plan.scale*plan.count/count;
            if(automatic) limit=plan.adjust(width,height,minimumCount,plannedBytes)==null && plannedBytes>GifExportBudget.TARGET_BYTES
                ? Long.MAX_VALUE : GifExportBudget.WECHAT_BYTES;
            int samples=plan.count;
            long available=file.getParentFile().getUsableSpace();
            if(automatic && Double.isFinite(plannedBytes) && plannedBytes+16*GifExportBudget.MB>available)
                throw new MediaError("存储空间不足，请清理空间后重试");
            int baseWidth=plan.width(width);
            int baseHeight=plan.height(height);
            String decoder="sequential";
            cache=FrameCache.create(ctx.getCacheDir(),baseWidth,baseHeight,samples);
            if(cache!=null) {
                FrameCache target=cache;
                long before=System.nanoTime();
                try {
                    decoder=readFrames(ctx,src,reader,start,duration,samples,baseWidth,baseHeight,vw,vh,crop,window,(index,pixels)->{
                        progress.update(5+(int)(40L*index/samples),"提取画面");
                        target.append(pixels);
                    });
                } catch(IOException e) {
                    cache.close();cache=null;
                    Log.w("FrameGif","Frame cache unavailable, using streaming conversion");
                }
                decodeNanos+=System.nanoTime()-before;
            }
            for(int attempt=0;attempt<3;attempt++) {
                int w=plan.width(width),h=plan.height(height),frameCount=plan.count;
                String label=attempt==0 ? "编码动图" : "优化体积";
                long before=System.nanoTime();
                try (Attempt out=new Attempt(file,w,h,frameCount,ticks,limit,false)) {
                    if(cache!=null) {
                        int[] pixels=new int[baseWidth*baseHeight];
                        try(Scaler resize=new Scaler(baseWidth,baseHeight,w,h)) {
                            for(int i=0;i<frameCount;i++) {
                                progress.update(45+(int)(53L*i/frameCount),label);
                                cache.read(i*samples/frameCount,pixels);
                                out.frame(resize.scale(pixels));
                            }
                        }
                    } else {
                        GroupWriter group=new GroupWriter(out,samples,w,h,progress,label);
                        decoder=readFrames(ctx,src,reader,start,duration,samples,w,h,vw,vh,crop,window,group::accept);
                    }
                    out.finish();
                    encodeNanos+=System.nanoTime()-before;
                    long elapsed=(System.nanoTime()-began)/1000000;
                    Log.i("FrameGif","done ms="+elapsed+" decodeMs="+decodeNanos/1000000+
                        " encodeMs="+encodeNanos/1000000+" attempts="+(attempt+1)+" decoder="+decoder+" cached="+(cache!=null));
                    return new JSObject().put("width",w).put("height",h).put("rate",frameCount/seconds).put("seconds",seconds)
                        .put("elapsedMs",elapsed).put("attempts",attempt+1).put("decoder",decoder)
                        .put("largeFile",file.length()>GifExportBudget.WECHAT_BYTES).put("bytes",file.length());
                } catch(BudgetExceeded e) {
                    encodeNanos+=System.nanoTime()-before;
                    if(!automatic) throw new MediaError("当前上限不足，请选择智能推荐、提高上限或缩短片段");
                    GifSmartPlan next=plan.adjust(width,height,minimumCount,e.estimate);
                    if(next!=null) plan=next;
                    // After one correction, finish without a file-size cap.
                    limit=next==null || attempt>=1?Long.MAX_VALUE:GifExportBudget.WECHAT_BYTES;
                }
            }
            throw new MediaError("该片段细节较多，请适当缩短后重试");
        } finally {
            if(cache!=null) cache.close();
            reader.release();
        }
    }

    private static GifAnalysis analyze(MediaMetadataRetriever reader,int start,int duration,
            int width,int height,int vw,int vh,boolean crop,CropWindow window,long maxPixels,Progress progress) throws Exception {
        double scale=Math.min(1,Math.min(720d/Math.max(width,height),Math.sqrt(maxPixels/(double)((long)width*height))));
        int w=Math.max(1,(int)Math.round(width*scale)),h=Math.max(1,(int)Math.round(height*scale));
        int[][] frames=new int[9][];
        int available=Math.max(0,duration-100);
        for(int group=0;group<3;group++) for(int n=0;n<3;n++) {
            if(Thread.currentThread().isInterrupted()) throw new CancellationException();
            progress.update(group*3+n,"分析画面");
            int time=available*group/2+Math.min(duration-1-available*group/2,n*40);
            frames[group*3+n]=retrieve(reader,start,duration,time,Math.max(1,duration),w,h,vw,vh,crop,window);
        }
        return GifAnalysis.inspect(frames,w,h);
    }

    private static String readFrames(Context ctx,Uri src,MediaMetadataRetriever reader,int start,int duration,
            int count,int w,int h,int vw,int vh,boolean crop,CropWindow window,VideoFrames.Sink sink) throws Exception {
        int[] completed={0};
        try {
            VideoFrames.read(ctx,src,start,duration,count,w,h,crop,window,(index,pixels)->{
                try { sink.frame(index,pixels);completed[0]=index+1; }
                catch(Exception e) { throw new SinkFailure(e); }
            });
            return "sequential";
        } catch(SinkFailure e) { throw e.error; }
        catch(CancellationException e) { throw e; }
        catch(Exception e) {
            Log.w("FrameGif","Using compatibility video decoder",e);
            for(int i=completed[0];i<count;i++) {
                if(Thread.currentThread().isInterrupted()) throw new CancellationException();
                sink.frame(i,retrieve(reader,start,duration,i,count,w,h,vw,vh,crop,window));
            }
            return "compatibility";
        }
    }

    private static int[] retrieve(MediaMetadataRetriever reader,int start,int duration,int index,int count,
            int w,int h,int vw,int vh,boolean crop,CropWindow window) throws IOException {
        long time=start*1000L+(long)index*duration*1000/count;
        double ratio=crop ? Math.max(w/(vw*window.width),h/(vh*window.height)) : Math.min(w/(vw*window.width),h/(vh*window.height));
        ratio=Math.min(1,ratio);
        Bitmap image=Build.VERSION.SDK_INT>=27 ? reader.getScaledFrameAtTime(time,OPTION_CLOSEST,
            Math.max(1,(int)Math.ceil(vw*ratio)),Math.max(1,(int)Math.ceil(vh*ratio))) : reader.getFrameAtTime(time,OPTION_CLOSEST);
        if(image==null) throw new MediaError("视频解码失败，请换一个视频");
        Bitmap surface=null;
        try {
            int[] pixels=new int[w*h];
            if(window.x==0 && window.y==0 && window.width==1 && window.height==1 && image.getWidth()==w && image.getHeight()==h) { image.getPixels(pixels,0,w,0,0,w,h);return pixels; }
            surface=Bitmap.createBitmap(w,h,Bitmap.Config.ARGB_8888);
            Canvas canvas=new Canvas(surface);
            float cw=(float)(image.getWidth()*window.width),ch=(float)(image.getHeight()*window.height);
            float fit=crop ? Math.max(w/cw,h/ch) : Math.min(w/cw,h/ch);
            float x=(w-cw*fit)/2,y=(h-ch*fit)/2;
            canvas.drawColor(0xfff5f6f2);
            canvas.save();
            canvas.clipRect(x,y,w-x,h-y);
            canvas.translate(x-(float)(image.getWidth()*window.x)*fit,y-(float)(image.getHeight()*window.y)*fit);
            canvas.scale(fit,fit);
            canvas.drawBitmap(image,0,0,new Paint(Paint.FILTER_BITMAP_FLAG));
            canvas.restore();
            surface.getPixels(pixels,0,w,0,0,w,h);
            return pixels;
        } finally { image.recycle();if(surface!=null) surface.recycle(); }
    }

    private static double detail(int[] pixels,int w,int h) {
        int step=Math.max(1,Math.max(w,h)/64);
        long sum=0;
        for(int y=step;y<h;y+=step) for(int x=step;x<w;x+=step) {
            int g=(pixels[y*w+x]>>8)&255;
            sum+=Math.abs(g-((pixels[y*w+x-step]>>8)&255))+Math.abs(g-((pixels[(y-step)*w+x]>>8)&255));
        }
        return sum;
    }

    private static final class CountingStream extends FilterOutputStream {
        long bytes;
        CountingStream(OutputStream out) { super(out); }
        @Override public void write(int value) throws IOException { out.write(value);bytes++; }
        @Override public void write(byte[] data,int offset,int length) throws IOException { out.write(data,offset,length);bytes+=length; }
    }

    private static final class Attempt implements AutoCloseable {
        final CountingStream out;
        final GifWriter writer;
        final int count,ticks;
        long limit;
        final boolean automatic;
        int emitted;
        Attempt(File file,int w,int h,int count,int ticks,long limit,boolean automatic) throws IOException {
            this.count=count;this.ticks=ticks;this.limit=limit;this.automatic=automatic;
            out=new CountingStream(new BufferedOutputStream(new FileOutputStream(file),65536));
            writer=new GifWriter(out,w,h);
        }
        void frame(int[] pixels) throws IOException {
            writer.frame(pixels,Math.round((emitted+1)*ticks/(float)count)-Math.round(emitted*ticks/(float)count));
            emitted++;
            if(out.bytes+1>limit) {
                if(automatic) limit=GifExportBudget.grow(limit,out.bytes*(double)count/emitted);
                if(out.bytes+1>limit) throw new BudgetExceeded(out.bytes*(double)count/emitted);
            }
        }
        void finish() throws IOException { writer.finish(); }
        @Override public void close() throws IOException { out.close(); }
    }

    private static final class GroupWriter {
        final Attempt output;
        final int samples,w,h;
        final int[] best;
        final Progress progress;
        final String label;
        double score=-1;
        GroupWriter(Attempt output,int samples,int w,int h,Progress progress,String label) {
            this.output=output;this.samples=samples;this.w=w;this.h=h;this.progress=progress;this.label=label;
            best=new int[w*h];
        }
        void accept(int index,int[] pixels) throws Exception {
            progress.update(5+(int)(93L*index/samples),label);
            int hi=(output.emitted+1)*samples/output.count;
            int lo=output.emitted*samples/output.count;
            if(hi-lo==1) output.frame(pixels);
            else {
                double next=detail(pixels,w,h);
                if(next>score) { System.arraycopy(pixels,0,best,0,best.length);score=next; }
                if(index+1==hi) { output.frame(best);score=-1; }
            }
        }
    }

    private static final class Scaler implements AutoCloseable {
        final int sw,sh,w,h;
        final Bitmap input,output;
        final Canvas canvas;
        final Paint paint=new Paint(Paint.FILTER_BITMAP_FLAG);
        final int[] result;
        Scaler(int sw,int sh,int w,int h) {
            this.sw=sw;this.sh=sh;this.w=w;this.h=h;
            if(sw==w && sh==h) {input=output=null;canvas=null;result=null;}
            else {
                input=Bitmap.createBitmap(sw,sh,Bitmap.Config.ARGB_8888);
                output=Bitmap.createBitmap(w,h,Bitmap.Config.ARGB_8888);
                canvas=new Canvas(output);result=new int[w*h];
            }
        }
        int[] scale(int[] pixels) {
            if(input==null) return pixels;
            input.setPixels(pixels,0,sw,0,0,sw,sh);
            canvas.drawBitmap(input,null,new Rect(0,0,w,h),paint);
            output.getPixels(result,0,w,0,0,w,h);
            return result;
        }
        @Override public void close() {if(input!=null){input.recycle();output.recycle();}}
    }

}
