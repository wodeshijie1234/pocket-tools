package com.framegif.studio;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.GZIPInputStream;
import org.json.JSONArray;
import org.json.JSONObject;

@CapacitorPlugin(name = "DouyinMedia")
public class DouyinMediaPlugin extends Plugin {

    private static final String MOBILE_UA =
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1";
    private static final Pattern URL_PATTERN = Pattern.compile("https?://[A-Za-z0-9._~:/?#\\[\\]@!$&'()*+,;=%-]+");
    private static final Pattern ID_PATH_PATTERN = Pattern.compile("/(?:video|note|slides)/(\\d{10,24})");
    private static final Pattern ID_PARAM_PATTERN = Pattern.compile("(?:modal_id|aweme_id|item_ids)=(\\d{10,24})");
    private final ExecutorService pool = Executors.newCachedThreadPool();

    private static String extractFirstUrl(String raw) {
        if (raw == null) return "";
        Matcher m = URL_PATTERN.matcher(raw.trim());
        while (m.find()) {
            String candidate = m.group().replaceAll("[),.;!?\\]}>\"'，。！？；：）】]+$", "");
            if (candidate.contains("douyin.com") || candidate.contains("iesdouyin.com")) return candidate;
        }
        m.reset();
        return m.find() ? m.group().replaceAll("[),.;!?\\]}>\"'，。！？；：）】]+$", "") : "";
    }

    private static String extractAwemeId(String url) {
        if (url == null || url.isEmpty()) return "";
        Matcher m1 = ID_PATH_PATTERN.matcher(url);
        if (m1.find()) return m1.group(1);
        Matcher m2 = ID_PARAM_PATTERN.matcher(url);
        if (m2.find()) return m2.group(1);
        return "";
    }

    private static String cleanWatermarkUrl(String url) {
        if (url == null) return "";
        return url.replace("/playwm/", "/play/").replace("playwm", "play");
    }

    private static String sanitizeFilename(String raw, String fallback, String ext) {
        String base = (raw == null ? "" : raw).replaceAll("[\\\\/:*?\"<>|\\r\\n\\t]+", " ").trim();
        if (base.length() > 42) base = base.substring(0, 42).trim();
        if (base.isEmpty()) base = fallback;
        if (!base.toLowerCase(Locale.ROOT).endsWith(ext)) base = base + ext;
        return base;
    }

