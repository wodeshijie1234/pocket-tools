package com.framegif.studio;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;

/**
 * Keeps Android 11+ (API 30+) microphone capture and network execution alive
 * when the user switches to WeChat/Douyin/Taobao/Home during a continuous voice session.
 *
 * Also doubles as the status chip for the background (quiet) agent mode:
 * while the floating pill is hidden, step progress / confirmations / results
 * are mirrored here, and tapping the chip reopens the chat control screen.
 */
public class VoiceAgentForegroundService extends Service {
    // v2 channel: the old "pocket_voice_agent" channel was created on user devices with
    // IMPORTANCE_MIN by older releases; channel importance is immutable once created,
    // so a fresh channel id is the only way to make the chip visible again.
    public static final String CHANNEL_ID = "pocket_voice_agent_v2";
    public static final int NOTIF_ID = 2401;
    public static final String ACTION_RUN_SCHEDULED = "pocket_agent_run_scheduled";
    public static final String EXTRA_SCHEDULED_GOAL = "scheduled_goal";
    public static final String EXTRA_SCHEDULED_TASK_ID = "scheduled_task_id";
    public static final String ACTION_CONFIRM_ALLOW = "pocket_agent_confirm_allow";
    public static final String ACTION_CONFIRM_DENY = "pocket_agent_confirm_deny";
    public static final String ACTION_SHOW_OVERLAY = "pocket_agent_show_overlay";
    private static volatile boolean running = false;

    public static boolean isRunning() {
        return running;
    }

