package com.framegif.studio;

import com.android.apksig.ApkSigner;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.security.PrivateKey;
import java.security.cert.X509Certificate;
import java.util.Collections;
import java.util.Enumeration;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.zip.CRC32;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;
import java.util.zip.ZipOutputStream;

/**
 * On-device packaging of lightweight web apps (HTML/JS) into installable APKs.
 *
 * Pipeline: template WebView-shell APK (assets/lite_shell.apk, built from the lite-shell Gradle
 * module) -> patch AndroidManifest.xml binary string pool (package name + launcher label) ->
 * inject project files under assets/www/ -> rebuild zip -> sign (APK Signature Scheme v2) with the
 * device-local signing key. Pure java.* + apksig, no Android framework types, so the same code runs
 * in a desktop JVM for testing (see tools/PackTest).
 */
public final class LiteAppBuilder {

    public static final String PKG_PLACEHOLDER = "com.framegif.lite";
    public static final String LABEL_PLACEHOLDER = "POCKETLITE_APPNAME";
    private static final long MAX_TOTAL_BYTES = 32L * 1024 * 1024;
    private static final int MAX_ENTRIES = 800;

    private LiteAppBuilder() {}

    public static final class Result {
        public String packageName;
        public String label;
        public long apkBytes;
        public int webFiles;
        public long webBytes;
        public String iconEntry;
    }

    // ---------------------------------------------------------------- build

    public static Result build(File templateApk, File webDir, String appLabel, String packageName,
                               PrivateKey key, List<X509Certificate> chain, File outApk) throws Exception {
        return build(templateApk, webDir, appLabel, packageName, key, chain, outApk, null);
    }

    /** Same as above, with optional replacement launcher icon (already-resized PNG bytes). */
    public static Result build(File templateApk, File webDir, String appLabel, String packageName,
                               PrivateKey key, List<X509Certificate> chain, File outApk, byte[] iconPng) throws Exception {
        if (!templateApk.isFile()) throw new IOException("模板 APK 不存在：" + templateApk);
        if (webDir == null || !webDir.isDirectory()) throw new IOException("项目目录不存在：" + webDir);
        File index = new File(webDir, "index.html");
        if (!index.isFile()) throw new IOException("项目目录里没有 index.html（轻应用入口必须是 index.html）：" + webDir);
        String label = (appLabel == null ? "" : appLabel.trim());
        if (label.isEmpty()) throw new IllegalArgumentException("应用名称不能为空");
        if (label.length() > 24) label = label.substring(0, 24);
        if (!isValidPackage(packageName) || PKG_PLACEHOLDER.equals(packageName)) {
            throw new IllegalArgumentException("包名不合法：" + packageName);
        }

        Map<String, File> webFiles = new LinkedHashMap<>();
        collectFiles(webDir, "", webFiles, new long[]{0}, new int[]{0});

        File tmp = new File(outApk.getAbsolutePath() + ".unsigned.tmp");
        File parent = outApk.getParentFile();
        if (parent != null && !parent.exists()) parent.mkdirs();

        // 1) rebuild zip: patched manifest + shell classes + assets/www/** + aligned resources.arsc
        byte[] arsc = null;
        String arscName = null;
        String iconEntry = null;
        CountingOutputStream counter = new CountingOutputStream(new FileOutputStream(tmp));
        try (ZipFile zf = new ZipFile(templateApk);
             ZipOutputStream zos = new ZipOutputStream(counter)) {
            zos.setLevel(6);
            Enumeration<? extends ZipEntry> en = zf.entries();
            while (en.hasMoreElements()) {
                ZipEntry e = en.nextElement();
                String name = e.getName();
                if (name.startsWith("META-INF/")) continue;              // drop old signature/build metadata
                if (e.isDirectory()) continue;
                byte[] data = readAll(zf.getInputStream(e));
                if ("resources.arsc".equals(name)) { arsc = data; arscName = name; continue; }
                if ("AndroidManifest.xml".equals(name)) {
                    Map<String, String> repl = new LinkedHashMap<>();
                    repl.put(PKG_PLACEHOLDER, packageName);
                    repl.put(LABEL_PLACEHOLDER, label);
                    data = patchBinaryXmlStrings(data, repl);
                }
                // launcher icon in the template shell is the only res/*.png entry; swap it for the custom icon
                if (iconPng != null && iconEntry == null && "res/".regionMatches(0, name, 0, 4) && name.endsWith(".png")) {
                    data = iconPng;
                    iconEntry = name;
                }
                putEntry(zos, counter, name, data, true, -1);
            }
            // assets/www/**
            for (Map.Entry<String, File> we : webFiles.entrySet()) {
                byte[] data = readAll(new FileInputStream(we.getValue()));
                putEntry(zos, counter, "assets/www/" + we.getKey(), data, true, -1);
            }
            if (arsc != null) {
                // resources.arsc must stay uncompressed and 4-byte aligned (targetSdk >= 30)
                putEntry(zos, counter, arscName, arsc, false, 4);
            }
        }

        // 2) sign (APK Signature Scheme v2, local dev key)
        ApkSigner.SignerConfig sc = new ApkSigner.SignerConfig.Builder("POCKETLITE", key, chain).build();
        ApkSigner signer = new ApkSigner.Builder(Collections.singletonList(sc))
                .setInputApk(tmp)
                .setOutputApk(outApk)
                .setV1SigningEnabled(false)
                .setV2SigningEnabled(true)
                .setV3SigningEnabled(false)
                .setMinSdkVersion(26)
                .build();
        try {
            signer.sign();
        } finally {
            //noinspection ResultOfMethodCallIgnored
            tmp.delete();
        }

        Result r = new Result();
        r.packageName = packageName;
        r.label = label;
        r.apkBytes = outApk.length();
        r.webFiles = webFiles.size();
        r.iconEntry = iconEntry;
        long bytes = 0;
        for (String n : webFiles.keySet()) bytes += webFiles.get(n).length();
        r.webBytes = bytes;
        return r;
    }

