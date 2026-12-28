package com.framegif.studio;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

@CapacitorPlugin(name = "OtaUpdater")
public class OtaUpdaterPlugin extends Plugin {
    private static final ExecutorService IO = Executors.newSingleThreadExecutor();
    private final AtomicBoolean busy = new AtomicBoolean(false);
    private final AtomicBoolean cancelled = new AtomicBoolean(false);
    private volatile HttpURLConnection activeConn = null;

    private File otaApkFile(Context ctx) {
        File dir = new File(ctx.getCacheDir(), "ota");
        if (!dir.exists()) dir.mkdirs();
        return new File(dir, "pocket-update.apk");
    }

    private boolean canInstall(Context ctx) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return true;
        try {
            return ctx.getPackageManager().canRequestPackageInstalls();
        } catch (Throwable t) {
            return false;
        }
    }

    @PluginMethod
    public void getAppVersion(PluginCall call) {
        try {
            Context ctx = getContext();
            PackageInfo info = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0);
            long code = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                    ? info.getLongVersionCode()
                    : info.versionCode;
            JSObject ret = new JSObject();
            ret.put("versionCode", code);
            ret.put("versionName", info.versionName == null ? "" : info.versionName);
            ret.put("packageName", ctx.getPackageName());
            ret.put("canInstall", canInstall(ctx));
            call.resolve(ret);
        } catch (Throwable t) {
            call.reject("读取版本信息失败: " + t.getMessage());
        }
    }

    @PluginMethod
    public void canRequestInstall(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("granted", canInstall(getContext()));
        call.resolve(ret);
    }

    @PluginMethod
    public void openInstallPermission(PluginCall call) {
        try {
            Context ctx = getContext();
            Intent intent = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + ctx.getPackageName()));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(intent);
            JSObject ret = new JSObject();
            ret.put("ok", true);
            call.resolve(ret);
        } catch (Throwable t) {
            call.reject("无法打开安装未知应用权限页: " + t.getMessage());
        }
    }

    @PluginMethod
    public void installCachedApk(PluginCall call) {
        Context ctx = getContext();
        File apk = otaApkFile(ctx);
        if (!apk.exists() || apk.length() < 1024) {
            call.reject("未找到已下载的安装包，请重新下载");
            return;
        }
        if (!canInstall(ctx)) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("needsPermission", true);
            call.resolve(ret);
            return;
        }
        try {
            launchInstaller(ctx, apk);
            JSObject ret = new JSObject();
            ret.put("ok", true);
            call.resolve(ret);
        } catch (Throwable t) {
            call.reject("调起系统安装器失败: " + t.getMessage());
        }
    }

    @PluginMethod
    public void cancelDownload(PluginCall call) {
        cancelled.set(true);
        HttpURLConnection c = activeConn;
        if (c != null) {
            try { c.disconnect(); } catch (Throwable ignored) {}
        }
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void downloadAndInstall(PluginCall call) {
        final String apkUrl = call.getString("url", "").trim();
        final String expectedSha256 = call.getString("sha256", "").trim().toLowerCase(Locale.ROOT);
        if (apkUrl.isEmpty() || !(apkUrl.startsWith("https://") || apkUrl.startsWith("http://"))) {
            call.reject("无效的安装包下载地址");
            return;
        }
        if (!busy.compareAndSet(false, true)) {
            call.reject("正在下载更新中，请稍候");
            return;
        }
        cancelled.set(false);
        final Context ctx = getContext().getApplicationContext();
        IO.execute(() -> {
            HttpURLConnection conn = null;
            File tmp = new File(otaApkFile(ctx).getParentFile(), "pocket-update.tmp");
            File target = otaApkFile(ctx);
            try {
                emitProgress("downloading", 0, 0, 0);
                String currentUrl = apkUrl;
                for (int hops = 0; hops < 6; hops++) {
                    if (cancelled.get()) throw new RuntimeException("已取消下载");
                    URL u = new URL(currentUrl);
                    conn = (HttpURLConnection) u.openConnection();
                    activeConn = conn;
                    conn.setInstanceFollowRedirects(false);
                    conn.setConnectTimeout(12000);
                    conn.setReadTimeout(20000);
                    conn.setRequestProperty("User-Agent", "PocketTools-OTA/1.0");
                    int code = conn.getResponseCode();
                    if (code >= 300 && code < 400) {
                        String loc = conn.getHeaderField("Location");
                        conn.disconnect();
                        conn = null;
                        if (loc == null || loc.trim().isEmpty()) throw new RuntimeException("重定向地址为空");
                        currentUrl = new URL(u, loc).toString();
                        continue;
                    }
                    if (code < 200 || code >= 300) {
                        throw new RuntimeException("下载安装包失败 (HTTP " + code + ")");
                    }
                    break;
                }
                if (conn == null) throw new RuntimeException("重定向次数过多");

                long total = conn.getContentLengthLong();
                long downloaded = 0;
                long lastEmit = 0;
                MessageDigest md = MessageDigest.getInstance("SHA-256");

                if (tmp.exists()) tmp.delete();
                try (InputStream in = new BufferedInputStream(conn.getInputStream());
                     FileOutputStream out = new FileOutputStream(tmp)) {
                    byte[] buf = new byte[16384];
                    int n;
                    while ((n = in.read(buf)) != -1) {
                        if (cancelled.get()) throw new RuntimeException("已取消下载");
                        out.write(buf, 0, n);
                        md.update(buf, 0, n);
                        downloaded += n;
                        long now = System.currentTimeMillis();
                        if (now - lastEmit >= 120) {
                            lastEmit = now;
                            int pct = total > 0 ? (int) Math.min(99, (downloaded * 100L) / total) : -1;
                            emitProgress("downloading", downloaded, total, pct);
                        }
                    }
                    out.flush();
                }

                if (cancelled.get()) {
                    tmp.delete();
                    throw new RuntimeException("已取消更新");
                }
                emitProgress("verifying", downloaded, total > 0 ? total : downloaded, 100);
                String actualSha = toHex(md.digest());
                if (!expectedSha256.isEmpty() && !expectedSha256.equals(actualSha)) {
                    tmp.delete();
                    throw new RuntimeException("安装包完整性校验失败 (SHA-256 不匹配)");
                }

                // Verify APK package name matches this app
                PackageInfo archive = ctx.getPackageManager().getPackageArchiveInfo(tmp.getAbsolutePath(), 0);
                if (archive == null || archive.packageName == null) {
                    tmp.delete();
                    throw new RuntimeException("下载的文件不是有效的 Android 安装包");
                }
                if (!ctx.getPackageName().equals(archive.packageName)) {
                    tmp.delete();
                    throw new RuntimeException("安装包应用标识不匹配 (" + archive.packageName + ")");
                }

                if (target.exists()) target.delete();
                if (!tmp.renameTo(target)) {
                    throw new RuntimeException("保存安装包到缓存失败");
                }

                if (!canInstall(ctx)) {
                    JSObject ret = new JSObject();
                    ret.put("ok", true);
                    ret.put("needsPermission", true);
                    ret.put("sha256", actualSha);
                    ret.put("sizeBytes", target.length());
                    call.resolve(ret);
                    return;
                }

                if (cancelled.get()) {
                    target.delete();
                    throw new RuntimeException("已取消更新");
                }
                emitProgress("installing", downloaded, total > 0 ? total : downloaded, 100);
                launchInstaller(ctx, target);

                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("needsPermission", false);
                ret.put("sha256", actualSha);
                ret.put("sizeBytes", target.length());
                call.resolve(ret);
            } catch (Throwable t) {
                if (tmp.exists()) tmp.delete();
                call.reject(t.getMessage() == null ? "更新下载失败" : t.getMessage());
            } finally {
                activeConn = null;
                if (conn != null) conn.disconnect();
                busy.set(false);
            }
        });
    }

    private void launchInstaller(Context ctx, File apk) {
        Uri uri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", apk);
        Intent intent = new Intent(Intent.ACTION_VIEW);
        intent.setDataAndType(uri, "application/vnd.android.package-archive");
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        ctx.startActivity(intent);
    }

    private void emitProgress(String phase, long downloaded, long total, int percent) {
        JSObject data = new JSObject();
        data.put("phase", phase);
        data.put("downloadedBytes", downloaded);
        data.put("totalBytes", total);
        data.put("percent", percent);
        notifyListeners("otaProgress", data);
    }

    private static String toHex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) sb.append(String.format(Locale.ROOT, "%02x", b));
        return sb.toString();
    }
}
