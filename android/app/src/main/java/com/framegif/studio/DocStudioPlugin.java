package com.framegif.studio;

import android.content.ClipData;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Rect;
import android.graphics.Typeface;
import android.graphics.pdf.PdfDocument;
import android.graphics.pdf.PdfRenderer;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.ParcelFileDescriptor;
import android.provider.MediaStore;
import android.text.Layout;
import android.text.StaticLayout;
import android.text.TextPaint;
import android.util.Xml;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import java.util.zip.ZipOutputStream;
import org.xmlpull.v1.XmlPullParser;

@CapacitorPlugin(name = "DocStudio")
public class DocStudioPlugin extends Plugin {

    private static final String MIME_PDF = "application/pdf";
    private static final String MIME_DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    private static final int A4_W = 1654;
    private static final int A4_H = 2339;
    private final ExecutorService pool = Executors.newSingleThreadExecutor();

    private File resolveCacheFile(String relPath) throws IOException {
        if (relPath == null || relPath.trim().isEmpty()) throw new IOException("文件路径为空");
        File cacheDir = getContext().getCacheDir().getCanonicalFile();
        File target = new File(cacheDir, relPath.replaceFirst("^/+", "")).getCanonicalFile();
        if (!target.getPath().startsWith(cacheDir.getPath() + File.separator)) {
            throw new IOException("非法缓存路径");
        }
        return target;
    }

    private File outputCacheDir() throws IOException {
        File dir = new File(getContext().getCacheDir(), "docstudio-out");
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("无法创建输出缓存目录");
        File[] old = dir.listFiles();
        long cutoff = System.currentTimeMillis() - 6 * 3600_000L;
        if (old != null) {
            for (File f : old) {
                if (f.lastModified() < cutoff) f.delete();
            }
        }
        return dir;
    }

    private static String sanitizeName(String raw, String fallback, String ext) {
        String base = (raw == null ? "" : raw).replaceAll("[\\\\/:*?\"<>|\\r\\n\\t]+", " ").trim();
        if (base.length() > 48) base = base.substring(0, 48).trim();
        if (base.isEmpty()) base = fallback;
        if (base.toLowerCase(Locale.ROOT).endsWith(ext)) return base;
        base = base.replaceAll("\\.(pdf|docx|doc)$", "");
        return base + ext;
    }

    private static String xmlEsc(String s) {
        if (s == null) return "";
        return s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
            .replace("\"", "&quot;").replace("'", "&apos;");
    }

