package com.framegif.studio;

import android.app.Activity;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.net.Uri;
import android.view.WindowManager;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Native theater helpers for Pocket Cinema:
 * - True landscape immersive fullscreen (hides system bars + sensor-landscape + keep-screen-on)
 * - Portrait keep-screen-on while video plays
 * - One-tap external player / cast handoff (VLC, MX Player, system video player)
 */
@CapacitorPlugin(name = "CinemaPlayer")
public class CinemaPlayerPlugin extends Plugin {

    @PluginMethod
    public void setFullscreen(PluginCall call) {
        final boolean fullscreen = Boolean.TRUE.equals(call.getBoolean("fullscreen", false));
        final Activity act = getActivity();
        if (act == null) {
            call.resolve(new JSObject().put("ok", false));
            return;
        }
        act.runOnUiThread(() -> {
            try {
                WindowInsetsControllerCompat ctrl = WindowCompat.getInsetsController(
                        act.getWindow(), act.getWindow().getDecorView());
                if (fullscreen) {
                    act.setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
                    act.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                    if (ctrl != null) {
                        ctrl.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                        ctrl.hide(WindowInsetsCompat.Type.systemBars());
                    }
                } else {
                    act.setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
                    if (ctrl != null) {
                        ctrl.show(WindowInsetsCompat.Type.systemBars());
                    }
                }
                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("fullscreen", fullscreen);
                call.resolve(ret);
            } catch (Throwable t) {
                call.reject("切换全屏失败: " + t.getMessage());
            }
        });
    }

    @PluginMethod
    public void setKeepScreenOn(PluginCall call) {
        final boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        final Activity act = getActivity();
        if (act == null) {
            call.resolve(new JSObject().put("ok", false));
            return;
        }
        act.runOnUiThread(() -> {
            try {
                if (enabled) {
                    act.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                } else {
                    act.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                }
                call.resolve(new JSObject().put("ok", true));
            } catch (Throwable t) {
                call.resolve(new JSObject().put("ok", false));
            }
        });
    }

    @PluginMethod
    public void openExternalPlayer(PluginCall call) {
        String url = call.getString("url", "").trim();
        String title = call.getString("title", "口袋影院").trim();
        if (url.isEmpty()) {
            call.reject("播放地址为空");
            return;
        }
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(Uri.parse(url), "video/*");
            intent.putExtra("title", title);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            Intent chooser = Intent.createChooser(intent, "选择播放器打开");
            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(chooser);
            call.resolve(new JSObject().put("ok", true));
        } catch (Throwable t) {
            call.reject("未找到可用的外部播放器: " + t.getMessage());
        }
    }
}
