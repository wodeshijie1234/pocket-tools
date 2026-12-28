package com.framegif.studio;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import org.json.JSONObject;

/**
 * AlarmManager 触发入口：
 * - notify 类型 → 直接发提醒通知（纯提醒）
 * - agent 类型  → 转发到 VoiceAgentForegroundService（前台服务拉起手机助手执行，长任务不超 receiver 10 秒限制）
 * App 被用户清理后台后，AlarmManager 记录仍由系统持有并会拉起进程（配合电池白名单）。
 */
public class ScheduledTaskReceiver extends BroadcastReceiver {
    public static final String ACTION_FIRE = "com.framegif.studio.SCHEDULED_TASK_FIRE";
    public static final String EXTRA_TASK_ID = "scheduled_task_id";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        final Context app = context.getApplicationContext();
        if (Intent.ACTION_BOOT_COMPLETED.equals(action)
                || Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)
                || Intent.ACTION_TIME_CHANGED.equals(action)
                || Intent.ACTION_TIMEZONE_CHANGED.equals(action)) {
            final PendingResult res = goAsync();
            new Thread(() -> {
                try { ScheduledTaskStore.rearmAllPending(app); }
                finally { res.finish(); }
            }, "sched-rearm").start();
            return;
        }
        if (!ScheduledTaskReceiver.ACTION_FIRE.equals(action)) return;
        String id = intent.getStringExtra(EXTRA_TASK_ID);
        if (id == null || id.isEmpty()) return;
        final PendingResult result = goAsync();
        new Thread(() -> {
            try {
                JSONObject task = ScheduledTaskStore.get(app, id);
                if (task == null || !"pending".equals(task.optString("status"))) return;
                if (!ScheduledTaskStore.claim(app, id)) return;
                try {
                    if ("notify".equals(task.optString("type"))) {
                        ScheduledTaskStore.postNotify(app, task);
                    } else {
                        ScheduledTaskExecutor.run(app, task.optString("goal", ""));
                    }
                } finally {
                    ScheduledTaskStore.completeOrReschedule(app, id);
                }
            } finally {
                result.finish();
            }
        }, "sched-task-fire").start();
    }
}
