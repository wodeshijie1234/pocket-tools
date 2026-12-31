package com.framegif.studio;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

/**
 * Plain Java so the actual workbook can be opened and checked in offline tests.
 *
 * 样式约定（让模型通过 save_file(docType=xlsx) 交付的表也好看）：
 * - 表头：蓝底白字加粗、居中、行高 28，冻结首行 + 自动筛选；
 * - 正文：微软雅黑 10.5，细边框，自动换行、顶端对齐；偶数数据行淡蓝斑马；
 * - 首列（通常是分组/模块列）：深蓝加粗，作为分组标题更醒目；
 * - 纯数字单元格右对齐；列宽按各列内容估算（中文按 2 个宽度），行高按换行行数估算。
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

    /** Parse CSV text (quote-aware) and write a real .xlsx to cache. Returns the file. */
    static File buildXlsx(File cache, String sheetTitle, String csvText, String displayName) throws Exception {
        List<List<String>> rows = parseCsv(csvText);
        if (rows.isEmpty()) throw new java.io.IOException("没有可用的表格数据");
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

        // sharedStrings：Excel/WPS 原生结构（比 inlineStr 兼容面更广）。
        List<String> shared = new ArrayList<>();
        java.util.Map<String,Integer> indices = new java.util.HashMap<>();
        int textCells = 0;
        StringBuilder sheet = new StringBuilder();
        sheet.append("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>")
                .append("<worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\">")
                .append("<dimension ref=\"").append(dimRef).append("\"/>")
                .append("<sheetViews><sheetView showGridLines=\"0\" workbookViewId=\"0\"><pane ySplit=\"1\" topLeftCell=\"A2\" activePane=\"bottomLeft\" state=\"frozen\"/></sheetView></sheetViews>")
                .append("<sheetFormatPr defaultRowHeight=\"18\"/>");
        if (maxCol > 0) {
            sheet.append("<cols>");
            for (int c = 0; c < maxCol; c++) {
                sheet.append("<col min=\"").append(c + 1).append("\" max=\"").append(c + 1)
                        .append("\" width=\"").append(colW[c]).append("\" customWidth=\"1\"/>");
            }
            sheet.append("</cols>");
        }
        // OOXML schema: <sheetData> wraps all rows and MUST exist; headerFooter comes AFTER sheetData.
        sheet.append("<sheetData>");
        for (int r = 0; r < rows.size(); r++) {
            List<String> row = rows.get(r);
            int ht = r == 0 ? 28 : rowHeight(row, colW);
            boolean zebra = r > 0 && ((r - 1) % 2 == 1);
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
                    textCells++;
                    Integer idx = indices.get(text);
                    if (idx == null) { idx = shared.size(); shared.add(text); indices.put(text,idx); }
                    sheet.append(" t=\"s\"><v>").append(idx).append("</v></c>");
                }
            }
            sheet.append("</row>");
        }
        sheet.append("</sheetData>");
        if (rows.size() > 1 && maxCol > 1) {
            sheet.append("<autoFilter ref=\"").append(dimRef).append("\"/>");
        }
        sheet.append("</worksheet>");
        String sheetXml = sheet.toString();

        StringBuilder sst = new StringBuilder();
        sst.append("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>")
                .append("<sst xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\" count=\"")
                .append(textCells).append("\" uniqueCount=\"").append(shared.size()).append("\">");
        for (String s : shared) {
            sst.append("<si><t xml:space=\"preserve\">").append(xmlEsc(s)).append("</t></si>");
        }
        sst.append("</sst>");
        String sharedStrings = sst.toString();

        String styles = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>"
                + "<styleSheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\">"
                + "<fonts count=\"3\">"
                + "<font><sz val=\"10.5\"/><color rgb=\"FF1F2937\"/><name val=\"Microsoft YaHei\"/><family val=\"2\"/></font>"
                + "<font><b/><sz val=\"10.5\"/><color rgb=\"FFFFFFFF\"/><name val=\"Microsoft YaHei\"/><family val=\"2\"/></font>"
                + "<font><b/><sz val=\"10.5\"/><color rgb=\"FF1E3A8A\"/><name val=\"Microsoft YaHei\"/><family val=\"2\"/></font>"
                + "</fonts>"
                + "<fills count=\"4\">"
                + "<fill><patternFill patternType=\"none\"/></fill>"
                + "<fill><patternFill patternType=\"gray125\"/></fill>"
                + "<fill><patternFill patternType=\"solid\"><fgColor rgb=\"FF2563EB\"/><bgColor indexed=\"64\"/></patternFill></fill>"
                + "<fill><patternFill patternType=\"solid\"><fgColor rgb=\"FFF3F6FC\"/><bgColor indexed=\"64\"/></patternFill></fill>"
                + "</fills>"
                + "<borders count=\"2\">"
                + "<border><left/><right/><top/><bottom/><diagonal/></border>"
                + "<border><left style=\"thin\"><color rgb=\"FFD5DCE8\"/></left><right style=\"thin\"><color rgb=\"FFD5DCE8\"/></right><top style=\"thin\"><color rgb=\"FFD5DCE8\"/></top><bottom style=\"thin\"><color rgb=\"FFD5DCE8\"/></bottom><diagonal/></border>"
                + "</borders>"
                + "<cellStyleXfs count=\"1\"><xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"0\"/></cellStyleXfs>"
                + "<cellXfs count=\"8\">"
                + "<xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"0\" xfId=\"0\"/>"
                + "<xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"1\" xfId=\"0\" applyBorder=\"1\" applyAlignment=\"1\"><alignment vertical=\"top\" wrapText=\"1\"/></xf>"
                + "<xf numFmtId=\"0\" fontId=\"1\" fillId=\"2\" borderId=\"1\" xfId=\"0\" applyFont=\"1\" applyFill=\"1\" applyBorder=\"1\" applyAlignment=\"1\"><alignment horizontal=\"center\" vertical=\"center\" wrapText=\"1\"/></xf>"
                + "<xf numFmtId=\"0\" fontId=\"0\" fillId=\"3\" borderId=\"1\" xfId=\"0\" applyFill=\"1\" applyBorder=\"1\" applyAlignment=\"1\"><alignment vertical=\"top\" wrapText=\"1\"/></xf>"
                + "<xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"1\" xfId=\"0\" applyBorder=\"1\" applyAlignment=\"1\"><alignment horizontal=\"right\" vertical=\"top\"/></xf>"
                + "<xf numFmtId=\"0\" fontId=\"0\" fillId=\"3\" borderId=\"1\" xfId=\"0\" applyFill=\"1\" applyBorder=\"1\" applyAlignment=\"1\"><alignment horizontal=\"right\" vertical=\"top\"/></xf>"
                + "<xf numFmtId=\"0\" fontId=\"2\" fillId=\"0\" borderId=\"1\" xfId=\"0\" applyFont=\"1\" applyBorder=\"1\" applyAlignment=\"1\"><alignment vertical=\"top\" wrapText=\"1\"/></xf>"
                + "<xf numFmtId=\"0\" fontId=\"2\" fillId=\"3\" borderId=\"1\" xfId=\"0\" applyFont=\"1\" applyFill=\"1\" applyBorder=\"1\" applyAlignment=\"1\"><alignment vertical=\"top\" wrapText=\"1\"/></xf>"
                + "</cellXfs><cellStyles count=\"1\"><cellStyle name=\"Normal\" xfId=\"0\" builtinId=\"0\"/></cellStyles></styleSheet>";

        String workbook = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>"
                + "<workbook xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\" "
                + "xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\">"
                + "<sheets><sheet name=\"" + xmlEsc(sheetTabName(sheetTitle)) + "\" sheetId=\"1\" r:id=\"rId1\"/></sheets></workbook>";
        String workbookRels = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>"
                + "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">"
                + "<Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet\" Target=\"worksheets/sheet1.xml\"/>"
                + "<Relationship Id=\"rId2\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings\" Target=\"sharedStrings.xml\"/>"
                + "<Relationship Id=\"rId3\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles\" Target=\"styles.xml\"/>"
                + "</Relationships>";
        String contentTypes = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>"
                + "<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\">"
                + "<Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/>"
                + "<Default Extension=\"xml\" ContentType=\"application/xml\"/>"
                + "<Override PartName=\"/xl/workbook.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml\"/>"
                + "<Override PartName=\"/xl/worksheets/sheet1.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml\"/>"
                + "<Override PartName=\"/xl/styles.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml\"/>"
                + "<Override PartName=\"/xl/sharedStrings.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml\"/>"
                + "</Types>";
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
            put(zos, "xl/worksheets/sheet1.xml", sheetXml);
        }
        return file;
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

    private static String sheetTabName(String title) {
        String t = title == null || title.trim().isEmpty() ? "汇总" : title.trim();
        String clean = t.replaceAll("[\\\\/*?:\\[\\]]", "");
        clean = clean.replaceAll("^'+|'+$", "").trim();
        if (clean.isEmpty()) return "汇总";
        return clean.substring(0, Math.min(28, clean.length()));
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

    /** Quote-aware CSV parser: supports "quoted,fields" with "" escapes, CRLF. */
    static List<List<String>> parseCsv(String text) {
        List<List<String>> rows = new ArrayList<>();
        if (text == null || text.trim().isEmpty()) return rows;
        if (text.charAt(0) == '\ufeff') text = text.substring(1);
        String[] lines = text.replace("\r\n", "\n").replace("\r", "\n").split("\n", -1);
        List<String> cur = new ArrayList<>();
        StringBuilder cell = new StringBuilder();
        boolean inQuotes = false;
        boolean any = false;
        for (String line : lines) {
            if (inQuotes) cell.append('\n');
            for (int i = 0; i < line.length(); i++) {
                char ch = line.charAt(i);
                if (inQuotes) {
                    if (ch == '"') {
                        if (i + 1 < line.length() && line.charAt(i + 1) == '"') { cell.append('"'); i++; }
                        else inQuotes = false;
                    } else cell.append(ch);
                } else {
                    if (ch == '"') { inQuotes = true; any = true; }
                    else if (ch == ',') { cur.add(cell.toString()); cell.setLength(0); any = true; }
                    else cell.append(ch);
                }
            }
            if (!inQuotes) {
                String last = cell.toString();
                if (any || !last.isEmpty() || !cur.isEmpty()) cur.add(last);
                if (!cur.isEmpty()) rows.add(cur);
                cur = new ArrayList<>();
                cell.setLength(0);
                any = false;
            }
        }
        if (inQuotes) throw new IllegalArgumentException("CSV 引号不完整，请重新生成");
        return rows;
    }
}
