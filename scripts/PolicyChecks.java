package com.framegif.studio;

import java.awt.*;
import java.awt.image.BufferedImage;
import java.io.*;
import java.nio.file.*;
import java.util.*;
import javax.imageio.ImageIO;
import java.lang.reflect.*;

public final class PolicyChecks {
    static final Path ROOT=Path.of("branding/policy-v115");
    static void check(boolean value,String why) {if(!value)throw new AssertionError(why);}
    static BufferedImage image(int w,int h,int kind) throws Exception {
        BufferedImage a=new BufferedImage(w,h,BufferedImage.TYPE_INT_RGB);
        if(kind==4) {
            Random random=new Random(115);int[] p=new int[w*h];for(int i=0;i<p.length;i++)p[i]=random.nextInt(0x1000000);a.setRGB(0,0,w,h,p,0,w);
        } else {
            Graphics2D g=a.createGraphics();
            BufferedImage photo=ImageIO.read(new File(kind==1?"branding/one-piece.png":"branding/dusk-sample.jpg"));
            g.drawImage(photo,0,0,w,h,null);
            if(kind==2) {g.setColor(new Color(0,0,0,215));g.fillRect(0,0,w,h);}
            g.setFont(new Font("SansSerif",Font.BOLD,w/18));g.setColor(Color.WHITE);
            g.drawString("FRAME 115",w/15,h/3);g.drawString("0123456789",w/15,h*2/3);g.dispose();
        }
        return a;
    }
    static int[] render(BufferedImage src,int w,int h,int frame,boolean still) {
        BufferedImage a=new BufferedImage(w,h,BufferedImage.TYPE_INT_RGB);Graphics2D g=a.createGraphics();
        g.setRenderingHint(RenderingHints.KEY_INTERPOLATION,RenderingHints.VALUE_INTERPOLATION_BILINEAR);
        int shift=still?0:(frame*9)%src.getWidth();
        g.scale(w/(double)src.getWidth(),h/(double)src.getHeight());
        g.drawImage(src,-shift,0,null);g.drawImage(src,src.getWidth()-shift,0,null);g.dispose();
        return a.getRGB(0,0,w,h,null,0,w);
    }
    static void save(int[] p,int w,int h,Path path)throws Exception {BufferedImage a=new BufferedImage(w,h,BufferedImage.TYPE_INT_RGB);a.setRGB(0,0,w,h,p,0,w);ImageIO.write(a,"png",path.toFile());}
    public static void main(String[] args)throws Exception {
        Files.createDirectories(ROOT);
        for(double[] values:new double[][]{{.001,15},{.02,20},{.07,24},{.2,30}}) {
            GifAnalysis a=new GifAnalysis(values[0],.1,1000,1000);
            check(a.rate(30)==values[1],"Motion rate policy");check(a.rate(8)==8,"Low-rate source upsampled");
        }
        ArrayList<String> records=new ArrayList<>();
        for(int kind=0;kind<5;kind++) {
            String name=new String[]{"text-still","animation","low-light","fast-motion","complex-20s"}[kind];
            int seconds=kind==4?20:kind==1?12:6,w=kind==4?1080:1920,h=1080;
            BufferedImage src=image(w,h,kind);
            int pw=720,ph=(int)Math.round(h*720d/w);int[][] samples=new int[9][];
            for(int group=0;group<3;group++) for(int n=0;n<3;n++) samples[group*3+n]=render(src,pw,ph,(group*60+n)*(kind==3?12:1),kind==0);
            GifAnalysis a=GifAnalysis.inspect(samples,pw,ph);
            int fps=a.rate(30),count=fps*seconds,minimum=a.minimumRate(30)*seconds;
            if(kind==3) check(fps>=24,"Fast movement needs enough frames");
            double estimate=a.estimate(count)*Math.pow(w/(double)pw,2);
            GifSmartPlan plan=GifSmartPlan.choose(w,h,count,minimum,estimate,8400000,a.detail);
            int ow=plan.width(w),oh=plan.height(h);
            check(Math.max(ow,oh)>=480&&Math.max(ow,oh)<=720,"Geometry floor/ceiling");
            check(plan.count>=minimum,"Motion-quality floor");
            check(Math.abs(ow/(double)oh-w/(double)h)<2d/oh,"Aspect ratio changed");
            if(kind==0) check(Math.max(ow,oh)==720,"Static detailed image unnecessarily reduced");
            File file=ROOT.resolve(name+".gif").toFile();
            Class<?> type=Class.forName("com.framegif.studio.VideoToGif$Attempt");
            Constructor<?> constructor=type.getDeclaredConstructors()[0];constructor.setAccessible(true);
            Method frame=type.getDeclaredMethod("frame",int[].class),finish=type.getDeclaredMethod("finish"),close=type.getDeclaredMethod("close");
            frame.setAccessible(true);finish.setAccessible(true);close.setAccessible(true);
            Object writer=constructor.newInstance(file,ow,oh,plan.count,seconds*100,Long.MAX_VALUE,false);
            try {
                for(int i=0;i<plan.count;i++) {
                    int[] pixels=render(src,ow,oh,i*(kind==3?12:1),kind==0);
                    if(i==0||i==plan.count/2||i==plan.count-1)save(pixels,ow,oh,ROOT.resolve(name+"-"+i+".png"));
                    frame.invoke(writer,(Object)pixels);
                }
                finish.invoke(writer);
            } finally {close.invoke(writer);}
            if(kind==4)check(file.length()>50*GifExportBudget.MB,"Large clear fixture must cross the previous 50 MB limit");
            records.add(String.format(Locale.ROOT,"{\"name\":\"%s\",\"width\":%d,\"height\":%d,\"frames\":%d,\"seconds\":%d,\"bytes\":%d,\"motion\":%.5f}",name,ow,oh,plan.count,seconds,file.length(),a.motion));
            System.out.println(records.get(records.size()-1));
        }
        GifSmartPlan floor=new GifSmartPlan(480d/1920,90);
        check(floor.adjust(1920,1080,90,500*1048576d)==null,"Quality floor should retain the larger clear file");
        check(new GifSmartPlan(1,90).adjust(320,240,90,500*1048576d)==null,"Small source should not shrink");
        Files.writeString(ROOT.resolve("results.json"),"["+String.join(",",records)+"]");
        System.out.println("Motion-aware rates, sampled delta encoding, aspect ratio and clear large-output policy passed");
    }
}
