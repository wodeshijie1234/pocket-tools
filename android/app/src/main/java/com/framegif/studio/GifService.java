package com.framegif.studio;

import android.app.*;
import android.content.*;
import android.content.pm.ServiceInfo;
import android.net.Uri;
import android.os.*;
import com.getcapacitor.JSObject;
import org.json.*;
import java.io.*;
import java.util.*;
import java.util.concurrent.*;

public final class GifService extends Service {
    private static final String CHANNEL = "gif-conversion";
    private static final int NOTICE = 101;
    private static final Map<String,JSObject> jobs = new LinkedHashMap<>();
    private static SharedPreferences store;
    private final ExecutorService pool = Executors.newFixedThreadPool(2);
    private final ExecutorService planner = Executors.newSingleThreadExecutor();
    private final ArrayDeque<JSObject> pending = new ArrayDeque<>();
    private final Map<String,Long> reservations = new HashMap<>();
    private static final Map<String,Thread> workers = new ConcurrentHashMap<>();
    private final Handler main = new Handler(Looper.getMainLooper());
    private int lastStart, remaining;
    private PowerManager.WakeLock wake;
    private volatile long notifiedAt;
    private boolean closed;

    private static synchronized void init(Context context) {
        if (store != null) return;
        File[] abandoned = context.getCacheDir().listFiles((dir,name) -> name.startsWith("gif-frames-") && name.endsWith(".tmp"));
        if (abandoned != null) for (File file : abandoned) file.delete();
        store = context.getSharedPreferences("gif_jobs", MODE_PRIVATE);
        for (Object raw : store.getAll().values()) {
            try {
                JSObject job = new JSObject((String)raw);
                String id = job.getString("jobId");
                String state = job.getString("state");
                if (!"failed".equals(state) && !("ready".equals(state) && output(context,id).isFile())) {
                    job.put("state","failed").put("label","任务已中断，可以重试");
                    output(context,id).delete();
                }
                jobs.put(id,job);
                store.edit().putString(id,job.toString()).apply();
            } catch (JSONException ignored) {}
        }
        Set<String> retained=new HashSet<>();
        for(JSObject job:jobs.values()) retained.add(job.optString("sourceUri"));
        File[] copies=context.getFilesDir().listFiles((dir,name)->name.startsWith("copy-input-")&&name.endsWith(".gif"));
        if(copies!=null) for(File file:copies) if(!retained.contains(Uri.fromFile(file).toString())) file.delete();
    }

    private static File output(Context ctx, String id) {
        return new File(ctx.getFilesDir(), "export-" + id + ".gif");
    }
    static File copyInput(Context ctx,String id) {return new File(ctx.getFilesDir(),"copy-input-"+id+".gif");}

    static synchronized JSONArray snapshot(Context context) {
        init(context);
        JSONArray values = new JSONArray();
        for (JSObject job : jobs.values()) {
            try { values.put(new JSONObject(job.toString())); }
            catch (JSONException ignored) {}
        }
        return values;
    }

    static synchronized void dismiss(Context context,String id) {
        init(context);
        if (jobs.remove(id) == null) return;
        store.edit().remove(id).apply();
        output(context,id).delete();
        copyInput(context,id).delete();
        Thread thread=workers.get(id);
        if(thread!=null) thread.interrupt();
    }

    static synchronized JSObject retryJob(Context context,String id) throws Exception {
        init(context);
        JSObject job=jobs.get(id);
        if(job==null || !"failed".equals(job.getString("state")) || !job.has("sourceUri")) throw new IOException();
        return new JSObject(job.toString());
    }

    static synchronized void pruneGrants(Context context,Uri[] selected) {
        init(context);
        Set<String> keep=new HashSet<>();
        for(Uri uri:selected) keep.add(uri.toString());
        for(JSObject job:jobs.values()) if(job.has("sourceUri")) keep.add(job.optString("sourceUri"));
        for(android.content.UriPermission grant:context.getContentResolver().getPersistedUriPermissions()) {
            if(!keep.contains(grant.getUri().toString())) try {
                context.getContentResolver().releasePersistableUriPermission(grant.getUri(),Intent.FLAG_GRANT_READ_URI_PERMISSION);
            } catch(SecurityException ignored) {}
        }
    }

