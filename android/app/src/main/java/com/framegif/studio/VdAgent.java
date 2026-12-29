package com.framegif.studio;

import android.content.ComponentName;
import android.content.Context;
import android.content.ServiceConnection;
import android.content.pm.PackageManager;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Base64;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

import rikka.shizuku.Shizuku;

/**
 * Minimal vertical slice for "真正后台执行":
 * Shizuku UserService (shell uid) -> private VirtualDisplay -> screenshot (ImageReader)
 * -> vision LLM picks the next tap -> `input -d <id> tap x y` -> repeat until the model
 * reads the answer off the screen. The main display is never touched; the user only sees
 * the status mini-dot / completion state.
 *
 * Trigger: goal contains "（后台）"/"(后台)" or starts with "后台执行" / "后台运行".
 */
public class VdAgent {
    public static final String TAG = "VdAgent";

    public static final int SCREEN_W = 1080;
    public static final int SCREEN_H = 2340;
    public static final int SCREEN_DPI = 480;
    private static final int REQ_CODE = 4201;
    private static final int MAX_STEPS = 15;

    private static final String DS_URL = "https://api.deepseek.com/chat/completions";
    private static final String DS_MODEL = "deepseek-flash";
    private static final String FALLBACK_URL = "https://fast.poolcode.top/v1/chat/completions";
    private static final String FALLBACK_MODEL = "gpt-6.3-astra";

    public static class Result {
        public boolean ok;
        public String summary = "";
        public String result = "";
        public int steps;
        public long totalMs;
        public long shotMsTotal;
        public long llmMsTotal;
        public long execMsTotal;
        public int shotCount;
        public int llmCount;
        public int tapCount;
        public String modelUsed = "";
    }

    public interface Callback {
        void onProgress(String caption, String state);
        void onTrace(String line);
    }

    private static volatile IVdService sService;
    private static volatile Shizuku.UserServiceArgs sArgs;
    private static volatile ServiceConnection sConn;

    private final Context appCtx;
    private final Callback cb;
    private String lastModel = "";
    // 对话站点配置（聊天入口传入或从 pocket_planner 持久化读取）；本机未内置密钥时靠它调视觉模型。
    private volatile String ovUrl = "";
    private volatile String ovKey = "";
    private volatile String ovModel = "";

    public VdAgent(Context ctx, Callback cb) {
        this.appCtx = ctx.getApplicationContext();
        this.cb = cb;
    }

    public void setPlannerOverride(String url, String key, String model) {
        this.ovUrl = url == null ? "" : url.trim();
        this.ovKey = key == null ? "" : key.trim();
        this.ovModel = model == null ? "" : model.trim();
    }

    private void loadPrefsIfNeeded() {
        if (!ovUrl.isEmpty() && !ovKey.isEmpty() && !ovModel.isEmpty()) return;
        try {
            android.content.SharedPreferences sp = appCtx.getSharedPreferences("pocket_planner", Context.MODE_PRIVATE);
            String u = sp.getString("url", "");
            String k = sp.getString("key", "");
            String m = sp.getString("model", "");
            if (!u.isEmpty() && !k.isEmpty() && !m.isEmpty()) {
                ovUrl = u;
                ovKey = k;
                ovModel = m;
            }
        } catch (Throwable ignored) { }
    }

    /** 是否走虚拟屏后台执行（本轮最小验证的触发词）。 */
    public static boolean looksLikeBackendGoal(String goal) {
        if (goal == null) return false;
        String g = goal.trim();
        return g.contains("（后台）") || g.contains("(后台)")
                || g.startsWith("后台执行") || g.startsWith("后台运行");
    }

    // ------------------------------------------------------------------ entry

