package com.framegif.studio;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.media.audiofx.AcousticEchoCanceler;
import android.media.audiofx.AutomaticGainControl;
import android.media.audiofx.NoiseSuppressor;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.util.Base64;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import org.json.JSONArray;
import org.json.JSONObject;

@CapacitorPlugin(
    name = "PhoneAgent",
    permissions = {
        @Permission(alias = "microphone", strings = { Manifest.permission.RECORD_AUDIO })
    }
)
public class PhoneAgentPlugin extends Plugin {
    private static final ExecutorService IO = Executors.newCachedThreadPool();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private SpeechRecognizer recognizer;
    private volatile boolean dictating;
    // 云端听写兜底（本地录音 + SiliconFlow 听写）：系统语音引擎缺失/被 ROM 屏蔽时使用
    private volatile boolean cloudDictating;
    private volatile boolean cloudStopRequested;
    private volatile boolean cloudAbort;
    private volatile AudioRecord cloudDictationRecorder;
    private volatile Thread cloudDictationThread;
    private int sysRetryCount;
    private final Runnable dictationTimeout = () -> {
        if (!dictating) return;
        JSObject event = new JSObject();
        event.put("message", "语音识别超时，请重试");
        notifyListeners("voiceError", event);
        finishDictation();
    };
    private final AtomicBoolean recordingAudio = new AtomicBoolean(false);
    private final AtomicBoolean discardAudio = new AtomicBoolean(false);
    private final AtomicInteger captureSeq = new AtomicInteger(0);
    private final AtomicInteger listenReqSeq = new AtomicInteger(0);
    private final Object audioLock = new Object();
    private volatile boolean speechActiveNow = false;
    private volatile long lastAudioSignalMs = 0L;
    private volatile long lastResumeReviveMs = 0L;
    private final java.util.concurrent.atomic.AtomicReference<AudioRecord> activeAudioRecord =
            new java.util.concurrent.atomic.AtomicReference<>();
    private volatile int antiInterferenceLevel = 1;
    private final VoiceCapturePolicy.InputRoute commandInput = new VoiceCapturePolicy.InputRoute(
            MediaRecorder.AudioSource.MIC, MediaRecorder.AudioSource.VOICE_RECOGNITION);
    // 待命唤醒同样优先使用高增益 MIC 通道（三星/小米的 VOICE_RECOGNITION 通道增益普遍低 6~12dB 导致喊唤醒词吃力），无信号时自动切回备选通道
    private final VoiceCapturePolicy.InputRoute standbyInput = new VoiceCapturePolicy.InputRoute(
            MediaRecorder.AudioSource.MIC, MediaRecorder.AudioSource.VOICE_RECOGNITION);
    private volatile Thread audioThread;
    private NativePhoneAgentRunner nativeRunner;

    // Static bridges for the status-bar chip: notification action buttons and the
    // pill's hide button reach the runner without going through the WebView bridge.
    private static volatile NativePhoneAgentRunner sRunner = null;
    private static volatile String sWakeAudioSource = "none";
    private static volatile boolean sWakeCaptureAlive = false;
    private static volatile boolean sWakeMediaBlocked = false;
    private static volatile String sWakeMediaBlockReason = "";
    private static volatile double sWakeLastRms = 0;
    private static volatile double sWakeLastFloor = 0;
    private static volatile float sWakeNonZeroRatio = 0f;
    private static volatile long sWakeLastSignalMs = 0L;
    private static volatile int sWakeSilentCount = 0;
    private static volatile int sWakeRejectCount = 0;
    private static volatile int sWakeHitCount = 0;
    private static volatile long sWakeLastHitAt = 0L;
    private static volatile String sWakeLastEvent = "";
    private static volatile long sLastWakeSilentLogMs = 0L;
    private static volatile long sLastWakeRejectLogMs = 0L;
    private static volatile long sLastWakeMediaLogMs = 0L;
    private static volatile long sLastWakeReadyLogMs = 0L;
    private static final java.util.ArrayDeque<String> sWakeTimeline = new java.util.ArrayDeque<>(48);
    // 语音唤醒/控机全链路统一会话 ID：同一次唤醒待命 → 听写 → 控机执行全部聚合进同一张「语音唤醒链路」卡片，绝不裂成 6~8 张碎片卡！
    private static volatile String sVoiceChainId = "";
    private static volatile long sVoiceChainStartMs = 0L;
    private static volatile int sVoiceChainStepCount = 0;
    private volatile String activeGoalId = "";
    private final java.util.concurrent.ConcurrentHashMap<String, JSObject> completedGoalResults =
            new java.util.concurrent.ConcurrentHashMap<>();

    public static synchronized String getOrCreateVoiceChainId() {
        long now = System.currentTimeMillis();
        if (sVoiceChainId.isEmpty() || (now - sVoiceChainStartMs) > 900_000L || sVoiceChainStepCount >= 180) {
            sVoiceChainId = "voice_" + now + "_" + (int) (Math.random() * 900 + 100);
            sVoiceChainStartMs = now;
            sVoiceChainStepCount = 0;
        }
        return sVoiceChainId;
    }

    public static synchronized void resetVoiceChain() {
        sVoiceChainId = "";
        sVoiceChainStartMs = 0L;
        sVoiceChainStepCount = 0;
    }

    public static void appendVoiceChainEvent(Context ctx, String goal, boolean ok, String summary, String pkg, java.util.List<String> steps) {
        appendVoiceChainEvent(ctx, goal, ok, summary, pkg, steps, false);
    }

    public static void appendVoiceChainEvent(Context ctx, String goal, boolean ok, String summary, String pkg, java.util.List<String> steps, boolean preserveStatus) {
        if (ctx == null) return;
        String cid = getOrCreateVoiceChainId();
        String ts = new java.text.SimpleDateFormat("HH:mm:ss", Locale.CHINA).format(new java.util.Date());
        java.util.List<String> stamped = new ArrayList<>();
        if (steps != null) {
            for (String s : steps) {
                if (s == null || s.trim().isEmpty()) continue;
                stamped.add(s.startsWith("[") ? s : ("[" + ts + "] " + s));
            }
        }
        sVoiceChainStepCount += stamped.size();
        long start = sVoiceChainStartMs > 0L ? sVoiceChainStartMs : System.currentTimeMillis();
        TaskDiagnosticLogStore.upsertGroup(ctx.getApplicationContext(), cid, "voice",
                (goal == null || goal.trim().isEmpty()) ? "语音唤醒待命会话" : goal.trim(),
                ok, summary, start, Math.max(0L, System.currentTimeMillis() - start), pkg, stamped, false, preserveStatus);
    }

    public static void pushWakeTimeline(String stage, String detail) {
        String ts = new java.text.SimpleDateFormat("HH:mm:ss.SSS", Locale.CHINA).format(new java.util.Date());
        String line = "[" + ts + "] [" + (stage == null ? "WAKE" : stage) + "] " + (detail == null ? "" : detail);
        synchronized (sWakeTimeline) {
            if (sWakeTimeline.size() >= 40) sWakeTimeline.removeFirst();
            sWakeTimeline.addLast(line);
        }
    }

    public static java.util.List<String> getWakeTimelineSnapshot() {
        synchronized (sWakeTimeline) {
            return new ArrayList<>(sWakeTimeline);
        }
    }

    public static java.util.List<String> getWakeTimelineTail(int max) {
        synchronized (sWakeTimeline) {
            java.util.List<String> all = new ArrayList<>(sWakeTimeline);
            if (all.size() <= max) return all;
            return new ArrayList<>(all.subList(all.size() - max, all.size()));
        }
    }

    public static void recordWakeHit() {
        sWakeHitCount++;
        sWakeLastHitAt = System.currentTimeMillis();
        sWakeLastEvent = "唤醒词命中";
        pushWakeTimeline("WAKE_HIT", "命中累计 #" + sWakeHitCount);
    }

    private static String audioSourceName(int source) {
        if (source == MediaRecorder.AudioSource.VOICE_RECOGNITION) return "VOICE_RECOGNITION";
        if (source == MediaRecorder.AudioSource.MIC) return "MIC";
        return "SRC_" + source;
    }

    public static String formatWakeDiagnosticsSummary(Context ctx) {
        if (ctx == null) return "";
        try {
            android.content.SharedPreferences sp = ctx.getSharedPreferences("pocket_voice_prefs", Context.MODE_PRIVATE);
            boolean enabled = sp.getBoolean("wake_word_enabled", false);
            String phrase = sp.getString("wake_word_phrase", "小袋小袋");
            int level = sp.getInt("anti_interference_level", 1);
            if (!enabled && sWakeHitCount == 0 && sWakeSilentCount == 0 && sWakeRejectCount == 0 && sWakeLastEvent.isEmpty()) {
                return "";
            }
            boolean micGranted = ContextCompat.checkSelfPermission(ctx, Manifest.permission.RECORD_AUDIO)
                    == PackageManager.PERMISSION_GRANTED;
            boolean notiEnabled = true;
            try { notiEnabled = androidx.core.app.NotificationManagerCompat.from(ctx).areNotificationsEnabled(); } catch (Throwable ignored) {}
            boolean batteryIgnored = true;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                try {
                    android.os.PowerManager pm = (android.os.PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
                    batteryIgnored = pm != null && pm.isIgnoringBatteryOptimizations(ctx.getPackageName());
                } catch (Throwable ignored) { batteryIgnored = false; }
            }
            NativePhoneAgentRunner r = sRunner;
            boolean standby = r != null && r.isWaitingForWakeWord();
            StringBuilder sb = new StringBuilder();
            sb.append("- 唤醒开关：").append(enabled ? "已开启" : "已关闭")
              .append(" · 唤醒词：").append(phrase)
              .append(" · 灵敏度档位：").append(level == 0 ? "灵敏" : (level == 2 ? "强抗干扰" : "均衡")).append("\n");
            sb.append("- 待命与前台服务：standby=").append(standby)
              .append(" · FGS=").append(VoiceAgentForegroundService.isRunning() ? "运行中" : "未运行")
              .append(" (type=").append(VoiceAgentForegroundService.getActiveFgsType())
              .append(", starts=").append(VoiceAgentForegroundService.getStartCount()).append(")");
            String fgsErr = VoiceAgentForegroundService.getLastFgsError();
            if (fgsErr != null && !fgsErr.isEmpty()) sb.append(" · FGS异常=").append(fgsErr);
            sb.append("\n");
            sb.append("- 权限与保活：mic=").append(micGranted)
              .append(" · 通知=").append(notiEnabled)
              .append(" · 忽略电池优化=").append(batteryIgnored).append("\n");
            sb.append("- 音频采集：alive=").append(sWakeCaptureAlive)
              .append(" · 通道=").append(sWakeAudioSource)
              .append(" · 非零帧=").append(String.format(Locale.ROOT, "%.0f%%", sWakeNonZeroRatio * 100f))
              .append(" · RMS=").append(String.format(Locale.ROOT, "%.1f", sWakeLastRms))
              .append(" · 底噪=").append(String.format(Locale.ROOT, "%.1f", sWakeLastFloor))
              .append(" · 外放隔离=").append(sWakeMediaBlocked ? ("拦截(" + sWakeMediaBlockReason + ")") : "未拦截").append("\n");
            sb.append("- 累计统计：命中=").append(sWakeHitCount)
              .append(" · 无声异常=").append(sWakeSilentCount)
              .append(" · 门限过滤=").append(sWakeRejectCount);
            if (!sWakeLastEvent.isEmpty()) sb.append(" · 最近状态=").append(sWakeLastEvent);
            sb.append("\n");
            return sb.toString();
        } catch (Throwable ignored) {
            return "";
        }
    }

    public static void dispatchNotificationConfirm(boolean allowed) {
        NativePhoneAgentRunner r = sRunner;
        if (r != null) r.resolveConfirm(allowed);
    }

    public static boolean isInteractiveTaskRunning() {
        NativePhoneAgentRunner r = sRunner;
        return r != null && (r.isBusy() || r.isActivelyListening());
    }

    public static boolean waitingForWake() {
        NativePhoneAgentRunner r = sRunner;
        return r != null && r.isWaitingForWakeWord();
    }

    public static void dispatchQuiet(boolean quiet) {
        NativePhoneAgentRunner r = sRunner;
        if (r == null || ScheduledTaskExecutor.isRunning()) return;
        if (!quiet && r.isWaitingForWakeWord()) {
            IO.execute(() -> {
                synchronized (r) {
                    if (r == sRunner && r.isWaitingForWakeWord() && !ScheduledTaskExecutor.isRunning())
                        r.continueSession(true);
                }
            });
        } else r.setQuietMode(quiet);
    }

    private final java.util.concurrent.ConcurrentMap<String, java.util.concurrent.CompletableFuture<Boolean>> chatRequests =
            new java.util.concurrent.ConcurrentHashMap<>();

    private static final class ImageJob {
        final java.util.concurrent.CompletableFuture<Boolean> result = new java.util.concurrent.CompletableFuture<>();
        final AtomicBoolean claimed = new AtomicBoolean();
        final java.util.function.BooleanSupplier active;
        final boolean share;
        final AtomicBoolean finishing = new AtomicBoolean();
        ImageJob(java.util.function.BooleanSupplier active, boolean share) {
            this.active = active;
            this.share = share;
        }
    }
    private final java.util.concurrent.ConcurrentMap<String,ImageJob> images = new java.util.concurrent.ConcurrentHashMap<>();

    @PluginMethod
    public void voiceImageReceipt(PluginCall call) {
        ImageJob image = images.get(call.getString("id",""));
        JSObject answer = new JSObject();
        boolean active = image != null && image.active.getAsBoolean() && !image.result.isDone();
        if (active && image.share && image.claimed.get() && call.getBoolean("ok",false) && !call.getBoolean("claim",false)) {
            if (!image.finishing.compareAndSet(false, true)) {
                answer.put("accepted", false);
                call.resolve(answer);
                return;
            }
            IO.execute(() -> {
                boolean started = false;
                try {
                    if (image.active.getAsBoolean() && !image.result.isDone()) {
                        started = SimpleDocWriter.shareGeneratedImage(getContext(), call.getString("image", ""),
                                () -> image.active.getAsBoolean() && !image.result.isDone());
                    }
                } catch (Exception ignored) { /* keep the image card available even when sharing fails */ }
                answer.put("chooserStarted", started);
                answer.put("accepted", image.active.getAsBoolean() && image.result.complete(true));
                call.resolve(answer);
            });
            return;
        }
        boolean accepted = active && (call.getBoolean("claim",false)
                ? image.claimed.compareAndSet(false,true)
                : image.claimed.get() && image.result.complete(call.getBoolean("ok",false)));
        answer.put("accepted",accepted);
        call.resolve(answer);
    }

    private void cancelPendingTools() {
        for (ImageJob job: images.values()) if (!job.active.getAsBoolean()) job.result.complete(false);
        for (java.util.concurrent.CompletableFuture<Boolean> pending : chatRequests.values()) pending.complete(false);
    }

    @PluginMethod
    public void confirmChatSubmit(PluginCall call) {
        java.util.concurrent.CompletableFuture<Boolean> receipt = chatRequests.get(call.getString("id", ""));
        if (receipt != null) receipt.complete(call.getBoolean("accepted", false));
        call.resolve();
    }

