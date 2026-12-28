package com.framegif.studio;

/** A growing GIF byte allowance which never changes output geometry or timing. */
final class GifExportBudget {
    static final long MB = 1048576L;
    static final long MAX_BYTES = 50 * MB;
    static final long WECHAT_BYTES = 10 * MB;
    static final long TARGET_BYTES = 9500 * 1024L;
    static int frameRate(double sourceRate) {
        if(!Double.isFinite(sourceRate) || sourceRate<=0) return 20;
        return Math.max(1,(int)Math.round(Math.min(30,sourceRate)));
    }
    static long recommend(double estimate) {
        if (!Double.isFinite(estimate) || estimate < 0) return MAX_BYTES;
        return (long)Math.min(MAX_BYTES, Math.max(2 * MB, Math.ceil(estimate * 1.20 / MB) * MB));
    }
    static long grow(long current, double measuredEstimate) {
        return Math.min(MAX_BYTES, Math.max(current, recommend(measuredEstimate)));
    }
}