    public Result run(String goal) throws Exception {
        long t0 = SystemClock.elapsedRealtime();
        ensurePermission();
        IVdService svc = ensureService();
        int displayId = svc.createDisplay(SCREEN_W, SCREEN_H, SCREEN_DPI);
        if (displayId < 0) throw new Exception("创建虚拟屏失败");
        Log.i(TAG, "START goal=[" + goal + "] display=" + displayId + " bind+create=" + (SystemClock.elapsedRealtime() - t0) + "ms");
        progress("后台执行中…", "running");
        trace("🖥 虚拟屏 #" + displayId + " 已创建（主屏不受影响）");

        Result res = new Result();
        try {
            if (goal.contains("计算器")) {
                long tl = SystemClock.elapsedRealtime();
                String out = svc.exec("am start --display " + displayId
                        + " -n com.sec.android.app.popupcalculator/.Calculator");
                Log.i(TAG, "LAUNCH " + (SystemClock.elapsedRealtime() - tl) + "ms -> " + out.replace('\n', ' '));
                if (!out.startsWith("exit=0")) throw new Exception("虚拟屏启动计算器失败：" + out);
                trace("🚀 已在虚拟屏启动计算器");
                SystemClock.sleep(1200);
            }

            List<String> history = new ArrayList<>();
            String sys = buildSystemPrompt();
            boolean done = false;
            for (int step = 1; step <= MAX_STEPS && !done; step++) {
                if (Thread.currentThread().isInterrupted()) throw new Exception("已取消");
                progress("后台执行中 · 第" + step + "步", "running");

                long ts0 = SystemClock.elapsedRealtime();
                byte[] jpeg = svc.screenshotJpeg(60);
                long shotMs = SystemClock.elapsedRealtime() - ts0;
                res.shotMsTotal += shotMs;
                res.shotCount++;
                if (jpeg == null || jpeg.length == 0) throw new Exception("虚拟屏截图失败");
                saveFrame(step, jpeg);

                long tl0 = SystemClock.elapsedRealtime();
                JSONObject plan = askVision(sys, buildUserPrompt(goal, history, step), jpeg);
                long llmMs = SystemClock.elapsedRealtime() - tl0;
                res.llmMsTotal += llmMs;
                res.llmCount++;
                if (!lastModel.isEmpty()) res.modelUsed = lastModel;

                String act = plan.optString("action", "").trim().toLowerCase();
                String thought = plan.optString("thought", "").trim();
                Log.i(TAG, "STEP " + step + " shot=" + shotMs + "ms llm=" + llmMs + "ms(" + lastModel + ")"
                        + " act=" + act + " plan=" + plan);

                if ("tap".equals(act) || "click".equals(act)) {
                    double nx = plan.optDouble("x", Double.NaN);
                    double ny = plan.optDouble("y", Double.NaN);
                    if (Double.isNaN(nx) || Double.isNaN(ny)) {
                        history.add(step + ". （模型给的坐标无效，已跳过）");
                        continue;
                    }
                    int px = (int) Math.round(Math.max(0, Math.min(1000, nx)) * SCREEN_W / 1000.0);
                    int py = (int) Math.round(Math.max(0, Math.min(1000, ny)) * SCREEN_H / 1000.0);
                    px = Math.max(0, Math.min(SCREEN_W - 1, px));
                    py = Math.max(0, Math.min(SCREEN_H - 1, py));
                    long te0 = SystemClock.elapsedRealtime();
                    String out = svc.exec("input -d " + displayId + " tap " + px + " " + py);
                    long execMs = SystemClock.elapsedRealtime() - te0;
                    res.execMsTotal += execMs;
                    res.tapCount++;
                    boolean ok = out.startsWith("exit=0");
                    Log.i(TAG, "TAP step=" + step + " norm=(" + nx + "," + ny + ") px=(" + px + "," + py + ")"
                            + " exec=" + execMs + "ms ok=" + ok);
                    trace("第" + step + "步 点(" + px + "," + py + ")｜看图" + shotMs + "ms·思考" + llmMs + "ms·注入" + execMs + "ms"
                            + (thought.isEmpty() ? "" : "｜" + thought));
                    history.add(step + ". 点(" + Math.round(nx) + "," + Math.round(ny) + ")"
                            + (thought.isEmpty() ? "" : " " + thought));
                    SystemClock.sleep(700);
                } else if ("wait".equals(act)) {
                    trace("第" + step + "步 等待界面｜" + thought);
                    history.add(step + ". 等待" + (thought.isEmpty() ? "" : " " + thought));
                    SystemClock.sleep(900);
                } else if ("finish".equals(act)) {
                    res.ok = plan.optBoolean("ok", true);
                    res.result = plan.optString("result", "").trim();
                    String sum = plan.optString("summary", "").trim();
                    if (sum.isEmpty()) sum = res.result.isEmpty() ? "已完成" : ("完成，结果 " + res.result);
                    else if (!res.result.isEmpty() && !sum.contains(res.result)) sum = sum + "，结果 " + res.result;
                    res.summary = sum;
                    res.steps = step;
                    done = true;
                } else if ("fail".equals(act)) {
                    res.ok = false;
                    res.summary = plan.optString("summary", "模型判断无法完成").trim();
                    res.steps = step;
                    done = true;
                } else {
                    history.add(step + ". （无法识别的动作 " + act + "，已跳过）");
                    SystemClock.sleep(300);
                }
            }
            if (!done) {
                res.ok = false;
                res.summary = "超过最大步数仍未完成";
                res.steps = MAX_STEPS;
            }
            res.totalMs = SystemClock.elapsedRealtime() - t0;
            Log.i(TAG, "DONE ok=" + res.ok + " result=[" + res.result + "] summary=[" + res.summary + "]"
                    + " steps=" + res.steps + " taps=" + res.tapCount
                    + " total=" + res.totalMs + "ms"
                    + " shotAvg=" + avg(res.shotMsTotal, res.shotCount) + "ms"
                    + " llmAvg=" + avg(res.llmMsTotal, res.llmCount) + "ms"
                    + " execAvg=" + avg(res.execMsTotal, res.tapCount) + "ms"
                    + " model=" + res.modelUsed);
            return res;
        } finally {
            try { svc.releaseDisplay(); } catch (Throwable ignored) { }
            Log.i(TAG, "RELEASE display=" + displayId + " total=" + (SystemClock.elapsedRealtime() - t0) + "ms");
        }
    }

