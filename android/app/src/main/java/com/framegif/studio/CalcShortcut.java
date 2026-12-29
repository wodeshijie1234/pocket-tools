package com.framegif.studio;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 通用计算器快捷（不绑定具体厂商/包名）：
 *  - 把口语算式（"十二乘十二" / "144除以12" / "3.5加2" / "算一下 12×12"）规整成标准表达式；
 *  - 在无障碍节点树里按"按键文案/描述"找键、读结果做校验。
 * 任何带计算器键盘的 App 都走同一套逻辑；不是算式就返回 null，交回原有规划链路。
 */
final class CalcShortcut {
    private CalcShortcut() {}

    private static final Pattern CN_RUN = Pattern.compile("[零〇一二两三四五六七八九十百千万点]+");

    /** 口语 → 标准算式（只含数字 + - * / .）；不是算式返回 null。 */
    static String extractExpression(String raw) {
        if (raw == null) return null;
        String s = raw.trim();
        if (s.isEmpty()) return null;
        // 1) 已含阿拉伯数字：沿用 VdAgent 的稳定解析（"打开计算器算 144÷12"）
        String direct = VdAgent.extractArithmetic(s);
        if (direct != null) return direct;
        // 2) 中文数字 + 中文运算符：先规整再校验
        return normalizeSpoken(s);
    }

    /** 是否是"像算式"的话（用于持续聆听时放行算式类指令，不被当成旁人闲聊过滤掉）。 */
    static boolean looksLikeMath(String raw) {
        return extractExpression(raw) != null;
    }

    private static String normalizeSpoken(String raw) {
        String s = raw == null ? "" : raw.trim();
        if (s.isEmpty()) return null;
        // 先处理多字词，避免"乘以"被"乘"抢先切坏
        s = s.replace("乘以", "*").replace("乘上", "*").replace("乘", "*")
             .replace("除以", "/").replace("除", "/")
             .replace("加上", "+").replace("加", "+")
             .replace("减去", "-").replace("减", "-")
             .replace("×", "*").replace("✕", "*").replace("÷", "/")
             .replace("－", "-").replace("—", "-").replace("−", "-")
             .replace("＋", "+").replace("（", "(").replace("）", ")");
        // 去掉口头前缀/疑问词
        s = s.replaceAll("(帮我|请帮我|请|给我|算一下|算一算|算算|计算一下|计算|一下子|一下|等于多少|等于几|等于|得多少|是多少|多少|结果|请问|是)", "");
        s = s.replace("。", "").replace("，", "").replace(",", "").replace("！", "").replace("!", "").replace("？", "").replace("?", "");
        // 中文数字串 → 阿拉伯数字
        Matcher m = CN_RUN.matcher(s);
        StringBuffer sb = new StringBuffer();
        while (m.find()) {
            String num = cnRunToNumber(m.group());
            if (num == null) return null;
            m.appendReplacement(sb, Matcher.quoteReplacement(num));
        }
        m.appendTail(sb);
        String expr = sb.toString().replaceAll("\\s+", "");
        if (expr.length() < 3 || expr.length() > 40) return null;
        if (!expr.matches("[0-9+\\-*/().]+")) return null;
        boolean hasDigit = false, hasOp = false;
        for (int i = 0; i < expr.length(); i++) {
            char c = expr.charAt(i);
            if (c >= '0' && c <= '9') hasDigit = true;
            if (c == '+' || c == '-' || c == '*' || c == '/') hasOp = true;
        }
        return (hasDigit && hasOp) ? expr : null;
    }

    private static String cnRunToNumber(String run) {
        if (run == null || run.isEmpty()) return null;
        int dot = run.indexOf('点');
        if (dot >= 0) {
            String ip = cnInt(run.substring(0, dot));
            String fp = run.substring(dot + 1);
            StringBuilder f = new StringBuilder();
            for (int i = 0; i < fp.length(); i++) {
                char fc = fp.charAt(i) == '〇' ? '零' : fp.charAt(i);
                int d = "零一二三四五六七八九".indexOf(fc);
                if (d < 0) return null;
                f.append(d);
            }
            if (ip == null || ip.isEmpty()) return f.length() == 0 ? null : "0." + f;
            return f.length() == 0 ? ip : ip + "." + f;
        }
        String v = cnInt(run);
        return v == null || v.isEmpty() ? null : v;
    }

