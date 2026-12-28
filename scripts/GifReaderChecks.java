package com.framegif.studio;
import java.io.*;
import java.nio.file.*;
import java.util.*;
import java.util.zip.CRC32;

public final class GifReaderChecks {
    public static void main(String[] files)throws Exception {
        for(String path:files) {
            ArrayList<String> frames=new ArrayList<>();int width,height;
            try(GifReader reader=new GifReader(new File(path))) {
                width=reader.width;height=reader.height;
                for(GifReader.Frame frame;(frame=reader.next(true))!=null;) {
                    CRC32 crc=new CRC32();
                    for(int pixel:frame.pixels) {crc.update(pixel>>16);crc.update(pixel>>8);crc.update(pixel);}
                    frames.add("["+frame.ticks+","+crc.getValue()+"]");
                }
            }
            Files.writeString(Path.of(path+".reader.json"),"{\"width\":"+width+",\"height\":"+height+",\"frames\":["+String.join(",",frames)+"]}");
            System.out.println("Decoded "+path+" frames="+frames.size());
        }
        Path malformed=Files.createTempFile("truncated-gif-", ".gif");
        try {
            Files.write(malformed,new byte[]{'G','I','F','8','9','a',1,0,1,0,0,0,0,0x2c});
            try(GifReader reader=new GifReader(malformed.toFile())) {
                try {reader.next(true);throw new AssertionError("Accepted truncated GIF");}catch(IOException expected){}
            }
        } finally {Files.delete(malformed);}
        if(files.length>0) try(GifReader reader=new GifReader(new File(files[0]))) {
            Thread.currentThread().interrupt();
            try {reader.next(true);throw new AssertionError("Cancellation ignored");}
            catch(java.util.concurrent.CancellationException expected){} finally {Thread.interrupted();}
        }
    }
}
