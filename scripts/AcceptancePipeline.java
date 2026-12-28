package com.framegif.studio;

import java.io.*;
import java.nio.file.*;
import java.security.*;
import java.util.*;
import java.util.concurrent.*;
import android.content.Context;
import android.net.Uri;
import com.getcapacitor.JSObject;
import org.json.JSONObject;

/** Tests actual compiled VideoToGif with controlled decoder/Android doubles. */
public class AcceptancePipeline {
    static Path root;
    static ArrayList<String> records=new ArrayList<>();
    static int checks;
    static void check(boolean okay,String message){checks++;if(!okay)throw new AssertionError(message);}
    static JSONObject options(double seconds){return new JSONObject().put("start",0d).put("seconds",seconds).put("fps",20)
        .put("side",0).put("limit",15L*1048576).put("autoFps",true).put("autoLimit",true);}
    static String hash(Path path)throws Exception{return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(Files.readAllBytes(path)));}
    static JSObject run(String source,String label,JSONObject options,boolean cache)throws Exception{
        File cacheDir=root.resolve("cache").toFile();cacheDir.mkdirs();
        if(!cache)cacheDir=new File(cacheDir.getPath()){@Override public long getUsableSpace(){return 0;}};
        ArrayList<Integer> progress=new ArrayList<>();
        var result=VideoToGif.encode(new Context(cacheDir),Uri.parse(root.resolve(source).toString()),options,root.resolve(label+".gif").toFile(),(n,s)->progress.add(n));
        check(progress.stream().allMatch(n->n>=0&&n<=100),"Progress outside 0..100");
        check(root.resolve("cache").toFile().list().length==0,"Cache leaked");
        check(result.getDouble("seconds")>0,"Duration missing");
        result.put("name",label).put("source",source).put("cacheEnabled",cache);
        records.add(result.toString());System.out.println(result);return result;
    }
    static void rejection(String name,JSONObject opts,boolean cancel)throws Exception{
        try{
            VideoToGif.encode(new Context(root.resolve("cache").toFile()),Uri.parse(root.resolve("motion").toString()),opts,root.resolve("rejected.gif").toFile(),(n,s)->{if(cancel)throw new CancellationException();});
            throw new AssertionError("Invalid request accepted "+name);
        }catch(VideoToGif.MediaError e){check(!cancel,"Cancel lost");}
        catch(CancellationException e){check(cancel,"Unexpected cancel");}
        check(root.resolve("cache").toFile().list().length==0,"Failed request cache leaked");
        Files.deleteIfExists(root.resolve("rejected.gif"));
        System.out.println("Rejected "+name);
    }
    public static void main(String[] args)throws Exception{
        root=Path.of(args[0]);
        run("low-rate","warmup",options(1),true);
        for(String source:new String[]{"motion","still-text","dark","portrait","low-rate","burst"}) {
            double seconds=source.equals("motion")?6:source.equals("portrait")||source.equals("low-rate")?3:5;
            for(int n=0;n<3;n++){
                var result=run(source,source+"-"+n,options(seconds),true);
                if(source.equals("low-rate"))check(result.getDouble("rate")<=7,"Low frame rate source upsampled");
                check(Math.max(result.getInt("width"),result.getInt("height"))<=(source.equals("low-rate")?320:720),"Upscaled source or overlong edge");
                if(!source.equals("low-rate"))check(Math.max(result.getInt("width"),result.getInt("height"))>=480,"Below quality floor");
                check(result.getInt("attempts")<=3,"Unbounded retry");
            }
        }
        var cached=run("low-rate","cache-reference",options(3),true);
        var streaming=run("low-rate","stream-reference",options(3),false);
        check(hash(root.resolve("cache-reference.gif")).equals(hash(root.resolve("stream-reference.gif"))),"Cached and streaming differ");
        FrameSource.failAfter=4;
        var fallback=run("low-rate","partial-fallback",options(3),true);
        check("compatibility".equals(fallback.get("decoder")),"Fallback missing");
        check(hash(root.resolve("cache-reference.gif")).equals(hash(root.resolve("partial-fallback.gif"))),"Partial fallback lost or duplicated frames");
        FrameSource.failAfter=-1;
        FrameSource.forceFailure=true;
        var full=run("low-rate","full-fallback",options(3),false);
        check(hash(root.resolve("cache-reference.gif")).equals(hash(root.resolve("full-fallback.gif"))),"Full fallback mismatch");
        FrameSource.forceFailure=false;
        run("motion","forced-stream",options(6),false);
        for(int fps:new int[]{10,23,30})run("motion","manual-"+fps,options(2).put("autoFps",false).put("autoLimit",false).put("fps",fps).put("side",320).put("crop",true).put("limit",50L*1048576),true);
        run("portrait","cropped",options(2).put("cropBox",new JSONObject().put("x",.25).put("y",.25).put("width",.5).put("height",.5)),true);
        run("motion","short-300ms",options(.3),true);
        run("motion","trim-start",options(2).put("start",1.5),true);
        run("motion","trim-end",options(2).put("start",5),true);
        var rotated=run("rotated","rotated-90",options(3),true);
        check(rotated.getInt("width")==240&&rotated.getInt("height")==320,"Rotation dimensions lost");
        var high=run("high-rate","high-source-rate",options(1),true);
        check(high.getDouble("rate")<=30,"60fps source not bounded");
        var twenty=run("tiny-long","max-duration",options(20),true);
        check(twenty.getDouble("seconds")==20&&twenty.getInt("width")==128,"20 seconds or tiny source changed");
        try{run("tiny-long","too-long",options(21),true);throw new AssertionError("Accepted >20 seconds");}
        catch(VideoToGif.MediaError expected){}
        rejection("under-295ms",options(.1),false);
        rejection("past-end",options(1).put("start",8),false);
        rejection("negative-start",options(1).put("start",-1),false);
        rejection("invalid-budget",options(1).put("limit",0),false);
        rejection("manual-tiny-budget",options(2).put("autoLimit",false).put("limit",512),false);
        rejection("cancel-analysis",options(2),true);
        try{
            VideoToGif.encode(new Context(root.resolve("cache").toFile()),Uri.parse(root.resolve("motion").toString()),options(3),root.resolve("cancel-encoding.gif").toFile(),(n,s)->{if(n>=48)throw new CancellationException();});
            throw new AssertionError("Mid-encode cancel ignored");
        }catch(CancellationException expected){check(root.resolve("cache").toFile().list().length==0,"Cancelled cache leaked");}
        Files.deleteIfExists(root.resolve("cancel-encoding.gif"));
        File noSpace=new File(root.resolve("no-space.gif").toString()){@Override public File getParentFile(){return new File(root.toString()){@Override public long getUsableSpace(){return 1;}};}};
        try{VideoToGif.encode(new Context(root.resolve("cache").toFile()),Uri.parse(root.resolve("motion").toString()),options(2),noSpace,(n,s)->{});throw new AssertionError("Space preflight missing");}
        catch(VideoToGif.MediaError e){check(e.getMessage().contains("存储空间"),"Wrong no-space error");}
        // Jobs share the implementation, while their files and cache remain isolated.
        ExecutorService pool=Executors.newFixedThreadPool(2);
        try{
            List<Future<String>> jobs=new ArrayList<>();
            for(int i=0;i<4;i++){final int n=i;jobs.add(pool.submit(()->{
                VideoToGif.encode(new Context(root.resolve("cache").toFile()),Uri.parse(root.resolve("low-rate").toString()),options(3),root.resolve("parallel-"+n+".gif").toFile(),(v,s)->{});
                return hash(root.resolve("parallel-"+n+".gif"));}));}
            for(var j:jobs)check(j.get().equals(hash(root.resolve("cache-reference.gif"))),"Concurrent output mismatch");
        }finally{pool.shutdownNow();}
        check(root.resolve("cache").toFile().list().length==0,"Concurrent cache leaked");
        Files.writeString(root.resolve("results.json"),"["+String.join(",",records)+"]");
        System.out.println("Acceptance pipeline checks="+checks+" passed; Android APIs are desktop test doubles.");
    }
}
