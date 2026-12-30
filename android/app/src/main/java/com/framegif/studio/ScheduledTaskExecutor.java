package com.framegif.studio;

import android.content.Context;
import android.util.Log;
import org.json.JSONObject;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/**
 * 定时任务的 Agent 执行器（进程级单例）。
 * 接收器/前台服务路径没有 WebView 桥——直接使用原生 Agent 内核（NativePhoneAgentRunner，
 * 纯 Java：无障碍读屏 + HTTP 规划 + 动作执行，与 WebView 无关），悬浮条/通知照常工作。
 */
public final class ScheduledTaskExecutor {
    private static volatile NativePhoneAgentRunner sRunner = null;
    private static final Object LOCK = new Object();
    private static volatile java.util.List<String> sActiveTraces = null;

    static final class RunResult {
        final boolean ok;
        final String summary;
        final long durationMs;
        final java.util.List<String> traces;
        RunResult(boolean ok, String summary, long durationMs, java.util.List<String> traces) {
            this.ok = ok;
            this.summary = summary == null ? "" : summary;
            this.durationMs = Math.max(0L, durationMs);
            this.traces = traces == null ? java.util.Collections.emptyList() : traces;
        }
    }

    private static final String TAG = "SchedAgent";

    private ScheduledTaskExecutor() {}

    private static NativePhoneAgentRunner runner(Context ctx) {
        synchronized (LOCK) {
            if (sRunner == null) {
                sRunner = new NativePhoneAgentRunner(ctx.getApplicationContext(),
                        new NativePhoneAgentRunner.Listener() {
                            @Override public void onStatus(String caption, String state) { Log.i(TAG, "status: " + caption + " [" + state + "]"); }
                            @Override public void onTrace(String line) {
                                Log.i(TAG, "trace: " + line);
                                java.util.List<String> buf = sActiveTraces;
                                if (buf != null && line != null && !line.trim().isEmpty()) {
                                    synchronized (buf) {
                                        if (buf.size() < 24) buf.add(line.trim());
                                    }
                                }
                            }
                            @Override public void onRequestListen(boolean manual) { /* 定时执行完成后不回麦克风 */ }
                            @Override public void onStopListen() { /* 由内核 stopSession 触发 */ }
                            @Override public void onSessionEnded(String reason) { /* 静默收场 */ }
                        });
            }
            return sRunner;
        }
    }

    public static boolean isRunning() {
        NativePhoneAgentRunner r = sRunner;
        return r != null && r.isRunningTask();
    }

    public static boolean stopRunning() {
        NativePhoneAgentRunner r = sRunner;
        if (r == null || !r.isRunningTask()) return false;
        r.stopSession("scheduled_cancel");
        return true;
    }

    /** Execute one job at a time so completion callbacks cannot overwrite each other. */
    public static synchronized boolean run(Context ctx, String goal) {
        return runDetailed(ctx, goal).ok;
    }

    public static synchronized RunResult runDetailed(Context ctx, String goal) {
        long t0 = android.os.SystemClock.elapsedRealtime();
        if (goal == null || goal.trim().isEmpty()) {
            return new RunResult(false, "任务目标为空", 0L, null);
        }
        NativePhoneAgentRunner r = runner(ctx);
        if (r.isRunningTask() || PhoneAgentPlugin.isInteractiveTaskRunning()) {
            return new RunResult(false, "手机助手正在执行其他任务，本次跳过", 0L, null);
        }
        if (PhoneAgentAccessibilityService.getInstance() == null) {
            return new RunResult(false, "无障碍服务未开启或被系统省电暂停", 0L, null);
        }
        r.clearPlannerOverride();
        // 用「流式对话」配置的接口/模型给原生内核（定时任务没有 WebView 桥，取不到 JS 的 planner 参数）
        try {
            android.content.SharedPreferences sp = ctx.getApplicationContext()
                    .getSharedPreferences("pocket_planner", Context.MODE_PRIVATE);
            String pu = sp.getString("url", ""), pk = sp.getString("key", ""), pm = sp.getString("model", "");
            boolean pv = sp.getBoolean("vision", true);
            if (!pu.isEmpty() && !pk.isEmpty() && !pm.isEmpty()) r.setPlannerOverride(pu, pk, pm, pv);
            Log.i(TAG, "planner: url=" + (pu.isEmpty() ? "(empty)" : "set") + " model=" + pm);
        } catch (Throwable ignored) {}

        final java.util.List<String> traces = new java.util.ArrayList<>();
        sActiveTraces = traces;
        final CountDownLatch finished = new CountDownLatch(1);
        final java.util.concurrent.atomic.AtomicBoolean success = new java.util.concurrent.atomic.AtomicBoolean();
        final java.util.concurrent.atomic.AtomicReference<String> summaryRef = new java.util.concurrent.atomic.AtomicReference<>("");
        r.setGoalResultListener((summary, ok) -> {
            success.set(ok);
            summaryRef.set(summary == null ? "" : summary.trim());
            finished.countDown();
        });
        try {
            r.runGoalScheduled(goal.trim());
            boolean done = finished.await(180, TimeUnit.SECONDS);
            long dur = android.os.SystemClock.elapsedRealtime() - t0;
            if (!done) {
                return new RunResult(false, "执行超时（超过 180 秒未完成）", dur, new java.util.ArrayList<>(traces));
            }
            String sum = summaryRef.get();
            if (sum.isEmpty()) sum = success.get() ? "执行成功" : "执行未完成";
            return new RunResult(success.get(), sum, dur, new java.util.ArrayList<>(traces));
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            return new RunResult(false, "任务被中断", android.os.SystemClock.elapsedRealtime() - t0, new java.util.ArrayList<>(traces));
        } catch (Throwable error) {
            Log.e(TAG, "定时任务启动失败", error);
            String msg = error.getMessage() == null ? error.getClass().getSimpleName() : error.getMessage();
            return new RunResult(false, "启动失败：" + msg, android.os.SystemClock.elapsedRealtime() - t0, new java.util.ArrayList<>(traces));
        } finally {
            sActiveTraces = null;
            r.setGoalResultListener(null);
            if (r.isSessionActive()) r.stopSession("scheduled_end");
            PhoneAgentAccessibilityService svc = PhoneAgentAccessibilityService.getInstance();
            if (svc != null) {
                svc.hideMiniDot();
                svc.hideOverlay();
            }
        }
    }

