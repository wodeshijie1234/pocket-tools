package com.framegif.studio;

import android.app.Activity;
import android.app.ActivityManager;
import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;
import android.view.HapticFeedbackConstants;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Locale;

@CapacitorPlugin(name="PocketSettings")
public class PocketSettingsPlugin extends Plugin {
    private MainActivity host() { return (MainActivity)getActivity(); }

    @PluginMethod public void status(PluginCall call) {
        Context context=getContext();
        PowerManager power=context.getSystemService(PowerManager.class);
        ActivityManager am=context.getSystemService(ActivityManager.class);
        JobScheduler jobs=context.getSystemService(JobScheduler.class);
        JSObject result=new JSObject()
            .put("lock",host().guard.enabled()).put("secure",host().guard.privateScreen())
            .put("batteryExempt",power.isIgnoringBatteryOptimizations(context.getPackageName()))
            .put("saver",power.isPowerSaveMode())
            .put("restricted",Build.VERSION.SDK_INT>=28 && am.isBackgroundRestricted());
        for(String kind:new String[]{"ai","http"}) {
            JobInfo job=jobs.getPendingJob(MonitorBackgroundStore.jobId(kind));
            result.put(kind,job==null ? 0 : job.getIntervalMillis()/60000);
        }
        call.resolve(result);
    }

    @PluginMethod public void privacy(PluginCall call) {
        host().runOnUiThread(() -> {
            if ("lock".equals(call.getString("key"))) host().guard.change(call.getBoolean("value",false),call);
            else if ("secure".equals(call.getString("key"))) {
                host().guard.privacy(call.getBoolean("value",false));
                call.resolve();
            } else call.reject("无效的隐私设置");
        });
    }

