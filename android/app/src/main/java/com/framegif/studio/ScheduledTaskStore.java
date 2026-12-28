package com.framegif.studio;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;

import androidx.core.app.NotificationCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * 定时任务存储与调度：JSON 持久化（SharedPreferences）+ AlarmManager 精确闹钟。
 * 类型：notify（到点发提醒通知）/ agent（到点拉起手机助手执行目标）。
 * 重复：once（单次）/ daily（每日同点，触发后自动重排次日）。
 */
public final class ScheduledTaskStore {
    public static final String CHANNEL_NOTIFY = "pocket_scheduled_notify";
    private static final String PREFS = "pocket_scheduled_tasks";
    private static final String KEY_LIST = "tasks";

    private ScheduledTaskStore() {}

    // ---- 数据模型（JSONObject 直存）----

    public static JSONObject make(String goal, String type, long triggerAt, String repeat, String source) {
        JSONObject t = new JSONObject();
        try {
            long id = System.currentTimeMillis();
            t.put("id", String.valueOf(id));
            t.put("goal", goal);
            t.put("type", type == null ? "agent" : type);
            t.put("triggerAt", triggerAt);
            t.put("repeat", repeat == null ? "once" : repeat);
            t.put("status", "pending");
            t.put("createdAt", id);
            t.put("source", source == null ? "manual" : source);
        } catch (Throwable ignored) {}
        return t;
    }

