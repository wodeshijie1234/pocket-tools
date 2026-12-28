package com.framegif.studio;
import java.io.*;
import java.lang.reflect.*;
import java.util.*;

public class SmartBudgetChecks {
    static void check(boolean ok,String message) {if(!ok)throw new AssertionError(message);}
    public static void main(String[] args)throws Exception {
        for(double[] row:new double[][]{{0,20},{Double.NaN,20},{23.976,24},{29.97,30},{60,30},{120,30},{25,25},{8,8}})
            check(GifExportBudget.frameRate(row[0])==(int)row[1],"Incorrect source-aware frame rate");
        long previous=0;
        for(int i=0;i<=10000;i++) {
            long next=GifExportBudget.recommend(i*16384d);
            check(next>=2*GifExportBudget.MB && next<=GifExportBudget.MAX_BYTES,"Out of bounds");
            check(next>=previous && next%GifExportBudget.MB==0,"Budget ordering");previous=next;
        }
        for(double value:new double[]{Double.NaN,Double.POSITIVE_INFINITY,-1})
            check(GifExportBudget.recommend(value)==GifExportBudget.MAX_BYTES,"Invalid estimate");
        check(GifExportBudget.grow(10*GifExportBudget.MB,10)==10*GifExportBudget.MB,"Budget shrank");
        Class<?> type=Class.forName("com.framegif.studio.VideoToGif$Attempt");
        Constructor<?> ctor=type.getDeclaredConstructors()[0];ctor.setAccessible(true);
        Method frame=type.getDeclaredMethod("frame",int[].class);frame.setAccessible(true);
        Method finish=type.getDeclaredMethod("finish");finish.setAccessible(true);
        Method close=type.getDeclaredMethod("close");close.setAccessible(true);
        Field limit=type.getDeclaredField("limit");limit.setAccessible(true);
        File output=new File("branding/smart-budget-v113.gif");
        Object writer=ctor.newInstance(output,320,240,40,200,512L,true);
        Random random=new Random(113);
        try {
            for(int i=0;i<40;i++) {
                int[] pixels=new int[320*240];
                for(int n=0;n<pixels.length;n++) pixels[n]=0xff000000|random.nextInt(0xffffff);
                frame.invoke(writer,(Object)pixels);
            }
            finish.invoke(writer);
            check(limit.getLong(writer)>2*GifExportBudget.MB,"Underestimated budget did not grow");
        } finally {close.invoke(writer);}
        check(output.length()>2*GifExportBudget.MB,"Fixture did not exercise growth");
        check(output.length()<=GifExportBudget.MAX_BYTES,"Limit exceeded");
        System.out.println("Smart budget ordering, bounds, growth and unchanged 320x240 / 40-frame production encoding passed");
    }
}
