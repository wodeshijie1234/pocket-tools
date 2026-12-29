package com.framegif.studio;

import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

@CapacitorPlugin(name = "NetProbe")
public class NetProbePlugin extends Plugin {

    private static final int MAX_BODY_BYTES = 524288;
    // 进行中的流式对话请求数。
    private static final java.util.concurrent.atomic.AtomicInteger liveStreams = new java.util.concurrent.atomic.AtomicInteger();
    public static boolean hasActiveStream() { return liveStreams.get() > 0; }
    // 前台运行时不需要保活；只有 App 切到后台且还有流在跑时，才由 MainActivity 挂前台服务（见 MainActivity.onPause/onStop）。
    // 最后一个流结束时（不论前台后台）立即释放前台服务。
    private void releaseStreamKeepAlive() {
        try {
            android.content.Context ctx = getContext();
            if (ctx != null) ChatStreamKeepAliveService.release(ctx);
        } catch (Throwable ignored) {}
    }
    private final ExecutorService pool = Executors.newCachedThreadPool();
    private final ConcurrentHashMap<String, HttpURLConnection> activeStreams = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, Boolean> abortedIds = new ConcurrentHashMap<>();
    private static final ScheduledExecutorService CLOCK = Executors.newSingleThreadScheduledExecutor(task -> {
        Thread thread = new Thread(task, "probe-deadline");
        thread.setDaemon(true);
        return thread;
    });

    private final class TimedCall {
        final long started = System.nanoTime();
        final PluginCall call;
        final int timeoutMs;
        final boolean bounded;
        final AtomicBoolean resolved = new AtomicBoolean();
        volatile HttpURLConnection connection;
        volatile int status;
        volatile boolean expired;
        final ModelStream.Timing timing = new ModelStream.Timing();
        ScheduledFuture<?> timer;

        TimedCall(PluginCall call, int timeoutMs, boolean bounded) {
            this.call = call;
            this.timeoutMs = timeoutMs;
            this.bounded = bounded;
            if (bounded) timer = CLOCK.schedule(this::expire, timeoutMs, TimeUnit.MILLISECONDS);
        }
        int elapsed() { return (int) ((System.nanoTime() - started) / 1_000_000L); }
        void attach(HttpURLConnection value) throws java.io.InterruptedIOException {
            connection = value;
            check();
        }
        void check() throws java.io.InterruptedIOException {
            if (bounded && elapsed() >= timeoutMs) expire();
            if (expired) throw new java.io.InterruptedIOException("Probe deadline expired");
        }
        void expire() {
            if (!resolved.compareAndSet(false, true)) return;
            expired = true;
            int elapsedMs = elapsed();
            JSObject result = new JSObject().put("ok", false).put("status", status)
                .put("ttfbMs", timing.headerMs).put("totalMs", elapsedMs)
                .put("body", "").put("errorKind", "timeout").put("error", "连接超时");
            timing.addTo(result);
            call.resolve(result);
            // Some implementations block in disconnect until an active read exits.
            // Never let that delay resolving this call or other requests' timers.
            HttpURLConnection value = connection;
            if (value != null) pool.execute(value::disconnect);
        }
        void resolve(JSObject result) {
            if (bounded && elapsed() >= timeoutMs) expire();
            if (!resolved.compareAndSet(false, true)) return;
            close();
            timing.addTo(result);
            call.resolve(result);
        }
        void close() { if (timer != null) timer.cancel(false); }
    }

    private static void applyHeaders(HttpURLConnection conn, JSObject headers) {
        boolean hasUa = false;
        if (headers != null) {
            Iterator<String> keys = headers.keys();
            while (keys.hasNext()) {
                String k = keys.next();
                if (k == null || k.isEmpty()) continue;
                String v = headers.optString(k, "");
                if ("user-agent".equalsIgnoreCase(k)) hasUa = true;
                conn.setRequestProperty(k, v);
            }
        }
        if (!hasUa) {
            conn.setRequestProperty("User-Agent", "PocketMonitor/1.33 (Android)");
        }
    }