    private static long avg(long total, int n) {
        return n <= 0 ? 0 : total / n;
    }

    private void saveFrame(int step, byte[] jpeg) {
        try {
            File f = new File(appCtx.getCacheDir(), "vd_step_" + step + ".jpg");
            try (FileOutputStream fos = new FileOutputStream(f)) { fos.write(jpeg); }
        } catch (Throwable ignored) { }
    }

    private void progress(String caption, String state) {
        if (cb != null) {
            try { cb.onProgress(caption, state); } catch (Throwable ignored) { }
        }
    }

    private void trace(String line) {
        if (cb != null) {
            try { cb.onTrace(line); } catch (Throwable ignored) { }
        }
    }

    // ------------------------------------------------------------------ prompts

    private static String buildSystemPrompt() {
        return "你是虚拟屏手机操作智能体。你看到的截图来自一块 1080x2340 的安卓虚拟屏（应用运行在虚拟屏里，用户主屏完全不受影响；你看不到无障碍控件树，只能看图定位）。\n"
                + "坐标使用 0~1000 归一化网格：左上角(0,0)，右下角(1000,1000)，x 按屏宽 1080 换算，y 按屏高 2340 换算。\n"
                + "每次只输出一行 JSON，不要输出其他内容：\n"
                + "点击：{\"action\":\"tap\",\"x\":数字,\"y\":数字,\"thought\":\"10字内\"}\n"
                + "等待：{\"action\":\"wait\",\"thought\":\"10字内\"}\n"
                + "完成：{\"action\":\"finish\",\"result\":\"读到的结果\",\"summary\":\"一句话说明（含结果）\",\"thought\":\"10字内\"}\n"
                + "失败：{\"action\":\"fail\",\"summary\":\"原因\",\"thought\":\"10字内\"}\n"
                + "规则：\n"
                + "1. 每轮只做一个动作，下一轮会给你最新截图。\n"
                + "2. 看图找按钮中心，坐标必须落在按钮中央。计算器：先点数字，再点运算符，再点等号。\n"
                + "3. 只有截图里已经显示结果后，才输出 finish，并把结果填到 result。\n"
                + "4. 不要点清空(C)、不要假设没显示的内容；目标里的“（后台）”表示在虚拟屏执行，忽略它。\n";
    }

    private static String buildUserPrompt(String goal, List<String> history, int step) {
        StringBuilder sb = new StringBuilder();
        sb.append("任务：").append(goal).append('\n');
        sb.append("当前第 ").append(step).append(" 步。\n");
        if (!history.isEmpty()) {
            sb.append("已执行：\n");
            int from = Math.max(0, history.size() - 14);
            for (int i = from; i < history.size(); i++) sb.append(history.get(i)).append('\n');
        }
        sb.append("请根据最新截图输出下一步 JSON：");
        return sb.toString();
    }

    // ------------------------------------------------------------------ vision call

