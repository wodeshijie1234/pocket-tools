package com.framegif.studio;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 最近保存/生成的交付文件登记表。
 * 解决聊天/一次性任务里「把刚才生成的文件发给微信好友」找不到原件的问题：
 * save_file（下载目录）、项目文件保存、语音生成文档三条路径都会登记，后续发送时按文件名或最新一条找回。
 */
final class RecentFilesStore {
    private static final String PREFS = "pocket_recent_files";
    private static final String KEY = "items";
    private static final int MAX = 8;
    private static final long MAX_AGE_MS = 24L * 60 * 60 * 1000;

    private static final Pattern FILE_PATH = Pattern.compile("(?:file://)?(/(?:storage|sdcard)[^\\s\"'“”<>，,。;；、]+?\\.[A-Za-z0-9]{1,8})");
    private static final Pattern FILE_NAME = Pattern.compile(
            "([\\p{L}\\p{N}_·.\\-（）()\\[\\]【】《》]{1,70}\\.(?:md|markdown|docx|doc|pdf|xlsx|xls|csv|txt|html|json|svg|png|jpg|jpeg))",
            Pattern.CASE_INSENSITIVE);
    private static final Pattern REFERS_PREVIOUS = Pattern.compile(
            "(?:刚才|刚刚|上一份|上一个|这份|这个|那个|那份|该|上述)\\s*(?:你|帮我|给我)?\\s*(?:生成|写|做|保存|导出|好|的)?\\s*(?:文件|文档|表格|附件|pdf|excel|word|md|markdown|txt|csv|html|json)",
            Pattern.CASE_INSENSITIVE);
    private static final String[] PUBLIC_DIRS = {
            "/storage/emulated/0/口袋妖怪日志分析",
            "/storage/emulated/0/Download/口袋妖怪",
            "/storage/emulated/0/Downloads/口袋妖怪"
    };

    static final class Entry {
        final String name, mime, uri;
        final long at;

        Entry(String name, String mime, String uri, long at) {
            this.name = name;
            this.mime = mime;
            this.uri = uri;
            this.at = at;
        }
    }

    private RecentFilesStore() {}

    static synchronized void record(Context ctx, String name, String mime, String uri) {
        if (ctx == null || name == null || name.trim().isEmpty() || uri == null || uri.trim().isEmpty()) return;
        try {
            SharedPreferences sp = ctx.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
            JSONArray old = new JSONArray(sp.getString(KEY, "[]"));
            JSONArray out = new JSONArray();
            out.put(new JSONObject().put("name", name).put("mime", mime == null ? "" : mime)
                    .put("uri", uri).put("at", System.currentTimeMillis()));
            for (int i = 0; i < old.length() && out.length() < MAX; i++) {
                JSONObject o = old.optJSONObject(i);
                if (o == null) continue;
                if (name.equals(o.optString("name")) || uri.equals(o.optString("uri"))) continue;
                out.put(o);
            }
            sp.edit().putString(KEY, out.toString()).apply();
        } catch (Throwable ignored) {}
    }

    static synchronized List<Entry> recent(Context ctx) {
        List<Entry> list = new ArrayList<>();
        if (ctx == null) return list;
        try {
            SharedPreferences sp = ctx.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
            JSONArray arr = new JSONArray(sp.getString(KEY, "[]"));
            long now = System.currentTimeMillis();
            for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.optJSONObject(i);
                if (o == null) continue;
                long at = o.optLong("at", 0);
                if (at <= 0 || now - at > MAX_AGE_MS) continue;
                Entry e = new Entry(o.optString("name"), o.optString("mime"), o.optString("uri"), at);
                if (e.name.isEmpty() || e.uri.isEmpty()) continue;
                list.add(e);
            }
        } catch (Throwable ignored) {}
        return list;
    }

    private static boolean readable(Context ctx, Uri uri) {
        if (uri == null) return false;
        try (java.io.InputStream in = ctx.getContentResolver().openInputStream(uri)) {
            return in != null && in.read() >= 0;
        } catch (Throwable t) {
            return false;
        }
    }

    private static Uri toContentUri(Context ctx, File f) {
        if (f == null || !f.isFile() || f.length() <= 0) return null;
        try {
            return androidx.core.content.FileProvider.getUriForFile(ctx,
                    ctx.getPackageName() + ".fileprovider", f);
        } catch (Throwable t) {
            return null;
        }
    }

    private static Entry fromFile(Context ctx, File f) {
        Uri uri = toContentUri(ctx, f);
        if (uri == null) return null;
        return new Entry(f.getName(), SimpleDocWriter.mimeFor(f.getName()), uri.toString(), System.currentTimeMillis());
    }

    /**
     * 按指令文本找回要发送的本地文件：
     * 1) 明确的绝对路径；2) 明确的文件名（登记表/公共目录）；3) 「刚才/这个文件」取最近一条可读的已保存文件。
     */
    static Entry resolve(Context ctx, String hint) {
        if (ctx == null || hint == null) return null;
        String text = hint.trim();
        if (text.isEmpty()) return null;
        // 1) 完整路径
        Matcher pm = FILE_PATH.matcher(text);
        while (pm.find()) {
            File f = new File(pm.group(1));
            Entry e = fromFile(ctx, f);
            if (e != null) return e;
        }
        // 2) 明确文件名：先查登记表，再查常见保存目录
        Matcher nm = FILE_NAME.matcher(text);
        List<Entry> entries = recent(ctx);
        while (nm.find()) {
            String candidate = new File(nm.group(1)).getName();
            for (Entry e : entries) {
                if (e.name.equalsIgnoreCase(candidate) && readable(ctx, Uri.parse(e.uri))) return e;
            }
            for (String dir : PUBLIC_DIRS) {
                Entry e = fromFile(ctx, new File(dir, candidate));
                if (e != null) return e;
            }
        }
        // 3) 指代之前的文件：取最近一条可读记录
        if (REFERS_PREVIOUS.matcher(text).find()) {
            for (Entry e : entries) {
                if (readable(ctx, Uri.parse(e.uri))) return e;
            }
        }
        return null;
    }
}