    @Override
    public void load() {
        super.load();
        antiInterferenceLevel = AgentRules.VoiceGate.forLevel(getContext()
                .getSharedPreferences("pocket_voice_prefs", Context.MODE_PRIVATE)
                .getInt("anti_interference_level", 1)).ordinal();
        nativeRunner = new NativePhoneAgentRunner(getContext(), new NativePhoneAgentRunner.Listener() {
            @Override
            public boolean onChatSubmit(String text) {
                String id = java.util.UUID.randomUUID().toString();
                java.util.concurrent.CompletableFuture<Boolean> receipt = new java.util.concurrent.CompletableFuture<>();
                chatRequests.put(id, receipt);
                try {
                    JSObject evt = new JSObject();
                    evt.put("id", id);
                    evt.put("text", text);
                    evt.put("expires", System.currentTimeMillis() + 4000L);
                    notifyListeners("agentChatSubmit", evt);
                    return receipt.get(5, java.util.concurrent.TimeUnit.SECONDS);
                } catch (Exception ignored) {
                    return false;
                } finally {
                    chatRequests.remove(id);
                }
            }

            @Override
            public boolean onVoiceImage(String prompt, java.util.function.BooleanSupplier active) {
                if (!active.getAsBoolean()) return false;
                String id = java.util.UUID.randomUUID().toString();
                String drawing = AgentRules.imageSharePrompt(prompt);
                ImageJob image = new ImageJob(active, !drawing.isEmpty());
                images.put(id, image);
                JSObject event = new JSObject();
                event.put("id", id);
                event.put("prompt", image.share ? drawing : prompt);
                event.put("request", prompt);
                event.put("share", image.share);
                try {
                    if (!active.getAsBoolean()) return false;
                    notifyListeners("voiceImageRequest", event);
                    for (int i=0; i<290 && active.getAsBoolean(); i++) {
                        try { return image.result.get(1, java.util.concurrent.TimeUnit.SECONDS); }
                        catch (java.util.concurrent.TimeoutException timeout) {
                            if (i>=4 && !image.claimed.get()) return false;
                        }
                    }
                    return false;
                } catch (Exception cancelled) { return false; }
                finally {
                    images.remove(id);
                    image.result.complete(false);
                    if (!Boolean.TRUE.equals(image.result.getNow(false))) {
                        JSObject cancel = new JSObject();
                        cancel.put("id",id);
                        notifyListeners("voiceImageCancelled",cancel);
                    }
                }
            }

            @Override
            public void onStatus(String caption, String state) {
                JSObject evt = new JSObject();
                evt.put("caption", caption);
                evt.put("state", state);
                notifyListeners("nativeStatus", evt);
            }

            @Override
            public void onTrace(String line) {
                JSObject evt = new JSObject();
                evt.put("line", line);
                notifyListeners("nativeTrace", evt);
            }

            @Override
            public void onRequestListen(boolean manual) {
                if (dictating || !hasMicPermission()) return;
                final int reqId = listenReqSeq.incrementAndGet();
                IO.execute(() -> {
                    long[] delays = { 450L, 650L, 900L, 1200L, 1500L, 1800L, 2200L, 2500L };
                    for (int attempt = 0; attempt < delays.length; attempt++) {
                        if (listenReqSeq.get() != reqId) return;
                        if (nativeRunner == null || !nativeRunner.shouldListenOnResume()) return;
                        String err = startAudioCaptureInternal(false, reqId, manual, 0);
                        if (err == null) return;
                        try { Thread.sleep(delays[attempt]); } catch (InterruptedException ignored) {}
                    }
                    // Mic is still held by another app (e.g. phone call / WeChat voice note): tell the user honestly
                    // and keep probing gently every 3.5s until the mic frees up or session stops!
                    if (listenReqSeq.get() == reqId && nativeRunner != null && nativeRunner.shouldListenOnResume()) {
                        nativeRunner.notifyMicOccupied();
                        while (listenReqSeq.get() == reqId && nativeRunner != null && nativeRunner.shouldListenOnResume()) {
                            try { Thread.sleep(3500L); } catch (InterruptedException ignored) { break; }
                            if (listenReqSeq.get() != reqId || nativeRunner == null || !nativeRunner.shouldListenOnResume()) return;
                            String err = startAudioCaptureInternal(false, reqId, manual, 0);
                            if (err == null) {
                                return;
                            }
                        }
                    }
                });
            }

            @Override
            public void onStopListen() {
                cancelPendingTools();
                listenReqSeq.incrementAndGet();
                stopAudioCaptureInternal(true);
            }

            @Override
            public void onSessionEnded(String reason) {
                for (java.util.concurrent.CompletableFuture<Boolean> pending : chatRequests.values()) pending.complete(false);
                stopAudioCaptureInternal(true);
                JSObject evt = new JSObject();
                evt.put("reason", reason);
                notifyListeners("agentStoppedByUser", evt);
            }
        });
        sRunner = nativeRunner;
        nativeRunner.setVoiceTurnListener((goal, summary, ok, traces, elapsedMs) -> {
            JSObject evt = new JSObject();
            evt.put("goal", goal);
            evt.put("summary", summary);
            evt.put("ok", ok);
            com.getcapacitor.JSArray arr = new com.getcapacitor.JSArray();
            if (traces != null) {
                for (String t : traces) arr.put(t);
            }
            evt.put("procMs", elapsedMs);
            evt.put("ts", System.currentTimeMillis());
            evt.put("process", arr);
            notifyListeners("voiceTaskDone", evt);
        });
        PhoneAgentAccessibilityService.setOnQuietCallback(quiet -> dispatchQuiet(quiet));
        PhoneAgentAccessibilityService.setOnResumeListenCallback(resumeVoice -> IO.execute(() -> {
            if (resumeVoice && !hasMicPermission()) {
                PhoneAgentAccessibilityService svc = PhoneAgentAccessibilityService.getInstance();
                if (svc != null) svc.showOverlay("请先授予麦克风权限", "也可返回应用打字", "ask");
                return;
            }
            if (nativeRunner != null) nativeRunner.continueSession(resumeVoice);
        }));
        PhoneAgentAccessibilityService.setOnStopCallback(() -> {
            IO.execute(() -> {
                if (ScheduledTaskExecutor.stopRunning()) return;
                stopAudioCaptureInternal(true);
                if (nativeRunner != null && nativeRunner.isSessionActive()) {
                    nativeRunner.closeAndRestoreWake("overlay_stop");
                    // 用户按了「停止」：之后按系统返回 = 回到本 App 的语音对话页待命（5 分钟窗口；进本 App / 重新开语音 / 超时自动失效）
                    PhoneAgentAccessibilityService.armBackToChat(300000L);
                } else {
                    PhoneAgentAccessibilityService.setSessionActive(false);
                    VoiceAgentForegroundService.stop(getContext());
                    JSObject evt = new JSObject();
                    evt.put("reason", "overlay_stop");
                    notifyListeners("agentStoppedByUser", evt);
                }
            });
        });
        PhoneAgentAccessibilityService.setOnInterruptCallback(() -> {
            IO.execute(() -> {
                if (ScheduledTaskExecutor.stopRunning()) return;
                if (nativeRunner != null && nativeRunner.isSessionActive()) {
                    nativeRunner.interruptCurrentTask(true);
                } else {
                    JSObject evt = new JSObject();
                    evt.put("reason", "overlay_interrupt");
                    notifyListeners("agentInterruptedByUser", evt);
                }
            });
        });
        PhoneAgentAccessibilityService.setOnFinishSpeakCallback(() -> {
            finishCurrentSpeech();
        });
        // 启动时自动恢复「语音唤醒词模式」：避免重启或升级 App 后设置页显示已开启但原生层根本没启动监听！
        try {
            android.content.SharedPreferences sp = getContext().getSharedPreferences("pocket_voice_prefs", Context.MODE_PRIVATE);
            boolean wakeOn = sp.getBoolean("wake_word_enabled", false);
            String wakePhrase = sp.getString("wake_word_phrase", "小袋小袋");
            if (wakePhrase == null || wakePhrase.trim().isEmpty()) wakePhrase = "小袋小袋";
            nativeRunner.setWakeWordConfig(wakeOn, wakePhrase.trim());
            if (wakeOn && hasMicPermission()) {
                mainHandler.postDelayed(() -> {
                    if (nativeRunner != null && nativeRunner.isWakeWordEnabled()
                            && !nativeRunner.isSessionActive() && !nativeRunner.isRunningTask()
                            && hasMicPermission()) {
                        nativeRunner.startWakeStandby();
                    }
                }, 600L);
            }
        } catch (Throwable ignored) {}
        PhoneAgentAccessibilityService.setOnConfirmCallback(allowed -> {
            if (nativeRunner != null && nativeRunner.isSessionActive()) {
                nativeRunner.resolveConfirm(allowed);
            } else {
                JSObject evt = new JSObject();
                evt.put("allowed", allowed);
                notifyListeners("agentConfirmResult", evt);
            }
        });
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        if (dictating) return;
        // Returning to foreground guarantees Android grants mic access & MICROPHONE FGS:
        // if FGS was downgraded to specialUse while in background, re-promote it cleanly on resume!
        if (nativeRunner != null && nativeRunner.isWaitingForWakeWord() && hasMicPermission()
                && !"microphone".equals(VoiceAgentForegroundService.getActiveFgsType())
                && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            VoiceAgentForegroundService.start(getContext());
        }
        // Auto-revive ONLY for active voice sessions (never chat standby!)
        if (nativeRunner != null && nativeRunner.shouldListenOnResume() && !speechActiveNow && hasMicPermission()) {
            long now = System.currentTimeMillis();
            if (now - lastResumeReviveMs < 800L) return;
            Thread t = audioThread;
            boolean threadRunning = t != null && t.isAlive();
            boolean alive = recordingAudio.get() && threadRunning;
            boolean staleZero = alive && (now - lastAudioSignalMs) > 1800L;
            if ((!alive && !threadRunning) || staleZero) {
                lastResumeReviveMs = now;
                IO.execute(() -> {
                    if (nativeRunner != null && nativeRunner.shouldListenOnResume() && !speechActiveNow) {
                        nativeRunner.resumeListeningOnForeground(!alive ? "mic_dead" : "mic_muted");
                    }
                });
            }
        }
    }

    @Override
    protected void handleOnDestroy() {
        for (java.util.concurrent.CompletableFuture<Boolean> pending : chatRequests.values()) pending.complete(false);
        listenReqSeq.incrementAndGet();
        stopAudioCaptureInternal(true);
        destroyRecognizerLocked();
        if (nativeRunner != null && nativeRunner.isSessionActive()) {
            nativeRunner.stopSession("user_close");
        }
        if (sRunner == nativeRunner) {
            sRunner = null;
            PhoneAgentAccessibilityService.setOnQuietCallback(null);
            PhoneAgentAccessibilityService.setOnResumeListenCallback(null);
            PhoneAgentAccessibilityService.setOnStopCallback(null);
            PhoneAgentAccessibilityService.setOnInterruptCallback(null);
            PhoneAgentAccessibilityService.setOnFinishSpeakCallback(null);
            PhoneAgentAccessibilityService.setOnConfirmCallback(null);
        }
        super.handleOnDestroy();
    }

    private boolean hasMicPermission() {
        return ContextCompat.checkSelfPermission(getContext(), Manifest.permission.RECORD_AUDIO)
                == PackageManager.PERMISSION_GRANTED;
    }

    private static String oemSignature() {
        String m = Build.MANUFACTURER == null ? "" : Build.MANUFACTURER;
        String b = Build.BRAND == null ? "" : Build.BRAND;
        return (m + " " + b).toLowerCase(Locale.ROOT);
    }

    private static String buildBrandLabel() {
        String s = oemSignature();
        if (s.contains("honor")) return "荣耀";
        if (s.contains("huawei")) return "华为";
        if (s.contains("xiaomi") || s.contains("redmi") || s.contains("poco")) return "小米/红米";
        if (s.contains("oppo") || s.contains("oneplus") || s.contains("realme")) return "OPPO/一加/真我";
        if (s.contains("vivo") || s.contains("iqoo")) return "vivo/iQOO";
        if (s.contains("samsung")) return "三星";
        if (s.contains("meizu")) return "魅族";
        if (s.contains("nubia") || s.contains("zte")) return "努比亚/中兴";
        return "当前机型";
    }

    private static String buildA11yPathHint() {
        String s = oemSignature();
        if (s.contains("honor")) {
            return "设置 → 辅助功能 → 无障碍 → 已安装的服务（或下载的服务）→ 口袋妖怪 · 语音控机助手 → 开启";
        }
        if (s.contains("huawei")) {
            return "设置 → 辅助功能 → 无障碍 → 已安装的服务（或下载的服务）→ 口袋妖怪 · 语音控机助手 → 开启";
        }
        if (s.contains("xiaomi") || s.contains("redmi") || s.contains("poco")) {
            return "设置 → 更多设置 → 无障碍（或辅助功能）→ 已下载的应用 → 口袋妖怪 · 语音控机助手 → 开启";
        }
        if (s.contains("oppo") || s.contains("oneplus") || s.contains("realme")) {
            return "设置 → 其他设置（或系统设置）→ 无障碍 → 已安装的应用（或已下载的应用）→ 口袋妖怪 · 语音控机助手 → 开启";
        }
        if (s.contains("vivo") || s.contains("iqoo")) {
            return "设置 → 快捷与辅助 → 无障碍 → 已下载的服务 → 口袋妖怪 · 语音控机助手 → 开启";
        }
        if (s.contains("samsung")) {
            return "设置 → 辅助功能 → 已安装的应用 → 口袋妖怪 · 语音控机助手 → 开启";
        }
        return "设置 → 无障碍（或辅助功能）→ 已下载的应用 / 已安装的服务 → 口袋妖怪 · 语音控机助手 → 开启";
    }

    private static String buildA11yBrandTips() {
        String s = oemSignature();
        if (s.contains("honor")) {
            return "若开关置灰或找不到：① 先到「设置 → 系统和更新 → 纯净模式」关掉「增强防护」；② 点下方「解除受限」→ 右上角 ⋮ →「允许受限制的设置」；③ 点「防后台关闭」进入「设置 → 应用 → 应用启动管理」关掉自动管理并开启自启动/后台活动";
        }
        if (s.contains("huawei")) {
            return "若开关置灰或找不到：① 先到「设置 → 系统和更新 → 纯净模式」关掉「增强防护」；② 点下方「解除受限」→ 右上角 ⋮ →「允许受限制的设置」；③ 点「防后台关闭」进入「设置 → 应用和服务 → 应用启动管理」改为手动管理并全开";
        }
        if (s.contains("xiaomi") || s.contains("redmi") || s.contains("poco")) {
            return "若开关置灰提示「受限设置」：先点一下置灰开关，再点下方「解除受限」→ 应用信息右上角 ⋮ 或页面底部点「允许受限制的设置」即可";
        }
        if (s.contains("oppo") || s.contains("oneplus") || s.contains("realme")) {
            return "若开关置灰：先点一下置灰开关，再点下方「解除受限」→ 右上角 ⋮ →「允许受限制的设置」；建议同时点「防后台关闭」允许后台运行";
        }
        if (s.contains("vivo") || s.contains("iqoo")) {
            return "若开关置灰：先点一下置灰开关，再点下方「解除受限」→ 右上角 ⋮（或高级权限）解除限制；建议同时点「防后台关闭」开启允许后台高耗电";
        }
        if (s.contains("samsung")) {
            return "若开关置灰：① 先点一下置灰开关，再点下方「解除受限」→ 右上角 ⋮ →「允许受限制的设置」；② 如仍被拦截，请到「设置 → 安全与隐私 → 自动拦截程序」临时关闭后再开启";
        }
        return "若开关置灰提示「受限设置」：先点一下置灰开关，再点下方「解除受限」在右上角 ⋮ 或页面底部允许即可";
    }

    private boolean startActivitySafe(Intent intent) {
        if (intent == null) return false;
        try {
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            android.app.Activity act = getActivity();
            if (act != null && !act.isFinishing()) {
                act.startActivity(intent);
                return true;
            }
            getContext().startActivity(intent);
            return true;
        } catch (Throwable ignored) {
            return false;
        }
    }

