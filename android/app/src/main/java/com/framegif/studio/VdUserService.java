package com.framegif.studio;

import android.content.Context;
import android.graphics.Bitmap;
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
        // 优先申请 PUBLIC | OWN_CONTENT_ONLY | SECURE | SUPPORTS_TOUCH(64) | TRUSTED(1024)，
        // 让微信子页/输入法/受保护窗口尽量能在虚拟屏内正常渲染而不黑屏；权限不足时自动逐级降级到 flags=0 兜底。
        final int F_PUB = DisplayManager.VIRTUAL_DISPLAY_FLAG_PUBLIC;
        final int F_OWN = DisplayManager.VIRTUAL_DISPLAY_FLAG_OWN_CONTENT_ONLY;
        final int F_SEC = DisplayManager.VIRTUAL_DISPLAY_FLAG_SECURE;
        final int[] flagCandidates = new int[] {
                F_PUB | F_OWN | F_SEC | 64 | 1024,
                F_PUB | F_OWN | F_SEC | 64,
                F_PUB | F_OWN | F_SEC,
                F_PUB | F_OWN,
                0
        };
        int usedFlags = -1;
        for (int f : flagCandidates) {
            try {
                if (Build.VERSION.SDK_INT >= 34) {
                    VirtualDisplayConfig cfg = new VirtualDisplayConfig.Builder("pocket-vd", w, h, dpi)
                            .setSurface(imageReader.getSurface())
                            .setFlags(f)
                            .build();
                    virtualDisplay = dm.createVirtualDisplay(cfg);
                } else {
                    virtualDisplay = dm.createVirtualDisplay("pocket-vd", w, h, dpi,
                            imageReader.getSurface(), f);
                }
                if (virtualDisplay != null) {
                    usedFlags = f;
                    break;
                }
            } catch (Throwable t) {
                Log.w(TAG, "createDisplay flags=" + f + " rejected: " + t.getMessage());
                virtualDisplay = null;
            }
        }
        if (virtualDisplay == null) return -1;
        width = w;
        height = h;
        displayId = virtualDisplay.getDisplay().getDisplayId();
        Log.i(TAG, "createDisplay " + w + "x" + h + "@" + dpi + " flags=" + usedFlags + " -> displayId=" + displayId);
        return displayId;
    }

    @Override
    public byte[] screenshotJpeg(int quality) throws RemoteException {
        ImageReader r = imageReader;
        if (r == null || width <= 0 || height <= 0) return null;
        Image img = null;
        try {
            long deadline = SystemClock.uptimeMillis() + 4000;
            while (SystemClock.uptimeMillis() < deadline) {
                img = r.acquireLatestImage();
                if (img != null) break;
                SystemClock.sleep(60);
            }
            if (img == null) return null;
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
            // Downscale to 720 wide for faster upload; aspect ratio stays 1080x2340 -> 720x1560,
            // so 0~1000 normalized coordinates are unchanged.
            if (out.getWidth() > 720) {
                int nw = 720;
                int nh = Math.round(out.getHeight() * 720f / out.getWidth());
                Bitmap scaled = Bitmap.createScaledBitmap(out, nw, nh, true);
                if (scaled != out) out.recycle();
                out = scaled;
            }
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            out.compress(Bitmap.CompressFormat.JPEG, quality < 10 ? 60 : quality, bos);
            out.recycle();
            return bos.toByteArray();
        } catch (Throwable t) {
            Log.w(TAG, "screenshotJpeg failed: " + t);
            return null;
        } finally {
            if (img != null) {
                try { img.close(); } catch (Throwable ignored) { }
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
    }

    @Override
    public void destroy() throws RemoteException {
        releaseLocked();
        System.exit(0);
    }
}
