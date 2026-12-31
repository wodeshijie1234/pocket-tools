package com.framegif.studio;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/**
 * 云端语音听写（SiliconFlow SenseVoiceSmall）：不依赖系统语音引擎，用于全机型兜底。
 */
final class DictationStt {
    private static final String STT_URL = "https://api.siliconflow.cn/v1/audio/transcriptions";
    private static final String STT_MODEL = "FunAudioLLM/SenseVoiceSmall";

    private DictationStt() {}

    static String transcribe(byte[] wav) throws Exception {
        String key = BuildConfig.SILICONFLOW_KEY == null ? "" : BuildConfig.SILICONFLOW_KEY.trim();
        if (key.isEmpty()) throw new Exception("听写服务未配置");
        String boundary = "----PocketDict" + System.currentTimeMillis();
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(STT_URL).openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(8000);
            conn.setReadTimeout(15000);
            conn.setDoOutput(true);
            conn.setRequestProperty("Connection", "close");
            conn.setRequestProperty("Authorization", "Bearer " + key);
            conn.setRequestProperty("Content-Type", "multipart/form-data; boundary=" + boundary);

            ByteArrayOutputStream body = new ByteArrayOutputStream(wav.length + 512);
            body.write(("--" + boundary + "\r\n").getBytes(StandardCharsets.UTF_8));
            body.write("Content-Disposition: form-data; name=\"model\"\r\n\r\n".getBytes(StandardCharsets.UTF_8));
            body.write((STT_MODEL + "\r\n").getBytes(StandardCharsets.UTF_8));
            body.write(("--" + boundary + "\r\n").getBytes(StandardCharsets.UTF_8));
            body.write("Content-Disposition: form-data; name=\"file\"; filename=\"speech.wav\"\r\n".getBytes(StandardCharsets.UTF_8));
            body.write("Content-Type: audio/wav\r\n\r\n".getBytes(StandardCharsets.UTF_8));
            body.write(wav);
            body.write(("\r\n--" + boundary + "--\r\n").getBytes(StandardCharsets.UTF_8));
            byte[] bytes = body.toByteArray();
            conn.setFixedLengthStreamingMode(bytes.length);
            try (OutputStream os = conn.getOutputStream()) {
                os.write(bytes);
            }
            int code = conn.getResponseCode();
            InputStream is = code >= 200 && code < 300 ? conn.getInputStream() : conn.getErrorStream();
            String resp = readAll(is);
            if (code < 200 || code >= 300) throw new Exception("HTTP " + code);
            JSONObject obj = new JSONObject(resp);
            String raw = obj.optString("text", obj.optString("result", ""));
            return raw.replaceAll("<\\|[^|>]+\\|>", "").replaceAll("\\s+", " ").trim();
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static String readAll(InputStream is) throws Exception {
        if (is == null) return "";
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[4096];
        int n;
        while ((n = is.read(buf)) > 0) out.write(buf, 0, n);
        try { is.close(); } catch (Throwable ignored) {}
        return out.toString("UTF-8");
    }
}
