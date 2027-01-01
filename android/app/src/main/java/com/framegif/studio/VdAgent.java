package com.framegif.studio;

import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.ServiceConnection;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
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
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.function.BooleanSupplier;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import rikka.shizuku.Shizuku;

/**
 * 虚拟屏后台执行引擎：
 * Shizuku UserService (shell uid) -> 私有 VirtualDisplay -> 截图 (ImageReader)
 * -> 视觉模型决定下一步动作 -> `input -d <id>` 注入 -> 循环直到模型读出结果。
 * 主屏全程不触碰；用户只看得到状态彩球 / 完成态。
 *
 * 触发：目标含 "（后台）"/"(后台)" 或以 "后台执行" / "后台运行" 开头。
 * 失败/超步数/读数校验不过时由 Runner 自动回落前台无障碍路径重试。
 */
public class VdAgent {
    public static final String TAG = "VdAgent";

    public static final int SCREEN_W = 1080;
    public static final int SCREEN_H = 2340;
    public static final int SCREEN_DPI = 480;
    private static final int REQ_CODE = 4201;
    private static final int MAX_STEPS = 25;
    // 停滞/等待预算（时间口径，避免加载页被误判为卡死）：
    // 画面连续无变化超过 WAIT_LIMIT（虚拟屏无模型干预时）才判失败；显式 wait 有累计上限
    private static final long WAIT_BUDGET_MS = 60000L;       // 单任务累计 wait 上限
    private static final long WAIT_ONCE_MAX_MS = 5000L;      // 单次 wait 上限
    private static final long TASK_HARD_TIMEOUT_MS = 180000L; // 整任务硬超时
    private static final String ZP_URL = "https://open.bigmodel.cn/api/paas/v4/chat/completions";
    private static final String ZP_VISION_MODEL = "glm-4v-flash";
    private static final String SF_URL = "https://api.siliconflow.cn/v1/chat/completions";
    private static final String SF_VISION_MODEL = "Qwen/Qwen3-VL-32B-Instruct";

    // 画面变化即停：24x52 亮度网格（720 宽截图下每格 30x30 像素，能捕捉计算器单个数字的变化），
    // 亮度差 > CELL_LUM_DIFF 的格子数 >= CHANGE_CELLS 视为"画面变了"，
    // 变化后连续两帧差异 <= STABLE_CELLS 视为"落定"（替代固定 sleep）。
    private static final int SIG_W = 24;
    private static final int SIG_H = 52;
    private static final int SIG_SIZE = SIG_W * SIG_H;
    private static final int CELL_LUM_DIFF = 8;
    private static final int CHANGE_CELLS = 3;
    private static final int STABLE_CELLS = 2;
    // 启动就绪判定更宽松：输入框光标闪烁会造成约 4 格反复差异，不能当成"还在动"
    private static final int SETTLE_CELLS = 12;
    private static final long TAP_WAIT_MS = 900;
    private static final long STABLE_WAIT_MS = 500;
    private static final long LAUNCH_WAIT_MS = 1800;
    private static final int MAX_VERIFY_FAILS = 2;

    private static final String DS_URL = "https://api.deepseek.com/chat/completions";
    private static final String DS_MODEL = "deepseek-flash";

    private static final String VD_PREFS = "pocket_vd";

    public static class Result {
        public boolean ok;
        public String summary = "";
        public String result = "";
        public int steps;
        public long totalMs;
        public long shotMsTotal;
        public long llmMsTotal;
        public long execMsTotal;
        public long waitMsTotal;
        public long verifyMsTotal;
        public int shotCount;
        public int llmCount;
        public int tapCount;
        public int typeCount;
        public int waitCount;
        public int verifyCount;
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
    private volatile BooleanSupplier cancelCheck;

    public VdAgent(Context ctx, Callback cb) {
        this.appCtx = ctx.getApplicationContext();
        this.cb = cb;
    }

    public void setPlannerOverride(String url, String key, String model) {
        this.ovUrl = url == null ? "" : url.trim();
        this.ovKey = key == null ? "" : key.trim();
        this.ovModel = model == null ? "" : model.trim();
    }

    /** Runner 传入取消判断（用户点停止 / 新一轮任务 / 会话结束）。 */
    public void setCancelCheck(BooleanSupplier check) {
        this.cancelCheck = check;
    }

    private boolean cancelled() {
        if (Thread.currentThread().isInterrupted()) return true;
        BooleanSupplier c = cancelCheck;
        try { return c != null && c.getAsBoolean(); } catch (Throwable ignored) { return false; }
    }

    // ------------------------------------------------------------ backend switch

    /** 设置页开关：后台虚拟屏执行总开关（默认开）。关闭后带"（后台）"的指令直接走前台。 */
    public static boolean backendEnabled(Context ctx) {
        try {
            return ctx.getSharedPreferences(VD_PREFS, Context.MODE_PRIVATE).getBoolean("enabled", true);
        } catch (Throwable ignored) { return true; }
    }