    private static Bitmap decodeScaled(File file, int maxSide) throws IOException {
        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        BitmapFactory.decodeFile(file.getAbsolutePath(), bounds);
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) throw new IOException("无法解码图片：" + file.getName());
        int sample = 1;
        int longest = Math.max(bounds.outWidth, bounds.outHeight);
        while (longest / (sample * 2) >= maxSide) sample *= 2;
        BitmapFactory.Options opts = new BitmapFactory.Options();
        opts.inSampleSize = sample;
        opts.inPreferredConfig = Bitmap.Config.ARGB_8888;
        Bitmap bmp = BitmapFactory.decodeFile(file.getAbsolutePath(), opts);
        if (bmp == null) throw new IOException("图片读取失败");
        return bmp;
    }

    private static Bitmap decodeScaledBytes(byte[] data, int maxSide) {
        if (data == null || data.length == 0) return null;
        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(data, 0, data.length, bounds);
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null;
        int sample = 1;
        int longest = Math.max(bounds.outWidth, bounds.outHeight);
        while (longest / (sample * 2) >= maxSide) sample *= 2;
        BitmapFactory.Options opts = new BitmapFactory.Options();
        opts.inSampleSize = sample;
        opts.inPreferredConfig = Bitmap.Config.ARGB_8888;
        return BitmapFactory.decodeByteArray(data, 0, data.length, opts);
    }

    private String saveToPublicDocuments(File sourceFile, String displayName, String mimeType) throws IOException {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentResolver resolver = getContext().getContentResolver();
            ContentValues values = new ContentValues();
            values.put(MediaStore.MediaColumns.DISPLAY_NAME, displayName);
            values.put(MediaStore.MediaColumns.MIME_TYPE, mimeType);
            values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOCUMENTS + "/PocketTools");
            values.put(MediaStore.MediaColumns.IS_PENDING, 1);
            Uri uri = resolver.insert(MediaStore.Files.getContentUri("external"), values);
            if (uri == null) throw new IOException("无法写入系统文档目录");
            try (InputStream in = new FileInputStream(sourceFile);
                 OutputStream out = resolver.openOutputStream(uri)) {
                if (out == null) throw new IOException("无法打开文档输出流");
                byte[] buf = new byte[16384];
                int n;
                while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
                out.flush();
            } catch (IOException e) {
                resolver.delete(uri, null, null);
                throw e;
            }
            ContentValues done = new ContentValues();
            done.put(MediaStore.MediaColumns.IS_PENDING, 0);
            resolver.update(uri, done, null, null);
            return "文件管理 / Documents / PocketTools";
        } else {
            File dir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOCUMENTS), "PocketTools");
            if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("无法创建 Documents/PocketTools 目录");
            File dst = new File(dir, displayName);
            try (InputStream in = new FileInputStream(sourceFile);
                 FileOutputStream out = new FileOutputStream(dst)) {
                byte[] buf = new byte[16384];
                int n;
                while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
            }
            return "文件管理 / Documents / PocketTools";
        }
    }

    private static final class DocxImage {
        final byte[] jpegBytes;
        final int width;
        final int height;
        DocxImage(byte[] jpegBytes, int width, int height) {
            this.jpegBytes = jpegBytes;
            this.width = width;
            this.height = height;
        }
    }

    private static void writeDocxWithImages(File outFile, List<DocxImage> images, String title) throws IOException {
        final long maxW = 5940000L; // ~6.5 inches in EMU (A4 minus margins)
        final long maxH = 8200000L; // ~9.0 inches in EMU

        StringBuilder rels = new StringBuilder();
        rels.append("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>")
            .append("<Relationships xmlns=\"http://schemas.openxmlformats.org/package/relationships\">");

        StringBuilder body = new StringBuilder();
        if (title != null && !title.trim().isEmpty()) {
            body.append("<w:p><w:pPr><w:jc w:val=\"center\"/><w:spacing w:after=\"200\"/></w:pPr>")
                .append("<w:r><w:rPr><w:b/><w:sz w:val=\"32\"/></w:rPr><w:t>")
                .append(xmlEsc(title.trim()))
                .append("</w:t></w:r></w:p>");
        }

        for (int i = 0; i < images.size(); i++) {
            DocxImage img = images.get(i);
            String rId = "rId" + (i + 1);
            String target = "media/image" + (i + 1) + ".jpg";
            rels.append("<Relationship Id=\"").append(rId)
                .append("\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/image\" Target=\"")
                .append(target).append("\"/>");

            double scale = Math.min(maxW / (double) Math.max(1, img.width), maxH / (double) Math.max(1, img.height));
            long cx = Math.max(9525L, Math.round(img.width * scale));
            long cy = Math.max(9525L, Math.round(img.height * scale));
            int docPrId = i + 1;

            body.append("<w:p><w:pPr><w:jc w:val=\"center\"/><w:spacing w:before=\"60\" w:after=\"120\"/>");
            if (i > 0) body.append("<w:pageBreakBefore/>");
            body.append("</w:pPr><w:r><w:drawing>")
                .append("<wp:inline distT=\"0\" distB=\"0\" distL=\"0\" distR=\"0\" ")
                .append("xmlns:wp=\"http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing\">")
                .append("<wp:extent cx=\"").append(cx).append("\" cy=\"").append(cy).append("\"/>")
                .append("<wp:docPr id=\"").append(docPrId).append("\" name=\"Image ").append(docPrId).append("\"/>")
                .append("<a:graphic xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\">")
                .append("<a:graphicData uri=\"http://schemas.openxmlformats.org/drawingml/2006/picture\">")
                .append("<pic:pic xmlns:pic=\"http://schemas.openxmlformats.org/drawingml/2006/picture\">")
                .append("<pic:nvPicPr><pic:cNvPr id=\"").append(docPrId).append("\" name=\"image").append(docPrId).append(".jpg\"/>")
                .append("<pic:cNvPicPr/></pic:nvPicPr>")
                .append("<pic:blipFill><a:blip r:embed=\"").append(rId)
                .append("\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\"/>")
                .append("<a:stretch><a:fillRect/></a:stretch></pic:blipFill>")
                .append("<pic:spPr><a:xfrm><a:off x=\"0\" y=\"0\"/><a:ext cx=\"").append(cx).append("\" cy=\"").append(cy).append("\"/></a:xfrm>")
                .append("<a:prstGeom prst=\"rect\"><a:avLst/></a:prstGeom></pic:spPr>")
                .append("</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>");
        }
        rels.append("</Relationships>");

        String documentXml = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>"
            + "<w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\" "
            + "xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\">"
            + "<w:body>" + body
            + "<w:sectPr><w:pgSz w:w=\"11906\" w:h=\"16838\"/><w:pgMar w:top=\"720\" w:right=\"720\" w:bottom=\"720\" w:left=\"720\"/></w:sectPr>"
            + "</w:body></w:document>";

        String contentTypes = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>"
            + "<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\">"
            + "<Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/>"
            + "<Default Extension=\"xml\" ContentType=\"application/xml\"/>"
            + "<Default Extension=\"jpg\" ContentType=\"image/jpeg\"/>"
            + "<Override PartName=\"/word/document.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml\"/>"
            + "</Types>";

        String rootRels = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>"
            + "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/relationships\">"
            + "<Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"word/document.xml\"/>"
            + "</Relationships>";

        try (ZipOutputStream zos = new ZipOutputStream(new FileOutputStream(outFile))) {
            putZipUtf8(zos, "[Content_Types].xml", contentTypes);
            putZipUtf8(zos, "_rels/.rels", rootRels);
            putZipUtf8(zos, "word/_rels/document.xml.rels", rels.toString());
            putZipUtf8(zos, "word/document.xml", documentXml);
            for (int i = 0; i < images.size(); i++) {
                zos.putNextEntry(new ZipEntry("word/media/image" + (i + 1) + ".jpg"));
                zos.write(images.get(i).jpegBytes);
                zos.closeEntry();
            }
        }
    }

    private static void putZipUtf8(ZipOutputStream zos, String name, String content) throws IOException {
        zos.putNextEntry(new ZipEntry(name));
        zos.write(content.getBytes(StandardCharsets.UTF_8));
        zos.closeEntry();
    }

    private static byte[] readAllBytes(InputStream in, int maxBytes) throws IOException {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        int total = 0;
        while ((n = in.read(buf)) != -1) {
            int take = Math.min(n, maxBytes - total);
            if (take > 0) {
                bos.write(buf, 0, take);
                total += take;
            }
            if (total >= maxBytes) break;
        }
        return bos.toByteArray();
    }

    private static void drawWatermark(Canvas canvas, String text) {
        if (text == null || text.trim().isEmpty()) return;
        Paint wp = new Paint(Paint.ANTI_ALIAS_FLAG);
        wp.setColor(Color.argb(38, 120, 128, 134));
        wp.setTextSize(34f);
        wp.setTypeface(Typeface.create(Typeface.DEFAULT, Typeface.BOLD));
        canvas.save();
        canvas.rotate(-28f, A4_W / 2f, A4_H / 2f);
        String label = text.trim();
        float stepX = Math.max(360f, wp.measureText(label) + 140f);
        for (float y = -200f; y < A4_H + 400f; y += 260f) {
            for (float x = -300f; x < A4_W + 400f; x += stepX) {
                canvas.drawText(label, x, y, wp);
            }
        }
        canvas.restore();
    }

    private static void drawPageNumber(Canvas canvas, int pageNum, int totalPages) {
        Paint np = new Paint(Paint.ANTI_ALIAS_FLAG);
        np.setColor(Color.parseColor("#6c757d"));
        np.setTextSize(20f);
        np.setTextAlign(Paint.Align.CENTER);
        String label = totalPages > 0 ? ("第 " + pageNum + " / " + totalPages + " 页") : ("第 " + pageNum + " 页");
        canvas.drawText(label, A4_W / 2f, A4_H - 22f, np);
    }

    private String saveImageToGallery(byte[] bytes, String displayName, String mimeType) throws IOException {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentResolver resolver = getContext().getContentResolver();
            ContentValues values = new ContentValues();
            values.put(MediaStore.MediaColumns.DISPLAY_NAME, displayName);
            values.put(MediaStore.MediaColumns.MIME_TYPE, mimeType);
            values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/PocketTools");
            values.put(MediaStore.MediaColumns.IS_PENDING, 1);
            Uri uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
            if (uri == null) throw new IOException("无法写入系统相册");
            try (OutputStream out = resolver.openOutputStream(uri)) {
                if (out == null) throw new IOException("无法打开相册输出流");
                out.write(bytes);
                out.flush();
            } catch (IOException e) {
                resolver.delete(uri, null, null);
                throw e;
            }
            ContentValues done = new ContentValues();
            done.put(MediaStore.MediaColumns.IS_PENDING, 0);
            resolver.update(uri, done, null, null);
            return "相册 / Pictures / PocketTools";
        } else {
            File dir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES), "PocketTools");
            if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("无法创建相册目录");
            File dst = new File(dir, displayName);
            try (FileOutputStream out = new FileOutputStream(dst)) {
                out.write(bytes);
            }
            return "相册 / Pictures / PocketTools";
        }
    }

    private String saveImageToGallery(byte[] jpegBytes, String displayName) throws IOException {
        return saveImageToGallery(jpegBytes, displayName, "image/jpeg");
    }

    @PluginMethod
    public void imagesToPdf(PluginCall call) {
        final JSArray paths = call.getArray("paths");
        final String title = call.getString("title", "").trim();
        final String watermark = call.getString("watermark", "").trim();
        final boolean pageNumbers = Boolean.TRUE.equals(call.getBoolean("pageNumbers", false));
        final String displayName = sanitizeName(call.getString("filename", title), "文档-" + System.currentTimeMillis(), ".pdf");

        if (paths == null || paths.length() == 0) {
            call.resolve(new JSObject().put("ok", false).put("error", "请先拍照或选择至少一张照片"));
            return;
        }

        pool.execute(() -> {
            PdfDocument pdf = new PdfDocument();
            try {
                Paint bgPaint = new Paint();
                bgPaint.setColor(Color.WHITE);
                Paint imgPaint = new Paint(Paint.FILTER_BITMAP_FLAG | Paint.ANTI_ALIAS_FLAG);
                TextPaint titlePaint = new TextPaint(Paint.ANTI_ALIAS_FLAG);
                titlePaint.setColor(Color.parseColor("#1e2422"));
                titlePaint.setTextSize(34f);
                titlePaint.setTypeface(Typeface.create(Typeface.DEFAULT, Typeface.BOLD));

                int margin = 52;
                int count = paths.length();
                for (int i = 0; i < count; i++) {
                    File imgFile = resolveCacheFile(paths.optString(i, ""));
                    Bitmap bmp = decodeScaled(imgFile, 2200);
                    try {
                        PdfDocument.PageInfo info = new PdfDocument.PageInfo.Builder(A4_W, A4_H, i + 1).create();
                        PdfDocument.Page page = pdf.startPage(info);
                        Canvas canvas = page.getCanvas();
                        canvas.drawRect(0, 0, A4_W, A4_H, bgPaint);

                        int topY = margin;
                        if (i == 0 && !title.isEmpty()) {
                            StaticLayout tl = StaticLayout.Builder.obtain(title, 0, title.length(), titlePaint, A4_W - margin * 2)
                                .setAlignment(Layout.Alignment.ALIGN_CENTER).build();
                            canvas.save();
                            canvas.translate(margin, topY);
                            tl.draw(canvas);
                            canvas.restore();
                            topY += tl.getHeight() + 28;
                        }

                        int availW = A4_W - margin * 2;
                        int availH = A4_H - topY - margin;
                        float scale = Math.min(availW / (float) bmp.getWidth(), availH / (float) bmp.getHeight());
                        int drawW = Math.max(1, Math.round(bmp.getWidth() * scale));
                        int drawH = Math.max(1, Math.round(bmp.getHeight() * scale));
                        int left = margin + (availW - drawW) / 2;
                        int top = topY + (availH - drawH) / 2;
                        canvas.drawBitmap(bmp, null, new Rect(left, top, left + drawW, top + drawH), imgPaint);
                        if (!watermark.isEmpty()) drawWatermark(canvas, watermark);
                        if (pageNumbers) drawPageNumber(canvas, i + 1, count);
                        pdf.finishPage(page);
                    } finally {
                        bmp.recycle();
                    }
                }

                File outFile = new File(outputCacheDir(), displayName);
                try (FileOutputStream fos = new FileOutputStream(outFile)) {
                    pdf.writeTo(fos);
                }
                String savedPath = saveToPublicDocuments(outFile, displayName, MIME_PDF);
                call.resolve(new JSObject()
                    .put("ok", true)
                    .put("displayName", displayName)
                    .put("savedPath", savedPath)
                    .put("mimeType", MIME_PDF)
                    .put("sizeBytes", outFile.length())
                    .put("pageCount", count)
                    .put("cachePath", "docstudio-out/" + outFile.getName()));
            } catch (Throwable e) {
                call.resolve(new JSObject().put("ok", false).put("error", "生成 PDF 失败：" + (e.getMessage() != null ? e.getMessage() : "处理异常")));
            } finally {
                pdf.close();
            }
        });
    }

    @PluginMethod
    public void imagesToWord(PluginCall call) {
        final JSArray paths = call.getArray("paths");
        final String title = call.getString("title", "").trim();
        final String displayName = sanitizeName(call.getString("filename", title), "文档-" + System.currentTimeMillis(), ".docx");

        if (paths == null || paths.length() == 0) {
            call.resolve(new JSObject().put("ok", false).put("error", "请先拍照或选择至少一张照片"));
            return;
        }

        pool.execute(() -> {
            try {
                List<DocxImage> list = new ArrayList<>();
                for (int i = 0; i < paths.length(); i++) {
                    File imgFile = resolveCacheFile(paths.optString(i, ""));
                    Bitmap bmp = decodeScaled(imgFile, 2200);
                    try {
                        ByteArrayOutputStream bos = new ByteArrayOutputStream();
                        bmp.compress(Bitmap.CompressFormat.JPEG, 94, bos);
                        list.add(new DocxImage(bos.toByteArray(), bmp.getWidth(), bmp.getHeight()));
                    } finally {
                        bmp.recycle();
                    }
                }
                File outFile = new File(outputCacheDir(), displayName);
                writeDocxWithImages(outFile, list, title);
                String savedPath = saveToPublicDocuments(outFile, displayName, MIME_DOCX);
                call.resolve(new JSObject()
                    .put("ok", true)
                    .put("displayName", displayName)
                    .put("savedPath", savedPath)
                    .put("mimeType", MIME_DOCX)
                    .put("sizeBytes", outFile.length())
                    .put("pageCount", list.size())
                    .put("cachePath", "docstudio-out/" + outFile.getName()));
            } catch (Throwable e) {
                call.resolve(new JSObject().put("ok", false).put("error", "生成 Word 失败：" + (e.getMessage() != null ? e.getMessage() : "处理异常")));
            }
        });
    }

    @PluginMethod
    public void pdfToWord(PluginCall call) {
        final String relPath = call.getString("path", "");
        final String displayName = sanitizeName(call.getString("filename", ""), "PDF转Word-" + System.currentTimeMillis(), ".docx");

        pool.execute(() -> {
            ParcelFileDescriptor pfd = null;
            PdfRenderer renderer = null;
            try {
                File pdfFile = resolveCacheFile(relPath);
                if (!pdfFile.isFile() || pdfFile.length() == 0) throw new IOException("无法读取 PDF 文件");
                pfd = ParcelFileDescriptor.open(pdfFile, ParcelFileDescriptor.MODE_READ_ONLY);
                renderer = new PdfRenderer(pfd);
                int totalPages = renderer.getPageCount();
                if (totalPages <= 0) throw new IOException("PDF 没有有效页面");
                int limit = Math.min(totalPages, 60);

                List<DocxImage> pages = new ArrayList<>(limit);
                for (int i = 0; i < limit; i++) {
                    try (PdfRenderer.Page page = renderer.openPage(i)) {
                        int pw = Math.max(1, page.getWidth());
                        int ph = Math.max(1, page.getHeight());
                        int targetW = 1240;
                        int targetH = Math.max(1, Math.round(targetW * (ph / (float) pw)));
                        Bitmap bmp = Bitmap.createBitmap(targetW, targetH, Bitmap.Config.ARGB_8888);
                        try {
                            Canvas c = new Canvas(bmp);
                            c.drawColor(Color.WHITE);
                            page.render(bmp, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY);
                            ByteArrayOutputStream bos = new ByteArrayOutputStream();
                            bmp.compress(Bitmap.CompressFormat.JPEG, 88, bos);
                            pages.add(new DocxImage(bos.toByteArray(), targetW, targetH));
                        } finally {
                            bmp.recycle();
                        }
                    }
                }

                File outFile = new File(outputCacheDir(), displayName);
                writeDocxWithImages(outFile, pages, "");
                String savedPath = saveToPublicDocuments(outFile, displayName, MIME_DOCX);
                call.resolve(new JSObject()
                    .put("ok", true)
                    .put("displayName", displayName)
                    .put("savedPath", savedPath)
                    .put("mimeType", MIME_DOCX)
                    .put("sizeBytes", outFile.length())
                    .put("pageCount", pages.size())
                    .put("truncated", totalPages > limit)
                    .put("cachePath", "docstudio-out/" + outFile.getName()));
            } catch (Throwable e) {
                call.resolve(new JSObject().put("ok", false).put("error", "PDF 转 Word 失败：" + (e.getMessage() != null ? e.getMessage() : "文件可能已加密或损坏")));
            } finally {
                if (renderer != null) try { renderer.close(); } catch (Exception ignored) {}
                if (pfd != null) try { pfd.close(); } catch (Exception ignored) {}
            }
        });
    }

    private static final class DocBlock {
        final String kind; // "text" | "image" | "pageBreak"
        final String text;
        final boolean heading;
        final boolean bold;
        final byte[] imageBytes;

        DocBlock(String kind, String text, boolean heading, boolean bold, byte[] imageBytes) {
            this.kind = kind;
            this.text = text;
            this.heading = heading;
            this.bold = bold;
            this.imageBytes = imageBytes;
        }
    }

    private static Map<String, String> parseRelsXml(byte[] relsBytes) throws Exception {
        Map<String, String> map = new HashMap<>();
        if (relsBytes == null || relsBytes.length == 0) return map;
        XmlPullParser p = Xml.newPullParser();
        p.setFeature(XmlPullParser.FEATURE_PROCESS_NAMESPACES, false);
        p.setInput(new ByteArrayInputStream(relsBytes), "UTF-8");
        int event = p.getEventType();
        while (event != XmlPullParser.END_DOCUMENT) {
            if (event == XmlPullParser.START_TAG && p.getName().endsWith("Relationship")) {
                String id = p.getAttributeValue(null, "Id");
                String target = p.getAttributeValue(null, "Target");
                String mode = p.getAttributeValue(null, "TargetMode");
                if (id != null && target != null && !"External".equalsIgnoreCase(mode)) {
                    String norm = target.replace("\\", "/");
                    while (norm.startsWith("../")) norm = norm.substring(3);
                    norm = norm.replaceFirst("^/+", "");
                    if (!norm.toLowerCase(Locale.ROOT).startsWith("word/")) norm = "word/" + norm;
                    map.put(id, norm.toLowerCase(Locale.ROOT));
                }
            }
            event = p.next();
        }
        return map;
    }

    private static List<DocBlock> parseDocxBlocks(byte[] docXml, Map<String, String> rels, Map<String, byte[]> media) throws Exception {
        List<DocBlock> blocks = new ArrayList<>();
        XmlPullParser p = Xml.newPullParser();
        p.setFeature(XmlPullParser.FEATURE_PROCESS_NAMESPACES, false);
        p.setInput(new ByteArrayInputStream(docXml), "UTF-8");

        StringBuilder curText = new StringBuilder();
        boolean inP = false;
        boolean isHeading = false;
        boolean isBold = false;
        boolean inTableCell = false;
        int fallbackDepth = 0;

        int event = p.getEventType();
        while (event != XmlPullParser.END_DOCUMENT) {
            String tag = p.getName();
            if (event == XmlPullParser.START_TAG && tag != null) {
                if (tag.endsWith(":Fallback") || "Fallback".equals(tag)) {
                    fallbackDepth++;
                } else if (fallbackDepth == 0) {
                    if ("w:p".equals(tag)) {
                        inP = true;
                        curText.setLength(0);
                        isHeading = false;
                        isBold = false;
                    } else if ("w:tc".equals(tag)) {
                        inTableCell = true;
                    } else if ("w:pStyle".equals(tag) && inP) {
                        String val = p.getAttributeValue(null, "w:val");
                        if (val != null && (val.toLowerCase(Locale.ROOT).contains("heading") || val.toLowerCase(Locale.ROOT).contains("title"))) {
                            isHeading = true;
                        }
                    } else if ("w:b".equals(tag) && inP) {
                        String val = p.getAttributeValue(null, "w:val");
                        if (!"0".equals(val) && !"false".equalsIgnoreCase(val)) isBold = true;
                    } else if ("w:pageBreakBefore".equals(tag) && inP) {
                        blocks.add(new DocBlock("pageBreak", "", false, false, null));
                    } else if ("w:br".equals(tag) && inP) {
                        String type = p.getAttributeValue(null, "w:type");
                        if ("page".equalsIgnoreCase(type)) {
                            if (curText.length() > 0 && !curText.toString().trim().isEmpty()) {
                                String txt = curText.toString();
                                blocks.add(new DocBlock("text", inTableCell ? ("│ " + txt) : txt, isHeading, isBold, null));
                                curText.setLength(0);
                            }
                            blocks.add(new DocBlock("pageBreak", "", false, false, null));
                        } else {
                            curText.append('\n');
                        }
                    } else if ("w:tab".equals(tag) && inP) {
                        curText.append("    ");
                    } else if ("w:t".equals(tag) && inP) {
                        String t = p.nextText();
                        if (t != null) curText.append(t);
                    } else if (tag.endsWith(":blip") || "blip".equals(tag)) {
                        String rId = p.getAttributeValue(null, "r:embed");
                        if (rId == null) rId = p.getAttributeValue(null, "embed");
                        if (rId != null) {
                            String path = rels.get(rId);
                            byte[] imgBytes = path != null ? media.get(path) : null;
                            if (imgBytes != null && imgBytes.length > 0) {
                                if (curText.length() > 0 && !curText.toString().trim().isEmpty()) {
                                    blocks.add(new DocBlock("text", curText.toString(), isHeading, isBold, null));
                                    curText.setLength(0);
                                }
                                blocks.add(new DocBlock("image", "", false, false, imgBytes));
                            }
                        }
                    }
                }
            } else if (event == XmlPullParser.END_TAG && tag != null) {
                if (tag.endsWith(":Fallback") || "Fallback".equals(tag)) {
                    if (fallbackDepth > 0) fallbackDepth--;
                } else if (fallbackDepth == 0) {
                    if ("w:p".equals(tag) && inP) {
                        String txt = curText.toString();
                        if (!txt.trim().isEmpty()) {
                            blocks.add(new DocBlock("text", inTableCell ? ("│ " + txt) : txt, isHeading, isBold, null));
                        }
                        inP = false;
                    } else if ("w:tc".equals(tag)) {
                        inTableCell = false;
                    }
                }
            }
            event = p.next();
        }
        return blocks;
    }

    @PluginMethod
    public void wordToPdf(PluginCall call) {
        final String relPath = call.getString("path", "");
        final String displayName = sanitizeName(call.getString("filename", ""), "Word转PDF-" + System.currentTimeMillis(), ".pdf");

        pool.execute(() -> {
            PdfDocument pdf = new PdfDocument();
            try {
                File docxFile = resolveCacheFile(relPath);
                if (!docxFile.isFile() || docxFile.length() == 0) throw new IOException("无法读取 Word 文件");

                byte[] docXml = null;
                byte[] relsXml = null;
                Map<String, byte[]> media = new HashMap<>();

                try (ZipInputStream zis = new ZipInputStream(new FileInputStream(docxFile))) {
                    ZipEntry entry;
                    while ((entry = zis.getNextEntry()) != null) {
                        String name = entry.getName().replace("\\", "/").toLowerCase(Locale.ROOT);
                        if ("word/document.xml".equals(name)) {
                            docXml = readAllBytes(zis, 4_000_000);
                        } else if ("word/_rels/document.xml.rels".equals(name)) {
                            relsXml = readAllBytes(zis, 1_000_000);
                        } else if (name.startsWith("word/media/") && !entry.isDirectory()) {
                            media.put(name, readAllBytes(zis, 8_000_000));
                        }
                        zis.closeEntry();
                    }
                }

                if (docXml == null) {
                    throw new IOException("不是标准的 .docx 文档（暂不支持旧版 .doc 二进制格式）");
                }

                Map<String, String> rels = parseRelsXml(relsXml);
                List<DocBlock> blocks = parseDocxBlocks(docXml, rels, media);
                if (blocks.isEmpty()) {
                    blocks.add(new DocBlock("text", "（该文档暂无可显示的文字或图片内容）", false, false, null));
                }

                final int margin = 72;
                final int contentW = A4_W - margin * 2;
                Paint bgPaint = new Paint();
                bgPaint.setColor(Color.WHITE);
                Paint imgPaint = new Paint(Paint.FILTER_BITMAP_FLAG | Paint.ANTI_ALIAS_FLAG);

                TextPaint bodyPaint = new TextPaint(Paint.ANTI_ALIAS_FLAG);
                bodyPaint.setColor(Color.parseColor("#1e2321"));
                bodyPaint.setTextSize(26f);

                TextPaint boldPaint = new TextPaint(bodyPaint);
                boldPaint.setTypeface(Typeface.create(Typeface.DEFAULT, Typeface.BOLD));

                TextPaint headPaint = new TextPaint(boldPaint);
                headPaint.setTextSize(34f);

                int pageNum = 1;
                PdfDocument.Page page = pdf.startPage(new PdfDocument.PageInfo.Builder(A4_W, A4_H, pageNum).create());
                Canvas canvas = page.getCanvas();
                canvas.drawRect(0, 0, A4_W, A4_H, bgPaint);
                int y = margin;

                for (DocBlock blk : blocks) {
                    if ("pageBreak".equals(blk.kind)) {
                        if (y > margin) {
                            pdf.finishPage(page);
                            pageNum++;
                            page = pdf.startPage(new PdfDocument.PageInfo.Builder(A4_W, A4_H, pageNum).create());
                            canvas = page.getCanvas();
                            canvas.drawRect(0, 0, A4_W, A4_H, bgPaint);
                            y = margin;
                        }
                        continue;
                    }
                    if ("image".equals(blk.kind)) {
                        Bitmap bmp = decodeScaledBytes(blk.imageBytes, 1500);
                        if (bmp == null) continue;
                        try {
                            int maxImgH = A4_H - margin * 2;
                            float scale = Math.min(contentW / (float) bmp.getWidth(), maxImgH / (float) bmp.getHeight());
                            int dw = Math.max(1, Math.round(bmp.getWidth() * scale));
                            int dh = Math.max(1, Math.round(bmp.getHeight() * scale));
                            if (y + dh > A4_H - margin && y > margin) {
                                pdf.finishPage(page);
                                pageNum++;
                                page = pdf.startPage(new PdfDocument.PageInfo.Builder(A4_W, A4_H, pageNum).create());
                                canvas = page.getCanvas();
                                canvas.drawRect(0, 0, A4_W, A4_H, bgPaint);
                                y = margin;
                            }
                            int left = margin + (contentW - dw) / 2;
                            canvas.drawBitmap(bmp, null, new Rect(left, y, left + dw, y + dh), imgPaint);
                            y += dh + 22;
                        } finally {
                            bmp.recycle();
                        }
                        continue;
                    }

                    TextPaint tp = blk.heading ? headPaint : (blk.bold ? boldPaint : bodyPaint);
                    StaticLayout layout = StaticLayout.Builder.obtain(blk.text, 0, blk.text.length(), tp, contentW)
                        .setLineSpacing(10f, 1.15f)
                        .build();
                    int lineCount = layout.getLineCount();
                    int lineStart = 0;
                    while (lineStart < lineCount) {
                        int firstTop = layout.getLineTop(lineStart);
                        int availH = (A4_H - margin) - y;
                        int lineEnd = lineStart;
                        while (lineEnd < lineCount) {
                            int sliceH = layout.getLineBottom(lineEnd) - firstTop;
                            if (sliceH > availH && lineEnd > lineStart) break;
                            lineEnd++;
                            if (sliceH > availH) break;
                        }
                        if (lineEnd == lineStart) lineEnd = lineStart + 1;
                        int sliceH = layout.getLineBottom(lineEnd - 1) - firstTop;
                        if (y + sliceH > A4_H - margin && y > margin) {
                            pdf.finishPage(page);
                            pageNum++;
                            page = pdf.startPage(new PdfDocument.PageInfo.Builder(A4_W, A4_H, pageNum).create());
                            canvas = page.getCanvas();
                            canvas.drawRect(0, 0, A4_W, A4_H, bgPaint);
                            y = margin;
                            continue;
                        }
                        canvas.save();
                        canvas.clipRect(margin, y, margin + contentW, y + sliceH);
                        canvas.translate(margin, y - firstTop);
                        layout.draw(canvas);
                        canvas.restore();
                        y += sliceH;
                        lineStart = lineEnd;
                        if (lineStart < lineCount) {
                            pdf.finishPage(page);
                            pageNum++;
                            page = pdf.startPage(new PdfDocument.PageInfo.Builder(A4_W, A4_H, pageNum).create());
                            canvas = page.getCanvas();
                            canvas.drawRect(0, 0, A4_W, A4_H, bgPaint);
                            y = margin;
                        }
                    }
                    y += (blk.heading ? 24 : 14);
                }

                pdf.finishPage(page);
                File outFile = new File(outputCacheDir(), displayName);
                try (FileOutputStream fos = new FileOutputStream(outFile)) {
                    pdf.writeTo(fos);
                }
                String savedPath = saveToPublicDocuments(outFile, displayName, MIME_PDF);
                call.resolve(new JSObject()
                    .put("ok", true)
                    .put("displayName", displayName)
                    .put("savedPath", savedPath)
                    .put("mimeType", MIME_PDF)
                    .put("sizeBytes", outFile.length())
                    .put("pageCount", pageNum)
                    .put("cachePath", "docstudio-out/" + outFile.getName()));
            } catch (Throwable e) {
                call.resolve(new JSObject().put("ok", false).put("error", "Word 转 PDF 失败：" + (e.getMessage() != null ? e.getMessage() : "格式解析异常")));
            } finally {
                pdf.close();
            }
        });
    }

    @PluginMethod
    public void extractDocxText(PluginCall call) {
        final String relPath = call.getString("path", "");
        pool.execute(() -> {
            try {
                File docxFile = resolveCacheFile(relPath);
                if (!docxFile.isFile() || docxFile.length() == 0) throw new IOException("无法读取 Word 文件");
                byte[] docXml = null;
                try (ZipInputStream zis = new ZipInputStream(new FileInputStream(docxFile))) {
                    ZipEntry entry;
                    while ((entry = zis.getNextEntry()) != null) {
                        String name = entry.getName().replace("\\", "/").toLowerCase(Locale.ROOT);
                        if ("word/document.xml".equals(name)) {
                            docXml = readAllBytes(zis, 4_000_000);
                            break;
                        }
                        zis.closeEntry();
                    }
                }
                if (docXml == null) throw new IOException("不是标准的 .docx 文档（暂不支持旧版 .doc）");
                List<DocBlock> blocks = parseDocxBlocks(docXml, new HashMap<>(), new HashMap<>());
                StringBuilder sb = new StringBuilder();
                int count = 0;
                for (DocBlock b : blocks) {
                    if ("text".equals(b.kind) && b.text != null && !b.text.trim().isEmpty()) {
                        if (sb.length() > 0) sb.append("\n\n");
                        if (b.heading) sb.append("# ");
                        sb.append(b.text.trim());
                        count++;
                    }
                }
                call.resolve(new JSObject()
                    .put("ok", true)
                    .put("text", sb.toString())
                    .put("paragraphCount", count));
            } catch (Throwable e) {
                call.resolve(new JSObject().put("ok", false).put("error", "解析 Word 失败：" + (e.getMessage() != null ? e.getMessage() : "文件损坏或已加密")));
            }
        });
    }

    @PluginMethod
    public void textToDocx(PluginCall call) {
        final String title = call.getString("title", "").trim();
        final String text = call.getString("text", "");
        final String displayName = sanitizeName(call.getString("filename", title), "文档-" + System.currentTimeMillis(), ".docx");

        pool.execute(() -> {
            try {
                StringBuilder body = new StringBuilder();
                if (!title.isEmpty()) {
                    body.append("<w:p><w:pPr><w:pStyle w:val=\"Title\"/><w:jc w:val=\"center\"/><w:spacing w:after=\"240\"/></w:pPr>")
                        .append("<w:r><w:rPr><w:b/><w:sz w:val=\"36\"/></w:rPr><w:t>")
                        .append(xmlEsc(title)).append("</w:t></w:r></w:p>");
                }
                String[] lines = text.replace("\r\n", "\n").replace("\r", "\n").split("\n", -1);
                int paraCount = 0;
                for (String raw : lines) {
                    String line = raw.trim();
                    if (line.isEmpty()) {
                        body.append("<w:p><w:pPr><w:spacing w:after=\"120\"/></w:pPr></w:p>");
                        continue;
                    }
                    paraCount++;
                    if (line.startsWith("## ")) {
                        body.append("<w:p><w:pPr><w:pStyle w:val=\"Heading2\"/><w:spacing w:before=\"180\" w:after=\"120\"/></w:pPr>")
                            .append("<w:r><w:rPr><w:b/><w:sz w:val=\"28\"/></w:rPr><w:t>")
                            .append(xmlEsc(line.substring(3).trim())).append("</w:t></w:r></w:p>");
                    } else if (line.startsWith("# ")) {
                        body.append("<w:p><w:pPr><w:pStyle w:val=\"Heading1\"/><w:spacing w:before=\"220\" w:after=\"140\"/></w:pPr>")
                            .append("<w:r><w:rPr><w:b/><w:sz w:val=\"32\"/></w:rPr><w:t>")
                            .append(xmlEsc(line.substring(2).trim())).append("</w:t></w:r></w:p>");
                    } else {
                        boolean bold = line.startsWith("**") && line.endsWith("**") && line.length() > 4;
                        String content = bold ? line.substring(2, line.length() - 2) : line;
                        body.append("<w:p><w:pPr><w:spacing w:after=\"140\" w:line=\"320\" w:lineRule=\"auto\"/></w:pPr>")
                            .append("<w:r><w:rPr>").append(bold ? "<w:b/>" : "").append("<w:sz w:val=\"24\"/></w:rPr><w:t xml:space=\"preserve\">")
                            .append(xmlEsc(content)).append("</w:t></w:r></w:p>");
                    }
                }

                String documentXml = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>"
                    + "<w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\">"
                    + "<w:body>" + body
                    + "<w:sectPr><w:pgSz w:w=\"11906\" w:h=\"16838\"/><w:pgMar w:top=\"1440\" w:right=\"1440\" w:bottom=\"1440\" w:left=\"1440\"/></w:sectPr>"
                    + "</w:body></w:document>";
                String contentTypes = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>"
                    + "<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\">"
                    + "<Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/>"
                    + "<Default Extension=\"xml\" ContentType=\"application/xml\"/>"
                    + "<Override PartName=\"/word/document.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml\"/>"
                    + "</Types>";
                String rootRels = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>"
                    + "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/relationships\">"
                    + "<Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"word/document.xml\"/>"
                    + "</Relationships>";

                File outFile = new File(outputCacheDir(), displayName);
                try (ZipOutputStream zos = new ZipOutputStream(new FileOutputStream(outFile))) {
                    putZipUtf8(zos, "[Content_Types].xml", contentTypes);
                    putZipUtf8(zos, "_rels/.rels", rootRels);
                    putZipUtf8(zos, "word/document.xml", documentXml);
                }
                String savedPath = saveToPublicDocuments(outFile, displayName, MIME_DOCX);
                call.resolve(new JSObject()
                    .put("ok", true)
                    .put("displayName", displayName)
                    .put("savedPath", savedPath)
                    .put("mimeType", MIME_DOCX)
                    .put("sizeBytes", outFile.length())
                    .put("pageCount", Math.max(1, (paraCount + 14) / 15))
                    .put("cachePath", "docstudio-out/" + outFile.getName()));
            } catch (Throwable e) {
                call.resolve(new JSObject().put("ok", false).put("error", "导出 Word 失败：" + (e.getMessage() != null ? e.getMessage() : "写入异常")));
            }
        });
    }

    @PluginMethod
    public void textToPdf(PluginCall call) {
        final String title = call.getString("title", "").trim();
        final String text = call.getString("text", "");
        final String watermark = call.getString("watermark", "").trim();
        final boolean pageNumbers = Boolean.TRUE.equals(call.getBoolean("pageNumbers", true));
        final String displayName = sanitizeName(call.getString("filename", title), "文档-" + System.currentTimeMillis(), ".pdf");

        pool.execute(() -> {
            PdfDocument pdf = new PdfDocument();
            try {
                final int margin = 84;
                final int contentW = A4_W - margin * 2;
                Paint bgPaint = new Paint();
                bgPaint.setColor(Color.WHITE);

                TextPaint bodyPaint = new TextPaint(Paint.ANTI_ALIAS_FLAG);
                bodyPaint.setColor(Color.parseColor("#1e2321"));
                bodyPaint.setTextSize(28f);

                TextPaint boldPaint = new TextPaint(bodyPaint);
                boldPaint.setTypeface(Typeface.create(Typeface.DEFAULT, Typeface.BOLD));

                TextPaint h1Paint = new TextPaint(boldPaint);
                h1Paint.setTextSize(36f);

                TextPaint h2Paint = new TextPaint(boldPaint);
                h2Paint.setTextSize(31f);

                int pageNum = 1;
                PdfDocument.Page page = pdf.startPage(new PdfDocument.PageInfo.Builder(A4_W, A4_H, pageNum).create());
                Canvas canvas = page.getCanvas();
                canvas.drawRect(0, 0, A4_W, A4_H, bgPaint);
                int y = margin;

                if (!title.isEmpty()) {
                    StaticLayout tl = StaticLayout.Builder.obtain(title, 0, title.length(), h1Paint, contentW)
                        .setAlignment(Layout.Alignment.ALIGN_CENTER)
                        .setLineSpacing(10f, 1.18f).build();
                    canvas.save();
                    canvas.translate(margin, y);
                    tl.draw(canvas);
                    canvas.restore();
                    y += tl.getHeight() + 36;
                }

                String[] lines = text.replace("\r\n", "\n").replace("\r", "\n").split("\n", -1);
                for (String raw : lines) {
                    String line = raw.trim();
                    if (line.isEmpty()) {
                        y += 18;
                        continue;
                    }
                    TextPaint tp = bodyPaint;
                    String content = line;
                    int extraGap = 16;
                    if (line.startsWith("## ")) {
                        tp = h2Paint;
                        content = line.substring(3).trim();
                        extraGap = 22;
                    } else if (line.startsWith("# ")) {
                        tp = h1Paint;
                        content = line.substring(2).trim();
                        extraGap = 26;
                    } else if (line.startsWith("**") && line.endsWith("**") && line.length() > 4) {
                        tp = boldPaint;
                        content = line.substring(2, line.length() - 2);
                    }
                    StaticLayout layout = StaticLayout.Builder.obtain(content, 0, content.length(), tp, contentW)
                        .setLineSpacing(12f, 1.22f).build();
                    int lineCount = layout.getLineCount();
                    int lineStart = 0;
                    while (lineStart < lineCount) {
                        int firstTop = layout.getLineTop(lineStart);
                        int availH = (A4_H - margin - 24) - y;
                        int lineEnd = lineStart;
                        while (lineEnd < lineCount) {
                            int sliceH = layout.getLineBottom(lineEnd) - firstTop;
                            if (sliceH > availH && lineEnd > lineStart) break;
                            lineEnd++;
                            if (sliceH > availH) break;
                        }
                        if (lineEnd == lineStart) lineEnd = lineStart + 1;
                        int sliceH = layout.getLineBottom(lineEnd - 1) - firstTop;
                        if (y + sliceH > A4_H - margin - 24 && y > margin) {
                            if (!watermark.isEmpty()) drawWatermark(canvas, watermark);
                            if (pageNumbers) drawPageNumber(canvas, pageNum, 0);
                            pdf.finishPage(page);
                            pageNum++;
                            page = pdf.startPage(new PdfDocument.PageInfo.Builder(A4_W, A4_H, pageNum).create());
                            canvas = page.getCanvas();
                            canvas.drawRect(0, 0, A4_W, A4_H, bgPaint);
                            y = margin;
                            continue;
                        }
                        canvas.save();
                        canvas.clipRect(margin, y, margin + contentW, y + sliceH);
                        canvas.translate(margin, y - firstTop);
                        layout.draw(canvas);
                        canvas.restore();
                        y += sliceH;
                        lineStart = lineEnd;
                        if (lineStart < lineCount) {
                            if (!watermark.isEmpty()) drawWatermark(canvas, watermark);
                            if (pageNumbers) drawPageNumber(canvas, pageNum, 0);
                            pdf.finishPage(page);
                            pageNum++;
                            page = pdf.startPage(new PdfDocument.PageInfo.Builder(A4_W, A4_H, pageNum).create());
                            canvas = page.getCanvas();
                            canvas.drawRect(0, 0, A4_W, A4_H, bgPaint);
                            y = margin;
                        }
                    }
                    y += extraGap;
                }

                if (!watermark.isEmpty()) drawWatermark(canvas, watermark);
                if (pageNumbers) drawPageNumber(canvas, pageNum, 0);
                pdf.finishPage(page);

                File outFile = new File(outputCacheDir(), displayName);
                try (FileOutputStream fos = new FileOutputStream(outFile)) {
                    pdf.writeTo(fos);
                }
                String savedPath = saveToPublicDocuments(outFile, displayName, MIME_PDF);
                call.resolve(new JSObject()
                    .put("ok", true)
                    .put("displayName", displayName)
                    .put("savedPath", savedPath)
                    .put("mimeType", MIME_PDF)
                    .put("sizeBytes", outFile.length())
                    .put("pageCount", pageNum)
                    .put("cachePath", "docstudio-out/" + outFile.getName()));
            } catch (Throwable e) {
                call.resolve(new JSObject().put("ok", false).put("error", "导出 PDF 失败：" + (e.getMessage() != null ? e.getMessage() : "排版异常")));
            } finally {
                pdf.close();
            }
        });
    }

    @PluginMethod
    public void mergePdfs(PluginCall call) {
        final JSArray paths = call.getArray("paths");
        final String displayName = sanitizeName(call.getString("filename", ""), "合并文档-" + System.currentTimeMillis(), ".pdf");
        if (paths == null || paths.length() < 2) {
            call.resolve(new JSObject().put("ok", false).put("error", "请至少选择 2 份 PDF 文件进行合并"));
            return;
        }
        pool.execute(() -> {
            PdfDocument pdf = new PdfDocument();
            try {
                Paint bgPaint = new Paint();
                bgPaint.setColor(Color.WHITE);
                Paint imgPaint = new Paint(Paint.FILTER_BITMAP_FLAG | Paint.ANTI_ALIAS_FLAG);
                int outPageNum = 0;
                final int maxPages = 80;
                for (int f = 0; f < paths.length() && outPageNum < maxPages; f++) {
                    File pdfFile = resolveCacheFile(paths.optString(f, ""));
                    try (ParcelFileDescriptor pfd = ParcelFileDescriptor.open(pdfFile, ParcelFileDescriptor.MODE_READ_ONLY);
                         PdfRenderer renderer = new PdfRenderer(pfd)) {
                        int count = renderer.getPageCount();
                        for (int i = 0; i < count && outPageNum < maxPages; i++) {
                            try (PdfRenderer.Page srcPage = renderer.openPage(i)) {
                                int pw = Math.max(1, srcPage.getWidth());
                                int ph = Math.max(1, srcPage.getHeight());
                                int targetW = 1240;
                                int targetH = Math.max(1, Math.round(targetW * (ph / (float) pw)));
                                Bitmap bmp = Bitmap.createBitmap(targetW, targetH, Bitmap.Config.ARGB_8888);
                                try {
                                    Canvas bc = new Canvas(bmp);
                                    bc.drawColor(Color.WHITE);
                                    srcPage.render(bmp, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY);
                                    outPageNum++;
                                    PdfDocument.Page outPage = pdf.startPage(new PdfDocument.PageInfo.Builder(targetW, targetH, outPageNum).create());
                                    outPage.getCanvas().drawBitmap(bmp, 0, 0, imgPaint);
                                    pdf.finishPage(outPage);
                                } finally {
                                    bmp.recycle();
                                }
                            }
                        }
                    }
                }
                if (outPageNum == 0) throw new IOException("未能读取到有效 PDF 页面");
                File outFile = new File(outputCacheDir(), displayName);
                try (FileOutputStream fos = new FileOutputStream(outFile)) {
                    pdf.writeTo(fos);
                }
                String savedPath = saveToPublicDocuments(outFile, displayName, MIME_PDF);
                call.resolve(new JSObject()
                    .put("ok", true)
                    .put("displayName", displayName)
                    .put("savedPath", savedPath)
                    .put("mimeType", MIME_PDF)
                    .put("sizeBytes", outFile.length())
                    .put("pageCount", outPageNum)
                    .put("cachePath", "docstudio-out/" + outFile.getName()));
            } catch (Throwable e) {
                call.resolve(new JSObject().put("ok", false).put("error", "合并 PDF 失败：" + (e.getMessage() != null ? e.getMessage() : "文件可能已加密或损坏")));
            } finally {
                pdf.close();
            }
        });
    }

    @PluginMethod
    public void splitPdf(PluginCall call) {
        final String relPath = call.getString("path", "");
        final String rangeStr = call.getString("pageRange", "1").trim();
        final String displayName = sanitizeName(call.getString("filename", ""), "拆分文档-" + System.currentTimeMillis(), ".pdf");
        pool.execute(() -> {
            PdfDocument pdf = new PdfDocument();
            try {
                File pdfFile = resolveCacheFile(relPath);
                try (ParcelFileDescriptor pfd = ParcelFileDescriptor.open(pdfFile, ParcelFileDescriptor.MODE_READ_ONLY);
                     PdfRenderer renderer = new PdfRenderer(pfd)) {
                    int total = renderer.getPageCount();
                    if (total <= 0) throw new IOException("PDF 没有有效页面");
                    List<Integer> indices = new ArrayList<>();
                    for (String part : rangeStr.replace("，", ",").split(",")) {
                        String s = part.trim();
                        if (s.isEmpty()) continue;
                        if (s.contains("-")) {
                            String[] ab = s.split("-");
                            if (ab.length == 2) {
                                int a = Math.max(1, Integer.parseInt(ab[0].trim()));
                                int b = Math.min(total, Integer.parseInt(ab[1].trim()));
                                for (int k = a; k <= b && indices.size() < 60; k++) indices.add(k - 1);
                            }
                        } else {
                            int p = Integer.parseInt(s);
                            if (p >= 1 && p <= total && indices.size() < 60) indices.add(p - 1);
                        }
                    }
                    if (indices.isEmpty()) throw new IOException("页码范围无效（该 PDF 共 " + total + " 页）");

                    Paint imgPaint = new Paint(Paint.FILTER_BITMAP_FLAG | Paint.ANTI_ALIAS_FLAG);
                    int outPageNum = 0;
                    for (int idx : indices) {
                        try (PdfRenderer.Page srcPage = renderer.openPage(idx)) {
                            int pw = Math.max(1, srcPage.getWidth());
                            int ph = Math.max(1, srcPage.getHeight());
                            int targetW = 1240;
                            int targetH = Math.max(1, Math.round(targetW * (ph / (float) pw)));
                            Bitmap bmp = Bitmap.createBitmap(targetW, targetH, Bitmap.Config.ARGB_8888);
                            try {
                                Canvas bc = new Canvas(bmp);
                                bc.drawColor(Color.WHITE);
                                srcPage.render(bmp, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY);
                                outPageNum++;
                                PdfDocument.Page outPage = pdf.startPage(new PdfDocument.PageInfo.Builder(targetW, targetH, outPageNum).create());
                                outPage.getCanvas().drawBitmap(bmp, 0, 0, imgPaint);
                                pdf.finishPage(outPage);
                            } finally {
                                bmp.recycle();
                            }
                        }
                    }
                    File outFile = new File(outputCacheDir(), displayName);
                    try (FileOutputStream fos = new FileOutputStream(outFile)) {
                        pdf.writeTo(fos);
                    }
                    String savedPath = saveToPublicDocuments(outFile, displayName, MIME_PDF);
                    call.resolve(new JSObject()
                        .put("ok", true)
                        .put("displayName", displayName)
                        .put("savedPath", savedPath)
                        .put("mimeType", MIME_PDF)
                        .put("sizeBytes", outFile.length())
                        .put("pageCount", outPageNum)
                        .put("cachePath", "docstudio-out/" + outFile.getName()));
                }
            } catch (Throwable e) {
                call.resolve(new JSObject().put("ok", false).put("error", "拆分 PDF 失败：" + (e.getMessage() != null ? e.getMessage() : "页码格式错误")));
            } finally {
                pdf.close();
            }
        });
    }

    @PluginMethod
    public void pdfToImages(PluginCall call) {
        final String relPath = call.getString("path", "");
        final String stem = sanitizeName(call.getString("filename", ""), "PDF页面", ".jpg").replaceAll("\\.jpg$", "");
        pool.execute(() -> {
            try {
                File pdfFile = resolveCacheFile(relPath);
                try (ParcelFileDescriptor pfd = ParcelFileDescriptor.open(pdfFile, ParcelFileDescriptor.MODE_READ_ONLY);
                     PdfRenderer renderer = new PdfRenderer(pfd)) {
                    int total = renderer.getPageCount();
                    if (total <= 0) throw new IOException("PDF 没有有效页面");
                    int limit = Math.min(total, 30);
                    String savedPath = "相册 / Pictures / PocketTools";
                    for (int i = 0; i < limit; i++) {
                        try (PdfRenderer.Page srcPage = renderer.openPage(i)) {
                            int pw = Math.max(1, srcPage.getWidth());
                            int ph = Math.max(1, srcPage.getHeight());
                            int targetW = 1400;
                            int targetH = Math.max(1, Math.round(targetW * (ph / (float) pw)));
                            Bitmap bmp = Bitmap.createBitmap(targetW, targetH, Bitmap.Config.ARGB_8888);
                            try {
                                Canvas bc = new Canvas(bmp);
                                bc.drawColor(Color.WHITE);
                                srcPage.render(bmp, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY);
                                ByteArrayOutputStream bos = new ByteArrayOutputStream();
                                bmp.compress(Bitmap.CompressFormat.JPEG, 92, bos);
                                savedPath = saveImageToGallery(bos.toByteArray(), stem + "-P" + (i + 1) + ".jpg");
                            } finally {
                                bmp.recycle();
                            }
                        }
                    }
                    call.resolve(new JSObject()
                        .put("ok", true)
                        .put("savedPath", savedPath)
                        .put("pageCount", limit)
                        .put("truncated", total > limit));
                }
            } catch (Throwable e) {
                call.resolve(new JSObject().put("ok", false).put("error", "PDF 转图片失败：" + (e.getMessage() != null ? e.getMessage() : "文件可能已加密或损坏")));
            }
        });
    }

    @PluginMethod
    public void saveCacheImageToGallery(PluginCall call) {
        final String relPath = call.getString("path", "");
        final String rawName = call.getString("filename", "");
        final String lower = rawName.toLowerCase(Locale.ROOT);
        final String ext = lower.endsWith(".gif") ? ".gif" : (lower.endsWith(".png") ? ".png" : ".jpg");
        final String mime = ".gif".equals(ext) ? "image/gif" : (".png".equals(ext) ? "image/png" : "image/jpeg");
        final String displayName = sanitizeName(rawName, "扫描图片-" + System.currentTimeMillis(), ext);
        pool.execute(() -> {
            try {
                File imgFile = resolveCacheFile(relPath);
                if (!imgFile.isFile() || imgFile.length() == 0) throw new IOException("图片缓存不存在");
                byte[] bytes;
                try (FileInputStream fis = new FileInputStream(imgFile)) {
                    bytes = readAllBytes(fis, 32_000_000);
                }
                String savedPath = saveImageToGallery(bytes, displayName, mime);
                call.resolve(new JSObject()
                    .put("ok", true)
                    .put("displayName", displayName)
                    .put("savedPath", savedPath)
                    .put("mimeType", mime)
                    .put("sizeBytes", bytes.length));
            } catch (Throwable e) {
                call.resolve(new JSObject().put("ok", false).put("error", "保存到相册失败：" + (e.getMessage() != null ? e.getMessage() : "写入异常")));
            }
        });
    }

    // 对话图片（联网配图 / AI 生成图）保存与分享：前端直接传 dataURL 或纯 base64，不需要先写缓存文件
    private static byte[] decodeImageBase64(String data) {
        String s = String.valueOf(data == null ? "" : data).trim();
        int comma = s.indexOf(',');
        if (s.startsWith("data:") && comma > 0) s = s.substring(comma + 1);
        s = s.replaceAll("\\s+", "");
        if (s.isEmpty()) return null;
        return android.util.Base64.decode(s, android.util.Base64.DEFAULT);
    }

    private static String imageExtOf(String filename, String mime) {
        String lower = String.valueOf(filename == null ? "" : filename).toLowerCase(Locale.ROOT);
        if (lower.endsWith(".png")) return ".png";
        if (lower.endsWith(".webp")) return ".webp";
        if (lower.endsWith(".gif")) return ".gif";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return ".jpg";
        String m = String.valueOf(mime == null ? "" : mime).toLowerCase(Locale.ROOT);
        if (m.contains("png")) return ".png";
        if (m.contains("webp")) return ".webp";
        if (m.contains("gif")) return ".gif";
        return ".jpg";
    }

    private static String imageMimeOf(String ext) {
        if (".png".equals(ext)) return "image/png";
        if (".webp".equals(ext)) return "image/webp";
        if (".gif".equals(ext)) return "image/gif";
        return "image/jpeg";
    }

    @PluginMethod
    public void saveImageDataToGallery(PluginCall call) {
        final String data = call.getString("base64", "");
        final String rawName = call.getString("filename", "");
        final String ext = imageExtOf(rawName, call.getString("mimeType", ""));
        final String mime = imageMimeOf(ext);
        final String displayName = sanitizeName(rawName, "PocketTools-图片-" + System.currentTimeMillis(), ext);
        pool.execute(() -> {
            try {
                byte[] bytes = decodeImageBase64(data);
                if (bytes == null || bytes.length == 0) throw new IOException("图片数据为空");
                String savedPath = saveImageToGallery(bytes, displayName, mime);
                call.resolve(new JSObject()
                    .put("ok", true)
                    .put("displayName", displayName)
                    .put("savedPath", savedPath)
                    .put("mimeType", mime)
                    .put("sizeBytes", bytes.length));
            } catch (Throwable e) {
                call.resolve(new JSObject().put("ok", false).put("error", "保存到相册失败：" + (e.getMessage() != null ? e.getMessage() : "写入异常")));
            }
        });
    }

    @PluginMethod
    public void shareImageData(PluginCall call) {
        final String data = call.getString("base64", "");
        final String rawName = call.getString("filename", "");
        final String title = call.getString("title", "分享图片");
        final String ext = imageExtOf(rawName, call.getString("mimeType", ""));
        final String mime = imageMimeOf(ext);
        final String displayName = sanitizeName(rawName, "PocketTools-图片-" + System.currentTimeMillis(), ext);
        pool.execute(() -> {
            try {
                byte[] bytes = decodeImageBase64(data);
                if (bytes == null || bytes.length == 0) throw new IOException("图片数据为空");
                File dir = new File(getContext().getCacheDir(), "chat-share");
                if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("无法创建分享缓存");
                File file = new File(dir, displayName);
                try (FileOutputStream out = new FileOutputStream(file)) {
                    out.write(bytes);
                }
                Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", file);
                Intent intent = new Intent(Intent.ACTION_SEND);
                intent.setType(mime);
                intent.putExtra(Intent.EXTRA_STREAM, uri);
                intent.setClipData(ClipData.newRawUri("", uri));
                intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                Intent chooser = Intent.createChooser(intent, title);
                chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
                getActivity().runOnUiThread(() -> {
                    try {
                        getContext().startActivity(chooser);
                        call.resolve(new JSObject().put("ok", true).put("file", displayName));
                    } catch (Exception ex) {
                        call.resolve(new JSObject().put("ok", false).put("error", "无法打开分享面板"));
                    }
                });
            } catch (Throwable e) {
                call.resolve(new JSObject().put("ok", false).put("error", "分享图片失败：" + (e.getMessage() != null ? e.getMessage() : "写入异常")));
            }
        });
    }

    @PluginMethod
    public void pdfToLongImage(PluginCall call) {
        final String relPath = call.getString("path", "");
        final String displayName = sanitizeName(call.getString("filename", ""), "PDF长图-" + System.currentTimeMillis(), ".jpg");
        pool.execute(() -> {
            try {
                File pdfFile = resolveCacheFile(relPath);
                try (ParcelFileDescriptor pfd = ParcelFileDescriptor.open(pdfFile, ParcelFileDescriptor.MODE_READ_ONLY);
                     PdfRenderer renderer = new PdfRenderer(pfd)) {
                    int total = renderer.getPageCount();
                    if (total <= 0) throw new IOException("PDF 没有有效页面");
                    int limit = Math.min(total, 12);
                    int targetW = 1080;
                    int[] heights = new int[limit];
                    int totalH = 0;
                    for (int i = 0; i < limit; i++) {
                        try (PdfRenderer.Page p = renderer.openPage(i)) {
                            int h = Math.max(1, Math.round(targetW * (p.getHeight() / (float) Math.max(1, p.getWidth()))));
                            heights[i] = h;
                            totalH += h + (i > 0 ? 12 : 0);
                        }
                    }
                    if (totalH > 18000) {
                        float shrink = 18000f / totalH;
                        targetW = Math.max(540, Math.round(targetW * shrink));
                        totalH = 0;
                        for (int i = 0; i < limit; i++) {
                            heights[i] = Math.max(1, Math.round(heights[i] * shrink));
                            totalH += heights[i] + (i > 0 ? 8 : 0);
                        }
                    }
                    Bitmap stitched = Bitmap.createBitmap(targetW, Math.max(1, totalH), Bitmap.Config.ARGB_8888);
                    try {
                        Canvas bigCanvas = new Canvas(stitched);
                        bigCanvas.drawColor(Color.parseColor("#ECEFF2"));
                        int y = 0;
                        for (int i = 0; i < limit; i++) {
                            try (PdfRenderer.Page p = renderer.openPage(i)) {
                                Bitmap pageBmp = Bitmap.createBitmap(targetW, heights[i], Bitmap.Config.ARGB_8888);
                                try {
                                    Canvas pc = new Canvas(pageBmp);
                                    pc.drawColor(Color.WHITE);
                                    p.render(pageBmp, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY);
                                    bigCanvas.drawBitmap(pageBmp, 0, y, null);
                                    y += heights[i] + 10;
                                } finally {
                                    pageBmp.recycle();
                                }
                            }
                        }
                        ByteArrayOutputStream bos = new ByteArrayOutputStream();
                        stitched.compress(Bitmap.CompressFormat.JPEG, 90, bos);
                        byte[] jpg = bos.toByteArray();
                        String savedPath = saveImageToGallery(jpg, displayName);
                        call.resolve(new JSObject()
                            .put("ok", true)
                            .put("displayName", displayName)
                            .put("savedPath", savedPath)
                            .put("pageCount", limit)
                            .put("truncated", total > limit)
                            .put("sizeBytes", jpg.length));
                    } finally {
                        stitched.recycle();
                    }
                }
            } catch (Throwable e) {
                call.resolve(new JSObject().put("ok", false).put("error", "PDF 转长图失败：" + (e.getMessage() != null ? e.getMessage() : "内存不足或文件损坏")));
            }
        });
    }

    @PluginMethod
    public void compressPdf(PluginCall call) {
        final String relPath = call.getString("path", "");
        final String level = call.getString("level", "balanced"); // high | balanced | compact
        final String displayName = sanitizeName(call.getString("filename", ""), "压缩文档-" + System.currentTimeMillis(), ".pdf");
        pool.execute(() -> {
            PdfDocument pdf = new PdfDocument();
            try {
                File pdfFile = resolveCacheFile(relPath);
                long origSize = pdfFile.length();
                int targetW = "compact".equals(level) ? 860 : ("high".equals(level) ? 1320 : 1080);
                int jpgQ = "compact".equals(level) ? 55 : ("high".equals(level) ? 82 : 70);
                Paint imgPaint = new Paint(Paint.FILTER_BITMAP_FLAG | Paint.ANTI_ALIAS_FLAG);
                try (ParcelFileDescriptor pfd = ParcelFileDescriptor.open(pdfFile, ParcelFileDescriptor.MODE_READ_ONLY);
                     PdfRenderer renderer = new PdfRenderer(pfd)) {
                    int total = renderer.getPageCount();
                    if (total <= 0) throw new IOException("PDF 没有有效页面");
                    int limit = Math.min(total, 60);
                    for (int i = 0; i < limit; i++) {
                        try (PdfRenderer.Page srcPage = renderer.openPage(i)) {
                            int pw = Math.max(1, srcPage.getWidth());
                            int ph = Math.max(1, srcPage.getHeight());
                            int targetH = Math.max(1, Math.round(targetW * (ph / (float) pw)));
                            Bitmap bmp = Bitmap.createBitmap(targetW, targetH, Bitmap.Config.ARGB_8888);
                            Bitmap recompressed = null;
                            try {
                                Canvas bc = new Canvas(bmp);
                                bc.drawColor(Color.WHITE);
                                srcPage.render(bmp, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY);
                                ByteArrayOutputStream bos = new ByteArrayOutputStream();
                                bmp.compress(Bitmap.CompressFormat.JPEG, jpgQ, bos);
                                byte[] jpgBytes = bos.toByteArray();
                                recompressed = BitmapFactory.decodeByteArray(jpgBytes, 0, jpgBytes.length);
                                PdfDocument.Page outPage = pdf.startPage(new PdfDocument.PageInfo.Builder(targetW, targetH, i + 1).create());
                                outPage.getCanvas().drawBitmap(recompressed != null ? recompressed : bmp, 0, 0, imgPaint);
                                pdf.finishPage(outPage);
                            } finally {
                                bmp.recycle();
                                if (recompressed != null) recompressed.recycle();
                            }
                        }
                    }
                    File outFile = new File(outputCacheDir(), displayName);
                    try (FileOutputStream fos = new FileOutputStream(outFile)) {
                        pdf.writeTo(fos);
                    }
                    String savedPath = saveToPublicDocuments(outFile, displayName, MIME_PDF);
                    call.resolve(new JSObject()
                        .put("ok", true)
                        .put("displayName", displayName)
                        .put("savedPath", savedPath)
                        .put("mimeType", MIME_PDF)
                        .put("sizeBytes", outFile.length())
                        .put("origSizeBytes", origSize)
                        .put("pageCount", limit)
                        .put("cachePath", "docstudio-out/" + outFile.getName()));
                }
            } catch (Throwable e) {
                call.resolve(new JSObject().put("ok", false).put("error", "PDF 压缩失败：" + (e.getMessage() != null ? e.getMessage() : "文件可能已加密或损坏")));
            } finally {
                pdf.close();
            }
        });
    }

    @PluginMethod
    public void watermarkPdf(PluginCall call) {
        final String relPath = call.getString("path", "");
        final String watermark = call.getString("watermark", "").trim();
        final boolean pageNumbers = Boolean.TRUE.equals(call.getBoolean("pageNumbers", true));
        final String displayName = sanitizeName(call.getString("filename", ""), "水印文档-" + System.currentTimeMillis(), ".pdf");
        if (watermark.isEmpty() && !pageNumbers) {
            call.resolve(new JSObject().put("ok", false).put("error", "请先输入水印文字或勾选页码"));
            return;
        }
        pool.execute(() -> {
            PdfDocument pdf = new PdfDocument();
            try {
                File pdfFile = resolveCacheFile(relPath);
                Paint imgPaint = new Paint(Paint.FILTER_BITMAP_FLAG | Paint.ANTI_ALIAS_FLAG);
                try (ParcelFileDescriptor pfd = ParcelFileDescriptor.open(pdfFile, ParcelFileDescriptor.MODE_READ_ONLY);
                     PdfRenderer renderer = new PdfRenderer(pfd)) {
                    int total = renderer.getPageCount();
                    if (total <= 0) throw new IOException("PDF 没有有效页面");
                    int limit = Math.min(total, 60);
                    for (int i = 0; i < limit; i++) {
                        try (PdfRenderer.Page srcPage = renderer.openPage(i)) {
                            int pw = Math.max(1, srcPage.getWidth());
                            int ph = Math.max(1, srcPage.getHeight());
                            int targetW = A4_W;
                            int targetH = Math.max(1, Math.round(targetW * (ph / (float) pw)));
                            Bitmap bmp = Bitmap.createBitmap(targetW, targetH, Bitmap.Config.ARGB_8888);
                            try {
                                Canvas bc = new Canvas(bmp);
                                bc.drawColor(Color.WHITE);
                                srcPage.render(bmp, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY);
                                PdfDocument.Page outPage = pdf.startPage(new PdfDocument.PageInfo.Builder(targetW, targetH, i + 1).create());
                                Canvas oc = outPage.getCanvas();
                                oc.drawBitmap(bmp, 0, 0, imgPaint);
                                if (!watermark.isEmpty()) drawWatermark(oc, watermark);
                                if (pageNumbers) drawPageNumber(oc, i + 1, limit);
                                pdf.finishPage(outPage);
                            } finally {
                                bmp.recycle();
                            }
                        }
                    }
                    File outFile = new File(outputCacheDir(), displayName);
                    try (FileOutputStream fos = new FileOutputStream(outFile)) {
                        pdf.writeTo(fos);
                    }
                    String savedPath = saveToPublicDocuments(outFile, displayName, MIME_PDF);
                    call.resolve(new JSObject()
                        .put("ok", true)
                        .put("displayName", displayName)
                        .put("savedPath", savedPath)
                        .put("mimeType", MIME_PDF)
                        .put("sizeBytes", outFile.length())
                        .put("pageCount", limit)
                        .put("cachePath", "docstudio-out/" + outFile.getName()));
                }
            } catch (Throwable e) {
                call.resolve(new JSObject().put("ok", false).put("error", "PDF 加水印失败：" + (e.getMessage() != null ? e.getMessage() : "文件可能已加密或损坏")));
            } finally {
                pdf.close();
            }
        });
    }

    @PluginMethod
    public void shareFile(PluginCall call) {
        final String relPath = call.getString("cachePath", "");
        final String mimeType = call.getString("mimeType", MIME_PDF);
        final String title = call.getString("title", "分享文档");
        try {
            File file = resolveCacheFile(relPath);
            if (!file.isFile()) {
                call.resolve(new JSObject().put("ok", false).put("error", "文档缓存已过期，请重新生成"));
                return;
            }
            Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", file);
            Intent intent = new Intent(Intent.ACTION_SEND);
            intent.setType(mimeType);
            intent.putExtra(Intent.EXTRA_STREAM, uri);
            intent.setClipData(ClipData.newRawUri("", uri));
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            Intent chooser = Intent.createChooser(intent, title);
            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            getActivity().runOnUiThread(() -> {
                try {
                    getContext().startActivity(chooser);
                    call.resolve(new JSObject().put("ok", true));
                } catch (Exception ex) {
                    call.resolve(new JSObject().put("ok", false).put("error", "无法打开分享面板"));
                }
            });
        } catch (Exception e) {
            call.resolve(new JSObject().put("ok", false).put("error", "无法打开分享面板"));
        }
    }

    @PluginMethod
    public void openFile(PluginCall call) {
        final String relPath = call.getString("cachePath", "");
        final String mimeType = call.getString("mimeType", MIME_PDF);
        try {
            File file = resolveCacheFile(relPath);
            if (!file.isFile()) {
                call.resolve(new JSObject().put("ok", false).put("error", "文档缓存已过期，请重新生成"));
                return;
            }
            Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", file);
            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(uri, mimeType);
            intent.setClipData(ClipData.newRawUri("", uri));
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            Intent chooser = Intent.createChooser(intent, "选择应用打开文档");
            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            getActivity().runOnUiThread(() -> {
                try {
                    getContext().startActivity(chooser);
                    call.resolve(new JSObject().put("ok", true));
                } catch (Exception ex) {
                    call.resolve(new JSObject().put("ok", false).put("error", "未找到可打开该文档的应用"));
                }
            });
        } catch (Exception e) {
            call.resolve(new JSObject().put("ok", false).put("error", "未找到可打开该文档的应用"));
        }
    }

    // ================= Word（docx）规范排版生成（Markdown → DOCX，系统内置） =================
    // 规则：文档标题=黑体二号加粗居中；## 一级标题（一、）三号黑体；### 二级（（一））四号黑体；
    //       #### 三级（1.）小四黑体；正文=宋体小四、首行缩进 2 字符、1.5 倍行距、两端对齐；
    //       列表="- "→• 悬挂缩进、"1. " 保留序号；Markdown 表格 → 原生 Word 表格（黑色细实线网格、表头加粗居中、跨页重复表头）。
    private static String docxRun(String text, boolean bold, boolean italic, String eastAsia, String ascii, int halfPt, String color) {
        StringBuilder sb = new StringBuilder();
        sb.append("<w:r><w:rPr>");
        sb.append("<w:rFonts w:ascii=\"").append(ascii).append("\" w:hAnsi=\"").append(ascii)
            .append("\" w:eastAsia=\"").append(eastAsia).append("\" w:cs=\"").append(ascii).append("\"/>");
        if (bold) sb.append("<w:b/><w:bCs/>");
        if (italic) sb.append("<w:i/><w:iCs/>");
        if (color != null && !color.isEmpty()) sb.append("<w:color w:val=\"").append(color).append("\"/>");
        sb.append("<w:sz w:val=\"").append(halfPt).append("\"/><w:szCs w:val=\"").append(halfPt).append("\"/>");
        sb.append("</w:rPr><w:t xml:space=\"preserve\">").append(xmlEsc(text)).append("</w:t></w:r>");
        return sb.toString();
    }

    private static String docxInline(String text, String eastAsia, String ascii, int halfPt) {
        // 解析 **加粗** 为多 run（支持一段里多处加粗）
        StringBuilder sb = new StringBuilder();
        String s = text == null ? "" : text;
        int i = 0;
        while (i < s.length()) {
            int b = s.indexOf("**", i);
            if (b < 0) { sb.append(docxRun(s.substring(i), false, false, eastAsia, ascii, halfPt, null)); break; }
            if (b > i) sb.append(docxRun(s.substring(i, b), false, false, eastAsia, ascii, halfPt, null));
            int e = s.indexOf("**", b + 2);
            if (e < 0) { sb.append(docxRun(s.substring(b), false, false, eastAsia, ascii, halfPt, null)); break; }
            if (e > b + 2) sb.append(docxRun(s.substring(b + 2, e), true, false, eastAsia, ascii, halfPt, null));
            i = e + 2;
        }
        return sb.toString();
    }

    private static String docxPara(String runs, String extraPPr) {
        return "<w:p><w:pPr>" + (extraPPr == null ? "" : extraPPr) + "</w:pPr>" + runs + "</w:p>";
    }

    private static String cnNum(int n) {
        String[] d = {"零", "一", "二", "三", "四", "五", "六", "七", "八", "九"};
        if (n <= 0) return "零";
        if (n < 10) return d[n];
        if (n < 20) return "十" + (n % 10 == 0 ? "" : d[n % 10]);
        if (n < 100) return d[n / 10] + "十" + (n % 10 == 0 ? "" : d[n % 10]);
        return String.valueOf(n);
    }

    private static String docxTable(List<String[]> rows) {
        int cols = 0;
        for (String[] r : rows) cols = Math.max(cols, r.length);
        if (cols == 0) return "";
        int totalW = 8306;
        int colW = totalW / cols;
        StringBuilder sb = new StringBuilder();
        sb.append("<w:tbl><w:tblPr><w:tblW w:w=\"5000\" w:type=\"pct\"/><w:jc w:val=\"center\"/>")
            .append("<w:tblBorders>")
            .append("<w:top w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"000000\"/>")
            .append("<w:left w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"000000\"/>")
            .append("<w:bottom w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"000000\"/>")
            .append("<w:right w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"000000\"/>")
            .append("<w:insideH w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"000000\"/>")
            .append("<w:insideV w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"000000\"/>")
            .append("</w:tblBorders>")
            .append("<w:tblCellMar><w:top w:w=\"40\" w:type=\"dxa\"/><w:left w:w=\"90\" w:type=\"dxa\"/><w:bottom w:w=\"40\" w:type=\"dxa\"/><w:right w:w=\"90\" w:type=\"dxa\"/></w:tblCellMar>")
            .append("<w:tblLayout w:type=\"fixed\"/></w:tblPr><w:tblGrid>");
        for (int c = 0; c < cols; c++) sb.append("<w:gridCol w:w=\"").append(colW).append("\"/>");
        sb.append("</w:tblGrid>");
        for (int r = 0; r < rows.size(); r++) {
            String[] cells = rows.get(r);
            boolean header = r == 0;
            sb.append("<w:tr>");
            if (header) sb.append("<w:trPr><w:tblHeader/><w:cantSplit/></w:trPr>");
            for (int c = 0; c < cols; c++) {
                String val = c < cells.length && cells[c] != null ? cells[c] : "";
                String pPr = "<w:spacing w:before=\"20\" w:after=\"20\" w:line=\"260\" w:lineRule=\"auto\"/>"
                    + (header ? "<w:jc w:val=\"center\"/>" : "");
                String runs;
                if (header) {
                    // 表头加粗（保留单元格内原有 ** 处理）
                    runs = docxRun(val.replace("**", ""), true, false, "宋体", "Times New Roman", 21, null);
                } else {
                    runs = docxInline(val, "宋体", "Times New Roman", 21);
                }
                sb.append("<w:tc><w:tcPr><w:tcW w:w=\"").append(colW).append("\" w:type=\"dxa\"/>")
                    .append("<w:vAlign w:val=\"center\"/></w:tcPr>")
                    .append("<w:p><w:pPr>").append(pPr).append("</w:pPr>").append(runs).append("</w:p></w:tc>");
            }
            sb.append("</w:tr>");
        }
        sb.append("</w:tbl>");
        sb.append("<w:p><w:pPr><w:spacing w:before=\"0\" w:after=\"120\"/></w:pPr></w:p>");
        return sb.toString();
    }

    /**
     * 手机 Agent 的 Word 交付（save_file docType=docx 等）：Markdown 文本 → 规范排版的 .docx。
     * 纯手写 OOXML（zip），不依赖 POI；任何线程可调用。
     */
    public static File buildDocxFromText(Context ctx, String title, String text, String displayName) throws Exception {
        if (displayName == null || displayName.trim().isEmpty()) {
            displayName = "汇总文档-" + System.currentTimeMillis() + ".docx";
        }
        StringBuilder body = new StringBuilder();
        String raw = (text == null ? "" : text).replace("\r\n", "\n").replace("\r", "\n");
        String[] lines = raw.split("\n", -1);

        // 文档标题：参数 title 优先；若为空且首行是 "# 标题" 则取用它当文档标题
        String docTitle = title == null ? "" : title.trim();
        int startIdx = 0;
        if (docTitle.isEmpty()) {
            for (int i = 0; i < lines.length; i++) {
                String t = lines[i].trim();
                if (t.isEmpty()) continue;
                if (t.startsWith("# ")) { docTitle = t.substring(2).trim(); startIdx = i + 1; }
                break;
            }
        }
        if (!docTitle.isEmpty()) {
            body.append(docxPara(docxRun(docTitle, true, false, "黑体", "Times New Roman", 44, null),
                "<w:jc w:val=\"center\"/><w:spacing w:before=\"0\" w:after=\"240\" w:line=\"360\" w:lineRule=\"auto\"/>"));
        }

        int[] num = new int[5];
        int i = startIdx;
        while (i < lines.length) {
            String line = lines[i].trim();
            if (line.isEmpty()) { i++; continue; }
            // 1) Markdown 表格块
            if (line.startsWith("|") && line.length() > 1) {
                List<String[]> rows = new ArrayList<>();
                int j = i;
                while (j < lines.length) {
                    String tl = lines[j].trim();
                    if (!tl.startsWith("|")) break;
                    if (tl.matches("^\\|[\\s:|-]+\\|?$") && tl.contains("-")) { j++; continue; }
                    String[] parts = tl.replaceAll("^\\|", "").replaceAll("\\|$", "").split("\\|", -1);
                    for (int k = 0; k < parts.length; k++) parts[k] = parts[k].trim();
                    rows.add(parts);
                    j++;
                }
                if (!rows.isEmpty()) body.append(docxTable(rows));
                i = j;
                continue;
            }
            // 2) 分隔线
            if (line.matches("^(-{3,}|\\*{3,}|_{3,})$")) { i++; continue; }
            // 3) 标题（#/##/###/####）：自动加 一、 / （一） / 1. / （1） 序号
            int lvl = 0;
            while (lvl < 4 && lvl < line.length() && line.charAt(lvl) == '#') lvl++;
            boolean headingOk = lvl > 0 && lvl < line.length()
                && (line.charAt(lvl) == ' ' || line.charAt(lvl) == '\t' || line.charAt(lvl) == '\u3000');
            if (!headingOk) lvl = 0;
            if (lvl > 0) {
                String h = line.substring(lvl + 1).replace("**", "").trim();
                // 与文档标题重复的一级标题（模型常把标题又写一遍）直接跳过
                if (lvl == 1 && !docTitle.isEmpty() && h.equals(docTitle)) { i++; continue; }
                num[lvl - 1]++;
                for (int q = lvl; q < 5; q++) num[q] = 0;
                String prefix;
                if (lvl == 1) prefix = cnNum(num[0]) + "、";
                else if (lvl == 2) prefix = "（" + cnNum(num[1]) + "）";
                else if (lvl == 3) prefix = num[2] + ". ";
                else prefix = "（" + num[3] + "）";
                boolean already = h.matches("^(?:[一二三四五六七八九十]+、|（[一二三四五六七八九十]+）|\\d+[.、]|（\\d+）).*");
                String textH = already ? h : prefix + h;
                int sz = lvl == 1 ? 32 : (lvl == 2 ? 28 : 24);
                String pPr = "<w:spacing w:before=\"" + (lvl == 1 ? 320 : 220) + "\" w:after=\"" + (lvl == 1 ? 160 : 100)
                    + "\" w:line=\"340\" w:lineRule=\"auto\"/><w:keepNext/>";
                body.append(docxPara(docxRun(textH, true, false, "黑体", "Times New Roman", sz, null), pPr));
                i++;
                continue;
            }
            // 4) 无序列表
            if (line.matches("^[-*+]\\s+.*")) {
                String item = line.replaceFirst("^[-*+]\\s+", "");
                String pPr = "<w:spacing w:before=\"0\" w:after=\"60\" w:line=\"320\" w:lineRule=\"auto\"/><w:ind w:left=\"640\" w:hanging=\"320\"/>";
                body.append(docxPara(docxRun("• ", false, false, "宋体", "Times New Roman", 24, null)
                    + docxInline(item, "宋体", "Times New Roman", 24), pPr));
                i++;
                continue;
            }
            // 5) 有序列表（保留原序号文字）
            if (line.matches("^\\d+[.、)]\\s+.*")) {
                String pPr = "<w:spacing w:before=\"0\" w:after=\"60\" w:line=\"320\" w:lineRule=\"auto\"/><w:ind w:left=\"640\" w:hanging=\"320\"/>";
                body.append(docxPara(docxInline(line, "宋体", "Times New Roman", 24), pPr));
                i++;
                continue;
            }
            // 6) 普通正文：宋体小四、首行缩进 2 字符、1.5 倍行距、两端对齐
            String pPr = "<w:spacing w:before=\"0\" w:after=\"80\" w:line=\"360\" w:lineRule=\"auto\"/><w:ind w:firstLineChars=\"200\" w:firstLine=\"480\"/><w:jc w:val=\"both\"/>";
            body.append(docxPara(docxInline(line, "宋体", "Times New Roman", 24), pPr));
            i++;
        }
        if (body.length() == 0) body.append(docxPara("", "<w:spacing w:after=\"120\"/>"));

        String documentXml = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>"
            + "<w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\" "
            + "xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\">"
            + "<w:body>" + body
            + "<w:sectPr><w:pgSz w:w=\"11906\" w:h=\"16838\"/>"
            + "<w:pgMar w:top=\"1440\" w:right=\"1800\" w:bottom=\"1440\" w:left=\"1800\" w:header=\"851\" w:footer=\"992\" w:gutter=\"0\"/>"
            + "<w:cols w:space=\"425\"/><w:docGrid w:type=\"lines\" w:linePitch=\"312\"/></w:sectPr>"
            + "</w:body></w:document>";
        String stylesXml = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>"
            + "<w:styles xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\">"
            + "<w:docDefaults><w:rPrDefault><w:rPr>"
            + "<w:rFonts w:ascii=\"Times New Roman\" w:hAnsi=\"Times New Roman\" w:eastAsia=\"宋体\" w:cs=\"Times New Roman\"/>"
            + "<w:sz w:val=\"24\"/><w:szCs w:val=\"24\"/><w:lang w:val=\"en-US\" w:eastAsia=\"zh-CN\"/>"
            + "</w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:line=\"360\" w:lineRule=\"auto\"/></w:pPr></w:pPrDefault></w:docDefaults>"
            + "<w:style w:type=\"paragraph\" w:default=\"1\" w:styleId=\"Normal\"><w:name w:val=\"Normal\"/><w:qFormat/></w:style>"
            + "<w:style w:type=\"table\" w:default=\"1\" w:styleId=\"TableNormal\"><w:name w:val=\"Normal Table\"/></w:style>"
            + "</w:styles>";
        String contentTypes = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>"
            + "<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\">"
            + "<Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/>"
            + "<Default Extension=\"xml\" ContentType=\"application/xml\"/>"
            + "<Override PartName=\"/word/document.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml\"/>"
            + "<Override PartName=\"/word/styles.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml\"/>"
            + "</Types>";
        String rootRels = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>"
            + "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">"
            + "<Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"word/document.xml\"/>"
            + "</Relationships>";
        String docRels = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>"
            + "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">"
            + "<Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles\" Target=\"styles.xml\"/>"
            + "</Relationships>";

        File dir = new File(ctx.getCacheDir(), "agent-docs");
        if (!dir.isDirectory() && !dir.mkdirs()) throw new Exception("无法创建输出目录");
        String safeName = displayName.endsWith(".docx") ? displayName : displayName + ".docx";
        File outFile = new File(dir, safeName.replaceAll("[\\\\/:*?\"<>|]", "_"));
        try (ZipOutputStream zos = new ZipOutputStream(new FileOutputStream(outFile))) {
            putZipUtf8(zos, "[Content_Types].xml", contentTypes);
            putZipUtf8(zos, "_rels/.rels", rootRels);
            putZipUtf8(zos, "word/_rels/document.xml.rels", docRels);
            putZipUtf8(zos, "word/document.xml", documentXml);
            putZipUtf8(zos, "word/styles.xml", stylesXml);
        }
        return outFile;
    }
}
