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
 * 重复：once（单次）/ daily（每天）/ workdays（工作日 周一~周五）/ weekly（每周指定周几，weekdays="1,3,5"）/
 * monthly（每月指定几号，monthday=1..31，遇小月取月末）。触发后自动顺延到下一次并重排闹钟。
 */
public final class ScheduledTaskStore {
    public static final String CHANNEL_NOTIFY = "pocket_scheduled_notify";
    private static final String PREFS = "pocket_scheduled_tasks";
    private static final String KEY_LIST = "tasks";
    private static final String PROCESS_ID = java.util.UUID.randomUUID().toString();

    private ScheduledTaskStore() {}

    // ---- 数据模型（JSONObject 直存）----

    public static JSONObject make(String goal, String type, long triggerAt, String repeat, String source) {
        JSONObject t = new JSONObject();
        try {
            long id = System.currentTimeMillis();
            t.put("id", java.util.UUID.randomUUID().toString());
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

    public static synchronized List<JSONObject> loadAll(Context ctx) {
        List<JSONObject> out = new ArrayList<>();
        try {
            JSONArray arr = new JSONArray(prefs(ctx).getString(KEY_LIST, "[]"));
            boolean recovered = false;
            for (int i = 0; i < arr.length(); i++) {
                JSONObject t = arr.getJSONObject(i);
                if ("executing".equals(t.optString("status")) && !PROCESS_ID.equals(t.optString("owner"))) {
                    // The old process died. Don't re-run a potentially completed action.
                    t.remove("owner");
                    t.put("status", "failed");
                    if (isRepeating(t)) {
                        t.put("lastFailed", true);
                        t.put("triggerAt", nextFutureForRepeat(t, t.optLong("triggerAt")));
                        if (arm(ctx, t)) t.put("status", "pending");
                    }
                    recovered = true;
                }
                out.add(t);
            }
            if (recovered) saveAll(ctx, out);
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
    public static boolean arm(Context ctx, JSONObject task) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return false;
        long triggerAt = task.optLong("triggerAt", 0L);
        if (triggerAt <= 0L) return false;
        PendingIntent pi;
        try { pi = fireIntent(ctx, task); } catch (RuntimeException e) { return false; }
        boolean exactAllowed = true;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            try { exactAllowed = am.canScheduleExactAlarms(); } catch (SecurityException e) { exactAllowed = false; }
        }
        try {
            if (exactAllowed) {
                am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pi);
            } else {
                // 未授权精确闹钟：降级 60s 窗口（可能延迟，任务仍会触发）
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pi);
            }
        } catch (SecurityException ignored) {
            try { am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pi); } catch (RuntimeException e) { return false; }
        } catch (RuntimeException e) { return false; }
        return true;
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
        return replaceOrAdd(ctx, "", goal, type, triggerAt, repeat, source);
    }

    public static synchronized JSONObject replaceOrAdd(Context ctx, String oldId, String goal, String type,
                                                        long triggerAt, String repeat, String source) {
        return replaceOrAdd(ctx, oldId, goal, type, triggerAt, repeat, "", 0, source);
    }

    public static synchronized JSONObject replaceOrAdd(Context ctx, String oldId, String goal, String type,
                                                        long triggerAt, String repeat, String weekdays, int monthday, String source) {
        if (triggerAt <= System.currentTimeMillis()) throw new IllegalArgumentException("请设置未来的触发时间");
        String rep = correctRepeat(repeat);
        String wdIn = weekdays == null ? "" : weekdays.trim();
        int mdIn = Math.max(0, monthday);
        // 首次触发按重复规则对齐（每月几号 / 每周哪几天 / 工作日跳过周末），否则「每月20号」会先在不相关的日子响一次
        long effTrigger = normalizeFirstTrigger(rep, triggerAt, wdIn, mdIn);
        if (effTrigger <= System.currentTimeMillis()) throw new IllegalArgumentException("请设置未来的触发时间");
        List<JSONObject> all = loadAll(ctx);
        JSONObject old = null;
        if (!oldId.isEmpty()) {
            for (JSONObject row : all) if (oldId.equals(row.optString("id"))) old = row;
            if (old == null || "executing".equals(old.optString("status"))) throw new IllegalStateException("原任务已删除或正在执行");
        }
        JSONObject task = make(goal, type, effTrigger, rep, source);
        try {
            if ("weekly".equals(rep)) {
                String wd = wdIn.isEmpty() ? String.valueOf(isoDowOf(effTrigger)) : wdIn;
                task.put("weekdays", wd);
            } else if ("monthly".equals(rep)) {
                int md = mdIn > 0 ? mdIn : dayOfMonthOf(effTrigger);
                task.put("monthday", Math.max(1, Math.min(31, md)));
            }
        } catch (Throwable ignored) {}
        if (!arm(ctx, task)) throw new IllegalStateException("系统未能注册闹钟，原任务未变更");
        if (old != null) all.remove(old);
        all.add(task);
        saveAll(ctx, all);
        if (old != null) disarm(ctx, old);
        return task;
    }

    /** 原子认领：pending→executing（防 alarm 与轮询双触发）。 */
    public static synchronized boolean claim(Context ctx, String id) {
        List<JSONObject> all = loadAll(ctx);
        boolean changed = false;
        for (JSONObject t : all) {
            if (id.equals(t.optString("id")) && "pending".equals(t.optString("status"))
                    && t.optLong("triggerAt", Long.MAX_VALUE) <= System.currentTimeMillis() + 5000L) {
                try { t.put("owner", PROCESS_ID); t.put("status", "executing"); } catch (Throwable ignored) {}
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

    // ---- 重复规则（once / daily / workdays / weekly / monthly）----
    public static String correctRepeat(String repeat) {
        String r = repeat == null ? "" : repeat.trim().toLowerCase();
        if ("daily".equals(r) || "workdays".equals(r) || "weekly".equals(r) || "monthly".equals(r)) return r;
        return "once";
    }

    public static boolean isRepeating(JSONObject t) {
        if (t == null) return false;
        String r = t.optString("repeat", "once");
        return "daily".equals(r) || "workdays".equals(r) || "weekly".equals(r) || "monthly".equals(r);
    }

    private static int isoDow(java.util.Calendar cal) {
        // 1=周一 … 7=周日
        return ((cal.get(java.util.Calendar.DAY_OF_WEEK) + 5) % 7) + 1;
    }

    private static int isoDowOf(long ts) {
        java.util.Calendar c = java.util.Calendar.getInstance();
        c.setTimeInMillis(ts > 0 ? ts : System.currentTimeMillis());
        return isoDow(c);
    }

    private static int dayOfMonthOf(long ts) {
        java.util.Calendar c = java.util.Calendar.getInstance();
        c.setTimeInMillis(ts > 0 ? ts : System.currentTimeMillis());
        return c.get(java.util.Calendar.DAY_OF_MONTH);
    }

    private static java.util.Set<Integer> parseWeekdays(String csv, int fallbackDay) {
        java.util.Set<Integer> set = new java.util.HashSet<>();
        if (csv != null) {
            for (String part : csv.split("[,，\\s]+")) {
                try {
                    int v = Integer.parseInt(part.trim());
                    if (v >= 1 && v <= 7) set.add(v);
                } catch (Throwable ignored) {}
            }
        }
        if (set.isEmpty()) set.add(Math.max(1, Math.min(7, fallbackDay)));
        return set;
    }

    /** 首次触发对齐：每月几号 / 每周哪几天 / 工作日（on周末）都要落在规则上；once/daily 原样。 */
    public static long normalizeFirstTrigger(String repeat, long triggerAt, String weekdays, int monthday) {
        String r = correctRepeat(repeat);
        long now = System.currentTimeMillis();
        if (triggerAt <= 0) return triggerAt;
        java.util.Calendar cal = java.util.Calendar.getInstance();
        cal.setTimeInMillis(triggerAt);
        int h = cal.get(java.util.Calendar.HOUR_OF_DAY), mi = cal.get(java.util.Calendar.MINUTE), se = cal.get(java.util.Calendar.SECOND);
        if ("monthly".equals(r)) {
            int md = monthday > 0 ? Math.max(1, Math.min(31, monthday)) : cal.get(java.util.Calendar.DAY_OF_MONTH);
            java.util.Calendar cursor = (java.util.Calendar) cal.clone();
            for (int k = 0; k <= 24; k++) {
                java.util.Calendar cand = java.util.Calendar.getInstance();
                cand.clear();
                cand.set(cursor.get(java.util.Calendar.YEAR), cursor.get(java.util.Calendar.MONTH), 1, h, mi, se);
                int last = cand.getActualMaximum(java.util.Calendar.DAY_OF_MONTH);
                cand.set(java.util.Calendar.DAY_OF_MONTH, Math.min(md, last));
                if (cand.getTimeInMillis() > now + 5000L) return cand.getTimeInMillis();
                cursor.add(java.util.Calendar.MONTH, 1);
            }
            return triggerAt;
        }
        if ("weekly".equals(r)) {
            if (weekdays != null && !weekdays.trim().isEmpty()) {
                java.util.Set<Integer> set = parseWeekdays(weekdays, isoDow(cal));
                if (triggerAt > now + 5000L && set.contains(isoDow(cal))) return triggerAt;
                java.util.Calendar cursor = (java.util.Calendar) cal.clone();
                for (int k = 0; k < 15; k++) {
                    if (cursor.getTimeInMillis() > now + 5000L && set.contains(isoDow(cursor))) return cursor.getTimeInMillis();
                    cursor.add(java.util.Calendar.DAY_OF_YEAR, 1);
                }
            }
            return triggerAt;
        }
        if ("workdays".equals(r)) {
            java.util.Calendar cursor = (java.util.Calendar) cal.clone();
            for (int k = 0; k < 10; k++) {
                int dow = cursor.get(java.util.Calendar.DAY_OF_WEEK);
                if (cursor.getTimeInMillis() > now + 5000L
                        && dow != java.util.Calendar.SATURDAY && dow != java.util.Calendar.SUNDAY) return cursor.getTimeInMillis();
                cursor.add(java.util.Calendar.DAY_OF_YEAR, 1);
            }
            return triggerAt;
        }
        return triggerAt;
    }

    /** 算下一次触发时间（严格晚于现在）；baseTriggerAt 为上一次的触发时刻，保留其时分。 */
    public static long nextFutureForRepeat(JSONObject t, long baseTriggerAt) {
        String r = t == null ? "once" : t.optString("repeat", "once");
        long now = System.currentTimeMillis();
        java.util.Calendar cal = java.util.Calendar.getInstance();
        cal.setTimeInMillis(baseTriggerAt > 0L ? baseTriggerAt : now);
        if ("workdays".equals(r)) {
            cal.add(java.util.Calendar.DAY_OF_YEAR, 1);
            for (int i = 0; i < 40; i++) {
                if (cal.getTimeInMillis() > now + 5000L) {
                    int dow = cal.get(java.util.Calendar.DAY_OF_WEEK);
                    if (dow != java.util.Calendar.SATURDAY && dow != java.util.Calendar.SUNDAY) return cal.getTimeInMillis();
                }
                cal.add(java.util.Calendar.DAY_OF_YEAR, 1);
            }
            return cal.getTimeInMillis();
        }
        if ("weekly".equals(r)) {
            java.util.Set<Integer> days = parseWeekdays(t.optString("weekdays", ""), isoDow(cal));
            cal.add(java.util.Calendar.DAY_OF_YEAR, 1);
            for (int i = 0; i < 22; i++) {
                if (days.contains(isoDow(cal)) && cal.getTimeInMillis() > now + 5000L) return cal.getTimeInMillis();
                cal.add(java.util.Calendar.DAY_OF_YEAR, 1);
            }
            return cal.getTimeInMillis();
        }
        if ("monthly".equals(r)) {
            int md = t.optInt("monthday", 0);
            if (md <= 0) md = cal.get(java.util.Calendar.DAY_OF_MONTH);
            md = Math.max(1, Math.min(31, md));
            int hour = cal.get(java.util.Calendar.HOUR_OF_DAY), minute = cal.get(java.util.Calendar.MINUTE), sec = cal.get(java.util.Calendar.SECOND);
            java.util.Calendar cursor = java.util.Calendar.getInstance();
            cursor.setTimeInMillis(cal.getTimeInMillis());
            for (int k = 0; k <= 30; k++) {
                java.util.Calendar cand = java.util.Calendar.getInstance();
                cand.clear();
                cand.set(cursor.get(java.util.Calendar.YEAR), cursor.get(java.util.Calendar.MONTH), 1, hour, minute, sec);
                int last = cand.getActualMaximum(java.util.Calendar.DAY_OF_MONTH);
                cand.set(java.util.Calendar.DAY_OF_MONTH, Math.min(md, last));
                if (cand.getTimeInMillis() > now + 5000L) return cand.getTimeInMillis();
                cursor.add(java.util.Calendar.MONTH, 1);
            }
            return cal.getTimeInMillis();
        }
        // daily（默认）：顺延到下一个未来的同一时刻
        while (cal.getTimeInMillis() <= now + 5000L) {
            cal.add(java.util.Calendar.DAY_OF_YEAR, 1);
        }
        return cal.getTimeInMillis();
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

    private static void writeRunFields(JSONObject t, boolean success, String summary, long durationMs, List<String> logs) {
        try {
            t.put("lastRunAt", System.currentTimeMillis());
            t.put("lastDurationMs", Math.max(0L, durationMs));
            t.put("lastOk", success);
            t.put("lastFailed", !success);
            if (summary != null && !summary.trim().isEmpty()) {
                t.put("lastSummary", summary.trim());
            }
            if (logs != null && !logs.isEmpty()) {
                JSONArray arr = new JSONArray();
                int start = Math.max(0, logs.size() - 15);
                for (int i = start; i < logs.size(); i++) arr.put(logs.get(i));
                t.put("lastLogs", arr);
            }
        } catch (Throwable ignored) {}
    }

    /** 触发完成后的统一收尾：daily 自动顺延到下一个未来同一时刻并重新注册，once 标记 done。 */
    public static synchronized void completeOrReschedule(Context ctx, String id, boolean success) {
        completeOrReschedule(ctx, id, success, "", 0L, null);
    }

    public static synchronized void completeOrReschedule(
            Context ctx, String id, boolean success, String summary, long durationMs, List<String> logs) {
        List<JSONObject> all = loadAll(ctx);
        JSONObject rearmTarget = null;
        boolean changed = false;
        for (JSONObject t : all) {
            if (!id.equals(t.optString("id"))) continue;
            if (!"executing".equals(t.optString("status"))) return;
            t.remove("owner");
            writeRunFields(t, success, summary, durationMs, logs);
            try {
                if (isRepeating(t)) {
                    long next = nextFutureForRepeat(t, t.optLong("triggerAt", System.currentTimeMillis()));
                    t.put("triggerAt", next);
                    t.put("status", "pending");
                    rearmTarget = t;
                } else {
                    t.put("status", success ? "done" : "failed");
                }
                changed = true;
            } catch (Throwable ignored) {}
        }
        if (changed) {
            saveAll(ctx, all);
            if (rearmTarget != null && !arm(ctx, rearmTarget)) setStatus(ctx, id, "failed");
        }
    }

    /** 仅记录试跑结果与日志，不改动原有的定时状态与下次触发时间。 */
    public static synchronized void recordRunResult(
            Context ctx, String id, boolean success, String summary, long durationMs, List<String> logs) {
        List<JSONObject> all = loadAll(ctx);
        boolean changed = false;
        for (JSONObject t : all) {
            if (!id.equals(t.optString("id"))) continue;
            writeRunFields(t, success, summary, durationMs, logs);
            changed = true;
            break;
        }
        if (changed) saveAll(ctx, all);
    }

    public static synchronized boolean cancel(Context ctx, String id) {
        JSONObject task = get(ctx, id);
        if (task == null || "executing".equals(task.optString("status"))) return false;
        remove(ctx, id);
        return get(ctx, id) == null;
    }

    /** 暂停或恢复定时任务：暂停时取消 AlarmManager 并保留配置；恢复时顺延过期时间并重新注册闹钟。 */
    public static synchronized boolean setPaused(Context ctx, String id, boolean paused) {
        List<JSONObject> all = loadAll(ctx);
        JSONObject target = null;
        for (JSONObject t : all) {
            if (id.equals(t.optString("id"))) { target = t; break; }
        }
        if (target == null) return false;
        String status = target.optString("status");
        if (paused) {
            if (!"pending".equals(status)) return false;
            disarm(ctx, target);
            try { target.put("status", "paused"); } catch (Throwable ignored) {}
            saveAll(ctx, all);
            return true;
        } else {
            if (!"paused".equals(status)) return false;
            long now = System.currentTimeMillis();
            long trig = target.optLong("triggerAt", 0L);
            try {
                if (trig <= now + 5000L) {
                    if (isRepeating(target)) {
                        target.put("triggerAt", nextFutureForRepeat(target, trig));
                    } else {
                        target.put("triggerAt", now + 60_000L);
                    }
                }
                target.put("status", "pending");
            } catch (Throwable ignored) {}
            saveAll(ctx, all);
            arm(ctx, target);
            return true;
        }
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
            if (trig <= now && isRepeating(t)) {
                try {
                    t.put("triggerAt", nextFutureForRepeat(t, trig));
                    changed = true;
                } catch (Throwable ignored) {}
            }
            if (t.optLong("triggerAt", 0L) > now) {
                if (!arm(ctx, t)) {
                    try { t.put("status", "failed"); changed = true; } catch (org.json.JSONException ignored) {}
                }
            }
        }
        if (changed) saveAll(ctx, all);
    }

    private static PendingIntent buildOpenTaskIntent(Context ctx, String taskId) {
        Intent open = new Intent(ctx, MainActivity.class)
                .setAction(Intent.ACTION_VIEW)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP)
                .putExtra("pocket_navigate", "sched")
                .putExtra("pocket_sched_id", taskId == null ? "" : taskId);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT
                | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0);
        int req = ("sched_open_" + (taskId == null ? "" : taskId)).hashCode();
        return PendingIntent.getActivity(ctx, req, open, flags);
    }

    // ---- 提醒型触发（type=notify）----

    public static boolean postNotify(Context ctx, JSONObject task) {
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null || !nm.areNotificationsEnabled()) return false;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel ch = new NotificationChannel(CHANNEL_NOTIFY, "定时提醒",
                    NotificationManager.IMPORTANCE_HIGH);
            ch.setDescription("到点提醒（闹钟告知）");
            ch.setSound(null, null);
            ch.enableVibration(true);
            nm.createNotificationChannel(ch);
            NotificationChannel actual = nm.getNotificationChannel(CHANNEL_NOTIFY);
            if (actual == null || actual.getImportance() == NotificationManager.IMPORTANCE_NONE) return false;
        }
        String taskId = task.optString("id", "");
        Notification n = new NotificationCompat.Builder(ctx, CHANNEL_NOTIFY)
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle("定时提醒 · 口袋妖怪")
                .setContentText(task.optString("goal", "时间到了"))
                .setStyle(new NotificationCompat.BigTextStyle().bigText(task.optString("goal", "")))
                .setContentIntent(buildOpenTaskIntent(ctx, taskId))
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setCategory(NotificationCompat.CATEGORY_ALARM)
                .setAutoCancel(true)
                .setDefaults(NotificationCompat.DEFAULT_SOUND | NotificationCompat.DEFAULT_VIBRATE)
                .build();
        try {
            nm.notify(("sched_" + taskId).hashCode(), n);
            return true;
        } catch (Throwable ignored) { return false; }
    }

    /** 执行型定时任务完成/失败后发一条可点击的通知，点进去直接打开该任务详情与日志。 */
    public static void postExecutionResultNotify(Context ctx, JSONObject task, boolean ok, String summary) {
        if (ctx == null || task == null) return;
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null || !nm.areNotificationsEnabled()) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel ch = new NotificationChannel(CHANNEL_NOTIFY, "定时提醒",
                    NotificationManager.IMPORTANCE_HIGH);
            ch.setDescription("到点提醒与定时任务执行结果");
            nm.createNotificationChannel(ch);
        }
        String taskId = task.optString("id", "");
        String title = ok ? "定时任务已完成 · 点击查看详情" : "定时任务执行失败 · 点击查看日志";
        String body = (summary == null || summary.trim().isEmpty())
                ? task.optString("goal", "定时任务")
                : summary.trim();
        Notification n = new NotificationCompat.Builder(ctx, CHANNEL_NOTIFY)
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
                .setContentIntent(buildOpenTaskIntent(ctx, taskId))
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setAutoCancel(true)
                .build();
        try {
            nm.notify(("sched_res_" + taskId).hashCode(), n);
        } catch (Throwable ignored) {}
    }
}