    private static SharedPreferences prefs(Context ctx) {
        return ctx.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    public static List<JSONObject> loadAll(Context ctx) {
        List<JSONObject> out = new ArrayList<>();
        try {
            JSONArray arr = new JSONArray(prefs(ctx).getString(KEY_LIST, "[]"));
            for (int i = 0; i < arr.length(); i++) out.add(arr.getJSONObject(i));
        } catch (Throwable ignored) {}
        return out;
    }

    private static void saveAll(Context ctx, List<JSONObject> tasks) {
        JSONArray arr = new JSONArray();
        for (JSONObject t : tasks) arr.put(t);
        prefs(ctx).edit().putString(KEY_LIST, arr.toString()).apply();
    }

    public static JSONObject get(Context ctx, String id) {
        for (JSONObject t : loadAll(ctx)) {
            if (id.equals(t.optString("id"))) return t;
        }
        return null;
    }

    // ---- 调度（AlarmManager）----

    private static PendingIntent fireIntent(Context ctx, JSONObject task) {
        int req = task.optString("id").hashCode();
        if ("agent".equals(task.optString("type"))) {
            // agent 类：到点以前台服务形式直接启动（闹钟触发的 FGS 有系统豁免，
            // 绕开 Android 12+ 禁止「receiver 内启动 FGS」的限制）。悬浮条照常展示执行过程。
            Intent svc = new Intent(ctx, VoiceAgentForegroundService.class);
            svc.setAction(VoiceAgentForegroundService.ACTION_RUN_SCHEDULED);
            svc.putExtra(VoiceAgentForegroundService.EXTRA_SCHEDULED_GOAL, task.optString("goal", ""));
            svc.putExtra(VoiceAgentForegroundService.EXTRA_SCHEDULED_TASK_ID, task.optString("id", ""));
            return PendingIntent.getForegroundService(ctx.getApplicationContext(), req, svc,
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        }
        // notify 类：轻量提醒，走 receiver 发通知
        Intent i = new Intent(ctx, ScheduledTaskReceiver.class);
        i.setAction(ScheduledTaskReceiver.ACTION_FIRE);
        i.putExtra(ScheduledTaskReceiver.EXTRA_TASK_ID, task.optString("id"));
        return PendingIntent.getBroadcast(ctx.getApplicationContext(), req, i,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    /** 注册（或重排）一条任务的闹钟。 */
    public static void arm(Context ctx, JSONObject task) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        long triggerAt = task.optLong("triggerAt", 0L);
        if (triggerAt <= 0L) return;
        PendingIntent pi = fireIntent(ctx, task);
        boolean exactAllowed = true;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            exactAllowed = am.canScheduleExactAlarms();
        }
        try {
            if (exactAllowed) {
                am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pi);
            } else {
                // 未授权精确闹钟：降级 60s 窗口（可能延迟，任务仍会触发）
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pi);
            }
        } catch (SecurityException ignored) {
            try { am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pi); } catch (Throwable ignored2) {}
        }
    }

    private static void disarm(Context ctx, JSONObject task) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am != null) {
            try { am.cancel(fireIntent(ctx, task)); } catch (Throwable ignored) {}
        }
    }

    // ---- CRUD ----

    /** 新增任务：写库 + 注册闹钟。 */
    public static synchronized JSONObject add(Context ctx, String goal, String type, long triggerAt, String repeat, String source) {
        JSONObject task = make(goal, type, triggerAt, repeat, source);
        List<JSONObject> all = loadAll(ctx);
        all.add(task);
        saveAll(ctx, all);
        if ("pending".equals(task.optString("status"))) arm(ctx, task);
        return task;
    }

    /** 原子认领：pending→executing（防 alarm 与轮询双触发）。 */
    public static synchronized boolean claim(Context ctx, String id) {
        List<JSONObject> all = loadAll(ctx);
        boolean changed = false;
        for (JSONObject t : all) {
            if (id.equals(t.optString("id")) && "pending".equals(t.optString("status"))) {
                try { t.put("status", "executing"); } catch (Throwable ignored) {}
                changed = true;
            }
        }
        if (changed) saveAll(ctx, all);
        return changed;
    }

    public static synchronized void setStatus(Context ctx, String id, String status) {
        List<JSONObject> all = loadAll(ctx);
        boolean changed = false;
        for (JSONObject t : all) {
            if (id.equals(t.optString("id"))) {
                try { t.put("status", status); } catch (Throwable ignored) {}
                changed = true;
            }
        }
        if (changed) saveAll(ctx, all);
    }

    private static long nextDailyFutureMillis(long baseTriggerAt) {
        java.util.Calendar cal = java.util.Calendar.getInstance();
        cal.setTimeInMillis(baseTriggerAt > 0L ? baseTriggerAt : System.currentTimeMillis());
        long now = System.currentTimeMillis();
        while (cal.getTimeInMillis() <= now + 5000L) {
            cal.add(java.util.Calendar.DAY_OF_YEAR, 1);
        }
        return cal.getTimeInMillis();
    }

    /** 触发完成后的统一收尾：daily 自动顺延到下一个未来同一时刻并重新注册，once 标记 done。 */
    public static synchronized void completeOrReschedule(Context ctx, String id) {
        List<JSONObject> all = loadAll(ctx);
        JSONObject rearmTarget = null;
        boolean changed = false;
        for (JSONObject t : all) {
            if (!id.equals(t.optString("id"))) continue;
            if ("cancelled".equals(t.optString("status"))) return;
            try {
                if ("daily".equals(t.optString("repeat"))) {
                    long next = nextDailyFutureMillis(t.optLong("triggerAt", System.currentTimeMillis()));
                    t.put("triggerAt", next);
                    t.put("status", "pending");
                    rearmTarget = t;
                } else {
                    t.put("status", "done");
                }
                changed = true;
            } catch (Throwable ignored) {}
        }
        if (changed) {
            saveAll(ctx, all);
            if (rearmTarget != null) arm(ctx, rearmTarget);
        }
    }

    /** 触发完成后的重排（兼容旧调用）：daily 任务排到明天同一时刻并重新注册。 */
    public static synchronized void rescheduleDaily(Context ctx, JSONObject task) {
        if (task == null || !"daily".equals(task.optString("repeat"))) return;
        completeOrReschedule(ctx, task.optString("id"));
    }

    public static synchronized boolean cancel(Context ctx, String id) {
        JSONObject task = get(ctx, id);
        if (task == null) return false;
        disarm(ctx, task);
        setStatus(ctx, id, "cancelled");
        return true;
    }

    public static synchronized void remove(Context ctx, String id) {
        JSONObject task = get(ctx, id);
        if (task != null) disarm(ctx, task);
        List<JSONObject> all = loadAll(ctx);
        List<JSONObject> remain = new ArrayList<>();
        for (JSONObject t : all) {
            if (!id.equals(t.optString("id"))) remain.add(t);
        }
        saveAll(ctx, remain);
    }

    /** 所有 pending 任务重新注册（开机/应用更新/改时区后恢复 AlarmManager）。 */
    public static synchronized void rearmAllPending(Context ctx) {
        List<JSONObject> all = loadAll(ctx);
        long now = System.currentTimeMillis();
        boolean changed = false;
        for (JSONObject t : all) {
            if (!"pending".equals(t.optString("status"))) continue;
            long trig = t.optLong("triggerAt", 0L);
            if (trig <= now && "daily".equals(t.optString("repeat"))) {
                try {
                    t.put("triggerAt", nextDailyFutureMillis(trig));
                    changed = true;
                } catch (Throwable ignored) {}
            }
            if (t.optLong("triggerAt", 0L) > now) {
                arm(ctx, t);
            }
        }
        if (changed) saveAll(ctx, all);
    }

    // ---- 提醒型触发（type=notify）----

    public static void postNotify(Context ctx, JSONObject task) {
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel ch = new NotificationChannel(CHANNEL_NOTIFY, "定时提醒",
                    NotificationManager.IMPORTANCE_HIGH);
            ch.setDescription("到点提醒（闹钟告知）");
            ch.setSound(null, null);
            ch.enableVibration(true);
            nm.createNotificationChannel(ch);
        }
        Notification n = new NotificationCompat.Builder(ctx, CHANNEL_NOTIFY)
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle("定时提醒 · 口袋妖怪")
                .setContentText(task.optString("goal", "时间到了"))
                .setStyle(new NotificationCompat.BigTextStyle().bigText(task.optString("goal", "")))
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setCategory(NotificationCompat.CATEGORY_ALARM)
                .setAutoCancel(true)
                .setDefaults(NotificationCompat.DEFAULT_SOUND | NotificationCompat.DEFAULT_VIBRATE)
                .build();
        try {
            nm.notify(("sched_" + task.optString("id")).hashCode(), n);
        } catch (Throwable ignored) {}
    }
}
