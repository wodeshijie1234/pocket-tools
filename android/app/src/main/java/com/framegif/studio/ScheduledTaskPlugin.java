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
        String repeat = call.getString("repeat", "once");
        String source = call.getString("source", "chat");
        try {
            JSONObject data = call.getData();
            String request = data.optString("request", "");
            if ("chat".equals(source) && !request.isEmpty()) {
                if (!FileDelivery.validSchedule(request, goal, "notify".equals(type)))
                    throw new IllegalArgumentException("未能核对定时指令、目标或收件人，未创建任务");
                repeat = request.matches("(?s).*(每天|每日).*") ? "daily" : "once";
            }
            long triggerAt = TaskTime.resolve(data.optString("time", ""), data.optDouble("delayMinutes", 0),
                    data.optLong("triggerAt", 0), data.optInt("dayOffset", -1), data.optString("request", ""),
                    "daily".equals(repeat), java.time.ZonedDateTime.now());
            JSONObject task = ScheduledTaskStore.replaceOrAdd(getContext(), data.optString("replaceId", ""),
                    goal, type, triggerAt, repeat, source);
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("id", task.optString("id"));
            ret.put("triggerAt", task.optLong("triggerAt"));
            ret.put("exactAllowed", exactAllowed());
            call.resolve(ret);
        } catch (Throwable t) {
            JSObject err = new JSObject();
            err.put("ok", false);
            err.put("error", t.getMessage() == null ? "创建失败" : t.getMessage());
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
}