    public static boolean isValidPackage(String p) {
        if (p == null || p.isEmpty() || p.length() > 120) return false;
        String[] seg = p.split("\\.", -1);
        if (seg.length < 2) return false;
        for (String s : seg) {
            if (s.isEmpty()) return false;
            char c0 = s.charAt(0);
            if (!(Character.isLetter(c0))) return false;
            for (int i = 0; i < s.length(); i++) {
                char c = s.charAt(i);
                if (!(Character.isLetterOrDigit(c) || c == '_')) return false;
            }
        }
        return true;
    }

    private static void collectFiles(File dir, String prefix, Map<String, File> out, long[] total, int[] count) throws IOException {
        File[] kids = dir.listFiles();
        if (kids == null) return;
        java.util.Arrays.sort(kids, (a, b) -> a.getName().compareToIgnoreCase(b.getName()));
        for (File f : kids) {
            String n = f.getName();
            if (n.startsWith(".") || n.equals("node_modules") || n.equals("__pycache__")) continue;
            String rel = prefix.isEmpty() ? n : prefix + "/" + n;
            if (f.isDirectory()) {
                collectFiles(f, rel, out, total, count);
            } else if (f.isFile()) {
                if (++count[0] > MAX_ENTRIES) throw new IOException("项目文件太多（上限 " + MAX_ENTRIES + " 个）");
                total[0] += f.length();
                if (total[0] > MAX_TOTAL_BYTES) throw new IOException("项目体积过大（上限 " + (MAX_TOTAL_BYTES / 1024 / 1024) + "MB）");
                out.put(rel, f);
            }
        }
    }

    // ---------------------------------------------------------------- zip helpers

    private static final class CountingOutputStream extends OutputStream {
        private final OutputStream out;
        long count;
        CountingOutputStream(OutputStream o) { this.out = o; }
        @Override public void write(int b) throws IOException { out.write(b); count++; }
        @Override public void write(byte[] b, int off, int len) throws IOException { out.write(b, off, len); count += len; }
        @Override public void flush() throws IOException { out.flush(); }
        @Override public void close() throws IOException { out.close(); }
    }

    private static void putEntry(ZipOutputStream zos, CountingOutputStream counter, String name, byte[] data, boolean deflate, int align) throws IOException {
        ZipEntry e = new ZipEntry(name);
        e.setTime(1600000000000L); // fixed timestamp -> reproducible builds
        if (deflate) {
            e.setMethod(ZipEntry.DEFLATED);
            zos.putNextEntry(e);
        } else {
            CRC32 crc = new CRC32();
            crc.update(data);
            e.setCrc(crc.getValue());
            e.setSize(data.length);
            e.setCompressedSize(data.length);
            e.setMethod(ZipEntry.STORED);
            if (align > 1) {
                // local header = 30 + nameLen + extraLen ; want (counter.count + 30 + nameLen + extraLen) % align == 0
                int base = 30 + name.getBytes(StandardCharsets.UTF_8).length;
                int extraLen = 2 + ((align - ((int) ((counter.count + base + 2) % align))) % align);
                byte[] extra = new byte[extraLen];
                extra[0] = 0x7a; extra[1] = 0x10; // unknown-but-ignored header id 0x107a
                e.setExtra(extra);
            }
            zos.putNextEntry(e);
        }
        zos.write(data);
        zos.closeEntry();
    }

    private static byte[] readAll(InputStream in) throws IOException {
        try (InputStream i = in) {
            ByteArrayOutputStream bo = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            int n;
            while ((n = i.read(buf)) > 0) bo.write(buf, 0, n);
            return bo.toByteArray();
        }
    }

    // ---------------------------------------------------------------- binary XML string pool patch