    @PluginMethod public void haptic(PluginCall call) {
        host().runOnUiThread(() -> {
            host().getWindow().getDecorView().performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY);
            call.resolve();
        });
    }

    private boolean startSafe(Intent intent) {
        if (intent == null) return false;
        try {
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            Activity act = getActivity();
            if (act != null && !act.isFinishing()) {
                act.startActivity(intent);
                return true;
            }
            getContext().startActivity(intent);
            return true;
        } catch (Throwable ignored) {
            return false;
        }
    }

    @PluginMethod public void open(PluginCall call) {
        Activity act = getActivity();
        if (act == null) {
            call.reject("请在手机设置中打开口袋妖怪的应用详情");
            return;
        }
        act.runOnUiThread(() -> {
            String action = call.getString("page", "");
            String pkg = getContext().getPackageName();
            String oem = ((Build.MANUFACTURER == null ? "" : Build.MANUFACTURER) + " "
                + (Build.BRAND == null ? "" : Build.BRAND)).toLowerCase(Locale.ROOT);
            Intent details = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + pkg));
            Intent settingsRoot = new Intent(Settings.ACTION_SETTINGS);
            java.util.List<Intent> chain = new java.util.ArrayList<>();

            if ("battery".equals(action)) {
                PowerManager pm = getContext().getSystemService(PowerManager.class);
                boolean alreadyExempt = pm != null && pm.isIgnoringBatteryOptimizations(pkg);
                if (oem.contains("honor")) {
                    chain.add(new Intent().setClassName("com.hihonor.systemmanager", "com.hihonor.systemmanager.startupmgr.ui.StartupNormalAppListActivity"));
                    chain.add(new Intent().setClassName("com.hihonor.systemmanager", "com.hihonor.systemmanager.power.ui.HwPowerManagerActivity"));
                } else if (oem.contains("huawei")) {
                    chain.add(new Intent().setClassName("com.huawei.systemmanager", "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity"));
                    chain.add(new Intent().setClassName("com.huawei.systemmanager", "com.huawei.systemmanager.power.ui.HwPowerManagerActivity"));
                }
                if (!alreadyExempt) {
                    chain.add(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + pkg)));
                }
                chain.add(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
            } else if ("security".equals(action)) {
                chain.add(new Intent(Settings.ACTION_SECURITY_SETTINGS));
            } else if ("accessibility".equals(action)) {
                chain.add(new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS));
                chain.add(new Intent().setClassName("com.hihonor.settings", "com.android.settings.Settings$AccessibilitySettingsActivity"));
                chain.add(new Intent().setClassName("com.android.settings", "com.android.settings.Settings$AccessibilitySettingsActivity"));
            } else if ("startup".equals(action)) {
                if (oem.contains("xiaomi") || oem.contains("redmi") || oem.contains("poco")) {
                    chain.add(new Intent().setClassName("com.miui.securitycenter", "com.miui.permcenter.autostart.AutoStartManagementActivity"));
                } else if (oem.contains("honor")) {
                    chain.add(new Intent().setClassName("com.hihonor.systemmanager", "com.hihonor.systemmanager.startupmgr.ui.StartupNormalAppListActivity"));
                    chain.add(new Intent().setClassName("com.huawei.systemmanager", "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity"));
                } else if (oem.contains("huawei")) {
                    chain.add(new Intent().setClassName("com.huawei.systemmanager", "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity"));
                } else if (oem.contains("oppo") || oem.contains("oneplus") || oem.contains("realme")) {
                    chain.add(new Intent().setClassName("com.coloros.safecenter", "com.coloros.safecenter.startupapp.StartupAppListActivity"));
                    chain.add(new Intent().setClassName("com.oplus.safecenter", "com.oplus.safecenter.startupapp.StartupAppListActivity"));
                } else if (oem.contains("vivo") || oem.contains("iqoo")) {
                    chain.add(new Intent().setClassName("com.iqoo.secure", "com.iqoo.secure.ui.phoneoptimize.BgStartUpManager"));
                    chain.add(new Intent().setClassName("com.vivo.permissionmanager", "com.vivo.permissionmanager.activity.BgStartUpManagerActivity"));
                }
            }

            for (Intent target : chain) {
                if (startSafe(target)) {
                    call.resolve(new JSObject().put("details", false));
                    return;
                }
            }
            if (startSafe(details)) {
                call.resolve(new JSObject().put("details", true));
                return;
            }
            if (startSafe(settingsRoot)) {
                call.resolve(new JSObject().put("details", true));
                return;
            }
            call.reject("请在手机设置中打开口袋妖怪的应用详情");
        });
    }

    // Only temporary shares and captures older than one hour are eligible.
    // Never traverse the WebView, encoder work files, databases or original media.
    private long unused(File dir,boolean remove,long cutoff) throws IOException {
        File[] files=dir.listFiles();
        if(files==null) return 0;
        long size=0;
        for(File f:files) {
            if(!f.getCanonicalFile().equals(f.getAbsoluteFile())) continue;
            if(f.isDirectory()) size+=unused(f,remove,cutoff);
            else if(f.isFile() && f.lastModified()<cutoff) {
                long length=f.length();
                if(!remove || f.delete()) size+=length;
            }
        }
        return size;
    }
    @PluginMethod public void cache(PluginCall call) {
        getBridge().execute(() -> {
            try {
                boolean remove=call.getBoolean("clear",false);
                long now=System.currentTimeMillis();
                long size=0;
                for(String name:new String[]{"chat-camera","framegif","douyin-media","docstudio","docstudio-out","ota"}) {
                    File dir=new File(getContext().getCacheDir(),name);
                    if(dir.getCanonicalFile().equals(dir.getAbsoluteFile())) {
                        long cutoff = "ota".equals(name) ? (now - 60000L) : (now - 3600000L);
                        size+=unused(dir,remove,cutoff);
                    }
                }
                call.resolve(new JSObject().put("bytes",size));
            } catch(IOException e) { call.reject("临时文件读取失败"); }
        });
    }

    @PluginMethod public void exportBackup(PluginCall call) {
        Intent create=new Intent(Intent.ACTION_CREATE_DOCUMENT).setType("application/json")
            .addCategory(Intent.CATEGORY_OPENABLE).putExtra(Intent.EXTRA_TITLE,"口袋妖怪-"+System.currentTimeMillis()+".json");
        try { startActivityForResult(call,create,"writeBackup"); }
        catch(RuntimeException e) { call.reject("未找到文件保存器"); }
    }
    private Uri chosen(PluginCall call,ActivityResult result) {
        if(call==null) return null;
        Uri uri=result.getResultCode()==Activity.RESULT_OK && result.getData()!=null ? result.getData().getData() : null;
        if(uri==null || !"content".equals(uri.getScheme())) { call.reject("已取消选择"); return null; }
        return uri;
    }
    @ActivityCallback private void writeBackup(PluginCall call,ActivityResult result) {
        Uri uri=chosen(call,result);
        if(uri==null) return;
        getBridge().execute(() -> {
            try {
                String text=call.getString("content");
                if(text==null || text.isEmpty()) throw new IOException();
                try(OutputStream output=getContext().getContentResolver().openOutputStream(uri,"wt")) {
                    if(output==null) throw new IOException();
                    output.write(text.getBytes(StandardCharsets.UTF_8));
                }
                call.resolve();
            } catch(Exception e) { call.reject("备份写入失败，请检查保存位置和可用空间"); }
        });
    }

    @PluginMethod public void checkUpdate(PluginCall call) {
        Intent picker=new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
            .setType("application/vnd.android.package-archive");
        try { startActivityForResult(call,picker,"compareVersion"); }
        catch(RuntimeException e) { call.reject("无法打开安装包选择器"); }
    }
    @SuppressWarnings("deprecation")
    private static Signature[] signatures(PackageInfo pkg) {
        return Build.VERSION.SDK_INT>=28 && pkg.signingInfo!=null ? pkg.signingInfo.getApkContentsSigners() : pkg.signatures;
    }
    @SuppressWarnings("deprecation")
    @ActivityCallback private void compareVersion(PluginCall call,ActivityResult result) {
        Uri uri=chosen(call,result);
        if(uri==null) return;
        getBridge().execute(() -> {
            File tmp=null;
            try {
                Context ctx=getContext();
                tmp=File.createTempFile("version-check-",".apk",ctx.getCacheDir());
                try(InputStream src=ctx.getContentResolver().openInputStream(uri); FileOutputStream out=new FileOutputStream(tmp)) {
                    if(src==null) throw new IOException();
                    int n,total=0;
                    byte[] data=new byte[65536];
                    while((n=src.read(data))!=-1) {
                        total+=n;
                        if(total>134217728) throw new IOException();
                        out.write(data,0,n);
                    }
                }
                PackageManager pm=ctx.getPackageManager();
                int flags=Build.VERSION.SDK_INT>=28 ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
                PackageInfo current=pm.getPackageInfo(ctx.getPackageName(),flags);
                PackageInfo other=pm.getPackageArchiveInfo(tmp.getAbsolutePath(),flags);
                if(other==null || !ctx.getPackageName().equals(other.packageName) || signatures(current)==null ||
                    signatures(current).length==0 || !Arrays.equals(signatures(current),signatures(other))) {
                    call.reject("安装包无效，或应用标识、签名不一致"); return;
                }
                long installed=Build.VERSION.SDK_INT>=28 ? current.getLongVersionCode() : current.versionCode;
                long version=Build.VERSION.SDK_INT>=28 ? other.getLongVersionCode() : other.versionCode;
                call.resolve(new JSObject().put("version",other.versionName).put("comparison",Long.compare(version,installed)));
            } catch(Exception e) { call.reject("无法读取安装包，请选择不超过 128 MB 的 APK"); }
            finally { if(tmp!=null) tmp.delete(); }
        });
    }
}
