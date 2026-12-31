package com.framegif.studio;

import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.graphics.pdf.PdfDocument;
import android.text.StaticLayout;
import android.text.TextPaint;
import android.os.Environment;
import android.provider.MediaStore;

import androidx.core.content.FileProvider;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

/** Generate a document, publish it to Downloads and share its read-only URI. */
public final class SimpleDocWriter {

    private SimpleDocWriter() {}

    public static File buildXlsx(Context ctx, String sheetTitle, String csvText, String displayName) throws Exception {
        return buildXlsx(ctx, sheetTitle, csvText, displayName, "");
    }

    public static File buildXlsx(Context ctx, String sheetTitle, String csvText, String displayName, String xlsxOpts) throws Exception {
        return SpreadsheetWriter.buildXlsx(ctx.getCacheDir(), sheetTitle, csvText, displayName, xlsxOpts);
    }

    static File buildDocument(Context ctx, String type, String title, String content, String stem) throws Exception {
        return buildDocument(ctx, type, title, content, stem, "");
    }

    /** @param xlsxOpts 仅 xlsx 用：形如 theme=plain;zebra=0;freeze=1;filter=1 */
    static File buildDocument(Context ctx, String type, String title, String content, String stem, String xlsxOpts) throws Exception {
        if (content.trim().isEmpty()) throw new java.io.IOException("文件内容为空");
        switch (type) {
            case "xlsx": return buildXlsx(ctx, title, content, stem, xlsxOpts);
            case "docx": return DocStudioPlugin.buildDocxFromText(ctx,title,content,stem);
            case "pdf": return buildPdf(ctx,content,stem);
            case "json": {
                org.json.JSONTokener parser = new org.json.JSONTokener(content);
                parser.nextValue();
                if (parser.nextClean()!=0) throw new java.io.IOException("JSON 内容包含多余文本");
                break;
            }
            case "csv":
                if (SpreadsheetWriter.parseCsv(content).isEmpty()) throw new java.io.IOException("没有可用的表格数据");
                break;
            case "md": case "html": case "svg": case "txt": break;
            default: throw new java.io.IOException("不支持该文件格式");
        }
        return buildText(ctx,content,stem+"."+type);
    }