    /**
     * Rewrites the string pool of an Android binary XML (AndroidManifest.xml) replacing whole
     * strings. Pool indices are preserved (callers reference strings by index), only the data
     * section is re-encoded, so lengths may change freely (UTF-8 or UTF-16 pool both supported).
     */
    public static byte[] patchBinaryXmlStrings(byte[] file, Map<String, String> repl) throws IOException {
        ByteBuffer b = ByteBuffer.wrap(file).order(ByteOrder.LITTLE_ENDIAN);
        if ((b.getShort(0) & 0xffff) != 0x0003) throw new IOException("不是 Android 二进制 XML");
        int headerSize = b.getShort(2) & 0xffff;
        int totalSize = b.getInt(4);
        int poolOff = headerSize;
        if ((b.getShort(poolOff) & 0xffff) != 0x0001) throw new IOException("清单开头不是字符串池");
        int poolHeaderSize = b.getShort(poolOff + 2) & 0xffff;
        int poolSize = b.getInt(poolOff + 4);
        int stringCount = b.getInt(poolOff + 8);
        int styleCount = b.getInt(poolOff + 12);
        int flags = b.getInt(poolOff + 16);
        int stringsStart = b.getInt(poolOff + 20);
        boolean utf8 = (flags & 0x100) != 0;
        if (styleCount != 0) throw new IOException("暂不支持带 style 的字符串池");

        int offsetsPos = poolOff + poolHeaderSize;
        int dataBase = poolOff + stringsStart;
        String[] strings = new String[stringCount];
        boolean changed = false;
        for (int i = 0; i < stringCount; i++) {
            int off = b.getInt(offsetsPos + i * 4);
            int p = dataBase + off;
            String s;
            if (utf8) {
                int charLen = file[p] & 0xff;
                int q = p + 1;
                if ((charLen & 0x80) != 0) { charLen = ((charLen & 0x7f) << 8) | (file[q] & 0xff); q++; }
                int byteLen = file[q] & 0xff;
                q++;
                if ((byteLen & 0x80) != 0) { byteLen = ((byteLen & 0x7f) << 8) | (file[q] & 0xff); q++; }
                s = new String(file, q, byteLen, StandardCharsets.UTF_8);
            } else {
                int charLen = b.getShort(p) & 0xffff;
                int q = p + 2;
                if ((charLen & 0x8000) != 0) { charLen = ((charLen & 0x7fff) << 16) | (b.getShort(q) & 0xffff); q += 2; }
                char[] cs = new char[charLen];
                for (int k = 0; k < charLen; k++) cs[k] = (char) b.getShort(q + k * 2);
                s = new String(cs);
            }
            if (repl.containsKey(s)) { s = repl.get(s); changed = true; }
            strings[i] = s;
        }
        if (!changed) return file;

        // re-encode
        ByteArrayOutputStream data = new ByteArrayOutputStream();
        int[] offs = new int[stringCount];
        for (int i = 0; i < stringCount; i++) {
            offs[i] = data.size();
            String s = strings[i];
            if (utf8) {
                byte[] bytes = s.getBytes(StandardCharsets.UTF_8);
                int charLen = s.length();
                int byteLen = bytes.length;
                if (charLen > 0x7f) { data.write(0x80 | (charLen >> 8)); data.write(charLen & 0xff); } else data.write(charLen);
                if (byteLen > 0x7f) { data.write(0x80 | (byteLen >> 8)); data.write(byteLen & 0xff); } else data.write(byteLen);
                data.write(bytes, 0, bytes.length);
                data.write(0);
            } else {
                int n = s.length();
                if (n > 0x7fff) throw new IOException("字符串过长，无法写入 UTF-16 字符串池");
                data.write(n & 0xff); data.write((n >> 8) & 0xff);
                for (int k = 0; k < n; k++) { data.write(s.charAt(k) & 0xff); data.write((s.charAt(k) >> 8) & 0xff); }
                data.write(0); data.write(0);
            }
            while ((data.size() & 3) != 0) data.write(0); // pad (UTF-16 alignment; harmless for UTF-8)
        }

        int newStringsStart = poolHeaderSize + 4 * stringCount;
        int newPoolSize = newStringsStart + data.size();
        byte[] pool = new byte[newPoolSize];
        ByteBuffer pb = ByteBuffer.wrap(pool).order(ByteOrder.LITTLE_ENDIAN);
        pb.putShort((short) 0x0001);
        pb.putShort((short) poolHeaderSize);
        pb.putInt(newPoolSize);
        pb.putInt(stringCount);
        pb.putInt(0);
        pb.putInt(flags);
        pb.putInt(newStringsStart);
        pb.putInt(0);
        for (int i = 0; i < stringCount; i++) pb.putInt(offs[i]);
        System.arraycopy(data.toByteArray(), 0, pool, newStringsStart, data.size());

        int restOff = poolOff + poolSize;
        int restLen = totalSize - restOff;
        byte[] out = new byte[headerSize + pool.length + restLen];
        ByteBuffer ob = ByteBuffer.wrap(out).order(ByteOrder.LITTLE_ENDIAN);
        ob.putShort((short) 0x0003);
        ob.putShort((short) headerSize);
        ob.putInt(out.length);
        System.arraycopy(pool, 0, out, headerSize, pool.length);
        System.arraycopy(file, restOff, out, headerSize + pool.length, restLen);
        return out;
    }
}