    private static String readLimited(InputStream stream, int limit) throws Exception {
        if (stream == null) return "";
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[4096];
        int read;
        int total = 0;
        while ((read = stream.read(buf)) != -1) {
            int keep = Math.min(read, limit - total);
            if (keep > 0) {
                bos.write(buf, 0, keep);
                total += keep;
            }
            if (total >= limit) break;
        }
        return new String(bos.toByteArray(), StandardCharsets.UTF_8);
    }

    @PluginMethod
    public void request(PluginCall call) {
        final String urlStr = call.getString("url", "").trim();
        final String method = call.getString("method", "GET").trim().toUpperCase(Locale.ROOT);
        final JSObject headers = call.getObject("headers", new JSObject());
        final String body = call.getString("body", null);
        final int timeoutMs = Math.max(1500, Math.min(420000, call.getInt("timeoutMs", 15000)));
        final int maxBodyBytes = Math.max(4096, Math.min(20 * 1024 * 1024, call.getInt("maxBodyBytes", MAX_BODY_BYTES)));
        final Boolean followRedirectsOpt = call.getBoolean("followRedirects", null);

        if (urlStr.isEmpty()) {
            call.resolve(new JSObject().put("ok", false).put("status", 0).put("ttfbMs", 0).put("totalMs", 0).put("body", "").put("error", "URL 不能为空"));
            return;
        }

        final TimedCall deadline = new TimedCall(call, timeoutMs, true);
        pool.execute(() -> {
            long t0 = deadline.started;
            HttpURLConnection conn = null;
            try {
                URL url = new URL(urlStr);
                conn = (HttpURLConnection) url.openConnection();
                deadline.attach(conn);
                boolean follow = followRedirectsOpt != null ? followRedirectsOpt : !headers.has("Authorization");
                conn.setInstanceFollowRedirects(follow);
                conn.setConnectTimeout(timeoutMs);
                conn.setReadTimeout(timeoutMs);
                conn.setUseCaches(false);
                conn.setRequestMethod(method);
                applyHeaders(conn, headers);

                if (body != null && !body.isEmpty() && ("POST".equals(method) || "PUT".equals(method) || "PATCH".equals(method))) {
                    conn.setDoOutput(true);
                    byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
                    conn.setFixedLengthStreamingMode(bytes.length);
                    try (OutputStream os = conn.getOutputStream()) {
                        os.write(bytes);
                        os.flush();
                    }
                }

                int status = conn.getResponseCode();
                deadline.status = status;
                deadline.check();
                int ttfbMs = (int) ((System.nanoTime() - t0) / 1_000_000L);
                deadline.timing.headerMs = ttfbMs;
                InputStream in = null;
                try {
                    in = (status >= 200 && status < 400) ? conn.getInputStream() : conn.getErrorStream();
                } catch (Exception ignored) {
                    if (conn != null) in = conn.getErrorStream();
                }
                String respBody = "";
                if (!"HEAD".equals(method) && in != null) {
                    try (InputStream closeable = in) {
                        respBody = readLimited(closeable, maxBodyBytes);
                    }
                }
                int totalMs = (int) ((System.nanoTime() - t0) / 1_000_000L);

                JSObject respHeaders = new JSObject();
                Map<String, List<String>> map = conn.getHeaderFields();
                if (map != null) {
                    for (Map.Entry<String, List<String>> entry : map.entrySet()) {
                        if (entry.getKey() != null && entry.getValue() != null && !entry.getValue().isEmpty()) {
                            respHeaders.put(entry.getKey().toLowerCase(Locale.ROOT), entry.getValue().get(0));
                        }
                    }
                }

                deadline.resolve(new JSObject()
                    .put("ok", status >= 200 && status < 300)
                    .put("status", status)
                    .put("finalUrl", conn.getURL() != null ? conn.getURL().toString() : urlStr)
                    .put("ttfbMs", ttfbMs)
                    .put("totalMs", totalMs)
                    .put("body", respBody)
                    .put("headers", respHeaders)
                    .put("error", ""));
            } catch (Exception e) {
                int elapsed = (int) ((System.nanoTime() - t0) / 1_000_000L);
                String msg = e instanceof java.net.SocketTimeoutException ? "连接超时" : e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName();
                deadline.resolve(new JSObject()
                    .put("ok", false)
                    .put("status", 0)
                    .put("ttfbMs", elapsed)
                    .put("totalMs", elapsed)
                    .put("body", "")
                    .put("error", msg));
            } finally {
                deadline.close();
                if (conn != null) conn.disconnect();
            }
        });
    }

