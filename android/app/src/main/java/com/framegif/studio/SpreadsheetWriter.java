package com.framegif.studio;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

/**
 * Plain Java so the actual workbook can be opened and checked in offline tests.
 *
 * 样式约定（让模型通过 save_file(docType=xlsx) 交付的表也好看、可按要求改风格）：
 * - 主题 theme：blue（默认商务蓝）/ green / orange / purple / dark / gray / plain（黑白朴素：无底纹、黑细线、黑字）；
 * - 选项 zebra（斑马行）、freeze（冻结首行）、filter（自动筛选）可单独开关；
 * - 多工作表：CSV 内容里单独一行 `## sheet: 工作表名` 分节，每节一个工作表；
 * - 表头加粗居中、正文微软雅黑 10.5 自动换行、首列加粗、数字右对齐，列宽与行高按内容估算。
 */
final class SpreadsheetWriter {
    private SpreadsheetWriter() {}

    private static final int STYLE_BODY = 1;
    private static final int STYLE_HEADER = 2;
    private static final int STYLE_BODY_ZEBRA = 3;
    private static final int STYLE_NUM = 4;
    private static final int STYLE_NUM_ZEBRA = 5;
    private static final int STYLE_FIRST = 6;
    private static final int STYLE_FIRST_ZEBRA = 7;

    private static final Pattern SHEET_MARK = Pattern.compile("^#{2,3}\\s*sheet\\s*[:：]\\s*(.+)$", Pattern.CASE_INSENSITIVE);

    private static final class Opts {
        String theme = "blue";
        String headerFill = "2563EB";
        String headerText = "FFFFFF";
        String firstColor = "1E3A8A";
        String zebraColor = "F3F6FC";
        String borderColor = "D5DCE8";
        String textColor = "1F2937";
        boolean headerFilled = true;
        boolean zebra = true;
        boolean freeze = true;
        boolean filter = true;

        static boolean on(String v, boolean def) {
            if (v == null) return def;
            String s = v.trim().toLowerCase(Locale.ROOT);
            if (s.equals("0") || s.equals("false") || s.equals("no") || s.equals("off")) return false;
            if (s.equals("1") || s.equals("true") || s.equals("yes") || s.equals("on")) return true;
            return def;
        }

        static Opts parse(String raw) {
            Opts o = new Opts();
            Map<String, String> kv = new LinkedHashMap<>();
            if (raw != null) {
                for (String part : raw.split(";")) {
                    int eq = part.indexOf('=');
                    if (eq > 0) kv.put(part.substring(0, eq).trim().toLowerCase(Locale.ROOT), part.substring(eq + 1).trim());
                }
            }
            applyTheme(o, kv.get("theme"));
            o.zebra = on(kv.get("zebra"), !"plain".equals(o.theme));
            o.freeze = on(kv.get("freeze"), true);
            o.filter = on(kv.get("filter"), true);
            return o;
        }

        static void applyTheme(Opts o, String theme) {
            String t = theme == null ? "blue" : theme.trim().toLowerCase(Locale.ROOT);
            o.theme = t;
            o.headerFilled = true;
            o.headerText = "FFFFFF";
            switch (t) {
                case "plain": case "black": case "mono": case "simple": case "minimal":
                    o.theme = "plain";
                    o.headerFilled = false;
                    o.headerText = "111827";
                    o.firstColor = "111827";
                    o.zebraColor = "";
                    o.borderColor = "111827";
                    o.textColor = "111827";
                    break;
                case "green": case "teal":
                    o.theme = "green";
                    o.headerFill = "0F766E";
                    o.firstColor = "115E59";
                    o.zebraColor = "F0FDFA";
                    o.borderColor = "B5D6CF";
                    break;
                case "orange": case "amber":
                    o.theme = "orange";
                    o.headerFill = "C2410C";
                    o.firstColor = "9A3412";
                    o.zebraColor = "FFF7ED";
                    o.borderColor = "E8C7A5";
                    break;
                case "purple": case "violet":
                    o.theme = "purple";
                    o.headerFill = "7C3AED";
                    o.firstColor = "5B21B6";
                    o.zebraColor = "F5F3FF";
                    o.borderColor = "D6CCF5";
                    break;
                case "dark": case "slate": case "navy":
                    o.theme = "dark";
                    o.headerFill = "1E293B";
                    o.firstColor = "0F172A";
                    o.zebraColor = "F1F5F9";
                    o.borderColor = "CBD5E1";
                    o.textColor = "0F172A";
                    break;
                case "gray": case "grey":
                    o.theme = "gray";
                    o.headerFill = "475569";
                    o.firstColor = "334155";
                    o.zebraColor = "F1F5F9";
                    o.borderColor = "CBD5E1";
                    break;
                default: // blue
                    o.theme = "blue";
                    o.headerFill = "2563EB";
                    o.headerText = "FFFFFF";
                    o.firstColor = "1E3A8A";
                    o.zebraColor = "F3F6FC";
                    o.borderColor = "D5DCE8";
                    o.textColor = "1F2937";
            }
        }
    }

