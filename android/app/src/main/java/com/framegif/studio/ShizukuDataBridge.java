package com.framegif.studio;

import android.content.Context;
import android.util.Log;

import org.json.JSONObject;

import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 全机型通用 Shizuku 系统底层数据直读桥（基于标准 AOSP ContentProvider / dumpsys）：
 * - 支持 sms（短信）、contacts（通讯录）、calendar（日程）、notifications（通知栏）；
 * - 由大模型语义路由直接调用（不依赖脆弱的关键词正则猜测），~50ms 返回完整结构化结果；
 * - 零切屏、零黑屏（彻底绕过 FLAG_SECURE 虚拟屏限制），全 Android 品牌通用。
 */
final class ShizukuDataBridge {
    private static final String TAG = "ShizukuDataBridge";

    private ShizukuDataBridge() {}

    static final class QueryResult {
        final boolean ok;
        final boolean shizukuAvailable;
        final String summary;
        final String data;
        QueryResult(boolean ok, boolean shizukuAvailable, String summary, String data) {
            this.ok = ok;
            this.shizukuAvailable = shizukuAvailable;
            this.summary = summary == null ? "" : summary;
            this.data = data == null ? "" : data;
        }
    }

    static QueryResult query(Context ctx, String kind, String range, String keyword) {
        if (!VdAgent.isShizukuReady()) {
            return new QueryResult(false, false, "Shizuku 未就绪，请改用界面操控读取", "");
        }
        String k = kind == null ? "" : kind.trim().toLowerCase(Locale.ROOT);
        String r = range == null ? "today" : range.trim().toLowerCase(Locale.ROOT);
        String q = keyword == null ? "" : keyword.trim();
        try {
            IVdService svc = VdAgent.obtainService();
            if (svc == null) {
                return new QueryResult(false, false, "Shizuku 服务未连接", "");
            }
            switch (k) {
                case "sms":
                case "messages":
                case "短信":
                    return querySms(svc, r, q);
                case "contacts":
                case "通讯录":
                case "联系人":
                    return queryContacts(svc, q);
                case "calendar":
                case "日程":
                case "日历":
                    return queryCalendar(svc, r, q);
                case "notifications":
                case "notification":
                case "通知":
                    return queryNotifications(svc, q);
                default:
                    return new QueryResult(false, true, "不支持的数据类型：" + k, "");
            }
        } catch (Throwable t) {
            Log.w(TAG, "query(" + k + ") failed: " + t.getMessage());
            return new QueryResult(false, true, "底层读取失败：" + (t.getMessage() == null ? "未知错误" : t.getMessage()), "");
        }
    }

    private static QueryResult querySms(IVdService svc, String range, String keyword) throws Exception {
        ZoneId zone = ZoneId.systemDefault();
        long nowMs = System.currentTimeMillis();
        LocalDate today = Instant.ofEpochMilli(nowMs).atZone(zone).toLocalDate();
        String where = "";
        long minTs = 0L, maxTs = Long.MAX_VALUE;
        String scopeLabel = "最近";
        if ("today".equals(range) || "今天".equals(range)) {
            minTs = today.atStartOfDay(zone).toInstant().toEpochMilli();
            where = " --where \"date>=" + minTs + "\"";
            scopeLabel = "今天";
        } else if ("yesterday".equals(range) || "昨天".equals(range)) {
            minTs = today.minusDays(1).atStartOfDay(zone).toInstant().toEpochMilli();
            maxTs = today.atStartOfDay(zone).toInstant().toEpochMilli() - 1L;
            where = " --where \"date>=" + minTs + " AND date<=" + maxTs + "\"";
            scopeLabel = "昨天";
        } else if ("week".equals(range) || "7d".equals(range)) {
            minTs = today.minusDays(6).atStartOfDay(zone).toInstant().toEpochMilli();
            where = " --where \"date>=" + minTs + "\"";
            scopeLabel = "近7天";
        }
        String out = svc.exec("content query --uri content://sms --projection address:date:type:body" + where + " --sort \"date DESC\"");
        if (out == null || !out.startsWith("exit=0")) {
            return new QueryResult(false, true, "系统拒绝访问短信库，可改用界面读取", "");
        }
        String formatted = formatSmsRows(out, scopeLabel, minTs, maxTs, keyword, zone);
        return new QueryResult(true, true, "已底层直读" + scopeLabel + "短信", formatted);
    }

