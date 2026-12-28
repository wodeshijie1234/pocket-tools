package com.framegif.studio;

import android.content.Context;
import android.content.Intent;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Environment;
import android.provider.MediaStore;
import androidx.core.content.FileProvider;
import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.io.File;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Pocket Voice Agent v5.0 — Final Ultimate Native Java Engine.
 * - HTTP/TLS Keep-Alive socket pool + async connection pre-warming on session/speech onset
 * - Speculative parallel screen capture (UI tree + SoM screenshot) overlapped with Qwen3-ASR STT (0ms capture wait!)
 * - Adaptive DeepSeek-V4.1-Flash: fast non-thinking mode (~570ms text / ~1.2s SoM vision) + live SSE streaming escalation
 * - Set-of-Mark (SoM) red [id] visual overlays on 640p screenshots + 0..1000 spatial grid + multi-step macro batching
 * - Full-scenario 0~20ms local fast paths (App/Game launch, direct tap, direct type/search, like, swipe, skip-ad, screenshot)
 */
public class NativePhoneAgentRunner {
    static {
        System.setProperty("http.keepAlive", "true");
        System.setProperty("http.maxConnections", "8");
    }

    public interface Listener {
        void onStatus(String caption, String state);
        void onTrace(String line);
        void onRequestListen();
        void onStopListen();
        void onSessionEnded(String reason);
    }

    private static class RecentTurn {
        final String goal;
        final String summary;
        final String pkg;
        final long ts;

        RecentTurn(String goal, String summary, String pkg) {
            this.goal = goal;
            this.summary = summary;
            this.pkg = pkg == null ? "" : pkg;
            this.ts = System.currentTimeMillis();
        }
    }

    private static final String STT_URL = "https://api.siliconflow.cn/v1/audio/transcriptions";
    private static final String STT_WARM_URL = "https://api.siliconflow.cn/";
    private static final String STT_PRIMARY_MODEL = "Qwen/Qwen3-ASR-1.7B";
    private static final String STT_FALLBACK_MODEL = "FunAudioLLM/SenseVoiceSmall";
    private static final String STT_KEY = BuildConfig.SILICONFLOW_KEY;

    private static final String DS_URL = "https://api.deepseek.com/chat/completions";
    private static final String DS_WARM_URL = "https://api.deepseek.com/";
    private static final String DS_MODEL = "deepseek-flash";
    private static final String DS_KEY = BuildConfig.DEEPSEEK_KEY;

    private static final String FALLBACK_URL = "https://fast.poolcode.top/v1/chat/completions";
    private static final String FALLBACK_MODEL = "gpt-6.3-astra";
    private static final String FALLBACK_KEY = BuildConfig.RELAY_KEY;

    private static final Pattern SENSITIVE_RE = Pattern.compile(
            "支付|付款|立即支付|确认支付|转账|发红包|删除|卸载|清空记录|清空聊天|清空数据|清空缓存|清除数据|注销|格式化|提交订单|退出登录");
    private static final Pattern FILLER_RE = Pattern.compile(
            "^(?:[嗯哦啊哈呃额唉呵哎哟呀呢嘛吧哇啦喔噢嘿嗨喂诶]+|好的|好吧|行吧|可以|没事|没关系|谢谢|不用了|知道了|对对对|是的|不是|哈哈+|呵呵+|哦哦+|嗯嗯+|真的吗|是吗|哎呀|没什么|随便)$");
    private static final Pattern EXIT_RE = Pattern.compile(
            "^(退出语音|关闭语音|停止控机|结束控机|关闭助手|退出助手|退下|拜拜|再见)$");
    private static final Pattern CANCEL_RE = Pattern.compile(
            "^(停止|别动|停一下|暂停|算了|取消|不要点|等等)$");
    private static final Pattern OPEN_ONLY_RE = Pattern.compile(
            "^(?:帮我|请)?(?:打开|启动|玩一下|玩|进入|去|到)\\s*([^\\s，,。]{1,14})$");
    private static final Pattern OPEN_COMPOUND_RE = Pattern.compile(
            "^(?:帮我|请)?(?:打开|启动|进入|去|到)\\s*(.+)$");
    private static final Pattern TAP_ONLY_RE = Pattern.compile(
            "^(?:帮我|请)?(?:点击|点一下|点开|按一下|点)\\s*([^\\s，,。]{1,14})$");
    private static final Pattern TYPE_ONLY_RE = Pattern.compile(
            "^(?:帮我|请)?(?:输入|打字)\\s*(.{1,16})$");
    private static final Pattern SEARCH_ONLY_RE = Pattern.compile(
            // 秒搜只服务「往可见输入框打字」的短指令；长复合指令（含任务编排词）必须走 LLM 规划，
            // 否则会把整句任务误打进当前输入框导致任务凭空失败。
            "^(?:帮我|请)?(?:搜索一下|搜一下|搜索|搜)\\s*(.{1,16})$");
    // 含任务编排词的一律不算「往输入框打字」，走 LLM 规划
    private static final java.util.regex.Pattern TASK_ORCHESTRATION_RE = java.util.regex.Pattern.compile(
            "交付|表格|excel|xlsx|文档|整理|汇总|md$|保存|发我|导出", java.util.regex.Pattern.CASE_INSENSITIVE);

    private final Context appCtx;
    private final Listener listener;
    private final ExecutorService worker = Executors.newCachedThreadPool();
    private final AtomicBoolean sessionActive = new AtomicBoolean(false);
    private final AtomicBoolean runningTask = new AtomicBoolean(false);
    private final AtomicBoolean transcribing = new AtomicBoolean(false);
    private final AtomicInteger runGen = new AtomicInteger(0);
    private final List<RecentTurn> recentTurns = new ArrayList<>();

    private volatile CountDownLatch confirmLatch = null;
    private volatile boolean confirmResult = false;
    private volatile long qwenSttDisabledUntilMs = 0L;
    private volatile String lastSttTag = "Qwen3";
    private volatile long lastPrewarmMs = 0L;

    // ---- Chat-triggered one-shot goal support (流式对话入口) ----
    public interface GoalResultListener {
        void onGoalResult(String summary, boolean ok);
    }
    public interface VoiceTurnListener {
        void onVoiceTurn(String goal, String summary, boolean ok, List<String> traces);
    }
    private volatile GoalResultListener goalResultListener = null;
    private volatile VoiceTurnListener voiceTurnListener = null;
    private final List<String> currentTurnTraces = java.util.Collections.synchronizedList(new ArrayList<>());
    private volatile boolean wakeWordEnabled = false;
    private volatile String wakeWordPhrase = "小袋小袋";
    private volatile boolean wakeStandbyMode = false;
    private volatile boolean wakeAwake = false;
    private volatile int antiInterferenceLevel = 2; // 始终锁定极强防干扰
    private volatile boolean awaitingReply = false;
    private volatile boolean oneShot = false;
    private volatile boolean skipFgsStart = false;  // 定时任务由无障碍服务轮询执行，不要拉起 mic 型 FGS（Android 14+ 后台会崩）
    // true = 任务来自聊天入口（文字触发）：全程不碰麦克风；需要用户补充时悬浮条显示「语音」按钮。
    private volatile boolean chatSource = false;
    // quiet=true: floating pill hidden, progress mirrored into the status-bar chip.
    // Toggled live: chat one-shot starts quiet; the pill's 隐藏 button and the
    // notification's 显示操作 action switch it back and forth at any time.
    private volatile boolean quietMode = false;
    private volatile String lastQuietCaption = "";
    private volatile String lastQuietState = "listening";
    private volatile String ovUrl = "";
    private volatile String ovKey = "";
    private volatile String ovModel = "";
    private volatile boolean ovVision = true;

    /** Planner override coming from the chat station config; tried BEFORE the built-in DS/relay planners. */
    public void setPlannerOverride(String url, String key, String model, boolean vision) {
        this.ovUrl = url == null ? "" : url.trim();
        this.ovKey = key == null ? "" : key.trim();
        this.ovModel = model == null ? "" : model.trim();
        this.ovVision = vision;
    }

    public void clearPlannerOverride() {
        this.ovUrl = "";
        this.ovKey = "";
        this.ovModel = "";
    }

    public void setGoalResultListener(GoalResultListener l) {
        this.goalResultListener = l;
    }

    public void setVoiceTurnListener(VoiceTurnListener l) {
        this.voiceTurnListener = l;
    }

    public void setWakeWordConfig(boolean enabled, String phrase) {
        this.wakeWordEnabled = enabled;
        String clean = phrase == null ? "" : phrase.trim();
        this.wakeWordPhrase = clean.isEmpty() ? "小袋小袋" : clean;
        this.wakeAwake = false;
    }

    public boolean isWakeWordEnabled() {
        return wakeWordEnabled;
    }

    public boolean isWakeStandbyMode() {
        return wakeStandbyMode;
    }

    /** True when sitting in wake-word standby waiting for the wake phrase (uses system SpeechRecognizer, zero cloud LLM/STT). */
    public boolean isWaitingForWakeWord() {
        return sessionActive.get() && wakeWordEnabled && wakeStandbyMode && !wakeAwake
                && wakeWordPhrase != null && !wakeWordPhrase.isEmpty();
    }

    /** Handle recognized text from Android's built-in system SpeechRecognizer during wake standby (0 LLM/API cost). */
    public boolean onLocalWakeText(String rawText, boolean isFinal) {
        if (!isWaitingForWakeWord()) return false;
        String text = rawText == null ? "" : rawText.trim();
        if (text.isEmpty()) return false;
        String afterWake = matchWakeWord(text);
        if (afterWake == null) {
            if (isFinal) trace("💤 本地待命忽略：「" + text + "」");
            return false;
        }
        // If user is still speaking a command right after the wake word, wait for final result so we don't cut off mid-sentence
        if (!afterWake.isEmpty() && !isFinal) {
            return false;
        }
        wakeAwake = true;
        if (quietMode) {
            setQuietMode(false);
        }
        PhoneAgentAccessibilityService wakeSvc = PhoneAgentAccessibilityService.getInstance();
        if (wakeSvc != null) wakeSvc.hapticTick(true);
        if (afterWake.isEmpty()) {
            trace("🔔 本地系统唤醒（「" + text + "」），进入持续对话");
            showOverlay("我在听，请说指令…", "已唤醒 · 持续对话中（说「退下」回待命）", "listening");
            notifyStatus("已唤醒 · 持续对话中…", "listening");
            listener.onRequestListen();
        } else {
            trace("🔔 本地系统唤醒并执行：「" + afterWake + "」");
            showOverlay("听到：「" + afterWake + "」", "准备执行…", "running");
            notifyStatus(afterWake, "running");
            runGoal(afterWake);
        }
        return true;
    }

    public String getWakeWordPhrase() {
        return wakeWordPhrase;
    }

    public void setAntiInterferenceLevel(int level) {
        this.antiInterferenceLevel = Math.max(0, Math.min(2, level));
    }

    /** Match custom wake phrase(s) (comma/space separated, punctuation & common homophone tolerant). */
    private String matchWakeWord(String raw) {
        if (raw == null || raw.isEmpty() || wakeWordPhrase == null || wakeWordPhrase.isEmpty()) return null;
        String[] phrases = wakeWordPhrase.split("[,，、;；\\s]+");
        // Strip punctuation/spaces while keeping index map back to original raw string
        StringBuilder norm = new StringBuilder();
        int[] mapIdx = new int[raw.length() + 1];
        for (int i = 0; i < raw.length(); i++) {
            char c = raw.charAt(i);
            if (" \t\r\n，,。！!？?：:、·~—-".indexOf(c) >= 0) continue;
            mapIdx[norm.length()] = i;
            norm.append(Character.toLowerCase(c));
        }
        mapIdx[norm.length()] = raw.length();
        String normStr = norm.toString();
        // Homophone normalization for default wake word "小袋"
        String normHomo = normStr
                .replace("小代", "小袋")
                .replace("小带", "小袋")
                .replace("晓袋", "小袋")
                .replace("小戴", "小袋");
        for (String p : phrases) {
            String cleanP = p == null ? "" : p.replaceAll("[\\s，,。！!？?：:、·~—\\-]+", "").toLowerCase(java.util.Locale.ROOT);
            if (cleanP.isEmpty()) continue;
            int idx = normStr.indexOf(cleanP);
            if (idx < 0) idx = normHomo.indexOf(cleanP);
            if (idx >= 0) {
                int endOrig = mapIdx[Math.min(norm.length(), idx + cleanP.length())];
                String rest = raw.substring(endOrig)
                        .replaceFirst("^[\\s，,。！!？?：:、]+", "")
                        .trim();
                return rest;
            }
        }
        return null;
    }

    private void fireVoiceTurn(String goal, String summary, boolean ok) {
        if (oneShot || chatSource) return;
        VoiceTurnListener l = voiceTurnListener;
        if (l == null) return;
        List<String> snap;
        synchronized (currentTurnTraces) {
            snap = new ArrayList<>(currentTurnTraces);
        }
        try { l.onVoiceTurn(goal == null ? "" : goal, summary == null ? "" : summary, ok, snap); } catch (Throwable ignored) {}
    }

    /** 查消息/短信/汇总/长结果任务完成后，自动返回本应用对话页直接展示完整结果。 */
    private boolean shouldReturnToAppForSummary(String goal, String summary, String curPkg) {
        String myPkg = appCtx.getPackageName();
        if (myPkg.equals(curPkg)) return false;
        String g = goal == null ? "" : goal.trim();
        String s = summary == null ? "" : summary.trim();
        if (s.length() >= 42) return true;
        return g.matches(".*(汇总|总结|整理|发给我|告诉我|汇报|列出|有哪些|看看|看一下|查一下|查看|统计|分析|读一下|念一下).*")
                && !g.matches(".*(发消息给|给.{1,10}发|点赞|收藏|关注|下单|付款).*");
    }

