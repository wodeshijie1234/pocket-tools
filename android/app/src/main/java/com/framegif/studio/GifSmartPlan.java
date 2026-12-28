package com.framegif.studio;

/** A soft sharing target with a resolution and motion-quality floor. */
final class GifSmartPlan {
    final double scale;
    final int count;
    GifSmartPlan(double scale,int count) {this.scale=scale;this.count=count;}
    static GifSmartPlan initial(int width,int height,int count,double estimate,long maxPixels) {
        return choose(width,height,count,0,estimate,maxPixels,.08);
    }
    static GifSmartPlan choose(int width,int height,int count,int minimumCount,double estimate,long maxPixels,double detail) {
        int edge=Math.max(width,height);
        boolean inexpensive=estimate*Math.pow(Math.min(1,720d/edge),2)<5*GifExportBudget.MB;
        double scale=Math.min(1,Math.min((detail>.065||inexpensive?720d:640d)/edge,Math.sqrt(maxPixels/(double)((long)width*height))));
        GifSmartPlan plan=new GifSmartPlan(scale,count);
        GifSmartPlan reduced=plan.adjust(width,height,minimumCount,estimate*scale*scale);
        return reduced==null?plan:reduced;
    }
    GifSmartPlan adjust(int width,int height,int minimumCount,double estimate) {
        if(!Double.isFinite(estimate)||estimate<=GifExportBudget.TARGET_BYTES) return null;
        int minimum=Math.min(count,minimumCount<=0?count:minimumCount);
        int nextCount=Math.max(minimum,(int)Math.floor(count*GifExportBudget.TARGET_BYTES/estimate));
        double floor=Math.min(scale,Math.min(1,480d/Math.max(width,height)));
        double fit=scale*Math.sqrt(GifExportBudget.TARGET_BYTES/(estimate*nextCount/count));
        double nextScale=Math.max(floor,Math.min(scale,fit));
        if(nextCount==count&&nextScale>=scale-1e-6) return null;
        return new GifSmartPlan(nextScale,nextCount);
    }
    int width(int requested) {return Math.max(1,(int)Math.round(requested*scale));}
    int height(int requested) {return Math.max(1,(int)Math.round(requested*scale));}
}