    public static void setBackendEnabled(Context ctx, boolean enabled) {
        try {
            ctx.getSharedPreferences(VD_PREFS, Context.MODE_PRIVATE).edit().putBoolean("enabled", enabled).apply();
        } catch (Throwable ignored) { }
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

    /** 是否走虚拟屏后台执行（触发词）。 */
    public static boolean looksLikeBackendGoal(String goal) {
        if (goal == null) return false;
        String g = goal.trim();
        return g.contains("（后台）") || g.contains("(后台)")
                || g.startsWith("后台执行") || g.startsWith("后台运行");
    }

    /** 去掉"后台"触发词，得到可交给前台路径执行的干净目标。 */
    public static String stripBackendMarker(String goal) {
        if (goal == null) return "";
        String g = goal.replace("（后台）", "").replace("(后台)", "");
        g = g.replaceFirst("^\\s*(后台执行|后台运行)[：:，,\\s]*", "");
        return g.replaceFirst("^[，,。\\s]+", "").trim();
    }

    /** 检查 Shizuku 服务是否已启动且本应用已获得授权（不弹窗、零阻塞）。 */
    public static boolean isShizukuReady() {
        try {
            return Shizuku.pingBinder() && Shizuku.checkSelfPermission() == PackageManager.PERMISSION_GRANTED;
        } catch (Throwable ignored) {
            return false;
        }
    }

    /** 哪些包名在「全工具」自动路由下适合后台虚拟屏静默执行（排除即时通讯、防录屏金融类）。 */
    static boolean isAutoBackgroundCandidate(String goal, String pkg) {
        if (goal == null || pkg == null || pkg.isEmpty()) return false;
        if (AgentRules.messageRequested(goal) || AgentRules.wantsFile(goal)
                || FileDelivery.scheduled(goal) || FileDelivery.managesSchedule(goal)) {
            return false;
        }
        String p = pkg.toLowerCase();
        // 微信/QQ/短信/支付等含中文高频输入或安全防录屏子页的应用在「全工具」下自动走前台更稳更快
        if (p.equals("com.tencent.mm") || p.equals("com.tencent.mobileqq")
                || p.equals("com.tencent.wework") || p.equals("com.android.mms")
                || p.contains("messaging") || p.contains("alipay") || p.contains("bank")) {
            return false;
        }
        // 计算器算式、系统设置查询类等适合后台静默读数返回的任务优先走虚拟屏
        if (isCalcApp(p) && extractArithmetic(goal) != null) return true;
        return p.equals("com.android.settings")
                && goal.matches("(?is).*(查看|查一下|看看|检查|多少|状态|电量|存储|内存|版本|系统).*");
    }

    /** 「全工具」模式下自动判断是否优先用后台虚拟屏执行（Shizuku 就绪 + 任务适合静默读数）。 */
    public static boolean shouldAutoRunBackground(Context ctx, String goal) {
        if (ctx == null || goal == null || goal.trim().isEmpty()) return false;
        if (!backendEnabled(ctx) || !isShizukuReady()) return false;
        if (isReadOnlySmsGoal(goal)) return true;
        String[] target = PhoneAgentAccessibilityService.resolveLaunchTargetForBackground(ctx, goal);
        if (target == null || target.length < 2) return false;
        return isAutoBackgroundCandidate(goal, target[1]);
    }

    /** 判断是否为只读短信查询任务（排除真正要求发送/删除短信的任务，容忍「发送人/发送方/发送的短信」名词与「不要回复或删除」否定保护语）。 */
    static boolean isReadOnlySmsGoal(String goal) {
        if (goal == null || goal.trim().isEmpty()) return false;
        String g = goal.trim();
        if (!g.contains("短信")) return false;
        // 1. 去掉「不要/切勿/禁止回复或删除…」否定保护语
        String stripped = g.replaceAll("(?:不要|别|勿|请勿|禁止|无需|不用)[^，,。；;]{0,24}", "");
        // 2. 去掉「发送人/发送者/发送方/发送时间/发送的短信」等名词短语，避免被误判成“要求发短信”
        stripped = stripped.replaceAll("发送(?:人|者|方|时间|的短信|记录)|发件人", "");
        if (stripped.matches("(?is).*(?:发送|发短信|发一条|发个|发给|回复|删除|清空|删掉).*")) return false;
        return g.matches("(?is).*(?:查|看|读|汇总|总结|整理|列出|有哪些|最近|今天|昨天|收到|内容).*");
    }

    /** 解析 `content query --uri content://sms --projection address:date:type:body` 输出并按本地日期/条数格式化汇总。 */
    static String parseShizukuSmsOutput(String rawOut, String goal, long nowMs, java.time.ZoneId zone) {
        if (rawOut == null || rawOut.trim().isEmpty()) return "";
        if (!rawOut.contains("Row:") && !rawOut.contains("No result found")) return "";
        if (rawOut.contains("No result found")) {
            return "未查询到符合条件的短信记录。";
        }
        String g = goal == null ? "" : goal;
        boolean wantToday = g.contains("今天") || g.contains("今日");
        boolean wantYesterday = !wantToday && (g.contains("昨天") || g.contains("昨日"));
        java.time.LocalDate today = java.time.Instant.ofEpochMilli(nowMs).atZone(zone).toLocalDate();
        long minTs = 0L;
        long maxTs = Long.MAX_VALUE;
        if (wantToday) {
            minTs = today.atStartOfDay(zone).toInstant().toEpochMilli();
        } else if (wantYesterday) {
            minTs = today.minusDays(1).atStartOfDay(zone).toInstant().toEpochMilli();
            maxTs = today.atStartOfDay(zone).toInstant().toEpochMilli() - 1L;
        }
        java.time.format.DateTimeFormatter fmt = java.time.format.DateTimeFormatter.ofPattern(
                wantToday || wantYesterday ? "HH:mm:ss" : "MM-dd HH:mm", java.util.Locale.ROOT);
        java.util.regex.Pattern rowStart = java.util.regex.Pattern.compile(
                "(?m)^Row:\\s*\\d+\\s+address=(.*?),\\s*date=(\\d+),\\s*type=(\\d+),\\s*body=");
        java.util.regex.Matcher m = rowStart.matcher(rawOut);
        java.util.List<int[]> spans = new java.util.ArrayList<>();
        java.util.List<String[]> meta = new java.util.ArrayList<>();
        while (m.find()) {
            spans.add(new int[]{m.start(), m.end()});
            meta.add(new String[]{m.group(1), m.group(2), m.group(3)});
        }
        if (spans.isEmpty()) return "";
        StringBuilder sb = new StringBuilder();
        int count = 0;
        int limit = (wantToday || wantYesterday) ? 50 : 20;
        for (int i = 0; i < spans.size() && count < limit; i++) {
            int bodyStart = spans.get(i)[1];
            int bodyEnd = (i + 1 < spans.size()) ? spans.get(i + 1)[0] : rawOut.length();
            String body = rawOut.substring(bodyStart, bodyEnd).trim();
            // 去掉末尾可能附带的 exit=0 标记
            body = body.replaceAll("(?m)^exit=\\d+\\s*$", "").trim();
            String addr = meta.get(i)[0] == null ? "未知号码" : meta.get(i)[0].trim();
            long ts = 0L;
            try { ts = Long.parseLong(meta.get(i)[1]); } catch (Throwable ignored) {}
            int type = 1;
            try { type = Integer.parseInt(meta.get(i)[2]); } catch (Throwable ignored) {}
            if (ts < minTs || ts > maxTs) continue;
            String dir = (type == 2) ? "发送" : (type == 3 ? "草稿" : "收到");
            String timeLabel = ts > 0 ? java.time.Instant.ofEpochMilli(ts).atZone(zone).format(fmt) : "未知时间";
            count++;
            sb.append(count).append(". [").append(timeLabel).append(" · ").append(dir).append("] ")
              .append(addr).append("：").append(body).append('\n');
        }
        if (count == 0) {
            return wantToday ? "今天暂无收到或发送的短信记录。"
                    : (wantYesterday ? "昨天暂无短信记录。" : "未查询到符合条件的短信记录。");
        }
        String scope = wantToday ? "今天" : (wantYesterday ? "昨天" : "最近");
        return scope + "共有 " + count + " 条短信（Shizuku 底层直读，完整无遗漏）：\n" + sb.toString().trim();
    }

    private String tryReadSmsViaShizuku(IVdService svc, String goal) {
        try {
            java.time.ZoneId zone = java.time.ZoneId.systemDefault();
            long nowMs = System.currentTimeMillis();
            String g = goal == null ? "" : goal;
            String where = "";
            if (g.contains("今天") || g.contains("今日")) {
                long startMs = java.time.Instant.ofEpochMilli(nowMs).atZone(zone)
                        .toLocalDate().atStartOfDay(zone).toInstant().toEpochMilli();
                where = " --where \"date>=" + startMs + "\"";
            } else if (g.contains("昨天") || g.contains("昨日")) {
                java.time.LocalDate today = java.time.Instant.ofEpochMilli(nowMs).atZone(zone).toLocalDate();
                long startMs = today.minusDays(1).atStartOfDay(zone).toInstant().toEpochMilli();
                long endMs = today.atStartOfDay(zone).toInstant().toEpochMilli() - 1L;
                where = " --where \"date>=" + startMs + " AND date<=" + endMs + "\"";
            }
            String cmd = "content query --uri content://sms --projection address:date:type:body"
                    + where + " --sort \"date DESC\"";
            String out = svc.exec(cmd);
            if (out == null || !out.startsWith("exit=0")) return "";
            return parseShizukuSmsOutput(out, goal, nowMs, zone);
        } catch (Throwable t) {
            Log.w(TAG, "Shizuku direct SMS read failed, falling back to VirtualDisplay: " + t.getMessage());
            return "";
        }
    }

    /** 供 ShizukuDataBridge 复用同一个常驻 UserService 连接（懒绑定）。 */
    static IVdService obtainService() throws Exception {
        if (!isShizukuReady()) return null;
        return ensureServiceStatic();
    }

    private static IVdService ensureServiceStatic() throws Exception {
        IVdService cur = sService;
        if (cur != null && cur.asBinder().pingBinder()) return cur;
        synchronized (VdAgent.class) {
            cur = sService;
            if (cur != null && cur.asBinder().pingBinder()) return cur;
            if (sArgs == null) {
                sArgs = new Shizuku.UserServiceArgs(
                        new ComponentName(BuildConfig.APPLICATION_ID, VdUserService.class.getName()))
                        .daemon(false)
                        .processNameSuffix("vd")
                        .debuggable(BuildConfig.DEBUG)
                        .version(BuildConfig.VERSION_CODE);
            }
            final CountDownLatch latch = new CountDownLatch(1);
            sConn = new ServiceConnection() {
                @Override public void onServiceConnected(ComponentName name, IBinder binder) {
                    sService = IVdService.Stub.asInterface(binder);
                    latch.countDown();
                }
                @Override public void onServiceDisconnected(ComponentName name) {
                    sService = null;
                }
            };
            Shizuku.bindUserService(sArgs, sConn);
            if (!latch.await(6, TimeUnit.SECONDS) || sService == null) {
                throw new Exception("绑定 Shizuku 后台服务超时");
            }
            return sService;
        }
    }

    /** 语义兜底：当规则未直接提取出应用名（如「帮我看看今天花了多少钱」「查下快递」）时，用极速纯文本模型从本机已安装应用列表中按语义匹配目标包名。 */
    private String[] resolveTargetSemantically(String goal) {
        try {
            loadPrefsIfNeeded();
            String url = !BuildConfig.DEEPSEEK_KEY.isEmpty() ? DS_URL : ovUrl;
            String key = !BuildConfig.DEEPSEEK_KEY.isEmpty() ? BuildConfig.DEEPSEEK_KEY : ovKey;
            String model = !BuildConfig.DEEPSEEK_KEY.isEmpty() ? DS_MODEL : ovModel;
            if (url.isEmpty() || key.isEmpty() || model.isEmpty()) return null;

            PackageManager pm = appCtx.getPackageManager();
            android.content.Intent main = new android.content.Intent(android.content.Intent.ACTION_MAIN);
            main.addCategory(android.content.Intent.CATEGORY_LAUNCHER);
            List<android.content.pm.ResolveInfo> infos = pm.queryIntentActivities(main, 0);
            if (infos == null || infos.isEmpty()) return null;
            String ownPkg = appCtx.getPackageName();
            StringBuilder listSb = new StringBuilder();
            java.util.Map<String, String[]> pkgMap = new java.util.HashMap<>();
            int cnt = 0;
            for (android.content.pm.ResolveInfo ri : infos) {
                if (ri == null || ri.activityInfo == null) continue;
                String pkg = ri.activityInfo.packageName;
                if (pkg == null || pkg.equals(ownPkg) || pkgMap.containsKey(pkg)) continue;
                CharSequence lbl = ri.loadLabel(pm);
                String name = lbl == null ? "" : lbl.toString().trim();
                if (name.isEmpty()) continue;
                String comp = pkg + "/" + ri.activityInfo.name;
                pkgMap.put(pkg, new String[]{name, pkg, comp});
                if (cnt < 90) {
                    if (cnt > 0) listSb.append(',');
                    listSb.append(name).append('(').append(pkg).append(')');
                    cnt++;
                }
            }
            if (pkgMap.isEmpty()) return null;

            JSONObject payload = new JSONObject();
            payload.put("model", model);
            payload.put("temperature", 0.0);
            payload.put("max_tokens", 80);
            if (url.contains("deepseek.com")) {
                payload.put("thinking", new JSONObject().put("type", "disabled"));
                payload.put("response_format", new JSONObject().put("type", "json_object"));
            }
            org.json.JSONArray msgs = new org.json.JSONArray();
            msgs.put(new JSONObject().put("role", "system").put("content",
                    "根据用户任务语义，从已安装应用列表中选出最匹配的一个应用包名。仅输出单行JSON:{\"package\":\"包名\"}；若列表中无合适应用输出{\"package\":\"\"}"));
            msgs.put(new JSONObject().put("role", "user").put("content",
                    "用户任务：" + goal + "\n已安装应用：" + listSb));
            payload.put("messages", msgs);

            java.net.HttpURLConnection conn = (java.net.HttpURLConnection) new java.net.URL(url).openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(4000);
            conn.setReadTimeout(6000);
            conn.setDoOutput(true);
            conn.setRequestProperty("Authorization", "Bearer " + key);
            conn.setRequestProperty("Content-Type", "application/json");
            try (java.io.OutputStream os = conn.getOutputStream()) {
                os.write(payload.toString().getBytes(java.nio.charset.StandardCharsets.UTF_8));
            }
            if (conn.getResponseCode() < 200 || conn.getResponseCode() >= 300) return null;
            java.io.ByteArrayOutputStream baos = new java.io.ByteArrayOutputStream();
            try (java.io.InputStream is = conn.getInputStream()) {
                byte[] buf = new byte[4096];
                int n;
                while ((n = is.read(buf)) > 0) baos.write(buf, 0, n);
            }
            JSONObject resp = new JSONObject(baos.toString("UTF-8"));
            String content = resp.optJSONArray("choices").optJSONObject(0).optJSONObject("message").optString("content", "");
            int a = content.indexOf('{'), b = content.lastIndexOf('}');
            if (a < 0 || b <= a) return null;
            String chosenPkg = new JSONObject(content.substring(a, b + 1)).optString("package", "").trim();
            return pkgMap.get(chosenPkg);
        } catch (Throwable t) {
            Log.w(TAG, "resolveTargetSemantically failed: " + t.getMessage());
            return null;
        }
    }

    // ------------------------------------------------------------------ entry

    public Result run(String goal) throws Exception {
        long t0 = SystemClock.elapsedRealtime();
        ensurePermission();
        IVdService svc = ensureService();
        // 系统级 Shizuku 直读通道：只读查询短信/通讯录/日历/通知栏时直接底层读取（~50ms、100%完整、全机型零黑屏！）
        String directType = detectDirectDataType(goal);
        if (!directType.isEmpty()) {
            trace("⚡ Shizuku 底层直读本机「" + directType + "」数据…");
            String directSummary = "";
            if ("sms".equals(directType)) {
                directSummary = tryReadSmsViaShizuku(svc, goal);
            } else {
                String range = goal.contains("今天") || goal.contains("今日") ? "today"
                        : (goal.contains("昨天") || goal.contains("昨日") ? "yesterday" : "recent");
                ShizukuDataBridge.QueryResult qr = ShizukuDataBridge.query(appCtx, directType, range, "");
                if (qr != null && qr.ok) {
                    directSummary = qr.data.isEmpty() ? qr.summary : (qr.summary + "\n" + qr.data);
                }
            }
            if (!directSummary.isEmpty()) {
                Result fastRes = new Result();
                fastRes.ok = true;
                fastRes.summary = directSummary;
                fastRes.steps = 1;
                fastRes.totalMs = SystemClock.elapsedRealtime() - t0;
                fastRes.modelUsed = "Shizuku-Direct";
                trace("✅ 底层直读完成（" + fastRes.totalMs + "ms，无黑屏限制）");
                return fastRes;
            }
        }
        int displayId = svc.createDisplay(SCREEN_W, SCREEN_H, SCREEN_DPI);
        if (displayId < 0) throw new Exception("创建虚拟屏失败");
        Log.i(TAG, "START goal=[" + goal + "] display=" + displayId + " bind+create=" + (SystemClock.elapsedRealtime() - t0) + "ms");
        progress("后台执行中…", "running");
        trace("🖥 虚拟屏 #" + displayId + " 已创建（主屏不受影响）");

        Result res = new Result();
        try {
            // 通用 App 启动：先走 0ms 本地规则解析；若为间接语义表达（如「查今天花了多少钱」「看快递」）则自动走语义模型从本机已安装应用列表匹配！
            String[] target = PhoneAgentAccessibilityService.resolveLaunchTargetForBackground(appCtx, goal);
            if (target == null) {
                trace("🧠 语义匹配本机已安装应用…");
                target = resolveTargetSemantically(goal);
            }
            if (target == null) throw new Exception("未在本机找到匹配该任务的已安装应用，无法在虚拟屏启动");
            String appLabel = target[0], appPkg = target[1], appComp = target[2];
            long tl = SystemClock.elapsedRealtime();
            String out = svc.exec("am start --display " + displayId + " -n " + appComp);
            Log.i(TAG, "LAUNCH label=[" + appLabel + "] pkg=" + appPkg + " comp=" + appComp
                    + " " + (SystemClock.elapsedRealtime() - tl) + "ms -> " + out.replace('\n', ' '));
            if (!out.startsWith("exit=0")) throw new Exception("虚拟屏启动「" + appLabel + "」失败：" + out);
            trace("🚀 已在虚拟屏启动「" + appLabel + "」");

            long tw0 = SystemClock.elapsedRealtime();
            Frame frame = waitForContent(svc, LAUNCH_WAIT_MS + STABLE_WAIT_MS);
            long launchWait = SystemClock.elapsedRealtime() - tw0;
            res.waitMsTotal += launchWait;
            res.waitCount++;
            Log.i(TAG, "LAUNCH_READY " + launchWait + "ms hasFrame=" + (frame != null && frame.jpeg != null));
            trace(frame != null && frame.jpeg != null
                    ? ("画面就绪 " + launchWait + "ms")
                    : ("⏳ 等待首帧超时（" + launchWait + "ms）"));

            List<String> history = new ArrayList<>();
            String sys = buildSystemPrompt();
            boolean done = false;
            int verifyFails = 0;
            int lastTapNx = -999, lastTapNy = -999, sameTapRepeats = 0;
            int consecutiveWaits = 0, blackScreenEvents = 0, relaunchRecoveries = 0;
            long waitBudgetUsedMs = 0L;
            long vdTaskStartMs = SystemClock.elapsedRealtime();
            int waitSteps = 0; // wait 不占用有效步数（只受累计等待预算约束）
            byte[] jpeg = frame == null ? null : frame.jpeg;
            int[] sig = frame == null ? null : frame.sig;

            // 已知 App 快捷通道：计算器算式直接按键注入（KEYCODE 数字/运算符 + 回车=等号），
            // 不走"视觉模型逐键点击"，零误点、秒出结果；读数对不上自动落回下面的视觉循环。
            if (isCalcApp(appPkg)) {
                String expr = extractArithmetic(goal);
                String expect = expr == null ? null : evalExpression(expr);
                String keys = expect == null ? null : calcKeycodes(expr);
                if (keys != null) {
                    String shownExpr = expr.replace("*", "×").replace("/", "÷");
                    long ts = SystemClock.elapsedRealtime();
                    svc.exec("input -d " + displayId + " keyevent 28"); // KEYCODE_CLEAR 先清空
                    String ko = svc.exec("input -d " + displayId + " keyevent " + keys + " 66"); // 66=ENTER 即等号
                    long execMs = SystemClock.elapsedRealtime() - ts;
                    res.execMsTotal += execMs;
                    boolean koOk = ko.startsWith("exit=0");
                    Log.i(TAG, "CALC expr=[" + expr + "] keys=[" + keys + " 66] expect=" + expect
                            + " exec=" + execMs + "ms ok=" + koOk);
                    trace("计算器快捷输入「" + shownExpr + "」｜按键注入" + execMs + "ms");
                    if (koOk) {
                        Frame fr = waitChangeAndStable(svc, sig, jpeg, TAP_WAIT_MS, STABLE_WAIT_MS);
                        res.waitMsTotal += fr.waitMs;
                        res.waitCount++;
                        jpeg = fr.jpeg;
                        sig = fr.sig;
                        if (jpeg != null && jpeg.length > 0) {
                            long tv0 = SystemClock.elapsedRealtime();
                            JSONObject vr = askVision(buildVerifySystemPrompt(), buildVerifyUserPrompt(), jpeg);
                            long vms = SystemClock.elapsedRealtime() - tv0;
                            res.verifyMsTotal += vms;
                            res.verifyCount++;
                            String readVal = vr.optString("value", "").trim();
                            boolean visible = vr.optBoolean("visible", true);
                            boolean pass = visible && valuesEqual(expect, readVal);
                            Log.i(TAG, "VERIFY step=0(calc) claimed=[" + expect + "] read=[" + readVal
                                    + "] visible=" + visible + " pass=" + pass + " " + vms + "ms");
                            if (pass) {
                                res.ok = true;
                                res.result = expect;
                                res.summary = "计算器显示 " + shownExpr + "=" + expect;
                                res.steps = 0;
                                done = true;
                            } else {
                                trace("🔍 快捷输入与屏幕读数对不上（读到「" + readVal + "」，应为 " + expect + "），改回逐键看图操作");
                                svc.exec("input -d " + displayId + " keyevent 28");
                                history.add("（已试过直接按键输入 " + expr + "，但屏幕读数对不上，请用点击方式重新操作）");
                            }
                        }
                    }
                }
            }

            for (int step = 1; step <= MAX_STEPS + waitSteps && !done; step++) {
                if (cancelled()) throw new Exception("已取消");
                if (SystemClock.elapsedRealtime() - vdTaskStartMs >= TASK_HARD_TIMEOUT_MS) {
                    Log.i(TAG, "TASK_TIMEOUT step=" + step + " 虚拟屏任务总时长超上限");
                    trace("第" + step + "步 虚拟屏任务总时长已达上限，结束");
                    res.ok = false;
                    res.summary = "任务执行超过 " + (TASK_HARD_TIMEOUT_MS / 1000L) + " 秒仍未完成，已自动结束";
                    res.steps = step;
                    done = true;
                    continue;
                }
                progress("后台执行中 · 第" + step + "步", "running");

                long shotMs = 0;
                if (jpeg == null) {
                    long ts0 = SystemClock.elapsedRealtime();
                    jpeg = svc.screenshotJpeg(60);
                    shotMs = SystemClock.elapsedRealtime() - ts0;
                    res.shotMsTotal += shotMs;
                    res.shotCount++;
                    sig = null;
                }
                if (jpeg == null || jpeg.length == 0) throw new Exception("虚拟屏截图失败");
                if (sig == null) sig = signatureOf(jpeg);
                if (allBlack(sig)) {
                    // 应用子页黑屏或按返回键把应用退出虚拟屏：先短等过场动画，仍黑屏时尝试自动重新拉起目标应用一次自恢复。
                    Frame recovered = waitForContent(svc, 1200);
                    res.waitMsTotal += recovered.waitMs;
                    res.waitCount++;
                    if (recovered.jpeg != null && recovered.jpeg.length > 0) {
                        jpeg = recovered.jpeg;
                        sig = recovered.sig != null ? recovered.sig : signatureOf(jpeg);
                    }
                    if (allBlack(sig) && step >= 2) {
                        // 子页面触发 FLAG_SECURE（如验证码/隐私详情页）导致黑屏时，先尝试返回上一页恢复可见列表，而不是直接放弃！
                        trace("🔙 第" + step + "步 检测到防截屏子页黑屏，尝试返回上一页恢复画面");
                        svc.exec("input -d " + displayId + " keyevent 4");
                        Frame backed = waitForContent(svc, 1500);
                        res.waitMsTotal += backed.waitMs;
                        res.waitCount++;
                        if (backed.jpeg != null && backed.jpeg.length > 0) {
                            jpeg = backed.jpeg;
                            sig = backed.sig != null ? backed.sig : signatureOf(jpeg);
                        }
                        if (!allBlack(sig)) {
                            history.add(step + ". （刚点进的子页面开启了系统防截屏保护 FLAG_SECURE 导致后台虚拟屏黑屏，已自动返回上一页，请基于当前可见列表直接汇总，不要再点进该防截屏子页）");
                        }
                    }
                    if (allBlack(sig) && relaunchRecoveries == 0) {
                        relaunchRecoveries++;
                        trace("🔄 第" + step + "步 虚拟屏黑屏，尝试以独立任务重新拉起「" + appLabel + "」恢复画面");
                        svc.exec("am start --display " + displayId + " --activity-multiple-task -n " + appComp);
                        Frame relaunched = waitForContent(svc, 2200);
                        res.waitMsTotal += relaunched.waitMs;
                        res.waitCount++;
                        if (relaunched.jpeg != null && relaunched.jpeg.length > 0) {
                            jpeg = relaunched.jpeg;
                            sig = relaunched.sig != null ? relaunched.sig : signatureOf(jpeg);
                        }
                        if (!allBlack(sig)) {
                            history.add(step + ". （上一步操作导致虚拟屏黑屏，已自动重新拉起「" + appLabel + "」，请改点应用内左上角返回箭头或直接搜索，不要再按系统返回键）");
                        }
                    }
                    if (allBlack(sig) || ++blackScreenEvents >= 2) {
                        Log.i(TAG, "BLACK_SCREEN_GUARD step=" + step + " events=" + blackScreenEvents + " 虚拟屏持续黑屏");
                        trace("第" + step + "步 虚拟屏持续黑屏（当前应用开启了应用锁或防截屏保护 FLAG_SECURE，系统禁止在后台虚拟屏渲染）");
                        res.ok = false;
                        res.summary = "虚拟屏画面持续黑屏（目标应用可能开启了应用锁或防截屏保护，请改用「全工具」或「前台执行」）";
                        res.steps = step;
                        done = true;
                        continue;
                    }
                }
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
                if (!"wait".equals(act)) consecutiveWaits = 0;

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
                    String outTap = svc.exec("input -d " + displayId + " tap " + px + " " + py);
                    long execMs = SystemClock.elapsedRealtime() - te0;
                    res.execMsTotal += execMs;
                    res.tapCount++;
                    boolean ok = outTap.startsWith("exit=0");
                    Log.i(TAG, "TAP step=" + step + " norm=(" + nx + "," + ny + ") px=(" + px + "," + py + ")"
                            + " exec=" + execMs + "ms ok=" + ok);
                    trace("第" + step + "步 点(" + px + "," + py + ")｜看图" + shotMs + "ms·思考" + llmMs + "ms·注入" + execMs + "ms"
                            + (thought.isEmpty() ? "" : "｜" + thought));
                    history.add(step + ". 点(" + Math.round(nx) + "," + Math.round(ny) + ")"
                            + (thought.isEmpty() ? "" : " " + thought));
                    int inx = (int) Math.round(nx), iny = (int) Math.round(ny);
                    if (Math.abs(inx - lastTapNx) <= 25 && Math.abs(iny - lastTapNy) <= 25) sameTapRepeats++;
                    else { sameTapRepeats = 1; lastTapNx = inx; lastTapNy = iny; }
                    if (sameTapRepeats >= 3) {
                        history.add(step + ". ⚠️ 同一位置已连点 " + sameTapRepeats + " 次，可能点错或没效果：立刻换策略（清空重来/换按键/换位置），不要再点这里");
                    }
                    if (sameTapRepeats >= 5) {
                        Log.i(TAG, "LOOP_GUARD step=" + step + " 同一位置连续点击 " + sameTapRepeats + " 次无进展");
                        res.ok = false;
                        res.summary = "同一位置连续点击无进展";
                        res.steps = step;
                        done = true;
                        continue;
                    }
                    Frame next = waitChangeAndStable(svc, sig, jpeg, TAP_WAIT_MS, STABLE_WAIT_MS);
                    res.waitMsTotal += next.waitMs;
                    res.waitCount++;
                    jpeg = next.jpeg;
                    sig = next.sig;
                    Log.i(TAG, "WAIT step=" + step + " " + next.waitMs + "ms changed=" + next.changed);
                } else if ("type".equals(act)) {
                    String text = plan.optString("text", "").trim();
                    if (text.isEmpty()) {
                        history.add(step + ". （输入内容为空，已跳过）");
                        continue;
                    }
                    boolean hasNonAscii = false;
                    for (int ci = 0; ci < text.length(); ci++) if (text.charAt(ci) > 127) { hasNonAscii = true; break; }
                    if (hasNonAscii) {
                        // 虚拟屏的 input 注入不支持中文（input text 对非 ASCII 直接失败）。
                        // 双通道写剪贴板：优先本 App 写剪贴板，若本 App 不在前台则通过 Shizuku shell 写入系统剪贴板，再发 KEYCODE_PASTE(279) 粘贴。
                        boolean clipOk = setClipboardText(text);
                        if (!clipOk) {
                            String outClip = svc.exec("cmd clipboard set text " + shellQuote(text));
                            clipOk = outClip != null && outClip.startsWith("exit=0");
                        }
                        if (clipOk) {
                            long tp0 = SystemClock.elapsedRealtime();
                            String outPaste = svc.exec("input -d " + displayId + " keyevent 279");
                            long execMs = SystemClock.elapsedRealtime() - tp0;
                            res.execMsTotal += execMs;
                            res.typeCount++;
                            boolean ok = outPaste.startsWith("exit=0");
                            Log.i(TAG, "TYPE_PASTE step=" + step + " text=[" + text + "] exec=" + execMs + "ms ok=" + ok);
                            trace("第" + step + "步 粘贴「" + text + "」｜注入" + execMs + "ms" + (thought.isEmpty() ? "" : "｜" + thought));
                            history.add(step + ". 粘贴输入「" + text + "」" + (ok ? "" : "（失败）") + (thought.isEmpty() ? "" : " " + thought));
                            Frame next = waitChangeAndStable(svc, sig, jpeg, TAP_WAIT_MS, STABLE_WAIT_MS);
                            res.waitMsTotal += next.waitMs;
                            res.waitCount++;
                            jpeg = next.jpeg;
                            sig = next.sig;
                            if (!next.changed) {
                                Log.i(TAG, "TYPE_PASTE_RETRY step=" + step + " 粘贴后画面无变化，提示先点输入框");
                                trace("第" + step + "步 粘贴未生效（输入框可能未聚焦，继续尝试聚焦）");
                                history.add(step + ". ⚠️ 粘贴未生效：输入框可能未聚焦！请先点击输入框正中央唤出光标后再重试一次 type");
                            }
                        } else {
                            Log.i(TAG, "TYPE_ABORT step=" + step + " text=[" + text + "] 写剪贴板失败");
                            trace("第" + step + "步 输入「" + text + "」：写入系统剪贴板失败");
                            res.ok = false;
                            res.summary = "虚拟屏无法粘贴中文";
                            res.steps = step;
                            done = true;
                        }
                        continue;
                    }
                    long te0 = SystemClock.elapsedRealtime();
                    // 实测：input keyevent 进不了虚拟屏里的输入框；input text 能进但一次发整串会乱序
                    // （"nfc" 变成 "fcn"），所以逐字符发送、字符之间留 90ms，单字符不会被重排。
                    boolean ok = true;
                    for (int ci = 0; ci < text.length(); ci++) {
                        String ch = String.valueOf(text.charAt(ci));
                        String outCh = svc.exec("input -d " + displayId + " text " + shellQuote(" ".equals(ch) ? "%s" : ch));
                        if (!outCh.startsWith("exit=0")) ok = false;
                        if (ci < text.length() - 1) SystemClock.sleep(90);
                    }
                    long execMs = SystemClock.elapsedRealtime() - te0;
                    res.execMsTotal += execMs;
                    res.typeCount++;
                    Log.i(TAG, "TYPE step=" + step + " text=[" + text + "] exec=" + execMs + "ms ok=" + ok);
                    trace("第" + step + "步 输入「" + text + "」｜注入" + execMs + "ms" + (thought.isEmpty() ? "" : "｜" + thought));
                    history.add(step + ". 输入「" + text + "」" + (ok ? "" : "（失败）")
                            + (thought.isEmpty() ? "" : " " + thought));
                    Frame next = waitChangeAndStable(svc, sig, jpeg, TAP_WAIT_MS, STABLE_WAIT_MS);
                    res.waitMsTotal += next.waitMs;
                    res.waitCount++;
                    jpeg = next.jpeg;
                    sig = next.sig;
                } else if ("scroll_down".equals(act) || "scroll_up".equals(act) || "swipe".equals(act)) {
                    int x1, y1, x2, y2;
                    if ("scroll_down".equals(act)) {
                        x1 = SCREEN_W / 2; y1 = (int) (SCREEN_H * 0.74); x2 = SCREEN_W / 2; y2 = (int) (SCREEN_H * 0.26);
                    } else if ("scroll_up".equals(act)) {
                        x1 = SCREEN_W / 2; y1 = (int) (SCREEN_H * 0.26); x2 = SCREEN_W / 2; y2 = (int) (SCREEN_H * 0.74);
                    } else {
                        x1 = (int) Math.round(Math.max(0, Math.min(1000, plan.optDouble("x1", 500))) * SCREEN_W / 1000.0);
                        y1 = (int) Math.round(Math.max(0, Math.min(1000, plan.optDouble("y1", 720))) * SCREEN_H / 1000.0);
                        x2 = (int) Math.round(Math.max(0, Math.min(1000, plan.optDouble("x2", 500))) * SCREEN_W / 1000.0);
                        y2 = (int) Math.round(Math.max(0, Math.min(1000, plan.optDouble("y2", 280))) * SCREEN_H / 1000.0);
                    }
                    long te0 = SystemClock.elapsedRealtime();
                    String outSw = svc.exec("input -d " + displayId + " swipe " + x1 + " " + y1 + " " + x2 + " " + y2 + " 320");
                    long execMs = SystemClock.elapsedRealtime() - te0;
                    res.execMsTotal += execMs;
                    res.tapCount++;
                    trace("第" + step + "步 滑动(" + act + ")｜看图" + shotMs + "ms·思考" + llmMs + "ms·注入" + execMs + "ms"
                            + (thought.isEmpty() ? "" : "｜" + thought));
                    history.add(step + ". 滑动 " + act + (thought.isEmpty() ? "" : " " + thought));
                    Frame next = waitChangeAndStable(svc, sig, jpeg, TAP_WAIT_MS, STABLE_WAIT_MS);
                    res.waitMsTotal += next.waitMs;
                    res.waitCount++;
                    jpeg = next.jpeg;
                    sig = next.sig;
                } else if ("launch".equals(act)) {
                    String nextApp = plan.optString("app", plan.optString("text", "")).trim();
                    String[] nextTarget = nextApp.isEmpty() ? null
                            : PhoneAgentAccessibilityService.resolveLaunchTargetForBackground(appCtx, "打开" + nextApp);
                    if (nextTarget == null && !nextApp.isEmpty()) nextTarget = resolveTargetSemantically("打开" + nextApp);
                    if (nextTarget != null) {
                        appLabel = nextTarget[0]; appPkg = nextTarget[1]; appComp = nextTarget[2];
                        svc.exec("am start --display " + displayId + " --activity-multiple-task -n " + appComp);
                        trace("第" + step + "步 虚拟屏切换启动「" + appLabel + "」");
                        history.add(step + ". 启动「" + appLabel + "」");
                        Frame next = waitForContent(svc, LAUNCH_WAIT_MS + STABLE_WAIT_MS);
                        res.waitMsTotal += next.waitMs;
                        res.waitCount++;
                        jpeg = next.jpeg;
                        sig = next.sig;
                    } else {
                        history.add(step + ". （未找到应用「" + nextApp + "」，已跳过）");
                    }
                } else if ("key".equals(act) || "back".equals(act)) {
                    String key = "back".equals(act) ? "KEYCODE_BACK" : plan.optString("key", "KEYCODE_ENTER").trim();
                    if (!key.matches("[A-Za-z0-9_]+")) key = "KEYCODE_ENTER";
                    long te0 = SystemClock.elapsedRealtime();
                    String outKey = svc.exec("input -d " + displayId + " keyevent " + key);
                    long execMs = SystemClock.elapsedRealtime() - te0;
                    res.execMsTotal += execMs;
                    res.tapCount++;
                    boolean ok = outKey.startsWith("exit=0");
                    Log.i(TAG, "KEY step=" + step + " key=" + key + " exec=" + execMs + "ms ok=" + ok);
                    trace("第" + step + "步 按键 " + key + "｜注入" + execMs + "ms" + (thought.isEmpty() ? "" : "｜" + thought));
                    history.add(step + ". 按键 " + key + (thought.isEmpty() ? "" : " " + thought));
                    Frame next = waitChangeAndStable(svc, sig, jpeg, TAP_WAIT_MS, STABLE_WAIT_MS);
                    res.waitMsTotal += next.waitMs;
                    res.waitCount++;
                    jpeg = next.jpeg;
                    sig = next.sig;
                } else if ("wait".equals(act)) {
                    consecutiveWaits++;
                    long reqWait = plan.optLong("ms", 0L);
                    if (reqWait <= 0L) reqWait = 2000L;              // 兼容旧模型不传 ms：默认等 2 秒
                    reqWait = Math.max(300L, Math.min(WAIT_ONCE_MAX_MS, reqWait));
                    long remain = Math.max(0L, WAIT_BUDGET_MS - waitBudgetUsedMs);
                    trace("第" + step + "步 等待界面｜" + (thought.isEmpty() ? "" : thought) + "（" + reqWait + "ms，累计 " + ((waitBudgetUsedMs + reqWait) / 1000L) + "/" + (WAIT_BUDGET_MS / 1000L) + "s）");
                    history.add(step + ". 等待" + (thought.isEmpty() ? "" : " " + thought));
                    waitSteps++; // 等待不计入有效步数
                    if (remain <= 0L) {
                        Log.i(TAG, "WAIT_BUDGET_EXCEEDED step=" + step + " 累计等待已超上限");
                        trace("第" + step + "步 等待预算用尽，结束任务");
                        res.ok = false;
                        res.summary = "累计等待已达上限 " + (WAIT_BUDGET_MS / 1000L) + " 秒，页面仍未推进（等待超上限）";
                        res.steps = step;
                        done = true;
                        continue;
                    }
                    if (reqWait > remain) reqWait = remain;
                    waitBudgetUsedMs += reqWait;
                    Frame next = waitChangeAndStable(svc, sig, jpeg, reqWait, STABLE_WAIT_MS);
                    res.waitMsTotal += next.waitMs;
                    res.waitCount++;
                    jpeg = next.jpeg;
                    sig = next.sig;
                } else if ("finish".equals(act)) {
                    String claimed = plan.optString("result", "").trim();
                    boolean verified = true;
                    // 只有"数字型结果"才做读数校验（防看错/看错小数/千分位）；非数字结果（如"设置已打开"）不做数字校验，
                    // 否则校验模型读不到数字会一律驳回，纯属误伤。
                    boolean numericClaim = isNumericClaim(claimed);
                    if (!claimed.isEmpty() && !numericClaim) {
                        Log.i(TAG, "SKIPVERIFY step=" + step + " claimed=[" + claimed + "] 非数字结果不校验读数");
                    }
                    if (!claimed.isEmpty() && numericClaim) {
                        // 结果校验：同一帧再问一次模型"屏幕上显示的是什么"（不给它看声称的答案，避免被带偏）
                        long tv0 = SystemClock.elapsedRealtime();
                        JSONObject vr = askVision(buildVerifySystemPrompt(), buildVerifyUserPrompt(), jpeg);
                        long vms = SystemClock.elapsedRealtime() - tv0;
                        res.verifyMsTotal += vms;
                        res.verifyCount++;
                        String readVal = vr.optString("value", "").trim();
                        boolean visible = vr.optBoolean("visible", true);
                        verified = visible && numbersMatch(claimed, readVal);
                        Log.i(TAG, "VERIFY step=" + step + " claimed=[" + claimed + "] read=[" + readVal
                                + "] visible=" + visible + " pass=" + verified + " " + vms + "ms");
                        if (!verified) {
                            verifyFails++;
                            String note = readVal.isEmpty() || !visible
                                    ? "屏幕读数校验未通过：没读到数字"
                                    : ("屏幕读数校验未通过：屏幕显示的是「" + readVal + "」，不是「" + claimed + "」");
                            trace("🔍 " + note);
                            history.add(step + ". finish 被驳回：" + note + "，请重新核对屏幕后再操作");
                            if (verifyFails >= MAX_VERIFY_FAILS) {
                                res.ok = false;
                                res.summary = note;
                                res.steps = step;
                                done = true;
                            }
                            continue;
                        }
                    }
                    res.ok = plan.optBoolean("ok", true);
                    res.result = claimed;
                    String sum = plan.optString("summary", "").trim();
                    if (sum.isEmpty()) sum = res.result.isEmpty() ? "已完成" : ("完成，结果 " + res.result);
                    else if (!res.result.isEmpty() && !sum.contains(res.result)) sum = sum + "，结果 " + res.result;
                    res.summary = sum;
                    res.steps = step;
                    done = true;
                    trace(claimed.isEmpty() ? "✅ 完成" : (numericClaim ? "✅ 已校验屏幕读数：" + claimed : "✅ 完成：" + claimed));
                } else if ("fail".equals(act)) {
                    res.ok = false;
                    res.summary = plan.optString("summary", "模型判断无法完成").trim();
                    res.steps = step;
                    done = true;
                } else {
                    history.add(step + ". （无法识别的动作 " + act + "，已跳过）");
                    SystemClock.sleep(250);
                }
            }
            if (!done) {
                res.ok = false;
                res.summary = "超过最大步数仍未完成";
                res.steps = MAX_STEPS;
            }
            res.totalMs = SystemClock.elapsedRealtime() - t0;
            Log.i(TAG, "DONE ok=" + res.ok + " result=[" + res.result + "] summary=[" + res.summary + "]"
                    + " steps=" + res.steps + " taps=" + res.tapCount + " types=" + res.typeCount
                    + " total=" + res.totalMs + "ms"
                    + " shotAvg=" + avg(res.shotMsTotal, res.shotCount) + "ms"
                    + " llmAvg=" + avg(res.llmMsTotal, res.llmCount) + "ms"
                    + " execAvg=" + avg(res.execMsTotal, res.tapCount + res.typeCount) + "ms"
                    + " waitAvg=" + avg(res.waitMsTotal, res.waitCount) + "ms"
                    + " verifyAvg=" + avg(res.verifyMsTotal, res.verifyCount) + "ms"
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

    // ------------------------------------------------------- screen-change waits

    private static final class Frame {
        final byte[] jpeg;
        final int[] sig;
        final long waitMs;
        final boolean changed;
        Frame(byte[] j, int[] s, long w, boolean c) { jpeg = j; sig = s; waitMs = w; changed = c; }
    }

    /** SIG_W x SIG_H 亮度网格签名（解码后降采样，仅用于判断画面是否变化/稳定）。 */
    private static int[] signatureOf(byte[] jpeg) {
        if (jpeg == null || jpeg.length == 0) return null;
        try {
            BitmapFactory.Options o = new BitmapFactory.Options();
            o.inSampleSize = 8;
            o.inPreferredConfig = Bitmap.Config.RGB_565;
            Bitmap bmp = BitmapFactory.decodeByteArray(jpeg, 0, jpeg.length, o);
            if (bmp == null) return null;
            int bw = bmp.getWidth(), bh = bmp.getHeight();
            if (bw <= 0 || bh <= 0) { bmp.recycle(); return null; }
            long[] sum = new long[SIG_SIZE];
            int[] cnt = new int[SIG_SIZE];
            int[] row = new int[bw];
            for (int y = 0; y < bh; y++) {
                bmp.getPixels(row, 0, bw, 0, y, bw, 1);
                int gy = Math.min(SIG_H - 1, y * SIG_H / bh);
                for (int x = 0; x < bw; x++) {
                    int p = row[x];
                    int r = (p >> 16) & 0xff, g = (p >> 8) & 0xff, b = p & 0xff;
                    int lum = (r * 30 + g * 59 + b * 11) / 100;
                    int gx = Math.min(SIG_W - 1, x * SIG_W / bw);
                    int idx = gy * SIG_W + gx;
                    sum[idx] += lum;
                    cnt[idx]++;
                }
            }
            int[] sig = new int[SIG_SIZE];
            for (int i = 0; i < sig.length; i++) sig[i] = cnt[i] == 0 ? 0 : (int) (sum[i] / cnt[i]);
            bmp.recycle();
            return sig;
        } catch (Throwable t) {
            return null;
        }
    }

    private static int sigDiff(int[] a, int[] b) {
        if (a == null || b == null) return SIG_SIZE;
        int n = Math.min(a.length, b.length);
        int d = 0;
        for (int i = 0; i < n; i++) if (Math.abs(a[i] - b[i]) > CELL_LUM_DIFF) d++;
        return d;
    }

    private static boolean allBlack(int[] sig) {
        if (sig == null) return true;
        int max = 0;
        for (int v : sig) if (v > max) max = v;
        return max < 8;
    }

    /**
     * 注入动作后：轮询截图，画面一变（差异格子 >= CHANGE_CELLS）且连续两帧落定（<= STABLE_CELLS）
     * 立即返回该帧给下一步复用（省掉再截一次图）。超时返回最后一帧。waitMs 为本次等待耗时。
     */
    private Frame waitChangeAndStable(IVdService svc, int[] baseSig, byte[] baseJpeg, long changeTimeoutMs, long stableTimeoutMs) {
        long t0 = SystemClock.elapsedRealtime();
        long changeDeadline = t0 + changeTimeoutMs;
        long hardDeadline = changeDeadline + stableTimeoutMs;
        byte[] lastJpeg = baseJpeg;
        int[] lastSig = baseSig;
        byte[] curJpeg = null;
        int[] curSig = null;
        boolean changed = false;
        while (!cancelled() && SystemClock.elapsedRealtime() < hardDeadline) {
            byte[] j = null;
            try { j = svc.screenshotJpeg(60); } catch (Throwable ignored) { }
            if (j != null && j.length > 0) {
                int[] s;
                if (lastJpeg != null && Arrays.equals(j, lastJpeg)) s = lastSig;
                else s = signatureOf(j);
                if (s != null) {
                    if (!changed) {
                        if (sigDiff(baseSig, s) >= CHANGE_CELLS) {
                            changed = true;
                            curJpeg = j;
                            curSig = s;
                        }
                        lastJpeg = j;
                        lastSig = s;
                        if (!changed && SystemClock.elapsedRealtime() >= changeDeadline) break;
                    } else {
                        if (sigDiff(curSig, s) <= STABLE_CELLS) {
                            return new Frame(j, s, SystemClock.elapsedRealtime() - t0, true);
                        }
                        curJpeg = j;
                        curSig = s;
                        lastJpeg = j;
                        lastSig = s;
                    }
                }
            }
            SystemClock.sleep(40);
        }
        long w = SystemClock.elapsedRealtime() - t0;
        if (curJpeg != null) return new Frame(curJpeg, curSig, w, true);
        if (lastJpeg != null && lastSig != null) return new Frame(lastJpeg, lastSig, w, false);
        return new Frame(null, null, w, false);
    }

    /** 启动 App 后：等到画面不再是全黑（内容画出来了）并且连续两帧稳定。 */
    private Frame waitForContent(IVdService svc, long maxWaitMs) {
        long t0 = SystemClock.elapsedRealtime();
        long deadline = t0 + maxWaitMs;
        byte[] lastJpeg = null;
        int[] lastSig = null;
        boolean sawContent = false;
        while (!cancelled() && SystemClock.elapsedRealtime() < deadline) {
            byte[] j = null;
            try { j = svc.screenshotJpeg(60); } catch (Throwable ignored) { }
            if (j != null && j.length > 0) {
                int[] s;
                if (lastJpeg != null && Arrays.equals(j, lastJpeg)) s = lastSig;
                else s = signatureOf(j);
                if (s != null) {
                    boolean content = !allBlack(s);
                    if (content) {
                        if (sawContent && sigDiff(lastSig, s) <= SETTLE_CELLS) {
                            return new Frame(j, s, SystemClock.elapsedRealtime() - t0, true);
                        }
                        sawContent = true;
                    }
                    lastJpeg = j;
                    lastSig = s;
                }
            }
            SystemClock.sleep(40);
        }
        long w = SystemClock.elapsedRealtime() - t0;
        Log.i(TAG, "LAUNCH_STABLE timeout " + w + "ms sawContent=" + sawContent);
        if (lastJpeg != null) return new Frame(lastJpeg, lastSig, w, sawContent);
        return new Frame(null, null, w, false);
    }

    // -------------------------------------------------------------- result verify

    /** 取字符串里最后一个数字（去掉千分位逗号）。"144÷12=12" -> "12"，"14,141" -> "14141"。 */
    private static String lastNumber(String s) {
        if (s == null) return "";
        String t = s.replace(",", "").replace("，", "");
        Matcher m = Pattern.compile("\\d+(?:\\.\\d+)?").matcher(t);
        String last = "";
        while (m.find()) last = m.group();
        return last;
    }

    /** 是否"纯数值结果"（如 56 / 1,234.5 / 144÷12=12 / 8×7=56）：去掉数字、运算符和常见单位后无其他文字。 */
    private static boolean isNumericClaim(String s) {
        if (s == null) return false;
        String t = s.replaceAll("[\\s,，]", "");
        if (lastNumber(t).isEmpty()) return false;
        String rest = t.replaceAll("[0-9.]", "").replaceAll("[+\\-×*÷/=≈?%xX]", "");
        rest = rest.replaceAll("(个|元|次|度|分|秒|米|厘米|公里|km|cm|mm|kg|g|ml|L|℃)", "");
        return rest.isEmpty();
    }

    private static boolean numbersMatch(String claimed, String readValue) {
        if (readValue == null || readValue.trim().isEmpty()) return false;
        String c = lastNumber(claimed);
        if (c.isEmpty()) return true; // 非数字结果：屏幕有可读内容即可
        String r = lastNumber(readValue);
        return !r.isEmpty() && c.equals(r);
    }

    // ------------------------------------------------------------- input helpers

    /** 已知计算器类 App（包名含 calculator/calc）。 */
    static boolean isCalcApp(String pkg) {
        if (pkg == null) return false;
        String p = pkg.toLowerCase();
        return p.contains("calculator") || p.contains("calc");
    }

    /** 从"打开计算器算 144÷12"这类目标里抠出纯算式（只接受 数字 + - * / . ( )），拿不到返回 null。 */
    static String extractArithmetic(String goal) {
        if (goal == null) return null;
        String g = stripBackendMarker(goal);
        int idx = -1;
        for (int i = g.length() - 1; i >= 0; i--) {
            char c = g.charAt(i);
            if (c == '算' || c == '=' || c == '：' || c == ':') { idx = i; break; }
        }
        String tail = idx >= 0 ? g.substring(idx + 1) : g;
        int i = 0;
        while (i < tail.length() && !(tail.charAt(i) >= '0' && tail.charAt(i) <= '9') && tail.charAt(i) != '(' && tail.charAt(i) != '（') i++;
        tail = tail.substring(i);
        StringBuilder sb = new StringBuilder();
        for (int k = 0; k < tail.length(); k++) {
            char c = tail.charAt(k);
            if (c == ' ') continue;
            if (c == '×' || c == 'x' || c == 'X' || c == '✕' || c == '*') { sb.append('*'); continue; }
            if (c == '÷' || c == '/') { sb.append('/'); continue; }
            if (c == '（' || c == '(') { sb.append('('); continue; }
            if (c == '）' || c == ')') { sb.append(')'); continue; }
            if (c == '－' || c == '—' || c == '-') { sb.append('-'); continue; }
            if (c == '＋' || c == '+') { sb.append('+'); continue; }
            if (c == '。' || c == '.') { sb.append('.'); continue; }
            if (c >= '0' && c <= '9') { sb.append(c); continue; }
            break;
        }
        String expr = sb.toString().trim();
        if (expr.length() < 3 || expr.length() > 40) return null;
        boolean hasDigit = false, hasOp = false;
        for (int k = 0; k < expr.length(); k++) {
            char c = expr.charAt(k);
            if (c >= '0' && c <= '9') hasDigit = true;
            if (c == '+' || c == '-' || c == '*' || c == '/') hasOp = true;
        }
        return (hasDigit && hasOp) ? expr : null;
    }

    /** 算式 -> 回车/等号前的 keycode 序列（数字 7..16，+ 81，- 69，* 17，/ 76，. 56）；含括号返回 null（计算器不认键码）。 */
    private static String calcKeycodes(String expr) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < expr.length(); i++) {
            char c = expr.charAt(i);
            int kc;
            if (c >= '0' && c <= '9') kc = 7 + (c - '0');
            else if (c == '+') kc = 81;
            else if (c == '-') kc = 69;
            else if (c == '*') kc = 17;
            else if (c == '/') kc = 76;
            else if (c == '.') kc = 56;
            else return null; // 实测三星计算器不认 KEYCODE_LEFT/RIGHT_BRACKET 与 NUMPAD 括号，带括号的算式不走快捷通道
            if (sb.length() > 0) sb.append(' ');
            sb.append(kc);
        }
        return sb.length() == 0 ? null : sb.toString();
    }

    /** 本地算出算式的期望结果（四则运算+括号，整数/最多 10 位小数；除零等非法算式返回 null）。 */
    static String evalExpression(String expr) {
        try {
            double v = new ExprParser(expr).parseAll();
            if (Double.isNaN(v) || Double.isInfinite(v) || Math.abs(v) >= 1e15) return null;
            if (Math.abs(v - Math.rint(v)) < 1e-9) return String.valueOf((long) Math.rint(v));
            String t = String.format(java.util.Locale.US, "%.10f", v);
            t = t.replaceAll("0+$", "");
            if (t.endsWith(".")) t = t.substring(0, t.length() - 1);
            return t;
        } catch (Throwable t) {
            return null;
        }
    }

    private static final class ExprParser {
        final String s;
        int pos;
        ExprParser(String s) { this.s = s; }
        double parseAll() {
            double v = parseSum();
            if (pos != s.length()) throw new RuntimeException("bad expr");
            return v;
        }
        double parseSum() {
            double v = parseProduct();
            while (pos < s.length()) {
                char c = s.charAt(pos);
                if (c == '+') { pos++; v += parseProduct(); }
                else if (c == '-') { pos++; v -= parseProduct(); }
                else break;
            }
            return v;
        }
        double parseProduct() {
            double v = parseUnary();
            while (pos < s.length()) {
                char c = s.charAt(pos);
                if (c == '*') { pos++; v *= parseUnary(); }
                else if (c == '/') {
                    pos++;
                    double d = parseUnary();
                    if (d == 0) throw new RuntimeException("div0");
                    v /= d;
                } else break;
            }
            return v;
        }
        double parseUnary() {
            if (pos < s.length() && s.charAt(pos) == '-') { pos++; return -parseUnary(); }
            if (pos < s.length() && s.charAt(pos) == '+') { pos++; return parseUnary(); }
            return parsePrimary();
        }
        double parsePrimary() {
            if (pos < s.length() && s.charAt(pos) == '(') {
                pos++;
                double v = parseSum();
                if (pos >= s.length() || s.charAt(pos) != ')') throw new RuntimeException("paren");
                pos++;
                return v;
            }
            int st = pos;
            while (pos < s.length() && ((s.charAt(pos) >= '0' && s.charAt(pos) <= '9') || s.charAt(pos) == '.')) pos++;
            if (pos == st) throw new RuntimeException("num");
            return Double.parseDouble(s.substring(st, pos));
        }
    }

    /** 比较期望值（本地算出）与屏幕读数（视觉读回）：数值相等，或小数近似相等。 */
    private static boolean valuesEqual(String expect, String readValue) {
        if (readValue == null || readValue.trim().isEmpty()) return false;
        String r = lastNumber(readValue);
        if (r.isEmpty()) return false;
        if (numbersMatch(expect, readValue)) return true;
        try {
            double a = Double.parseDouble(expect), b = Double.parseDouble(r);
            return Math.abs(a - b) <= 1e-6 * Math.max(1.0, Math.abs(a));
        } catch (Throwable t) {
            return false;
        }
    }

    /** 写系统剪贴板（供虚拟屏输入框粘贴中文用）。App 不在前台没有输入焦点时会被系统拒绝，返回 false。 */
    private boolean setClipboardText(String text) {
        final java.util.concurrent.CountDownLatch latch = new java.util.concurrent.CountDownLatch(1);
        final java.util.concurrent.atomic.AtomicBoolean ok = new java.util.concurrent.atomic.AtomicBoolean(false);
        try {
            new android.os.Handler(android.os.Looper.getMainLooper()).post(() -> {
                try {
                    ClipboardManager cm = (ClipboardManager) appCtx.getSystemService(Context.CLIPBOARD_SERVICE);
                    if (cm != null) {
                        cm.setPrimaryClip(ClipData.newPlainText("vd_input", text));
                        ok.set(true);
                    }
                } catch (Throwable t) {
                    Log.i(TAG, "CLIPBOARD_FAIL " + t);
                } finally {
                    latch.countDown();
                }
            });
            latch.await(1500L, java.util.concurrent.TimeUnit.MILLISECONDS);
            return ok.get();
        } catch (Throwable t) {
            Log.i(TAG, "CLIPBOARD_FAIL " + t);
            return false;
        }
    }

    private static String shellQuote(String s) {
        return "'" + (s == null ? "" : s.replace("'", "'\\''")) + "'";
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
                + "滑动列表：{\"action\":\"scroll_down\",\"thought\":\"10字内\"} / {\"action\":\"scroll_up\",\"thought\":\"10字内\"} / {\"action\":\"swipe\",\"x1\":500,\"y1\":750,\"x2\":500,\"y2\":250,\"thought\":\"10字内\"}\n"
                + "切换应用：{\"action\":\"launch\",\"app\":\"应用名\",\"thought\":\"10字内\"}\n"
                + "输入文字：{\"action\":\"type\",\"text\":\"要输入的内容\",\"thought\":\"10字内\"}（先点中输入框；英文数字直接输，中文会自动粘贴）\n"
                + "按键：{\"action\":\"key\",\"key\":\"KEYCODE_ENTER\",\"thought\":\"10字内\"}；返回：{\"action\":\"back\",\"thought\":\"10字内\"}\n"
                + "等待：{\"action\":\"wait\",\"ms\":3000,\"thought\":\"10字内\"}（加载页/转圈/读条时用，ms 为本次等待毫秒数，建议 1000~5000，单次上限 5000；累计等待上限约 60 秒）\n"
                + "完成：{\"action\":\"finish\",\"result\":\"读到的结果\",\"summary\":\"一句话说明（含结果）\",\"thought\":\"10字内\"}\n"
                + "失败：{\"action\":\"fail\",\"summary\":\"原因\",\"thought\":\"10字内\"}\n"
                + "规则：\n"
                + "1. 每轮只做一个动作，下一轮会给你最新截图。\n"
                + "2. 看图找按钮中心，坐标必须落在按钮中央；点完画面会立刻刷新，不要重复点同一个按钮。\n"
                + "3. 计算器类任务：先点数字，再点运算符，再点等号；逐位核对输入的每个数字。按错/多按/漏按时：点 C 或 AC 清空，再把整条算式从头重新输入一遍；不要猜退格键的位置（退格图标一般在显示区右侧，没把握就别点）。\n"
                + "4. 同一个位置不要连续点两次以上——点了之后画面没有朝目标前进，就换键或换思路（清空重来/返回/点别处）。\n"
                + "5. 只有截图里已经显示结果后，才输出 finish 并把结果填到 result（finish 会再校验一次屏幕读数，对不上会被驳回）。\n"
                + "6. 不要假设没显示的内容；目标里的“（后台）”表示在虚拟屏执行，忽略它。\n"
                + "7. 虚拟屏里没有系统桌面，尽量不要按 KEYCODE_BACK（在应用首页按返回键会直接关闭应用导致黑屏）；需要返回上一页时优先点击页面左上角的应用内返回箭头。\n";
    }

    private static String buildVerifySystemPrompt() {
        return "你是屏幕读数校验员。只根据截图读出屏幕显示区当前直接显示的内容（例如计算器显示的结果数字），不要心算、不要推测。\n"
                + "只输出一行 JSON：{\"value\":\"屏幕上显示的结果原文\",\"visible\":true}\n"
                + "如果屏幕上没有可读的数字结果，输出 {\"value\":\"\",\"visible\":false}。";
    }

    private static String buildVerifyUserPrompt() {
        return "请读出屏幕当前显示的结果：";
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

    /** 识别只读系统数据查询类型（短信/通讯录/日历/通知栏），走 Shizuku 50ms 底层直读彻底规避虚拟屏黑屏与厂商差异。 */
    static String detectDirectDataType(String goal) {
        if (goal == null || goal.trim().isEmpty()) return "";
        if (isReadOnlySmsGoal(goal)) return "sms";
        String g = goal.trim();
        String stripped = g.replaceAll("(?:不要|别|勿|请勿|禁止|无需|不用)[^，,。；;]{0,24}", "");
        if (stripped.matches("(?is).*(?:添加|新建|创建|修改|编辑|删除|清空|删掉|拨打|打电话|发消息|发送).*")) return "";
        if (!g.matches("(?is).*(?:查|看|读|汇总|总结|整理|列出|有哪些|最近|今天|明天|本周|电话|号码|日程|安排|通知).*")) return "";
        if (g.matches("(?is).*(?:通讯录|联系人|电话号码|手机号).*") && !g.contains("微信") && !g.toLowerCase().contains("qq")) return "contacts";
        if (g.matches("(?is).*(?:日历|日程|会议安排|行程).*")) return "calendar";
        if (g.matches("(?is).*(?:通知栏|系统通知|未读通知|收到的通知).*")) return "notifications";
        return "";
    }

    private static String normalizeChatUrl(String raw) {
        if (raw == null) return "";
        String s = raw.trim().replaceAll("/+$", "");
        if (s.isEmpty()) return "";
        if (s.endsWith("/chat/completions")) return s;
        if (s.endsWith("/v1") || s.endsWith("/v4")) return s + "/chat/completions";
        return s + "/v1/chat/completions";
    }

    private JSONObject askVision(String sys, String user, byte[] jpeg) throws Exception {
        String b64 = Base64.encodeToString(jpeg, Base64.NO_WRAP);
        // 单主选架构（无任何备用层）：开启「自定义控机大脑」走自定义视觉模型，关闭默认走内置免费智谱 glm-4v-flash
        android.content.SharedPreferences cb = appCtx.getSharedPreferences("pocket_custom_brain", Context.MODE_PRIVATE);
        if (cb.getBoolean("enabled", false)) {
            String vUrl = normalizeChatUrl(cb.getString("visionUrl", ""));
            String vKey = cb.getString("visionKey", "").trim();
            String vModel = cb.getString("visionModel", "").trim();
            if (vUrl.isEmpty() || vKey.isEmpty() || vModel.isEmpty()) {
                throw new Exception("已开启自定义控机大脑，请先在设置中补全视觉模型（接口地址、密钥和模型），纯文本模型无法识别截图");
            }
            lastModel = "自定义:" + vModel;
            int mode = vUrl.contains("deepseek.com") ? 0 : 1;
            return postPlan(vUrl, vKey, vModel, sys, user, b64, mode);
        }
        if (BuildConfig.ZHIPU_KEY == null || BuildConfig.ZHIPU_KEY.isEmpty()) {
            throw new Exception("未内置智谱密钥，请在设置中开启自定义控机大脑");
        }
        lastModel = "ZP-4V";
        return postPlan(ZP_URL, BuildConfig.ZHIPU_KEY, ZP_VISION_MODEL, sys, user, b64, 1);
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

    /** Shizuku 服务进程是否在运行（binder 可用）。 */
    public static boolean shizukuRunning() {
        try { return Shizuku.pingBinder(); } catch (Throwable t) { return false; }
    }

    /** 本应用是否已获得 Shizuku 授权。 */
    public static boolean shizukuGranted() {
        try {
            return Shizuku.pingBinder() && Shizuku.checkSelfPermission() == PackageManager.PERMISSION_GRANTED;
        } catch (Throwable t) { return false; }
    }

    /** 设置页预授权用：在主线程弹系统授权框，阻塞等待结果（最多 timeoutSec 秒）。 */
    public static boolean requestShizukuPermissionBlocking(int timeoutSec) {
        try {
            if (!Shizuku.pingBinder()) return false;
            if (Shizuku.checkSelfPermission() == PackageManager.PERMISSION_GRANTED) return true;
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
                latch.await(Math.max(1, timeoutSec), TimeUnit.SECONDS);
            } finally {
                Shizuku.removeRequestPermissionResultListener(l);
            }
            return Shizuku.checkSelfPermission() == PackageManager.PERMISSION_GRANTED;
        } catch (Throwable t) {
            Log.w(TAG, "requestShizukuPermissionBlocking failed: " + t);
            return false;
        }
    }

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
