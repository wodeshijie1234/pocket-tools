package com.framegif.studio;
import java.io.*;
import java.nio.file.*;
import java.security.*;
import com.getcapacitor.JSObject;
public final class GifCopyChecks {
    public static void main(String[] args)throws Exception {
        java.util.ArrayList<String> measurements=new java.util.ArrayList<>();
        boolean benchmark=args.length>0&&args[0].equals("--benchmark");
        for(String name:new String[]{"complex-20s","text-still"}) {
          for(int repeat=0;repeat<(benchmark?3:1);repeat++) {
            File source=new File("branding/policy-v115/"+name+".gif"),output=new File("branding/policy-v115/"+name+"-copy.gif");
            byte[] before=MessageDigest.getInstance("SHA-256").digest(Files.readAllBytes(source.toPath()));
            JSObject result=GifCopy.encode(source,output,(n,s)->{});
            byte[] after=MessageDigest.getInstance("SHA-256").digest(Files.readAllBytes(source.toPath()));
            if(!java.util.Arrays.equals(before,after))throw new AssertionError("Original changed");
            if(name.equals("complex-20s")&&output.length()>=source.length())throw new AssertionError("Copy not smaller");
            Files.writeString(Path.of(output+".result.json"),result.toString());
            System.out.println(name+" copy bytes="+output.length()+" "+result);
            measurements.add("{\"source\":\""+name+"\",\"repeat\":"+repeat+",\"result\":"+result+"}");
          }
        }
        File source=new File("branding/policy-v115/text-still.gif");
        Path output=Files.createTempFile("cancelled-copy-", ".gif");
        byte[] before=MessageDigest.getInstance("SHA-256").digest(Files.readAllBytes(source.toPath()));
        try {
            try {GifCopy.encode(source,output.toFile(),(n,s)->{if(n>=10)throw new java.util.concurrent.CancellationException();});throw new AssertionError("Copy ignored cancellation");}
            catch(java.util.concurrent.CancellationException expected){}
            if(!java.util.Arrays.equals(before,MessageDigest.getInstance("SHA-256").digest(Files.readAllBytes(source.toPath()))))throw new AssertionError("Cancelled copy changed original");
        } finally {Files.deleteIfExists(output);}
        if(benchmark)Files.writeString(Path.of("release/acceptance-v115/copy-performance.json"),"["+String.join(",",measurements)+"]");
        System.out.println("Mid-copy cancellation and original preservation passed");
    }
}