    private static synchronized void save(JSObject job) {
        String id = job.getString("jobId");
        jobs.put(id,job);
        store.edit().putString(id,job.toString()).apply();
    }

    @Override public void onCreate() {
        super.onCreate();
        init(this);
        getSystemService(NotificationManager.class).createNotificationChannel(
            new NotificationChannel(CHANNEL,"动图任务",NotificationManager.IMPORTANCE_LOW));
        wake = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK,"FrameGif:Encoding");
        wake.setReferenceCounted(false);
    }

    private Notification notification() {
        int count = 0, progress = 0;
        synchronized (GifService.class) {
            for (JSObject job : jobs.values()) {
                if ("running".equals(job.getString("state")) || "queued".equals(job.getString("state"))) {
                    count++;
                    progress += job.optInt("progress");
                }
            }
        }
        Intent home = new Intent(this,MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent back = PendingIntent.getActivity(this,0,home,PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        return new Notification.Builder(this,CHANNEL).setSmallIcon(R.drawable.ic_task)
            .setContentTitle(getString(R.string.app_name) + " · 正在生成 GIF")
            .setContentText(count == 0 ? "正在准备" : "剩余 " + count + " 项 · 点击查看进度")
            .setProgress(100,progress / Math.max(1,count),count==0)
            .setOnlyAlertOnce(true).setOngoing(true).setContentIntent(back).build();
    }

    @Override public int onStartCommand(Intent intent,int flags,int startId) {
        lastStart = startId;
        if (Build.VERSION.SDK_INT >= 29) {
            int type = Build.VERSION.SDK_INT >= 35 ? ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROCESSING
                : ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC;
            startForeground(NOTICE,notification(),type);
        } else startForeground(NOTICE,notification());
        wake.acquire(6L * 3600 * 1000);
        try {
            JSONArray batch = new JSONArray(intent.getStringExtra("batch"));
            for (int i=0;i<batch.length();i++) {
                JSObject job = new JSObject(batch.getJSONObject(i).toString());
                Uri src = intent.getClipData().getItemAt(i).getUri();
                job.put("sourceUri",src.toString()).put("created",System.currentTimeMillis()).put("state","queued")
                    .put("label","排队中").put("progress",0);
                save(job);
                if(job.has("retryFrom")) dismiss(this,job.optString("retryFrom"));
                remaining++;
                planner.execute(() -> {
                    int w=1920,h=1080;
                    android.media.MediaMetadataRetriever reader=new android.media.MediaMetadataRetriever();
                    try {
                        if("gif".equals(job.optString("kind"))) {
                            try(GifReader gif=new GifReader(new File(src.getPath()))) {w=gif.width;h=gif.height;}
                        } else {
                            reader.setDataSource(this,src);
                            w=Integer.parseInt(reader.extractMetadata(android.media.MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH));
                            h=Integer.parseInt(reader.extractMetadata(android.media.MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT));
                        }
                    } catch(Exception ignored) {}
                    finally { try { reader.release(); } catch(Exception ignored) {} }
                    long estimate=AdaptiveBudget.estimate(w,h,job.optInt("side"),Runtime.getRuntime().maxMemory());
                    main.post(() -> { synchronized(GifService.class) { job.put("workingBytes",estimate); } pending.add(job); drain(); });
                });
            }
        } catch (Exception ignored) { if(remaining==0) stopSelfResult(lastStart); }
        updateNotice();
        return START_NOT_STICKY;
    }

    private void drain() {
        if(closed) return;
        while(!pending.isEmpty()) {
            JSObject job=pending.peek();
            synchronized(GifService.class) {
                if(!jobs.containsKey(job.getString("jobId"))) { pending.remove(); remaining--; continue; }
            }
            ActivityManager.MemoryInfo info=new ActivityManager.MemoryInfo();
            getSystemService(ActivityManager.class).getMemoryInfo(info);
            Runtime runtime=Runtime.getRuntime();
            long free=runtime.maxMemory()-runtime.totalMemory()+runtime.freeMemory();
            long reserved=0;for(long cost:reservations.values()) reserved+=cost;
            long cost=job.optLong("workingBytes",96L*1048576);
            if(!AdaptiveBudget.admit(reservations.size(),reserved,cost,free,info.availMem,info.lowMemory,runtime.availableProcessors())) break;
            pending.remove();
            String id=job.getString("jobId");
            reservations.put(id,cost);
            pool.execute(() -> runJob(Uri.parse(job.optString("sourceUri")),job));
        }
        updateNotice();
        if(!pending.isEmpty() && !closed) { main.removeCallbacks(recheck); main.postDelayed(recheck,1500); }
    }
    private final Runnable recheck=this::drain;

    private void updateNotice() {
        if (closed) return;
        if (remaining == 0) {
            stopSelfResult(lastStart);
        } else {
            notifiedAt = SystemClock.elapsedRealtime();
            getSystemService(NotificationManager.class).notify(NOTICE,notification());
        }
    }

    private void progress(JSObject job,int value,String label) {
        synchronized (GifService.class) {
            if (!jobs.containsKey(job.getString("jobId")) || Thread.currentThread().isInterrupted())
                throw new CancellationException();
            job.put("state","running").put("label",label).put("progress",value);
        }
        if (SystemClock.elapsedRealtime() - notifiedAt > 1000) main.post(this::updateNotice);
    }

    private void runJob(Uri src,JSObject job) {
        String id = job.getString("jobId");
        workers.put(id,Thread.currentThread());
        File file = output(this,id);
        boolean ready = false;
        try {
            android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_DEFAULT);
            progress(job,0,"读取视频");
            JSONObject config;
            synchronized (GifService.class) { config = new JSONObject(job.toString()); }
            JSObject result = "gif".equals(config.optString("kind"))
                ? GifCopy.encode(new File(src.getPath()),file,(n,s)->progress(job,n,s))
                : VideoToGif.encode(this,src,config,file,(n,s) -> progress(job,n,s));
            synchronized (GifService.class) {
                if (!jobs.containsKey(id) || Thread.currentThread().isInterrupted()) return;
                for (Iterator<String> it=result.keys(); it.hasNext();) {
                    String key = it.next();
                    job.put(key,result.get(key));
                }
                job.put("uri",Uri.fromFile(file).toString()).put("state","ready").put("progress",100)
                    .put("label","正在整理").put("finished",System.currentTimeMillis());
                save(job);
                ready = true;
            }
        } catch (Exception | OutOfMemoryError e) {
            synchronized (GifService.class) {
                if (jobs.containsKey(id)) {
                    String error = e instanceof VideoToGif.MediaError ? e.getMessage()
                        : e instanceof OutOfMemoryError ? "内存不足，请选较小尺寸" : "转换失败，请更换视频或缩短片段";
                    save(job.put("state","failed").put("label",error));
                }
            }
        } finally {
            if (!ready) file.delete();
            workers.remove(id);
            Thread.interrupted();
            main.post(() -> { reservations.remove(id); remaining--; drain(); });
        }
    }

    @Override public void onTimeout(int startId,int fgsType) {
        stopSelf();
    }
    @Override public void onDestroy() {
        closed = true;
        pool.shutdownNow();
        planner.shutdownNow();
        main.removeCallbacks(recheck);
        synchronized (GifService.class) {
            for (JSObject job : jobs.values()) {
                if ("queued".equals(job.getString("state")) || "running".equals(job.getString("state")))
                    save(job.put("state","failed").put("label","任务已中断，可以重试"));
            }
        }
        if (wake.isHeld()) wake.release();
        super.onDestroy();
    }
    @Override public IBinder onBind(Intent intent) { return null; }
}