    private static final class SheetData {
        String name;
        List<List<String>> rows;
    }

    /** 默认样式（blue）下生成，保留旧签名兼容。 */
    static File buildXlsx(File cache, String sheetTitle, String csvText, String displayName) throws Exception {
        return buildXlsx(cache, sheetTitle, csvText, displayName, "");
    }

    /**
     * @param optsRaw 形如 "theme=plain;zebra=0;freeze=1;filter=1"（可省略，默认 blue 全套）
     */
    static File buildXlsx(File cache, String sheetTitle, String csvText, String displayName, String optsRaw) throws Exception {
        Opts opts = Opts.parse(optsRaw);
        List<SheetData> sheets = parseSheets(csvText, sheetTitle);
        if (sheets.isEmpty()) throw new java.io.IOException("没有可用的表格数据");

        List<String> shared = new ArrayList<>();
        Map<String, Integer> indices = new HashMap<>();
        int[] textCells = {0};
        String[] sheetXmls = new String[sheets.size()];
        for (int i = 0; i < sheets.size(); i++) {
            sheetXmls[i] = buildSheetXml(sheets.get(i), opts, shared, indices, textCells);
        }

        StringBuilder sst = new StringBuilder();
        sst.append("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>")
                .append("<sst xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\" count=\"")
                .append(textCells[0]).append("\" uniqueCount=\"").append(shared.size()).append("\">");
        for (String s : shared) {
            sst.append("<si><t xml:space=\"preserve\">").append(xmlEsc(s)).append("</t></si>");
        }
        sst.append("</sst>");
        String sharedStrings = sst.toString();

        String styles = buildStyles(opts);

        StringBuilder wb = new StringBuilder();
        wb.append("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>")
                .append("<workbook xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\" ")
                .append("xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\"><sheets>");
        for (int i = 0; i < sheets.size(); i++) {
            wb.append("<sheet name=\"").append(xmlEsc(sheets.get(i).name)).append("\" sheetId=\"").append(i + 1)
                    .append("\" r:id=\"rId").append(i + 1).append("\"/>");
        }
        wb.append("</sheets><calcPr calcId=\"0\" fullCalcOnLoad=\"1\"/></workbook>");
        String workbook = wb.toString();

        int base = sheets.size();
        StringBuilder rels = new StringBuilder();
        rels.append("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>")
                .append("<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">");
        for (int i = 0; i < sheets.size(); i++) {
            rels.append("<Relationship Id=\"rId").append(i + 1)
                    .append("\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet\" Target=\"worksheets/sheet")
                    .append(i + 1).append(".xml\"/>");
        }
        rels.append("<Relationship Id=\"rId").append(base + 1)
                .append("\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings\" Target=\"sharedStrings.xml\"/>");
        rels.append("<Relationship Id=\"rId").append(base + 2)
                .append("\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles\" Target=\"styles.xml\"/>");
        rels.append("</Relationships>");
        String workbookRels = rels.toString();

        StringBuilder ct = new StringBuilder();
        ct.append("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>")
                .append("<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\">")
                .append("<Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/>")
                .append("<Default Extension=\"xml\" ContentType=\"application/xml\"/>")
                .append("<Override PartName=\"/xl/workbook.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml\"/>");
        for (int i = 0; i < sheets.size(); i++) {
            ct.append("<Override PartName=\"/xl/worksheets/sheet").append(i + 1)
                    .append(".xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml\"/>");
        }
        ct.append("<Override PartName=\"/xl/styles.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml\"/>")
                .append("<Override PartName=\"/xl/sharedStrings.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml\"/>")
                .append("</Types>");
        String contentTypes = ct.toString();

        String rootRels = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>"
                + "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">"
                + "<Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"xl/workbook.xml\"/>"
                + "</Relationships>";

        File dir = new File(cache, "agent-docs");
        if (!dir.isDirectory() && !dir.mkdirs()) throw new Exception("无法创建输出目录");
        File file = new File(dir, displayName.endsWith(".xlsx") ? displayName : displayName + ".xlsx");
        try (ZipOutputStream zos = new ZipOutputStream(new FileOutputStream(file))) {
            put(zos, "[Content_Types].xml", contentTypes);
            put(zos, "_rels/.rels", rootRels);
            put(zos, "xl/workbook.xml", workbook);
            put(zos, "xl/_rels/workbook.xml.rels", workbookRels);
            put(zos, "xl/styles.xml", styles);
            put(zos, "xl/sharedStrings.xml", sharedStrings);
            for (int i = 0; i < sheetXmls.length; i++) {
                put(zos, "xl/worksheets/sheet" + (i + 1) + ".xml", sheetXmls[i]);
            }
        }
        return file;
    }

    private static String buildSheetXml(SheetData sd, Opts opts, List<String> shared, Map<String, Integer> indices, int[] textCells) throws Exception {
        List<List<String>> rows = sd.rows;
        int maxCol = 0;
        for (List<String> row : rows) maxCol = Math.max(maxCol, row.size());
        if (rows.size() > 1048576 || maxCol > 16384) throw new java.io.IOException("表格行列数超限");
        String dimRef = "A1:" + colName(Math.max(0, maxCol - 1)) + rows.size();

        // 列宽：按各列内容估算（中文按 2 个单位宽），首列短一点，长文本列封顶 42
        int[] colW = new int[Math.max(1, maxCol)];
        for (int c = 0; c < maxCol; c++) {
            int widest = 4;
            for (List<String> row : rows) {
                String v = c < row.size() ? row.get(c) : "";
                if (v == null || v.isEmpty()) continue;
                for (String part : v.split("\n")) widest = Math.max(widest, displayWidth(part));
            }
            int cap = c == 0 ? 18 : (widest <= 24 ? 26 : 42);
            colW[c] = Math.min(cap, Math.max(8, widest + 2));
        }

        StringBuilder sheet = new StringBuilder();
        sheet.append("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>")
                .append("<worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\">")
                .append("<dimension ref=\"").append(dimRef).append("\"/>")
                .append("<sheetViews><sheetView showGridLines=\"0\" workbookViewId=\"0\">");
        if (opts.freeze) sheet.append("<pane ySplit=\"1\" topLeftCell=\"A2\" activePane=\"bottomLeft\" state=\"frozen\"/>");
        sheet.append("</sheetView></sheetViews>")
                .append("<sheetFormatPr defaultRowHeight=\"18\"/>");
        if (maxCol > 0) {
            sheet.append("<cols>");
            for (int c = 0; c < maxCol; c++) {
                sheet.append("<col min=\"").append(c + 1).append("\" max=\"").append(c + 1)
                        .append("\" width=\"").append(colW[c]).append("\" customWidth=\"1\"/>");
            }
            sheet.append("</cols>");
        }
        // OOXML schema: <sheetData> wraps all rows and MUST exist; autoFilter comes AFTER sheetData.
        sheet.append("<sheetData>");
        for (int r = 0; r < rows.size(); r++) {
            List<String> row = rows.get(r);
            int ht = r == 0 ? 28 : rowHeight(row, colW);
            boolean zebra = opts.zebra && r > 0 && ((r - 1) % 2 == 1);
            sheet.append("<row r=\"").append(r + 1).append("\" ht=\"").append(ht).append("\" customHeight=\"1\">");
            for (int c = 0; c < row.size(); c++) {
                String ref = colName(c) + (r + 1);
                String val = row.get(c);
                // Identifiers with leading zeroes and long account/order numbers must stay text.
                boolean numeric = val != null && val.length() <= 15 && val.matches("-?(?:0|[1-9]\\d*)(\\.\\d+)?");
                int style;
                if (r == 0) style = STYLE_HEADER;
                else if (numeric) style = zebra ? STYLE_NUM_ZEBRA : STYLE_NUM;
                else if (c == 0) style = zebra ? STYLE_FIRST_ZEBRA : STYLE_FIRST;
                else style = zebra ? STYLE_BODY_ZEBRA : STYLE_BODY;
                sheet.append("<c r=\"").append(ref).append("\" s=\"").append(style).append("\"");
                if (numeric) {
                    sheet.append("><v>").append(xmlEsc(val)).append("</v></c>");
                } else {
                    String text = val == null ? "" : val;
                    if (text.length() > 32767) throw new java.io.IOException("单元格内容过长");
                    if (isFormula(text)) {
                        // 以 = 开头的内容写成真 Excel 公式（SUM/AVERAGE/IF/跨表引用等），打开后自动重算
                        sheet.append("><f>").append(xmlEsc(text.substring(1).trim())).append("</f></c>");
                        continue;
                    }
                    textCells[0]++;
                    Integer idx = indices.get(text);
                    if (idx == null) { idx = shared.size(); shared.add(text); indices.put(text, idx); }
                    sheet.append(" t=\"s\"><v>").append(idx).append("</v></c>");
                }
            }
            sheet.append("</row>");
        }
        sheet.append("</sheetData>");
        if (opts.filter && rows.size() > 1 && maxCol > 1) {
            sheet.append("<autoFilter ref=\"").append(dimRef).append("\"/>");
        }
        sheet.append("</worksheet>");
        return sheet.toString();
    }

    private static String buildStyles(Opts o) {
        String headerFill = o.headerFilled
                ? "<fill><patternFill patternType=\"solid\"><fgColor rgb=\"FF" + o.headerFill + "\"/><bgColor indexed=\"64\"/></patternFill></fill>"
                : "<fill><patternFill patternType=\"none\"/></fill>";
        String zebraFill = (o.zebraColor == null || o.zebraColor.isEmpty())
                ? "<fill><patternFill patternType=\"none\"/></fill>"
                : "<fill><patternFill patternType=\"solid\"><fgColor rgb=\"FF" + o.zebraColor + "\"/><bgColor indexed=\"64\"/></patternFill></fill>";
        String fonts = "<fonts count=\"3\">"
                + "<font><sz val=\"10.5\"/><color rgb=\"FF" + o.textColor + "\"/><name val=\"Microsoft YaHei\"/><family val=\"2\"/></font>"
                + "<font><b/><sz val=\"10.5\"/><color rgb=\"FF" + o.headerText + "\"/><name val=\"Microsoft YaHei\"/><family val=\"2\"/></font>"
                + "<font><b/><sz val=\"10.5\"/><color rgb=\"FF" + o.firstColor + "\"/><name val=\"Microsoft YaHei\"/><family val=\"2\"/></font>"
                + "</fonts>";
        String fills = "<fills count=\"4\"><fill><patternFill patternType=\"none\"/></fill><fill><patternFill patternType=\"gray125\"/></fill>"
                + headerFill + zebraFill + "</fills>";
        String borders = "<borders count=\"2\"><border><left/><right/><top/><bottom/><diagonal/></border>"
                + "<border><left style=\"thin\"><color rgb=\"FF" + o.borderColor + "\"/></left><right style=\"thin\"><color rgb=\"FF" + o.borderColor + "\"/></right><top style=\"thin\"><color rgb=\"FF" + o.borderColor + "\"/></top><bottom style=\"thin\"><color rgb=\"FF" + o.borderColor + "\"/></bottom><diagonal/></border></borders>";
        String headerXf = "<xf numFmtId=\"0\" fontId=\"1\" fillId=\"" + (o.headerFilled ? 2 : 0) + "\" borderId=\"1\" xfId=\"0\" applyFont=\"1\""
                + (o.headerFilled ? " applyFill=\"1\"" : "") + " applyBorder=\"1\" applyAlignment=\"1\"><alignment horizontal=\"center\" vertical=\"center\" wrapText=\"1\"/></xf>";
        String cellXfs = "<cellXfs count=\"8\">"
                + "<xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"0\" xfId=\"0\"/>"
                + "<xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"1\" xfId=\"0\" applyBorder=\"1\" applyAlignment=\"1\"><alignment vertical=\"top\" wrapText=\"1\"/></xf>"
                + headerXf
                + "<xf numFmtId=\"0\" fontId=\"0\" fillId=\"3\" borderId=\"1\" xfId=\"0\" applyFill=\"1\" applyBorder=\"1\" applyAlignment=\"1\"><alignment vertical=\"top\" wrapText=\"1\"/></xf>"
                + "<xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"1\" xfId=\"0\" applyBorder=\"1\" applyAlignment=\"1\"><alignment horizontal=\"right\" vertical=\"top\"/></xf>"
                + "<xf numFmtId=\"0\" fontId=\"0\" fillId=\"3\" borderId=\"1\" xfId=\"0\" applyFill=\"1\" applyBorder=\"1\" applyAlignment=\"1\"><alignment horizontal=\"right\" vertical=\"top\"/></xf>"
                + "<xf numFmtId=\"0\" fontId=\"2\" fillId=\"0\" borderId=\"1\" xfId=\"0\" applyFont=\"1\" applyBorder=\"1\" applyAlignment=\"1\"><alignment vertical=\"top\" wrapText=\"1\"/></xf>"
                + "<xf numFmtId=\"0\" fontId=\"2\" fillId=\"3\" borderId=\"1\" xfId=\"0\" applyFont=\"1\" applyFill=\"1\" applyBorder=\"1\" applyAlignment=\"1\"><alignment vertical=\"top\" wrapText=\"1\"/></xf>"
                + "</cellXfs>";
        return "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>"
                + "<styleSheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\">"
                + fonts + fills + borders
                + "<cellStyleXfs count=\"1\"><xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"0\"/></cellStyleXfs>"
                + cellXfs
                + "<cellStyles count=\"1\"><cellStyle name=\"Normal\" xfId=\"0\" builtinId=\"0\"/></cellStyles>"
                + "</styleSheet>";
    }

    /** 解析多工作表：CSV 里单独一行 `## sheet: 名称` 开始新表；没有标记时整份为一个表。 */
    private static List<SheetData> parseSheets(String csvText, String sheetTitle) {
        List<SheetData> out = new ArrayList<>();
        if (csvText == null) return out;
        String text = csvText;
        if (!text.isEmpty() && text.charAt(0) == '\ufeff') text = text.substring(1);
        String[] lines = text.replace("\r\n", "\n").replace("\r", "\n").split("\n", -1);
        String curName = null;
        StringBuilder buf = new StringBuilder();
        boolean inQuotes = false;
        for (String line : lines) {
            boolean mark = false;
            if (!inQuotes) {
                Matcher m = SHEET_MARK.matcher(line.trim());
                if (m.matches()) {
                    mark = true;
                    addSheet(out, curName == null ? sheetTitle : curName, buf.toString(), sheetTitle);
                    curName = m.group(1).trim();
                    buf.setLength(0);
                }
            }
            if (!mark) {
                buf.append(line).append('\n');
                int q = 0;
                for (int i = 0; i < line.length(); i++) if (line.charAt(i) == '"') q++;
                if ((q & 1) == 1) inQuotes = !inQuotes;
            }
        }
        addSheet(out, curName == null ? sheetTitle : curName, buf.toString(), sheetTitle);
        // 工作表名去重
        Map<String, Integer> seen = new HashMap<>();
        for (SheetData sd : out) {
            Integer c = seen.get(sd.name);
            if (c == null) { seen.put(sd.name, 1); continue; }
            int n = c + 1;
            String nn = sd.name + "_" + n;
            while (seen.containsKey(nn)) { n++; nn = sd.name + "_" + n; }
            seen.put(sd.name, n);
            seen.put(nn, 1);
            sd.name = nn;
        }
        return out;
    }

    private static void addSheet(List<SheetData> out, String rawName, String csv, String fallbackTitle) {
        List<List<String>> rows = parseCsv(csv);
        if (rows.isEmpty()) return;
        SheetData sd = new SheetData();
        sd.name = sanitizeSheetName(rawName, fallbackTitle);
        sd.rows = rows;
        out.add(sd);
    }

    private static String sanitizeSheetName(String raw, String fallback) {
        String t = raw == null ? "" : raw.trim();
        if (t.isEmpty()) t = fallback == null ? "" : fallback.trim();
        t = t.replaceAll("[\\\\/*?:\\[\\]]", "");
        t = t.replaceAll("^'+|'+$", "").trim();
        if (t.isEmpty()) t = "汇总";
        return t.substring(0, Math.min(28, t.length()));
    }

    /** 以 = 开头的单元格视为 Excel 公式（排除 ==、=> 等纯文本）。 */
    private static boolean isFormula(String text) {
        if (text == null || text.length() < 2 || text.charAt(0) != '=') return false;
        char c1 = text.charAt(1);
        if (c1 == '=' || c1 == '>' || c1 == '<' || c1 == ' ' || c1 == '\t' || c1 == '\n' || c1 == '\r') return false;
        return true;
    }

    /** 估算显示宽度：CJK/全角算 2，其余算 1。 */
    private static int displayWidth(String s) {
        int w = 0;
        if (s == null) return 0;
        for (int i = 0; i < s.length(); i++) w += isWide(s.charAt(i)) ? 2 : 1;
        return w;
    }

    private static boolean isWide(char ch) {
        return (ch >= 0x1100 && ch <= 0x115F) || (ch >= 0x2E80 && ch <= 0xA4CF) || (ch >= 0xAC00 && ch <= 0xD7A3)
                || (ch >= 0xF900 && ch <= 0xFAFF) || (ch >= 0xFE30 && ch <= 0xFE6F) || (ch >= 0xFF00 && ch <= 0xFF60)
                || (ch >= 0xFFE0 && ch <= 0xFFE6) || (ch >= 0x3000 && ch <= 0x303E);
    }

    /** 根据换行后各列需要的行数估算行高（15 磅/行 + 上下留白，上限 300）。 */
    private static int rowHeight(List<String> row, int[] colW) {
        int lines = 1;
        for (int c = 0; c < row.size(); c++) {
            String v = row.get(c);
            if (v == null || v.isEmpty()) continue;
            int usable = Math.max(4, colW[Math.min(c, colW.length - 1)] - 1);
            int n = 0;
            for (String part : v.split("\n", -1)) {
                int dw = displayWidth(part);
                n += Math.max(1, (int) Math.ceil(dw / (double) usable));
            }
            if (n > lines) lines = n;
        }
        return Math.min(300, Math.max(20, 15 * lines + 5));
    }

    /** Build a real document before publishing or sharing. Never label plain text as a binary format. */
    private static String colName(int c) {
        StringBuilder sb = new StringBuilder();
        c++;
        while (c > 0) {
            c--;
            sb.insert(0, (char) ('A' + c % 26));
            c /= 26;
        }
        return sb.toString();
    }

    private static String xmlEsc(String s) {
        StringBuilder sb = new StringBuilder(s.length() + 8);
        for (int i = 0; i < s.length(); i++) {
            char ch = s.charAt(i);
            switch (ch) {
                case '&': sb.append("&amp;"); break;
                case '<': sb.append("&lt;"); break;
                case '>': sb.append("&gt;"); break;
                case '"': sb.append("&quot;"); break;
                case '\'': sb.append("&apos;"); break;
                default:
                    if ((ch >= 0x20 && ch < 0xfffe) || ch == '\t' || ch == '\n' || ch == '\r') sb.append(ch);
            }
        }
        return sb.toString();
    }

    private static void put(ZipOutputStream zos, String name, String content) throws Exception {
        zos.putNextEntry(new ZipEntry(name));
        zos.write(content.getBytes(StandardCharsets.UTF_8));
        zos.closeEntry();
    }

    /**
     * Quote-aware CSV parser: supports "quoted,fields" with "" escapes, CRLF.
     * 另外兼容「未加引号的 Excel 公式」：以 = 开头的单元格里，括号内的逗号（如 =ROUND(A2/100,2)、
     * =IF(A1="是",1,2)）视为公式的一部分而不是分列——否则公式会被逗号切成碎片、整张表错列挤在一起。
     */
    static List<List<String>> parseCsv(String text) {
        List<List<String>> rows = new ArrayList<>();
        if (text == null || text.trim().isEmpty()) return rows;
        if (text.charAt(0) == '\ufeff') text = text.substring(1);
        String[] lines = text.replace("\r\n", "\n").replace("\r", "\n").split("\n", -1);
        List<String> cur = new ArrayList<>();
        StringBuilder cell = new StringBuilder();
        boolean inQuotes = false;
        boolean any = false;
        boolean formula = false, formulaStr = false;
        int parenDepth = 0;
        for (String line : lines) {
            if (inQuotes) cell.append('\n');
            for (int i = 0; i < line.length(); i++) {
                char ch = line.charAt(i);
                if (inQuotes) {
                    if (ch == '"') {
                        if (i + 1 < line.length() && line.charAt(i + 1) == '"') { cell.append('"'); i++; }
                        else inQuotes = false;
                    } else cell.append(ch);
                } else if (formula) {
                    // 未加引号的公式单元格：按括号深度吸收逗号；引号内为公式字符串（如 "已过期"）
                    cell.append(ch);
                    if (formulaStr) {
                        if (ch == '"') {
                            if (i + 1 < line.length() && line.charAt(i + 1) == '"') { cell.append('"'); i++; }
                            else formulaStr = false;
                        }
                    } else if (ch == '"') {
                        formulaStr = true;
                    } else if (ch == '(') {
                        parenDepth++;
                    } else if (ch == ')') {
                        if (parenDepth > 0) parenDepth--;
                    } else if (ch == ',' && parenDepth <= 0 && !hasOpenFormulaQuote(cell)) {
                        // 括号外的逗号：公式结束，正常分列
                        // 若公式本身还没写完（如 =IF(A1,"是",1) 之外残留）——仍按分列处理
                        cell.setLength(cell.length() - 1);
                        cur.add(cell.toString().trim());
                        cell.setLength(0);
                        any = true;
                        formula = false;
                        formulaStr = false;
                        parenDepth = 0;
                    }
                } else {
                    if (ch == '"') { inQuotes = true; any = true; }
                    else if (ch == ',') { cur.add(cell.toString()); cell.setLength(0); any = true; }
                    else {
                        if (cell.length() == 0 && ch == '=') { formula = true; parenDepth = 0; formulaStr = false; }
                        cell.append(ch);
                    }
                }
            }
            if (!inQuotes) {
                String last = cell.toString();
                if (any || !last.isEmpty() || !cur.isEmpty()) cur.add(last);
                if (!cur.isEmpty()) rows.add(cur);
                cur = new ArrayList<>();
                cell.setLength(0);
                any = false;
                formula = false; formulaStr = false; parenDepth = 0;
            }
        }
        if (inQuotes) throw new IllegalArgumentException("CSV 引号不完整，请重新生成");
        return rows;
    }

    private static boolean hasOpenFormulaQuote(StringBuilder cell) {
        int q = 0;
        for (int i = 0; i < cell.length(); i++) if (cell.charAt(i) == '"') q++;
        return (q & 1) == 1;
    }
}