    @PluginMethod
    public void requestMultipart(PluginCall call) {
        final String urlStr = call.getString("url", "").trim();
        final JSObject headers = call.getObject("headers", new JSObject());
        final JSObject fields = call.getObject("fields", new JSObject());
        final String fileField = call.getString("fileField", "image");
        final String fileName = call.getString("fileName", "frame1.png");
        final String fileMime = call.getString("fileMime", "image/png");
        final String fileBase64 = call.getString("fileBase64", "");
        final int timeoutMs = Math.max(5000, Math.min(180000, call.getInt("timeoutMs", 120000)));
        final int maxBodyBytes = Math.max(4096, Math.min(20 * 1024 * 1024, call.getInt("maxBodyBytes", 16 * 1024 * 1024)));

        if (urlStr.isEmpty()) {
            call.resolve(new JSObject().put("ok", false).put("status", 0).put("ttfbMs", 0).put("totalMs", 0).put("body", "").put("error", "URL 不能为空"));
            return;
        }

        final TimedCall deadline = new TimedCall(call, timeoutMs, true);
        pool.execute(() -> {
            long t0 = deadline.started;
            HttpURLConnection conn = null;
            try {
                String boundary = "----PocketForm" + System.nanoTime();
                ByteArrayOutputStream payload = new ByteArrayOutputStream();
                byte[] crlf = "\r\n".getBytes(StandardCharsets.UTF_8);

                if (fields != null) {
                    Iterator<String> keys = fields.keys();
                    while (keys.hasNext()) {
                        String k = keys.next();
                        if (k == null || k.isEmpty()) continue;
                        String v = fields.optString(k, "");
                        payload.write(("--" + boundary + "\r\n").getBytes(StandardCharsets.UTF_8));
                        payload.write(("Content-Disposition: form-data; name=\"" + k + "\"\r\n\r\n").getBytes(StandardCharsets.UTF_8));
                        payload.write(v.getBytes(StandardCharsets.UTF_8));
                        payload.write(crlf);
                    }
                }
                if (fileBase64 != null && !fileBase64.isEmpty()) {
                    byte[] fileBytes = Base64.decode(fileBase64, Base64.DEFAULT);
                    payload.write(("--" + boundary + "\r\n").getBytes(StandardCharsets.UTF_8));
                    payload.write(("Content-Disposition: form-data; name=\"" + fileField + "\"; filename=\"" + fileName + "\"\r\n").getBytes(StandardCharsets.UTF_8));
                    payload.write(("Content-Type: " + fileMime + "\r\n\r\n").getBytes(StandardCharsets.UTF_8));
                    payload.write(fileBytes);
                    payload.write(crlf);
                }
                payload.write(("--" + boundary + "--\r\n").getBytes(StandardCharsets.UTF_8));
                byte[] bytes = payload.toByteArray();

                URL url = new URL(urlStr);
                conn = (HttpURLConnection) url.openConnection();
                deadline.attach(conn);
                conn.setInstanceFollowRedirects(!headers.has("Authorization"));
                conn.setConnectTimeout(timeoutMs);
                conn.setReadTimeout(timeoutMs);
                conn.setUseCaches(false);
                conn.setRequestMethod("POST");
                applyHeaders(conn, headers);
                conn.setRequestProperty("Content-Type", "multipart/form-data; boundary=" + boundary);
                conn.setDoOutput(true);
                conn.setFixedLengthStreamingMode(bytes.length);
                try (OutputStream os = conn.getOutputStream()) {
                    os.write(bytes);
                    os.flush();
                }

                int status = conn.getResponseCode();
                deadline.status = status;
                deadline.check();
                int ttfbMs = (int) ((System.nanoTime() - t0) / 1_000_000L);
                deadline.timing.headerMs = ttfbMs;
                InputStream in = null;
                try {
                    in = (status >= 200 && status < 400) ? conn.getInputStream() : conn.getErrorStream();
                } catch (Exception ignored) {
                    if (conn != null) in = conn.getErrorStream();
                }
                String respBody = "";
                if (in != null) {
                    try (InputStream closeable = in) {
                        respBody = readLimited(closeable, maxBodyBytes);
                    }
                }
                int totalMs = (int) ((System.nanoTime() - t0) / 1_000_000L);
                deadline.resolve(new JSObject()
                    .put("ok", status >= 200 && status < 300)
                    .put("status", status)
                    .put("ttfbMs", ttfbMs)
                    .put("totalMs", totalMs)
                    .put("body", respBody)
                    .put("error", ""));
            } catch (Exception e) {
                int elapsed = (int) ((System.nanoTime() - t0) / 1_000_000L);
                String msg = e instanceof java.net.SocketTimeoutException ? "连接超时" : e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName();
                deadline.resolve(new JSObject()
                    .put("ok", false)
                    .put("status", 0)
                    .put("ttfbMs", elapsed)
                    .put("totalMs", elapsed)
                    .put("body", "")
                    .put("error", msg));
            } finally {
                deadline.close();
                if (conn != null) conn.disconnect();
            }
        });
    }

