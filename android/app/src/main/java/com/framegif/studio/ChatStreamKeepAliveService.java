package com.framegif.studio;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import androidx.core.app.NotificationCompat;

/**
 * 对话流式回复后台保活：只要有流式请求在跑，就挂一个低优先级、静音的前台服务。
 *
 * 原因：App 切到后台后很快会被系统当成缓存进程冻结（Android 12+ Cached App Freezer），
 * 读取 SSE 的那条原生连接会被掐断（"Software caused connection abort"），回复就截断了。
 * 挂着前台服务时进程不会被冻结，原生连接和 WebView 都能继续跑完，回复不再中断。
 * 最后一个流式请求结束后立即释放，通知随之消失。
 */
public class ChatStreamKeepAliveService extends Service {
    public static final String CHANNEL_ID = "pocket_chat_stream_v1";
    public static final int NOTIF_ID = 2403;
    private static final String ACTION_ACQUIRE = "pocket_chat_stream_acquire";

    public static void acquire(Context ctx) {
        if (ctx == null) return;
        try {
            Intent i = new Intent(ctx, ChatStreamKeepAliveService.class).setAction(ACTION_ACQUIRE);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) ctx.startForegroundService(i);
            else ctx.startService(i);
        } catch (Throwable ignored) {
            // Android 12+ 不允许从后台启动前台服务：此时保持原有行为（可能被系统冻结），不影响功能。
        }
    }

    public static void release(Context ctx) {
        if (ctx == null) return;
        try { ctx.stopService(new Intent(ctx, ChatStreamKeepAliveService.class)); } catch (Throwable ignored) {}
    }

    private void ensureChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            if (nm != null && nm.getNotificationChannel(CHANNEL_ID) == null) {
                NotificationChannel ch = new NotificationChannel(
                        CHANNEL_ID, "对话回复生成中", NotificationManager.IMPORTANCE_LOW);
                ch.setDescription("回复还在生成时保持连接不断开，生成完自动消失");
                ch.setSound(null, null);
                ch.enableVibration(false);
                nm.createNotificationChannel(ch);
            }
        }
    }

    private Notification buildNotif() {
        ensureChannel();
        Intent launch = new Intent(this, MainActivity.class);
        launch.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_NEW_TASK);
        launch.putExtra("pocket_navigate", "chat");
        PendingIntent pi = PendingIntent.getActivity(this, 1003, launch,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        return new NotificationCompat.Builder(this, CHANNEL_ID)
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle("口袋妖怪")
                .setContentText("正在生成回复…")
                .setOngoing(true)
                .setSilent(true)
                .setOnlyAlertOnce(true)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setContentIntent(pi)
                .build();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        Notification notif = buildNotif();
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            } else {
                startForeground(NOTIF_ID, notif);
            }
        } catch (Throwable t) {
            android.util.Log.e("ChatStreamFGS", "startForeground FAILED: " + t.getClass().getSimpleName() + ": " + t.getMessage());
            try { startForeground(NOTIF_ID, notif); } catch (Throwable ignored) {}
            stopSelf();
            return START_NOT_STICKY;
        }
        // 启动与停止可能交错：流式请求已全部结束时立即收工。
        if (!NetProbePlugin.hasActiveStream()) stopSelf();
        return START_NOT_STICKY;
    }

    @Override
    public void onDestroy() {
        // stopService() 不会自动清掉前台服务通知，这里显式移除，保证生成结束后通知栏不留痕。
        try { stopForeground(STOP_FOREGROUND_REMOVE); } catch (Throwable ignored) {}
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