    public static void start(Context ctx) {
        if (ctx == null) return;
        try {
            // On Android 14+ (API 34+), FOREGROUND_SERVICE_TYPE_MICROPHONE requires RECORD_AUDIO;
            // never call startForegroundService() without it or the system throws ForegroundServiceDidNotStartInTimeException!
            boolean hasMic = ContextCompat.checkSelfPermission(ctx, Manifest.permission.RECORD_AUDIO)
                    == PackageManager.PERMISSION_GRANTED;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE && !hasMic) {
                return;
            }
            Intent i = new Intent(ctx, VoiceAgentForegroundService.class);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                ctx.startForegroundService(i);
            } else {
                ctx.startService(i);
            }
        } catch (Throwable ignored) {}
    }

    public static void stop(Context ctx) {
        running = false;
        if (ctx == null) return;
        try {
            ctx.stopService(new Intent(ctx, VoiceAgentForegroundService.class));
        } catch (Throwable ignored) {}
    }

    /** Mirror live step progress into the status-bar chip (quiet/background mode). */
    public static void updateStatus(Context ctx, String text) {
        post(ctx, "口袋妖怪 · 手机助手运行中", text == null || text.isEmpty() ? "后台执行中…" : text, false);
    }

    /** Sensitive-action confirmation surfaced as notification action buttons (quiet mode). */
    public static void showConfirm(Context ctx, String prompt) {
        post(ctx, "口袋妖怪 · 手机助手等待确认", prompt == null || prompt.isEmpty() ? "敏感操作需要确认" : prompt, true);
    }

    private static void post(Context ctx, String title, String text, boolean confirm) {
        if (ctx == null || !running) return;
        VoiceAgentForegroundService self = runningInstance;
        if (self == null) return;
        try {
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.notify(NOTIF_ID, self.buildNotif(title, text, confirm));
        } catch (Throwable ignored) {}
    }

    private static volatile VoiceAgentForegroundService runningInstance = null;

    private Notification buildNotif(String title, String text, boolean confirm) {
        ensureChannel();
        Intent launch = new Intent(this, MainActivity.class);
        launch.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_NEW_TASK);
        launch.putExtra("pocket_navigate", "chat");
        PendingIntent pi = PendingIntent.getActivity(
                this, 1001, launch,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        NotificationCompat.Builder b = new NotificationCompat.Builder(this, CHANNEL_ID)
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle(title)
                .setContentText(text)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(text))
                .setOngoing(true)
                .setSilent(true)
                .setOnlyAlertOnce(true)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setContentIntent(pi);

        if (confirm) {
            b.addAction(0, "允许", actionPi(ACTION_CONFIRM_ALLOW, 2001));
            b.addAction(0, "取消", actionPi(ACTION_CONFIRM_DENY, 2002));
        } else {
            b.addAction(0, "显示操作", actionPi(ACTION_SHOW_OVERLAY, 2003));
        }
        return b.build();
    }

    private PendingIntent actionPi(String action, int reqCode) {
        Intent i = new Intent(this, VoiceAgentForegroundService.class).setAction(action);
        return PendingIntent.getService(this, reqCode, i,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        ensureChannel();
        String action = intent == null ? null : intent.getAction();
        if (ACTION_CONFIRM_ALLOW.equals(action)) {
            PhoneAgentPlugin.dispatchNotificationConfirm(true);
            return START_NOT_STICKY;
        }
        if (ACTION_CONFIRM_DENY.equals(action)) {
            PhoneAgentPlugin.dispatchNotificationConfirm(false);
            return START_NOT_STICKY;
        }
        if (ACTION_SHOW_OVERLAY.equals(action)) {
            PhoneAgentPlugin.dispatchQuiet(false);
            return START_NOT_STICKY;
        }
        // 定时任务到点：走正常前台合同后把目标交给执行器（长任务存活于前台服务）。
        boolean runScheduled = ACTION_RUN_SCHEDULED.equals(action);
        android.util.Log.i("VoiceAgentFGS", "onStartCommand: action=" + action + " runScheduled=" + runScheduled);
        runningInstance = this;
        Notification notif = buildNotif("口袋妖怪 · 语音控机聆听中",
                "跨应用持续收音保活中，可随时直接说指令或点顶部停止", false);
        try {
            boolean hasMic = ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
                    == PackageManager.PERMISSION_GRANTED;
            // Android 14+：microphone 型 FGS 必须有活跃录音会话——定时任务触发的执行没有麦克风，
            // 用 mic 型会 SecurityException → 5 秒合同超时 → 进程崩溃。按场景选类型。
            if (runScheduled) {
                android.util.Log.i("VoiceAgentFGS", "calling startForeground SPECIAL_USE");
                startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
                running = true;
                android.util.Log.i("VoiceAgentFGS", "startForeground SPECIAL_USE ok");
                startScheduledPolling();
                final String schedGoal = intent == null ? "" : intent.getStringExtra(EXTRA_SCHEDULED_GOAL);
                final String schedId = intent == null ? "" : intent.getStringExtra(EXTRA_SCHEDULED_TASK_ID);
                if (schedId != null && !schedId.trim().isEmpty()) {
                    // 按 id 认领执行：与无障碍轮询互斥（claim 原子改动 status），不会重复执行
                    new Thread(() -> {
                        try { ScheduledTaskExecutor.runById(VoiceAgentForegroundService.this.getApplicationContext(), schedId); }
                        catch (Throwable ignored) {}
                    }, "sched-exec").start();
                } else if (schedGoal != null && !schedGoal.trim().isEmpty()) {
                    new Thread(() -> {
                        try { ScheduledTaskExecutor.run(VoiceAgentForegroundService.this, schedGoal); }
                        catch (Throwable ignored) {}
                    }, "sched-exec").start();
                }
                return START_NOT_STICKY;
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && hasMic) {
                startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE);
                running = true;
            } else if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                startForeground(NOTIF_ID, notif);
                running = true;
            } else {
                // Satisfy startForegroundService() contract with DATA_SYNC before immediately stopping
                startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
                running = false;
                stopSelf();
                return START_NOT_STICKY;
            }
        } catch (Throwable t) {
            android.util.Log.e("VoiceAgentFGS", "startForeground FAILED: " + t.getClass().getSimpleName() + ": " + t.getMessage());
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
                } else {
                    startForeground(NOTIF_ID, notif);
                }
            } catch (Throwable ignored) {}
            running = false;
            stopSelf();
        }
        startScheduledPolling();
        return START_NOT_STICKY;
    }

    // 定时任务轮询兜底（前台服务活着期间每 10 秒检查到期任务；AlarmManager 是主触发，此处防系统分发延迟/遗漏）。
    private final android.os.Handler schedPollHandler = new android.os.Handler(android.os.Looper.getMainLooper());
    private Runnable schedPollRunnable = null;

    private void startScheduledPolling() {
        if (schedPollRunnable != null) return;
        schedPollRunnable = new Runnable() {
            @Override public void run() {
                try {
                    if (running) ScheduledTaskExecutor.pollDue(VoiceAgentForegroundService.this);
                } catch (Throwable ignored) {}
                if (schedPollRunnable != null) schedPollHandler.postDelayed(this, 10000L);
            }
        };
        schedPollHandler.postDelayed(schedPollRunnable, 10000L);
    }

    private void stopScheduledPolling() {
        schedPollRunnable = null;
    }

    private void ensureChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            if (nm != null && nm.getNotificationChannel(CHANNEL_ID) == null) {
                NotificationChannel ch = new NotificationChannel(
                        CHANNEL_ID, "语音控机后台保活", NotificationManager.IMPORTANCE_LOW);
                ch.setDescription("保持跨应用语音控机麦克风持续聆听");
                ch.setSound(null, null);
                ch.enableVibration(false);
                nm.createNotificationChannel(ch);
            }
        }
    }

    @Override
    public void onDestroy() {
        running = false;
        runningInstance = null;
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
