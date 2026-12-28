package com.framegif.studio;

/** Keeps file-size retries from silently producing thumbnail-sized output. */
final class GifQuality {
    static double minimumScale(int width,int height,double maxScale) {
        return Math.min(maxScale,Math.min(1,320d/Math.max(width,height)));
    }

    static double initialScale(int width,int height,double maxScale,double estimatedScale) {
        double detailScale=Math.min(1,480d/Math.max(width,height));
        return Math.min(maxScale,Math.max(detailScale,estimatedScale));
    }

    static final class Retry {
        final double scale;
        final int count;
        Retry(double scale,int count) { this.scale=scale;this.count=count; }
    }

    static Retry retry(double scale,int count,double floor,int minimumCount,long limit,double estimate) {
        double fit=scale*Math.sqrt(limit/estimate)*.98;
        if(fit>=floor) return new Retry(Math.max(floor,Math.min(scale*.96,fit)),count);
        if(scale<=floor+1e-9 && count<=minimumCount) return null;
        double bytesAtFloor=estimate*Math.pow(floor/scale,2);
        int frames=(int)Math.floor(count*limit/bytesAtFloor*.96);
        return new Retry(floor,Math.max(minimumCount,Math.min(count,frames)));
    }
}
