package com.framegif.studio;

import java.awt.*;
import java.awt.image.BufferedImage;
import java.io.*;
import java.util.*;
import javax.imageio.ImageIO;

public final class QualityChecks {
    static void check(boolean value,String message) { if(!value) throw new AssertionError(message); }
    static void decisions() {
        Random random=new Random(32);
        for(int i=0;i<10000;i++) {
            int width=80+random.nextInt(4000),height=80+random.nextInt(4000);
            double floor=GifQuality.minimumScale(width,height,1);
            double scale=GifQuality.initialScale(width,height,1,random.nextDouble());
            check(scale>=floor && scale<=1,"Initial detail floor");
            int count=120;
            for(int step=0;step<12;step++) {
                GifQuality.Retry next=GifQuality.retry(scale,count,floor,60,1048576,1048577+random.nextInt(12000000));
                if(next==null) { check(scale<=floor+1e-9 && count==60,"Premature refusal");break; }
                check(next.scale>=floor && next.scale<=scale,"Resolution floor violated");
                check(next.count>=60 && next.count<=count,"Timing floor violated");
                check(next.scale<scale || next.count<count,"Retry did not advance");
                scale=next.scale;count=next.count;
            }
        }
        check(GifQuality.minimumScale(240,240,1)==1,"Explicit 240 px must not be enlarged or reduced");
        check(GifQuality.initialScale(1920,1080,1,.04)==.25,"Probe must not force tiny cached frames");
        check(GifQuality.retry(1,60,1,60,1000,100000)==null,"Impossible budget must stop instead of making a thumbnail");
    }
    static void writeSample() throws Exception {
        BufferedImage source=ImageIO.read(new File("branding/one-piece.png"));
        int width=source.getWidth(),height=source.getHeight(),count=120,ticks=600;
        long limit=5L*1048576;
        double scale=GifQuality.initialScale(width,height,1,.05);
        double floor=GifQuality.minimumScale(width,height,1);
        for(int attempt=0;attempt<10;attempt++) {
            int w=(int)Math.round(width*scale),h=(int)Math.round(height*scale);
            ByteArrayOutputStream bytes=new ByteArrayOutputStream();
            GifWriter writer=new GifWriter(bytes,w,h);
            boolean success=true;
            BufferedImage image=new BufferedImage(w,h,BufferedImage.TYPE_INT_RGB);
            Graphics2D g=image.createGraphics();
            g.setRenderingHint(RenderingHints.KEY_INTERPOLATION,RenderingHints.VALUE_INTERPOLATION_BICUBIC);
            for(int i=0;i<count;i++) {
                g.drawImage(source,0,0,w,h,null);
                g.setColor(new Color(255,178,122));g.fillOval(w/4+i%(Math.max(1,w/2)),h/2,Math.max(3,w/16),Math.max(3,w/16));
                if(i==0 || i==1 || i==59 || i==119) ImageIO.write(image,"png",new File("branding/quality-reference-"+i+".png"));
                writer.frame(image.getRGB(0,0,w,h,null,0,w),Math.round((i+1)*ticks/(float)count)-Math.round(i*ticks/(float)count));
                if(bytes.size()+1>limit) {
                    GifQuality.Retry next=GifQuality.retry(scale,count,floor,60,limit,bytes.size()*(double)count/(i+1));
                    check(next!=null,"Normal 5 MB example should fit");scale=next.scale;count=next.count;success=false;break;
                }
            }
            g.dispose();
            if(success) {
                writer.finish();
                try(OutputStream out=new FileOutputStream("branding/quality-v18.gif")) { bytes.writeTo(out); }
                check(Math.max(w,h)>=320,"Example shrunk below detail floor");
                check(bytes.size()<=limit,"Budget exceeded");
                System.out.println("Quality sample "+w+"x"+h+", "+count+" frames, "+bytes.size()+" bytes");
                return;
            }
        }
        throw new AssertionError("No valid output");
    }
    public static void main(String[] args) throws Exception {
        decisions();writeSample();
        System.out.println("10,000 randomized quality, dimensions, frame-rate and impossible-budget checks passed");
    }
}