    @PluginMethod
    public void downloadBinary(PluginCall call) {
        final String urlStr = call.getString("url", "").trim();
        final JSObject headers = call.getObject("headers", new JSObject());
        final int timeoutMs = Math.max(5000, Math.min(420000, call.getInt("timeoutMs", 180000)));
        final int maxBytes = Math.max(65536, Math.min(32 * 1024 * 1024, call.getInt("maxBytes", 20 * 1024 * 1024)));

        if (urlStr.isEmpty()) {
            call.resolve(new JSObject().put("ok", false).put("status", 0).put("error", "下载地址为空"));
            return;
        }
        final TimedCall deadline = new TimedCall(call, timeoutMs, true);
        pool.execute(() -> {
            long t0 = deadline.started;
            HttpURLConnection conn = null;
            try {
                URL url = new URL(urlStr);
                conn = (HttpURLConnection) url.openConnection();
                deadline.attach(conn);
                conn.setInstanceFollowRedirects(!headers.has("Authorization"));
                conn.setConnectTimeout(timeoutMs);
                conn.setReadTimeout(timeoutMs);
                conn.setUseCaches(false);
                conn.setRequestMethod("GET");
                applyHeaders(conn, headers);

                int status = conn.getResponseCode();
                deadline.status = status;
                deadline.check();
                String contentType = conn.getContentType() != null ? conn.getContentType() : "application/octet-stream";
                InputStream in = (status >= 200 && status < 400) ? conn.getInputStream() : conn.getErrorStream();
                ByteArrayOutputStream bos = new ByteArrayOutputStream();
                if (in != null) {
                    try (InputStream closeable = in) {
                        byte[] buf = new byte[8192];
                        int read;
                        int total = 0;
                        while ((read = closeable.read(buf)) != -1) {
                            deadline.check();
                            int keep = Math.min(read, maxBytes - total);
                            if (keep > 0) {
                                bos.write(buf, 0, keep);
                                total += keep;
                            }
                            if (total >= maxBytes) break;
                        }
                    }
                }
                byte[] data = bos.toByteArray();
                int totalMs = (int) ((System.nanoTime() - t0) / 1_000_000L);
                if (status >= 200 && status < 300) {
                    String b64 = Base64.encodeToString(data, Base64.NO_WRAP);
                    deadline.resolve(new JSObject()
                        .put("ok", true)
                        .put("status", status)
                        .put("contentType", contentType)
                        .put("bytes", data.length)
                        .put("totalMs", totalMs)
                        .put("base64", b64)
                        .put("error", ""));
                } else {
                    String errText = new String(data, 0, Math.min(data.length, 400), StandardCharsets.UTF_8);
                    deadline.resolve(new JSObject()
                        .put("ok", false)
                        .put("status", status)
                        .put("contentType", contentType)
                        .put("bytes", data.length)
                        .put("totalMs", totalMs)
                        .put("base64", "")
                        .put("error", errText.isEmpty() ? ("HTTP " + status) : errText));
                }
            } catch (Exception e) {
                int elapsed = (int) ((System.nanoTime() - t0) / 1_000_000L);
                String msg = e instanceof java.net.SocketTimeoutException ? "下载超时" : (e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName());
                deadline.resolve(new JSObject().put("ok", false).put("status", 0).put("totalMs", elapsed).put("base64", "").put("error", msg));
            } finally {
                deadline.close();
                if (conn != null) conn.disconnect();
            }
        });
    }

