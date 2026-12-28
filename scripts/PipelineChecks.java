package com.framegif.studio;

import java.io.*;
import java.lang.reflect.*;
import java.util.*;
import java.util.concurrent.CancellationException;

/** Exercises the production grouping and byte-limit writer without Android runtime calls. */
public final class PipelineChecks {
    static Object make(Class<?> type,Object... args) throws Exception {
        Constructor<?> constructor=type.getDeclaredConstructors()[0];constructor.setAccessible(true);
        return constructor.newInstance(args);
    }
    static Method method(Class<?> type,String name,Class<?>... parameters) throws Exception {
        Method m=type.getDeclaredMethod(name,parameters);m.setAccessible(true);return m;
    }
    static void require(boolean value,String message) { if(!value) throw new AssertionError(message); }
    public static void main(String[] args) throws Exception {
        Class<?> attempt=Class.forName("com.framegif.studio.VideoToGif$Attempt");
        Class<?> progress=Class.forName("com.framegif.studio.VideoToGif$Progress");
        Class<?> group=Class.forName("com.framegif.studio.VideoToGif$GroupWriter");
        Method accept=method(group,"accept",int.class,int[].class);
        Method close=method(attempt,"close"),finish=method(attempt,"finish");
        Method write=method(attempt,"frame",int[].class);
        Object listener=Proxy.newProxyInstance(progress.getClassLoader(),new Class<?>[]{progress},(p,m,a)->null);
        for(int fps:new int[]{10,20,23,30}) {
            int samples=fps*3,count=Math.min(fps,50)*3;
            File file=new File("branding/pipeline-"+fps+".gif");
            Object output=make(attempt,file,64,48,count,300,1048576L,false);
            try {
                Object writer=make(group,output,samples,64,48,listener,"test");
                for(int i=0;i<samples;i++) {
                    int[] pixels=new int[64*48];
                    Arrays.fill(pixels,0xff000000|((i*5)&255)<<16|((i*3)&255)<<8|(i&255));
                    pixels[i%pixels.length]=0xffffffff;
                    accept.invoke(writer,i,pixels);
                }
                finish.invoke(output);
                Field emitted=attempt.getDeclaredField("emitted");emitted.setAccessible(true);
                require(emitted.getInt(output)==count,"Incorrect output frame grouping");
            } finally { close.invoke(output); }
            require(file.length()<1048576,"Byte limit violated");
        }
        Object output=make(attempt,new File("branding/pipeline-overflow.gif"),64,48,90,300,512L,false);
        try {
            int[] pixels=new int[64*48];new Random(1).ints(pixels.length).toArray();
            Random random=new Random(1);for(int i=0;i<pixels.length;i++) pixels[i]=random.nextInt();
            try { write.invoke(output,(Object)pixels);throw new AssertionError("Budget did not stop before flush"); }
            catch(InvocationTargetException e) { require(e.getCause().getClass().getSimpleName().equals("BudgetExceeded"),"Wrong overflow"); }
        } finally { close.invoke(output); }
        Object cancel=Proxy.newProxyInstance(progress.getClassLoader(),new Class<?>[]{progress},(p,m,a)->{throw new CancellationException();});
        output=make(attempt,new File("branding/pipeline-cancel.gif"),64,48,30,100,1048576L,false);
        try {
            Object writer=make(group,output,30,64,48,cancel,"test");
            try { accept.invoke(writer,0,new int[64*48]);throw new AssertionError("Cancellation ignored"); }
            catch(InvocationTargetException e) { require(e.getCause() instanceof CancellationException,"Wrong cancellation"); }
        } finally { close.invoke(output); }
        System.out.println("Production frame grouping at 10/20/23/30 fps, buffered byte limit and cancellation passed");
    }
}
