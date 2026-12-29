package com.framegif.studio;

import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.content.ComponentName;
import android.content.Context;
import android.os.PersistableBundle;
import org.json.JSONArray;
import org.json.JSONObject;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.TreeMap;

/** Private persisted configuration and results. Job extras contain only the group name. */
final class MonitorBackgroundStore {
    static final String PREFS = "monitor_background_v1";
    static final String[] KINDS = {"ai", "http"};
    private static final String[] TARGET_FIELDS = {"kind", "url", "apiKey", "model", "method", "keyword", "timeoutMs", "stationId"};

    private static JSONObject read(Context context) throws Exception {
        return migrateAlerts(new JSONObject(context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("state", "{}")));
    }
    private static JSONObject migrateAlerts(JSONObject state) throws Exception {
        if (state.optInt("alertDeliveryVersion") != 2) {
            JSONArray services = state.optJSONArray("services");
            if (services != null) for (int i = 0; i < services.length(); i++) {
                services.getJSONObject(i).put("alertedRed", false);
            }
            state.put("alertDeliveryVersion", 2);
        }
        return state;
    }
    private static void write(Context context, JSONObject state) throws Exception {
        if (!context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("state", state.toString()).commit()) {
            throw new java.io.IOException("Unable to save background configuration");
        }
    }
    static boolean sameTarget(JSONObject a, JSONObject b) {
        for (String field : TARGET_FIELDS) if (!String.valueOf(a.opt(field)).equals(String.valueOf(b.opt(field)))) return false;
        return true;
    }
    private static JSONObject find(JSONObject state, String id) {
        JSONArray services = state.optJSONArray("services");
        if (services != null) for (int i = 0; i < services.length(); i++) {
            JSONObject svc = services.optJSONObject(i);
            if (svc != null && id.equals(svc.optString("id"))) return svc;
        }
        return null;
    }
    private static JSONObject last(JSONObject svc) {
        JSONArray history = svc.optJSONArray("history");
        return history == null ? null : history.optJSONObject(history.length() - 1);
    }
    static long lastAt(JSONObject svc) { JSONObject sample = last(svc); return sample == null ? 0 : sample.optLong("ts"); }
    static boolean red(JSONObject svc, JSONObject sample) {
        return !sample.optBoolean("ok") || ("ai".equals(svc.optString("kind")) && sample.optLong("latencyMs") > 10000);
    }
    private static JSONArray merged(JSONArray a, JSONArray b) {
        TreeMap<Long, JSONObject> samples = new TreeMap<>();
        for (JSONArray source : new JSONArray[]{a, b}) if (source != null) for (int i = 0; i < source.length(); i++) {
            JSONObject sample = source.optJSONObject(i);
            if (sample != null && sample.optLong("ts") > 0) samples.put(sample.optLong("ts"), sample);
        }
        while (samples.size() > 30) samples.pollFirstEntry();
        return new JSONArray(samples.values());
    }

    static synchronized JSONObject sync(Context context, JSONObject input) throws Exception {
        JSONObject previous = read(context);
        // Copy the payload so in-flight results cannot mutate the bridge call.
        JSONObject next = migrateAlerts(new JSONObject(input.toString()));
        JSONArray services = next.optJSONArray("services");
        if (services == null) { services = new JSONArray(); next.put("services", services); }
        for (int i = 0; i < services.length(); i++) {
            JSONObject service = services.getJSONObject(i);
            JSONObject old = find(previous, service.optString("id"));
            boolean keepOld = old != null && sameTarget(old, service);
            boolean oldIsLatest = keepOld && lastAt(old) >= lastAt(service);
            service.put("history", merged(service.optJSONArray("history"), keepOld ? old.optJSONArray("history") : null));
            service.put("lastCheckAt", lastAt(service));
            if (oldIsLatest && old.optBoolean("alertedRed")) service.put("alertedRed", true);
            JSONObject latest = last(service);
            if (latest == null || !red(service, latest)) service.put("alertedRed", false);
        }
        write(context, next);
        return snapshot(context, next);
    }

    static long intervalMs(JSONObject state, String kind) {
        JSONObject intervals = state.optJSONObject("intervals");
        int seconds = intervals == null ? 0 : intervals.optInt(kind);
        return seconds <= 0 ? 0 : Math.max(900L, seconds) * 1000;
    }
    static int jobId(String kind) { return "ai".equals(kind) ? 5191 : 5192; }