    private static HttpURLConnection openMobileConn(String urlStr, int timeoutMs, boolean followRedirects, String referer) throws IOException {
        HttpURLConnection conn = (HttpURLConnection) new URL(urlStr).openConnection();
        conn.setInstanceFollowRedirects(followRedirects);
        conn.setConnectTimeout(timeoutMs);
        conn.setReadTimeout(timeoutMs);
        conn.setUseCaches(false);
        conn.setRequestProperty("User-Agent", MOBILE_UA);
        conn.setRequestProperty("Accept", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8");
        conn.setRequestProperty("Accept-Language", "zh-CN,zh;q=0.9");
        conn.setRequestProperty("Accept-Encoding", "gzip");
        if (referer != null && !referer.isEmpty()) conn.setRequestProperty("Referer", referer);
        return conn;
    }

    private static String readStreamUtf8(HttpURLConnection conn) throws IOException {
        InputStream raw = conn.getResponseCode() >= 400 ? conn.getErrorStream() : conn.getInputStream();
        if (raw == null) return "";
        String enc = conn.getContentEncoding();
        try (InputStream in = (enc != null && enc.toLowerCase(Locale.ROOT).contains("gzip")) ? new GZIPInputStream(raw) : raw;
             ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
            byte[] buf = new byte[8192];
            int n;
            int total = 0;
            while ((n = in.read(buf)) != -1) {
                bos.write(buf, 0, n);
                total += n;
                if (total > 2_000_000) break;
            }
            return new String(bos.toByteArray(), StandardCharsets.UTF_8);
        }
    }

    private static String resolveRedirectUrl(String startUrl, int maxHops) throws IOException {
        String current = startUrl;
        for (int hop = 0; hop < maxHops; hop++) {
            HttpURLConnection conn = null;
            try {
                conn = openMobileConn(current, 12000, false, null);
                int code = conn.getResponseCode();
                if (code >= 300 && code < 400) {
                    String loc = conn.getHeaderField("Location");
                    if (loc == null || loc.isEmpty()) break;
                    current = new URL(new URL(current), loc).toString();
                    if (!extractAwemeId(current).isEmpty()) return current;
                } else {
                    break;
                }
            } finally {
                if (conn != null) conn.disconnect();
            }
        }
        return current;
    }

    private static final class ResolvedStream {
        String finalUrl;
        long contentLength;
    }

    private static ResolvedStream resolveDirectMediaUrl(String candidateUrl) {
        ResolvedStream result = new ResolvedStream();
        result.finalUrl = candidateUrl;
        result.contentLength = -1;
        String current = candidateUrl;
        for (int hop = 0; hop < 6; hop++) {
            HttpURLConnection conn = null;
            try {
                conn = (HttpURLConnection) new URL(current).openConnection();
                conn.setInstanceFollowRedirects(false);
                conn.setConnectTimeout(10000);
                conn.setReadTimeout(10000);
                conn.setRequestMethod("GET");
                conn.setRequestProperty("User-Agent", MOBILE_UA);
                conn.setRequestProperty("Range", "bytes=0-1");
                int code = conn.getResponseCode();
                if (code >= 300 && code < 400) {
                    String loc = conn.getHeaderField("Location");
                    if (loc == null || loc.isEmpty()) break;
                    current = new URL(new URL(current), loc).toString();
                    result.finalUrl = current;
                } else {
                    result.finalUrl = current;
                    String contentRange = conn.getHeaderField("Content-Range");
                    if (contentRange != null && contentRange.contains("/")) {
                        try {
                            result.contentLength = Long.parseLong(contentRange.substring(contentRange.lastIndexOf('/') + 1).trim());
                        } catch (NumberFormatException ignored) {}
                    }
                    if (result.contentLength <= 0) {
                        result.contentLength = conn.getContentLengthLong();
                    }
                    break;
                }
            } catch (Exception ignored) {
                break;
            } finally {
                if (conn != null) conn.disconnect();
            }
        }
        return result;
    }

    static String extractRouterJson(String html) {
        if (html == null || html.isEmpty()) return "";
        int marker = html.indexOf("_ROUTER_DATA");
        if (marker < 0) return "";
        int start = html.indexOf('{', marker);
        if (start < 0) return "";
        int depth = 0;
        boolean inString = false;
        boolean escaped = false;
        for (int i = start; i < html.length(); i++) {
            char c = html.charAt(i);
            if (inString) {
                if (escaped) {
                    escaped = false;
                } else if (c == '\\') {
                    escaped = true;
                } else if (c == '"') {
                    inString = false;
                }
            } else {
                if (c == '"') {
                    inString = true;
                } else if (c == '{') {
                    depth++;
                } else if (c == '}') {
                    depth--;
                    if (depth == 0) {
                        return html.substring(start, i + 1);
                    }
                }
            }
        }
        return "";
    }

    static JSONObject findAwemeItem(JSONObject routerData) {
        if (routerData == null) return null;
        JSONObject loaderData = routerData.optJSONObject("loaderData");
        if (loaderData == null) return null;
        Iterator<String> keys = loaderData.keys();
        while (keys.hasNext()) {
            String key = keys.next();
            JSONObject page = loaderData.optJSONObject(key);
            if (page == null) continue;
            JSONObject infoRes = page.optJSONObject("videoInfoRes");
            if (infoRes != null) {
                JSONArray items = infoRes.optJSONArray("item_list");
                if (items != null && items.length() > 0) return items.optJSONObject(0);
            }
            JSONArray directItems = page.optJSONArray("item_list");
            if (directItems != null && directItems.length() > 0) return directItems.optJSONObject(0);
            JSONObject detail = page.optJSONObject("aweme_detail");
            if (detail != null) return detail;
        }
        return null;
    }

    private static String firstUrl(JSONObject obj) {
        if (obj == null) return "";
        JSONArray list = obj.optJSONArray("url_list");
        if (list == null) return "";
        for (int i = 0; i < list.length(); i++) {
            String u = list.optString(i, "").trim();
            if (!u.isEmpty()) return u;
        }
        return "";
    }

    @PluginMethod
    public void parse(PluginCall call) {
        final String input = call.getString("input", "").trim();
        if (input.isEmpty()) {
            call.resolve(new JSObject().put("ok", false).put("error", "请先粘贴抖音分享链接或口令"));
            return;
        }

        pool.execute(() -> {
            try {
                String extractedUrl = extractFirstUrl(input);
                if (extractedUrl.isEmpty()) {
                    call.resolve(new JSObject().put("ok", false).put("error", "未在文本中识别到有效链接，请复制完整的抖音分享口令"));
                    return;
                }

                String resolvedPageUrl = extractedUrl;
                String awemeId = extractAwemeId(resolvedPageUrl);
                if (awemeId.isEmpty()) {
                    resolvedPageUrl = resolveRedirectUrl(extractedUrl, 6);
                    awemeId = extractAwemeId(resolvedPageUrl);
                }
                if (awemeId.isEmpty()) {
                    call.resolve(new JSObject().put("ok", false).put("error", "未能从短链中解析出视频编号，请确认链接为抖音视频或图文分享"));
                    return;
                }

                String shareUrl = "https://www.iesdouyin.com/share/video/" + awemeId + "/";
                String html = "";
                HttpURLConnection conn = null;
                try {
                    conn = openMobileConn(shareUrl, 15000, true, "https://www.iesdouyin.com/");
                    html = readStreamUtf8(conn);
                } finally {
                    if (conn != null) conn.disconnect();
                }

                if (html.contains("验证码") || html.contains("captcha") || html.contains("verifycenter")) {
                    call.resolve(new JSObject().put("ok", false).put("error", "当前页面触发了平台安全验证，暂无法直接解析，请稍后再试"));
                    return;
                }

                String routerJsonStr = extractRouterJson(html);
                if (routerJsonStr.isEmpty()) {
                    call.resolve(new JSObject().put("ok", false).put("error", "未能提取到公开视频信息，该作品可能已删除、设为私密或接口已变更"));
                    return;
                }

                JSONObject routerData = new JSONObject(routerJsonStr);
                JSONObject item = findAwemeItem(routerData);
                if (item == null) {
                    call.resolve(new JSObject().put("ok", false).put("error", "该作品暂不可公开访问（可能已下架或仅限好友可见）"));
                    return;
                }

                String title = item.optString("desc", "").trim();
                JSONObject authorObj = item.optJSONObject("author");
                String author = authorObj != null ? authorObj.optString("nickname", "").trim() : "";
                String avatarUrl = authorObj != null ? firstUrl(authorObj.optJSONObject("avatar_thumb")) : "";

                JSONArray imagesArr = item.optJSONArray("images");
                if (imagesArr != null && imagesArr.length() > 0) {
                    JSArray parsedImages = new JSArray();
                    String coverUrl = "";
                    for (int i = 0; i < imagesArr.length(); i++) {
                        JSONObject img = imagesArr.optJSONObject(i);
                        if (img == null) continue;
                        String u = firstUrl(img);
                        if (u.isEmpty()) continue;
                        if (coverUrl.isEmpty()) coverUrl = u;
                        parsedImages.put(new JSObject()
                            .put("url", u)
                            .put("width", img.optInt("width", 0))
                            .put("height", img.optInt("height", 0)));
                    }
                    call.resolve(new JSObject()
                        .put("ok", true)
                        .put("mediaType", "images")
                        .put("awemeId", awemeId)
                        .put("title", title.isEmpty() ? ("抖音图文 " + awemeId) : title)
                        .put("author", author)
                        .put("avatarUrl", avatarUrl)
                        .put("coverUrl", coverUrl)
                        .put("images", parsedImages)
                        .put("durationMs", 0)
                        .put("width", 0)
                        .put("height", 0)
                        .put("videoUrl", "")
                        .put("sizeBytes", 0));
                    return;
                }

                JSONObject videoObj = item.optJSONObject("video");
                if (videoObj == null) {
                    call.resolve(new JSObject().put("ok", false).put("error", "未在作品元数据中找到视频流地址"));
                    return;
                }

                String coverUrl = firstUrl(videoObj.optJSONObject("origin_cover"));
                if (coverUrl.isEmpty()) coverUrl = firstUrl(videoObj.optJSONObject("cover"));
                int durationMs = videoObj.optInt("duration", 0);
                int width = videoObj.optInt("width", 0);
                int height = videoObj.optInt("height", 0);

                LinkedHashSet<String> candidates = new LinkedHashSet<>();
                JSONObject playAddr = videoObj.optJSONObject("play_addr");
                String vidUri = playAddr != null ? playAddr.optString("uri", "").trim() : "";

                // Prefer highest quality bit_rate stream if available
                JSONArray bitRates = videoObj.optJSONArray("bit_rate");
                if (bitRates != null && bitRates.length() > 0) {
                    JSONObject best = null;
                    int bestRate = -1;
                    for (int i = 0; i < bitRates.length(); i++) {
                        JSONObject br = bitRates.optJSONObject(i);
                        if (br == null) continue;
                        int rate = br.optInt("bit_rate", 0);
                        if (rate > bestRate) {
                            bestRate = rate;
                            best = br;
                        }
                    }
                    if (best != null) {
                        JSONObject brPlay = best.optJSONObject("play_addr");
                        if (brPlay != null) {
                            JSONArray urls = brPlay.optJSONArray("url_list");
                            if (urls != null) {
                                for (int i = 0; i < urls.length(); i++) {
                                    String u = cleanWatermarkUrl(urls.optString(i, "").trim());
                                    if (!u.isEmpty()) candidates.add(u);
                                }
                            }
                        }
                    }
                }

                if (!vidUri.isEmpty()) {
                    candidates.add("https://aweme.snssdk.com/aweme/v1/play/?video_id=" + Uri.encode(vidUri) + "&ratio=1080p&line=0");
                }
                if (playAddr != null) {
                    JSONArray urls = playAddr.optJSONArray("url_list");
                    if (urls != null) {
                        for (int i = 0; i < urls.length(); i++) {
                            String u = cleanWatermarkUrl(urls.optString(i, "").trim());
                            if (!u.isEmpty()) candidates.add(u);
                        }
                    }
                }

                if (candidates.isEmpty()) {
                    call.resolve(new JSObject().put("ok", false).put("error", "未找到可用的无水印视频播放源"));
                    return;
                }

                List<String> candidateList = new ArrayList<>(candidates);
                ResolvedStream resolved = resolveDirectMediaUrl(candidateList.get(0));
                String primaryUrl = resolved.finalUrl != null && !resolved.finalUrl.isEmpty() ? resolved.finalUrl : candidateList.get(0);

                JSArray fallbackJs = new JSArray();
                for (String u : candidateList) {
                    if (!u.equals(primaryUrl)) fallbackJs.put(u);
                }

                call.resolve(new JSObject()
                    .put("ok", true)
                    .put("mediaType", "video")
                    .put("awemeId", awemeId)
                    .put("title", title.isEmpty() ? ("抖音视频 " + awemeId) : title)
                    .put("author", author)
                    .put("avatarUrl", avatarUrl)
                    .put("coverUrl", coverUrl)
                    .put("durationMs", durationMs)
                    .put("width", width)
                    .put("height", height)
                    .put("videoUrl", primaryUrl)
                    .put("fallbackUrls", fallbackJs)
                    .put("sizeBytes", Math.max(0L, resolved.contentLength))
                    .put("images", new JSArray()));
            } catch (Exception e) {
                String msg = e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName();
                call.resolve(new JSObject().put("ok", false).put("error", "解析失败：" + msg));
            }
        });
    }

    private List<String> collectUrls(PluginCall call) {
        List<String> urls = new ArrayList<>();
        String primary = call.getString("url", "").trim();
        if (!primary.isEmpty()) urls.add(primary);
        JSArray fallbacks = call.getArray("fallbackUrls");
        if (fallbacks != null) {
            for (int i = 0; i < fallbacks.length(); i++) {
                String u = fallbacks.optString(i, "").trim();
                if (!u.isEmpty() && !urls.contains(u)) urls.add(u);
            }
        }
        return urls;
    }

    private static final String DESKTOP_UA =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

    private static String inferPlatformReferer(String urlStr) {
        String low = urlStr == null ? "" : urlStr.toLowerCase(Locale.ROOT);
        if (low.contains("bilivideo") || low.contains("bilibili") || low.contains("hdslb")) return "https://www.bilibili.com/";
        if (low.contains("douyin") || low.contains("snssdk") || low.contains("byte") || low.contains("amemv")) return "https://www.douyin.com/";
        if (low.contains("xhscdn") || low.contains("xiaohongshu")) return "https://www.xiaohongshu.com/";
        if (low.contains("kuaishou") || low.contains("kwimgs") || low.contains("yximgs")) return "https://www.kuaishou.com/";
        if (low.contains("weibo") || low.contains("weibocdn")) return "https://weibo.com/";
        return "";
    }

    /**
     * Manually follows cross-protocol 301/302/303/307/308 redirects (http <-> https)
     * while applying consistent UA and Referer headers on every hop.
     */
    private static HttpURLConnection openMediaConnectionWithRedirects(String startUrl, String ua, String referer) throws IOException {
        String current = startUrl;
        for (int hop = 0; hop < 7; hop++) {
            HttpURLConnection conn = (HttpURLConnection) new URL(current).openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(30000);
            conn.setRequestProperty("User-Agent", ua);
            if (referer != null && !referer.isEmpty()) conn.setRequestProperty("Referer", referer);
            conn.setRequestProperty("Accept", "*/*");
            conn.setRequestProperty("Accept-Language", "zh-CN,zh;q=0.9");
            int status = conn.getResponseCode();
            if (status == 301 || status == 302 || status == 303 || status == 307 || status == 308) {
                String loc = conn.getHeaderField("Location");
                conn.disconnect();
                if (loc == null || loc.isEmpty()) {
                    throw new IOException("视频源重定向缺少目标地址 (HTTP " + status + ")");
                }
                current = new URL(new URL(current), loc).toString();
                continue;
            }
            return conn;
        }
        throw new IOException("视频源重定向次数过多");
    }

    private long downloadToStream(List<String> urls, OutputStream out, String taskId, String referer, String ua) throws IOException {
        IOException lastErr = new IOException("无法连接视频源");
        String primaryUa = (ua != null && !ua.isEmpty()) ? ua : MOBILE_UA;
        String altUa = primaryUa.equals(MOBILE_UA) ? DESKTOP_UA : MOBILE_UA;

        for (String u : urls) {
            // Build up to 3 header profiles per URL to overcome strict CDN Referer/UA 403 checks:
            // 1. Caller's exact UA + Referer
            // 2. Alternate UA + no Referer (or inferred platform Referer if caller passed empty)
            // 3. Alternate UA + opposite Referer strategy
            List<String[]> profiles = new ArrayList<>();
            String inferredRef = inferPlatformReferer(u);
            profiles.add(new String[] { primaryUa, referer == null ? "" : referer });
            if (referer != null && !referer.isEmpty()) {
                profiles.add(new String[] { altUa, "" });
            } else if (!inferredRef.isEmpty()) {
                profiles.add(new String[] { altUa, inferredRef });
            } else {
                profiles.add(new String[] { altUa, "" });
            }
            if (!inferredRef.isEmpty() && !inferredRef.equals(referer)) {
                profiles.add(new String[] { primaryUa, inferredRef });
            }

            for (String[] prof : profiles) {
                HttpURLConnection conn = null;
                try {
                    conn = openMediaConnectionWithRedirects(u, prof[0], prof[1]);
                    int status = conn.getResponseCode();
                    if (status == 403 || status == 401) {
                        lastErr = new IOException("视频源返回 HTTP " + status);
                        continue; // try next header profile immediately!
                    }
                    if (status < 200 || status >= 300) {
                        lastErr = new IOException("视频源返回 HTTP " + status);
                        break; // non-auth error -> move to next fallback URL
                    }
                    long total = conn.getContentLengthLong();
                    long downloaded = 0;
                    long lastEmit = 0;
                    File attemptTmp = File.createTempFile("dy-try-", ".part", getContext().getCacheDir());
                    boolean attemptOk = false;
                    try {
                        try (InputStream in = conn.getInputStream();
                             FileOutputStream tmpOut = new FileOutputStream(attemptTmp)) {
                            byte[] buf = new byte[16384];
                            int n;
                            while ((n = in.read(buf)) != -1) {
                                tmpOut.write(buf, 0, n);
                                downloaded += n;
                                long now = System.currentTimeMillis();
                                if (taskId != null && !taskId.isEmpty() && now - lastEmit >= 120) {
                                    lastEmit = now;
                                    int pct = total > 0 ? (int) Math.min(99, (downloaded * 100L) / total) : -1;
                                    notifyListeners("downloadProgress", new JSObject()
                                        .put("taskId", taskId)
                                        .put("percent", pct)
                                        .put("downloadedBytes", downloaded)
                                        .put("totalBytes", Math.max(0L, total)));
                                }
                            }
                            tmpOut.flush();
                        }
                        if (downloaded <= 0) {
                            lastErr = new IOException("下载内容为空");
                            break;
                        }
                        // Copy verified complete attempt into final OutputStream so mid-stream retries NEVER corrupt the MP4!
                        try (java.io.FileInputStream tmpIn = new java.io.FileInputStream(attemptTmp)) {
                            byte[] buf = new byte[16384];
                            int n;
                            while ((n = tmpIn.read(buf)) != -1) {
                                out.write(buf, 0, n);
                            }
                            out.flush();
                        }
                        attemptOk = true;
                    } finally {
                        if (attemptTmp.exists()) attemptTmp.delete();
                    }
                    if (!attemptOk) continue;
                    if (taskId != null && !taskId.isEmpty()) {
                        notifyListeners("downloadProgress", new JSObject()
                            .put("taskId", taskId)
                            .put("percent", 100)
                            .put("downloadedBytes", downloaded)
                            .put("totalBytes", downloaded));
                    }
                    return downloaded;
                } catch (IOException e) {
                    lastErr = e;
                } finally {
                    if (conn != null) conn.disconnect();
                }
            }
        }
        throw lastErr;
    }

    @PluginMethod
    public void saveVideo(PluginCall call) {
        final List<String> urls = collectUrls(call);
        final String displayName = sanitizeFilename(call.getString("filename", ""), "media-" + System.currentTimeMillis(), ".mp4");
        final String taskId = call.getString("taskId", "");
        final String referer = call.getString("referer", "");
        final String ua = call.getString("ua", "");

        if (urls.isEmpty()) {
            call.resolve(new JSObject().put("ok", false).put("error", "缺少视频下载地址"));
            return;
        }

        pool.execute(() -> {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ContentResolver resolver = getContext().getContentResolver();
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.Video.Media.DISPLAY_NAME, displayName);
                    values.put(MediaStore.Video.Media.MIME_TYPE, "video/mp4");
                    values.put(MediaStore.Video.Media.RELATIVE_PATH, Environment.DIRECTORY_MOVIES + "/PocketTools");
                    values.put(MediaStore.Video.Media.IS_PENDING, 1);

                    Uri itemUri = resolver.insert(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, values);
                    if (itemUri == null) throw new IOException("无法创建相册视频文件");

                    long bytes;
                    try (OutputStream os = resolver.openOutputStream(itemUri)) {
                        if (os == null) throw new IOException("无法写入相册存储");
                        bytes = downloadToStream(urls, os, taskId, referer, ua);
                    } catch (IOException e) {
                        resolver.delete(itemUri, null, null);
                        throw e;
                    }

                    ContentValues done = new ContentValues();
                    done.put(MediaStore.Video.Media.IS_PENDING, 0);
                    resolver.update(itemUri, done, null, null);

                    call.resolve(new JSObject()
                        .put("ok", true)
                        .put("displayName", displayName)
                        .put("savedPath", "相册 / Movies / PocketTools")
                        .put("sizeBytes", bytes)
                        .put("uri", itemUri.toString()));
                } else {
                    File dir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MOVIES), "PocketTools");
                    if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("无法创建 Movies/PocketTools 目录");
                    File outFile = new File(dir, displayName);
                    long bytes;
                    try (FileOutputStream fos = new FileOutputStream(outFile)) {
                        bytes = downloadToStream(urls, fos, taskId, referer, ua);
                    } catch (IOException e) {
                        outFile.delete();
                        throw e;
                    }
                    MediaScannerConnection.scanFile(getContext(), new String[]{outFile.getAbsolutePath()}, new String[]{"video/mp4"}, null);
                    call.resolve(new JSObject()
                        .put("ok", true)
                        .put("displayName", displayName)
                        .put("savedPath", "相册 / Movies / PocketTools")
                        .put("sizeBytes", bytes)
                        .put("uri", Uri.fromFile(outFile).toString()));
                }
            } catch (Exception e) {
                call.resolve(new JSObject().put("ok", false).put("error", "保存失败：" + (e.getMessage() != null ? e.getMessage() : "写入错误")));
            }
        });
    }

    @PluginMethod
    public void saveImage(PluginCall call) {
        final String url = call.getString("url", "").trim();
        final String displayName = sanitizeFilename(call.getString("filename", ""), "media-img-" + System.currentTimeMillis(), ".jpg");
        final String referer = call.getString("referer", "");
        final String ua = call.getString("ua", "");
        if (url.isEmpty()) {
            call.resolve(new JSObject().put("ok", false).put("error", "缺少图片地址"));
            return;
        }
        pool.execute(() -> {
            try {
                List<String> urls = new ArrayList<>();
                urls.add(url);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ContentResolver resolver = getContext().getContentResolver();
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.Images.Media.DISPLAY_NAME, displayName);
                    values.put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg");
                    values.put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/PocketTools");
                    values.put(MediaStore.Images.Media.IS_PENDING, 1);
                    Uri itemUri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
                    if (itemUri == null) throw new IOException("无法创建相册图片");
                    long bytes;
                    try (OutputStream os = resolver.openOutputStream(itemUri)) {
                        if (os == null) throw new IOException("无法写入图片");
                        bytes = downloadToStream(urls, os, "", referer, ua);
                    } catch (IOException e) {
                        resolver.delete(itemUri, null, null);
                        throw e;
                    }
                    ContentValues done = new ContentValues();
                    done.put(MediaStore.Images.Media.IS_PENDING, 0);
                    resolver.update(itemUri, done, null, null);
                    call.resolve(new JSObject().put("ok", true).put("displayName", displayName).put("sizeBytes", bytes));
                } else {
                    File dir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES), "PocketTools");
                    if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("无法创建图片目录");
                    File outFile = new File(dir, displayName);
                    long bytes;
                    try (FileOutputStream fos = new FileOutputStream(outFile)) {
                        bytes = downloadToStream(urls, fos, "", referer, ua);
                    } catch (IOException e) {
                        outFile.delete();
                        throw e;
                    }
                    MediaScannerConnection.scanFile(getContext(), new String[]{outFile.getAbsolutePath()}, new String[]{"image/jpeg"}, null);
                    call.resolve(new JSObject().put("ok", true).put("displayName", displayName).put("sizeBytes", bytes));
                }
            } catch (Exception e) {
                call.resolve(new JSObject().put("ok", false).put("error", "保存图片失败：" + (e.getMessage() != null ? e.getMessage() : "写入错误")));
            }
        });
    }

    private File prepareCachedVideo(List<String> urls, String cacheKey, String filename, String taskId, String referer, String ua) throws IOException {
        File dir = new File(getContext().getCacheDir(), "douyin-media");
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("无法创建缓存目录");
        File[] existing = dir.listFiles();
        long cutoff = System.currentTimeMillis() - 3600_000L;
        if (existing != null) {
            for (File f : existing) {
                if (f.lastModified() < cutoff) f.delete();
            }
        }
        String safeName = sanitizeFilename(cacheKey != null && !cacheKey.isEmpty() ? cacheKey : filename, "preview-" + System.currentTimeMillis(), ".mp4");
        File target = new File(dir, safeName);
        if (target.isFile() && target.length() > 1024) {
            if (taskId != null && !taskId.isEmpty()) {
                notifyListeners("downloadProgress", new JSObject()
                    .put("taskId", taskId).put("percent", 100).put("downloadedBytes", target.length()).put("totalBytes", target.length()));
            }
            return target;
        }
        File tmp = new File(dir, safeName + ".part");
        try (FileOutputStream fos = new FileOutputStream(tmp)) {
            downloadToStream(urls, fos, taskId, referer, ua);
        } catch (IOException e) {
            tmp.delete();
            throw e;
        }
        if (!tmp.renameTo(target)) {
            target.delete();
            if (!tmp.renameTo(target)) throw new IOException("无法写入缓存文件");
        }
        return target;
    }

    @PluginMethod
    public void fetchPreview(PluginCall call) {
        final List<String> urls = collectUrls(call);
        final String awemeId = call.getString("awemeId", "");
        final String taskId = call.getString("taskId", "");
        final String referer = call.getString("referer", "");
        final String ua = call.getString("ua", "");
        if (urls.isEmpty()) {
            call.resolve(new JSObject().put("ok", false).put("error", "缺少视频地址"));
            return;
        }
        pool.execute(() -> {
            try {
                File file = prepareCachedVideo(urls, awemeId.isEmpty() ? "" : ("dy-" + awemeId), "preview.mp4", taskId, referer, ua);
                call.resolve(new JSObject()
                    .put("ok", true)
                    .put("fileUri", Uri.fromFile(file).toString())
                    .put("sizeBytes", file.length()));
            } catch (Exception e) {
                call.resolve(new JSObject().put("ok", false).put("error", "加载预览失败：" + (e.getMessage() != null ? e.getMessage() : "网络异常")));
            }
        });
    }

    @PluginMethod
    public void shareVideo(PluginCall call) {
        final List<String> urls = collectUrls(call);
        final String filename = sanitizeFilename(call.getString("filename", ""), "media-video", ".mp4");
        final String awemeId = call.getString("awemeId", "");
        final String taskId = call.getString("taskId", "");
        final String referer = call.getString("referer", "");
        final String ua = call.getString("ua", "");
        if (urls.isEmpty()) {
            call.resolve(new JSObject().put("ok", false).put("error", "缺少视频地址"));
            return;
        }
        pool.execute(() -> {
            try {
                File file = prepareCachedVideo(urls, awemeId.isEmpty() ? "" : ("dy-" + awemeId), filename, taskId, referer, ua);
                Uri contentUri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", file);
                Intent intent = new Intent(Intent.ACTION_SEND);
                intent.setType("video/mp4");
                intent.putExtra(Intent.EXTRA_STREAM, contentUri);
                intent.setClipData(android.content.ClipData.newRawUri("video", contentUri));
                intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                Intent chooser = Intent.createChooser(intent, "分享无水印视频");
                chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
                android.app.Activity act = getActivity();
                if (act != null) {
                    act.runOnUiThread(() -> {
                        try {
                            getContext().startActivity(chooser);
                            call.resolve(new JSObject().put("ok", true));
                        } catch (Throwable ex) {
                            call.resolve(new JSObject().put("ok", false).put("error", "无法打开分享面板：" + (ex.getMessage() != null ? ex.getMessage() : "未知错误")));
                        }
                    });
                } else {
                    getContext().startActivity(chooser);
                    call.resolve(new JSObject().put("ok", true));
                }
            } catch (Throwable e) {
                call.resolve(new JSObject().put("ok", false).put("error", "分享失败：" + (e.getMessage() != null ? e.getMessage() : "未知错误")));
            }
        });
    }
}
