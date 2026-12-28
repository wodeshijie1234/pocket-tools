package com.framegif.studio;

import android.content.Context;

/**
 * 定时任务的 Agent 执行器（进程级单例）。
 * 接收器/前台服务路径没有 WebView 桥——直接使用原生 Agent 内核（NativePhoneAgentRunner，
 * 纯 Java：无障碍读屏 + HTTP 规划 + 动作执行，与 WebView 无关），悬浮条/通知照常工作。
 */
public final class ScheduledTaskExecutor {
    private static volatile NativePhoneAgentRunner sRunner = null;
    private static final Object LOCK = new Object();

    private ScheduledTaskExecutor() {}

    private static NativePhoneAgentRunner runner(Context ctx) {
        synchronized (LOCK) {
            if (sRunner == null) {
                sRunner = new NativePhoneAgentRunner(ctx.getApplicationContext(),
                        new NativePhoneAgentRunner.Listener() {
                            @Override public void onStatus(String caption, String state) { /* 悬浮条/通知已由内核直接处理 */ }
                            @Override public void onTrace(String line) { /* 定时执行无 JS 监听，忽略 */ }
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
        r.runGoalOneShot(goal.trim());
    }
}
