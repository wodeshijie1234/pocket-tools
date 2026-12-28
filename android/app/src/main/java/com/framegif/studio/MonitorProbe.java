package com.framegif.studio;

import org.json.JSONArray;
import org.json.JSONObject;
import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.InterruptedIOException;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;

/** The background probe has no Activity or WebView dependency. */
final class MonitorProbe {
    private static final ScheduledExecutorService CLOCK = Executors.newSingleThreadScheduledExecutor(r -> {
        Thread thread = new Thread(r, "monitor-deadline");
        thread.setDaemon(true);
        return thread;
    });

    static final class Operation {
        volatile boolean cancelled;
        volatile boolean expired;
        volatile HttpURLConnection connection;
        void cancel() { cancelled = true; disconnect(); }
        void disconnect() { HttpURLConnection c = connection; if (c != null) c.disconnect(); }
        void check() throws InterruptedIOException {
            if (cancelled || expired || Thread.currentThread().isInterrupted()) throw new InterruptedIOException();
        }
    }

    static JSONObject run(JSONObject service, Operation operation) throws Exception {
        long start = System.nanoTime();
        int timeout = Math.max(2000, Math.min(120000, service.optInt("timeoutMs", 20000)));
        int status = 0;
        long latency = 0;
        boolean model = "ai".equals(service.optString("kind"));
        String measurement = model ? "elapsed" : "ttfb";
        ModelStream.Timing timing = new ModelStream.Timing();
        ScheduledFuture<?> deadline = CLOCK.schedule(() -> {
            operation.expired = true;
            operation.disconnect();
        }, timeout, TimeUnit.MILLISECONDS);
        try {
            operation.check();
            URL target = new URL(service.optString("url"));
            if (!("https".equals(target.getProtocol()) || "http".equals(target.getProtocol())) || target.getUserInfo() != null) {
                throw new IllegalArgumentException("Invalid endpoint");
            }
            HttpURLConnection connection = (HttpURLConnection) target.openConnection();
            operation.connection = connection;
            connection.setConnectTimeout(timeout);
            connection.setReadTimeout(timeout);
            connection.setInstanceFollowRedirects(!model);
            connection.setUseCaches(false);
            connection.setRequestProperty("User-Agent", "PocketMonitor/1.33 (Android)");
            String method = model ? "POST" : service.optString("method", "GET").toUpperCase(Locale.ROOT);
            if (!("GET".equals(method) || "HEAD".equals(method) || "POST".equals(method))) throw new IllegalArgumentException();
            connection.setRequestMethod(method);
            if (model) {
                String key = service.optString("apiKey").trim().replaceFirst("(?i)^Bearer\\s+", "");
                if (key.isEmpty() || service.optString("model").trim().isEmpty()) throw new IllegalArgumentException();
                connection.setRequestProperty("Authorization", "Bearer " + key);
                connection.setRequestProperty("Content-Type", "application/json");
                connection.setRequestProperty("Accept", "text/event-stream");
                byte[] body = new JSONObject().put("model", service.optString("model"))
                    .put("messages", new JSONArray().put(new JSONObject().put("role", "user").put("content", "Reply with only the word OK")))
                    .put("stream", true).toString().getBytes(StandardCharsets.UTF_8);
                connection.setDoOutput(true);
                connection.setFixedLengthStreamingMode(body.length);
                try (OutputStream out = connection.getOutputStream()) { operation.check(); out.write(body); }
            }
            operation.check();
            status = connection.getResponseCode();
            latency = elapsed(start);
            timing.headerMs = latency;
            if (status < 200 || status >= 300) return sample(false, status, latency, "HTTP " + status, measurement, timing, start);
            if (!model) {
                String keyword = service.optString("keyword");
                boolean ok = true;
                if (!keyword.isEmpty() && !"HEAD".equals(method)) {
                    try (InputStream in = connection.getInputStream()) {
                        ok = read(in, operation, 524288).contains(keyword);
                    }
                }
                operation.check();
                return sample(ok, status, latency, "HTTP " + status + (ok ? "" : " · 未匹配关键字"), measurement, timing, start);
            }
            boolean output = false;
            ModelStream.Events events = new ModelStream.Events();
            try (BufferedReader reader = new BufferedReader(new InputStreamReader(connection.getInputStream(), StandardCharsets.UTF_8))) {
                String line;
                while ((line = reader.readLine()) != null) {
                    operation.check();
                    String data = events.line(line);
                    if (data != null && !data.isEmpty()) {
                        if ("[DONE]".equals(data)) break;
                        JSONObject chunk = new JSONObject(data);
                        if (chunk.has("error") || "error".equals(chunk.optString("type"))) {
                            return sample(false, status, timing.firstMs > 0 ? timing.firstMs : elapsed(start), "模型返回错误",
                                timing.firstMs > 0 ? "ttft" : "elapsed", timing, start);
                        }
                        timing.accept(chunk, elapsed(start));
                        if (timing.firstMs > 0) {
                            operation.check();
                            return sample(true, status, timing.firstMs, "模型首字响应正常", "ttft", timing, start);
                        }
                    }
                }
            }
            String tail = events.finish();
            if (tail != null && !tail.isEmpty() && !"[DONE]".equals(tail)) {
                JSONObject chunk = new JSONObject(tail);
                if (chunk.has("error") || "error".equals(chunk.optString("type"))) {
                    return sample(false, status, timing.firstMs > 0 ? timing.firstMs : elapsed(start), "模型返回错误",
                        timing.firstMs > 0 ? "ttft" : "elapsed", timing, start);
                }
                timing.accept(chunk, elapsed(start));
            }
            output = timing.firstMs > 0;
            latency = output ? timing.firstMs : elapsed(start);
            measurement = output ? "ttft" : "elapsed";
            if (!events.sawData && events.fallback.length() > 0) {
                JSONObject response = new JSONObject(events.fallback.toString());
                output = !response.has("error") && hasOutput(response);
                latency = elapsed(start); measurement = "response";
            }
            operation.check();
            return sample(output, status, output ? latency : elapsed(start), output ? "模型响应正常" : "未收到有效的模型回复", measurement, timing, start);
        } catch (Exception error) {
            if (operation.cancelled || Thread.currentThread().isInterrupted()) throw new InterruptedIOException("Cancelled");
            boolean timedOut = operation.expired || error instanceof java.net.SocketTimeoutException;
            return sample(false, status, timing.firstMs > 0 ? timing.firstMs : elapsed(start), timedOut ? "巡检超时" : "巡检请求失败",
                model && timing.firstMs > 0 ? "ttft" : measurement, timing, start);
        } finally {
            deadline.cancel(false);
            operation.disconnect();
            operation.connection = null;
        }
    }

    private static String read(InputStream in, Operation operation, int limit) throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream(); byte[] buffer = new byte[4096];
        int count;
        while (out.size() < limit && (count = in.read(buffer, 0, Math.min(buffer.length, limit - out.size()))) != -1) {
            operation.check(); out.write(buffer, 0, count);
        }
        return out.toString(StandardCharsets.UTF_8.name());
    }

    static boolean hasOutput(JSONObject response) {
        ModelStream.Timing timing = new ModelStream.Timing();
        timing.accept(response, 1);
        return timing.firstMs > 0;
    }

    private static long elapsed(long start) { return Math.max(1, (System.nanoTime() - start) / 1000000L); }
    private static JSONObject sample(boolean ok, int status, long latency, String note, String measurement,
        ModelStream.Timing timing, long start) throws Exception {
        return timing.addTo(new JSONObject().put("ok", ok).put("status", status).put("latencyMs", latency)
            .put("timingVersion", 2).put("totalMs", elapsed(start)).put("note", note).put("measurement", measurement)
            .put("probeMode", "first-output")
            .put("ts", System.currentTimeMillis()).put("source", "background"));
    }
}