    private void bringAppToForegroundForChat() {
        try {
            android.content.Intent i = new android.content.Intent(appCtx, MainActivity.class);
            i.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK | android.content.Intent.FLAG_ACTIVITY_SINGLE_TOP);
            i.putExtra("pocket_navigate", "chat");
            appCtx.startActivity(i);
        } catch (Throwable ignored) {}
    }

    /** Switch between floating-pill (foreground) and status-chip (background) rendering, live. */
    public void setQuietMode(boolean q) {
        if (quietMode == q) return;
        quietMode = q;
        PhoneAgentAccessibilityService.quietOverlay = q;
        PhoneAgentAccessibilityService svc = PhoneAgentAccessibilityService.getInstance();
        if (q) {
            if (svc != null) svc.hideOverlay();
            if (svc != null && sessionActive.get()) svc.showMiniDot(lastQuietState);
        } else {
            if (svc != null) svc.hideMiniDot();
            if (sessionActive.get()) {
                String cap = lastQuietCaption == null || lastQuietCaption.isEmpty() ? "持续聆听中…" : lastQuietCaption;
                String st = lastQuietState == null ? "listening" : lastQuietState;
                showOverlay(cap, "", st);
            }
        }
    }

    /** 定时任务专用入口：一次性执行，且禁止拉起 mic 型前台服务。 */
    public void runGoalScheduled(String rawGoal) {
        oneShot = true;
        chatSource = true;
        quietMode = true;
        skipFgsStart = true;
        PhoneAgentAccessibilityService.quietOverlay = true;
        runGoalInternal(rawGoal, null);
    }

    /** Run a single goal from the chat entry: no continuous mic listening, auto session teardown, fires goalResult. */
    public void runGoalOneShot(String rawGoal) {
        oneShot = true;
        chatSource = true;
        quietMode = true;
        PhoneAgentAccessibilityService.quietOverlay = true;
        runGoalInternal(rawGoal, null);
    }

    private void fireGoalResult(String summary, boolean ok) {
        fireGoalResult(summary, ok, false);
    }

    /** ok=false/true 终止；isQuestion=true 表示模型在反问（聊天来源时悬浮条显示「语音」按钮让用户回答）。 */
    private void fireGoalResult(String summary, boolean ok, boolean isQuestion) {
        GoalResultListener l = goalResultListener;
        goalResultListener = null;
        if (l != null) {
            String s = summary == null || summary.trim().isEmpty() ? "已完成" : summary.trim();
            try { l.onGoalResult(s, ok); } catch (Throwable ignored) {}
        }
        if (oneShot) {
            oneShot = false;
            // 终止后保留悬浮条（不自动收场），用户有完整感知；不自动开麦。
            quietMode = false;
            PhoneAgentAccessibilityService.quietOverlay = false;
            String s = summary == null || summary.trim().isEmpty() ? "已完成" : summary.trim();
            String doneText = (ok ? "✓ " : "⚠ ") + s;
            VoiceAgentForegroundService.updateStatus(appCtx, doneText);
            PhoneAgentAccessibilityService svc = PhoneAgentAccessibilityService.getInstance();
            if (svc != null) {
                // 后台彩球动态消失（完成/终止），同时恢复悬浮条让用户有完整感知
                svc.hideMiniDotAnimated();
                String mode = (isQuestion && chatSource) ? "ask" : "done";
                String hint = isQuestion
                        ? "点「语音」说出回答，任务将自动继续 · 「返回APP」可打字"
                        : (chatSource ? "「继续」回到待命 · 「返回APP」查看详情" : "「继续」恢复语音 · 「返回APP」查看详情");
                svc.showOverlay(doneText, hint, mode);
            }
            notifyStatus(doneText, (isQuestion && chatSource) ? "ask" : "done");
            return;
        }
    }

    /** 悬浮条按钮：resumeVoice=true（「语音」按钮，开麦收听回答）；false（「继续」，聊天任务回到待命、不碰麦克风）。 */
    public void continueSession(boolean resumeVoice) {
        oneShot = false;
        PhoneAgentAccessibilityService svc = PhoneAgentAccessibilityService.getInstance();
        if (svc != null) svc.hideMiniDot();
        if (resumeVoice) {
            quietMode = false;
            PhoneAgentAccessibilityService.quietOverlay = false;
            chatSource = false; // 用户主动按「语音」，进入语音交互
            if (!sessionActive.get()) {
                startSession();
                return;
            }
            trace("▶ 用户点「语音」，恢复语音聆听");
            showOverlay("持续聆听中…", "请直接说出回答或指令", "listening");
            notifyStatus("持续聆听中，请直接说话…", "listening");
            listener.onRequestListen();
            return;
        }
        // 聊天来源：回到待命，绝不开麦
        quietMode = true;
        PhoneAgentAccessibilityService.quietOverlay = true;
        showOverlay("已待命 · 回「流式对话」继续对话", "", "listening");
        notifyStatus("已待命 · 回「流式对话」继续对话", "listening");
        if (!sessionActive.get()) {
            sessionActive.set(true);
            PhoneAgentAccessibilityService.setSessionActive(true);
        }
    }

    public NativePhoneAgentRunner(Context ctx, Listener listener) {
        this.appCtx = ctx.getApplicationContext();
        this.listener = listener;
        try {
            android.content.SharedPreferences sp = this.appCtx.getSharedPreferences("pocket_voice_prefs", Context.MODE_PRIVATE);
            this.wakeWordEnabled = sp.getBoolean("wake_word_enabled", false);
            String savedPhrase = sp.getString("wake_word_phrase", "小袋小袋");
            if (savedPhrase != null && !savedPhrase.trim().isEmpty()) {
                this.wakeWordPhrase = savedPhrase.trim();
            }
            this.antiInterferenceLevel = 2;
        } catch (Throwable ignored) {}
    }

    public boolean isSessionActive() {
        return sessionActive.get();
    }

    public boolean isRunningTask() {
        return runningTask.get();
    }

    /** True only when returning to foreground should auto-revive the microphone (never for silent chat oneShot/standby!). */
    public boolean shouldListenOnResume() {
        return sessionActive.get() && !isBusy() && !chatSource && !oneShot;
    }

    /** True while either executing an action loop OR waiting for network STT transcription. */
    public boolean isBusy() {
        return runningTask.get() || transcribing.get();
    }

    public void notifyMicOccupied() {
        if (!sessionActive.get() || isBusy()) return;
        trace("⚠ 麦克风暂被其他应用占用，自动等待释放…");
        showOverlay("麦克风被占用", "等待释放或点此处重试", "listening");
        notifyStatus("麦克风被其他应用占用，释放后将自动续听…", "listening");
    }

    public void notifyMicRestored() {
        if (!sessionActive.get() || isBusy()) return;
        trace("🔄 麦克风已恢复，继续聆听");
        showOverlay("持续聆听中…", "请直接说指令（可拖拽 · 长按调大小/透明）", "listening");
        notifyStatus("持续聆听中，请直接说话…", "listening");
    }

    /** Async TLS 1.3 socket pool warmup (throttled to every 25s, zero billing). */
    public void prewarmConnections() {
        long now = System.currentTimeMillis();
        if (now - lastPrewarmMs < 25_000L) return;
        lastPrewarmMs = now;
        worker.execute(() -> warmUrl(STT_WARM_URL));
        worker.execute(() -> warmUrl(DS_WARM_URL));
    }

    private static void warmUrl(String urlStr) {
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(urlStr).openConnection();
            conn.setRequestMethod("HEAD");
            conn.setConnectTimeout(3000);
            conn.setReadTimeout(3000);
            conn.setRequestProperty("Connection", "keep-alive");
            int code = conn.getResponseCode();
            InputStream is = code >= 200 && code < 400 ? conn.getInputStream() : conn.getErrorStream();
            if (is != null) {
                byte[] buf = new byte[256];
                while (is.read(buf) != -1) { /* drain so socket returns to keep-alive pool */ }
                is.close();
            }
        } catch (Throwable ignored) {
            if (conn != null) conn.disconnect();
        }
    }

    public void startSession() {
        wakeStandbyMode = false;
        quietMode = false; // voice sessions always start in foreground pill mode
        chatSource = false; // voice interaction: mic allowed
        PhoneAgentAccessibilityService.quietOverlay = false;
        boolean alreadyActive = sessionActive.getAndSet(true);
        PhoneAgentAccessibilityService.setSessionActive(true);
        if (!VoiceAgentForegroundService.isRunning()) {
            VoiceAgentForegroundService.start(appCtx);
        }
        prewarmConnections();
        if (alreadyActive && isBusy()) {
            return;
        }
        runningTask.set(false);
        transcribing.set(false);
        showOverlay("持续聆听中…", "请直接说指令（可拖拽 · 长按调大小/透明）", "listening");
        notifyStatus("持续聆听中，请直接说话…", "listening");
        if (!alreadyActive) {
            trace("⚡ 语音控机引擎已就绪");
        }
        listener.onRequestListen();
    }

    /** Always-on background wake-word standby: mic stays live silently with no screen pill until wake phrase is heard. */
    public void startWakeStandby() {
        wakeStandbyMode = true;
        wakeAwake = false;
        quietMode = true;
        chatSource = false;
        PhoneAgentAccessibilityService.quietOverlay = true;
        boolean alreadyActive = sessionActive.getAndSet(true);
        PhoneAgentAccessibilityService.setSessionActive(true);
        if (!VoiceAgentForegroundService.isRunning()) {
            VoiceAgentForegroundService.start(appCtx);
        }
        prewarmConnections();
        if (alreadyActive && isBusy()) {
            return;
        }
        runningTask.set(false);
        transcribing.set(false);
        PhoneAgentAccessibilityService svc = PhoneAgentAccessibilityService.getInstance();
        if (svc != null) {
            svc.hideOverlay();
            svc.hideMiniDot();
        }
        VoiceAgentForegroundService.updateStatus(appCtx, "语音唤醒待命中 · 喊「" + wakeWordPhrase + "」唤醒");
        listener.onStatus("语音唤醒待命中 · 喊「" + wakeWordPhrase + "」唤醒", "listening");
        if (!alreadyActive) {
            trace("🔔 常驻唤醒待命已启动：「" + wakeWordPhrase + "」");
        }
        listener.onRequestListen();
    }

    /** Called when returning to our App foreground or tapping the wave pill to guarantee a live mic. */
    public void resumeListeningOnForeground(String reason) {
        if (!shouldListenOnResume()) return;
        PhoneAgentAccessibilityService.setSessionActive(true);
        if (!VoiceAgentForegroundService.isRunning()) {
            VoiceAgentForegroundService.start(appCtx);
        }
        prewarmConnections();
        trace("🔄 已重新唤醒麦克风(" + (reason == null ? "resume" : reason) + ")");
        showOverlay("持续聆听中…", "请直接说指令（可拖拽 · 长按调大小/透明）", "listening");
        notifyStatus("持续聆听中，请直接说话…", "listening");
        listener.onRequestListen();
    }

    public void stopSession(String reason) {
        boolean wasActive = sessionActive.getAndSet(false);
        runGen.incrementAndGet();
        runningTask.set(false);
        transcribing.set(false);
        awaitingReply = false;
        oneShot = false;
        chatSource = false;
        quietMode = false;
        wakeStandbyMode = false;
        wakeAwake = false;
        skipFgsStart = false;
        PhoneAgentAccessibilityService.quietOverlay = false;
        resolveConfirm(false);
        listener.onStopListen();
        PhoneAgentAccessibilityService.setSessionActive(false);
        VoiceAgentForegroundService.stop(appCtx);
        PhoneAgentAccessibilityService svc = PhoneAgentAccessibilityService.getInstance();
        if (svc != null) {
            svc.hideOverlay();
            svc.hideMiniDot();
        }
        if (wasActive && !"user_close".equals(reason)) {
            listener.onSessionEnded(reason == null ? "" : reason);
        }
    }

    /** Interrupt a running task during voice barge-in WITHOUT killing the active mic recording. */
    public void interruptForBargeIn() {
        runGen.incrementAndGet();
        runningTask.set(false);
        transcribing.set(false);
        awaitingReply = false;
        resolveConfirm(false);
        if (sessionActive.get()) {
            trace("⏹ 语音插话打断当前任务");
            showOverlay("正在收音…", "已打断旧任务，请继续说", "speaking");
        }
    }

    public void interruptCurrentTask(boolean restartListen) {
        runGen.incrementAndGet();
        runningTask.set(false);
        transcribing.set(false);
        awaitingReply = false;
        resolveConfirm(false);
        listener.onStopListen();
        if (!sessionActive.get()) return;
        trace("⏹ 已手动打断，重新开麦");
        showOverlay("已打断 · 请说出新指令", "持续聆听中", "listening");
        notifyStatus("已打断 · 请说出新指令…", "listening");
        if (restartListen) {
            listener.onRequestListen();
        }
    }

    public void resolveConfirm(boolean allowed) {
        confirmResult = allowed;
        CountDownLatch latch = confirmLatch;
        confirmLatch = null;
        if (latch != null) latch.countDown();
    }

    public void onAudioWavCaptured(final byte[] wavBytes, final long recMs) {
        onAudioWavCaptured(wavBytes, recMs, false);
    }

    public void onAudioWavCaptured(final byte[] wavBytes, final long recMs, final boolean mediaDuring) {
        if (!sessionActive.get() || isBusy()) return;
        if (wavBytes == null || wavBytes.length < 44) {
            if (!isWaitingForWakeWord()) {
                showOverlay("持续聆听中…", "请贴近清晰说出指令", "listening");
                notifyStatus("持续聆听中，请直接说话…", "listening");
            }
            final int emptyGen = runGen.get();
            worker.execute(() -> {
                sleepQuiet(450);
                if (sessionActive.get() && !isBusy() && emptyGen == runGen.get()) {
                    listener.onRequestListen();
                }
            });
            return;
        }
        transcribing.set(true);
        final int myGen = runGen.get();
        worker.execute(() -> {
            showOverlay("正在极速识别…", "", "running");
            notifyStatus("正在识别语音…", "running");

            // Speculative Parallel Screen Capture: capture current UI tree (and SoM screenshot if sparse)
            // IN PARALLEL with network STT so Turn 1 screen-capture wait drops to ~0ms!
            final PhoneAgentAccessibilityService svc = PhoneAgentAccessibilityService.getInstance();
            final Future<JSONObject> specScreenFuture = (svc == null) ? null : worker.submit(() -> {
                try {
                    JSONObject st = svc.captureScreenState(false);
                    JSONArray nds = st.optJSONArray("nodes");
                    if (countInteractive(nds) < 5) {
                        st = svc.captureScreenState(true);
                    }
                    return st;
                } catch (Throwable ignored) {
                    return null;
                }
            });

            long t0 = System.currentTimeMillis();
            try {
                // In wake-word standby (before woken): use FREE lightweight SenseVoiceSmall ONLY (0 LLM calls, 0 paid ASR, 0 OEM crashes),
                // and locally drop tiny clicks (<350ms) or long ambient TV noise (>7s) without any network request!
                final boolean standbyCheckOnly = isWaitingForWakeWord();
                if (standbyCheckOnly && (recMs < 350L || recMs > 7000L)) {
                    if (specScreenFuture != null) specScreenFuture.cancel(true);
                    transcribing.set(false);
                    listener.onRequestListen();
                    return;
                }
                String text = standbyCheckOnly ? transcribeWavWithModel(wavBytes, STT_FALLBACK_MODEL, 6000) : transcribeWavSmart(wavBytes);
                long sttMs = System.currentTimeMillis() - t0;
                if (!sessionActive.get() || myGen != runGen.get()) {
                    if (specScreenFuture != null) specScreenFuture.cancel(true);
                    return;
                }
                if (isFillerNoise(text)) {
                    if (specScreenFuture != null) specScreenFuture.cancel(true);
                    transcribing.set(false);
                    trace("🔇 过滤杂音(" + sttMs + "ms): " + (text.isEmpty() ? "(空)" : text));
                    showOverlay("持续聆听中…", "请直接说指令（可拖拽 · 长按调大小/透明）", "listening");
                    notifyStatus("持续聆听中，请直接说话…", "listening");
                    listener.onRequestListen();
                    return;
                }
                if (wakeWordEnabled && wakeStandbyMode && wakeWordPhrase != null && !wakeWordPhrase.isEmpty()) {
                    String afterWake = matchWakeWord(text);
                    if (afterWake != null) {
                        wakeAwake = true;
                        if (quietMode) {
                            setQuietMode(false);
                        }
                        if (afterWake.isEmpty()) {
                            if (specScreenFuture != null) specScreenFuture.cancel(true);
                            transcribing.set(false);
                            PhoneAgentAccessibilityService wakeSvc = PhoneAgentAccessibilityService.getInstance();
                            if (wakeSvc != null) wakeSvc.hapticTick(true);
                            trace("🔔 已唤醒（「" + text + "」），进入持续对话");
                            showOverlay("我在听，请说指令…", "已唤醒 · 持续对话中（说「退下」回待命）", "listening");
                            notifyStatus("已唤醒 · 持续对话中…", "listening");
                            listener.onRequestListen();
                            return;
                        }
                        text = afterWake;
                    } else if (wakeAwake) {
                        if (quietMode) {
                            setQuietMode(false);
                        }
                    } else {
                        if (specScreenFuture != null) specScreenFuture.cancel(true);
                        transcribing.set(false);
                        trace("💤 等待唤醒词「" + wakeWordPhrase + "」: " + text);
                        quietMode = true;
                        PhoneAgentAccessibilityService.quietOverlay = true;
                        PhoneAgentAccessibilityService wakeSvc = PhoneAgentAccessibilityService.getInstance();
                        if (wakeSvc != null) {
                            wakeSvc.hideOverlay();
                            wakeSvc.hideMiniDot();
                        }
                        VoiceAgentForegroundService.updateStatus(appCtx, "语音唤醒待命中 · 喊「" + wakeWordPhrase + "」唤醒");
                        listener.onRequestListen();
                        return;
                    }
                } else if (mediaDuring) {
                    String validated = validateSpeakerMediaCommand(text);
                    if (validated == null) {
                        // Phone speaker was playing Douyin/video/music: reject video dialogue/lyrics!
                        if (specScreenFuture != null) specScreenFuture.cancel(true);
                        transcribing.set(false);
                        trace("🔇 已屏蔽外放视频声(" + sttMs + "ms): " + text);
                        showOverlay("持续聆听中…", "外放中：说「小袋/帮我+指令」或「打开XX/下一个/返回」", "listening");
                        notifyStatus("持续聆听中（已屏蔽外放声音）…", "listening");
                        listener.onRequestListen();
                        return;
                    }
                    text = validated;
                } else if (antiInterferenceLevel >= 1 && !awaitingReply && !looksLikeDirectedCommand(text, antiInterferenceLevel >= 2)) {
                    // 语义防干扰守门员：强力/极强模式下拦截旁边人无指令意图的闲聊
                    if (specScreenFuture != null) specScreenFuture.cancel(true);
                    transcribing.set(false);
                    trace("🛡 防干扰拦截旁人闲聊(" + sttMs + "ms): " + text);
                    showOverlay("持续聆听中…", "已屏蔽旁人闲聊 · 请贴近说出明确指令", "listening");
                    notifyStatus("已屏蔽旁人闲聊，请继续说指令…", "listening");
                    listener.onRequestListen();
                    return;
                }
                awaitingReply = false;
                currentTurnTraces.clear();
                trace("🎙 录" + recMs + "ms → 识" + sttMs + "ms：「" + text + "」");
                showOverlay("听到：「" + text + "」", "准备执行…", "running");
                notifyStatus(text, "running");
                runGoalInternal(text, specScreenFuture);
            } catch (Throwable t) {
                if (specScreenFuture != null) specScreenFuture.cancel(true);
                if (!sessionActive.get() || myGen != runGen.get()) return;
                transcribing.set(false);
                String msg = t.getMessage() == null ? "识别波动" : t.getMessage();
                trace("⚠ 识别异常: " + msg);
                showOverlay("识别波动 · 自动续听", msg, "listening");
                notifyStatus(msg + " · 自动续听中…", "listening");
                sleepQuiet(550);
                if (sessionActive.get() && myGen == runGen.get()) {
                    listener.onRequestListen();
                }
            } finally {
                if (myGen == runGen.get() && !runningTask.get()) {
                    transcribing.set(false);
                }
            }
        });
    }

    public void runGoal(final String rawGoal) {
        runGoalInternal(rawGoal, null);
    }

    private void runGoalInternal(final String rawGoal, final Future<JSONObject> specScreenFuture) {
        final String goal = rawGoal == null ? "" : rawGoal.trim();
        if (goal.isEmpty()) {
            if (specScreenFuture != null) specScreenFuture.cancel(true);
            return;
        }
        if (!sessionActive.get()) {
            sessionActive.set(true);
            PhoneAgentAccessibilityService.setSessionActive(true);
            if (!skipFgsStart && !VoiceAgentForegroundService.isRunning()) {
                VoiceAgentForegroundService.start(appCtx);
            }
        }
        // Always stop mic while executing so Douyin/Game/WeChat speaker audio NEVER triggers false commands!
        listener.onStopListen();
        final int myGen = runGen.incrementAndGet();
        transcribing.set(false);
        runningTask.set(true);

        worker.execute(() -> {
            try {
                executeGoalLoop(goal, myGen, specScreenFuture);
            } catch (Throwable t) {
                if (myGen == runGen.get() && sessionActive.get()) {
                    runningTask.set(false);
                    String err = t.getMessage() == null ? "执行波动" : t.getMessage();
                    trace("⚠ 执行异常: " + err);
                    showOverlay("执行波动 · 自动续听", err, "listening");
                    notifyStatus(err + " · 继续说下一句", "listening");
                    sleepQuiet(550);
                    if (oneShot) {
                        fireGoalResult("执行失败：" + err, false);
                        return;
                    }
                    if (myGen == runGen.get() && sessionActive.get()) {
                        listener.onRequestListen();
                    }
                }
            }
        });
    }

    private JSONObject consumeSpecScreen(Future<JSONObject> specFuture) {
        if (specFuture == null) return null;
        try {
            return specFuture.get(1200L, TimeUnit.MILLISECONDS);
        } catch (Throwable ignored) {
            return null;
        }
    }

    private void executeGoalLoop(String goal, int myGen, Future<JSONObject> specScreenFuture) {
        PhoneAgentAccessibilityService svc = PhoneAgentAccessibilityService.getInstance();
        if (svc == null) {
            runningTask.set(false);
            if (oneShot || goalResultListener != null) {
                fireGoalResult("无障碍服务未开启，请先在「设置 → 系统与授权管理」开启无障碍权限", false);
                return;
            }
            stopSession("a11y_disabled");
            notifyStatus("无障碍服务已关闭，请重新开启", "idle");
            return;
        }

        String clean = goal.replaceAll("[。！!？?，,]+$", "").trim();

        // 0ms Voice Exit / Cancel
        if (EXIT_RE.matcher(clean).matches()) {
            runningTask.set(false);
            if (oneShot) {
                fireGoalResult("已退出语音控机", true);
                return;
            }
            if (wakeWordEnabled) {
                trace("💤 已退回静默唤醒待命：「" + wakeWordPhrase + "」");
                startWakeStandby();
                return;
            }
            stopSession("已退出语音控机");
            return;
        }
        if (CANCEL_RE.matcher(clean).matches()) {
            runningTask.set(false);
            if (oneShot) {
                fireGoalResult("已停手，未继续执行", false);
                return;
            }
            showOverlay("已停手 · 持续聆听中", "请直接说新指令", "listening");
            notifyStatus("已停手 · 请说新指令", "listening");
            sleepQuiet(200);
            if (myGen == runGen.get() && sessionActive.get()) listener.onRequestListen();
            return;
        }

        // 0~20ms Full-Scenario Local Fast Paths (App/Game launch, tap, direct type/search, gestures, like, skip-ad, screenshot)
        if (handleInstantShortcut(svc, clean, myGen, specScreenFuture)) {
            return;
        }

        List<String> history = new ArrayList<>();
        String lastThought = goal;
        boolean userConfirmedSensitive = false;
        String lastActionSig = "";
        int repeatCount = 0;
        int totalScrolls = 0;
        int recentScrolls = 0;
        int recentScrollWindow = 0;
        boolean launchedPreApp = false;

        // 0ms Dynamic Compound Pre-Launch (matches ANY installed app or game on the phone!)
        String preApp = extractCompoundPreLaunch(svc, clean);
        if (!preApp.isEmpty()) {
            String prevPkg = svc.getCurrentPackageName();
            if (prevPkg.isEmpty()) prevPkg = appCtx.getPackageName();
            showOverlay("秒开「" + preApp + "」", "目标：" + goal, "running");
            notifyStatus("正在秒开「" + preApp + "」…", "running");
            String launched = svc.launchAppByName(preApp);
            if (myGen != runGen.get() || !sessionActive.get()) return;
            if (!launched.isEmpty()) {
                launchedPreApp = true;
                trace("⚡ 0ms 抢先启动「" + launched + "」");
                history.add("#0 已打开「" + launched + "」");
                svc.waitForUiSettle(prevPkg, 220, 1200);
            }
        }

        for (int turn = 1; myGen == runGen.get() && sessionActive.get(); turn++) {
            if (history.size() > 120) {
                history.subList(0, history.size() - 80).clear();
            }

            // 屏障：锁屏（密码解锁期间）不消耗回合，等待解锁后自动继续。
            android.app.KeyguardManager km = (android.app.KeyguardManager) appCtx.getSystemService(Context.KEYGUARD_SERVICE);
            if (km != null && km.isKeyguardLocked()) {
                showOverlay("屏幕已锁定，等待解锁后继续…", "解锁后任务自动继续，无需重新发起", "running");
                notifyStatus("屏幕已锁定，等待解锁后继续任务…", "running");
                long lockedWait = 0L;
                while (km.isKeyguardLocked() && lockedWait < 180000L
                        && myGen == runGen.get() && sessionActive.get()) {
                    sleepQuiet(2000L);
                    lockedWait += 2000L;
                }
                if (myGen != runGen.get() || !sessionActive.get()) return;
            }

            showOverlay("第 " + turn + " 步 · 思考中…", lastThought, "running");
            notifyStatus("第 " + turn + " 步 · 思考中…", "running");

            long capT0 = System.currentTimeMillis();
            boolean needVision = repeatCount >= 1 || recentScrolls >= 3;
            JSONObject screen = null;
            boolean usedSpec = false;
            if (turn == 1 && !launchedPreApp && !needVision && specScreenFuture != null) {
                screen = consumeSpecScreen(specScreenFuture);
                if (screen != null) usedSpec = true;
            }
            if (screen == null) {
                screen = svc.captureScreenState(needVision);
            }
            if (myGen != runGen.get() || !sessionActive.get()) return;
            JSONArray nodes = screen.optJSONArray("nodes");
            if (nodes == null) nodes = new JSONArray();
            if (!needVision && screen.optString("screenshotBase64", "").isEmpty() && countInteractive(nodes) < 5) {
                screen = svc.captureScreenState(true);
                if (myGen != runGen.get() || !sessionActive.get()) return;
                nodes = screen.optJSONArray("nodes");
                if (nodes == null) nodes = new JSONArray();
            }
            long capMs = System.currentTimeMillis() - capT0;

            String stuckHint = repeatCount >= 1
                    ? "上一动作重复执行且画面未变化，请仔细查看带红色[id]标号的截图，换其他按钮、滑动或直接 finish/reply！"
                    : (recentScrolls >= 3
                        ? "已连续滑动多次（共滑" + totalScrolls + "次）！严禁继续盲目上下滑动！若已看到符合条件的目标，请立刻点击进入并直接输出 finish(summary写清推荐结果)；严禁在列表里无止境乱滑！"
                        : "");

            final int turnNum = turn;
            long llmT0 = System.currentTimeMillis();
            JSONObject plan = askNextPlanNative(
                    goal, screen, nodes, history, userConfirmedSensitive, stuckHint,
                    liveThought -> {
                        if (myGen == runGen.get() && sessionActive.get() && liveThought != null && !liveThought.isEmpty()) {
                            showOverlay("第 " + turnNum + " 步 · 深度思考中…", liveThought, "running");
                        }
                    });
            long llmMs = System.currentTimeMillis() - llmT0;
            if (myGen != runGen.get() || !sessionActive.get()) return;
            if (plan == null) {
                throw new RuntimeException("模型未返回有效动作");
            }

            String topThought = plan.optString("thought", "").trim();
            if (!topThought.isEmpty()) lastThought = topThought;

            // Support BOTH multi-step macro batching (`steps: [...]`) and single action!
            List<JSONObject> batch = new ArrayList<>();
            JSONArray stepsArr = plan.optJSONArray("steps");
            if (stepsArr != null && stepsArr.length() > 0) {
                int maxBatch = Math.min(3, stepsArr.length());
                for (int k = 0; k < maxBatch; k++) {
                    JSONObject sObj = stepsArr.optJSONObject(k);
                    if (sObj != null && !sObj.optString("action", "").isEmpty()) batch.add(sObj);
                }
            }
            if (batch.isEmpty() && !plan.optString("action", "").isEmpty()) {
                batch.add(plan);
            }
            if (batch.isEmpty()) {
                throw new RuntimeException("未解析到可执行动作");
            }

            int sw = screen.optInt("screenWidth", 1080);
            int sh = screen.optInt("screenHeight", 2400);
            String curPkg = screen.optString("packageName", "");

            for (int bIdx = 0; bIdx < batch.size(); bIdx++) {
                if (myGen != runGen.get() || !sessionActive.get()) return;
                JSONObject act = batch.get(bIdx);
                String action = act.optString("action", "").trim().toLowerCase(Locale.ROOT);
                if ("click".equals(action)) action = "tap";
                String thought = act.optString("thought", topThought).trim();
                if (!thought.isEmpty()) lastThought = thought;

                // Resolve node id -> exact pixels; otherwise convert 0..1000 normalized coordinates -> pixels!
                int nodeId = act.optInt("id", 0);
                float x = 0f;
                float y = 0f;
                String hitLabel = "";
                if (nodeId > 0) {
                    JSONObject hit = findNodeById(nodes, nodeId);
                    if (hit != null) {
                        x = (float) hit.optDouble("x", 0.0);
                        y = (float) hit.optDouble("y", 0.0);
                        hitLabel = hit.optString("t", "");
                    }
                }
                if (x <= 0f && y <= 0f) {
                    double rawX = act.optDouble("x", 0.0);
                    double rawY = act.optDouble("y", 0.0);
                    if (rawX > 0 && rawY > 0) {
                        x = (rawX <= 1000.0 && rawY <= 1000.0) ? (float) (rawX / 1000.0 * sw) : (float) rawX;
                        y = (rawX <= 1000.0 && rawY <= 1000.0) ? (float) (rawY / 1000.0 * sh) : (float) rawY;
                    }
                }

                // Loop detection (only on first step of batch; include top-nodes signature so multi-page scrolls/backs succeed!)
                if (bIdx == 0) {
                    boolean isNavRepeatable = "scroll_down".equals(action) || "scroll_up".equals(action)
                            || "swipe_left".equals(action) || "swipe_right".equals(action)
                            || "back".equals(action) || "wait".equals(action);
                    String sig = curPkg + "|" + action + "|" + nodeId + "|"
                            + Math.round(x) + "|" + Math.round(y) + "|" + act.optString("text", "")
                            + (isNavRepeatable ? "|" + computeNodesFingerprint(nodes) : "");
                    if (sig.equals(lastActionSig) && !"finish".equals(action) && !"reply".equals(action) && !"ask_confirm".equals(action)) {
                        repeatCount++;
                        if (repeatCount >= 2) {
                            action = "reply";
                            try { act.put("summary", "当前页面未能继续推进，请换个说法或手动点一下"); } catch (Throwable ignored) {}
                        }
                    } else {
                        lastActionSig = sig;
                        repeatCount = 0;
                    }
                }

                // Sensitive confirmation gate (once per task, 15s auto-cancel).
                // If LLM misused ask_confirm for an ordinary A/B clarification question (not financial/destructive),
                // convert it to a normal voice `reply` so the user can simply speak their answer!
                String reason = act.optString("reason", "");
                boolean looksTrulySensitive = SENSITIVE_RE.matcher(thought + " " + reason + " " + hitLabel).find();
                if ("ask_confirm".equals(action) && !looksTrulySensitive) {
                    action = "reply";
                    String q = !reason.isEmpty() ? reason : (!thought.isEmpty() ? thought : "请再说清楚具体操作");
                    try { act.put("summary", q); } catch (Throwable ignored) {}
                }
                boolean isSensitive = !userConfirmedSensitive && (
                        "ask_confirm".equals(action)
                        || ("tap".equals(action) && looksTrulySensitive));
                if (isSensitive) {
                    String prompt = !reason.isEmpty() ? reason : (!thought.isEmpty() ? thought : "敏感操作需确认");
                    showOverlay("⚠ 敏感操作确认", prompt, "confirm");
                    notifyStatus("等待确认：" + prompt, "confirm");
                    CountDownLatch latch = new CountDownLatch(1);
                    confirmResult = false;
                    confirmLatch = latch;
                    try {
                        latch.await(15000L, TimeUnit.MILLISECONDS);
                    } catch (InterruptedException ignored) {}
                    confirmLatch = null;
                    if (myGen != runGen.get() || !sessionActive.get()) return;
                    if (!confirmResult) {
                        runningTask.set(false);
                        showOverlay("已取消该操作", "请继续说下一句", "listening");
                        notifyStatus("已取消 · 继续说下一句", "listening");
                        sleepQuiet(300);
                        if (oneShot) {
                            fireGoalResult("已取消该操作", false);
                            return;
                        }
                        if (myGen == runGen.get() && sessionActive.get()) listener.onRequestListen();
                        return;
                    }
                    userConfirmedSensitive = true;
                    showOverlay("已确认 · 继续执行…", thought, "running");
                    if ("ask_confirm".equals(action)) {
                        history.add("#" + turn + " 用户已确认同意，禁止再 ask_confirm，请直接执行具体 tap/type");
                        break;
                    }
                } else if ("ask_confirm".equals(action) && userConfirmedSensitive) {
                    history.add("#" + turn + " 禁止重复 ask_confirm，请直接输出 tap 或 finish");
                    break;
                }

                if ("finish".equals(action) || "reply".equals(action)) {
                    runningTask.set(false);
                    String summary = act.optString("summary", plan.optString("summary", "已完成")).trim();
                    if (summary.isEmpty() || "已完成".equals(summary)) {
                        // 空汇报不是合格交付：用最后一步思考内容兜底，逼模型下次写清结果。
                        summary = lastThought == null || lastThought.trim().isEmpty()
                                ? "已完成（详情见执行过程）" : lastThought.trim();
                    }
                    recordRecentTurn(goal, summary, curPkg);
                    svc.hapticTick(true);
                    trace("✅ 完成(读" + (usedSpec ? "0ms预" : capMs + "ms") + "/思" + llmMs + "ms)：" + summary);
                    boolean isFinish = "finish".equals(action);
                    boolean returnForSummary = isFinish && shouldReturnToAppForSummary(goal, summary, curPkg);
                    if (oneShot) {
                        fireGoalResult(summary, true, !isFinish);
                        if (returnForSummary) {
                            svc.hideOverlay();
                            svc.hideMiniDot();
                            bringAppToForegroundForChat();
                        }
                        return;
                    }
                    fireVoiceTurn(goal, summary, true);
                    if (isFinish) {
                        // 任务彻底完成：立即收起悬浮胶囊并停止主动监听（若开启了唤醒词，则退回静默唤醒待命）
                        svc.hideOverlay();
                        svc.hideMiniDot();
                        if (returnForSummary) {
                            bringAppToForegroundForChat();
                        }
                        if (wakeWordEnabled) {
                            stopSession("task_done");
                            sleepQuiet(260);
                            startWakeStandby();
                        } else {
                            stopSession("task_done");
                        }
                        return;
                    }
                    // 仅当模型输出 reply 反问用户时，保持麦克风开启等待用户回答
                    awaitingReply = true;
                    showOverlay("持续聆听中…", summary, "listening");
                    notifyStatus(summary + " · 请直接回答", "listening");
                    sleepQuiet(800);
                    if (myGen == runGen.get() && sessionActive.get()) listener.onRequestListen();
                    return;
                }

                // Hard keyboard-tap guard: NEVER allow the agent to tap keys on a 26-key or 9-key soft keyboard!
                if (("tap".equals(action) || "double_tap".equals(action)) && x > 0f && y > 0f) {
                    android.graphics.Rect imeRect = svc.getActiveImeBounds();
                    boolean isExplicitSubmitKey = hitLabel.matches(".*(发送|搜索|完成|前往|确认|确定).*");
                    if (imeRect != null && !isExplicitSubmitKey && imeRect.contains(Math.round(x), Math.round(y))) {
                        trace("🛡 已拦截软键盘误触(" + Math.round(x) + "," + Math.round(y) + ")，强制改用整句输入");
                        history.add("#" + turn + " 已拦截错误点击：严禁点击26键/9键软键盘按键！请直接用 type 动作整句填入文字并设 submit:true！");
                        break;
                    }
                }

                boolean isScrollAct = "scroll_down".equals(action) || "scroll_up".equals(action);
                if (isScrollAct) {
                    totalScrolls++;
                    recentScrolls++;
                    recentScrollWindow++;
                } else {
                    recentScrollWindow++;
                    if ("type".equals(action) || "make_doc".equals(action) || "web_search".equals(action) || "launch".equals(action)) {
                        recentScrolls = 0;
                        recentScrollWindow = 0;
                    } else if (recentScrollWindow > 8) {
                        recentScrolls = Math.max(0, recentScrolls - 1);
                    }
                }
                if (totalScrolls >= 8 && recentScrolls >= 4) {
                    String stopSum = "已在当前页面浏览多屏内容，已自动停止继续滑动，避免反复翻页。你可以直接告诉我需要查看或点开哪一项。";
                    trace("🛡 检测到过度滑动(" + totalScrolls + "次)，自动收手");
                    runningTask.set(false);
                    recordRecentTurn(goal, stopSum, curPkg);
                    svc.hapticTick(true);
                    showOverlay("✓ 已停止继续滑动", stopSum, "listening");
                    notifyStatus(stopSum, "listening");
                    if (oneShot) {
                        fireGoalResult(stopSum, true);
                        return;
                    }
                    fireVoiceTurn(goal, stopSum, true);
                    if (myGen == runGen.get() && sessionActive.get()) listener.onRequestListen();
                    return;
                }
                String label = formatActionLabel(action, act, hitLabel, x, y);
                if (bIdx == 0) {
                    trace("🧠 #" + turn + "(读" + (usedSpec ? "0ms预" : capMs + "ms") + "/思" + llmMs + "ms) " + label + (batch.size() > 1 ? " [连招x" + batch.size() + "]" : ""));
                }
                showOverlay("#" + turn + " " + label, thought, "running");
                notifyStatus("#" + turn + " " + label, "running");

                if ("wait".equals(action)) {
                    svc.waitForUiSettle("", 340, 650);
                } else if ("wait_user".equals(action)) {
                    // 需要用户本人操作（解锁/登录/验证码）：挂起等待，页面变化后自动继续，不终止任务。
                    showOverlay("⏸ 等待您完成解锁/登录/授权", "完成后任务将自动继续", "running");
                    notifyStatus("等待您完成解锁/登录/授权，完成后自动继续…", "running");
                    String prevFp = computeNodesFingerprint(svc.captureScreenState(false).optJSONArray("nodes"));
                    long waited = 0L;
                    boolean changed = false;
                    while (waited < 150000L && myGen == runGen.get() && sessionActive.get()) {
                        sleepQuiet(3000L);
                        waited += 3000L;
                        if (myGen != runGen.get() || !sessionActive.get()) return;
                        JSONArray curNodes = svc.captureScreenState(false).optJSONArray("nodes");
                        String fp = computeNodesFingerprint(curNodes);
                        if (!fp.equals(prevFp)) { changed = true; break; }
                    }
                    history.add("#" + turn + (changed
                            ? " 用户已完成解锁/登录/授权，页面已更新，请继续任务"
                            : " 等待用户操作超时，请基于当前屏幕判断或提示用户"));
                } else if ("web_search".equals(action)) {
                    // 联网搜索：结果注入 history，下一轮模型基于结果行动；屏幕不动。
                    String query = act.optString("text", act.optString("app", "")).trim();
                    if (query.isEmpty()) query = goal;
                    showOverlay("#" + turn + " 联网搜索「" + query + "」…", thought, "running");
                    notifyStatus("#" + turn + " 联网搜索「" + query + "」…", "running");
                    String res = searchWeb(query);
                    history.add("#" + turn + " 联网搜索「" + query + "」结果：\n" + res);
                    trace("🌐 #" + turn + " 搜索「" + query + "」" + res.length() + "字");
                    showOverlay("#" + turn + " 已获取搜索结果", "基于结果继续下一步", "running");
                } else {
                    boolean ok = performNativeAction(svc, action, act, x, y, sw, sh);
                    if (myGen != runGen.get() || !sessionActive.get()) return;
                    history.add("#" + turn + " " + label + " -> " + (ok ? "成功" : "未生效"));
                    if ("launch".equals(action)) {
                        svc.waitForUiSettle(curPkg, 180, 1100);
                    } else {
                        svc.waitForUiSettle("", 110, 280);
                    }
                }
            }
        }

        if (myGen == runGen.get() && sessionActive.get()) {
            runningTask.set(false);
            recordRecentTurn(goal, "本轮已完成", "");
            svc.hapticTick(true);
            showOverlay("本轮已完成", "继续说下一句指令", "listening");
            notifyStatus("本轮已完成 · 继续说下一句", "listening");
            sleepQuiet(300);
            if (oneShot) {
                fireGoalResult("本轮已完成", true);
                return;
            }
            fireVoiceTurn(goal, "本轮已完成", true);
            if (myGen == runGen.get() && sessionActive.get()) listener.onRequestListen();
        }
    }

    private boolean handleInstantShortcut(
            PhoneAgentAccessibilityService svc, String g, int myGen, Future<JSONObject> specFuture) {
        String action = null;
        String label = null;
        String app = null;

        if (g.matches("^(回到桌面|返回桌面|回桌面|去桌面|主屏幕)$")) { action = "home"; label = "回到桌面"; }
        else if (g.matches("^(返回|返回上一页|退回|后退)$")) { action = "back"; label = "返回上一页"; }
        else if (g.matches("^(打开最近任务|最近任务|切换应用)$")) { action = "recents"; label = "打开最近任务"; }
        else if (g.matches("^(下拉通知栏|打开通知栏|看通知)$")) { action = "notifications"; label = "打开通知栏"; }
        else if (g.matches("^(锁屏|熄屏|关屏)$")) { action = "lock_screen"; label = "锁屏"; }
        else if (g.matches("^(截屏|截图|帮我截屏|帮我截图)$")) { action = "screenshot"; label = "截屏"; }
        else if (g.matches("^(音量大一点|调大音量|声音大点|大声点|加大音量)$")) { action = "volume_up"; label = "调大音量"; }
        else if (g.matches("^(音量小一点|调小音量|声音小点|小声点|减小音量)$")) { action = "volume_down"; label = "调小音量"; }
        else if (g.matches("^(静音|关闭声音|关掉声音)$")) { action = "volume_mute"; label = "静音"; }
        else if (g.matches("^(往下滑|向下滑|下滑|下一条|下一个|刷下一个|往下翻)$")) { action = "scroll_down"; label = "向下滑动"; }
        else if (g.matches("^(往上滑|向上滑|上滑|上一条|上一个|往上翻)$")) { action = "scroll_up"; label = "向上滑动"; }
        else if (g.matches("^(往左滑|向左滑|左滑|下一张)$")) { action = "swipe_left"; label = "向左滑动"; }
        else if (g.matches("^(往右滑|向右滑|右滑|上一张)$")) { action = "swipe_right"; label = "向右滑动"; }
        else if (g.matches("^(滑到底|多往下滑一点|多滑一点|快速下滑)$")) { action = "scroll_bottom"; label = "大幅下滑"; }
        else if (g.matches("^(回到顶部|滑到顶|回到最上面)$")) { action = "scroll_top"; label = "回到顶部"; }
        else if (g.matches("^(点赞|点个赞|双击点赞|双击|点红心)$")) {
            // Instant 20ms like: click explicit "赞/喜欢" node or double-tap video center!
            JSONObject screen = consumeSpecScreen(specFuture);
            if (screen == null) screen = svc.captureScreenState(false);
            JSONArray nodes = screen.optJSONArray("nodes");
            JSONObject hit = findNodeByAnyKeyword(nodes, new String[] { "点赞", "未点赞", "喜欢", "赞" });
            int sw = screen.optInt("screenWidth", appCtx.getResources().getDisplayMetrics().widthPixels);
            int sh = screen.optInt("screenHeight", appCtx.getResources().getDisplayMetrics().heightPixels);
            boolean ok;
            if (hit != null) {
                ok = svc.tap((float) hit.optDouble("x", 0), (float) hit.optDouble("y", 0), 50L);
            } else {
                ok = svc.doubleTap(sw * 0.5f, sh * 0.48f);
            }
            finishLocalShortcut(svc, g, "点赞", ok, myGen, screen.optString("packageName", ""));
            return true;
        } else if (g.matches("^(跳过广告|点跳过|跳过|关闭弹窗|关掉弹窗)$")) {
            JSONObject screen = consumeSpecScreen(specFuture);
            if (screen == null) screen = svc.captureScreenState(false);
            JSONArray nodes = screen.optJSONArray("nodes");
            JSONObject hit = findNodeByAnyKeyword(nodes, new String[] { "跳过广告", "跳过", "关闭", "知道了", "暂不" });
            if (hit != null) {
                String lbl = hit.optString("t", "跳过");
                boolean ok = svc.tap((float) hit.optDouble("x", 0), (float) hit.optDouble("y", 0), 50L);
                finishLocalShortcut(svc, g, "点击「" + lbl + "」", ok, myGen, screen.optString("packageName", ""));
                return true;
            }
            return false;
        } else {
            // Direct open installed app / game (0ms)
            Matcher om = OPEN_ONLY_RE.matcher(g);
            if (om.matches()) {
                String candidate = om.group(1);
                if (candidate != null && !candidate.matches(".*(然后|并|给|搜|发|看|点|买|查|找).*")) {
                    action = "launch";
                    app = candidate;
                    label = "打开「" + candidate + "」";
                }
            }
            // Direct type or search into an ALREADY-visible input box on screen (20ms!)
            if (action == null) {
                Matcher sm = SEARCH_ONLY_RE.matcher(g);
                Matcher tm = !sm.matches() ? TYPE_ONLY_RE.matcher(g) : null;
                boolean isSearch = sm.matches();
                String payloadTxt = isSearch ? sm.group(1) : (tm != null && tm.matches() ? tm.group(1) : null);
                if (payloadTxt != null && !payloadTxt.trim().isEmpty()) {
                    // 含任务编排词（交付/表格/excel/汇总/md 等）= 长任务，必须走 LLM 规划
                    if (TASK_ORCHESTRATION_RE.matcher(payloadTxt).find()) return false;
                    // 我们自己 App 的输入框不是搜索框：严禁把任务文本打进聊天输入框
                    String ownPkg = appCtx.getPackageName();
                    String curPkgSelf = svc.getCurrentPackageName();
                    if (ownPkg.equals(curPkgSelf)) return false;
                    JSONObject screen = consumeSpecScreen(specFuture);
                    if (screen == null) screen = svc.captureScreenState(false);
                    JSONArray nodes = screen.optJSONArray("nodes");
                    JSONObject editNode = findFirstEditableNode(nodes);
                    if (editNode != null) {
                        String val = payloadTxt.trim();
                        showOverlay((isSearch ? "秒搜" : "输入") + "「" + val + "」", "20ms 直达输入", "running");
                        boolean ok = svc.typeText(val, (float) editNode.optDouble("x", 0), (float) editNode.optDouble("y", 0), isSearch);
                        finishLocalShortcut(svc, g, (isSearch ? "搜索「" : "输入「") + val + "」", ok, myGen, screen.optString("packageName", ""));
                        return true;
                    }
                    // No editable box currently visible -> fall through to DeepSeek so it taps search icon first!
                    return false;
                }
            }
            // Direct tap by visible button text (20ms, reusing speculative UI tree!)
            if (action == null) {
                Matcher tm = TAP_ONLY_RE.matcher(g);
                if (tm.matches()) {
                    String rawTarget = tm.group(1);
                    if (rawTarget != null && !rawTarget.matches(".*(然后|并|输入|搜|发).*")) {
                        String q = rawTarget.replaceAll("(?:按钮|图标|选项|菜单)$", "");
                        JSONObject screen = consumeSpecScreen(specFuture);
                        if (screen == null) screen = svc.captureScreenState(false);
                        JSONArray nodes = screen.optJSONArray("nodes");
                        JSONObject hit = findNodeByText(nodes, q);
                        if (hit != null) {
                            String hitLabel = hit.optString("t", q);
                            showOverlay("秒点「" + hitLabel + "」", "20ms 本地控件直击", "running");
                            boolean ok = svc.tap((float) hit.optDouble("x", 0), (float) hit.optDouble("y", 0), 55L);
                            finishLocalShortcut(svc, g, "点击「" + hitLabel + "」", ok, myGen, screen.optString("packageName", ""));
                            return true;
                        }
                    }
                }
            }
        }

        if (action == null) return false;
        showOverlay("正在" + label + "…", "0ms 直达指令", "running");
        JSONObject dummy = new JSONObject();
        try { if (app != null) dummy.put("app", app); } catch (Throwable ignored) {}
        int[] realSz = svc.getRealScreenSize();
        int sw = realSz[0];
        int sh = realSz[1];
        boolean ok = performNativeAction(svc, action, dummy, 0f, 0f, sw, sh);
        if ("launch".equals(action) && !ok) {
            // Not an installed App -> let DeepSeek tap the matching in-app item!
            return false;
        }
        finishLocalShortcut(svc, g, label, ok, myGen, "");
        return true;
    }

    private void finishLocalShortcut(
            PhoneAgentAccessibilityService svc, String g, String label, boolean ok, int myGen, String pkg) {
        trace("⚡ 快控：" + label + (ok ? " ✓" : " ✗"));
        runningTask.set(false);
        recordRecentTurn(g, "已" + label, pkg);
        if (ok) svc.hapticTick(true);
        if (oneShot) {
            fireGoalResult((ok ? "已" : "未生效：") + label, ok);
            return;
        }
        fireVoiceTurn(g, (ok ? "已" : "未生效：") + label, ok);
        svc.hideOverlay();
        svc.hideMiniDot();
        if (wakeWordEnabled) {
            stopSession("task_done");
            sleepQuiet(260);
            startWakeStandby();
        } else {
            stopSession("task_done");
        }
    }

    /** Bing web search for the planner: returns compact top results (title + snippet). */
    private String searchWeb(String query) {
        HttpURLConnection conn = null;
        try {
            String q = java.net.URLEncoder.encode(query, "UTF-8");
            conn = (HttpURLConnection) new URL("https://www.bing.com/search?q=" + q + "&mkt=zh-CN&count=8").openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(5000);
            conn.setReadTimeout(10000);
            conn.setRequestProperty("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36");
            conn.setRequestProperty("Accept-Language", "zh-CN,zh;q=0.9");
            int code = conn.getResponseCode();
            InputStream is = code >= 200 && code < 400 ? conn.getInputStream() : conn.getErrorStream();
            String html = readStream(is);
            if (html.isEmpty()) return "(搜索无结果)";
            StringBuilder sb = new StringBuilder();
            java.util.regex.Matcher m = java.util.regex.Pattern
                    .compile("<li class=\"b_algo\".*?</li>", java.util.regex.Pattern.DOTALL)
                    .matcher(html);
            int n = 0;
            while (m.find() && n < 6) {
                String block = m.group();
                String title = stripTags(firstMatch(block, "<h2[^>]*>(.*?)</h2>"));
                String snippet = stripTags(firstMatch(block, "<p[^>]*>(.*?)</p>"));
                if (title.isEmpty() && snippet.isEmpty()) continue;
                n++;
                    sb.append(n).append(". ").append(title);
                    if (!snippet.isEmpty()) sb.append("：").append(snippet.length() > 220 ? snippet.substring(0, 220) : snippet);
                sb.append('\n');
            }
            if (sb.length() == 0) return "(搜索页解析不到结果，可能被反爬)";
            String result = sb.toString().trim();
            // 电影/排片类查询总是补豆瓣「正在上映」结构化清单（权威、可直连、易解析）。
            if (query.matches(".*(电影|影院|排片|上映|热映|影片|票房).*")) {
                String douban = fetchDoubanNowplaying(extractCitySlug(query));
                if (!douban.isEmpty()) {
                    result = result + "\n【豆瓣正在上映清单】\n" + douban;
                }
            }
            return result;
        } catch (Throwable t) {
            return "(搜索失败：" + (t.getMessage() == null ? "网络异常" : t.getMessage()) + ")";
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static String extractCitySlug(String query) {
        String[][] cities = {
            {"深圳","shenzhen"},{"北京","beijing"},{"上海","shanghai"},{"广州","guangzhou"},
            {"杭州","hangzhou"},{"成都","chengdu"},{"武汉","wuhan"},{"南京","nanjing"},
            {"西安","xian"},{"重庆","chongqing"},{"天津","tianjin"},{"长沙","changsha"}
        };
        for (String[] c : cities) {
            if (query.contains(c[0])) return c[1];
        }
        return "guangzhou"; // 未指明城市时默认广州（铁律8约定）
    }

    /** Douban now-playing list for a city: title | score | release year | region. */
    private String fetchDoubanNowplaying(String citySlug) {
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL("https://movie.douban.com/cinema/nowplaying/" + citySlug + "/").openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(5000);
            conn.setReadTimeout(10000);
            conn.setRequestProperty("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/124.0");
            conn.setRequestProperty("Accept-Language", "zh-CN,zh;q=0.9");
            int code = conn.getResponseCode();
            InputStream is = code >= 200 && code < 400 ? conn.getInputStream() : conn.getErrorStream();
            String html = readStream(is);
            if (html.isEmpty()) return "";
            java.util.List<String> titles = new java.util.ArrayList<>();
            java.util.List<String> scores = new java.util.ArrayList<>();
            java.util.List<String> releases = new java.util.ArrayList<>();
            java.util.List<String> regions = new java.util.ArrayList<>();
            java.util.regex.Matcher mt = java.util.regex.Pattern.compile("data-title=\"([^\"]+)\"").matcher(html);
            java.util.regex.Matcher ms = java.util.regex.Pattern.compile("data-score=\"([^\"]*)\"").matcher(html);
            java.util.regex.Matcher mr = java.util.regex.Pattern.compile("data-release=\"([^\"]*)\"").matcher(html);
            java.util.regex.Matcher mg = java.util.regex.Pattern.compile("data-region=\"([^\"]*)\"").matcher(html);
            while (mt.find()) { titles.add(mt.group(1)); scores.add(ms.find() ? ms.group(1) : ""); releases.add(mr.find() ? mr.group(1) : ""); regions.add(mg.find() ? mg.group(1) : ""); }
            StringBuilder sb = new StringBuilder();
            int n = Math.min(12, titles.size());
            for (int i = 0; i < n; i++) {
                String score = scores.get(i);
                sb.append(i + 1).append(". ").append(titles.get(i))
                  .append("｜评分").append(score.isEmpty() || "0".equals(score) ? "暂无" : score)
                  .append("｜").append(regions.get(i)).append("｜上映").append(releases.get(i)).append('\n');
            }
            return sb.toString().trim();
        } catch (Throwable t) {
            return "";
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static String firstMatch(String text, String regex) {
        java.util.regex.Matcher m = java.util.regex.Pattern.compile(regex, java.util.regex.Pattern.DOTALL).matcher(text);
        return m.find() ? m.group(1) : "";
    }

    private static String stripTags(String html) {
        if (html == null) return "";
        return html.replaceAll("<[^>]+>", "").replaceAll("\\s+", " ").trim();
    }

    /** Agent-driven deliverable: build a real xlsx/docx/txt/csv file, save a public copy and pop the share sheet. */
    private boolean performMakeDoc(JSONObject act) {
        try {
            String docType = act.optString("docType", "xlsx").trim().toLowerCase(Locale.ROOT);
            String title = act.optString("title", "").trim();
            String content = act.optString("content", "");
            if (content.trim().isEmpty()) return false;
            long now = System.currentTimeMillis();
            String stamp = new java.text.SimpleDateFormat("yyyyMMdd-HHmm", Locale.ROOT).format(new java.util.Date(now));
            String stem = (title.isEmpty() ? "汇总" : title).replaceAll("[\\\\/:*?\"<>|]", "_");
            stem = stem.substring(0, Math.min(40, stem.length()));
            String displayName = stem + "-" + stamp;

            File file;
            if ("xlsx".equals(docType)) {
                file = SimpleDocWriter.buildXlsx(appCtx, title.isEmpty() ? stem : title, content, displayName);
            } else if ("docx".equals(docType)) {
                file = DocStudioPlugin.buildDocxFromText(appCtx, title, content, displayName);
            } else if ("md".equals(docType)) {
                file = SimpleDocWriter.buildText(appCtx, content, displayName + ".md");
            } else if ("csv".equals(docType)) {
                file = SimpleDocWriter.buildText(appCtx, content, displayName + ".csv");
            } else if ("txt".equals(docType)) {
                file = SimpleDocWriter.buildText(appCtx, content, displayName + ".txt");
            } else if ("html".equals(docType) || "htm".equals(docType)) {
                file = SimpleDocWriter.buildText(appCtx, content, displayName + ".html");
            } else if ("svg".equals(docType)) {
                file = SimpleDocWriter.buildText(appCtx, content, displayName + ".svg");
            } else if ("json".equals(docType)) {
                file = SimpleDocWriter.buildText(appCtx, content, displayName + ".json");
            } else {
                return false;
            }
            SimpleDocWriter.saveToDownloads(appCtx, file, SimpleDocWriter.mimeFor(file.getName()));
            String fileName = file.getName();
            appCtx.getMainExecutor().execute(() ->
                    SimpleDocWriter.shareFile(appCtx, file, SimpleDocWriter.mimeFor(fileName), title));
            trace("📄 生成文档：" + fileName);
            return true;
        } catch (Throwable t) {
            trace("⚠ 文档生成失败: " + (t.getMessage() == null ? "未知异常" : t.getMessage()));
            return false;
        }
    }

    /** 控机执行中创建定时任务（级联）：到点由 AlarmManager 拉起执行或发提醒。 */
    private boolean performScheduleTask(JSONObject act) {
        try {
            String goal = act.optString("text", "").trim();
            String type = act.optString("type", "agent").trim().toLowerCase(Locale.ROOT);
            if (!"notify".equals(type)) type = "agent";
            if (goal.isEmpty()) return false;
            String repeat = act.optString("repeat", "once").trim().toLowerCase(Locale.ROOT);
            if (!"daily".equals(repeat)) repeat = "once";
            String timeStr = act.optString("time", "").trim();
            int delayMin = act.optInt("delayMinutes", -1);
            long triggerAt = 0L;
            if (!timeStr.isEmpty()) {
                try {
                    if (timeStr.matches("^\\d{4}-\\d{1,2}-\\d{1,2}[ T]\\d{1,2}:\\d{2}.*$")) {
                        String norm = timeStr.replace('T', ' ').substring(0, Math.min(16, timeStr.length()));
                        java.util.Date parsed = new java.text.SimpleDateFormat("yyyy-M-d H:mm", Locale.ROOT).parse(norm);
                        if (parsed != null) triggerAt = parsed.getTime();
                    } else if (timeStr.matches("^\\d{1,2}:\\d{2}(:\\d{2})?$")) {
                        String[] parts = timeStr.split(":");
                        int h = Integer.parseInt(parts[0]);
                        int m = Integer.parseInt(parts[1]);
                        java.util.Calendar cal = java.util.Calendar.getInstance();
                        cal.set(java.util.Calendar.HOUR_OF_DAY, Math.max(0, Math.min(23, h)));
                        cal.set(java.util.Calendar.MINUTE, Math.max(0, Math.min(59, m)));
                        cal.set(java.util.Calendar.SECOND, 0);
                        cal.set(java.util.Calendar.MILLISECOND, 0);
                        if (cal.getTimeInMillis() <= System.currentTimeMillis() + 15000L) {
                            cal.add(java.util.Calendar.DAY_OF_MONTH, 1);
                        }
                        triggerAt = cal.getTimeInMillis();
                    }
                } catch (Throwable ignored) {}
            }
            if (triggerAt <= 0L) {
                if (delayMin > 0) {
                    triggerAt = System.currentTimeMillis() + delayMin * 60L * 1000L;
                } else {
                    triggerAt = System.currentTimeMillis() + 5L * 60L * 1000L;
                }
            }
            JSONObject task = ScheduledTaskStore.add(appCtx, goal, type, triggerAt, repeat, "agent");
            java.text.SimpleDateFormat fmt = new java.text.SimpleDateFormat("MM-dd HH:mm", Locale.ROOT);
            String at = fmt.format(new java.util.Date(task.optLong("triggerAt")));
            trace("⏰ 定时任务已设：" + at + ("daily".equals(repeat) ? " 每天 " : " ") + type + " " + goal);
            return true;
        } catch (Throwable t) {
            trace("⚠ 定时任务创建失败：" + (t.getMessage() == null ? "" : t.getMessage()));
            return false;
        }
    }

    /** Open a generated/downloaded file with a viewer app (WPS etc.). Matches by name fragment. */
    private boolean performOpenFile(JSONObject act) {
        try {
            String name = act.optString("text", act.optString("app", "")).trim();
            if (name.isEmpty()) return false;
            // 去掉路径前缀，取文件名做模糊匹配
            String fragment = name.replace('\\', '/');
            int slash = fragment.lastIndexOf('/');
            if (slash >= 0) fragment = fragment.substring(slash + 1);
            File hit = null;
            File dir = new File(appCtx.getCacheDir(), "agent-docs");
            File[] files = dir.isDirectory() ? dir.listFiles() : null;
            if (files != null) {
                for (File f : files) {
                    if (f.getName().contains(fragment)) {
                        if (hit == null || f.lastModified() > hit.lastModified()) hit = f;
                    }
                }
            }
            if (hit == null) {
                // 缓存没有 → 查公共 Downloads/口袋妖怪
                android.database.Cursor c = appCtx.getContentResolver().query(
                        MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                        new String[]{MediaStore.MediaColumns._ID, MediaStore.MediaColumns.DISPLAY_NAME},
                        MediaStore.MediaColumns.DISPLAY_NAME + " LIKE ?",
                        new String[]{"%" + fragment + "%"},
                        MediaStore.MediaColumns.DATE_MODIFIED + " DESC");
                if (c == null || !c.moveToFirst()) {
                    if (c != null) c.close();
                    trace("⚠ 未找到文件：" + fragment);
                    return false;
                }
                String dn = c.getString(1);
                c.close();
                File dl = new File(android.os.Environment.getExternalStorageDirectory(),
                        Environment.DIRECTORY_DOWNLOADS + "/口袋妖怪/" + dn);
                if (dl.isFile()) {
                    return launchFileViewer(dl, dn);
                }
                trace("⚠ 未找到文件：" + fragment);
                return false;
            }
            // 缓存命中（make_doc 生成的原件）→ 直接打开（launchFileViewer 内部会注册 MediaStore）
            return launchFileViewer(hit, hit.getName());
        } catch (Throwable t) {
            trace("⚠ 打开文件失败: " + (t.getMessage() == null ? "未知异常" : t.getMessage()));
            return false;
        }
    }

    private boolean launchFileViewer(File file, String displayName) {
        String mime = SimpleDocWriter.mimeFor(displayName);
        // 确保 MediaStore Downloads 注册（物理文件 + 记录），WPS 读 MediaStore URI 无需 SAF onboarding。
        Uri msUri = SimpleDocWriter.saveToDownloads(appCtx, file, mime);
        // ① WPS（用户指定）：grant 读权限直开
        try {
            if (msUri != null) {
                Intent wps = new Intent(Intent.ACTION_VIEW);
                wps.setDataAndType(msUri, mime);
                wps.setPackage("cn.wps.moffice_eng");
                wps.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                appCtx.startActivity(wps);
                trace("📂 已用 WPS 打开：" + displayName);
                return true;
            }
            trace("ℹ MediaStore 注册失败，改用系统选择器");
        } catch (Throwable wpsFail) {
            trace("ℹ WPS 打开失败，改用系统选择器");
        }
        // ② 系统选择器（FileProvider URI）
        try {
            Uri uri = androidx.core.content.FileProvider.getUriForFile(appCtx,
                    appCtx.getPackageName() + ".fileprovider", file);
            Intent view = new Intent(Intent.ACTION_VIEW);
            view.setDataAndType(uri, mime);
            view.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            Intent chooser = Intent.createChooser(view, "选择应用打开文件");
            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            appCtx.startActivity(chooser);
            return true;
        } catch (Throwable t) {
            trace("⚠ 打开失败：" + (t.getMessage() == null ? "" : t.getMessage()));
            return false;
        }
    }


    private boolean performNativeAction(
            PhoneAgentAccessibilityService svc, String action, JSONObject act,
            float x, float y, int sw, int sh) {
        if ("make_doc".equals(action)) {
            return performMakeDoc(act);
        }
        if ("open_file".equals(action)) {
            return performOpenFile(act);
        }
        if ("schedule_task".equals(action)) {
            return performScheduleTask(act);
        }
        switch (action) {
            case "tap":
                if (x <= 0f && y <= 0f) return false;
                return svc.tap(x, y, 55L);
            case "double_tap":
                return svc.doubleTap(x > 0 ? x : sw * 0.5f, y > 0 ? y : sh * 0.5f);
            case "long_press":
                if (x <= 0f && y <= 0f) return false;
                return svc.tap(x, y, Math.max(500L, act.optLong("durationMs", 700L)));
            case "swipe": {
                double rx1 = act.optDouble("x1", 500), ry1 = act.optDouble("y1", 720);
                double rx2 = act.optDouble("x2", 500), ry2 = act.optDouble("y2", 280);
                float fx1 = (rx1 <= 1000 && ry1 <= 1000) ? (float) (rx1 / 1000.0 * sw) : (float) rx1;
                float fy1 = (rx1 <= 1000 && ry1 <= 1000) ? (float) (ry1 / 1000.0 * sh) : (float) ry1;
                float fx2 = (rx2 <= 1000 && ry2 <= 1000) ? (float) (rx2 / 1000.0 * sw) : (float) rx2;
                float fy2 = (rx2 <= 1000 && ry2 <= 1000) ? (float) (ry2 / 1000.0 * sh) : (float) ry2;
                return svc.swipe(fx1, fy1, fx2, fy2, Math.max(120L, act.optLong("durationMs", 180L)));
            }
            case "scroll_down":
                return svc.swipe(sw * 0.5f, sh * 0.72f, sw * 0.5f, sh * 0.28f, 170L);
            case "scroll_up":
                return svc.swipe(sw * 0.5f, sh * 0.30f, sw * 0.5f, sh * 0.75f, 170L);
            case "swipe_left":
                return svc.swipe(sw * 0.82f, sh * 0.5f, sw * 0.18f, sh * 0.5f, 170L);
            case "swipe_right":
                return svc.swipe(sw * 0.18f, sh * 0.5f, sw * 0.82f, sh * 0.5f, 170L);
            case "scroll_bottom": {
                boolean ok1 = svc.swipe(sw * 0.5f, sh * 0.80f, sw * 0.5f, sh * 0.18f, 150L);
                sleepQuiet(110);
                boolean ok2 = svc.swipe(sw * 0.5f, sh * 0.80f, sw * 0.5f, sh * 0.18f, 150L);
                return ok1 || ok2;
            }
            case "scroll_top": {
                boolean ok1 = svc.swipe(sw * 0.5f, sh * 0.22f, sw * 0.5f, sh * 0.84f, 150L);
                sleepQuiet(110);
                boolean ok2 = svc.swipe(sw * 0.5f, sh * 0.22f, sw * 0.5f, sh * 0.84f, 150L);
                return ok1 || ok2;
            }
            case "type": {
                boolean typed = svc.typeText(act.optString("text", ""), x, y, act.optBoolean("submit", false));
                String dbg = svc.getLastTypeDebug();
                if (!dbg.isEmpty()) trace("⌨ 输入状态：" + dbg + (typed ? " ✓" : " ✗"));
                return typed;
            }
            case "back":
            case "home":
            case "recents":
            case "notifications":
            case "lock_screen":
            case "screenshot":
                return svc.performSystemAction(action);
            case "volume_up":
            case "volume_down":
            case "volume_mute": {
                AudioManager am = (AudioManager) appCtx.getSystemService(Context.AUDIO_SERVICE);
                if (am != null) {
                    int dir = "volume_up".equals(action) ? AudioManager.ADJUST_RAISE
                            : ("volume_down".equals(action) ? AudioManager.ADJUST_LOWER : AudioManager.ADJUST_MUTE);
                    am.adjustStreamVolume(AudioManager.STREAM_MUSIC, dir, AudioManager.FLAG_SHOW_UI);
                    return true;
                }
                return false;
            }
            case "launch":
                return !svc.launchAppByName(act.optString("app", "")).isEmpty();
            default:
                return false;
        }
    }

    private interface ThoughtCallback {
        void onThought(String liveThought);
    }

    private JSONObject askNextPlanNative(
            String goal, JSONObject screen, JSONArray nodes, List<String> history,
            boolean userConfirmedSensitive, String stuckHint, ThoughtCallback thoughtCb) {
        int sw = screen.optInt("screenWidth", 1080);
        int sh = screen.optInt("screenHeight", 2400);
        String pkg = screen.optString("packageName", "未知");
        String b64 = screen.optString("screenshotBase64", "");
        boolean attachImg = !b64.isEmpty() && (countInteractive(nodes) < 5 || !stuckHint.isEmpty());
        boolean useReasoningStream = !stuckHint.isEmpty();

        String sysPrompt = "你是极速精准的安卓手机控机智能体，所有坐标采用0~1000归一化网格(左上0,0 右下1000,1000)。仅输出单行JSON:\n"
                + "单步:{\"thought\":\"8字内\",\"action\":\"launch|tap|double_tap|type|scroll_down|scroll_up|swipe_left|swipe_right|back|home|wait|web_search|make_doc|open_file|schedule_task|wait_user|ask_confirm|reply|finish\",\"id\":0,\"x\":0,\"y\":0,\"text\":\"\",\"submit\":false,\"app\":\"\",\"reason\":\"\",\"summary\":\"\"}\n"
                + "多步连招(当本页多个连续控件都已明确可见时用,最多2~3步):{\"thought\":\"8字内\",\"steps\":[{...},{...}]}\n"
                + "联网搜索:{\"thought\":\"8字内\",\"action\":\"web_search\",\"text\":\"搜索关键词\",\"summary\":\"\"}——结果自动注入下一轮上下文\n"
                + "文档产出:{\"thought\":\"8字内\",\"action\":\"make_doc\",\"docType\":\"xlsx|docx|md|txt|csv\",\"title\":\"文档标题\",\"content\":\"文件内容\",\"summary\":\"一句话结果说明\"}\n"
                + "  make_doc规则:【仅限明确要文件】只有用户明确说出「生成文档/导出文件/做成表格/导出Excel/Word/MD/CSV文件」时才调用 make_doc！如果用户只是说「汇总给我/总结一下/看一下有哪些/告诉我」，绝不调用 make_doc，直接在 finish 的 summary 里分条写清汇总即可！未实际调用 make_doc 时，严禁在 summary 中谎称「已生成文档/已保存至下载目录」！\n"
                + "  【交付纪律】仅当用户明确要求产出文件时，才调用 make_doc 用手头已有信息生成初稿并交付（缺的字段留空或标注「待核实」）；docType=xlsx时content必须为标准CSV(第一行为表头,逗号分隔,字段含逗号用双引号包裹);docType=docx/md时content为清晰正文。\n"
                + "  【xlsx内容格式示例】content必须形如：\"电影名称,评分,上映日期\\n流浪地球2,8.3,2023-01-22\\n哪吒2,8.5,2025-01-29\"——每行一条数据，英文逗号分隔，\\n换行，严禁用竖线|或中文逗号；数据行必须来自已获取的搜索/豆瓣结果，逐条填入。\n"
                + "定时任务:{\"thought\":\"8字内\",\"action\":\"schedule_task\",\"text\":\"到点要执行的任务描述\",\"time\":\"HH:mm或yyyy-MM-dd HH:mm\",\"delayMinutes\":0,\"repeat\":\"once|daily\",\"type\":\"agent|notify\",\"summary\":\"已设置...\"}——用户说「每天上午9点/明天8点/N分钟后」做某事或提醒时使用：固定时刻填time(如\"09:00\"或\"2026-12-29 09:00\")，相对延后填delayMinutes；每天重复设repeat=\"daily\"否则\"once\"；type=agent表示到点执行手机任务，type=notify表示提醒通知；设置完成后输出finish。\n"
                + "打开文件:{\"thought\":\"8字内\",\"action\":\"open_file\",\"text\":\"文件名或 下载/口袋妖怪/xxx.xlsx\",\"summary\":\"\"}——用户要求打开/查看已生成的文件时使用；系统会用WPS等应用打开，随后输出finish。\n"
                + "等待用户:{\"thought\":\"8字内\",\"action\":\"wait_user\",\"summary\":\"\"}——遇到锁屏密码/账号登录/验证码等必须由用户本人操作的页面时使用，系统挂起等待用户完成后自动继续。\n"
                + "铁律:\n"
                + "1.控件格式[id]名称(类型@x,y);若附带截图,图上红色数字标号与控件列表id一一对应,看图找红色数字直接填id即可精准命中纯图标或同名按钮!\n"
                + "2.优先填id;无对应id时填归一化x,y(0~1000)。\n"
                + "3.【最高铁律-严禁敲软键盘】绝对禁止点击屏幕下方的26键/9键软键盘任何字母、拼音或数字按键！输入任何文字必须且只能用一条 type 动作（填输入框id、text与submit:true）直接整句写入并自动提交！\n"
                + "4.【微信/QQ发消息标准流程】①点击列表中的目标联系人(未看到则点顶部搜索→用type搜联系人名→点搜索结果中的联系人)；②进入聊天页后若看到「按住说话」可先点「切换到键盘」或直接用type(系统会自动切键盘并整句写入)；③用一条 type(text=\"要发的消息\",submit:true) 整句填入，若右侧出现绿色「发送」按钮直接点击发送并立刻输出finish，无需多余wait！\n"
                + "5.【多段任务铁律】用户指令含多个子任务（例如 搜索→查看详情→整理信息→make_doc导出文件）时，必须按顺序依次全部完成：每做完一段立刻继续下一段，中途绝不输出 finish/reply！仅当所有子任务全部做完、或某段确实无法继续时才输出 finish(填summary并说明做到哪一步)。单一简单小任务目标达成立刻输出finish绝不乱点。指令模糊/无关严禁猜危险按钮,必须输出reply反问(绝不要用ask_confirm反问)。\n"
                + "6.用户说「给某人发消息/发个XX」未指定应用时默认直接打开微信(com.tencent.mm)发消息;仅在真正支付/转账/删除/退出账号前用ask_confirm,普通聊天发消息直接执行不弹窗。\n"
                + "7.【实时信息获取路线-按序尝试】需要实时数据（电影排片/票价/新闻/天气/价格等）时：①优先打开手机上已装的对应App（美团/猫眼/大众点评等）；launch 返回未生效=未安装，立即换路线绝不重试同一包名！②App 没有 → launch 打开浏览器 → type 输入搜索词（如「广州 猫眼 电影排片 票价」）→ 点击进入权威来源详情页 → 用 scroll_down 翻页读屏收集数据；③web_search 可先用于快速了解概况。拿到屏幕或搜索数据后必须 make_doc 整理交付，绝不允许空手 finish；数据不全标「待核实」。\n"
                + "8.【搜索不足继续搜】web_search 结果不够具体时，换更精准的关键词再搜（同一任务最多搜3次）；涉及城市/位置且用户未说明时，默认使用广州查询一次，并把结果整理交付；禁止因缺位置信息而直接 finish 空手收工，若确需用户补充则用 reply 提问（如「请告诉我你在哪个城市」）。\n"
                + "9.【授权与登录】系统权限弹窗（通知/存储/定位申请）直接点击「允许/仅这一次/始终允许」继续任务，不要终止！用户首次使用某App的引导页/广告弹窗，点「跳过/以后再说/×」关闭；锁屏/密码/账号登录/验证码页面输出 wait_user 等待用户操作，完成后自动继续，严禁乱点密码键盘！\n"
                + "10.【浏览与找商品克制铁律】用户说「帮我找一台/找一个/找成色新的XX」时，搜出列表后最多浏览1~2屏、挑出最符合条件的1个目标点进详情页，确认信息后立刻输出 finish(summary写清名称/价格/成色亮点)！严禁在列表里反复上下滑动超过3次，严禁不停点开十几个商品不收工！\n"
                + "11.【查消息/短信精准筛选与对话汇总】用户问「今天有哪些短信/消息/通知」时，必须严格核对时间标签：只统计今天（刚刚/X分钟前/今天/上午XX:XX/下午XX:XX）的条目，明确标「昨天/前天/X月X日」的绝不算作今天；草稿需标注为草稿或不计入收到的短信；直接在 finish 的 summary 中用清晰分条格式（支持换行与加粗）把结果写全，系统会自动返回应用展示在对话里！\n";

        StringBuilder userSb = new StringBuilder();
        String nowTimeStr = new java.text.SimpleDateFormat("yyyy-MM-dd HH:mm", Locale.ROOT).format(new java.util.Date());
        userSb.append("当前时间：").append(nowTimeStr).append("\n");
        userSb.append("目标：").append(goal).append("\n\n");
        // 聊天发起的 one-shot 任务相互独立：不携带语音连续对话的历史（避免上轮失败经验污染新任务）。
        if (!oneShot) {
            String recentCtx = formatRecentTurns();
            if (!recentCtx.isEmpty()) {
                userSb.append("最近对话：\n").append(recentCtx).append("\n\n");
            }
        }
        userSb.append("当前应用：").append(pkg).append("\n\n");
        if (userConfirmedSensitive) {
            userSb.append("重要：用户已确认同意，禁止再 ask_confirm，请直接输出 tap/type！\n\n");
        }
        if (!stuckHint.isEmpty()) {
            userSb.append("注意：").append(stuckHint).append("\n\n");
        }
        if (!history.isEmpty()) {
            userSb.append("已执行（共").append(history.size()).append("步）：\n");
            int start = Math.max(0, history.size() - 16);
            for (int i = start; i < history.size(); i++) userSb.append(history.get(i)).append('\n');
            userSb.append('\n');
        }
        userSb.append("屏幕控件(0~1000坐标，优先用id)：\n");
        String tree = formatSpatialNodes(nodes, sw, sh);
        userSb.append(tree.isEmpty() ? "(无障碍树为空，请按截图红色标号或0~1000坐标操作)" : tree);
        userSb.append("\n\n输出单行 JSON：");

        // No planner available at all (no chat override, no built-in keys): fail fast with clear guidance.
        if (ovUrl.isEmpty() && DS_KEY.isEmpty() && FALLBACK_KEY.isEmpty()) {
            throw new RuntimeException("手机助手还没有可用的大模型：请在「流式对话」右上角⚙配置接口和模型后再试（打开App等简单指令不受影响）");
        }

        // 1. Primary: Ultra-fast built-in DeepSeek-V4.1-Flash (~0.6s text / ~1.2s vision) — tried FIRST so
        //    phone control never stalls 40s waiting on a slow reasoning chat relay model!
        if (!DS_KEY.isEmpty()) {
            try {
                JSONObject payload = new JSONObject();
                payload.put("model", DS_MODEL);
                payload.put("temperature", 0.1);
                payload.put("response_format", new JSONObject().put("type", "json_object"));
                payload.put("messages", buildMessages(sysPrompt, userSb.toString(), attachImg ? b64 : ""));

                if (useReasoningStream) {
                    payload.put("max_tokens", 1600);
                    payload.put("reasoning_effort", "minimal");
                    payload.put("stream", true);
                    JSONObject act = postDeepSeekSseStream(DS_URL, DS_KEY, payload.toString(), 4500, 9500, thoughtCb);
                    if (act != null) return act;
                } else {
                    payload.put("max_tokens", 1600);
                    payload.put("thinking", new JSONObject().put("type", "disabled"));
                    String body = postJson(DS_URL, DS_KEY, payload.toString(), 4500, 8500);
                    JSONObject act = parseLlmPlan(body);
                    if (act != null) return act;
                }
            } catch (Throwable ignored) {}
        }

        // 2. Fallback A: Chat station planner override (used when built-in DS_KEY is absent or failed)
        if (!ovUrl.isEmpty() && !ovKey.isEmpty() && !ovModel.isEmpty()) {
            try {
                JSONObject payload = new JSONObject();
                payload.put("model", ovModel);
                payload.put("max_tokens", 1600);
                if (ovModel.matches("(?i).*(gpt-5|gpt-6|o1|o3|o4|reasoner|r1).*")) {
                    payload.put("reasoning_effort", "low");
                }
                payload.put("messages", buildMessages(sysPrompt, userSb.toString(), (ovVision && attachImg) ? b64 : ""));
                String body = postJson(ovUrl, ovKey, payload.toString(), 4500, 12000);
                JSONObject act = parseLlmPlan(body);
                if (act != null) return act;
            } catch (Throwable ignored) {}
        }

        // 3. Fallback B: Built-in relay
        if (!FALLBACK_KEY.isEmpty()) {
            try {
                JSONObject payload = new JSONObject();
                payload.put("model", FALLBACK_MODEL);
                payload.put("temperature", 0.1);
                payload.put("max_tokens", 1600);
                payload.put("reasoning_effort", "low");
                payload.put("messages", buildMessages(sysPrompt, userSb.toString(), attachImg ? b64 : ""));

                String body = postJson(FALLBACK_URL, FALLBACK_KEY, payload.toString(), 4500, 9500);
                JSONObject act = parseLlmPlan(body);
                if (act != null) return act;
            } catch (Throwable ignored) {}
        }

        boolean hasAnyKey = !ovKey.isEmpty() || !DS_KEY.isEmpty() || !FALLBACK_KEY.isEmpty();
        throw new RuntimeException(hasAnyKey
                ? "思考超时，请再说一次"
                : "手机助手还没有可用的大模型：请在「流式对话」右上角⚙配置接口和模型后再试（打开App等简单指令不受影响）");
    }

    private JSONArray buildMessages(String sys, String userText, String imgB64) throws Exception {
        JSONArray msgs = new JSONArray();
        msgs.put(new JSONObject().put("role", "system").put("content", sys));
        JSONObject u = new JSONObject().put("role", "user");
        if (imgB64 == null || imgB64.isEmpty()) {
            u.put("content", userText);
        } else {
            JSONArray parts = new JSONArray();
            parts.put(new JSONObject().put("type", "text").put("text", userText));
            parts.put(new JSONObject().put("type", "image_url")
                    .put("image_url", new JSONObject().put("url", "data:image/jpeg;base64," + imgB64)));
            u.put("content", parts);
        }
        msgs.put(u);
        return msgs;
    }

    private String postJson(String urlStr, String apiKey, String jsonBody, int connectMs, int readMs) throws Exception {
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(urlStr).openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(connectMs);
            conn.setReadTimeout(readMs);
            conn.setDoOutput(true);
            conn.setRequestProperty("Connection", "keep-alive");
            conn.setRequestProperty("Content-Type", "application/json");
            conn.setRequestProperty("Authorization", "Bearer " + apiKey);
            byte[] bytes = jsonBody.getBytes(StandardCharsets.UTF_8);
            conn.setFixedLengthStreamingMode(bytes.length);
            try (OutputStream os = conn.getOutputStream()) {
                os.write(bytes);
            }
            int code = conn.getResponseCode();
            InputStream is = code >= 200 && code < 300 ? conn.getInputStream() : conn.getErrorStream();
            String resp = readStream(is);
            if (code < 200 || code >= 300) {
                throw new RuntimeException("HTTP " + code);
            }
            // Do NOT call conn.disconnect() on healthy 2xx so Android ConnectionPool reuses the warm TLS socket!
            return resp;
        } catch (Exception e) {
            if (conn != null) conn.disconnect();
            throw e;
        }
    }

    private JSONObject postDeepSeekSseStream(
            String urlStr, String apiKey, String jsonBody, int connectMs, int readMs, ThoughtCallback cb) throws Exception {
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(urlStr).openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(connectMs);
            conn.setReadTimeout(readMs);
            conn.setDoOutput(true);
            conn.setRequestProperty("Connection", "keep-alive");
            conn.setRequestProperty("Content-Type", "application/json");
            conn.setRequestProperty("Accept", "text/event-stream");
            conn.setRequestProperty("Authorization", "Bearer " + apiKey);
            byte[] bytes = jsonBody.getBytes(StandardCharsets.UTF_8);
            conn.setFixedLengthStreamingMode(bytes.length);
            try (OutputStream os = conn.getOutputStream()) {
                os.write(bytes);
            }
            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) {
                readStream(conn.getErrorStream());
                throw new RuntimeException("HTTP " + code);
            }
            StringBuilder contentSb = new StringBuilder();
            StringBuilder reasonSb = new StringBuilder();
            long lastUiPushMs = 0L;
            try (BufferedReader br = new BufferedReader(new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8))) {
                String line;
                while ((line = br.readLine()) != null) {
                    if (!line.startsWith("data:")) continue;
                    String data = line.substring(5).trim();
                    if (data.isEmpty() || "[DONE]".equals(data)) break;
                    try {
                        JSONObject chunk = new JSONObject(data);
                        JSONArray choices = chunk.optJSONArray("choices");
                        if (choices == null || choices.length() == 0) continue;
                        JSONObject delta = choices.getJSONObject(0).optJSONObject("delta");
                        if (delta == null) continue;
                        String rc = delta.optString("reasoning_content", "");
                        if (!rc.isEmpty() && !"null".equals(rc)) {
                            reasonSb.append(rc);
                            long now = System.currentTimeMillis();
                            if (cb != null && now - lastUiPushMs >= 180L) {
                                lastUiPushMs = now;
                                String tail = reasonSb.toString().replace('\n', ' ').trim();
                                if (tail.length() > 36) tail = "…" + tail.substring(tail.length() - 36);
                                cb.onThought(tail);
                            }
                        }
                        String ct = delta.optString("content", "");
                        if (!ct.isEmpty() && !"null".equals(ct)) {
                            contentSb.append(ct);
                        }
                    } catch (Throwable ignored) {}
                }
            }
            String merged = contentSb.toString().trim();
            if (merged.isEmpty()) merged = reasonSb.toString().trim();
            return extractPlanObject(merged);
        } catch (Exception e) {
            if (conn != null) conn.disconnect();
            throw e;
        }
    }

    /**
     * Primary: Flagship Qwen/Qwen3-ASR-1.7B (~370ms, per-second billing).
     * Auto-Fallback: Free FunAudioLLM/SenseVoiceSmall if balance runs out (HTTP 402) or error.
     */
    private String transcribeWavSmart(byte[] wavBytes) throws Exception {
        long now = System.currentTimeMillis();
        if (now >= qwenSttDisabledUntilMs) {
            try {
                String txt = transcribeWavWithModel(wavBytes, STT_PRIMARY_MODEL, 7000);
                lastSttTag = "Qwen3";
                return txt;
            } catch (Throwable primaryErr) {
                String msg = primaryErr.getMessage() == null ? "" : primaryErr.getMessage();
                if (msg.contains("402") || msg.contains("403")) {
                    qwenSttDisabledUntilMs = System.currentTimeMillis() + 600_000L;
                    trace("💡 已自动切换备用听写通道");
                }
            }
        }
        lastSttTag = "SV";
        return transcribeWavWithModel(wavBytes, STT_FALLBACK_MODEL, 10000);
    }

    private String transcribeWavWithModel(byte[] wavBytes, String modelName, int readMs) throws Exception {
        String boundary = "----PocketStt" + System.currentTimeMillis();
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(STT_URL).openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(4500);
            conn.setReadTimeout(readMs);
            conn.setDoOutput(true);
            conn.setRequestProperty("Connection", "keep-alive");
            conn.setRequestProperty("Authorization", "Bearer " + STT_KEY);
            conn.setRequestProperty("Content-Type", "multipart/form-data; boundary=" + boundary);

            ByteArrayOutputStream baos = new ByteArrayOutputStream(wavBytes.length + 512);
            baos.write(("--" + boundary + "\r\n").getBytes(StandardCharsets.UTF_8));
            baos.write("Content-Disposition: form-data; name=\"model\"\r\n\r\n".getBytes(StandardCharsets.UTF_8));
            baos.write((modelName + "\r\n").getBytes(StandardCharsets.UTF_8));
            baos.write(("--" + boundary + "\r\n").getBytes(StandardCharsets.UTF_8));
            baos.write("Content-Disposition: form-data; name=\"file\"; filename=\"speech.wav\"\r\n".getBytes(StandardCharsets.UTF_8));
            baos.write("Content-Type: audio/wav\r\n\r\n".getBytes(StandardCharsets.UTF_8));
            baos.write(wavBytes);
            baos.write(("\r\n--" + boundary + "--\r\n").getBytes(StandardCharsets.UTF_8));

            byte[] body = baos.toByteArray();
            conn.setFixedLengthStreamingMode(body.length);
            try (OutputStream os = conn.getOutputStream()) {
                os.write(body);
            }
            int code = conn.getResponseCode();
            InputStream is = code >= 200 && code < 300 ? conn.getInputStream() : conn.getErrorStream();
            String resp = readStream(is);
            if (code < 200 || code >= 300) {
                throw new RuntimeException("HTTP " + code);
            }
            JSONObject obj = new JSONObject(resp);
            String raw = obj.optString("text", obj.optString("result", ""));
            return raw.replaceAll("<\\|[^|>]+\\|>", "").replaceAll("\\s+", " ").trim();
        } catch (Exception e) {
            if (conn != null) conn.disconnect();
            throw e;
        }
    }

    private static JSONObject parseLlmPlan(String respBody) {
        try {
            JSONObject root = new JSONObject(respBody);
            JSONArray choices = root.optJSONArray("choices");
            if (choices == null || choices.length() == 0) return null;
            JSONObject msg = choices.getJSONObject(0).optJSONObject("message");
            if (msg == null) return null;
            String content = msg.optString("content", "").trim();
            if (content.isEmpty()) content = msg.optString("reasoning_content", "").trim();
            return extractPlanObject(content);
        } catch (Throwable ignored) {}
        return null;
    }

    private static JSONObject extractPlanObject(String content) {
        if (content == null || content.isEmpty()) return null;
        // Scan balanced {...} blocks from the end first so prose containing braces never breaks JSON parsing!
        int depth = 0;
        int end = -1;
        boolean inStr = false;
        boolean esc = false;
        List<int[]> spans = new ArrayList<>();
        int start = -1;
        for (int i = 0; i < content.length(); i++) {
            char ch = content.charAt(i);
            if (inStr) {
                if (esc) esc = false;
                else if (ch == '\\') esc = true;
                else if (ch == '"') inStr = false;
                continue;
            }
            if (ch == '"') {
                inStr = true;
            } else if (ch == '{') {
                if (depth == 0) start = i;
                depth++;
            } else if (ch == '}') {
                if (depth > 0) {
                    depth--;
                    if (depth == 0 && start >= 0) {
                        spans.add(new int[] { start, i });
                        start = -1;
                    }
                }
            }
        }
        for (int idx = spans.size() - 1; idx >= 0; idx--) {
            int[] sp = spans.get(idx);
            try {
                JSONObject obj = new JSONObject(content.substring(sp[0], sp[1] + 1));
                if (!obj.optString("action", "").isEmpty() || obj.optJSONArray("steps") != null) {
                    return obj;
                }
            } catch (Throwable ignored) {}
        }
        try {
            int first = content.indexOf('{');
            end = content.lastIndexOf('}');
            if (first >= 0 && end > first) {
                JSONObject obj = new JSONObject(content.substring(first, end + 1));
                if (!obj.optString("action", "").isEmpty() || obj.optJSONArray("steps") != null) {
                    return obj;
                }
            }
        } catch (Throwable ignored) {}
        return null;
    }

    private static String computeNodesFingerprint(JSONArray nodes) {
        if (nodes == null || nodes.length() == 0) return "empty";
        StringBuilder sb = new StringBuilder();
        int lim = Math.min(nodes.length(), 18);
        for (int i = 0; i < lim; i++) {
            JSONObject n = nodes.optJSONObject(i);
            if (n == null) continue;
            sb.append(n.optString("t", "")).append('@').append(n.optInt("y", 0) / 40).append(';');
        }
        return Integer.toHexString(sb.toString().hashCode());
    }

    private static String formatSpatialNodes(JSONArray nodes, int sw, int sh) {
        if (nodes == null || nodes.length() == 0) return "";
        int safeW = Math.max(1, sw);
        int safeH = Math.max(1, sh);
        Set<String> seen = new HashSet<>();
        List<String> priority = new ArrayList<>();
        List<String> inter = new ArrayList<>();
        List<String> passive = new ArrayList<>();
        for (int i = 0; i < nodes.length(); i++) {
            JSONObject n = nodes.optJSONObject(i);
            if (n == null) continue;
            int id = n.optInt("id", i + 1);
            String label = n.optString("t", "").trim();
            boolean isE = n.optInt("e", 0) == 1;
            boolean isC = n.optInt("c", 0) == 1;
            boolean isS = n.optInt("s", 0) == 1;
            if (label.isEmpty() && !isE) continue;
            int nx = Math.max(0, Math.min(1000, Math.round(n.optInt("x", 0) * 1000f / safeW)));
            int ny = Math.max(0, Math.min(1000, Math.round(n.optInt("y", 0) * 1000f / safeH)));
            String key = label + "|" + (nx / 40) + "|" + (ny / 20);
            if (!seen.add(key)) continue;
            String kind = isE ? "输入" : (isC ? "可点" : (isS ? "滚" : "文"));
            String line = "[" + id + "]" + (label.isEmpty() ? "输入框" : label) + "(" + kind + "@" + nx + "," + ny + ")";
            boolean isKeyAction = isE || label.equals("发送") || label.equals("搜索") || label.contains("切换到键盘") || label.contains("按住");
            if (isKeyAction) {
                priority.add(line);
            } else if (isC) {
                if (inter.size() < 60) inter.add(line);
            } else if (passive.size() < 18) {
                passive.add(line);
            }
        }
        StringBuilder sb = new StringBuilder();
        for (String s : priority) {
            if (sb.length() > 0) sb.append('\n');
            sb.append(s);
        }
        for (String s : inter) {
            if (sb.length() > 0) sb.append('\n');
            sb.append(s);
        }
        for (String s : passive) {
            if (sb.length() > 0) sb.append('\n');
            sb.append(s);
        }
        return sb.toString();
    }

    private static int countInteractive(JSONArray nodes) {
        if (nodes == null) return 0;
        int c = 0;
        for (int i = 0; i < nodes.length(); i++) {
            JSONObject n = nodes.optJSONObject(i);
            // Count labeled interactive nodes so icon-heavy screens still trigger SoM vision screenshot!
            if (n != null && (n.optInt("e", 0) == 1 || (n.optInt("c", 0) == 1 && n.optInt("ico", 0) == 0))) c++;
        }
        return c;
    }

    private static JSONObject findNodeById(JSONArray nodes, int id) {
        if (nodes == null) return null;
        for (int i = 0; i < nodes.length(); i++) {
            JSONObject n = nodes.optJSONObject(i);
            if (n != null && n.optInt("id", i + 1) == id) return n;
        }
        return null;
    }

    private static JSONObject findFirstEditableNode(JSONArray nodes) {
        if (nodes == null) return null;
        for (int i = 0; i < nodes.length(); i++) {
            JSONObject n = nodes.optJSONObject(i);
            if (n != null && n.optInt("e", 0) == 1) return n;
        }
        return null;
    }

    private static JSONObject findNodeByAnyKeyword(JSONArray nodes, String[] keywords) {
        if (nodes == null || keywords == null) return null;
        for (String kw : keywords) {
            JSONObject hit = findNodeByText(nodes, kw);
            if (hit != null) return hit;
        }
        return null;
    }

    private static JSONObject findNodeByText(JSONArray nodes, String rawQuery) {
        if (nodes == null || rawQuery == null) return null;
        String q = rawQuery.trim().toLowerCase(Locale.ROOT);
        if (q.isEmpty()) return null;
        JSONObject best = null;
        int bestScore = -1;
        for (int i = 0; i < nodes.length(); i++) {
            JSONObject n = nodes.optJSONObject(i);
            if (n == null || n.optInt("ico", 0) == 1) continue;
            String t = n.optString("t", "").trim();
            if (t.isEmpty()) continue;
            String low = t.toLowerCase(Locale.ROOT);
            int score = -1;
            if (low.equals(q)) score = 100;
            else if (low.contains(q)) score = 70 - Math.min(30, low.length() - q.length());
            else if (q.length() >= 2 && q.contains(low) && low.length() >= 2) score = 50;
            if (score > 0) {
                if (n.optInt("c", 0) == 1 || n.optInt("e", 0) == 1) score += 20;
                if (score > bestScore) {
                    bestScore = score;
                    best = n;
                }
            }
        }
        return best;
    }

    private static String extractCompoundPreLaunch(PhoneAgentAccessibilityService svc, String g) {
        Matcher m = OPEN_COMPOUND_RE.matcher(g);
        if (!m.matches()) return "";
        String rest = m.group(1);
        if (rest == null || rest.trim().length() < 3) return "";
        return svc.matchInstalledAppAtStart(rest);
    }

    private static final Pattern MEDIA_WAKE_RE = Pattern.compile(
            "^(?:小袋|口袋|助手|语音助手|帮我|请帮我)[，,、\\s]*(.+)$");
    private static final Pattern MEDIA_STRICT_CMD_RE = Pattern.compile(
            "^(?:下一个|下一条|上一个|上一条|往下滑|向下滑|下滑|往上滑|向上滑|上滑|暂停|继续播放|"
            + "音量大一点|调大音量|大声点|音量小一点|调小音量|小声点|静音|返回|返回上一页|回到桌面|回桌面|"
            + "截屏|截图|退出语音|关闭语音|停止控机|拜拜|打开[\\u4e00-\\u9fa5A-Za-z0-9]{2,8})$");

    /**
     * When phone speaker is actively playing Douyin/video/music out loud, only accept:
     * 1) Commands prefixed with wake word ("小袋/口袋/助手/帮我 + 指令"), OR
     * 2) Exact short system/app commands ("打开抖音/下一个/返回/静音/暂停" etc., zero extra video chatter!).
     * Returns the cleaned command string, or null to drop video dialogue!
     */
    private static String validateSpeakerMediaCommand(String raw) {
        if (raw == null) return null;
        String clean = raw.trim().replaceAll("[。！!？?，,]+$", "").trim();
        if (clean.isEmpty()) return null;
        Matcher wm = MEDIA_WAKE_RE.matcher(clean);
        if (wm.matches()) {
            String rest = wm.group(1);
            if (rest != null && rest.trim().length() >= 2) {
                return clean.startsWith("帮我") || clean.startsWith("请帮我") ? clean : rest.trim();
            }
            return null;
        }
        if (MEDIA_STRICT_CMD_RE.matcher(clean).matches()) {
            return clean;
        }
        return null;
    }

    /**
     * 语义级旁人闲聊守门员（0ms 本地正则）：
     * - 强力(level 1)：拦截明显无操控/查询/助手意图的旁人日常搭话；
     * - 极强(level 2)：要求包含明确动作词、应用名、查询词或唤醒前缀。
     */
    private static final Pattern COMMAND_INTENT_RE = Pattern.compile(
            "(帮我|请帮|小袋|口袋|打开|启动|关闭|关掉|退出|退下|停止|取消|别动|暂停|继续|返回|回桌面|锁屏|截屏|截图|音量|静音|"
            + "发消息|发给|发送|微信|短信|电话|拨打|QQ|抖音|小红书|淘宝|京东|美团|支付宝|高德|百度|哔哩|B站|微博|知乎|拼多多|网易云|QQ音乐|日历|相册|相机|计算器|浏览器|设置|WPS|"
            + "搜一下|搜索|查一下|查询|看一下|看看|查看|找一下|帮我找|汇总|总结|整理|统计|分析|翻译|计算|画一个|写一个|生成|导出|保存|分享|打开文件|"
            + "定时|提醒|闹钟|几点|天气|新闻|热榜|电影|影院|播放|下一首|上一首|下一个|上一个|点赞|收藏|跳过|下滑|上滑|往下|往上|左滑|右滑|点一下|点击|输入|打字|"
            + "什么意思|怎么|为什么|多少|哪里|是谁|有哪些)",
            Pattern.CASE_INSENSITIVE);

    private boolean looksLikeDirectedCommand(String raw, boolean strict) {
        if (raw == null) return false;
        String s = raw.trim().replaceAll("[，。！？,.!?\\s]+", "");
        if (s.length() < 2) return false;
        if (EXIT_RE.matcher(s).matches() || CANCEL_RE.matcher(s).matches()) return true;
        if (matchWakeWord(raw) != null) return true;
        if (COMMAND_INTENT_RE.matcher(s).find()) return true;
        if (strict) return false;
        // 强力模式下，带问号的较完整提问放行，纯短闲聊拦截
        return raw.contains("？") || raw.contains("?");
    }

    private static boolean isFillerNoise(String raw) {
        if (raw == null) return true;
        String s = raw.trim().replaceAll("[，。！？,.!?\\s…~～、：:\"\"''（）()]+", "");
        if (s.length() < 2) return true;
        return FILLER_RE.matcher(s).matches();
    }

    private static String formatActionLabel(String action, JSONObject act, String hitLabel, float x, float y) {
        switch (action) {
            case "launch": return "打开「" + act.optString("app", "") + "」";
            case "tap": return !hitLabel.isEmpty() && !"图标".equals(hitLabel) ? "点击「" + hitLabel + "」" : "点击(" + Math.round(x) + "," + Math.round(y) + ")";
            case "double_tap": return "双击(" + Math.round(x) + "," + Math.round(y) + ")";
            case "type": return "输入「" + act.optString("text", "") + "」" + (act.optBoolean("submit", false) ? "并提交" : "");
            case "scroll_down": return "向下滑动";
            case "scroll_up": return "向上滑动";
            case "swipe_left": return "向左滑动";
            case "swipe_right": return "向右滑动";
            case "back": return "返回上一页";
            case "home": return "回到桌面";
            case "wait": return "等待加载";
            default: return action;
        }
    }

    private void recordRecentTurn(String goal, String summary, String pkg) {
        synchronized (recentTurns) {
            recentTurns.add(new RecentTurn(goal, summary, pkg));
            while (recentTurns.size() > 4) recentTurns.remove(0);
        }
    }

    private String formatRecentTurns() {
        long now = System.currentTimeMillis();
        StringBuilder sb = new StringBuilder();
        synchronized (recentTurns) {
            for (RecentTurn rt : recentTurns) {
                if (now - rt.ts > 120_000L) continue;
                if (sb.length() > 0) sb.append('\n');
                sb.append("- ").append(rt.goal).append(" → ").append(rt.summary);
            }
        }
        return sb.toString();
    }

    private void showOverlay(String text, String thought, String mode) {
        if (quietMode) return; // background mode: pill hidden, status chip carries the progress
        PhoneAgentAccessibilityService svc = PhoneAgentAccessibilityService.getInstance();
        if (svc != null) svc.showOverlay(text, thought, mode);
    }

    private void notifyStatus(String caption, String state) {
        if (quietMode) {
            lastQuietCaption = caption;
            lastQuietState = state;
            PhoneAgentAccessibilityService svc = PhoneAgentAccessibilityService.getInstance();
            if (svc != null) svc.showMiniDot(state); // keep the dot color in sync
            if ("confirm".equals(state)) VoiceAgentForegroundService.showConfirm(appCtx, caption);
            else VoiceAgentForegroundService.updateStatus(appCtx, caption);
        }
        listener.onStatus(caption, state);
    }

    private void trace(String line) {
        if (line != null) {
            android.util.Log.i("PocketVoice", line);
            if (currentTurnTraces.size() < 300) {
                currentTurnTraces.add(line);
            }
        }
        listener.onTrace(line);
    }

    private static String readStream(InputStream is) throws Exception {
        if (is == null) return "";
        StringBuilder sb = new StringBuilder();
        try (BufferedReader br = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8))) {
            String line;
            while ((line = br.readLine()) != null) sb.append(line);
        }
        return sb.toString();
    }

    private static void sleepQuiet(long ms) {
        try { Thread.sleep(ms); } catch (InterruptedException ignored) {}
    }
}
