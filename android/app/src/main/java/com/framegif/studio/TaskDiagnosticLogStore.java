package com.framegif.studio;

import android.content.Context;
import android.os.Build;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.List;
import java.util.Locale;

/**
 * Persistent ring-buffer store of task execution diagnostic logs (voice, chat, scheduled, STT).
 * Stored in app-private files dir so users can inspect, copy, export, and share bug reports from Settings.
 */
public final class TaskDiagnosticLogStore {
    private static final String FILE_NAME = "task_diagnostic_logs_v1.json";
    private static final int MAX_RECORDS = 80;
    private static final int MAX_STEPS_PER_RECORD = 240;
    private static final Object LOCK = new Object();

    private TaskDiagnosticLogStore() {}

    public static String record(Context ctx, String source, String goal, boolean ok,
                                String summary, long startedAt, long durationMs,
                                String pkg, List<String> steps) {
        return upsertGroup(ctx, "", source, goal, ok, summary, startedAt, durationMs, pkg, steps, true);
    }

    /**
     * Upsert a diagnostic log entry grouped by {@code groupId}:
     * - When {@code groupId} matches an existing record, merges/updates that SAME card in place
     *   (preventing 1 chat turn or 1 voice-wake session from exploding into multiple fragmented cards!).
     * - {@code replaceSteps=true} replaces the step list (for final merged chat turn);
     *   {@code replaceSteps=false} appends new steps chronologically (deduping adjacent duplicates).
     */
    public static String upsertGroup(Context ctx, String groupId, String source, String goal, boolean ok,
                                     String summary, long startedAt, long durationMs,
                                     String pkg, List<String> steps, boolean replaceSteps) {
        return upsertGroup(ctx, groupId, source, goal, ok, summary, startedAt, durationMs, pkg, steps, replaceSteps, false);
    }

