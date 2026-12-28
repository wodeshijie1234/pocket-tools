package com.framegif.studio;

/** Normalized coordinates in the upright source image. */
final class CropWindow {
    final double x,y,width,height;
    CropWindow(double x,double y,double width,double height) {
        this.x=clamp(x,0,.95); this.y=clamp(y,0,.95);
        this.width=clamp(width,.05,1-this.x); this.height=clamp(height,.05,1-this.y);
    }
    private static double clamp(double n,double lo,double hi) {
        return Double.isFinite(n) ? Math.max(lo,Math.min(hi,n)) : lo;
    }
    static final CropWindow FULL=new CropWindow(0,0,1,1);
}