    /** 按 id 认领并执行（alarm 与轮询双触发去重）。 */
    public static void runById(Context ctx, String taskId) {
        JSONObject task = ScheduledTaskStore.get(ctx, taskId);
        if (task == null || !"pending".equals(task.optString("status"))) return;
        if (!ScheduledTaskStore.claim(ctx, taskId)) return;
        RunResult res = new RunResult(false, "执行异常", 0L, null);
        try {
            if ("notify".equals(task.optString("type"))) {
                long t0 = android.os.SystemClock.elapsedRealtime();
                boolean ok = ScheduledTaskStore.postNotify(ctx, task);
                res = new RunResult(ok, ok ? "已发出提醒通知" : "发送通知失败（请检查通知权限）",
                        android.os.SystemClock.elapsedRealtime() - t0, null);
            } else {
                res = runDetailed(ctx, task.optString("goal", ""));
            }
        } catch (Throwable t) {
            String msg = t.getMessage() == null ? t.getClass().getSimpleName() : t.getMessage();
            res = new RunResult(false, "执行异常：" + msg, 0L, null);
        } finally {
            ScheduledTaskStore.completeOrReschedule(ctx, taskId, res.ok, res.summary, res.durationMs, res.traces);
            if (!"notify".equals(task.optString("type"))) {
                ScheduledTaskStore.postExecutionResultNotify(ctx, task, res.ok, res.summary);
            }
            TaskDiagnosticLogStore.record(ctx.getApplicationContext(), "sched", task.optString("goal", "定时任务"),
                    res.ok, res.summary, System.currentTimeMillis() - Math.max(0L, res.durationMs), res.durationMs, "", res.traces);
        }
    }

    /** 手动「试跑」：执行并将结果/日志写回任务卡片，不改变原有的定时排期状态。 */
    public static void runTestNow(Context ctx, String taskId) {
        JSONObject task = ScheduledTaskStore.get(ctx, taskId);
        if (task == null) return;
        RunResult res;
        if ("notify".equals(task.optString("type"))) {
            long t0 = android.os.SystemClock.elapsedRealtime();
            boolean ok = ScheduledTaskStore.postNotify(ctx, task);
            res = new RunResult(ok, ok ? "试跑：已发出提醒通知" : "试跑失败：请检查通知权限",
                    android.os.SystemClock.elapsedRealtime() - t0, null);
        } else {
            res = runDetailed(ctx, task.optString("goal", ""));
        }
        ScheduledTaskStore.recordRunResult(ctx, taskId, res.ok, res.summary, res.durationMs, res.traces);
    }

    /** 轮询兜底：执行所有到期的 agent 任务 + 发到期的提醒通知。 */
    public static void pollDue(Context ctx0) {
        final Context ctx = ctx0.getApplicationContext();
        long now = System.currentTimeMillis();
        for (JSONObject t : ScheduledTaskStore.loadAll(ctx)) {
            if (!"pending".equals(t.optString("status"))) continue;
            if (t.optLong("triggerAt", Long.MAX_VALUE) > now) continue;
            String id = t.optString("id");
            new Thread(() -> runById(ctx, id), "sched-poll-exec").start();
        }
    }
}