    private JSONObject askVision(String sys, String user, byte[] jpeg) throws Exception {
        loadPrefsIfNeeded();
        String b64 = Base64.encodeToString(jpeg, Base64.NO_WRAP);
        String err = "";
        if (!BuildConfig.DEEPSEEK_KEY.isEmpty()) {
            try {
                lastModel = DS_MODEL;
                return postPlan(DS_URL, BuildConfig.DEEPSEEK_KEY, DS_MODEL, sys, user, b64, 0);
            } catch (Throwable t) {
                err += " [deepseek] " + t.getMessage();
                Log.w(TAG, "deepseek vision failed: " + t);
            }
        }
        if (!ovUrl.isEmpty() && !ovKey.isEmpty() && !ovModel.isEmpty()) {
            try {
                lastModel = ovModel;
                return postPlan(ovUrl, ovKey, ovModel, sys, user, b64, 1);
            } catch (Throwable t) {
                err += " [station] " + t.getMessage();
                Log.w(TAG, "station vision failed: " + t);
            }
        }
        if (!BuildConfig.RELAY_KEY.isEmpty()) {
            try {
                lastModel = FALLBACK_MODEL;
                return postPlan(FALLBACK_URL, BuildConfig.RELAY_KEY, FALLBACK_MODEL, sys, user, b64, 2);
            } catch (Throwable t) {
                err += " [relay] " + t.getMessage();
                Log.w(TAG, "relay vision failed: " + t);
            }
        }
        throw new Exception("视觉模型调用失败" + err);
    }

    private JSONObject postPlan(String url, String key, String model, String sys, String user,
                                String b64, int mode) throws Exception {
        JSONObject payload = new JSONObject();
        payload.put("model", model);
        payload.put("temperature", 0.1);
        payload.put("max_tokens", 400);
        if (mode == 0) {
            payload.put("response_format", new JSONObject().put("type", "json_object"));
            payload.put("thinking", new JSONObject().put("type", "disabled"));
        } else if (mode == 1) {
            // vLLM / Qwen 系站点：关掉思考可把单步从 ~3s 压到 ~0.7s；不认这个字段的站点自动退回普通请求
            payload.put("chat_template_kwargs", new JSONObject().put("enable_thinking", false));
        } else {
            payload.put("reasoning_effort", "low");
        }
        JSONArray msgs = new JSONArray();
        msgs.put(new JSONObject().put("role", "system").put("content", sys));
        JSONArray parts = new JSONArray();
        parts.put(new JSONObject().put("type", "text").put("text", user));
        parts.put(new JSONObject().put("type", "image_url")
                .put("image_url", new JSONObject().put("url", "data:image/jpeg;base64," + b64)));
        msgs.put(new JSONObject().put("role", "user").put("content", parts));
        payload.put("messages", msgs);

        try {
            return postOnce(url, key, model, payload.toString());
        } catch (RuntimeException e) {
            String m = e.getMessage() == null ? "" : e.getMessage();
            if (mode == 1 && m.contains("HTTP 400") && payload.has("chat_template_kwargs")) {
                payload.remove("chat_template_kwargs");
                return postOnce(url, key, model, payload.toString());
            }
            throw e;
        }
    }

