package com.framegif.studio;

import java.time.*;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** One local clock for chat and voice. Never invent a delay for an invalid time. */
final class TaskTime {
    private TaskTime() {}
    private static final Pattern NUMBER = Pattern.compile("[零〇一二两三四五六七八九十]+(?=年|月|日|号|点|时|分|个?小时|分钟)");
    private static final Pattern CLOCK = Pattern.compile(
            "(?:(?:(\\d{4})[-/年])?(\\d{1,2})[-/月](\\d{1,2})(?:[日号]|(?=[ T]))\\s*T?\\s*|(大后天|后天|明天|今天|每日|每天)\\s*)?"
            + "(凌晨|早上|上午|下午|傍晚|晚上|今晚|明早|明晚|中午)?\\s*(?<!\\d)(\\d{1,2})\\s*(?:[:：](\\d{2})(?::(\\d{2}))?|[点时]钟?\\s*(半|一刻|三刻|\\d{1,2})?分?)");
    private static final Pattern DELAY = Pattern.compile(
            "(?:(\\d+(?:\\.\\d+)?|半)\\s*个?小时(半)?)?\\s*(?:(\\d+)\\s*分钟)?\\s*(?:(\\d+)\\s*秒钟?)?\\s*(?:后|以后)");
    private static final Pattern ISO = Pattern.compile("\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d.*(?:Z|[+-]\\d\\d:?\\d\\d)$");

    private static String normal(String raw) {
        Matcher m = NUMBER.matcher((raw == null ? "" : raw.trim()).replace('两','二').replace('〇','零'));
        StringBuffer out = new StringBuffer();
        while (m.find()) {
            String value = m.group();
            int ten = value.indexOf('十');
            String digits = "零一二三四五六七八九";
            int n = 0;
            if (ten >= 0) {
                n = (ten == 0 ? 1 : digits.indexOf(value.charAt(0))) * 10;
                if (ten + 1 < value.length()) n += digits.indexOf(value.charAt(ten + 1));
            } else {
                for (int i = 0; i < value.length(); i++) n = n * 10 + digits.indexOf(value.charAt(i));
            }
            m.appendReplacement(out, String.valueOf(n));
        }
        return m.appendTail(out).toString();
    }

    private static long later(double minutes, ZonedDateTime now) {
        if (!Double.isFinite(minutes) || minutes <= 0 || minutes > 5256000) throw new IllegalArgumentException("请确认延后时间");
        return now.toInstant().plusMillis(Math.round(minutes * 60000)).toEpochMilli();
    }

    private static double delayMinutes(Matcher d) {
        double h = d.group(1) == null ? 0 : "半".equals(d.group(1)) ? 0.5 : Double.parseDouble(d.group(1));
        return 60 * h + (d.group(2) == null ? 0 : 30)
                + (d.group(3) == null ? 0 : Integer.parseInt(d.group(3)))
                + (d.group(4) == null ? 0 : Integer.parseInt(d.group(4)) / 60.0);
    }

    private static long clockAt(Matcher c, int offset, boolean daily, ZonedDateTime now) {
        String day = c.group(4) == null ? "" : c.group(4);
        String period = c.group(5) == null ? "" : c.group(5);
        int hour = Integer.parseInt(c.group(6));
        String part = c.group(7) != null ? c.group(7) : c.group(9);
        int minute = part == null ? 0 : "半".equals(part) ? 30 : "一刻".equals(part) ? 15
                : "三刻".equals(part) ? 45 : Integer.parseInt(part);
        int second = c.group(8) == null ? 0 : Integer.parseInt(c.group(8));
        if (period.matches("明晚|今晚|下午|晚上|傍晚") && hour >= 1 && hour < 12) hour += 12;
        if ("中午".equals(period) && hour >= 1 && hour <= 5) hour += 12;
        if ("凌晨".equals(period) && hour == 12) hour = 0;
        if ("大后天".equals(day)) offset = 3;
        else if ("后天".equals(day)) offset = 2;
        else if ("明天".equals(day) || period.startsWith("明")) offset = 1;
        else if ("今天".equals(day) || "今晚".equals(period)) offset = 0;
        LocalDate date = now.toLocalDate();
        if (c.group(2) != null) {
            date = LocalDate.of(c.group(1) == null ? now.getYear() : Integer.parseInt(c.group(1)),
                    Integer.parseInt(c.group(2)), Integer.parseInt(c.group(3)));
            if (c.group(1) == null && date.isBefore(now.toLocalDate())) date = date.plusYears(1);
        } else if (offset >= 0) date = date.plusDays(offset);
        LocalDateTime local = date.atTime(hour, minute, second);
        ZonedDateTime when = local.atZone(now.getZone());
        if (!when.toLocalDateTime().equals(local)) throw new IllegalArgumentException("该时刻在本地时区不存在");
        if (!when.isAfter(now) && c.group(2) == null && (offset < 0 || daily)) when = when.plusDays(1);
        return when.toInstant().toEpochMilli();
    }

