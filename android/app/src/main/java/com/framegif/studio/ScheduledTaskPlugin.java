package com.framegif.studio;

import android.content.Context;
import android.content.Intent;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import org.json.JSONObject;

/**
 * 定时任务 JS 桥：
 * - schedule({goal, type:'agent'|'notify', triggerAt, repeat:'once'|'daily', source}) → {ok, id, triggerAt}
 * - list() → {tasks:[...]}
 * - cancel(id) → {ok}
 */
@CapacitorPlugin(name = "ScheduledTask")
public class ScheduledTaskPlugin extends Plugin {

    @PluginMethod
    public void schedule(PluginCall call) {
        String goal = call.getString("goal", "").trim();
        if (goal.isEmpty()) {
            call.reject("任务目标为空");
            return;
        }
        String type = call.getString("type", "agent");
        String repeat = ScheduledTaskStore.correctRepeat(call.getString("repeat", "once"));
        String source = call.getString("source", "chat");
        try {
            JSONObject data = call.getData();
            String request = data.optString("request", "");
            // 只要任务包含真实手机操作（如打开备忘录写内容、发微信/短信、设置系统闹钟），绝不允许被模型降级成纯通知 notify！
            if ("notify".equals(type) && (FileDelivery.hasRealPhoneAction(goal) || FileDelivery.hasRealPhoneAction(request))) {
                type = "agent";
            }
            if (!"notify".equals(type)) {
                goal = FileDelivery.stripLeadingWhen(goal);
            }
            if ("chat".equals(source) && !request.isEmpty()) {
                if (!FileDelivery.validSchedule(request, goal, "notify".equals(type)))
                    throw new IllegalArgumentException("未能核对定时指令、目标或收件人（request=" + request + " / goal=" + goal + "），未创建任务");
                if (request.matches("(?s).*(工作日).*")) repeat = "workdays";
                else if (request.matches("(?s).*(每周|每星期|每礼拜).*")) repeat = "weekly";
                else if (request.matches("(?s).*(每月|每个月).*")) repeat = "monthly";
                else repeat = request.matches("(?s).*(每天|每日).*") ? "daily" : "once";
            }
            long triggerAt = TaskTime.resolve(data.optString("time", ""), data.optDouble("delayMinutes", 0),
                    data.optLong("triggerAt", 0), data.optInt("dayOffset", -1), data.optString("request", ""),
                    !"once".equals(repeat), java.time.ZonedDateTime.now());
            String weekdays = data.optString("weekdays", "").trim();
            int monthday = data.optInt("monthday", 0);
            if ("chat".equals(source)) {
                String req = data.optString("request", "");
                if (weekdays.isEmpty() && "weekly".equals(repeat)) weekdays = parseWeekdaysFromText(req);
                if (monthday <= 0 && "monthly".equals(repeat)) {
                    java.util.regex.Matcher mm = java.util.regex.Pattern.compile("每(?:个)?月\\s*(\\d{1,2})\\s*[号日]").matcher(req);
                    if (mm.find()) {
                        try { monthday = Integer.parseInt(mm.group(1)); } catch (Throwable ignored) {}
                    }
                }
            }
            JSONObject task = ScheduledTaskStore.replaceOrAdd(getContext(), data.optString("replaceId", ""),
                    goal, type, triggerAt, repeat, weekdays, monthday, source);
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("id", task.optString("id"));
            ret.put("triggerAt", task.optLong("triggerAt"));
            ret.put("exactAllowed", exactAllowed());
            call.resolve(ret);
        } catch (Throwable t) {
            String errMsg = t.getMessage() == null ? "创建失败" : t.getMessage();
            TaskDiagnosticLogStore.record(getContext().getApplicationContext(), "sched", goal, false, errMsg,
                    System.currentTimeMillis(), 0L, "",
                    java.util.Arrays.asList("来源=" + source + " 类型=" + type, "参数=" + String.valueOf(call.getData()), "错误=" + errMsg));
            JSObject err = new JSObject();
            err.put("ok", false);
            err.put("error", errMsg);
            call.resolve(err);
        }
    }

    @PluginMethod
    public void list(PluginCall call) {
        JSArray tasks = new JSArray();
        for (JSONObject t : ScheduledTaskStore.loadAll(getContext())) {
            tasks.put(t);
        }
        JSObject ret = new JSObject();
        ret.put("tasks", tasks);
        call.resolve(ret);
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        String id = call.getString("id", "");
        boolean ok = ScheduledTaskStore.cancel(getContext(), id);
        JSObject ret = new JSObject();
        ret.put("ok", ok);
        call.resolve(ret);
    }

    @PluginMethod
    public void remove(PluginCall call) {
        String id = call.getString("id", "");
        boolean ok = ScheduledTaskStore.cancel(getContext(), id);
        JSObject ret = new JSObject();
        ret.put("ok", ok);
        call.resolve(ret);
    }

