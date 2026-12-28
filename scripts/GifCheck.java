package com.framegif.studio;

import java.io.*;
import java.util.*;
import java.util.concurrent.*;
import javax.imageio.ImageIO;
import java.awt.image.BufferedImage;

public class GifCheck {
    public static void main(String[] args) throws Exception {
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            List<Future<?>> tasks = new ArrayList<>();
            for (int k=0;k<4;k++) {
                final int seed=k;
                tasks.add(pool.submit(() -> { verify(seed); return null; }));
            }
            for (Future<?> task:tasks) task.get();
        } finally { pool.shutdownNow(); }
        verifyUnchangedFrames();
    }
    static void verifyUnchangedFrames() throws Exception {
        int w=64,h=48;
        int[] pixels=new int[w*h];
        try (OutputStream out=new BufferedOutputStream(new FileOutputStream("branding/gifcheck-unchanged.gif"))) {
            GifWriter writer=new GifWriter(out,w,h);
            for(int frame=0;frame<6;frame++) {
                if(frame==2) for(int y=10;y<20;y++) for(int x=12;x<24;x++) pixels[y*w+x]=0xffffff;
                if(frame==4) Arrays.fill(pixels,0);
                writer.frame(pixels,5);
            }
            writer.finish();
        }
    }
    static void verify(int seed) throws Exception {
        BufferedImage original = ImageIO.read(new File("branding/voyage-preview.png"));
        int w=original.getWidth(),h=original.getHeight();
        int[] pixels = new int[w*h];
        Random r = new Random(seed);
        try (OutputStream out=new BufferedOutputStream(new FileOutputStream("branding/gifcheck-"+seed+".gif"))) {
            GifWriter writer=new GifWriter(out,w,h);
            for (int frame=0;frame<9;frame++) {
                if (frame==0) original.getRGB(0,0,w,h,pixels,0,w);
                else if (frame==1) Arrays.fill(pixels,0xffffff);
                else if (frame==2) pixels[0]=0;
                else for(int i=0;i<pixels.length;i++) pixels[i]=r.nextInt();
                writer.frame(pixels,frame%3==1 ? 4 : 3);
            }
            writer.finish();
        }
    }
}