    /** 中文整数（零/〇/一..九/两/十/百/千/万）→ 阿拉伯数字字符串；非法返回 null。 */
    private static String cnInt(String s) {
        if (s == null || s.isEmpty()) return null;
        String digits = "零一二三四五六七八九";
        long total = 0, section = 0, number = 0;
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '〇') c = '零';
            if (c == '两') c = '二';
            int d = digits.indexOf(c);
            if (d >= 0) {
                number = d; // 零/〇 占位为 0
                continue;
            }
            long unit;
            switch (c) {
                case '十': unit = 10; break;
                case '百': unit = 100; break;
                case '千': unit = 1000; break;
                case '万': unit = 10000; break;
                default: return null;
            }
            if (unit == 10000) {
                total = (total + section + number) * 10000;
                section = 0;
                number = 0;
                continue;
            }
            if (number == 0 && unit == 10) number = 1; // "十二" = 12
            section += number * unit;
            number = 0;
        }
        long v = total + section + number;
        if (v >= 1_000_000_000_000L) return null;
        return String.valueOf(v);
    }

    // ------------------------------------------------------------ 按键 / 读数匹配

    /** 在无障碍节点里找一个可点按键：数字/运算符按文案或描述精确匹配。 */
    static JSONObject findKey(JSONArray nodes, String key) {
        if (nodes == null || key == null) return null;
        for (int i = 0; i < nodes.length(); i++) {
            JSONObject n = nodes.optJSONObject(i);
            if (n == null || n.optInt("c") != 1 || n.optInt("disabled") != 0 || n.optInt("ico") != 0) continue;
            int x = n.optInt("x"), y = n.optInt("y");
            if (x <= 0 || y <= 0) continue;
            String t = n.optString("t", "").trim();
            String desc = n.optString("d", "").trim();
            if (keyMatches(key, t, desc)) return n;
        }
        return null;
    }

    private static boolean keyMatches(String key, String t, String desc) {
        switch (key) {
            case "C": {
                if (t.matches("(?i)^(c|ac|ce)$")) return true;
                return desc.matches(".*(清除|清空|重置).*");
            }
            case "=": {
                if (t.equals("=")) return true;
                return desc.matches(".*(等于|计算|结果|完成|确认).*");
            }
            case ".": {
                if (t.equals(".") || t.equals("。")) return true;
                return desc.matches(".*(小数点|点).*") && desc.length() <= 4;
            }
            case "+": return t.matches("[+＋]") || desc.matches(".*(加号|加|相加).*");
            case "-": return t.matches("[-－−—]") || desc.matches(".*(减号|减|相减).*");
            case "*": return t.matches("[×xX*✕·]") || desc.matches(".*(乘法|乘|相乘).*");
            case "/": return t.matches("[÷/]") || desc.matches(".*(除法|除|相除).*");
            default:
                // 数字：文案就是要按的那个数字，防 "12" 误当 "1"
                return t.equals(key);
        }
    }

    /** 屏幕上是否已经显示出期望结果（如 "144" / "144 计算结果" / "12×12=144"）。 */
    static boolean showsResult(JSONArray nodes, String expect) {
        if (nodes == null || expect == null || expect.isEmpty()) return false;
        for (int i = 0; i < nodes.length(); i++) {
            JSONObject n = nodes.optJSONObject(i);
            if (n == null || n.optInt("c") == 1) continue; // 按键不算结果
            String t = n.optString("t", "").trim();
            if (t.isEmpty()) continue;
            String core = t.replace(" ", "");
            if (core.contains("=")) {
                String after = core.substring(core.lastIndexOf('=') + 1);
                if (after.equals(expect)) return true;
                if (after.startsWith(expect) && after.length() > expect.length()
                        && !Character.isDigit(after.charAt(expect.length()))
                        && after.charAt(expect.length()) != '.') return true;
                continue;
            }
            // 不含 = 的展示节点：不能是还带着运算符的算式，只能是结果本身
            if (t.matches(".*[×÷+−*\\-/].*")) continue;
            if (t.matches("^" + Pattern.quote(expect) + "(?:[^0-9.].*)?$")) return true;
        }
        return false;
    }
}
