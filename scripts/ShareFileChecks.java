package com.framegif.studio;

import java.io.*;
import java.nio.file.*;
import java.util.*;

public final class ShareFileChecks {
    static void reject(File cache, File file) throws Exception {
        try { GifFileValidation.validate(cache,file.getPath()); throw new AssertionError("Accepted invalid file " + file); }
        catch(IOException expected) { }
    }
    public static void main(String[] args) throws Exception {
        Path temp=Files.createTempDirectory("framegif-share-check-");
        try {
            File cache=temp.toFile();
            Path dir=Files.createDirectories(temp.resolve("framegif/12"));
            Path gif=dir.resolve("中文 视频-表情.gif");
            byte[] original=Files.readAllBytes(Paths.get("branding/quality-v18.gif"));
            Files.write(gif,original);
            File valid=GifFileValidation.validate(cache,gif.toString());
            if(!Arrays.equals(original,Files.readAllBytes(valid.toPath())))throw new AssertionError("Changed GIF bytes");
            reject(cache,dir.resolve("missing.gif").toFile());
            Path outside=temp.resolve("outside.gif");Files.write(outside,original);reject(cache,outside.toFile());
            Path sibling=Files.createDirectories(temp.resolve("framegif-other")).resolve("sample.gif");Files.write(sibling,original);reject(cache,sibling.toFile());
            Path disguised=dir.resolve("image.gif");Files.write(disguised,new byte[64]);reject(cache,disguised.toFile());
            Path wrong=dir.resolve("image.png");Files.write(wrong,original);reject(cache,wrong.toFile());
            Path large=dir.resolve("large.gif");
            Files.write(large,original);
            try(RandomAccessFile out=new RandomAccessFile(large.toFile(),"rw")){out.setLength(11L*1048576);}
            if(!GifFileValidation.validate(cache,large.toString()).equals(large.toFile()))throw new AssertionError("Files above old 10 MB limit must be shareable");
            Path huge=dir.resolve("huge.gif");try(RandomAccessFile out=new RandomAccessFile(huge.toFile(),"rw")){out.write(original,0,6);out.setLength(GifExportBudget.MAX_BYTES+1);}if(!GifFileValidation.validate(cache,huge.toString()).equals(huge.toFile()))throw new AssertionError("Clear results above 50 MB must remain shareable");
            reject(cache,dir.resolve("../../outside.gif").toFile());
            System.out.println("Original GIF bytes, Unicode filename, cache confinement, header, extension and large-file acceptance passed");
        } finally {
            try(java.util.stream.Stream<Path> paths=Files.walk(temp)) {
                for(Path path:(Iterable<Path>)paths.sorted(Comparator.reverseOrder())::iterator)Files.delete(path);
            }
        }
    }
}