    @PluginMethod
    public void pause(PluginCall call) {
        String id = call.getString("id", "");
        boolean ok = ScheduledTaskStore.setPaused(getContext(), id, true);
        JSObject ret = new JSObject();
        ret.put("ok", ok);
        call.resolve(ret);
    }

    @PluginMethod
    public void resume(PluginCall call) {
        String id = call.getString("id", "");
        boolean ok = ScheduledTaskStore.setPaused(getContext(), id, false);
        JSObject ret = new JSObject();
        ret.put("ok", ok);
        call.resolve(ret);
    }

    @PluginMethod
    public void runNow(PluginCall call) {
        final String id = call.getString("id", "");
        final Context app = getContext().getApplicationContext();
        final JSONObject task = ScheduledTaskStore.get(app, id);
        if (task == null || "cancelled".equals(task.optString("status"))) {
            JSObject err = new JSObject();
            err.put("ok", false);
            err.put("error", "任务不存在");
            call.resolve(err);
            return;
        }
        final boolean isNotify = "notify".equals(task.optString("type"));
        if (!isNotify) {
            if (ScheduledTaskExecutor.isRunning() || PhoneAgentPlugin.isInteractiveTaskRunning()) {
                JSObject err = new JSObject();
                err.put("ok", false);
                err.put("error", "手机助手正在执行其他任务，请稍后再试跑");
                call.resolve(err);
                return;
            }
            if (PhoneAgentAccessibilityService.getInstance() == null) {
                JSObject err = new JSObject();
                err.put("ok", false);
                err.put("error", "无障碍服务未开启，请先在「设置 → 系统与授权管理」开启");
                call.resolve(err);
                return;
            }
            try {
                Intent svcIntent = new Intent(app, VoiceAgentForegroundService.class)
                        .setAction(VoiceAgentForegroundService.ACTION_RUN_SCHEDULED)
                        .putExtra(VoiceAgentForegroundService.EXTRA_SCHEDULED_TEST_ID, id);
                if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.O) app.startForegroundService(svcIntent);
                else app.startService(svcIntent);
            } catch (Throwable t) {
                new Thread(() -> {
                    try { ScheduledTaskExecutor.runTestNow(app, id); }
                    catch (Throwable ignored) {}
                }, "sched-test-run").start();
            }
        } else {
            new Thread(() -> {
                try { ScheduledTaskExecutor.runTestNow(app, id); }
                catch (Throwable ignored) {}
            }, "sched-test-notify").start();
        }
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void exactAlarmStatus(PluginCall call) {
        boolean allowed = true;
        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.S) {
            android.app.AlarmManager am = (android.app.AlarmManager) getContext().getSystemService(Context.ALARM_SERVICE);
            allowed = am != null && am.canScheduleExactAlarms();
        }
        JSObject ret = new JSObject();
        ret.put("exactAllowed", allowed);
        ret.put("needsUserGrant", android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.S && !allowed);
        call.resolve(ret);
    }

    @PluginMethod
    public void openExactAlarmSettings(PluginCall call) {
        try {
            Intent i = new Intent(android.provider.Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM);
            i.setData(android.net.Uri.parse("package:" + getContext().getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
            JSObject ret = new JSObject();
            ret.put("ok", true);
            call.resolve(ret);
        } catch (Throwable t) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("error", "无法打开精确闹钟设置");
            call.resolve(ret);
        }
    }

    private boolean exactAllowed() {
        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.S) {
            android.app.AlarmManager am = (android.app.AlarmManager) getContext().getSystemService(Context.ALARM_SERVICE);
            return am != null && am.canScheduleExactAlarms();
        }
        return true;
    }
    private static int cnWeekday(String c) {
        if (c == null) return 0;
        switch (c) {
            case "一": return 1;
            case "二": return 2;
            case "三": return 3;
            case "四": return 4;
            case "五": return 5;
            case "六": return 6;
            case "日": case "天": return 7;
            default: return 0;
        }
    }

    private static String parseWeekdaysFromText(String req) {
        if (req == null || req.isEmpty()) return "";
        java.util.TreeSet<Integer> set = new java.util.TreeSet<>();
        java.util.regex.Matcher m = java.util.regex.Pattern.compile("(?:周|星期|礼拜)([一二三四五六日天])").matcher(req);
        while (m.find()) {
            int v = cnWeekday(m.group(1));
            if (v > 0) set.add(v);
        }
        if (set.isEmpty()) {
            java.util.regex.Matcher m2 = java.util.regex.Pattern.compile("每(?:周|星期|礼拜)\\s*([一二三四五六日天、,，和及\\s]+)").matcher(req);
            if (m2.find()) {
                for (char ch : m2.group(1).toCharArray()) {
                    int v = cnWeekday(String.valueOf(ch));
                    if (v > 0) set.add(v);
                }
            }
        }
        StringBuilder sb = new StringBuilder();
        for (int v : set) { if (sb.length() > 0) sb.append(','); sb.append(v); }
        return sb.toString();
    }

}
