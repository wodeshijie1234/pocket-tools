package com.framegif.studio;

import java.time.*;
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
                double h = d.group(1) == null ? 0 : "半".equals(d.group(1)) ? 0.5 : Double.parseDouble(d.group(1));
                double mins = 60 * h + (d.group(2) == null ? 0 : 30)
                        + (d.group(3) == null ? 0 : Integer.parseInt(d.group(3)))
                        + (d.group(4) == null ? 0 : Integer.parseInt(d.group(4)) / 60.0);
                return later(mins, now);
            }
            return 0;
        }
        if (strict && (c.start() != 0 || c.end() != str.length())) throw new IllegalArgumentException("请确认完整日期和时间");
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

    static long resolve(String time, double delay, long timestamp, int offset, String request,
                        boolean daily, ZonedDateTime now) {
        long when;
        try {
            if (offset < -1 || offset > 3650) throw new IllegalArgumentException();
            // Prefer a clock explicitly spoken by the user over a guessed model timestamp.
            when = parse(request, -1, daily, now, false);
            if (when == 0) {
                if (time != null && !time.trim().isEmpty()) when = parse(time, offset, daily, now, true);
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