    @PluginMethod
    public void getLookupRoute(PluginCall call) {
        IO.execute(() -> {
            String request = call.getString("request", "");
            String[] apps = AgentRules.lookupApps(request);
            boolean available = PhoneAgentAccessibilityService.isRunning()
                    && !PhoneAgentAccessibilityService.lookupPackages(getContext(), apps).isEmpty();
            JSObject result = new JSObject();
            String tool = AgentRules.lookupTool(apps, available);
            if (tool.isEmpty() && call.getBoolean("fallback", false) && AgentRules.publicSearch(request)) {
                tool = "web_search";
            }
            result.put("tool", tool);
            call.resolve(result);
        });
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        IO.execute(() -> {
            boolean bound = PhoneAgentAccessibilityService.isRunning();
            boolean grantedInSettings = bound || PhoneAgentAccessibilityService.isEnabledInSettings(getContext());
            // On Samsung OneUI / Huawei / Honor / OPPO / vivo, AccessibilityService can take 200~600ms to finish
            // binding on cold launch or resume; wait briefly before reporting it as unbound!
            if (!bound && grantedInSettings) {
                for (int i = 0; i < 8; i++) {
                    try { Thread.sleep(80L); } catch (InterruptedException ignored) { break; }
                    if (PhoneAgentAccessibilityService.isRunning()) {
                        bound = true;
                        break;
                    }
                }
            }
            JSObject ret = new JSObject();
            ret.put("accessibilityEnabled", bound);
            ret.put("accessibilityGrantedInSettings", grantedInSettings);
            ret.put("micGranted", hasMicPermission());
            ret.put("overlayGranted", Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.canDrawOverlays(getContext()));
            boolean batteryIgnored = true;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                try {
                    android.os.PowerManager pm = (android.os.PowerManager) getContext().getSystemService(Context.POWER_SERVICE);
                    batteryIgnored = pm != null && pm.isIgnoringBatteryOptimizations(getContext().getPackageName());
                } catch (Throwable ignored) { batteryIgnored = false; }
            }
            ret.put("batteryIgnored", batteryIgnored);
            boolean notiEnabled = true;
            try {
                notiEnabled = androidx.core.app.NotificationManagerCompat.from(getContext()).areNotificationsEnabled();
            } catch (Throwable ignored) {}
            ret.put("notificationsEnabled", notiEnabled);
            boolean recogAvail = SpeechRecognizer.isRecognitionAvailable(getContext())
                    || (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && SpeechRecognizer.isOnDeviceRecognitionAvailable(getContext()));
            ret.put("speechAvailable", recogAvail);
            ret.put("audioCaptureAvailable", true);
            ret.put("sdkInt", Build.VERSION.SDK_INT);
            ret.put("canTakeScreenshot", Build.VERSION.SDK_INT >= Build.VERSION_CODES.R);
            ret.put("manufacturer", Build.MANUFACTURER == null ? "" : Build.MANUFACTURER);
            ret.put("brand", Build.BRAND == null ? "" : Build.BRAND);
            ret.put("brandLabel", buildBrandLabel());
            ret.put("a11yPathHint", buildA11yPathHint());
            ret.put("a11yBrandTips", buildA11yBrandTips());
            call.resolve(ret);
        });
    }

    // -------------------------------------------------- 后台虚拟屏执行（Shizuku）

    @PluginMethod
    public void shizukuStatus(PluginCall call) {
        IO.execute(() -> {
            JSObject ret = new JSObject();
            boolean installed = false;
            try {
                Intent li = getContext().getPackageManager().getLaunchIntentForPackage("moe.shizuku.privileged.api");
                installed = li != null;
            } catch (Throwable ignored) { }
            ret.put("shizukuInstalled", installed);
            ret.put("running", VdAgent.shizukuRunning());
            ret.put("granted", VdAgent.shizukuGranted());
            ret.put("backendEnabled", VdAgent.backendEnabled(getContext()));
            call.resolve(ret);
        });
    }

    /** 设置页提前授权：在主线程弹 Shizuku 系统授权框，等待用户点「始终允许」（最长 60 秒）。 */
    @PluginMethod
    public void requestShizukuPermission(PluginCall call) {
        IO.execute(() -> {
            boolean granted = VdAgent.requestShizukuPermissionBlocking(60);
            JSObject ret = new JSObject();
            ret.put("granted", granted);
            ret.put("running", VdAgent.shizukuRunning());
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void openShizukuApp(PluginCall call) {
        mainHandler.post(() -> {
            final android.content.Context ctx = getContext();
            boolean installed;
            try {
                ctx.getPackageManager().getPackageInfo("moe.shizuku.privileged.api", 0);
                installed = true;
            } catch (Throwable ignored) {
                installed = false;
            }
            if (installed) {
                try {
                    Intent i = ctx.getPackageManager().getLaunchIntentForPackage("moe.shizuku.privileged.api");
                    if (i == null) {
                        call.reject("Shizuku 已安装但无法打开，请到桌面手动启动");
                        return;
                    }
                    i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    ctx.startActivity(i);
                    JSObject ret = new JSObject();
                    ret.put("ok", true);
                    ret.put("installed", true);
                    ret.put("installing", false);
                    call.resolve(ret);
                } catch (Throwable t) {
                    call.reject("无法打开 Shizuku：" + (t.getMessage() == null ? t.toString() : t.getMessage()));
                }
                return;
            }
            // 没装 Shizuku：把 APK 内置的安装包（assets/shizuku.apk）解到缓存目录，再调起系统安装器让用户点「安装」
            IO.execute(() -> {
                try {
                    File apk = new File(ctx.getCacheDir(), "shizuku.apk");
                    try (InputStream in = ctx.getAssets().open("shizuku.apk");
                         FileOutputStream out = new FileOutputStream(apk)) {
                        byte[] buf = new byte[8192];
                        int n;
                        while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                    }
                    Uri uri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", apk);
                    mainHandler.post(() -> {
                        try {
                            Intent install = new Intent(Intent.ACTION_VIEW);
                            install.setDataAndType(uri, "application/vnd.android.package-archive");
                            install.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
                            ctx.startActivity(install);
                            JSObject ret = new JSObject();
                            ret.put("ok", true);
                            ret.put("installed", false);
                            ret.put("installing", true);
                            call.resolve(ret);
                        } catch (Throwable t) {
                            call.reject("无法调起 Shizuku 安装：" + (t.getMessage() == null ? t.toString() : t.getMessage()));
                        }
                    });
                } catch (Throwable t) {
                    call.reject("内置 Shizuku 安装包解包失败：" + (t.getMessage() == null ? t.toString() : t.getMessage()));
                }
            });
        });
    }

    @PluginMethod
    public void setVdEnabled(PluginCall call) {
        Boolean enabled = call.getBoolean("enabled", Boolean.TRUE);
        VdAgent.setBackendEnabled(getContext(), Boolean.TRUE.equals(enabled));
        JSObject ret = new JSObject();
        ret.put("enabled", VdAgent.backendEnabled(getContext()));
        call.resolve(ret);
    }

    @PluginMethod
    public void openOverlaySettings(PluginCall call) {
        mainHandler.post(() -> {
            String pkg = getContext().getPackageName();
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    Intent i = new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + pkg));
                    i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
                    android.app.Activity act = getActivity();
                    if (act != null && !act.isFinishing()) act.startActivity(i);
                    else getContext().startActivity(i);
                    JSObject ret = new JSObject();
                    ret.put("ok", true);
                    call.resolve(ret);
                    return;
                }
            } catch (Throwable ignored) {}
            openAppDetailsSettings(call);
        });
    }

    @PluginMethod
    public void openAppDetailsSettings(PluginCall call) {
        mainHandler.post(() -> {
            String pkg = getContext().getPackageName();
            String target = "";
            Intent details = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + pkg));
            if (startActivitySafe(details)) {
                target = "app_details";
            } else if (startActivitySafe(new Intent(Settings.ACTION_MANAGE_APPLICATIONS_SETTINGS))) {
                target = "manage_apps";
            } else if (startActivitySafe(new Intent(Settings.ACTION_SETTINGS))) {
                target = "settings";
            }
            if (!target.isEmpty()) {
                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("target", target);
                call.resolve(ret);
            } else {
                call.reject("无法自动跳转，请手动打开手机「设置 → 应用管理 → 口袋妖怪」");
            }
        });
    }

    private java.util.List<Intent> buildOemAccessibilityIntents() {
        String s = oemSignature();
        java.util.List<Intent> list = new java.util.ArrayList<>();
        // Standard Android ACTION_ACCESSIBILITY_SETTINGS (clean, ZERO :settings:* extras) works across
        // HarmonyOS, MagicOS, HyperOS, ColorOS, OriginOS, OneUI, and AOSP without triggering fragment SecurityException.
        list.add(new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS));
        if (s.contains("honor")) {
            list.add(new Intent().setClassName("com.hihonor.settings", "com.android.settings.Settings$AccessibilitySettingsActivity"));
            list.add(new Intent().setClassName("com.android.settings", "com.android.settings.Settings$AccessibilitySettingsActivity"));
            list.add(new Intent().setClassName("com.android.settings", "com.android.settings.Settings$MoreAssistanceSettingsActivity"));
        } else if (s.contains("huawei")) {
            list.add(new Intent().setClassName("com.android.settings", "com.android.settings.Settings$AccessibilitySettingsActivity"));
            list.add(new Intent().setClassName("com.huawei.settings", "com.android.settings.Settings$AccessibilitySettingsActivity"));
            list.add(new Intent().setClassName("com.android.settings", "com.android.settings.Settings$MoreAssistanceSettingsActivity"));
        } else if (s.contains("xiaomi") || s.contains("redmi") || s.contains("poco")) {
            list.add(new Intent().setClassName("com.android.settings", "com.android.settings.Settings$AccessibilitySettingsActivity"));
            list.add(new Intent().setClassName("com.android.settings", "com.android.settings.MiuiSettings"));
        } else if (s.contains("oppo") || s.contains("oneplus") || s.contains("realme")) {
            list.add(new Intent().setClassName("com.android.settings", "com.android.settings.Settings$AccessibilitySettingsActivity"));
            list.add(new Intent().setClassName("com.oplus.settings", "com.android.settings.Settings$AccessibilitySettingsActivity"));
        } else if (s.contains("vivo") || s.contains("iqoo")) {
            list.add(new Intent().setClassName("com.android.settings", "com.android.settings.Settings$AccessibilitySettingsActivity"));
        } else if (s.contains("samsung")) {
            list.add(new Intent().setClassName("com.android.settings", "com.android.settings.Settings$AccessibilitySettingsActivity"));
        } else {
            list.add(new Intent().setClassName("com.android.settings", "com.android.settings.Settings$AccessibilitySettingsActivity"));
        }
        return list;
    }

    @PluginMethod
    public void openAccessibilitySettings(PluginCall call) {
        mainHandler.post(() -> {
            // Show guidance Toast WHILE our Activity is still foreground so Android 11+ / HarmonyOS / MagicOS
            // never suppress it under background-toast restrictions, and it stays visible over Settings!
            final String pathHint = buildA11yPathHint();
            try {
                android.widget.Toast.makeText(getContext(), "👉 " + pathHint, android.widget.Toast.LENGTH_LONG).show();
            } catch (Throwable ignored) {}
            String target = "";
            for (Intent candidate : buildOemAccessibilityIntents()) {
                if (startActivitySafe(candidate)) {
                    target = "accessibility";
                    break;
                }
            }
            if (target.isEmpty() && startActivitySafe(new Intent(Settings.ACTION_SETTINGS))) {
                target = "settings";
            }
            if (!target.isEmpty()) {
                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("target", target);
                ret.put("brandLabel", buildBrandLabel());
                ret.put("hint", pathHint);
                call.resolve(ret);
            } else {
                call.reject("无法自动跳转，请手动打开：" + pathHint);
            }
        });
    }

    @PluginMethod
    public void requestMicPermission(PluginCall call) {
        if (hasMicPermission()) {
            JSObject ret = new JSObject();
            ret.put("granted", true);
            call.resolve(ret);
            return;
        }
        requestPermissionForAlias("microphone", call, "micPermCallback");
    }

    @PermissionCallback
    private void micPermCallback(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("granted", getPermissionState("microphone") == PermissionState.GRANTED || hasMicPermission());
        call.resolve(ret);
    }

    @PluginMethod
    public void startVoiceInput(PluginCall call) {
        if (!hasMicPermission()) {
            call.reject("请先授予麦克风权限");
            return;
        }
        final boolean hasCloud = SpeechRecognizer.isRecognitionAvailable(getContext());
        final boolean hasOnDevice = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
                && SpeechRecognizer.isOnDeviceRecognitionAvailable(getContext());
        // 没有任何系统语音服务时，直接走「本地录音 + 云端听写」，保证全机型可用
        if (!hasCloud && !hasOnDevice) {
            startCloudDictation(call);
            return;
        }
        mainHandler.post(() -> {
            if (isDictationBusy()) {
                call.reject("麦克风正在使用，请先结束录音或语音控机");
                return;
            }
            // 暂让待命录音，作废尚未执行的抢麦重试。保留唤醒会话本身。
            dictating = true;
            listenReqSeq.incrementAndGet();
            stopAudioCaptureInternal(true);
            sysRetryCount = 0;
            launchSystemRecognizer();
            mainHandler.removeCallbacks(dictationTimeout);
            mainHandler.postDelayed(dictationTimeout, 65000L);
            JSObject ret = new JSObject();
            ret.put("ok", true);
            call.resolve(ret);
        });
    }

    private boolean isDictationBusy() {
        return dictating || cloudDictating || (nativeRunner != null && nativeRunner.isActivelyListening())
                || (recordingAudio.get() && (nativeRunner == null || !nativeRunner.isWaitingForWakeWord()));
    }

    private void notifyVoiceError(final String message) {
        mainHandler.post(() -> {
            JSObject e = new JSObject();
            e.put("message", message);
            notifyListeners("voiceError", e);
        });
    }

    private Intent buildRecognizerIntent() {
        Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, "zh-CN");
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, "zh-CN");
        intent.putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, getContext().getPackageName());
        intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
        intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 3);
        intent.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 2200L);
        intent.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 1500L);
        intent.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_MINIMUM_LENGTH_MILLIS, 900L);
        return intent;
    }

    /** 只销毁系统 SpeechRecognizer，不动听写状态与超时计时（用于重建重试）。 */
    private void destroySystemRecognizerOnly() {
        SpeechRecognizer old = recognizer;
        recognizer = null;
        if (old != null) {
            try { old.cancel(); } catch (Throwable ignored) {}
            try { old.destroy(); } catch (Throwable ignored) {}
        }
    }

    /** 创建系统识别器并延后 startListening：部分 ROM（小米/荣耀/鸿蒙）绑定未完成就开录会立刻回调 ERROR_CLIENT(5)。 */
    private void launchSystemRecognizer() {
        destroySystemRecognizerOnly();
        if (!dictating || cloudDictating) return;
        try {
            if (SpeechRecognizer.isRecognitionAvailable(getContext())) {
                recognizer = SpeechRecognizer.createSpeechRecognizer(getContext());
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                recognizer = SpeechRecognizer.createOnDeviceSpeechRecognizer(getContext());
            }
        } catch (Throwable t) {
            recognizer = null;
        }
        if (recognizer == null) {
            fallbackToCloudDictation();
            return;
        }
        final SpeechRecognizer owner = recognizer;
        owner.setRecognitionListener(new RecognitionListener() {
            @Override public void onReadyForSpeech(Bundle params) {
                if (recognizer != owner) return;
                JSObject e = new JSObject();
                e.put("state", "ready");
                notifyListeners("voiceState", e);
            }
            @Override public void onBeginningOfSpeech() {
                if (recognizer != owner) return;
                JSObject e = new JSObject();
                e.put("state", "speaking");
                notifyListeners("voiceState", e);
            }
            @Override public void onRmsChanged(float rmsdB) {
                if (recognizer != owner) return;
                float norm = Math.max(0f, Math.min(1f, (rmsdB + 2f) / 12f));
                JSObject e = new JSObject();
                e.put("level", norm);
                notifyListeners("voiceLevel", e);
            }
            @Override public void onBufferReceived(byte[] buffer) {}
            @Override public void onEndOfSpeech() {
                if (recognizer != owner) return;
                JSObject e = new JSObject();
                e.put("state", "processing");
                notifyListeners("voiceState", e);
            }
            @Override public void onError(int error) {
                if (recognizer != owner) return;
                // ERROR_CLIENT(5)：多数是系统服务尚未就绪就开录，重建识别器重试一次
                if (error == SpeechRecognizer.ERROR_CLIENT && sysRetryCount < 1 && !cloudDictating) {
                    sysRetryCount++;
                    mainHandler.postDelayed(() -> {
                        if (dictating && !cloudDictating && recognizer == owner) launchSystemRecognizer();
                    }, 260L);
                    return;
                }
                // 系统识别器仍不可用（引擎被 ROM 屏蔽 / 无可用引擎 / 繁忙）→ 自动切到「本地录音 + 云端听写」
                if (shouldFallbackToCloud(error)) {
                    fallbackToCloudDictation();
                    return;
                }
                JSObject e = new JSObject();
                e.put("code", error);
                e.put("recoverable", error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT);
                e.put("message", mapSpeechError(error));
                notifyListeners("voiceError", e);
                finishDictation();
            }
            @Override public void onResults(Bundle results) {
                if (recognizer != owner) return;
                ArrayList<String> list = results == null ? null
                        : results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                float[] scores = results == null ? null
                        : results.getFloatArray(SpeechRecognizer.CONFIDENCE_SCORES);
                String best = "";
                if (list != null && !list.isEmpty()) {
                    int bestIdx = 0;
                    if (scores != null && scores.length == list.size()) {
                        float maxScore = scores[0];
                        for (int i = 1; i < scores.length; i++) {
                            if (scores[i] > maxScore) { maxScore = scores[i]; bestIdx = i; }
                        }
                    }
                    best = list.get(bestIdx) == null ? "" : list.get(bestIdx).trim();
                }
                JSObject e = new JSObject();
                e.put("text", best);
                e.put("final", true);
                notifyListeners("voiceResult", e);
                finishDictation();
            }
            @Override public void onPartialResults(Bundle partialResults) {
                if (recognizer != owner) return;
                ArrayList<String> list = partialResults == null ? null
                        : partialResults.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                String text = (list != null && !list.isEmpty()) ? list.get(0) : "";
                if (!text.isEmpty()) {
                    JSObject e = new JSObject();
                    e.put("text", text);
                    e.put("final", false);
                    notifyListeners("voiceResult", e);
                }
            }
            @Override public void onEvent(int eventType, Bundle params) {}
        });
        final Intent intent = buildRecognizerIntent();
        mainHandler.postDelayed(() -> {
            if (recognizer != owner || !dictating || cloudDictating) return;
            try {
                owner.startListening(intent);
            } catch (Throwable t) {
                fallbackToCloudDictation();
            }
        }, 180L);
    }

    private boolean shouldFallbackToCloud(int error) {
        if (error == SpeechRecognizer.ERROR_CLIENT || error == SpeechRecognizer.ERROR_AUDIO
                || error == SpeechRecognizer.ERROR_RECOGNIZER_BUSY || error == SpeechRecognizer.ERROR_SERVER) {
            return true;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            if (error == SpeechRecognizer.ERROR_SERVER_DISCONNECTED || error == SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED
                    || error == SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE) return true;
        }
        return false;
    }

    /** 系统识别器不可用时，无缝切到本地录音 + 云端听写（不依赖任何系统语音引擎）。 */
    private void fallbackToCloudDictation() {
        if (cloudDictating) return;
        destroySystemRecognizerOnly();
        dictating = true;
        cloudAbort = false;
        cloudStopRequested = false;
        startCloudDictationInternal(null);
    }

    private void startCloudDictation(final PluginCall call) {
        mainHandler.post(() -> {
            if (isDictationBusy()) {
                call.reject("麦克风正在使用，请先结束录音或语音控机");
                return;
            }
            dictating = true;
            cloudAbort = false;
            cloudStopRequested = false;
            startCloudDictationInternal(call);
        });
    }

    private void startCloudDictationInternal(final PluginCall call) {
        cloudDictating = true;
        listenReqSeq.incrementAndGet();
        stopAudioCaptureInternal(true);
        final int sampleRate = 16000;
        int minBuf = AudioRecord.getMinBufferSize(sampleRate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
        if (minBuf <= 0) minBuf = 6400;
        final int bufBytes = Math.max(minBuf * 2, 6400);
        AudioRecord opened = null;
        final int[] sources = new int[] {
                MediaRecorder.AudioSource.VOICE_RECOGNITION,
                MediaRecorder.AudioSource.MIC,
                MediaRecorder.AudioSource.DEFAULT
        };
        for (int src : sources) {
            opened = openAudioRecord(src, sampleRate, bufBytes);
            if (opened != null) break;
            try { Thread.sleep(80L); } catch (InterruptedException ignored) {}
        }
        if (opened == null) {
            cloudDictating = false;
            dictating = false;
            notifyVoiceError("麦克风初始化失败，请检查是否被其他应用占用");
            if (call != null) call.reject("麦克风初始化失败");
            return;
        }
        final AudioRecord recorder = opened;
        cloudDictationRecorder = recorder;
        mainHandler.removeCallbacks(dictationTimeout);
        mainHandler.postDelayed(dictationTimeout, 65000L);
        if (call != null) {
            JSObject ret = new JSObject();
            ret.put("ok", true);
            call.resolve(ret);
        }
        Thread t = new Thread(() -> runCloudDictation(recorder, sampleRate), "cloud-dictation");
        t.setDaemon(true);
        cloudDictationThread = t;
        t.start();
    }

    /** 本机直接录音（16k 单声道）→ 静音自动断句（或手动停止）→ 云端听写，全机型可用 */
    private void runCloudDictation(AudioRecord recorder, int sampleRate) {
        final java.io.ByteArrayOutputStream pcm = new java.io.ByteArrayOutputStream(96000);
        final java.util.ArrayDeque<byte[]> preRoll = new java.util.ArrayDeque<>();
        final short[] frame = new short[1600]; // 100ms
        boolean speaking = false;
        double noiseFloor = -1;
        long silenceMs = 0, totalMs = 0, speechMs = 0;
        boolean micSilent = false;
        try {
            JSObject ready = new JSObject();
            ready.put("state", "ready");
            notifyListeners("voiceState", ready);
            while (!cloudAbort && !cloudStopRequested) {
                int n = recorder.read(frame, 0, frame.length);
                if (n < 0) { micSilent = true; break; }
                if (n == 0) continue;
                long ms = Math.max(1L, n * 1000L / sampleRate);
                totalMs += ms;
                double sum = 0, sq = 0;
                for (int i = 0; i < n; i++) { sum += frame[i]; sq += (double) frame[i] * frame[i]; }
                double mean = sum / n;
                double rms = Math.sqrt(Math.max(0, sq / n - mean * mean));
                byte[] raw = new byte[n * 2];
                for (int i = 0; i < n; i++) {
                    raw[2 * i] = (byte) frame[i];
                    raw[2 * i + 1] = (byte) (frame[i] >> 8);
                }
                if (noiseFloor < 0) noiseFloor = Math.max(10, Math.min(400, rms));
                if (!speaking) {
                    preRoll.addLast(raw);
                    while (preRoll.size() > 6) preRoll.removeFirst(); // 600ms 预录，避免吞掉首字
                    double onset = Math.max(noiseFloor * 2.4, 55);
                    if (rms >= onset) {
                        speechMs += ms;
                        if (speechMs >= 160) {
                            speaking = true;
                            for (byte[] chunk : preRoll) pcm.write(chunk, 0, chunk.length);
                            preRoll.clear();
                            JSObject st = new JSObject();
                            st.put("state", "speaking");
                            notifyListeners("voiceState", st);
                        }
                    } else {
                        speechMs = 0;
                        noiseFloor = noiseFloor * 0.92 + Math.min(rms, 400) * 0.08;
                    }
                } else {
                    pcm.write(raw, 0, raw.length);
                    double hold = Math.max(noiseFloor * 2.0, 45);
                    if (rms >= hold) silenceMs = 0; else silenceMs += ms;
                    if (silenceMs >= 1300 && pcm.size() > 6400) break;
                }
                if (totalMs >= 55000) break;
            }
            if (!speaking && cloudStopRequested && pcm.size() == 0) {
                for (byte[] chunk : preRoll) pcm.write(chunk, 0, chunk.length);
            }
        } catch (Throwable ignored) {
        } finally {
            try { recorder.stop(); } catch (Throwable ignored) {}
            try { recorder.release(); } catch (Throwable ignored) {}
            if (cloudDictationRecorder == recorder) cloudDictationRecorder = null;
        }
        if (cloudAbort) return;
        final byte[] raw = pcm.toByteArray();
        if (raw.length < 3200) {
            notifyVoiceError(micSilent ? "麦克风没有声音，请检查是否被其他应用占用" : "没有听清，请再说一次");
            completeCloudDictation();
            return;
        }
        final byte[] wav = VoicePcm.toWav(raw);
        if (wav == null) {
            notifyVoiceError("没有听清，请再说一次");
            completeCloudDictation();
            return;
        }
        JSObject st = new JSObject();
        st.put("state", "processing");
        notifyListeners("voiceState", st);
        IO.execute(() -> {
            try {
                final String text = DictationStt.transcribe(wav);
                if (cloudAbort) return;
                mainHandler.post(() -> {
                    if (cloudAbort) return;
                    JSObject e = new JSObject();
                    e.put("text", text == null ? "" : text.trim());
                    e.put("final", true);
                    notifyListeners("voiceResult", e);
                    completeCloudDictation();
                });
            } catch (Throwable err) {
                if (cloudAbort) return;
                String msg = err.getMessage() == null ? "网络异常" : err.getMessage();
                if (msg.length() > 24) msg = msg.substring(0, 24);
                notifyVoiceError("语音识别失败，请重试（" + msg + "）");
                completeCloudDictation();
            }
        });
    }

    private void completeCloudDictation() {
        cloudDictating = false;
        cloudStopRequested = false;
        mainHandler.post(this::finishDictation);
    }

    private void abortCloudDictation() {
        cloudAbort = true;
        cloudStopRequested = true;
        AudioRecord r = cloudDictationRecorder;
        cloudDictationRecorder = null;
        if (r != null) {
            try { r.stop(); } catch (Throwable ignored) {}
        }
        cloudDictating = false;
        mainHandler.removeCallbacks(dictationTimeout);
    }

    @PluginMethod
    public void stopVoiceInput(PluginCall call) {
        mainHandler.post(() -> {
            final boolean cancel = Boolean.TRUE.equals(call.getBoolean("cancel", false));
            if (cloudDictating) {
                if (cancel) {
                    abortCloudDictation();
                    finishDictation();
                } else {
                    cloudStopRequested = true;
                    mainHandler.removeCallbacks(dictationTimeout);
                    mainHandler.postDelayed(dictationTimeout, 12000L);
                }
                JSObject ret = new JSObject();
                ret.put("ok", true);
                call.resolve(ret);
                return;
            }
            if (recognizer != null) {
                if (cancel) {
                    finishDictation();
                } else {
                    mainHandler.removeCallbacks(dictationTimeout);
                    mainHandler.postDelayed(dictationTimeout, 4500L);
                    try { recognizer.stopListening(); } catch (Throwable ignored) { dictationTimeout.run(); }
                }
            }
            JSObject ret = new JSObject();
            ret.put("ok", true);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void startNativeSession(PluginCall call) {
        if (ScheduledTaskExecutor.isRunning() || (nativeRunner != null && nativeRunner.isRunningTask())) {
            call.reject("手机助手正在执行，请等当前任务结束");
            return;
        }
        if (!hasMicPermission()) {
            call.reject("请先授予麦克风权限");
            return;
        }
        boolean standby = Boolean.TRUE.equals(call.getBoolean("standby", false));
        if (nativeRunner != null) {
            synchronized (nativeRunner) {
                if (nativeRunner.isRunningTask() || (standby && (nativeRunner.isSessionActive() || !nativeRunner.isWakeWordEnabled()))) {
                    call.reject("当前不能切换到语音模式");
                    return;
                }
                PhoneAgentAccessibilityService.disarmBackToChat();
                if (standby) nativeRunner.startWakeStandby();
                else nativeRunner.startSession();
            }
        }
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void ensureNativeListening(PluginCall call) {
        boolean force = Boolean.TRUE.equals(call.getBoolean("force", false));
        JSObject ret = new JSObject();
        if (!hasMicPermission()) {
            call.reject("请先授予麦克风权限");
            return;
        }
        if (nativeRunner == null || !nativeRunner.isSessionActive() || nativeRunner.isWaitingForWakeWord()) {
            ret.put("state", "idle");
            ret.put("restarted", false);
            call.resolve(ret);
            return;
        }
        if (nativeRunner.isBusy()) {
            ret.put("state", "running");
            ret.put("restarted", false);
            call.resolve(ret);
            return;
        }
        if (speechActiveNow) {
            if (force) {
                finishCurrentSpeech();
                ret.put("state", "processing");
            } else {
                ret.put("state", "speaking");
            }
            ret.put("restarted", false);
            call.resolve(ret);
            return;
        }
        long now = System.currentTimeMillis();
        Thread t = audioThread;
        boolean threadRunning = t != null && t.isAlive();
        boolean alive = recordingAudio.get() && threadRunning;
        boolean staleZero = alive && (now - lastAudioSignalMs) > 1800L;
        if (!force && (now - lastResumeReviveMs < 800L)) {
            ret.put("state", "listening");
            ret.put("restarted", false);
            call.resolve(ret);
            return;
        }
        if (force || (!alive && !threadRunning) || staleZero) {
            lastResumeReviveMs = now;
            final String reason = force ? "manual" : (!alive ? "mic_dead" : "mic_muted");
            IO.execute(() -> {
                if (nativeRunner != null && nativeRunner.shouldListenOnResume() && !speechActiveNow) {
                    nativeRunner.resumeListeningOnForeground(reason);
                }
            });
            ret.put("state", "listening");
            ret.put("restarted", true);
        } else {
            ret.put("state", "listening");
            ret.put("restarted", false);
        }
        call.resolve(ret);
    }

    @PluginMethod
    public void stopNativeSession(PluginCall call) {
        String id = call.getString("requestId", "");
        if (!id.isEmpty() && !id.equals(activeGoalId)) {
            call.resolve();
            return;
        }
        if (nativeRunner != null) {
            synchronized (nativeRunner) {
                if (!id.isEmpty() && !id.equals(activeGoalId)) {
                    call.resolve();
                    return;
                }
                PhoneAgentAccessibilityService.disarmBackToChat();
                if (call.getBoolean("restoreWake", false) && hasMicPermission()) nativeRunner.closeAndRestoreWake("user_close");
                else nativeRunner.stopSession("user_close");
            }
        } else stopAudioCaptureInternal(true);
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void interruptNative(PluginCall call) {
        if (nativeRunner != null && nativeRunner.isSessionActive()) {
            nativeRunner.interruptCurrentTask(true);
        }
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    /** 持久化「流式对话」站点的接口/密钥/模型：定时任务原生执行时照此调用大模型。 */
    private void savePlannerPrefs(String url, String key, String model, boolean vision) {
        try {
            android.content.SharedPreferences sp = getContext().getSharedPreferences("pocket_planner", Context.MODE_PRIVATE);
            sp.edit()
                .putString("url", url == null ? "" : url.trim())
                .putString("key", key == null ? "" : key.trim())
                .putString("model", model == null ? "" : model.trim())
                .putBoolean("vision", vision)
                .apply();
        } catch (Throwable ignored) {}
    }

    @PluginMethod
    public void savePlannerConfig(PluginCall call) {
        try {
            savePlannerPrefs(call.getString("url", ""), call.getString("key", ""),
                    call.getString("model", ""), call.getBoolean("vision", true));
            JSObject ret = new JSObject();
            ret.put("ok", true);
            call.resolve(ret);
        } catch (Throwable t) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            call.resolve(ret);
        }
    }

    @PluginMethod
    public void runNativeGoal(PluginCall call) {
        String goal = call.getString("goal", "").trim();
        if (goal.isEmpty()) {
            call.reject("指令为空");
            return;
        }
        if (nativeRunner == null) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("reason", "unavailable");
            call.resolve(ret);
            return;
        }
        synchronized (nativeRunner) {
            // "oneshot" (chat entry): run a single goal, fire goalResult, auto teardown.
            // default (skydive keyboard): legacy behavior — keep the voice session alive after the goal.
            boolean oneshot = "oneshot".equals(call.getString("mode", ""));
            if (!oneshot && (nativeRunner.isRunningTask() || ScheduledTaskExecutor.isRunning())) {
                call.reject("手机助手正在执行，请等当前任务结束");
                return;
            }
            if (oneshot) {
                // Only reject when an action loop is genuinely mid-flight. A live voice session
                // (sessionActive) or ongoing STT (transcribing) must NOT block a chat goal:
                // runGoalInternal takes over the mic/session by itself.
                if (nativeRunner.isRunningTask() || ScheduledTaskExecutor.isRunning()) {
                    JSObject ret = new JSObject();
                    ret.put("ok", false);
                    ret.put("reason", "busy");
                    call.resolve(ret);
                    return;
                }
                String execMode = call.getString("execMode", "all");
                if (execMode == null || execMode.trim().isEmpty()) execMode = "all";
                PhoneAgentAccessibilityService svc = PhoneAgentAccessibilityService.getInstance();
                if (svc == null && !"bg".equals(execMode)) {
                    JSObject ret = new JSObject();
                    ret.put("ok", false);
                    ret.put("reason", "no_a11y");
                    call.resolve(ret);
                    return;
                }
                // Optional planner override from the chat station config (tried before built-in engines).
                String pUrl = call.getString("plannerUrl", "");
                String pKey = call.getString("plannerKey", "");
                String pModel = call.getString("plannerModel", "");
                boolean pVision = call.getBoolean("plannerVision", true);
                final boolean useOverride = !pUrl.trim().isEmpty() && !pKey.trim().isEmpty() && !pModel.trim().isEmpty();
                if (useOverride) {
                    nativeRunner.setPlannerOverride(pUrl, pKey, pModel, pVision);
                    savePlannerPrefs(pUrl, pKey, pModel, pVision);
                } else {
                    nativeRunner.clearPlannerOverride();
                }
                final String requestId = call.getString("requestId", "");
                final String traceGroupId = call.getString("traceGroupId", "");
                activeGoalId = requestId;
                nativeRunner.setGoalResultListener((summary, ok) -> {
                    if (requestId.equals(activeGoalId)) activeGoalId = "";
                    if (useOverride) nativeRunner.clearPlannerOverride();
                    JSObject evt = new JSObject();
                    evt.put("summary", summary);
                    evt.put("ok", ok);
                    evt.put("requestId", requestId);
                    evt.put("done", true);
                    evt.put("ts", System.currentTimeMillis());
                    if (!requestId.isEmpty()) {
                        if (completedGoalResults.size() > 24) completedGoalResults.clear();
                        completedGoalResults.put(requestId, evt);
                    }
                    notifyListeners("goalResult", evt);
                });
                stopAudioCaptureInternal(true);
                nativeRunner.runGoalOneShot(goal, call.getString("request", goal), call.getObject("document"), execMode,
                        traceGroupId != null && !traceGroupId.trim().isEmpty() ? traceGroupId.trim() : ("chat_" + requestId));
            } else {
                stopAudioCaptureInternal(true);
                nativeRunner.runKeyboardGoal(goal);
            }
        }
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void pollGoalResult(PluginCall call) {
        String requestId = call.getString("requestId", "").trim();
        JSObject cached = requestId.isEmpty() ? null : completedGoalResults.get(requestId);
        if (cached != null) {
            call.resolve(cached);
            return;
        }
        boolean running = nativeRunner != null && nativeRunner.isRunningTask();
        boolean isCurrent = !requestId.isEmpty() && requestId.equals(activeGoalId);
        JSObject ret = new JSObject();
        if (!running && !isCurrent) {
            ret.put("done", true);
            ret.put("ok", false);
            ret.put("summary", "任务已结束");
            ret.put("requestId", requestId);
        } else {
            ret.put("done", false);
            ret.put("running", running);
            ret.put("requestId", requestId);
        }
        call.resolve(ret);
    }

    @PluginMethod
    public void startVoiceSession(PluginCall call) {
        PhoneAgentAccessibilityService.setSessionActive(true);
        if (hasMicPermission() && !VoiceAgentForegroundService.isRunning()) {
            VoiceAgentForegroundService.start(getContext());
        }
        JSObject ret = new JSObject();
        ret.put("ok", true);
        ret.put("fgs", VoiceAgentForegroundService.isRunning());
        call.resolve(ret);
    }

    @PluginMethod
    public void stopVoiceSession(PluginCall call) {
        stopAudioCaptureInternal(true);
        PhoneAgentAccessibilityService.setSessionActive(false);
        VoiceAgentForegroundService.stop(getContext());
        PhoneAgentAccessibilityService svc = PhoneAgentAccessibilityService.getInstance();
        if (svc != null) svc.hideOverlay();
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void startAudioCapture(PluginCall call) {
        if (!hasMicPermission()) {
            call.reject("请先授予麦克风权限");
            return;
        }
        final boolean bargeInMode = Boolean.TRUE.equals(call.getBoolean("bargeIn", false));
        if (nativeRunner != null && nativeRunner.isSessionActive()) {
            if (nativeRunner.isWaitingForWakeWord() && !nativeRunner.isRunningTask()) {
                nativeRunner.handoffToWebCapture();
            }
            else { call.reject("助手正在使用麦克风"); return; }
        }
        String err = startAudioCaptureInternal(bargeInMode, 0, call.getBoolean("manual", false), call.getInt("captureId", 0));
        if (err != null) {
            call.reject(err);
            return;
        }
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    private String startAudioCaptureInternal(boolean bargeInMode, int reqId, boolean manual, int captureId) {
        synchronized (audioLock) {
            final boolean nativeCapture = reqId != 0;
            if (dictating) return nativeCapture ? null : "请先结束对话语音输入";
            if (nativeCapture && (reqId != listenReqSeq.get() || nativeRunner == null
                    || !nativeRunner.shouldListenOnResume() || !hasMicPermission())) return null;
            stopAudioCaptureInternal(true);
            final int sampleRate = VoiceSegmenter.SAMPLE_RATE;
            int minBuf = AudioRecord.getMinBufferSize(sampleRate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
            if (minBuf <= 0) return "当前设备不支持 16kHz 麦克风录音";
            final AudioManager am = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
            final int bufBytes = Math.max(minBuf * 2, 6400);
            boolean standby = nativeCapture && nativeRunner.isWaitingForWakeWord();
            // Preserve device gain for active commands. Some devices successfully open
            // a source but return digital silence, so also switch on a failed read.
            boolean filteredMode = standby || bargeInMode;
            VoiceCapturePolicy.InputRoute route = filteredMode ? standbyInput : commandInput;
            int source = route.preferred();
            AudioRecord opened = openAudioRecord(source, sampleRate, bufBytes);
            if (opened == null) {
                try { Thread.sleep(150L); } catch (InterruptedException ignored) {}
                opened = openAudioRecord(source, sampleRate, bufBytes);
            }
            if (opened == null) {
                source = route.other(source);
                opened = openAudioRecord(source, sampleRate, bufBytes);
            }
            final int usedSource = source;
            if (opened == null) {
                if (standby) {
                    sWakeCaptureAlive = false;
                    sWakeAudioSource = "init_failed";
                    sWakeSilentCount++;
                    sWakeLastEvent = "麦克风初始化失败（被占用或受限）";
                    pushWakeTimeline("CAPTURE_ERR", "AudioRecord 打开失败 src=" + audioSourceName(source)
                            + " fgs=" + VoiceAgentForegroundService.getActiveFgsType());
                    long nowMs = System.currentTimeMillis();
                    if (nowMs - sLastWakeSilentLogMs >= 30_000L) {
                        sLastWakeSilentLogMs = nowMs;
                        appendVoiceChainEvent(getContext(), "语音唤醒待命会话", false,
                                "AudioRecord 无法打开，可能被其他应用占用或系统限制", "",
                                java.util.Arrays.asList(
                                        "⚠ 待命麦克风初始化失败 · 通道=" + audioSourceName(source) + " · FGS=" + VoiceAgentForegroundService.getActiveFgsType()));
                    }
                }
                return "麦克风初始化失败，请检查是否被其他应用占用";
            }
            final AudioRecord recorder = opened;
            final int mySeq = captureSeq.incrementAndGet();
            activeAudioRecord.set(recorder);
            recordingAudio.set(true);
            discardAudio.set(false);
            speechActiveNow = false;
            lastAudioSignalMs = System.currentTimeMillis();
            if (standby) {
                sWakeCaptureAlive = true;
                sWakeAudioSource = audioSourceName(usedSource);
                sWakeLastEvent = "已启动待命采集(" + sWakeAudioSource + ")";
                pushWakeTimeline("CAPTURE_OPEN", "通道=" + sWakeAudioSource + " 16kHz buf=" + bufBytes
                        + "B FGS=" + VoiceAgentForegroundService.getActiveFgsType()
                        + " 灵敏度=" + antiInterferenceLevel);
            }

            audioThread = new Thread(() -> {
                final short[] frame = new short[1024];
                // 主动收音与待命唤醒统一联动三档灵敏度（0=灵敏，1=均衡，2=强抗干扰），不再把主动收音硬锁在 0 档
                VoiceSegmenter audio = new VoiceSegmenter(bargeInMode, !filteredMode);
                final int effectiveGateLevel = antiInterferenceLevel;
                // 主动聆听与插话均启用硬件 AEC+NS 抵消扬声器外放回声与稳态环境噪；保留 AGC（仅插话禁用）以免压低低增益麦克风灵敏度。
                boolean useAecNs = !standby;
                boolean disableHardwareAgc = bargeInMode && usedSource == MediaRecorder.AudioSource.VOICE_RECOGNITION;
                final AcousticEchoCanceler aec = useAecNs ? attachAec(recorder) : null;
                final NoiseSuppressor ns = useAecNs ? attachNs(recorder) : null;
                final AutomaticGainControl agc = disableHardwareAgc ? disableAgc(recorder) : null;
                long lastLevelMs = 0L;
                long mediaBlockedSinceMs = 0L;
                boolean notifiedMediaDuck = false;
                // 待命模式优先启用本地离线 Sherpa-ONNX KWS（~50-150ms 秒唤醒、0 流量、支持拼音自定义唤醒词）；不可用时无缝回落云端待命。
                final SherpaKwsEngine localKws = standby ? SherpaKwsEngine.getOrInit(getContext(), antiInterferenceLevel) : null;
                final com.k2fsa.sherpa.onnx.OnlineStream kwsStream = (localKws != null && localKws.isReady())
                        ? localKws.createStream(nativeRunner.getWakeWordPhrase()) : null;
                String localWakeHit = null;
                boolean kwsReadyLogged = false;
                boolean kwsWasBlocked = false;
                long kwsZeroMs = 0L;
                boolean kwsHasSignal = false;
                byte[] accepted = null;
                boolean missingInput = false;
                int filled = 0;
                long lastFrameMs = android.os.SystemClock.elapsedRealtime();
                boolean duckOnly = !standby && !bargeInMode;
                try (VoicePlaybackGuard playback = new VoicePlaybackGuard(am, mainHandler, manual || !standby, standby, duckOnly)) {
                    while (captureSeq.get() == mySeq && recordingAudio.get()) {
                        // A blocking read may never return on a stalled input. Assemble
                        // complete 64 ms frames so short reads never distort the detector.
                        int n = recorder.read(frame, filled, frame.length - filled, AudioRecord.READ_NON_BLOCKING);
                        if (captureSeq.get() != mySeq || discardAudio.get()) return;
                        if (!recordingAudio.get()) break;
                        long readMs = android.os.SystemClock.elapsedRealtime();
                        if (n < 0 || readMs - lastFrameMs > 1500) {
                            missingInput = true;
                            break;
                        }
                        filled += n;
                        if (filled < frame.length) {
                            android.os.SystemClock.sleep(Math.max(4, (frame.length - filled) * 1000 / sampleRate));
                            continue;
                        }
                        filled = 0;
                        lastFrameMs = readMs;
                        boolean blocked = playback.blocked(audio.speaking());
                        if (standby && kwsStream != null) {
                            // 计算当前帧 RMS 检测数字全零静默与外放拦截
                            double sq = 0;
                            for (int i = 0; i < frame.length; i++) sq += (double) frame[i] * frame[i];
                            double frameRms = Math.sqrt(sq / frame.length);
                            sWakeLastRms = frameRms;
                            sWakeMediaBlocked = blocked;
                            sWakeMediaBlockReason = blocked ? playback.lastBlockReason() : "";
                            if (blocked) {
                                if (!kwsWasBlocked) {
                                    kwsWasBlocked = true;
                                    localKws.resetStream(kwsStream);
                                    captureState(nativeCapture, captureId, "media");
                                    pushWakeTimeline("PLAYBACK_GATE", "外放拦截触发(KWS) reason=" + playback.lastBlockReason());
                                }
                                lastAudioSignalMs = System.currentTimeMillis();
                                continue;
                            }
                            if (kwsWasBlocked) {
                                kwsWasBlocked = false;
                                captureState(nativeCapture, captureId, "ready");
                            }
                            if (frameRms <= 1.0) {
                                kwsZeroMs += 64L;
                                if (kwsZeroMs >= (kwsHasSignal ? 8000L : 1536L)) {
                                    missingInput = true;
                                    break;
                                }
                            } else {
                                kwsZeroMs = 0L;
                                kwsHasSignal = true;
                                long nowSig = System.currentTimeMillis();
                                lastAudioSignalMs = nowSig;
                                sWakeLastSignalMs = nowSig;
                                if (!kwsReadyLogged) {
                                    kwsReadyLogged = true;
                                    route.signal(usedSource);
                                    captureState(nativeCapture, captureId, "ready");
                                    sWakeLastEvent = "本地离线KWS监听中(" + sWakeAudioSource + ")";
                                    pushWakeTimeline("KWS_READY", "Sherpa-ONNX 离线引擎就绪 通道=" + sWakeAudioSource
                                            + " 唤醒词=「" + nativeRunner.getWakeWordPhrase() + "」");
                                    if (nowSig - sLastWakeReadyLogMs >= 60_000L) {
                                        sLastWakeReadyLogMs = nowSig;
                                        appendVoiceChainEvent(getContext(), "语音唤醒待命会话", true,
                                                "本地离线唤醒就绪（Sherpa-ONNX KWS）· 通道 " + sWakeAudioSource
                                                        + " · 唤醒词「" + nativeRunner.getWakeWordPhrase() + "」",
                                                "", java.util.Arrays.asList(
                                                        String.format(Locale.ROOT,
                                                                "🟢 本地离线唤醒就绪（Sherpa-ONNX KWS · 0流量）· 通道=%s(16kHz) · FGS=%s · 灵敏度=%s · RMS=%.1f",
                                                                sWakeAudioSource, VoiceAgentForegroundService.getActiveFgsType(),
                                                                effectiveGateLevel == 0 ? "灵敏" : (effectiveGateLevel == 2 ? "强抗干扰" : "均衡"),
                                                                frameRms)));
                                    }
                                }
                            }
                            String hitKw = localKws.feedAndDetect(kwsStream, frame, frame.length);
                            if (hitKw != null) {
                                localWakeHit = hitKw;
                                break;
                            }
                            continue;
                        }
                        boolean mediaPlaying = !standby && playback.isPublicPlaying();
                        if (mediaPlaying && !notifiedMediaDuck) {
                            notifiedMediaDuck = true;
                            captureState(nativeCapture, captureId, "media_duck");
                            long nowLog = System.currentTimeMillis();
                            if (nowLog - sLastWakeMediaLogMs >= 15_000L) {
                                sLastWakeMediaLogMs = nowLog;
                                appendVoiceChainEvent(getContext(), "语音控机聆听", true,
                                        "检测到扬声器外放，已启用压低外放与回声消除收音", "",
                                        java.util.Arrays.asList(String.format(Locale.ROOT,
                                                "🔊 检测到扬声器外放(%s) · 已启用压低外放+回声消除(AEC=%s,NS=%s) · 通道=%s",
                                                playback.lastBlockReason(), aec != null ? "开" : "无", ns != null ? "开" : "无",
                                                audioSourceName(usedSource))), true);
                            }
                        } else if (!mediaPlaying && notifiedMediaDuck && !audio.speaking()) {
                            notifiedMediaDuck = false;
                        }
                        VoiceSegmenter.Event event = audio.accept(frame, frame.length, effectiveGateLevel, blocked, mediaPlaying);
                        if (captureSeq.get() != mySeq) return;
                        speechActiveNow = audio.speaking();
                        if (standby) {
                            sWakeLastRms = audio.level();
                            sWakeLastFloor = audio.floorLevel();
                            sWakeNonZeroRatio = audio.nonZeroRatio();
                            sWakeMediaBlocked = blocked;
                            sWakeMediaBlockReason = blocked ? playback.lastBlockReason() : "";
                            if (blocked) {
                                if (mediaBlockedSinceMs == 0L) mediaBlockedSinceMs = System.currentTimeMillis();
                                else if (System.currentTimeMillis() - mediaBlockedSinceMs >= 3000L
                                        && System.currentTimeMillis() - sLastWakeMediaLogMs >= 60_000L) {
                                    sLastWakeMediaLogMs = System.currentTimeMillis();
                                    sWakeLastEvent = "外放隔离暂停(" + sWakeMediaBlockReason + ")";
                                    appendVoiceChainEvent(getContext(), "语音唤醒待命会话", false,
                                            "检测到扬声器外放(" + sWakeMediaBlockReason + ")，待命唤醒已自动暂停防误触发", "",
                                            java.util.Arrays.asList(
                                                    "🔇 外放隔离暂停 · 触发源=" + sWakeMediaBlockReason + " · 通道=" + sWakeAudioSource));
                                }
                            } else {
                                mediaBlockedSinceMs = 0L;
                            }
                        }
                        if (event == VoiceSegmenter.Event.END || event == VoiceSegmenter.Event.REJECT) break;
                        if (event == VoiceSegmenter.Event.MIC_SILENT) {
                            missingInput = true;
                            break;
                        }
                        if (event == VoiceSegmenter.Event.MEDIA) {
                            captureState(nativeCapture, captureId, "media");
                            if (standby) pushWakeTimeline("PLAYBACK_GATE", "外放拦截触发 reason=" + playback.lastBlockReason());
                        }
                        if (event == VoiceSegmenter.Event.READY) {
                            route.signal(usedSource);
                            captureState(nativeCapture, captureId, "ready");
                            if (standby) {
                                sWakeLastSignalMs = System.currentTimeMillis();
                                sWakeLastEvent = "采集正常(" + sWakeAudioSource + ")";
                                pushWakeTimeline("SIGNAL_READY", String.format(Locale.ROOT,
                                        "通道=%s 非零帧=%.0f%% RMS=%.1f 底噪=%.1f ZCR=%.2f",
                                        sWakeAudioSource, audio.nonZeroRatio() * 100f, audio.level(), audio.floorLevel(), audio.lastZcr()));
                                if (sWakeLastSignalMs - sLastWakeReadyLogMs >= 60_000L) {
                                    sLastWakeReadyLogMs = sWakeLastSignalMs;
                                    appendVoiceChainEvent(getContext(), "语音唤醒待命会话", true,
                                            "待命就绪 · 通道 " + sWakeAudioSource + " · FGS=" + VoiceAgentForegroundService.getActiveFgsType()
                                                    + " · 唤醒词「" + nativeRunner.getWakeWordPhrase() + "」",
                                            "", java.util.Arrays.asList(
                                                    String.format(Locale.ROOT, "🟢 待命监听就绪 · 通道=%s(16kHz) · FGS=%s · 灵敏度=%s · RMS=%.1f 底噪=%.1f ZCR=%.2f",
                                                            sWakeAudioSource, VoiceAgentForegroundService.getActiveFgsType(),
                                                            effectiveGateLevel == 0 ? "灵敏" : (effectiveGateLevel == 2 ? "强抗干扰" : "均衡"),
                                                            audio.level(), audio.floorLevel(), audio.lastZcr())));
                                }
                            }
                        }
                        if (event == VoiceSegmenter.Event.TOO_LONG) {
                            captureState(nativeCapture, captureId, "too_long");
                            if (!standby) {
                                appendVoiceChainEvent(getContext(), "语音控机聆听", true,
                                        "单段收音达到上限，已自动复位继续聆听", "",
                                        java.util.Arrays.asList("⏱ 主动收音达上限自动复位 · 通道=" + audioSourceName(usedSource)), true);
                            }
                        }
                        if (event == VoiceSegmenter.Event.START) {
                            if (standby) {
                                pushWakeTimeline("VAD_START", String.format(Locale.ROOT,
                                        "检测到人声开口 RMS=%.1f 底噪=%.1f ZCR=%.2f gate=%d",
                                        audio.level(), audio.floorLevel(), audio.lastZcr(), effectiveGateLevel));
                            }
                            if (bargeInMode && !nativeCapture) {
                                JSObject bi = new JSObject();
                                bi.put("reason", "voice_barge_in");
                                notifyListeners("agentBargeIn", bi);
                            }
                            captureState(nativeCapture, captureId, "speaking");
                        }
                        long now = System.currentTimeMillis();
                        if (blocked || audio.level() > 1.0) {
                            lastAudioSignalMs = now;
                            if (standby && !blocked) sWakeLastSignalMs = now;
                        }
                        if (blocked) continue;
                        if (now - lastLevelMs >= 55L && (!nativeCapture || !nativeRunner.isWaitingForWakeWord())) {
                            lastLevelMs = now;
                            float norm = audio.meter();
                            JSObject lvl = new JSObject();
                            lvl.put("captureId", captureId);
                            lvl.put("level", norm);
                            notifyListeners("voiceLevel", lvl);
                            if (nativeCapture && nativeRunner.shouldListenOnResume()) {
                                PhoneAgentAccessibilityService svc = PhoneAgentAccessibilityService.getInstance();
                                if (svc != null) svc.updateOverlayAudioLevel(norm);
                            }
                        }
                    }
                    if (!missingInput && captureSeq.get() == mySeq && !discardAudio.get())
                        accepted = audio.finish(!recordingAudio.get(), playback.blocked(audio.speaking()));
                } catch (Throwable failure) {
                    missingInput = true;
                    accepted = null;
                } finally {
                    if (captureSeq.get() == mySeq) {
                        recordingAudio.set(false);
                        speechActiveNow = false;
                        if (standby) sWakeCaptureAlive = false;
                        activeAudioRecord.compareAndSet(recorder, null);
                    }
                    if (kwsStream != null) { try { kwsStream.release(); } catch (Throwable ignored) {} }
                    if (aec != null) { try { aec.release(); } catch (Throwable ignored) {} }
                    if (ns != null) { try { ns.release(); } catch (Throwable ignored) {} }
                    if (agc != null) { try { agc.release(); } catch (Throwable ignored) {} }
                    try { recorder.stop(); } catch (Throwable ignored) {}
                    try { recorder.release(); } catch (Throwable ignored) {}
                }

                if (discardAudio.get() || captureSeq.get() != mySeq) return;
                if (localWakeHit != null && nativeCapture) {
                    synchronized (nativeRunner) {
                        if (listenReqSeq.get() == reqId && captureSeq.get() == mySeq && nativeRunner.isWaitingForWakeWord()) {
                            nativeRunner.onLocalWakeWordDetected(localWakeHit);
                        }
                    }
                    return;
                }
                long elapsedMs = audio.duration();
                if (missingInput) {
                    route.failed(usedSource);
                    captureState(nativeCapture, captureId, "no_signal");
                    if (standby) {
                        sWakeSilentCount++;
                        String nextSrc = audioSourceName(route.preferred());
                        sWakeLastEvent = "麦克风无声(" + sWakeAudioSource + "→" + nextSrc + ")";
                        pushWakeTimeline("MIC_SILENT", String.format(Locale.ROOT,
                                "通道=%s→%s 非零帧=%.0f%% RMS=%.1f FGS=%s",
                                sWakeAudioSource, nextSrc, audio.nonZeroRatio() * 100f, audio.level(), VoiceAgentForegroundService.getActiveFgsType()));
                        long nowMs = System.currentTimeMillis();
                        if (nowMs - sLastWakeSilentLogMs >= 30_000L) {
                            sLastWakeSilentLogMs = nowMs;
                            appendVoiceChainEvent(getContext(), "语音唤醒待命会话", false,
                                    "通道 " + sWakeAudioSource + " 持续全零，已切换至 " + nextSrc + " 自动恢复", "",
                                    java.util.Arrays.asList(
                                            String.format(Locale.ROOT, "🔇 待命麦克风无声(%s→%s) · FGS=%s · 非零帧=%.0f%% RMS=%.1f",
                                                    sWakeAudioSource, nextSrc, VoiceAgentForegroundService.getActiveFgsType(),
                                                    audio.nonZeroRatio() * 100f, audio.level())));
                        }
                    }
                } else if (standby && accepted != null) {
                    pushWakeTimeline("VAD_END", String.format(Locale.ROOT,
                            "人声通过门限 dur=%dms speech=%dms max=%.0f avg=%.0f floor=%.0f → 送听写",
                            elapsedMs, audio.speechDurationMs(), audio.maxLevel(), audio.avgLevel(), audio.floorLevel()));
                } else if (!standby && accepted == null && !audio.lastRejectReason().isEmpty()) {
                    long nowMs = System.currentTimeMillis();
                    if (nowMs - sLastWakeRejectLogMs >= 6_000L) {
                        sLastWakeRejectLogMs = nowMs;
                        appendVoiceChainEvent(getContext(), "语音控机聆听", true,
                                "主动收音本地过滤：" + audio.lastRejectReason(), "",
                                java.util.Arrays.asList(String.format(Locale.ROOT,
                                        "🎛 主动收音本地过滤 · %s · 通道=%s · 录音=%dms · 底噪=%.1f",
                                        audio.lastRejectReason(), audioSourceName(usedSource), elapsedMs, audio.floorLevel())), true);
                    }
                } else if (standby && accepted == null && !audio.lastRejectReason().isEmpty()) {
                    sWakeRejectCount++;
                    sWakeLastEvent = "语音未过门限:" + audio.lastRejectReason();
                    pushWakeTimeline("VAD_REJECT", audio.lastRejectReason()
                            + String.format(Locale.ROOT, " (dur=%dms 非零=%.0f%%)", elapsedMs, audio.nonZeroRatio() * 100f));
                    long nowMs = System.currentTimeMillis();
                    if (nowMs - sLastWakeRejectLogMs >= 8_000L) {
                        sLastWakeRejectLogMs = nowMs;
                        appendVoiceChainEvent(getContext(), "语音唤醒待命会话", false,
                                "检测到说话但被门限过滤：" + audio.lastRejectReason(), "",
                                java.util.Arrays.asList(
                                        String.format(Locale.ROOT, "🎛 待命门限过滤 · %s · 通道=%s · 录音=%dms · 非零=%.0f%% 底噪=%.1f",
                                                audio.lastRejectReason(), sWakeAudioSource, elapsedMs,
                                                audio.nonZeroRatio() * 100f, audio.floorLevel())));
                    }
                }
                byte[] wav = null;
                try { wav = VoicePcm.toWav(accepted); } catch (Throwable ignored) {}
                if (captureSeq.get() != mySeq) return;
                if (nativeCapture) {
                    synchronized (nativeRunner) {
                        if (listenReqSeq.get() == reqId && captureSeq.get() == mySeq && nativeRunner.shouldListenOnResume())
                            nativeRunner.onAudioWavCaptured(wav, elapsedMs);
                    }
                    return;
                }
                JSObject evt = new JSObject();
                evt.put("captureId", captureId);
                evt.put("empty", wav == null);
                evt.put("missingInput", missingInput);
                evt.put("durationMs", elapsedMs);
                evt.put("bytes", wav == null ? 0 : wav.length);
                try {
                    if (wav != null) evt.put("base64", Base64.encodeToString(wav, Base64.NO_WRAP));
                } catch (Throwable ignored) {
                    evt.put("empty", true);
                    evt.put("bytes", 0);
                }
                notifyListeners("audioCaptured", evt);
            }, "PocketAudioCapture");
            audioThread.start();
            return null;
        }
    }

    private void captureState(boolean nativeCapture, int captureId, String state) {
        if (nativeCapture && nativeRunner.shouldListenOnResume()) nativeRunner.captureState(state);
        JSObject event = new JSObject();
        event.put("captureId", captureId);
        event.put("state", state);
        notifyListeners("voiceState", event);
    }

    @PluginMethod
    public void stopAudioCapture(PluginCall call) {
        boolean discard = Boolean.TRUE.equals(call.getBoolean("discard", false));
        stopAudioCaptureInternal(discard);
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    private AudioRecord openAudioRecord(int source, int sampleRate, int bufBytes) {
        AudioRecord rec = null;
        try {
            rec = new AudioRecord(
                    source,
                    sampleRate,
                    AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT,
                    bufBytes);
            if (rec.getState() != AudioRecord.STATE_INITIALIZED) {
                rec.release();
                return null;
            }
            rec.startRecording();
            if (rec.getRecordingState() != AudioRecord.RECORDSTATE_RECORDING) {
                rec.release();
                return null;
            }
            return rec;
        } catch (Throwable t) {
            if (rec != null) {
                try { rec.release(); } catch (Throwable ignored) {}
            }
            return null;
        }
    }

    private AcousticEchoCanceler attachAec(AudioRecord rec) {
        if (rec == null) return null;
        try {
            if (AcousticEchoCanceler.isAvailable()) {
                AcousticEchoCanceler aec = AcousticEchoCanceler.create(rec.getAudioSessionId());
                if (aec != null) {
                    if (aec.setEnabled(true) == 0 && aec.getEnabled()) return aec;
                    aec.release();
                }
            }
        } catch (Throwable ignored) {}
        return null;
    }

    private NoiseSuppressor attachNs(AudioRecord rec) {
        if (rec == null) return null;
        try {
            if (NoiseSuppressor.isAvailable()) {
                NoiseSuppressor ns = NoiseSuppressor.create(rec.getAudioSessionId());
                if (ns != null) {
                    ns.setEnabled(true);
                    return ns;
                }
            }
        } catch (Throwable ignored) {}
        return null;
    }

    /** Explicitly disable hardware AGC so distant bystanders are NOT boosted to foreground volume! */
    private AutomaticGainControl disableAgc(AudioRecord rec) {
        if (rec == null) return null;
        try {
            if (AutomaticGainControl.isAvailable()) {
                AutomaticGainControl agc = AutomaticGainControl.create(rec.getAudioSessionId());
                if (agc != null) {
                    agc.setEnabled(false);
                    return agc;
                }
            }
        } catch (Throwable ignored) {}
        return null;
    }

    private void finishCurrentSpeech() {
        int seq = captureSeq.get();
        IO.execute(() -> {
            synchronized (audioLock) {
                if (seq == captureSeq.get() && speechActiveNow) stopAudioCaptureInternal(false);
            }
        });
    }

    private void stopAudioCaptureInternal(boolean discard) {
        Thread t;
        AudioRecord recToStop;
        synchronized (audioLock) {
            if (discard) {
                captureSeq.incrementAndGet();
                discardAudio.set(true);
            }
            recordingAudio.set(false);
            speechActiveNow = false;
            t = audioThread;
            if (discard) audioThread = null;
            recToStop = activeAudioRecord.getAndSet(null);
        }
        // 仅在丢弃录音时强行 stop() 立即打断；用户点「完成」正常收尾时让 audioThread 在 64ms 内自然退出并触发 audio.finish()，绝不误丢语音！
        if (discard && recToStop != null) {
            try { recToStop.stop(); } catch (Throwable ignored) {}
        }
        boolean isMain = Looper.myLooper() == Looper.getMainLooper();
        if (discard && recToStop != null && !isMain && t != null && t.isAlive() && t != Thread.currentThread()) {
            try { t.join(350L); } catch (InterruptedException ignored) {}
        }
    }

    private void finishDictation() {
        destroyRecognizerLocked();
        // 待命时 sessionActive 也为 true。仅恢复仍需要收音的会话，不重启已关闭的唤醒。
        if (nativeRunner != null && nativeRunner.shouldListenOnResume() && hasMicPermission()) {
            nativeRunner.resumeListeningOnForeground("dictation_end");
        }
    }

    private void destroyRecognizerLocked() {
        mainHandler.removeCallbacks(dictationTimeout);
        SpeechRecognizer old = recognizer;
        recognizer = null;
        if (old != null) {
            try { old.cancel(); } catch (Throwable ignored) {}
            try { old.destroy(); } catch (Throwable ignored) {}
        }
        if (cloudDictating) abortCloudDictation();
        dictating = false;
    }

    @PluginMethod
    public void captureScreen(PluginCall call) {
        final PhoneAgentAccessibilityService svc = PhoneAgentAccessibilityService.getInstance();
        if (svc == null) {
            call.reject("请先在系统设置中开启「口袋妖怪 · 语音控机助手」无障碍服务");
            return;
        }
        final boolean withScreenshot = Boolean.TRUE.equals(call.getBoolean("withScreenshot", true));
        IO.execute(() -> {
            try {
                JSONObject data = svc.captureScreenState(withScreenshot);
                JSObject ret = new JSObject();
                ret.put("screenWidth", data.optInt("screenWidth", 1080));
                ret.put("screenHeight", data.optInt("screenHeight", 2400));
                ret.put("packageName", data.optString("packageName", ""));
                ret.put("screenshotBase64", data.optString("screenshotBase64", ""));
                JSONArray rawNodes = data.optJSONArray("nodes");
                ret.put("nodesJson", rawNodes == null ? "[]" : rawNodes.toString());
                call.resolve(ret);
            } catch (Throwable t) {
                call.reject("读取屏幕状态失败: " + t.getMessage());
            }
        });
    }

    @PluginMethod
    public void performAction(PluginCall call) {
        final String action = call.getString("action", "").trim().toLowerCase(Locale.ROOT);
        // App launch & volume controls do NOT require AccessibilityService!
        if ("launch".equals(action) || "volume_up".equals(action) || "volume_down".equals(action) || "volume_mute".equals(action)) {
            IO.execute(() -> {
                try {
                    boolean ok = false;
                    String detail = "";
                    if ("launch".equals(action)) {
                        PhoneAgentAccessibilityService a11ySvc = PhoneAgentAccessibilityService.getInstance();
                        String launched = PhoneAgentAccessibilityService.launchAppByName(
                                a11ySvc != null ? a11ySvc : getContext(), call.getString("app", ""));
                        ok = !launched.isEmpty();
                        detail = launched;
                    } else {
                        AudioManager am = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
                        if (am != null) {
                            int dir = "volume_up".equals(action) ? AudioManager.ADJUST_RAISE
                                    : ("volume_down".equals(action) ? AudioManager.ADJUST_LOWER : AudioManager.ADJUST_MUTE);
                            am.adjustStreamVolume(AudioManager.STREAM_MUSIC, dir, AudioManager.FLAG_SHOW_UI);
                            ok = true;
                        }
                    }
                    JSObject ret = new JSObject();
                    ret.put("ok", ok);
                    ret.put("detail", detail);
                    call.resolve(ret);
                } catch (Throwable t) {
                    call.reject("执行动作失败: " + t.getMessage());
                }
            });
            return;
        }
        final PhoneAgentAccessibilityService svc = PhoneAgentAccessibilityService.getInstance();
        if (svc == null) {
            call.reject("无障碍服务未开启");
            return;
        }
        IO.execute(() -> {
            try {
                boolean ok = false;
                String detail = "";
                switch (action) {
                    case "tap":
                        ok = svc.tap(call.getFloat("x", 0f), call.getFloat("y", 0f), 55L);
                        break;
                    case "long_press":
                        ok = svc.tap(call.getFloat("x", 0f), call.getFloat("y", 0f),
                                Math.max(500L, call.getInt("durationMs", 700)));
                        break;
                    case "swipe":
                        ok = svc.swipe(
                                call.getFloat("x1", 500f), call.getFloat("y1", 1500f),
                                call.getFloat("x2", 500f), call.getFloat("y2", 600f),
                                Math.max(120L, call.getInt("durationMs", 180)));
                        break;
                    case "scroll_down": {
                        int[] sz = svc.getRealScreenSize();
                        ok = svc.swipe(sz[0] * 0.5f, sz[1] * 0.72f, sz[0] * 0.5f, sz[1] * 0.28f, 180L);
                        break;
                    }
                    case "scroll_up": {
                        int[] sz = svc.getRealScreenSize();
                        ok = svc.swipe(sz[0] * 0.5f, sz[1] * 0.30f, sz[0] * 0.5f, sz[1] * 0.75f, 180L);
                        break;
                    }
                    case "type":
                        ok = svc.typeText(
                                call.getString("text", ""),
                                call.getFloat("x", 0f),
                                call.getFloat("y", 0f),
                                Boolean.TRUE.equals(call.getBoolean("submit", false)));
                        break;
                    case "back":
                    case "home":
                    case "recents":
                    case "notifications":
                    case "lock_screen":
                        ok = svc.performSystemAction(action);
                        break;
                    case "volume_up":
                    case "volume_down":
                    case "volume_mute": {
                        AudioManager am = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
                        if (am != null) {
                            int dir = "volume_up".equals(action) ? AudioManager.ADJUST_RAISE
                                    : ("volume_down".equals(action) ? AudioManager.ADJUST_LOWER : AudioManager.ADJUST_MUTE);
                            am.adjustStreamVolume(AudioManager.STREAM_MUSIC, dir, AudioManager.FLAG_SHOW_UI);
                            ok = true;
                        }
                        break;
                    }
                    case "launch": {
                        String launched = svc.launchAppByName(call.getString("app", ""));
                        ok = !launched.isEmpty();
                        detail = launched;
                        break;
                    }
                    default:
                        call.reject("未知动作: " + action);
                        return;
                }
                JSObject ret = new JSObject();
                ret.put("ok", ok);
                ret.put("detail", detail);
                call.resolve(ret);
            } catch (Throwable t) {
                call.reject("执行操作失败: " + t.getMessage());
            }
        });
    }

    @PluginMethod
    public void waitForUi(PluginCall call) {
        final PhoneAgentAccessibilityService svc = PhoneAgentAccessibilityService.getInstance();
        final String waitLeavePkg = call.getString("waitLeavePkg", "");
        final int minMs = call.getInt("minMs", 220);
        final int maxMs = call.getInt("maxMs", 700);
        IO.execute(() -> {
            if (svc != null) {
                svc.waitForUiSettle(waitLeavePkg, minMs, maxMs);
            } else {
                try { Thread.sleep(Math.max(50, Math.min(2000, minMs))); } catch (InterruptedException ignored) {}
            }
            JSObject ret = new JSObject();
            ret.put("ok", true);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void showOverlay(PluginCall call) {
        PhoneAgentAccessibilityService svc = PhoneAgentAccessibilityService.getInstance();
        if (svc != null) {
            svc.showOverlay(
                    call.getString("text", "语音控机运行中…"),
                    call.getString("thought", ""),
                    call.getString("mode", "running"));
        }
        JSObject ret = new JSObject();
        ret.put("ok", svc != null);
        call.resolve(ret);
    }

    @PluginMethod
    public void hideOverlay(PluginCall call) {
        PhoneAgentAccessibilityService svc = PhoneAgentAccessibilityService.getInstance();
        if (svc != null) svc.hideOverlay();
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void setWakeWordConfig(PluginCall call) {
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        String phrase = call.getString("phrase", "小袋小袋");
        if (enabled && !hasMicPermission()) { call.reject("请先授予麦克风权限"); return; }
        if (phrase == null || phrase.trim().isEmpty()) phrase = "小袋小袋";
        else phrase = phrase.trim();
        try {
            getContext().getSharedPreferences("pocket_voice_prefs", Context.MODE_PRIVATE)
                    .edit()
                    .putBoolean("wake_word_enabled", enabled)
                    .putString("wake_word_phrase", phrase)
                    .apply();
        } catch (RuntimeException error) { call.reject("无法保存唤醒设置"); return; }
        if (nativeRunner != null) {
            pushWakeTimeline("CONFIG", "设置更新 enabled=" + enabled + " phrase=「" + phrase + "」 mic=" + hasMicPermission());
            nativeRunner.setWakeWordConfig(enabled, phrase);
            if (enabled && hasMicPermission()) {
                if (!nativeRunner.isRunningTask()) {
                    nativeRunner.startWakeStandby();
                }
            } else if (!enabled && nativeRunner.isWakeStandbyMode()) {
                nativeRunner.stopSession("wake_disabled");
            }
        }
        JSObject ret = new JSObject();
        ret.put("ok", true);
        ret.put("enabled", enabled);
        ret.put("phrase", phrase);
        ret.put("micGranted", hasMicPermission());
        ret.put("listening", nativeRunner != null && nativeRunner.isWaitingForWakeWord());
        call.resolve(ret);
    }

    @PluginMethod
    public void getWakeWordConfig(PluginCall call) {
        boolean enabled = false;
        String phrase = "小袋小袋";
        try {
            android.content.SharedPreferences sp = getContext().getSharedPreferences("pocket_voice_prefs", Context.MODE_PRIVATE);
            enabled = sp.getBoolean("wake_word_enabled", false);
            phrase = sp.getString("wake_word_phrase", "小袋小袋");
        } catch (Throwable ignored) {}
        JSObject ret = new JSObject();
        ret.put("enabled", enabled);
        ret.put("phrase", phrase == null || phrase.trim().isEmpty() ? "小袋小袋" : phrase.trim());
        ret.put("antiInterferenceLevel", antiInterferenceLevel);
        call.resolve(ret);
    }

    @PluginMethod
    public void setAntiInterferenceLevel(PluginCall call) {
        int lvl = Math.max(0, Math.min(2, call.getInt("level", 1)));
        try {
            getContext().getSharedPreferences("pocket_voice_prefs", Context.MODE_PRIVATE)
                    .edit()
                    .putInt("anti_interference_level", lvl)
                    .apply();
        } catch (RuntimeException e) {
            call.reject("语音灵敏度保存失败");
            return;
        }
        antiInterferenceLevel = lvl;
        if (nativeRunner != null) {
            nativeRunner.setAntiInterferenceLevel(lvl);
            if (nativeRunner.isWaitingForWakeWord() && !nativeRunner.isRunningTask()) {
                nativeRunner.startWakeStandby();
            }
        }
        JSObject ret = new JSObject();
        ret.put("ok", true);
        ret.put("level", lvl);
        call.resolve(ret);
    }

    @PluginMethod
    public void setCustomBrainConfig(PluginCall call) {
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        String textUrl = call.getString("textUrl", "").trim();
        String textKey = call.getString("textKey", "").trim();
        String textModel = call.getString("textModel", "").trim();
        String visionUrl = call.getString("visionUrl", "").trim();
        String visionKey = call.getString("visionKey", "").trim();
        String visionModel = call.getString("visionModel", "").trim();
        try {
            getContext().getApplicationContext()
                    .getSharedPreferences("pocket_custom_brain", Context.MODE_PRIVATE)
                    .edit()
                    .putBoolean("enabled", enabled)
                    .putString("textUrl", textUrl)
                    .putString("textKey", textKey)
                    .putString("textModel", textModel)
                    .putString("visionUrl", visionUrl)
                    .putString("visionKey", visionKey)
                    .putString("visionModel", visionModel)
                    .apply();
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("enabled", enabled);
            call.resolve(ret);
        } catch (Throwable t) {
            call.reject(t.getMessage() == null ? "保存失败" : t.getMessage());
        }
    }

    @PluginMethod
    public void getCustomBrainConfig(PluginCall call) {
        android.content.SharedPreferences sp = getContext().getApplicationContext()
                .getSharedPreferences("pocket_custom_brain", Context.MODE_PRIVATE);
        JSObject ret = new JSObject();
        ret.put("enabled", sp.getBoolean("enabled", false));
        ret.put("textUrl", sp.getString("textUrl", ""));
        ret.put("textKey", sp.getString("textKey", ""));
        ret.put("textModel", sp.getString("textModel", ""));
        ret.put("visionUrl", sp.getString("visionUrl", ""));
        ret.put("visionKey", sp.getString("visionKey", ""));
        ret.put("visionModel", sp.getString("visionModel", ""));
        call.resolve(ret);
    }

    @PluginMethod
    public void readDeviceData(PluginCall call) {
        final String kind = call.getString("kind", "").trim();
        final String range = call.getString("range", "today").trim();
        final String query = call.getString("query", "").trim();
        if (kind.isEmpty()) {
            call.reject("缺少数据类型 kind");
            return;
        }
        IO.execute(() -> {
            ShizukuDataBridge.QueryResult r = ShizukuDataBridge.query(getContext(), kind, range, query);
            JSObject ret = new JSObject();
            ret.put("ok", r.ok);
            ret.put("shizukuAvailable", r.shizukuAvailable);
            ret.put("summary", r.summary);
            ret.put("data", r.data);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void saveDeliverable(PluginCall call) {
        final String rawName = call.getString("filename", "").trim();
        final String content = call.getString("content", "");
        final String docTypeRaw = call.getString("docType", "").trim().toLowerCase(java.util.Locale.ROOT);
        final String xlsxStyle = call.getString("xlsxStyle", "");
        final boolean openAfter = Boolean.TRUE.equals(call.getBoolean("openAfter", false));
        final boolean shareAfter = Boolean.TRUE.equals(call.getBoolean("shareAfter", false));
        if (content == null || content.trim().isEmpty()) {
            call.reject("文件内容不能为空");
            return;
        }
        IO.execute(() -> {
            try {
                Context ctx = getContext().getApplicationContext();
                String cleanName = rawName.replaceAll("[\\\\/:*?\"<>|]", "_").trim();
                String ext = docTypeRaw;
                int dot = cleanName.lastIndexOf('.');
                if (ext.isEmpty() && dot > 0 && dot < cleanName.length() - 1) {
                    ext = cleanName.substring(dot + 1).toLowerCase(java.util.Locale.ROOT);
                }
                if (ext.isEmpty()) ext = "txt";
                String stem = dot > 0 ? cleanName.substring(0, dot) : cleanName;
                if (stem.isEmpty()) {
                    stem = "口袋产出-" + new java.text.SimpleDateFormat("yyyyMMdd-HHmm", java.util.Locale.ROOT).format(new java.util.Date());
                }
                stem = stem.replaceAll("[\\p{Cntrl}]","_");
                stem = stem.substring(0, Math.min(48, stem.length())) + "-" + java.util.UUID.randomUUID().toString().substring(0,8);

                if ("word".equals(ext)) ext="docx";
                if ("excel".equals(ext)) ext="xlsx";
                if ("markdown".equals(ext)) ext="md";
                if ("htm".equals(ext)) ext="html";
                java.io.File file;
                if (ext.matches("js|css|xml|yaml|yml|log|py|java|sql|ini|ts|sh|rtf")) {
                    file=SimpleDocWriter.buildText(ctx,content,stem+"."+ext);
                } else {
                    file=SimpleDocWriter.buildDocument(ctx,ext,stem,content,stem,"xlsx".equals(ext)?xlsxStyle:"");
                }
                String mime = SimpleDocWriter.mimeFor(file.getName());
                android.net.Uri dlUri = SimpleDocWriter.saveToDownloads(ctx, file, mime);
                if (dlUri == null) {
                    call.reject("文件未写入下载目录，请检查可用空间和存储权限");
                    return;
                }
                RecentFilesStore.record(ctx, file.getName(), mime, dlUri.toString());
                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("filename", file.getName());
                ret.put("path", "Download/口袋妖怪/" + file.getName());
                ret.put("bytes", file.length());
                ret.put("savedToDownloads", true);
                if (openAfter || shareAfter) {
                    mainHandler.post(() -> {
                        ret.put("chooserStarted", SimpleDocWriter.showChooser(ctx, dlUri, file, mime, shareAfter));
                        call.resolve(ret);
                    });
                } else call.resolve(ret);
            } catch (Throwable t) {
                call.reject("保存文件失败：" + (t.getMessage() == null ? "未知错误" : t.getMessage()));
            }
        });
    }

    @PluginMethod
    public void listDeliverables(PluginCall call) {
        IO.execute(() -> {
            com.getcapacitor.JSArray arr = new com.getcapacitor.JSArray();
            try {
                java.io.File dir = new java.io.File(getContext().getApplicationContext().getCacheDir(), "agent-docs");
                java.io.File[] files = dir.isDirectory() ? dir.listFiles() : null;
                if (files != null && files.length > 0) {
                    java.util.Arrays.sort(files, (a, b) -> Long.compare(b.lastModified(), a.lastModified()));
                    int count = 0;
                    for (java.io.File f : files) {
                        if (!f.isFile() || f.length() <= 0) continue;
                        JSObject o = new JSObject();
                        o.put("name", f.getName());
                        o.put("bytes", f.length());
                        o.put("modified", f.lastModified());
                        arr.put(o);
                        if (++count >= 30) break;
                    }
                }
            } catch (Throwable ignored) {}
            JSObject ret = new JSObject();
            ret.put("files", arr);
            call.resolve(ret);
        });
    }

    /** 读取交付文件（下载/口袋妖怪 的缓存原文），供 App 内预览。 */
    @PluginMethod
    public void readDeliverable(PluginCall call) {
        final String name = call.getString("filename", "").trim();
        if (name.isEmpty() || name.contains("/") || name.contains("\\") || name.contains("..")) {
            call.reject("无效文件名");
            return;
        }
        IO.execute(() -> {
            try {
                Context ctx = getContext().getApplicationContext();
                java.io.File file = new java.io.File(new java.io.File(ctx.getCacheDir(), "agent-docs"), name);
                if (!file.isFile()) {
                    call.reject("文件不存在");
                    return;
                }
                if (file.length() > 4L * 1024 * 1024) {
                    call.reject("文件过大（>4MB），无法预览");
                    return;
                }
                byte[] bytes = java.nio.file.Files.readAllBytes(file.toPath());
                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("filename", name);
                ret.put("text", new String(bytes, java.nio.charset.StandardCharsets.UTF_8));
                ret.put("bytes", bytes.length);
                call.resolve(ret);
            } catch (Throwable t) {
                call.reject("读取失败：" + (t.getMessage() == null ? "未知错误" : t.getMessage()));
            }
        });
    }

    @PluginMethod
    public void openDeliverable(PluginCall call) {
        final String name = call.getString("filename", "").trim();
        final boolean share = Boolean.TRUE.equals(call.getBoolean("share", false));
        if (name.isEmpty() || name.contains("/") || name.contains("\\") || name.contains("..")) {
            call.reject("无效文件名");
            return;
        }
        Context ctx = getContext().getApplicationContext();
        java.io.File file = new java.io.File(new java.io.File(ctx.getCacheDir(), "agent-docs"), name);
        if (!file.isFile()) {
            call.reject("文件不存在");
            return;
        }
        String mime = SimpleDocWriter.mimeFor(file.getName());
        mainHandler.post(() -> {
            boolean ok = SimpleDocWriter.showChooser(ctx, null, file, mime, share);
            JSObject ret = new JSObject();
            ret.put("ok", ok);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void deleteDeliverable(PluginCall call) {
        final String name = call.getString("filename", "").trim();
        if (name.isEmpty() || name.contains("/") || name.contains("\\") || name.contains("..")) {
            call.reject("无效文件名");
            return;
        }
        IO.execute(() -> {
            Context ctx = getContext().getApplicationContext();
            java.io.File file = new java.io.File(new java.io.File(ctx.getCacheDir(), "agent-docs"), name);
            boolean deletedCache = !file.exists() || file.delete();
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ctx.getContentResolver().delete(
                            android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                            android.provider.MediaStore.MediaColumns.DISPLAY_NAME + "=? AND "
                                    + android.provider.MediaStore.MediaColumns.RELATIVE_PATH + " LIKE ?",
                            new String[]{name, "%口袋妖怪%"});
                } else {
                    java.io.File dl = new java.io.File(
                            new java.io.File(android.os.Environment.getExternalStoragePublicDirectory(
                                    android.os.Environment.DIRECTORY_DOWNLOADS), "口袋妖怪"), name);
                    if (dl.isFile()) dl.delete();
                }
            } catch (Throwable ignored) {}
            JSObject ret = new JSObject();
            ret.put("ok", deletedCache);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void appendTaskDiagnosticLog(PluginCall call) {
        final String groupId = call.getString("groupId", "");
        final boolean replaceSteps = !Boolean.FALSE.equals(call.getBoolean("replaceSteps", true));
        final String source = call.getString("source", "chat");
        final String goal = call.getString("goal", "");
        final boolean ok = !Boolean.FALSE.equals(call.getBoolean("ok", true));
        final String summary = call.getString("summary", "");
        final long durationMs = call.getLong("durationMs", 0L);
        final String pkg = call.getString("pkg", "");
        final com.getcapacitor.JSArray stepsArr = call.getArray("steps");
        IO.execute(() -> {
            java.util.List<String> steps = new java.util.ArrayList<>();
            if (stepsArr != null) {
                for (int i = 0; i < stepsArr.length(); i++) {
                    String s = stepsArr.optString(i, "");
                    if (!s.isEmpty()) steps.add(s);
                }
            }
            long dur = Math.max(0L, durationMs);
            String id = TaskDiagnosticLogStore.upsertGroup(getContext().getApplicationContext(),
                    groupId, source, goal, ok,
                    summary, System.currentTimeMillis() - dur, dur, pkg, steps, replaceSteps);
            JSObject ret = new JSObject();
            ret.put("ok", !id.isEmpty());
            ret.put("id", id);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void getWakeDiagnostics(PluginCall call) {
        IO.execute(() -> {
            Context ctx = getContext().getApplicationContext();
            JSObject ret = new JSObject();
            boolean enabled = false;
            String phrase = "小袋小袋";
            try {
                android.content.SharedPreferences sp = ctx.getSharedPreferences("pocket_voice_prefs", Context.MODE_PRIVATE);
                enabled = sp.getBoolean("wake_word_enabled", false);
                phrase = sp.getString("wake_word_phrase", "小袋小袋");
            } catch (Throwable ignored) {}
            boolean notiEnabled = true;
            try { notiEnabled = androidx.core.app.NotificationManagerCompat.from(ctx).areNotificationsEnabled(); } catch (Throwable ignored) {}
            boolean batteryIgnored = true;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                try {
                    android.os.PowerManager pm = (android.os.PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
                    batteryIgnored = pm != null && pm.isIgnoringBatteryOptimizations(ctx.getPackageName());
                } catch (Throwable ignored) { batteryIgnored = false; }
            }
            ret.put("enabled", enabled);
            ret.put("phrase", phrase == null || phrase.trim().isEmpty() ? "小袋小袋" : phrase.trim());
            ret.put("sensitivity", antiInterferenceLevel);
            ret.put("standbyActive", nativeRunner != null && nativeRunner.isWaitingForWakeWord());
            ret.put("micGranted", hasMicPermission());
            ret.put("notiEnabled", notiEnabled);
            ret.put("batteryIgnored", batteryIgnored);
            ret.put("fgsRunning", VoiceAgentForegroundService.isRunning());
            ret.put("fgsType", VoiceAgentForegroundService.getActiveFgsType());
            ret.put("fgsStartCount", VoiceAgentForegroundService.getStartCount());
            ret.put("fgsLastError", VoiceAgentForegroundService.getLastFgsError());
            ret.put("captureAlive", sWakeCaptureAlive);
            ret.put("audioSource", sWakeAudioSource);
            ret.put("mediaBlocked", sWakeMediaBlocked);
            ret.put("mediaBlockReason", sWakeMediaBlockReason);
            ret.put("lastRms", Math.round(sWakeLastRms * 10.0) / 10.0);
            ret.put("lastFloor", Math.round(sWakeLastFloor * 10.0) / 10.0);
            ret.put("nonZeroRatio", Math.round(sWakeNonZeroRatio * 100));
            ret.put("lastSignalMs", sWakeLastSignalMs);
            ret.put("silentCount", sWakeSilentCount);
            ret.put("rejectCount", sWakeRejectCount);
            ret.put("hitCount", sWakeHitCount);
            ret.put("lastHitAt", sWakeLastHitAt);
            ret.put("lastEvent", sWakeLastEvent);
            com.getcapacitor.JSArray tlArr = new com.getcapacitor.JSArray();
            for (String line : getWakeTimelineTail(25)) tlArr.put(line);
            ret.put("timeline", tlArr);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void getTaskDiagnosticLogs(PluginCall call) {
        IO.execute(() -> {
            try {
                org.json.JSONArray arr = TaskDiagnosticLogStore.list(getContext().getApplicationContext());
                com.getcapacitor.JSArray out = new com.getcapacitor.JSArray();
                for (int i = 0; i < arr.length(); i++) {
                    org.json.JSONObject o = arr.optJSONObject(i);
                    if (o != null) out.put(JSObject.fromJSONObject(o));
                }
                JSObject ret = new JSObject();
                ret.put("logs", out);
                call.resolve(ret);
            } catch (Throwable t) {
                JSObject ret = new JSObject();
                ret.put("logs", new com.getcapacitor.JSArray());
                call.resolve(ret);
            }
        });
    }

    @PluginMethod
    public void clearTaskDiagnosticLogs(PluginCall call) {
        IO.execute(() -> {
            TaskDiagnosticLogStore.clear(getContext().getApplicationContext());
            JSObject ret = new JSObject();
            ret.put("ok", true);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void sendFeedbackEmail(PluginCall call) {
        final String kind = call.getString("kind", "bug").trim();
        final String content = call.getString("content", "").trim();
        final boolean attachLogs = !Boolean.FALSE.equals(call.getBoolean("attachLogs", "bug".equals(kind)));
        final long sinceMs = call.getLong("sinceMs", 0L);
        final long untilMs = call.getLong("untilMs", 0L);
        IO.execute(() -> {
            try {
                Context ctx = getContext().getApplicationContext();
                String[] recipients = new String[]{"3307852286@qq.com", "1661204908@qq.com"};
                boolean isBug = "bug".equalsIgnoreCase(kind);
                String subject = isBug ? "[口袋妖怪·Bug反馈] v" + BuildConfig.VERSION_NAME
                        : "[口袋妖怪·功能建议] v" + BuildConfig.VERSION_NAME;
                StringBuilder body = new StringBuilder();
                body.append(isBug ? "【Bug 反馈】\n" : "【功能建议】\n");
                body.append(content.isEmpty() ? "（用户未填写文字描述）" : content).append("\n\n");
                body.append("----------------\n");
                body.append("应用版本：v").append(BuildConfig.VERSION_NAME).append(" (").append(BuildConfig.VERSION_CODE).append(")\n");
                body.append("设备型号：").append(Build.MANUFACTURER).append(" ").append(Build.MODEL).append("\n");
                body.append("系统版本：Android ").append(Build.VERSION.RELEASE).append(" (API ").append(Build.VERSION.SDK_INT).append(")\n");

                android.net.Uri attachUri = null;
                String logFilename = "";
                if (attachLogs) {
                    long effectiveSince = sinceMs > 0L ? sinceMs : (System.currentTimeMillis() - 3600_000L);
                    String report = TaskDiagnosticLogStore.formatReport(ctx, "", effectiveSince, untilMs);
                    String ts = new java.text.SimpleDateFormat("yyyyMMdd-HHmmss", java.util.Locale.CHINA).format(new java.util.Date());
                    logFilename = "口袋妖怪-Bug日志-" + ts + ".txt";
                    java.io.File dir = new java.io.File(ctx.getCacheDir(), "agent-docs");
                    if (!dir.exists()) dir.mkdirs();
                    java.io.File outFile = new java.io.File(dir, logFilename);
                    try (java.io.FileOutputStream fos = new java.io.FileOutputStream(outFile, false)) {
                        fos.write(report.getBytes(java.nio.charset.StandardCharsets.UTF_8));
                        fos.flush();
                    }
                    attachUri = androidx.core.content.FileProvider.getUriForFile(
                            ctx, ctx.getPackageName() + ".fileprovider", outFile);
                    body.append("诊断日志：已作为附件 ").append(logFilename).append(" 随邮件发送\n");
                }

                final android.net.Uri finalUri = attachUri;
                final String finalBody = body.toString();
                final String finalLogFile = logFilename;
                mainHandler.post(() -> {
                    boolean launched = false;
                    try {
                        Intent intent = new Intent(Intent.ACTION_SEND);
                        intent.setType("message/rfc822");
                        intent.putExtra(Intent.EXTRA_EMAIL, recipients);
                        intent.putExtra(Intent.EXTRA_SUBJECT, subject);
                        intent.putExtra(Intent.EXTRA_TEXT, finalBody);
                        if (finalUri != null) {
                            intent.putExtra(Intent.EXTRA_STREAM, finalUri);
                            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                        }
                        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        Intent chooser = Intent.createChooser(intent, isBug ? "选择邮箱发送 Bug 反馈" : "选择邮箱发送功能建议");
                        chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        if (finalUri != null) chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                        ctx.startActivity(chooser);
                        launched = true;
                    } catch (Throwable mailErr) {
                        // 兜底：手机未安装邮箱 App 时，使用通用系统分享面板（仍带日志附件与完整收件邮箱说明）
                        try {
                            Intent fallback = new Intent(Intent.ACTION_SEND);
                            fallback.setType("text/plain");
                            fallback.putExtra(Intent.EXTRA_EMAIL, recipients);
                            fallback.putExtra(Intent.EXTRA_SUBJECT, subject);
                            fallback.putExtra(Intent.EXTRA_TEXT, "收件邮箱：3307852286@qq.com, 1661204908@qq.com\n\n" + finalBody);
                            if (finalUri != null) {
                                fallback.putExtra(Intent.EXTRA_STREAM, finalUri);
                                fallback.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                            }
                            Intent chooser = Intent.createChooser(fallback, "分享反馈内容");
                            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                            if (finalUri != null) chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                            ctx.startActivity(chooser);
                            launched = true;
                        } catch (Throwable ignored) {}
                    }
                    JSObject ret = new JSObject();
                    ret.put("ok", launched);
                    ret.put("logFile", finalLogFile);
                    call.resolve(ret);
                });
            } catch (Throwable t) {
                call.reject("调起邮件反馈失败：" + t.getMessage());
            }
        });
    }

    @PluginMethod
    public void exportTaskDiagnosticLogs(PluginCall call) {
        final String onlyId = call.getString("id", "").trim();
        final boolean share = !Boolean.FALSE.equals(call.getBoolean("share", true));
        final long sinceMs = call.getLong("sinceMs", 0L);
        final long untilMs = call.getLong("untilMs", 0L);
        IO.execute(() -> {
            try {
                Context ctx = getContext().getApplicationContext();
                String report = TaskDiagnosticLogStore.formatReport(ctx, onlyId, sinceMs, untilMs);
                String ts = new java.text.SimpleDateFormat("yyyyMMdd-HHmmss", java.util.Locale.CHINA).format(new java.util.Date());
                String filename = "口袋妖怪-日志诊断-" + ts + ".txt";
                java.io.File dir = new java.io.File(ctx.getCacheDir(), "agent-docs");
                if (!dir.exists()) dir.mkdirs();
                java.io.File outFile = new java.io.File(dir, filename);
                try (java.io.FileOutputStream fos = new java.io.FileOutputStream(outFile, false)) {
                    fos.write(report.getBytes(java.nio.charset.StandardCharsets.UTF_8));
                    fos.flush();
                }
                if (share) {
                    mainHandler.post(() -> SimpleDocWriter.showChooser(ctx, null, outFile, "text/plain", true));
                }
                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("filename", filename);
                ret.put("text", report);
                call.resolve(ret);
            } catch (Throwable t) {
                call.reject("导出诊断日志失败：" + t.getMessage());
            }
        });
    }

    private static volatile String pendingIncomingShareJson = null;

    public static void setPendingIncomingShare(String json) {
        pendingIncomingShareJson = json;
    }

    @PluginMethod
    public void consumeIncomingShare(PluginCall call) {
        String raw = pendingIncomingShareJson;
        pendingIncomingShareJson = null;
        JSObject ret = new JSObject();
        if (raw == null || raw.trim().isEmpty()) {
            ret.put("hasShare", false);
            call.resolve(ret);
            return;
        }
        try {
            JSObject payload = new JSObject(raw);
            ret.put("hasShare", true);
            ret.put("payload", payload);
            call.resolve(ret);
        } catch (Throwable t) {
            ret.put("hasShare", false);
            call.resolve(ret);
        }
    }

    private static String mapSpeechError(int code) {
        switch (code) {
            case SpeechRecognizer.ERROR_AUDIO: return "录音采集异常";
            case SpeechRecognizer.ERROR_NETWORK:
            case SpeechRecognizer.ERROR_NETWORK_TIMEOUT: return "语音识别网络异常";
            case SpeechRecognizer.ERROR_NO_MATCH: return "没有听清，请再说一次或直接输入指令";
            case SpeechRecognizer.ERROR_SPEECH_TIMEOUT: return "未检测到语音输入";
            case SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS: return "缺少麦克风权限";
            default: return "语音识别暂不可用 (code " + code + ")";
        }
    }
}
