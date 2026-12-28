package com.framegif.studio;

final class AdaptiveBudget {
    static long estimate(int width,int height,int side,long heapLimit) {
        long source=Math.max(1L,width)*Math.max(1L,height);
        long output=side>0 ? (long)side*side : source;
        output=Math.min(output,Math.min(8400000,heapLimit/50));
        return 24L*1048576 + source*6 + output*36;
    }
    static boolean admit(int active,long reserved,long next,long heapFree,long available,boolean lowMemory,int cores) {
        if(active==0) return true;
        return active<2 && cores>=4 && !lowMemory && reserved+next<heapFree*.8 && next<available*.3;
    }
}
