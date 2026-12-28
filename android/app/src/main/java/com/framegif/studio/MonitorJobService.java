package com.framegif.studio;

import android.app.job.JobParameters;
import android.app.job.JobService;
import android.content.Context;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

/** System-managed periodic work survives the Activity and ordinary process eviction. */
public final class MonitorJobService extends JobService {
    private static volatile boolean foreground;
    private static final Set<Run> ACTIVE = ConcurrentHashMap.newKeySet();
    private final ExecutorService worker = Executors.newFixedThreadPool(2);
    private final ConcurrentHashMap<Integer, Run> runs = new ConcurrentHashMap<>();

    static void setForeground(boolean visible) {
        foreground = visible;
        if (visible) for (Run run : ACTIVE) run.cancel();
    }

    private static final class Run {
        volatile boolean cancelled;
        volatile boolean stoppedBySystem;
        volatile MonitorProbe.Operation probe;
        void cancel() { cancelled = true; MonitorProbe.Operation p = probe; if (p != null) p.cancel(); }
    }

    @Override public boolean onStartJob(JobParameters parameters) {
        if (foreground) return false;
        String kind = parameters.getExtras().getString("kind", "");
        if (!("ai".equals(kind) || "http".equals(kind))) return false;
        Run run = new Run();
        runs.put(parameters.getJobId(), run); ACTIVE.add(run);
        Context context = getApplicationContext();
        worker.execute(() -> {
            boolean retry = false;
            long start = android.os.SystemClock.elapsedRealtime();
            try {
                for (JSONObject service : MonitorBackgroundStore.due(context, kind, System.currentTimeMillis())) {
                    if (run.cancelled || foreground) break;
                    if (android.os.SystemClock.elapsedRealtime() - start > 8 * 60 * 1000) { retry = true; break; }
                    MonitorProbe.Operation operation = new MonitorProbe.Operation(); run.probe = operation;
                    if (run.cancelled || foreground) break;
                    JSONObject sample = MonitorProbe.run(service, operation);
                    if (run.cancelled || foreground) break;
                    MonitorBackgroundStore.record(context, service, sample);
                }
            } catch (java.io.InterruptedIOException cancelled) {
                // Returning to the app and system cancellation do not create failed samples.
            } catch (Exception storageFailure) {
                retry = true;
            } finally {
                ACTIVE.remove(run); runs.remove(parameters.getJobId(), run);
                if (!run.stoppedBySystem) jobFinished(parameters, retry);
            }
        });
        return true;
    }

    @Override public boolean onStopJob(JobParameters parameters) {
        Run run = runs.remove(parameters.getJobId());
        if (run != null) { run.stoppedBySystem = true; run.cancel(); }
        return !foreground;
    }

    @Override public void onDestroy() {
        for (Run run : runs.values()) { run.stoppedBySystem = true; run.cancel(); }
        worker.shutdown();
        super.onDestroy();
    }
}
