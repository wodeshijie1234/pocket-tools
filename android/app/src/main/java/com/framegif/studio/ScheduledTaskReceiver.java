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
        if (intent == null || !ScheduledTaskReceiver.ACTION_FIRE.equals(intent.getAction())) return;
        String id = intent.getStringExtra(EXTRA_TASK_ID);
        if (id == null || id.isEmpty()) return;
        final PendingResult result = goAsync();
        final Context app = context.getApplicationContext();
        new Thread(() -> {
            try {
                JSONObject task = ScheduledTaskStore.get(app, id);
                if (task == null || !"pending".equals(task.optString("status"))) return;
                if ("daily".equals(task.optString("repeat"))) {
                    ScheduledTaskStore.rescheduleDaily(app, task);
                }
                ScheduledTaskStore.setStatus(app, id, "done");
                if ("notify".equals(task.optString("type"))) {
                    ScheduledTaskStore.postNotify(app, task);
                    return;
                }
                // agent 类型：转发前台服务执行（服务保活 + 悬浮条展示 + 完整 Agent 内核）
                Intent svc = new Intent(app, VoiceAgentForegroundService.class);
                svc.setAction(VoiceAgentForegroundService.ACTION_RUN_SCHEDULED);
                svc.putExtra(VoiceAgentForegroundService.EXTRA_SCHEDULED_GOAL, task.optString("goal", ""));
                if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.O) {
                    app.startForegroundService(svc);
                } else {
                    app.startService(svc);
                }
            } finally {
                result.finish();
            }
        }, "sched-task-fire").start();
    }
}