    public static String upsertGroup(Context ctx, String groupId, String source, String goal, boolean ok,
                                     String summary, long startedAt, long durationMs,
                                     String pkg, List<String> steps, boolean replaceSteps, boolean preserveStatus) {
        if (ctx == null) return "";
        final String gKey = groupId == null ? "" : groupId.trim();
        synchronized (LOCK) {
            try {
                JSONArray arr = loadLocked(ctx);
                long now = System.currentTimeMillis();
                JSONObject existing = null;
                int existingIdx = -1;
                if (!gKey.isEmpty()) {
                    for (int i = 0; i < arr.length(); i++) {
                        JSONObject o = arr.optJSONObject(i);
                        if (o != null && gKey.equals(o.optString("groupId", ""))) {
                            existing = o;
                            existingIdx = i;
                            break;
                        }
                    }
                }

                JSONObject item = existing != null ? existing : new JSONObject();
                String id = existing != null && !existing.optString("id", "").isEmpty()
                        ? existing.optString("id")
                        : ("diag_" + now + "_" + (int) (Math.random() * 900 + 100));
                item.put("id", id);
                if (!gKey.isEmpty()) item.put("groupId", gKey);
                item.put("source", source == null || source.isEmpty() ? "voice" : source);
                String nextGoal = goal == null ? "" : goal.trim();
                String prevGoal = existing == null ? "" : existing.optString("goal", "");
                if (!preserveStatus || prevGoal.isEmpty()) {
                    if (!nextGoal.isEmpty() && (prevGoal.isEmpty() || !nextGoal.startsWith("语音唤醒待命"))) {
                        item.put("goal", nextGoal);
                    } else if (prevGoal.isEmpty()) {
                        item.put("goal", nextGoal);
                    }
                }
                if (!preserveStatus || existing == null) {
                    item.put("ok", ok);
                    if (summary != null && !summary.trim().isEmpty()) {
                        item.put("summary", summary.trim());
                    } else if (!item.has("summary")) {
                        item.put("summary", "");
                    }
                }
                long reqStart = startedAt > 0 ? startedAt : Math.max(0L, now - Math.max(0L, durationMs));
                long start = existing != null && existing.optLong("startedAt", 0L) > 0L
                        ? Math.min(existing.optLong("startedAt"), reqStart) : reqStart;
                item.put("startedAt", start);
                item.put("endedAt", now);
                long computedDur = Math.max(Math.max(0L, durationMs), now - start);
                item.put("durationMs", replaceSteps && durationMs > 0L ? durationMs : computedDur);
                if (pkg != null && !pkg.isEmpty()) item.put("pkg", pkg);
                else if (!item.has("pkg")) item.put("pkg", "");
                item.put("appVersion", BuildConfig.VERSION_NAME + " (" + BuildConfig.VERSION_CODE + ")");
                item.put("device", Build.MANUFACTURER + " " + Build.MODEL + " · Android " + Build.VERSION.RELEASE);

                JSONArray stepArr = new JSONArray();
                if (!replaceSteps && existing != null) {
                    JSONArray prevSteps = existing.optJSONArray("steps");
                    if (prevSteps != null) {
                        for (int i = 0; i < prevSteps.length(); i++) {
                            String ps = prevSteps.optString(i, "");
                            if (!ps.isEmpty()) stepArr.put(ps);
                        }
                    }
                }
                if (steps != null) {
                    String lastStep = stepArr.length() > 0 ? stepArr.optString(stepArr.length() - 1, "") : "";
                    for (int i = 0; i < steps.size(); i++) {
                        String s = steps.get(i);
                        if (s == null || s.trim().isEmpty()) continue;
                        if (s.equals(lastStep)) continue;
                        stepArr.put(s);
                        lastStep = s;
                    }
                }
                if (stepArr.length() > MAX_STEPS_PER_RECORD) {
                    JSONArray trimmed = new JSONArray();
                    int cut = stepArr.length() - MAX_STEPS_PER_RECORD;
                    for (int i = cut; i < stepArr.length(); i++) trimmed.put(stepArr.optString(i));
                    stepArr = trimmed;
                }
                item.put("steps", stepArr);

                JSONArray next = new JSONArray();
                next.put(item);
                for (int i = 0; i < arr.length() && next.length() < MAX_RECORDS; i++) {
                    if (i == existingIdx) continue;
                    JSONObject old = arr.optJSONObject(i);
                    if (old != null) next.put(old);
                }
                saveLocked(ctx, next);
                return id;
            } catch (Throwable ignored) {
                return "";
            }
        }
    }

    public static JSONArray list(Context ctx) {
        if (ctx == null) return new JSONArray();
        synchronized (LOCK) {
            return loadLocked(ctx);
        }
    }

    public static void clear(Context ctx) {
        if (ctx == null) return;
        synchronized (LOCK) {
            try {
                File f = new File(ctx.getFilesDir(), FILE_NAME);
                if (f.exists()) f.delete();
            } catch (Throwable ignored) {}
        }
    }

    public static String formatReport(Context ctx, String onlyId) {
        return formatReport(ctx, onlyId, 0L, 0L);
    }

    public static String formatReport(Context ctx, String onlyId, long sinceMs, long untilMs) {
        JSONArray arr = list(ctx);
        SimpleDateFormat fmt = new SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.CHINA);
        StringBuilder sb = new StringBuilder();
        sb.append("# 口袋妖怪 · 任务日志诊断报告\n");
        sb.append("- 导出时间：").append(fmt.format(new Date())).append("\n");
        if (sinceMs > 0L) {
            sb.append("- 时间范围：").append(fmt.format(new Date(sinceMs)))
              .append(" ~ ").append(fmt.format(new Date(untilMs > 0L ? untilMs : System.currentTimeMillis()))).append("\n");
        }
        sb.append("- 应用版本：v").append(BuildConfig.VERSION_NAME).append(" (").append(BuildConfig.VERSION_CODE).append(")\n");
        sb.append("- 设备信息：").append(Build.MANUFACTURER).append(" ").append(Build.MODEL)
          .append(" / Android ").append(Build.VERSION.RELEASE).append(" (API ").append(Build.VERSION.SDK_INT).append(")\n");
        String wakeSnap = PhoneAgentPlugin.formatWakeDiagnosticsSummary(ctx);
        if (wakeSnap != null && !wakeSnap.isEmpty()) {
            sb.append("\n## 语音唤醒链路快照\n").append(wakeSnap);
            java.util.List<String> wakeTimeline = PhoneAgentPlugin.getWakeTimelineSnapshot();
            if (wakeTimeline != null && !wakeTimeline.isEmpty()) {
                sb.append("- 最近底层链路追踪（").append(wakeTimeline.size()).append(" 条）：\n");
                for (int i = 0; i < wakeTimeline.size(); i++) {
                    sb.append("  ").append(i + 1).append(". ").append(wakeTimeline.get(i)).append("\n");
                }
            }
            sb.append("\n");
        }
        sb.append("\n");

