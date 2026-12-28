package com.framegif.studio;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.provider.Settings;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

@CapacitorPlugin(name="MonitorAlerts", permissions={
    @Permission(alias="notifications", strings={Manifest.permission.POST_NOTIFICATIONS})
})
public class MonitorAlertsPlugin extends Plugin {
    private static final String CHANNEL = "monitor_red";
    private static final String OPEN = "com.framegif.studio.OPEN_MONITOR";
    private static final int NOTICE = 5182;
    private static final String PREFS = "monitor_notification_permission";

    private NotificationManager manager() {
        return getContext().getSystemService(NotificationManager.class);
    }

    @Override public void load() {
        ensureChannel(getContext());
        Intent intent = getActivity().getIntent();
        if (intent != null && OPEN.equals(intent.getAction())) {
            intent.setAction(Intent.ACTION_MAIN);
            notifyListeners("openMonitor",new JSObject(),true);
        }
    }

    static void ensureChannel(Context context) {
        NotificationChannel channel = new NotificationChannel(
            CHANNEL, "服务异常提醒", NotificationManager.IMPORTANCE_HIGH);
        channel.setDescription("模型响应超过 10 秒、巡检失败或超时时提醒");
        channel.enableVibration(true);
        channel.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
        context.getSystemService(NotificationManager.class).createNotificationChannel(channel);
    }

    private boolean needsPermission() {
        return Build.VERSION.SDK_INT >= 33 && getContext().checkSelfPermission(
            Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED;
    }

    private JSObject notificationState() {
        NotificationChannel channel = manager().getNotificationChannel(CHANNEL);
        boolean enabled = !needsPermission() && manager().areNotificationsEnabled()
            && channel != null && channel.getImportance() > NotificationManager.IMPORTANCE_NONE;
        boolean asked = getContext().getSharedPreferences(PREFS,Context.MODE_PRIVATE)
            .getBoolean("asked",false);
        return new JSObject().put("enabled",enabled)
            .put("sound",channel!=null && channel.getSound()!=null && channel.getImportance()>=NotificationManager.IMPORTANCE_DEFAULT)
            .put("vibration",channel!=null && channel.shouldVibrate())
            .put("canRequest",needsPermission() && !asked)
            .put("headsUp",enabled && channel.getImportance() >= NotificationManager.IMPORTANCE_HIGH);
    }

    @PluginMethod public void status(PluginCall call) {
        call.resolve(notificationState());
    }

    @PluginMethod public void authorize(PluginCall call) {
        if (!needsPermission()) { status(call); return; }
        getContext().getSharedPreferences(PREFS,Context.MODE_PRIVATE)
            .edit().putBoolean("asked",true).apply();
        requestPermissionForAlias("notifications",call,"afterRequest");
    }

    @PermissionCallback private void afterRequest(PluginCall call) {
        status(call);
    }

    @PluginMethod public void settings(PluginCall call) {
        boolean app = call.getBoolean("application",false) || needsPermission() || !manager().areNotificationsEnabled();
        Intent intent = new Intent(app ? Settings.ACTION_APP_NOTIFICATION_SETTINGS
            : Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS);
        intent.putExtra(Settings.EXTRA_APP_PACKAGE,getContext().getPackageName());
        if (!app) intent.putExtra(Settings.EXTRA_CHANNEL_ID,CHANNEL);
        try {
            getActivity().startActivity(intent);
            call.resolve();
        } catch (RuntimeException error) {
            call.reject("请在手机设置中打开本应用的通知权限");
        }
    }

    @PluginMethod public void post(PluginCall call) {
        call.resolve(new JSObject().put("sent", postNotice(getContext(),
            call.getString("summary","请查看服务状态监控"),call.getBoolean("test",false))));
    }

    static boolean postNotice(Context context, String summary, boolean test) {
        ensureChannel(context);
        NotificationManager notifications = context.getSystemService(NotificationManager.class);
        NotificationChannel channel = notifications.getNotificationChannel(CHANNEL);
        if (!notifications.areNotificationsEnabled() || channel.getImportance() == NotificationManager.IMPORTANCE_NONE ||
            (Build.VERSION.SDK_INT >= 33 && context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)) return false;
        Intent intent = new Intent(context, MainActivity.class).setAction(OPEN)
            .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent open = PendingIntent.getActivity(context, NOTICE, intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification notification = new Notification.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_monitor_alert)
            .setColor(0xffb44336)
            .setCategory(Notification.CATEGORY_STATUS)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setContentTitle(test ? "服务监控测试通知" : "服务状态异常")
            .setContentText(summary)
            .setStyle(new Notification.BigTextStyle().bigText(summary))
            .setContentIntent(open)
            .setAutoCancel(true)
            .build();
        try {
            notifications.notify(test ? "test" : "monitor", NOTICE, notification);
            return true;
        } catch (SecurityException denied) {
            return false;
        }
    }

    @Override protected void handleOnNewIntent(Intent intent) {
        if (intent != null && OPEN.equals(intent.getAction())) {
            intent.setAction(Intent.ACTION_MAIN);
            notifyListeners("openMonitor",new JSObject(),true);
        }
    }
}
