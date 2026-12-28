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

    private static final String TAG = "SchedAgent";

    private ScheduledTaskExecutor() {}

    private static NativePhoneAgentRunner runner(Context ctx) {
        synchronized (LOCK) {
            if (sRunner == null) {
                sRunner = new NativePhoneAgentRunner(ctx.getApplicationContext(),
                        new NativePhoneAgentRunner.Listener() {
                            @Override public void onStatus(String caption, String state) { Log.i(TAG, "status: " + caption + " [" + state + "]"); }
                            @Override public void onTrace(String line) { Log.i(TAG, "trace: " + line); }
                            @Override public void onRequestListen() { /* 定时执行完成后不回麦克风 */ }
                            @Override public void onStopListen() { /* 由内核 stopSession 触发 */ }
                            @Override public void onSessionEnded(String reason) { /* 静默收场 */ }
                        });
            }
            return sRunner;
        }
    }

    /** 到点执行一条任务（one-shot：后台静默 + 悬浮条展示 + 完成后 done 卡片）。 */
    public static void run(Context ctx, String goal) {
        if (goal == null || goal.trim().isEmpty()) return;
        NativePhoneAgentRunner r = runner(ctx);
        // 若手机助手正忙（上一个任务还在跑），静默排队到其空闲（最多 60 秒）。
        int waited = 0;
        while (r.isRunningTask() && waited < 60000) {
            try { Thread.sleep(500L); } catch (InterruptedException ignored) { return; }
            waited += 500;
        }
        // 用「流式对话」配置的接口/模型给原生内核（定时任务没有 WebView 桥，取不到 JS 的 planner 参数）
        try {
            android.content.SharedPreferences sp = ctx.getApplicationContext()
                    .getSharedPreferences("pocket_planner", Context.MODE_PRIVATE);
            String pu = sp.getString("url", ""), pk = sp.getString("key", ""), pm = sp.getString("model", "");
            boolean pv = sp.getBoolean("vision", true);
            if (!pu.isEmpty() && !pk.isEmpty() && !pm.isEmpty()) r.setPlannerOverride(pu, pk, pm, pv);
            Log.i(TAG, "planner: url=" + (pu.isEmpty() ? "(empty)" : "set") + " model=" + pm);
        } catch (Throwable ignored) {}

        final CountDownLatch finished = new CountDownLatch(1);
        r.setGoalResultListener((summary, ok) -> {
            Log.i(TAG, "goalResult ok=" + ok + " summary=" + summary);
            finished.countDown();
        });
        Log.i(TAG, "run start: " + goal.trim());
        try {
            r.runGoalScheduled(goal.trim());
        } catch (Throwable t) {
            Log.e(TAG, "run failed", t);
            r.setGoalResultListener(null);
            return;
        }
        try {
            boolean done = finished.await(180, TimeUnit.SECONDS);
            Log.i(TAG, "run end: finished=" + done);
        } catch (InterruptedException ignored) { }
        r.setGoalResultListener(null);
    }

    /** 按 id 认领并执行（alarm 与轮询双触发去重）。 */
    public static void runById(Context ctx, String taskId) {
        JSONObject task = ScheduledTaskStore.get(ctx, taskId);
        if (task == null || !"pending".equals(task.optString("status"))) return;
        if (!ScheduledTaskStore.claim(ctx, taskId)) return;
        try {
            if ("notify".equals(task.optString("type"))) {
                ScheduledTaskStore.postNotify(ctx, task);
            } else {
                run(ctx, task.optString("goal", ""));
            }
        } finally {
            ScheduledTaskStore.completeOrReschedule(ctx, taskId);
        }
    }

    /** 轮询兜底：执行所有到期的 agent 任务 + 发到期的提醒通知。 */
    public static void pollDue(Context ctx0) {
        final Context ctx = ctx0.getApplicationContext();
        long now = System.currentTimeMillis();
        for (JSONObject t : ScheduledTaskStore.loadAll(ctx)) {
            if (!"pending".equals(t.optString("status"))) continue;
            if (t.optLong("triggerAt", Long.MAX_VALUE) > now) continue;
            String id = t.optString("id");
            String type = t.optString("type", "agent");
            if (!ScheduledTaskStore.claim(ctx, id)) continue;
            if ("notify".equals(type)) {
                try {
                    ScheduledTaskStore.postNotify(ctx, t);
                } finally {
                    ScheduledTaskStore.completeOrReschedule(ctx, id);
                }
            } else {
                // 后台线程执行：pollDue 由无障碍服务主线程调用，不能阻塞（最长 180s）
                final String fGoal = t.optString("goal", "");
                final String fId = id;
                new Thread(() -> {
                    try {
                        run(ctx, fGoal);
                    } finally {
                        ScheduledTaskStore.completeOrReschedule(ctx, fId);
                    }
                }, "sched-poll-exec").start();
            }
        }
    }
}