    private JSONObject postOnce(String url, String key, String model, String jsonBody) throws Exception {
        long t0 = SystemClock.elapsedRealtime();
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(url).openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(4500);
            conn.setReadTimeout(12000);
            conn.setDoOutput(true);
            conn.setRequestProperty("Connection", "keep-alive");
            conn.setRequestProperty("Content-Type", "application/json");
            conn.setRequestProperty("Authorization", "Bearer " + key);
            byte[] bytes = jsonBody.getBytes(StandardCharsets.UTF_8);
            conn.setFixedLengthStreamingMode(bytes.length);
            try (OutputStream os = conn.getOutputStream()) { os.write(bytes); }
            int code = conn.getResponseCode();
            InputStream is = code >= 200 && code < 300 ? conn.getInputStream() : conn.getErrorStream();
            StringBuilder sb = new StringBuilder();
            if (is != null) {
                try (BufferedReader br = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8))) {
                    String line;
                    while ((line = br.readLine()) != null) sb.append(line);
                }
            }
            String body = sb.toString();
            if (code < 200 || code >= 300) {
                throw new RuntimeException("HTTP " + code + " " + (body.length() > 160 ? body.substring(0, 160) : body));
            }
            Log.i(TAG, "HTTP " + model + " " + (SystemClock.elapsedRealtime() - t0) + "ms bodyLen=" + body.length());
            JSONObject root = new JSONObject(body);
            JSONObject choice = root.getJSONArray("choices").getJSONObject(0);
            JSONObject msg = choice.getJSONObject("message");
            String content = msg.optString("content", "");
            if (content == null) content = "";
            JSONObject plan = extractJson(content);
            if (plan == null) throw new RuntimeException("无法解析模型输出: " + (content.length() > 200 ? content.substring(0, 200) : content));
            return plan;
        } catch (Exception e) {
            if (conn != null) conn.disconnect();
            throw e;
        }
    }

    private static JSONObject extractJson(String content) {
        if (content == null) return null;
        String s = content.trim();
        // strip ```json fences if any
        int fence = s.indexOf("```");
        if (fence >= 0) {
            int nl = s.indexOf('\n', fence);
            if (nl > 0) s = s.substring(nl + 1);
            int endFence = s.lastIndexOf("```");
            if (endFence > 0) s = s.substring(0, endFence);
            s = s.trim();
        }
        int a = s.indexOf('{');
        int b = s.lastIndexOf('}');
        if (a < 0 || b <= a) return null;
        try { return new JSONObject(s.substring(a, b + 1)); } catch (Throwable ignored) { return null; }
    }

    // ------------------------------------------------------------------ Shizuku plumbing

    private void ensurePermission() throws Exception {
        if (!Shizuku.pingBinder()) {
            throw new Exception("Shizuku 未运行，请先用 ADB/无线调试启动 Shizuku");
        }
        if (Shizuku.checkSelfPermission() == PackageManager.PERMISSION_GRANTED) return;
        progress("等待 Shizuku 授权…", "running");
        trace("🔐 请在弹窗中允许本应用使用 Shizuku");
        final CountDownLatch latch = new CountDownLatch(1);
        Shizuku.OnRequestPermissionResultListener l = (code, result) -> {
            if (code == REQ_CODE) latch.countDown();
        };
        Shizuku.addRequestPermissionResultListener(l);
        try {
            new Handler(Looper.getMainLooper()).post(() -> {
                try { Shizuku.requestPermission(REQ_CODE); }
                catch (Throwable t) { Log.w(TAG, "requestPermission failed: " + t); latch.countDown(); }
            });
            latch.await(90, TimeUnit.SECONDS);
        } finally {
            Shizuku.removeRequestPermissionResultListener(l);
        }
        if (Shizuku.checkSelfPermission() != PackageManager.PERMISSION_GRANTED) {
            throw new Exception("未获得 Shizuku 授权（请在弹窗点「始终允许」）");
        }
    }

    private IVdService ensureService() throws Exception {
        IVdService cached = sService;
        if (cached != null) {
            try {
                if (cached.asBinder().pingBinder()) return cached;
            } catch (Throwable ignored) { }
            sService = null;
        }
        final CountDownLatch latch = new CountDownLatch(1);
        final IVdService[] box = new IVdService[1];
        final String[] err = new String[1];
        ServiceConnection conn = new ServiceConnection() {
            @Override
            public void onServiceConnected(ComponentName name, IBinder binder) {
                try {
                    if (binder != null && binder.pingBinder()) {
                        box[0] = IVdService.Stub.asInterface(binder);
                    } else {
                        err[0] = "binder invalid";
                    }
                } catch (Throwable t) { err[0] = String.valueOf(t); }
                latch.countDown();
            }
            @Override
            public void onServiceDisconnected(ComponentName name) {
                sService = null;
            }
        };
        Shizuku.UserServiceArgs args = new Shizuku.UserServiceArgs(
                new ComponentName(appCtx.getPackageName(), VdUserService.class.getName()))
                .daemon(false)
                .processNameSuffix("vd")
                .debuggable(false)
                .version(1);
        long t0 = SystemClock.elapsedRealtime();
        Shizuku.bindUserService(args, conn);
        boolean ok = latch.await(20, TimeUnit.SECONDS);
        Log.i(TAG, "bindUserService ok=" + ok + " " + (SystemClock.elapsedRealtime() - t0) + "ms err=" + err[0]);
        if (!ok || box[0] == null) throw new Exception("虚拟屏服务连接失败" + (err[0] == null ? "" : "：" + err[0]));
        sService = box[0];
        sArgs = args;
        sConn = conn;
        return box[0];
    }
}
