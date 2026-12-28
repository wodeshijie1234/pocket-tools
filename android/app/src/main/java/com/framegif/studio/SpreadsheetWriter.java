package com.framegif.studio;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

/** Plain Java so the actual workbook can be opened and checked in offline tests. */
final class SpreadsheetWriter {
    private SpreadsheetWriter() {}

    private static final int STYLE_BORDER = 1;
    private static final int STYLE_HEADER = 2;

    /** Parse CSV text (quote-aware) and write a real .xlsx to cache. Returns the file. */
    static File buildXlsx(File cache, String sheetTitle, String csvText, String displayName) throws Exception {
        List<List<String>> rows = parseCsv(csvText);
        if (rows.isEmpty()) throw new java.io.IOException("没有可用的表格数据");
        int maxCol = 0;
        for (List<String> row : rows) maxCol = Math.max(maxCol, row.size());
        if (rows.size() > 1048576 || maxCol > 16384) throw new java.io.IOException("表格行列数超限");
        String dimRef = "A1:" + colName(Math.max(0, maxCol - 1)) + rows.size();

        // sharedStrings：Excel/WPS 原生结构（比 inlineStr 兼容面更广）。
        List<String> shared = new ArrayList<>();
        java.util.Map<String,Integer> indices = new java.util.HashMap<>();
        int textCells = 0;
        StringBuilder sheet = new StringBuilder();
        sheet.append("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>")
                .append("<worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\">")
                .append("<dimension ref=\"").append(dimRef).append("\"/>")
                .append("<sheetViews><sheetView workbookViewId=\"0\"><pane ySplit=\"1\" topLeftCell=\"A2\" activePane=\"bottomLeft\" state=\"frozen\"/></sheetView></sheetViews>");
        // OOXML schema: <sheetData> wraps all rows and MUST exist; headerFooter comes AFTER sheetData.
        sheet.append("<sheetData>");
        for (int r = 0; r < rows.size(); r++) {
            List<String> row = rows.get(r);
            int style = r == 0 ? STYLE_HEADER : STYLE_BORDER;
            sheet.append("<row r=\"").append(r + 1).append("\">");
            for (int c = 0; c < row.size(); c++) {
                String ref = colName(c) + (r + 1);
                String val = row.get(c);
                // Identifiers with leading zeroes and long account/order numbers must stay text.
                boolean numeric = val != null && val.length() <= 15 && val.matches("-?(?:0|[1-9]\\d*)(\\.\\d+)?");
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
                + "<fonts count=\"2\"><font><sz val=\"11\"/><name val=\"Calibri\"/></font><font><b/><sz val=\"11\"/><name val=\"Calibri\"/></font></fonts>"
                + "<fills count=\"2\"><fill><patternFill patternType=\"none\"/></fill><fill><patternFill patternType=\"gray125\"/></fill></fills>"
                + "<borders count=\"2\"><border><left/><right/><top/><bottom/><diagonal/></border>"
                + "<border><left style=\"thin\"><color auto=\"1\"/></left><right style=\"thin\"><color auto=\"1\"/></right><top style=\"thin\"><color auto=\"1\"/></top><bottom style=\"thin\"><color auto=\"1\"/></bottom><diagonal/></border></borders>"
                + "<cellStyleXfs count=\"1\"><xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"0\"/></cellStyleXfs>"
                + "<cellXfs count=\"3\">"
                + "<xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"0\" xfId=\"0\"/>"
                + "<xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"1\" xfId=\"0\" applyBorder=\"1\"/>"
                + "<xf numFmtId=\"0\" fontId=\"1\" fillId=\"0\" borderId=\"1\" xfId=\"0\" applyBorder=\"1\" applyFont=\"1\"/>"
                + "</cellXfs></styleSheet>";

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