    static String formatSmsRows(String rawOut, String scopeLabel, long minTs, long maxTs, String keyword, ZoneId zone) {
        if (rawOut == null || rawOut.contains("No result found")) {
            return scopeLabel + "暂无短信记录。";
        }
        Pattern rowStart = Pattern.compile("(?m)^Row:\\s*\\d+\\s+address=(.*?),\\s*date=(\\d+),\\s*type=(\\d+),\\s*body=");
        Matcher m = rowStart.matcher(rawOut);
        List<int[]> spans = new ArrayList<>();
        List<String[]> meta = new ArrayList<>();
        while (m.find()) {
            spans.add(new int[]{m.start(), m.end()});
            meta.add(new String[]{m.group(1), m.group(2), m.group(3)});
        }
        if (spans.isEmpty()) return scopeLabel + "暂无短信记录。";
        DateTimeFormatter fmt = DateTimeFormatter.ofPattern(
                ("今天".equals(scopeLabel) || "昨天".equals(scopeLabel)) ? "HH:mm:ss" : "MM-dd HH:mm", Locale.ROOT);
        String kwLow = keyword == null ? "" : keyword.trim().toLowerCase(Locale.ROOT);
        StringBuilder sb = new StringBuilder();
        int count = 0;
        int limit = ("今天".equals(scopeLabel) || "昨天".equals(scopeLabel)) ? 60 : 25;
        for (int i = 0; i < spans.size() && count < limit; i++) {
            int bodyStart = spans.get(i)[1];
            int bodyEnd = (i + 1 < spans.size()) ? spans.get(i + 1)[0] : rawOut.length();
            String body = rawOut.substring(bodyStart, bodyEnd).replaceAll("(?m)^exit=\\d+\\s*$", "").trim();
            String addr = meta.get(i)[0] == null ? "未知号码" : meta.get(i)[0].trim();
            long ts = 0L;
            try { ts = Long.parseLong(meta.get(i)[1]); } catch (Throwable ignored) {}
            int type = 1;
            try { type = Integer.parseInt(meta.get(i)[2]); } catch (Throwable ignored) {}
            if (ts < minTs || ts > maxTs) continue;
            if (!kwLow.isEmpty() && !(addr.toLowerCase(Locale.ROOT).contains(kwLow) || body.toLowerCase(Locale.ROOT).contains(kwLow))) {
                continue;
            }
            String dir = (type == 2) ? "发送" : (type == 3 ? "草稿" : "收到");
            String timeStr = ts > 0 ? Instant.ofEpochMilli(ts).atZone(zone).format(fmt) : "未知时间";
            count++;
            sb.append(count).append(". [").append(timeStr).append(" · ").append(dir).append("] ")
              .append(addr).append("：").append(body).append('\n');
        }
        if (count == 0) {
            return kwLow.isEmpty() ? (scopeLabel + "暂无短信记录。") : (scopeLabel + "未找到包含「" + keyword + "」的短信。");
        }
        return scopeLabel + "共 " + count + " 条短信（Shizuku 系统底层直读）：\n" + sb.toString().trim();
    }

    private static QueryResult queryContacts(IVdService svc, String keyword) throws Exception {
        String out = svc.exec("content query --uri content://com.android.contacts/data/phones --projection display_name:data1");
        if (out == null || !out.startsWith("exit=0")) {
            return new QueryResult(false, true, "系统拒绝访问通讯录，可改用界面读取", "");
        }
        if (out.contains("No result found")) {
            return new QueryResult(true, true, "通讯录为空", "通讯录中暂无联系人。");
        }
        String kwLow = keyword == null ? "" : keyword.trim().toLowerCase(Locale.ROOT);
        Pattern p = Pattern.compile("(?m)^Row:\\s*\\d+\\s+display_name=(.*?),\\s*data1=(.*)$");
        Matcher m = p.matcher(out);
        StringBuilder sb = new StringBuilder();
        int count = 0;
        while (m.find() && count < 40) {
            String name = m.group(1).trim();
            String phone = m.group(2).trim();
            if (!kwLow.isEmpty() && !(name.toLowerCase(Locale.ROOT).contains(kwLow) || phone.toLowerCase(Locale.ROOT).contains(kwLow))) {
                continue;
            }
            count++;
            sb.append(count).append(". ").append(name).append("：").append(phone).append('\n');
        }
        String data = count == 0
                ? (kwLow.isEmpty() ? "未找到联系人。" : "通讯录中未找到「" + keyword + "」。")
                : ("共找到 " + count + " 条联系人：\n" + sb.toString().trim());
        return new QueryResult(true, true, "已底层直读通讯录（" + count + " 条）", data);
    }