    @PluginMethod
    public void downloadToCache(PluginCall call) {
        final String urlStr = call.getString("url", "").trim();
        final JSObject headers = call.getObject("headers", new JSObject());
        final String filename = call.getString("filename", "media-" + System.currentTimeMillis() + ".mp4").replaceAll("[^a-zA-Z0-9._-]", "_");
        final int timeoutMs = Math.max(5000, Math.min(420000, call.getInt("timeoutMs", 240000)));

        if (urlStr.isEmpty()) {
            call.resolve(new JSObject().put("ok", false).put("status", 0).put("error", "下载地址为空"));
            return;
        }
        final TimedCall deadline = new TimedCall(call, timeoutMs, true);
        pool.execute(() -> {
            long t0 = deadline.started;
            HttpURLConnection conn = null;
            try {
                URL url = new URL(urlStr);
                conn = (HttpURLConnection) url.openConnection();
                deadline.attach(conn);
                conn.setInstanceFollowRedirects(!headers.has("Authorization"));
                conn.setConnectTimeout(timeoutMs);
                conn.setReadTimeout(timeoutMs);
                conn.setUseCaches(false);
                conn.setRequestMethod("GET");
                applyHeaders(conn, headers);

                int status = conn.getResponseCode();
                deadline.status = status;
                deadline.check();
                String contentType = conn.getContentType() != null ? conn.getContentType() : "video/mp4";
                if (status < 200 || status >= 300) {
                    String errBody = readLimited(conn.getErrorStream(), 512);
                    deadline.resolve(new JSObject().put("ok", false).put("status", status).put("error", errBody.isEmpty() ? ("HTTP " + status) : errBody));
                    return;
                }
                java.io.File outDir = new java.io.File(getContext().getCacheDir(), "docstudio-out");
                if (!outDir.exists()) outDir.mkdirs();
                java.io.File outFile = new java.io.File(outDir, filename);
                long total = 0;
                try (InputStream in = conn.getInputStream(); java.io.FileOutputStream fos = new java.io.FileOutputStream(outFile)) {
                    byte[] buf = new byte[16384];
                    int read;
                    while ((read = in.read(buf)) != -1) {
                        deadline.check();
                        fos.write(buf, 0, read);
                        total += read;
                    }
                    fos.flush();
                }
                int totalMs = (int) ((System.nanoTime() - t0) / 1_000_000L);
                deadline.resolve(new JSObject()
                    .put("ok", true)
                    .put("status", status)
                    .put("contentType", contentType)
                    .put("bytes", total)
                    .put("totalMs", totalMs)
                    .put("filePath", outFile.getAbsolutePath())
                    .put("error", ""));
            } catch (Exception e) {
                int elapsed = (int) ((System.nanoTime() - t0) / 1_000_000L);
                String msg = e instanceof java.net.SocketTimeoutException ? "视频下载超时" : (e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName());
                deadline.resolve(new JSObject().put("ok", false).put("status", 0).put("totalMs", elapsed).put("error", msg));
            } finally {
                deadline.close();
                if (conn != null) conn.disconnect();
            }
        });
    }