    private static File buildPdf(Context ctx, String text, String stem) throws Exception {
        File dir=new File(ctx.getCacheDir(),"agent-docs");
        if (!dir.isDirectory() && !dir.mkdirs()) throw new java.io.IOException("无法创建输出目录");
        File out=new File(dir,stem+".pdf");
        TextPaint paint=new TextPaint(android.graphics.Paint.ANTI_ALIAS_FLAG);
        paint.setTextSize(12);
        StaticLayout layout=StaticLayout.Builder.obtain(text,0,text.length(),paint,515)
                .setLineSpacing(3,1).setIncludePad(false).build();
        PdfDocument pdf=new PdfDocument();
        try {
            int pageNumber=0;
            for (int line=0;line<layout.getLineCount();) {
                int top=layout.getLineTop(line);
                int next=line+1;
                while(next<layout.getLineCount() && layout.getLineBottom(next)-top<=762) next++;
                PdfDocument.Page page=pdf.startPage(new PdfDocument.PageInfo.Builder(595,842,++pageNumber).create());
                try {
                    android.graphics.Canvas canvas=page.getCanvas();
                    canvas.translate(40,40-top);
                    canvas.clipRect(0,top,515,layout.getLineTop(next));
                    layout.draw(canvas);
                } finally { pdf.finishPage(page); }
                line=next;
            }
            try (FileOutputStream stream=new FileOutputStream(out)) { pdf.writeTo(stream); }
        } finally { pdf.close(); }
        return out;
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
                values.put(MediaStore.MediaColumns.IS_PENDING, 1);
                Uri uri = ctx.getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                if (uri == null) return null;
                try {
                    try (OutputStream os = ctx.getContentResolver().openOutputStream(uri);
                         InputStream is = new FileInputStream(src)) {
                        if (os == null) throw new java.io.IOException("无法写入下载目录");
                        byte[] buf = new byte[8192];
                        int n;
                        while ((n = is.read(buf)) > 0) os.write(buf, 0, n);
                    }
                    values.clear();
                    values.put(MediaStore.MediaColumns.IS_PENDING, 0);
                    if (ctx.getContentResolver().update(uri, values, null, null) != 1)
                        throw new java.io.IOException("下载文件未完成");
                    return uri;
                } catch (Exception e) {
                    ctx.getContentResolver().delete(uri, null, null);
                    return null;
                }
            }
            File pubDir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "口袋妖怪");
            if (!pubDir.isDirectory()) pubDir.mkdirs();
            File dst = new File(pubDir, src.getName());
            if (!dst.createNewFile()) return null;
            try (InputStream is = new FileInputStream(src); OutputStream os = new FileOutputStream(dst)) {
                byte[] buf = new byte[8192];
                int n;
                while ((n = is.read(buf)) > 0) os.write(buf, 0, n);
            } catch (Exception failed) {
                dst.delete();
                return null;
            }
            return Uri.fromFile(dst);
        } catch (Throwable t) {
            return null;
        }
    }

    static boolean shareGeneratedImage(Context ctx, String dataUrl, java.util.function.BooleanSupplier active) throws Exception {
        if (dataUrl == null || dataUrl.length() > 24 * 1024 * 1024 || !dataUrl.startsWith("data:image/")) return false;
        int start = dataUrl.indexOf(";base64,");
        if (start < 0 || start > 64 || !active.getAsBoolean()) return false;
        byte[] data = android.util.Base64.decode(dataUrl.substring(start + 8), android.util.Base64.DEFAULT);
        android.graphics.BitmapFactory.Options bounds = new android.graphics.BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        android.graphics.BitmapFactory.decodeByteArray(data, 0, data.length, bounds);
        if (bounds.outWidth < 1 || bounds.outHeight < 1 || bounds.outMimeType == null
                || !bounds.outMimeType.matches("image/(png|jpeg|webp|gif)")) return false;
        String ext = bounds.outMimeType.substring(6).replace("jpeg", "jpg");
        File cache = new File(ctx.getCacheDir(), "voice-images");
        if (!cache.isDirectory() && !cache.mkdirs()) return false;
        File image = File.createTempFile("voice-", "." + ext, cache);
        boolean opened = false;
        try {
            try (FileOutputStream out = new FileOutputStream(image)) { out.write(data); }
            Uri uri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", image);
            android.app.KeyguardManager lock = (android.app.KeyguardManager) ctx.getSystemService(Context.KEYGUARD_SERVICE);
            opened = (lock == null || !lock.isKeyguardLocked()) && active.getAsBoolean()
                    && showChooser(ctx, uri, image, bounds.outMimeType, true);
            return opened;
        } finally {
            if (!opened) image.delete();
        }
    }

    /** A chooser request is not a delivery receipt. Share the published URI, never a second copy. */
    static boolean showChooser(Context ctx, Uri published, File file, String mimeType, boolean share) {
        try {
            Uri uri = (published != null && "content".equals(published.getScheme())) ? published
                    : FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", file);
            Intent action = new Intent(share ? Intent.ACTION_SEND : Intent.ACTION_VIEW);
            if (share) {
                action.setType(mimeType).putExtra(Intent.EXTRA_STREAM, uri).putExtra(Intent.EXTRA_TITLE, file.getName());
                action.setClipData(android.content.ClipData.newRawUri(file.getName(),uri));
            } else action.setDataAndType(uri,mimeType);
            action.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            String title = mimeType.startsWith("image/") ? "分享图片" : "分享文档";
            Intent chooser = Intent.createChooser(action, share ? title : "选择应用打开文件");
            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(chooser);
            return true;
        } catch (RuntimeException unavailable) { return false; }
    }

    public static String mimeFor(String name) {
        int dot = name == null ? -1 : name.lastIndexOf('.');
        String ext = dot >= 0 ? name.substring(dot + 1).toLowerCase() : "";
        if (ext.equals("pdf")) return "application/pdf";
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
}
