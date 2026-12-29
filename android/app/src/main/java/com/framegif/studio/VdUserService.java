package com.framegif.studio;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.PixelFormat;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.hardware.display.VirtualDisplayConfig;
import android.media.Image;
import android.media.ImageReader;
import android.os.Build;
import android.os.RemoteException;
import android.os.SystemClock;
import android.util.Log;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.lang.reflect.Method;
import java.nio.ByteBuffer;
import java.util.concurrent.TimeUnit;

/**
 * Shizuku UserService (runs as shell uid 2000): owns a private virtual display,
 * grabs frames from its own ImageReader surface and injects input via `input -d <id>`.
 * Verified on-device: the main display is never touched; accessibility cannot see
 * windows on this display, so the caller must work from screenshots only.
 */
public class VdUserService extends IVdService.Stub {
    private static final String TAG = "VdAgent";

    private Context context;
    private ImageReader imageReader;
    private VirtualDisplay virtualDisplay;
    private int displayId = -1;
    private int width;
    private int height;
    private volatile byte[] lastJpeg = null;

    public VdUserService() {
        Log.i(TAG, "VdUserService() ctor uid=" + android.os.Process.myUid());
    }

    public VdUserService(Context context) {
        this.context = context;
        Log.i(TAG, "VdUserService(Context) ctor uid=" + android.os.Process.myUid());
    }

    private Context ctx() {
        if (context == null) {
            context = systemContext();
        }
        return context;
    }

    private static Context systemContext() {
        try {
            Class<?> at = Class.forName("android.app.ActivityThread");
            Method systemMain = at.getDeclaredMethod("systemMain");
            Object thread = systemMain.invoke(null);
            Method getSystemContext = at.getDeclaredMethod("getSystemContext");
            return (Context) getSystemContext.invoke(thread);
        } catch (Throwable t) {
            Log.e(TAG, "systemContext failed", t);
            return null;
        }
    }

    @Override
    public int createDisplay(int w, int h, int dpi) throws RemoteException {
        releaseLocked();
        Context c = ctx();
        if (c == null) return -1;
        // DisplayManagerGlobal checks the context package name against the caller uid:
        // as shell (2000) we must use the com.android.shell package context, otherwise
        // createVirtualDisplay throws "SecurityException: packageName must match the owner uid".
        Context dmCtx = c;
        try {
            Context shellCtx = c.createPackageContext("com.android.shell", Context.CONTEXT_IGNORE_SECURITY);
            if (shellCtx != null) dmCtx = shellCtx;
        } catch (Throwable t) {
            Log.w(TAG, "shell pkg context failed: " + t);
        }
        DisplayManager dm = (DisplayManager) dmCtx.getSystemService(Context.DISPLAY_SERVICE);
        if (dm == null) return -1;
        imageReader = ImageReader.newInstance(w, h, PixelFormat.RGBA_8888, 4);
        // 实测小米/三星 Android 17 上 flags=0 可在 700~1000ms 内稳定出帧；
        // 传 SECURE/OWN_CONTENT_ONLY/PUBLIC 反而会被部分厂商 SurfaceFlinger 静默拦截导致 ImageReader 零帧超时！
        if (Build.VERSION.SDK_INT >= 34) {
            VirtualDisplayConfig cfg = new VirtualDisplayConfig.Builder("pocket-vd", w, h, dpi)
                    .setSurface(imageReader.getSurface())
                    .setFlags(0)
                    .build();
            virtualDisplay = dm.createVirtualDisplay(cfg);
        } else {
            virtualDisplay = dm.createVirtualDisplay("pocket-vd", w, h, dpi,
                    imageReader.getSurface(), 0);
        }
        if (virtualDisplay == null) return -1;
        width = w;
        height = h;
        displayId = virtualDisplay.getDisplay().getDisplayId();
        lastJpeg = null;
        Log.i(TAG, "createDisplay " + w + "x" + h + "@" + dpi + " -> displayId=" + displayId);
        return displayId;
    }

