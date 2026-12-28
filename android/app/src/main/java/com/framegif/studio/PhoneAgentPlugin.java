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
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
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
    private final AtomicInteger consecutiveZeroBreaks = new AtomicInteger(0);
    private volatile Thread audioThread;
    private NativePhoneAgentRunner nativeRunner;

    // Static bridges for the status-bar chip: notification action buttons and the
    // pill's hide button reach the runner without going through the WebView bridge.
    private static volatile NativePhoneAgentRunner sRunner = null;
    private volatile String activeGoalId = "";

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
                if (!hasMicPermission()) return;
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
        // Returning to foreground guarantees Android grants mic access: auto-revive ONLY for active voice sessions (never chat standby!)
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
        if (!hasCloud && !hasOnDevice) {
            call.reject("未检测到系统语音引擎，请直接点击键盘输入或安装讯飞/百度/系统语音服务");
            return;
        }
        mainHandler.post(() -> {
            try {
                destroyRecognizerLocked();
                if (hasCloud) {
                    recognizer = SpeechRecognizer.createSpeechRecognizer(getContext());
                } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    recognizer = SpeechRecognizer.createOnDeviceSpeechRecognizer(getContext());
                }
                if (recognizer == null) {
                    call.reject("无法初始化语音识别器");
                    return;
                }
                recognizer.setRecognitionListener(new RecognitionListener() {
                    @Override public void onReadyForSpeech(Bundle params) {
                        JSObject e = new JSObject();
                        e.put("state", "ready");
                        notifyListeners("voiceState", e);
                    }
                    @Override public void onBeginningOfSpeech() {
                        JSObject e = new JSObject();
                        e.put("state", "speaking");
                        notifyListeners("voiceState", e);
                    }
                    @Override public void onRmsChanged(float rmsdB) {
                        float norm = Math.max(0f, Math.min(1f, (rmsdB + 2f) / 12f));
                        JSObject e = new JSObject();
                        e.put("level", norm);
                        notifyListeners("voiceLevel", e);
                    }
                    @Override public void onBufferReceived(byte[] buffer) {}
                    @Override public void onEndOfSpeech() {
                        JSObject e = new JSObject();
                        e.put("state", "processing");
                        notifyListeners("voiceState", e);
                    }
                    @Override public void onError(int error) {
                        JSObject e = new JSObject();
                        e.put("code", error);
                        e.put("recoverable", error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT);
                        e.put("message", mapSpeechError(error));
                        notifyListeners("voiceError", e);
                        destroyRecognizerLocked();
                    }
                    @Override public void onResults(Bundle results) {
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
                        destroyRecognizerLocked();
                    }
                    @Override public void onPartialResults(Bundle partialResults) {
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
                recognizer.startListening(intent);
                JSObject ret = new JSObject();
                ret.put("ok", true);
                call.resolve(ret);
            } catch (Throwable t) {
                call.reject("启动语音识别失败: " + t.getMessage());
            }
        });
    }

    @PluginMethod
    public void stopVoiceInput(PluginCall call) {
        mainHandler.post(() -> {
            if (recognizer != null) {
                try { recognizer.stopListening(); } catch (Throwable ignored) {}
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
                if (!id.equals(activeGoalId)) {
                    call.resolve();
                    return;
                }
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
                PhoneAgentAccessibilityService svc = PhoneAgentAccessibilityService.getInstance();
                if (svc == null) {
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
                activeGoalId = requestId;
                nativeRunner.setGoalResultListener((summary, ok) -> {
                    if (requestId.equals(activeGoalId)) activeGoalId = "";
                    if (useOverride) nativeRunner.clearPlannerOverride();
                    JSObject evt = new JSObject();
                    evt.put("summary", summary);
                    evt.put("ok", ok);
                    evt.put("requestId", requestId);
                    notifyListeners("goalResult", evt);
                });
                stopAudioCaptureInternal(true);
                nativeRunner.runGoalOneShot(goal, call.getString("request", goal), call.getObject("document"));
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
            if (nativeCapture && (reqId != listenReqSeq.get() || nativeRunner == null
                    || !nativeRunner.shouldListenOnResume() || !hasMicPermission())) return null;
            stopAudioCaptureInternal(true);
            final int sampleRate = VoiceSegmenter.SAMPLE_RATE;
            int minBuf = AudioRecord.getMinBufferSize(sampleRate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
            if (minBuf <= 0) return "当前设备不支持 16kHz 麦克风录音";
            final AudioManager am = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
            final int bufBytes = Math.max(minBuf * 2, 6400);
            AudioRecord opened = openAudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, sampleRate, bufBytes);
            if (opened == null) opened = openAudioRecord(MediaRecorder.AudioSource.MIC, sampleRate, bufBytes);
            if (opened == null) return "麦克风初始化失败，请检查是否被其他应用占用";
            final AudioRecord recorder = opened;
            final int mySeq = captureSeq.incrementAndGet();
            activeAudioRecord.set(recorder);
            recordingAudio.set(true);
            discardAudio.set(false);
            speechActiveNow = false;
            lastAudioSignalMs = System.currentTimeMillis();

            audioThread = new Thread(() -> {
                final short[] frame = new short[1024];
                VoiceSegmenter audio = new VoiceSegmenter(bargeInMode);
                final AcousticEchoCanceler aec = attachAec(recorder);
                final NoiseSuppressor ns = attachNs(recorder);
                final AutomaticGainControl agc = disableAgc(recorder);
                long lastLevelMs = 0L;
                byte[] accepted = null;
                try (VoicePlaybackGuard playback = new VoicePlaybackGuard(am, mainHandler, manual)) {
                    while (captureSeq.get() == mySeq && recordingAudio.get()) {
                        int n = recorder.read(frame, 0, frame.length);
                        if (captureSeq.get() != mySeq || discardAudio.get()) return;
                        if (!recordingAudio.get()) break;
                        if (n < 0) break;
                        if (n == 0) continue;
                        boolean blocked = playback.blocked(audio.speaking());
                        VoiceSegmenter.Event event = audio.accept(frame, n, antiInterferenceLevel, blocked);
                        if (captureSeq.get() != mySeq) return;
                        speechActiveNow = audio.speaking();
                        if (event == VoiceSegmenter.Event.END || event == VoiceSegmenter.Event.REJECT) break;
                        if (event == VoiceSegmenter.Event.MIC_SILENT) {
                            if (consecutiveZeroBreaks.incrementAndGet() >= 2 && nativeCapture && nativeRunner.shouldListenOnResume())
                                nativeRunner.notifyMicOccupied();
                            break;
                        }
                        if (event == VoiceSegmenter.Event.MEDIA) captureState(nativeCapture, captureId, "media");
                        if (event == VoiceSegmenter.Event.READY) captureState(nativeCapture, captureId, "ready");
                        if (event == VoiceSegmenter.Event.TOO_LONG) captureState(nativeCapture, captureId, "too_long");
                        if (event == VoiceSegmenter.Event.START) {
                            if (bargeInMode && !nativeCapture) {
                                JSObject bi = new JSObject();
                                bi.put("reason", "voice_barge_in");
                                notifyListeners("agentBargeIn", bi);
                            }
                            captureState(nativeCapture, captureId, "speaking");
                        }
                        long now = System.currentTimeMillis();
                        if (blocked || audio.level() > 1.0) lastAudioSignalMs = now;
                        if (blocked) continue;
                        if (audio.level() > 1.0) consecutiveZeroBreaks.set(0);
                        if (now - lastLevelMs >= 75L && (!nativeCapture || !nativeRunner.isWaitingForWakeWord())) {
                            lastLevelMs = now;
                            float norm = Math.min(1f, (float)(audio.level() / 2200.0));
                            JSObject lvl = new JSObject();
                            lvl.put("level", norm);
                            notifyListeners("voiceLevel", lvl);
                            if (nativeCapture && nativeRunner.shouldListenOnResume()) {
                                PhoneAgentAccessibilityService svc = PhoneAgentAccessibilityService.getInstance();
                                if (svc != null) svc.updateOverlayAudioLevel(norm);
                            }
                        }
                    }
                    if (captureSeq.get() == mySeq && !discardAudio.get())
                        accepted = audio.finish(!recordingAudio.get(), playback.blocked(audio.speaking()));
                } catch (RuntimeException failure) {
                    accepted = null;
                } finally {
                    if (captureSeq.get() == mySeq) {
                        recordingAudio.set(false);
                        speechActiveNow = false;
                        activeAudioRecord.compareAndSet(recorder, null);
                    }
                    if (aec != null) { try { aec.release(); } catch (Throwable ignored) {} }
                    if (ns != null) { try { ns.release(); } catch (Throwable ignored) {} }
                    if (agc != null) { try { agc.release(); } catch (Throwable ignored) {} }
                    try { recorder.stop(); } catch (Throwable ignored) {}
                    try { recorder.release(); } catch (Throwable ignored) {}
                }

                if (discardAudio.get() || captureSeq.get() != mySeq) return;
                long elapsedMs = audio.duration();
                byte[] wav = null;
                if (accepted != null) {
                    byte[] trimmed = trimSilencePcm(accepted, sampleRate);
                    normalizePcmInPlace(trimmed);
                    wav = wrapPcmAsWav(trimmed, sampleRate, 1, 16);
                }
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
                evt.put("durationMs", elapsedMs);
                evt.put("bytes", wav == null ? 0 : wav.length);
                if (wav != null) evt.put("base64", Base64.encodeToString(wav, Base64.NO_WRAP));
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
        // Unblock any stalled AudioRecord.read() immediately before joining!
        if (recToStop != null) {
            try { recToStop.stop(); } catch (Throwable ignored) {}
        }
        boolean isMain = Looper.myLooper() == Looper.getMainLooper();
        if (discard && recToStop != null && !isMain && t != null && t.isAlive() && t != Thread.currentThread()) {
            try { t.join(350L); } catch (InterruptedException ignored) {}
        }
    }

    /**
     * Trims dead leading and trailing silence (leaving 120ms padding) so STT upload is smaller,
     * faster, more accurate, and costs half as many billed seconds!
     */
    private static byte[] trimSilencePcm(byte[] pcm, int sampleRate) {
        if (pcm == null || pcm.length < 6400) return pcm;
        int winBytes = (sampleRate / 50) * 2; // 20ms window = 640 bytes
        int totalWins = pcm.length / winBytes;
        if (totalWins < 8) return pcm;
        double[] winRms = new double[totalWins];
        double maxRms = 0.0;
        for (int w = 0; w < totalWins; w++) {
            int off = w * winBytes;
            double sum = 0.0;
            int samples = winBytes / 2;
            for (int i = 0; i < samples; i++) {
                int s = (pcm[off + i * 2] & 0xff) | (pcm[off + i * 2 + 1] << 8);
                sum += (double) s * (double) s;
            }
            winRms[w] = Math.sqrt(sum / samples);
            if (winRms[w] > maxRms) maxRms = winRms[w];
        }
        double cut = Math.max(120.0, Math.min(320.0, maxRms * 0.14));
        int startW = 0;
        while (startW < totalWins - 1 && winRms[startW] < cut) startW++;
        int endW = totalWins - 1;
        while (endW > startW && winRms[endW] < cut) endW--;
        int padWins = 6; // 120ms padding on both ends
        int sByte = Math.max(0, (startW - padWins) * winBytes);
        int eByte = Math.min(pcm.length, (endW + padWins + 1) * winBytes);
        int len = (eByte - sByte) & ~1;
        if (len < 3200 || len >= pcm.length - winBytes * 2) return pcm;
        byte[] out = new byte[len];
        System.arraycopy(pcm, sByte, out, 0, len);
        return out;
    }

    private static void normalizePcmInPlace(byte[] pcm) {
        int count = pcm.length / 2;
        if (count < 16) return;
        // 1. Remove microphone DC offset bias before peak-normalizing
        long sum = 0L;
        for (int i = 0; i + 1 < pcm.length; i += 2) {
            short s = (short) ((pcm[i] & 0xff) | (pcm[i + 1] << 8));
            sum += s;
        }
        int dc = (int) (sum / count);
        int peak = 0;
        for (int i = 0; i + 1 < pcm.length; i += 2) {
            int s = (short) ((pcm[i] & 0xff) | (pcm[i + 1] << 8)) - dc;
            if (s > 32767) s = 32767;
            else if (s < -32768) s = -32768;
            if (dc != 0) {
                pcm[i] = (byte) (s & 0xff);
                pcm[i + 1] = (byte) ((s >> 8) & 0xff);
            }
            int a = Math.abs(s);
            if (a > peak) peak = a;
        }
        if (peak < 900 || peak >= 22000) return;
        float gain = Math.min(2.2f, 22000f / peak);
        if (gain <= 1.15f) return;
        for (int i = 0; i + 1 < pcm.length; i += 2) {
            int s = (pcm[i] & 0xff) | (pcm[i + 1] << 8);
            int v = Math.round(s * gain);
            if (v > 32767) v = 32767;
            else if (v < -32768) v = -32768;
            pcm[i] = (byte) (v & 0xff);
            pcm[i + 1] = (byte) ((v >> 8) & 0xff);
        }
    }

    private static byte[] wrapPcmAsWav(byte[] pcm, int sampleRate, int channels, int bitsPerSample) {
        int dataLen = pcm.length;
        int totalDataLen = dataLen + 36;
        int byteRate = sampleRate * channels * bitsPerSample / 8;
        int blockAlign = channels * bitsPerSample / 8;
        byte[] out = new byte[44 + dataLen];
        out[0] = 'R'; out[1] = 'I'; out[2] = 'F'; out[3] = 'F';
        out[4] = (byte) (totalDataLen & 0xff);
        out[5] = (byte) ((totalDataLen >> 8) & 0xff);
        out[6] = (byte) ((totalDataLen >> 16) & 0xff);
        out[7] = (byte) ((totalDataLen >> 24) & 0xff);
        out[8] = 'W'; out[9] = 'A'; out[10] = 'V'; out[11] = 'E';
        out[12] = 'f'; out[13] = 'm'; out[14] = 't'; out[15] = ' ';
        out[16] = 16; out[17] = 0; out[18] = 0; out[19] = 0;
        out[20] = 1; out[21] = 0; // PCM
        out[22] = (byte) channels; out[23] = 0;
        out[24] = (byte) (sampleRate & 0xff);
        out[25] = (byte) ((sampleRate >> 8) & 0xff);
        out[26] = (byte) ((sampleRate >> 16) & 0xff);
        out[27] = (byte) ((sampleRate >> 24) & 0xff);
        out[28] = (byte) (byteRate & 0xff);
        out[29] = (byte) ((byteRate >> 8) & 0xff);
        out[30] = (byte) ((byteRate >> 16) & 0xff);
        out[31] = (byte) ((byteRate >> 24) & 0xff);
        out[32] = (byte) blockAlign; out[33] = 0;
        out[34] = (byte) bitsPerSample; out[35] = 0;
        out[36] = 'd'; out[37] = 'a'; out[38] = 't'; out[39] = 'a';
        out[40] = (byte) (dataLen & 0xff);
        out[41] = (byte) ((dataLen >> 8) & 0xff);
        out[42] = (byte) ((dataLen >> 16) & 0xff);
        out[43] = (byte) ((dataLen >> 24) & 0xff);
        System.arraycopy(pcm, 0, out, 44, dataLen);
        return out;
    }

    private void destroyRecognizerLocked() {
        if (recognizer != null) {
            try { recognizer.cancel(); } catch (Throwable ignored) {}
            try { recognizer.destroy(); } catch (Throwable ignored) {}
            recognizer = null;
        }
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
            nativeRunner.setWakeWordConfig(enabled, phrase);
            if (enabled && hasMicPermission()) {
                if (!nativeRunner.isSessionActive()) {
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
        }
        JSObject ret = new JSObject();
        ret.put("ok", true);
        ret.put("level", lvl);
        call.resolve(ret);
    }

    @PluginMethod
    public void saveDeliverable(PluginCall call) {
        final String rawName = call.getString("filename", "").trim();
        final String content = call.getString("content", "");
        final String docTypeRaw = call.getString("docType", "").trim().toLowerCase(java.util.Locale.ROOT);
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
                    file=SimpleDocWriter.buildDocument(ctx,ext,stem,content,stem);
                }
                String mime = SimpleDocWriter.mimeFor(file.getName());
                android.net.Uri dlUri = SimpleDocWriter.saveToDownloads(ctx, file, mime);
                if (dlUri == null) {
                    call.reject("文件未写入下载目录，请检查可用空间和存储权限");
                    return;
                }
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
