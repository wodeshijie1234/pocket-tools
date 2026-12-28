package com.framegif.studio;

import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Environment;
import android.provider.MediaStore;

import androidx.core.content.FileProvider;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

/**
 * Minimal OOXML spreadsheet writer for the phone agent's make_doc action.
 * No POI dependency: xlsx = zip of tiny XML parts, inline-string cells only,
 * single sheet, thin black borders, bold header row (朴素格式，无装饰).
 */
public final class SimpleDocWriter {

    private SimpleDocWriter() {}

    private static final int STYLE_PLAIN = 0;
    private static final int STYLE_BORDER = 1;
    private static final int STYLE_HEADER = 2;

    /** Parse CSV text (quote-aware) and write a real .xlsx to cache. Returns the file. */
    public static File buildXlsx(Context ctx, String sheetTitle, String csvText, String displayName) throws Exception {
        List<List<String>> rows = parseCsv(csvText);
        if (rows.isEmpty()) rows.add(new ArrayList<>());
        int maxRow = rows.size();
        int maxCol = 0;
        for (List<String> row : rows) maxCol = Math.max(maxCol, row.size());
        String dimRef = "A1:" + colName(Math.max(0, maxCol - 1)) + Math.max(1, maxRow);

        // sharedStrings：Excel/WPS 原生结构（比 inlineStr 兼容面更广）。
        List<String> shared = new ArrayList<>();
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
                boolean numeric = val != null && !val.isEmpty() && val.matches("-?\\d+(\\.\\d+)?");
                sheet.append("<c r=\"").append(ref).append("\" s=\"").append(style).append("\"");
                if (numeric) {
                    sheet.append("><v>").append(xmlEsc(val)).append("</v></c>");
                } else {
                    String text = val == null ? "" : val;
                    int idx = shared.indexOf(text);
                    if (idx < 0) { shared.add(text); idx = shared.size() - 1; }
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
                .append(shared.size()).append("\" uniqueCount=\"").append(shared.size()).append("\">");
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

        File dir = new File(ctx.getCacheDir(), "agent-docs");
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

    /** Write plain text file (txt/csv) into cache dir. */
    public static File buildText(Context ctx, String content, String displayName) throws Exception {
        File dir = new File(ctx.getCacheDir(), "agent-docs");
        if (!dir.isDirectory() && !dir.mkdirs()) throw new Exception("无法创建输出目录");
        File file = new File(dir, displayName);
        try (FileOutputStream fos = new FileOutputStream(file)) {
            fos.write(content.getBytes(StandardCharsets.UTF_8));
        }
        return file;
    }

    /** Save a copy into public Downloads/口袋妖怪 (visible to 文件管理器). Returns Uri or null. */
    public static Uri saveToDownloads(Context ctx, File src, String mimeType) {
        try {
            if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.Q) {
                ContentValues values = new ContentValues();
                values.put(MediaStore.MediaColumns.DISPLAY_NAME, src.getName());
                values.put(MediaStore.MediaColumns.MIME_TYPE, mimeType);
                values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/口袋妖怪");
                Uri uri = ctx.getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                if (uri == null) return null;
                try (OutputStream os = ctx.getContentResolver().openOutputStream(uri);
                     InputStream is = new FileInputStream(src)) {
                    byte[] buf = new byte[8192];
                    int n;
                    while ((n = is.read(buf)) > 0) os.write(buf, 0, n);
                }
                return uri;
            }
            File pubDir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "口袋妖怪");
            if (!pubDir.isDirectory()) pubDir.mkdirs();
            File dst = new File(pubDir, src.getName());
            try (OutputStream os = new FileOutputStream(dst); InputStream is = new FileInputStream(src)) {
                byte[] buf = new byte[8192];
                int n;
                while ((n = is.read(buf)) > 0) os.write(buf, 0, n);
            }
            return Uri.fromFile(dst);
        } catch (Throwable t) {
            return null;
        }
    }

    /** Open a generated file in the system browser / viewer chooser. Must run on UI thread. */
    public static void openFile(Context ctx, File file, String mimeType) {
        try {
            Uri uri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", file);
            Intent view = new Intent(Intent.ACTION_VIEW);
            view.setDataAndType(uri, mimeType);
            view.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            Intent chooser = Intent.createChooser(view, "选择应用打开文件");
            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(chooser);
        } catch (Throwable ignored) {}
    }

    /** System share sheet for a generated file. Must run on UI thread. */
    public static void shareFile(Context ctx, File file, String mimeType, String title) {
        try {
            Uri uri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", file);
            Intent send = new Intent(Intent.ACTION_SEND);
            send.setType(mimeType);
            send.putExtra(Intent.EXTRA_STREAM, uri);
            send.putExtra(Intent.EXTRA_TITLE, title == null ? file.getName() : title);
            send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            Intent chooser = Intent.createChooser(send, "分享文档");
            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(chooser);
        } catch (Throwable ignored) {}
    }

    public static String mimeFor(String name) {
        int dot = name == null ? -1 : name.lastIndexOf('.');
        String ext = dot >= 0 ? name.substring(dot + 1).toLowerCase() : "";
        if (ext.equals("xlsx")) return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
        if (ext.equals("docx")) return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
        if (ext.equals("html") || ext.equals("htm")) return "text/html";
        if (ext.equals("svg")) return "image/svg+xml";
        if (ext.equals("json")) return "application/json";
        if (ext.equals("js")) return "application/javascript";
        if (ext.equals("css")) return "text/css";
        if (ext.equals("xml")) return "application/xml";
        if (ext.equals("md") || ext.equals("markdown")) return "text/markdown";
        if (ext.equals("csv")) return "text/csv";
        return "text/plain";
    }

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
                    if (ch >= 0x20 || ch == '\t' || ch == '\n' || ch == '\r') sb.append(ch);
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
        return rows;
    }
}