    @Override
    public byte[] screenshotJpeg(int quality) throws RemoteException {
        ImageReader r = imageReader;
        if (r == null || width <= 0 || height <= 0) return null;
        int q = quality < 10 ? 60 : quality;
        Image img = null;
        try {
            long waitMs = lastJpeg == null ? 2400 : 900;
            long deadline = SystemClock.uptimeMillis() + waitMs;
            while (SystemClock.uptimeMillis() < deadline) {
                img = r.acquireLatestImage();
                if (img != null) break;
                SystemClock.sleep(60);
            }
            if (img == null) {
                // 静态页面无新帧时复用最近一帧；若首帧 ImageReader 零输出（部分厂商 ROM/SurfaceView 限制），
                // 自动降级到系统 `screencap -d <displayId> -p` 兜底，兼容全品牌机型！
                if (lastJpeg != null) return lastJpeg;
                byte[] fallback = captureViaScreencap(displayId, q);
                if (fallback != null && fallback.length > 0) {
                    lastJpeg = fallback;
                    return fallback;
                }
                return null;
            }
            int w = img.getWidth();
            int h = img.getHeight();
            Image.Plane plane = img.getPlanes()[0];
            ByteBuffer buffer = plane.getBuffer();
            int pixelStride = plane.getPixelStride();
            int rowStride = plane.getRowStride();
            int rowPadding = rowStride - pixelStride * w;
            Bitmap raw = Bitmap.createBitmap(w + rowPadding / pixelStride, h, Bitmap.Config.ARGB_8888);
            raw.copyPixelsFromBuffer(buffer);
            Bitmap out = raw;
            if (rowPadding != 0) {
                out = Bitmap.createBitmap(raw, 0, 0, w, h);
                raw.recycle();
            }
            byte[] bytes = encodeScaledJpeg(out, q);
            if (bytes != null && bytes.length > 0) lastJpeg = bytes;
            return bytes;
        } catch (Throwable t) {
            Log.w(TAG, "screenshotJpeg failed: " + t);
            return lastJpeg;
        } finally {
            if (img != null) {
                try { img.close(); } catch (Throwable ignored) { }
            }
        }
    }

    private static byte[] encodeScaledJpeg(Bitmap out, int quality) {
        if (out == null) return null;
        try {
            if (out.getWidth() > 720) {
                int nw = 720;
                int nh = Math.round(out.getHeight() * 720f / out.getWidth());
                Bitmap scaled = Bitmap.createScaledBitmap(out, nw, nh, true);
                if (scaled != out) out.recycle();
                out = scaled;
            }
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            out.compress(Bitmap.CompressFormat.JPEG, quality, bos);
            return bos.toByteArray();
        } finally {
            try { out.recycle(); } catch (Throwable ignored) {}
        }
    }

    /** 全机型兜底截屏：当厂商 ROM 限制 ImageReader 出帧时，以 shell uid 直接调用 screencap -d <id> -p 抓虚拟屏帧。 */
    private byte[] captureViaScreencap(int dId, int quality) {
        if (dId < 0) return null;
        Process p = null;
        try {
            p = Runtime.getRuntime().exec(new String[]{"screencap", "-d", String.valueOf(dId), "-p"});
            final Process proc = p;
            ByteArrayOutputStream png = new ByteArrayOutputStream(65536);
            Thread reader = new Thread(() -> pipe(proc.getInputStream(), png));
            reader.start();
            boolean finished = p.waitFor(5, TimeUnit.SECONDS);
            if (!finished) {
                p.destroy();
                return null;
            }
            reader.join(1500);
            byte[] rawPng = png.toByteArray();
            if (rawPng.length < 128) return null;
            Bitmap bmp = BitmapFactory.decodeByteArray(rawPng, 0, rawPng.length);
            if (bmp == null) return null;
            Log.i(TAG, "captureViaScreencap fallback OK display=" + dId + " png=" + rawPng.length);
            return encodeScaledJpeg(bmp, quality);
        } catch (Throwable t) {
            Log.w(TAG, "captureViaScreencap failed: " + t.getMessage());
            return null;
        } finally {
            if (p != null) {
                try { p.destroy(); } catch (Throwable ignored) {}
            }
        }
    }

    @Override
    public String exec(String cmd) throws RemoteException {
        try {
            Process p = Runtime.getRuntime().exec(new String[]{"sh", "-c", cmd});
            final ByteArrayOutputStream out = new ByteArrayOutputStream();
            final ByteArrayOutputStream err = new ByteArrayOutputStream();
            Thread t1 = new Thread(() -> pipe(p.getInputStream(), out));
            Thread t2 = new Thread(() -> pipe(p.getErrorStream(), err));
            t1.start();
            t2.start();
            boolean done = p.waitFor(25, TimeUnit.SECONDS);
            if (!done) {
                p.destroy();
                return "ERR timeout";
            }
            t1.join(2000);
            t2.join(2000);
            String s = "exit=" + p.exitValue() + "\n" + out.toString("UTF-8");
            if (err.size() > 0) s += "\n[stderr] " + err.toString("UTF-8");
            return s.trim();
        } catch (Throwable t) {
            return "ERR " + Log.getStackTraceString(t);
        }
    }

    private static void pipe(InputStream is, ByteArrayOutputStream out) {
        try {
            byte[] buf = new byte[4096];
            int n;
            while ((n = is.read(buf)) > 0) out.write(buf, 0, n);
        } catch (Throwable ignored) { }
    }

    @Override
    public void releaseDisplay() throws RemoteException {
        releaseLocked();
    }

    private void releaseLocked() {
        try { if (virtualDisplay != null) virtualDisplay.release(); } catch (Throwable ignored) { }
        try { if (imageReader != null) imageReader.close(); } catch (Throwable ignored) { }
        virtualDisplay = null;
        imageReader = null;
        displayId = -1;
        lastJpeg = null;
    }

    @Override
    public void destroy() throws RemoteException {
        releaseLocked();
        System.exit(0);
    }
}
