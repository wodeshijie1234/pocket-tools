package com.framegif.studio;

import android.app.Activity;
import android.app.KeyguardManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.provider.Settings;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;

/** Owns the native cover. No device credentials ever pass through the WebView. */
final class AppGuard {
    private final MainActivity host;
    private final ActivityResultLauncher<Intent> prompt;
    private LinearLayout cover;
    private TextView message;
    private Button retry;
    private SharedPreferences prefs;
    private boolean verifying;
    private PluginCall changing;
    private boolean requested;

    AppGuard(MainActivity host) {
        this.host = host;
        prompt = host.registerForActivityResult(new ActivityResultContracts.StartActivityForResult(), result -> {
            verifying = false;
            PluginCall pending = changing;
            changing = null;
            if (result.getResultCode() == Activity.RESULT_OK) {
                if (pending != null) prefs.edit().putBoolean("lock", requested).apply();
                protect();
                setLocked(false);
                if (pending != null) pending.resolve(new JSObject().put("lock",enabled()));
            } else {
                setLocked(enabled());
                if (pending != null) pending.reject("已取消身份验证");
            }
        });
    }

    boolean enabled() { return prefs.getBoolean("lock",false); }
    boolean privateScreen() { return prefs.getBoolean("secure",false); }
    private void protect() {
        if (enabled() || privateScreen()) host.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        else host.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
    }
    void privacy(boolean value) {
        prefs.edit().putBoolean("secure",value).apply();
        protect();
    }
    void create() {
        prefs = host.getSharedPreferences("pocket-privacy",Context.MODE_PRIVATE);
        protect();
        cover = new LinearLayout(host);
        cover.setGravity(Gravity.CENTER);
        cover.setOrientation(LinearLayout.VERTICAL);
        cover.setBackgroundColor(Color.rgb(33,48,43));
        cover.setClickable(true);
        cover.setFocusable(true);
        message = new TextView(host);
        message.setTextColor(Color.WHITE);
        message.setTextSize(18);
        message.setGravity(Gravity.CENTER);
        message.setPadding(32,32,32,48);
        cover.addView(message);
        retry = new Button(host);
        retry.setOnClickListener(v -> unlock());
        cover.addView(retry);
        host.addContentView(cover,new LinearLayout.LayoutParams(-1,-1));
        setLocked(enabled());
    }
    boolean locked() { return cover!=null && cover.getVisibility()==View.VISIBLE; }
    private void setLocked(boolean lock) {
        if (cover == null) return;
        cover.setVisibility(lock ? View.VISIBLE : View.GONE);
        host.getBridge().getWebView().setVisibility(lock ? View.INVISIBLE : View.VISIBLE);
        if (lock) {
            cover.bringToFront();
            message.setText("口袋妖怪已锁定");
            retry.setText("验证身份");
        }
    }
    void stopped() {
        if (cover!=null && enabled()) setLocked(true);
    }
    void started() {
        if (locked() && !verifying) unlock(false);
    }
    void change(boolean enable,PluginCall call) {
        if (verifying || locked()) { call.reject("请先解锁应用"); return; }
        if (enable==enabled()) { call.resolve(new JSObject().put("lock",enable)); return; }
        changing=call;
        requested=enable;
        unlock();
    }
    private void unlock() { unlock(true); }
    @SuppressWarnings("deprecation")
    private void unlock(boolean manual) {
        if (verifying) return;
        KeyguardManager manager=host.getSystemService(KeyguardManager.class);
        Intent intent=manager.createConfirmDeviceCredentialIntent("口袋妖怪","使用手机锁屏凭据验证身份");
        if (intent!=null) {
            try {
                verifying=true;
                prompt.launch(intent);
                return;
            } catch (RuntimeException unavailable) { verifying=false; }
        }
        if (changing!=null) {
            changing.reject("请先在手机安全设置中设置锁屏密码");
            changing=null;
        }
        if (locked()) {
            message.setText("请在手机安全设置中启用锁屏密码后重试");
            retry.setText("安全设置");
            if (!manual) return;
            try { host.startActivity(new Intent(Settings.ACTION_SECURITY_SETTINGS)); }
            catch (RuntimeException ignored) { retry.setText("重试"); }
        }
    }
}