        int count = 0;
        for (int i = 0; i < arr.length(); i++) {
            JSONObject it = arr.optJSONObject(i);
            if (it == null) continue;
            if (onlyId != null && !onlyId.isEmpty() && !onlyId.equals(it.optString("id"))) continue;
            long stAt = it.optLong("startedAt", 0L);
            if (onlyId == null || onlyId.isEmpty()) {
                if (sinceMs > 0L && stAt < sinceMs) continue;
                if (untilMs > 0L && stAt > untilMs) continue;
            }
            count++;
            String src = sourceLabel(it.optString("source"));
            String st = it.optBoolean("ok") ? "成功" : "失败";
            long dur = it.optLong("durationMs", 0L);
            String durTxt = dur >= 1000 ? String.format(Locale.CHINA, "%.2fs", dur / 1000.0) : (dur + "ms");
            sb.append("## #").append(count).append(" [").append(st).append("] [").append(src).append("] ")
              .append(it.optString("goal", "(无标题)")).append("\n");
            sb.append("- 时间：").append(fmt.format(new Date(it.optLong("startedAt", System.currentTimeMillis()))))
              .append(" · 耗时：").append(durTxt);
            String pkg = it.optString("pkg", "");
            if (!pkg.isEmpty()) sb.append(" · 页面：").append(pkg);
            sb.append("\n");
            String summary = it.optString("summary", "");
            if (!summary.isEmpty()) sb.append(it.optBoolean("ok") ? "- 结果：" : "- 失败原因：").append(summary).append("\n");
            JSONArray steps = it.optJSONArray("steps");
            if (steps != null && steps.length() > 0) {
                sb.append("- 操作日志（").append(steps.length()).append(" 条）：\n");
                for (int j = 0; j < steps.length(); j++) {
                    sb.append("  ").append(j + 1).append(". ").append(steps.optString(j)).append("\n");
                }
            }
            sb.append("\n");
        }
        if (count == 0) {
            sb.append("（暂无任务操作日志）\n");
        }
        return sb.toString();
    }

    private static String sourceLabel(String src) {
        if ("chat".equals(src)) return "对话链路";
        if ("sched".equals(src)) return "定时任务";
        if ("stt".equals(src) || "wake".equals(src) || "voice".equals(src)) return "语音唤醒链路";
        return "语音唤醒链路";
    }

    private static JSONArray loadLocked(Context ctx) {
        try {
            File f = new File(ctx.getFilesDir(), FILE_NAME);
            if (!f.exists() || f.length() <= 0) return new JSONArray();
            byte[] buf = new byte[(int) Math.min(f.length(), 4 * 1024 * 1024)];
            try (FileInputStream in = new FileInputStream(f)) {
                int off = 0, n;
                while (off < buf.length && (n = in.read(buf, off, buf.length - off)) > 0) off += n;
                String s = new String(buf, 0, off, StandardCharsets.UTF_8);
                return new JSONArray(s);
            }
        } catch (Throwable ignored) {
            return new JSONArray();
        }
    }

    private static void saveLocked(Context ctx, JSONArray arr) {
        try {
            File f = new File(ctx.getFilesDir(), FILE_NAME);
            byte[] data = arr.toString().getBytes(StandardCharsets.UTF_8);
            try (FileOutputStream out = new FileOutputStream(f, false)) {
                out.write(data);
                out.flush();
            }
        } catch (Throwable ignored) {}
    }
}