    private static JSONObject snapshot(Context context, JSONObject state) throws Exception {
        JSONObject output = new JSONObject(), schedules = new JSONObject();
        JSONArray samples = new JSONArray();
        JSONArray services = state.optJSONArray("services");
        if (services != null) for (int i = 0; i < services.length(); i++) {
            JSONObject service = services.getJSONObject(i);
            samples.put(new JSONObject().put("id", service.optString("id"))
                .put("history", service.optJSONArray("history")).put("lastCheckAt", lastAt(service))
                .put("alertedRed", service.optBoolean("alertedRed")));
        }
        JobScheduler scheduler = context.getSystemService(JobScheduler.class);
        for (String kind : KINDS) {
            long period = intervalMs(state, kind);
            boolean enabled = false;
            if (services != null) for (int i = 0; i < services.length(); i++) {
                JSONObject service = services.getJSONObject(i);
                if (kind.equals(service.optString("kind")) && service.optBoolean("enabled", true)) enabled = true;
            }
            if (!enabled || period == 0) {
                scheduler.cancel(jobId(kind));
                schedules.put(kind, new JSONObject().put("enabled", false));
                continue;
            }
            JobInfo pending = scheduler.getPendingJob(jobId(kind));
            boolean ready = pending != null && pending.getIntervalMillis() == period;
            if (!ready) {
                PersistableBundle extras = new PersistableBundle(); extras.putString("kind", kind);
                JobInfo job = new JobInfo.Builder(jobId(kind), new ComponentName(context, MonitorJobService.class))
                    .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setPersisted(true)
                    .setPeriodic(period).setExtras(extras).build();
                ready = scheduler.schedule(job) == JobScheduler.RESULT_SUCCESS;
            }
            schedules.put(kind, new JSONObject().put("enabled", true).put("scheduled", ready).put("intervalSec", period / 1000));
        }
        return output.put("services", samples).put("schedules", schedules);
    }

    static synchronized List<JSONObject> due(Context context, String kind, long now) throws Exception {
        JSONObject state = read(context);
        long interval = intervalMs(state, kind);
        List<JSONObject> result = new ArrayList<>();
        if (interval == 0) return result;
        JSONArray services = state.optJSONArray("services");
        if (services != null) for (int i = 0; i < services.length(); i++) {
            JSONObject service = services.getJSONObject(i);
            if (kind.equals(service.optString("kind")) && service.optBoolean("enabled", true) && now - lastAt(service) >= interval) {
                result.add(new JSONObject(service.toString()));
            }
        }
        result.sort(Comparator.comparingLong(MonitorBackgroundStore::lastAt));
        return result;
    }

    static synchronized String record(Context context, JSONObject original, JSONObject sample) throws Exception {
        JSONObject state = read(context);
        JSONObject service = find(state, original.optString("id"));
        if (service == null || !service.optBoolean("enabled", true) || !sameTarget(original, service) ||
            intervalMs(state, service.optString("kind")) == 0 || lastAt(service) > sample.optLong("ts")) return null;
        service.put("history", merged(service.optJSONArray("history"), new JSONArray().put(sample)));
        service.put("lastCheckAt", lastAt(service));
        boolean red = red(service, sample);
        String alert = null;
        JSONObject alerts = state.optJSONObject("alerts");
        if (!red) service.put("alertedRed", false);
        else if (!service.optBoolean("alertedRed") && alerts != null && alerts.optBoolean(service.optString("kind"), true)) {
            String name = service.optString("name", "服务").replaceAll("[\\r\\n]", " ");
            if (name.length() > 50) name = name.substring(0, 50);
            String metric = "response".equals(sample.optString("measurement")) ? "整包" :
                "reasoning".equals(sample.optString("firstOutputKind")) ? "思考首字" : "首字";
            String reason = sample.optBoolean("ok") ? metric + "超过 10 秒" : sample.optString("note").contains("超时") ? "巡检超时" : "巡检失败";
            if (!sample.optBoolean("ok") && sample.optInt("status") >= 400) reason += " HTTP " + sample.optInt("status");
            alert = ("ai".equals(service.optString("kind")) ? "模型 · " : "站点 · ") + name + " · " + reason;
            // Persist an acknowledgement only after the system accepts the notice.
            boolean delivered = false;
            try { delivered = MonitorAlertsPlugin.postNotice(context, alert, false); }
            catch (RuntimeException notificationFailure) { /* The next red check can retry. */ }
            service.put("alertedRed", delivered);
        }
        write(context, state);
        return alert;
    }
}