    private static long parse(String raw, int offset, boolean daily, ZonedDateTime now, boolean strict) {
        String str = normal(raw);
        if (str.isEmpty()) return 0;
        if (ISO.matcher(str).matches()) {
            return OffsetDateTime.parse(str.replaceFirst("([+-]\\d{2})(\\d{2})$", "$1:$2")).toInstant().toEpochMilli();
        }
        Matcher c = CLOCK.matcher(str);
        if (!c.find()) {
            Matcher d = DELAY.matcher(str);
            while (d.find()) {
                if (d.group(1) == null && d.group(3) == null && d.group(4) == null) continue;
                return later(delayMinutes(d), now);
            }
            return 0;
        }
        if (strict && (c.start() != 0 || c.end() != str.length())) throw new IllegalArgumentException("请确认完整日期和时间");
        return clockAt(c, offset, daily, now);
    }

    /** 用户原话里按出现顺序排列的时间点：[起始下标, 触发毫秒]。复合指令（「30分钟后做A，然后23:50做B」）靠它区分各条任务的主时间。 */
    private static List<long[]> spokenRefs(String raw, boolean daily, ZonedDateTime now) {
        List<long[]> out = new ArrayList<>();
        String str = normal(raw);
        if (str.isEmpty()) return out;
        if (ISO.matcher(str).matches()) {
            try {
                out.add(new long[]{0, OffsetDateTime.parse(str.replaceFirst("([+-]\\d{2})(\\d{2})$", "$1:$2")).toInstant().toEpochMilli()});
            } catch (RuntimeException ignore) {}
            return out;
        }
        Matcher c = CLOCK.matcher(str);
        int from = 0;
        while (from < str.length() && c.find(from)) {
            int next = Math.max(c.end(), c.start() + 1);
            try { out.add(new long[]{c.start(), clockAt(c, -1, daily, now)}); } catch (RuntimeException ignore) {}
            from = next;
        }
        Matcher d = DELAY.matcher(str);
        from = 0;
        while (from < str.length() && d.find(from)) {
            int next = Math.max(d.end(), d.start() + 1);
            if (d.group(1) != null || d.group(3) != null || d.group(4) != null) {
                try { out.add(new long[]{d.start(), later(delayMinutes(d), now)}); } catch (RuntimeException ignore) {}
            }
            from = next;
        }
        out.sort((a, b) -> Long.compare(a[0], b[0]));
        return out;
    }

    private static boolean spelled(List<long[]> refs, long when) {
        for (long[] r : refs) if (Math.abs(r[1] - when) <= 1000) return true;
        return false;
    }

    static long resolve(String time, double delay, long timestamp, int offset, String request,
                        boolean daily, ZonedDateTime now) {
        long when = 0;
        try {
            if (offset < -1 || offset > 3650) throw new IllegalArgumentException();
            List<long[]> spoken = spokenRefs(request, daily, now);
            boolean hasTime = time != null && !time.trim().isEmpty();
            // 1) 模型显式给的 time / delayMinutes 若与用户原话中的某个时间点吻合，就采用它（复合指令拆多条任务时各取所需）；
            //    对不上（模型自己猜的时间）则不以它为准，回落到用户原话。
            if (hasTime) {
                try {
                    long t = parse(time, offset, daily, now, true);
                    if (spelled(spoken, t)) when = t;
                } catch (RuntimeException ignore) {}
            }
            if (when == 0 && delay > 0) {
                try {
                    long d = later(delay, now);
                    if (spelled(spoken, d)) when = d;
                } catch (RuntimeException ignore) {}
            }
            // 2) 否则取用户原话里最早提到的那个时间点（「30分钟后做A，然后23:50做B」→ 主时间是先说的延时）。
            if (when == 0 && !spoken.isEmpty()) when = spoken.get(0)[1];
            // 3) 原话里没有可用时间点，退回模型参数 / 时间戳。
            if (when == 0) {
                if (hasTime) when = parse(time, offset, daily, now, true);
                else if (delay > 0) when = later(delay, now);
                else when = timestamp > 1000000000L && timestamp < 100000000000L ? timestamp * 1000L : timestamp;
            }
        } catch (RuntimeException e) {
            throw new IllegalArgumentException("时间无效，请确认具体日期和时分");
        }
        if (when <= now.toInstant().toEpochMilli()) throw new IllegalArgumentException("请指定未来的触发时间");
        return when;
    }
}