    private static QueryResult queryCalendar(IVdService svc, String range, String keyword) throws Exception {
        ZoneId zone = ZoneId.systemDefault();
        LocalDate today = LocalDate.now(zone);
        long startMs = today.atStartOfDay(zone).toInstant().toEpochMilli();
        long endMs = ("week".equals(range) || "7d".equals(range))
                ? today.plusDays(7).atStartOfDay(zone).toInstant().toEpochMilli()
                : today.plusDays(1).atStartOfDay(zone).toInstant().toEpochMilli();
        String out = svc.exec("content query --uri content://com.android.calendar/events --projection title:dtstart:eventLocation --where \"dtstart>=" + startMs + " AND dtstart<" + endMs + "\" --sort \"dtstart ASC\"");
        if (out == null || !out.startsWith("exit=0")) {
            return new QueryResult(false, true, "系统拒绝访问日历，可改用界面读取", "");
        }
        if (out.contains("No result found")) {
            return new QueryResult(true, true, "暂无日程", "所选时间段内暂无日历日程。");
        }
        DateTimeFormatter fmt = DateTimeFormatter.ofPattern("MM-dd HH:mm", Locale.ROOT);
        String kwLow = keyword == null ? "" : keyword.trim().toLowerCase(Locale.ROOT);
        Pattern p = Pattern.compile("(?m)^Row:\\s*\\d+\\s+title=(.*?),\\s*dtstart=(\\d+),\\s*eventLocation=(.*)$");
        Matcher m = p.matcher(out);
        StringBuilder sb = new StringBuilder();
        int count = 0;
        while (m.find() && count < 30) {
            String title = m.group(1).trim();
            long ts = 0L;
            try { ts = Long.parseLong(m.group(2)); } catch (Throwable ignored) {}
            String loc = m.group(3).trim();
            if ("NULL".equalsIgnoreCase(loc)) loc = "";
            if (!kwLow.isEmpty() && !(title.toLowerCase(Locale.ROOT).contains(kwLow) || loc.toLowerCase(Locale.ROOT).contains(kwLow))) {
                continue;
            }
            count++;
            String timeStr = ts > 0 ? Instant.ofEpochMilli(ts).atZone(zone).format(fmt) : "";
            sb.append(count).append(". [").append(timeStr).append("] ").append(title)
              .append(loc.isEmpty() ? "" : ("（地点：" + loc + "）")).append('\n');
        }
        String data = count == 0 ? "所选时间段内暂无匹配的日程。" : ("共 " + count + " 条日程：\n" + sb.toString().trim());
        return new QueryResult(true, true, "已底层直读日历（" + count + " 条）", data);
    }

    private static QueryResult queryNotifications(IVdService svc, String keyword) throws Exception {
        String out = svc.exec("dumpsys notification --noredact");
        if (out == null || !out.startsWith("exit=0")) {
            return new QueryResult(false, true, "系统拒绝读取通知栏", "");
        }
        String kwLow = keyword == null ? "" : keyword.trim().toLowerCase(Locale.ROOT);
        String[] blocks = out.split("NotificationRecord\\(");
        StringBuilder sb = new StringBuilder();
        int count = 0;
        for (int i = 1; i < blocks.length && count < 25; i++) {
            String b = blocks[i];
            if (b.length() > 4000) b = b.substring(0, 4000);
            Matcher pkgM = Pattern.compile("pkg=([^\\s]+)").matcher(b);
            String pkg = pkgM.find() ? pkgM.group(1) : "";
            if (pkg.isEmpty() || "android".equals(pkg) || "com.android.systemui".equals(pkg) || "com.framegif.studio".equals(pkg)) continue;
            Matcher titleM = Pattern.compile("android\\.title=String \\(([^\\n)]+)\\)").matcher(b);
            Matcher textM = Pattern.compile("android\\.text=String \\(([^\\n)]+)\\)").matcher(b);
            String title = titleM.find() ? titleM.group(1).trim() : "";
            String text = textM.find() ? textM.group(1).trim() : "";
            if (title.isEmpty() && text.isEmpty()) continue;
            String combined = (pkg + " " + title + " " + text).toLowerCase(Locale.ROOT);
            if (!kwLow.isEmpty() && !combined.contains(kwLow)) continue;
            count++;
            sb.append(count).append(". [").append(pkg).append("] ").append(title)
              .append(text.isEmpty() ? "" : ("：" + text)).append('\n');
        }
        String data = count == 0 ? "当前通知栏没有匹配的通知。" : ("当前通知栏共有 " + count + " 条通知：\n" + sb.toString().trim());
        return new QueryResult(true, true, "已底层直读通知栏（" + count + " 条）", data);
    }

    static JSONObject toJson(QueryResult r) {
        JSONObject o = new JSONObject();
        try {
            o.put("ok", r.ok);
            o.put("shizukuAvailable", r.shizukuAvailable);
            o.put("summary", r.summary);
            o.put("data", r.data);
        } catch (Throwable ignored) {}
        return o;
    }
}