    @PluginMethod
    public void streamChat(PluginCall call) {
        final String requestId = call.getString("requestId", String.valueOf(System.nanoTime()));
        final String urlStr = call.getString("url", "").trim();
        final String method = call.getString("method", "POST").trim().toUpperCase(Locale.ROOT);
        final JSObject headers = call.getObject("headers", new JSObject());
        final String body = call.getString("body", "");
        final int timeoutMs = Math.max(2000, Math.min(300000, call.getInt("timeoutMs", 60000)));
        final boolean totalTimeout = call.getBoolean("totalTimeout", true);
        final boolean stopAtFirstOutput = call.getBoolean("stopAtFirstOutput", false);

        if (urlStr.isEmpty()) {
            call.resolve(new JSObject().put("ok", false).put("status", 0).put("ttftMs", 0).put("totalMs", 0).put("error", "接口地址为空"));
            return;
        }

        final TimedCall deadline = new TimedCall(call, timeoutMs, totalTimeout);
        pool.execute(() -> {
            long t0 = deadline.started;
            HttpURLConnection conn = null;
            int status = 0;
            liveStreams.incrementAndGet();
            try {
                URL url = new URL(urlStr);
                conn = (HttpURLConnection) url.openConnection();
                deadline.attach(conn);
                activeStreams.put(requestId, conn);
                if (abortedIds.containsKey(requestId)) throw new java.io.InterruptedIOException();
                conn.setInstanceFollowRedirects(!headers.has("Authorization"));
                conn.setConnectTimeout(Math.min(timeoutMs, 20000));
                conn.setReadTimeout(timeoutMs);
                conn.setUseCaches(false);
                conn.setRequestMethod(method);
                applyHeaders(conn, headers);

                if (body != null && !body.isEmpty()) {
                    conn.setDoOutput(true);
                    byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
                    conn.setFixedLengthStreamingMode(bytes.length);
                    try (OutputStream os = conn.getOutputStream()) {
                        os.write(bytes);
                        os.flush();
                    }
                }

                status = conn.getResponseCode();
                deadline.status = status;
                deadline.check();
                int headerMs = (int) ((System.nanoTime() - t0) / 1_000_000L);
                deadline.timing.headerMs = headerMs;

                if (status < 200 || status >= 300) {
                    String errBody = "";
                    try (InputStream err = conn.getErrorStream()) {
                        errBody = readLimited(err, 65536);
                    } catch (Exception ignored) {}
                    int totalMs = (int) ((System.nanoTime() - t0) / 1_000_000L);
                    deadline.resolve(new JSObject()
                        .put("ok", false)
                        .put("status", status)
                        .put("ttftMs", headerMs)
                        .put("totalMs", totalMs)
                        .put("errorBody", errBody)
                        .put("error", "HTTP " + status));
                    return;
                }

                ModelStream.Events events = new ModelStream.Events(Integer.MAX_VALUE);
                try (BufferedReader reader = new BufferedReader(new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8))) {
                    String line;
                    while ((line = reader.readLine()) != null) {
                        deadline.check();
                        if (Boolean.TRUE.equals(abortedIds.get(requestId))) break;
                        int nowMs = (int) ((System.nanoTime() - t0) / 1_000_000L);
                        String payload = events.line(line);
                        if (payload == null || payload.isEmpty()) continue;
                        emitChunk(requestId, payload, nowMs, deadline);
                        if (stopAtFirstOutput && resolveProbe(deadline, status, payload)) return;
                        if ("[DONE]".equals(payload)) break;
                    }
                }
                String tail = events.finish();
                if (tail != null && !tail.isEmpty()) {
                    emitChunk(requestId, tail, deadline.elapsed(), deadline);
                    if (stopAtFirstOutput && resolveProbe(deadline, status, tail)) return;
                }

                int totalMs = (int) ((System.nanoTime() - t0) / 1_000_000L);
                boolean wasAborted = Boolean.TRUE.equals(abortedIds.remove(requestId));
                deadline.resolve(new JSObject()
                    .put("ok", true)
                    .put("status", status)
                    .put("totalMs", totalMs)
                    .put("aborted", wasAborted)
                    .put("rawFallback", events.sawData ? "" : events.fallback.substring(0, Math.min(262144, events.fallback.length())))
                    .put("error", ""));
            } catch (Exception e) {
                int elapsed = (int) ((System.nanoTime() - t0) / 1_000_000L);
                boolean wasAborted = Boolean.TRUE.equals(abortedIds.remove(requestId));
                String msg = wasAborted ? "已停止生成" : e instanceof java.net.SocketTimeoutException ? "连接超时" : (e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName());
                deadline.resolve(new JSObject()
                    .put("ok", wasAborted)
                        .put("status", status)
                        .put("errorKind", e instanceof java.net.SocketTimeoutException ? "timeout" : "network")
                        .put("ttftMs", elapsed)
                    .put("totalMs", elapsed)
                    .put("aborted", wasAborted)
                    .put("error", wasAborted ? "" : msg));
            } finally {
                liveStreams.decrementAndGet();
                if (liveStreams.get() <= 0) releaseStreamKeepAlive();
                deadline.close();
                activeStreams.remove(requestId);
                abortedIds.remove(requestId);
                if (conn != null) conn.disconnect();
            }
        });
    }

    private void emitChunk(String requestId, String payload, int elapsed, TimedCall deadline) {
        if (!"[DONE]".equals(payload)) {
            try { deadline.timing.accept(new org.json.JSONObject(payload), elapsed); }
            catch (org.json.JSONException ignored) { /* The bridge handles malformed events. */ }
        }
        notifyListeners("streamChunk", new JSObject().put("requestId", requestId)
            .put("data", payload).put("elapsedMs", elapsed));
    }

    private boolean resolveProbe(TimedCall deadline, int status, String payload) {
        if (deadline.timing.firstMs > 0) {
            // Resolve before closing the stream. A slow tail is irrelevant to TTFT.
            deadline.resolve(new JSObject().put("ok", true).put("status", status)
                .put("totalMs", deadline.elapsed()).put("aborted", false)
                .put("probeMode", "first-output").put("firstOutputPayload", payload));
            return true;
        }
        try {
            org.json.JSONObject chunk = new org.json.JSONObject(payload);
            if (chunk.has("error") || "error".equals(chunk.optString("type"))) {
                deadline.resolve(new JSObject().put("ok", false).put("status", status)
                    .put("totalMs", deadline.elapsed()).put("errorKind", "model")
                    .put("error", "模型返回错误").put("errorBody", payload));
                return true;
            }
        } catch (org.json.JSONException ignored) { /* Not a model error event. */ }
        return false;
    }

    @PluginMethod
    public void abortStream(PluginCall call) {
        final String requestId = call.getString("requestId", "");
        if (!requestId.isEmpty()) {
            abortedIds.put(requestId, Boolean.TRUE);
            final HttpURLConnection conn = activeStreams.remove(requestId);
            if (conn != null) {
                pool.execute(conn::disconnect);
            }
        }
        call.resolve(new JSObject().put("aborted", true));
    }
}
