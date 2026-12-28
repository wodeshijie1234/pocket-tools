package com.framegif.studio;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.Locale;

final class GifFileValidation {
    static File validate(File cacheDirectory, String path) throws IOException {
        File root = new File(cacheDirectory, "framegif").getCanonicalFile();
        File file = new File(path).getCanonicalFile();
        if (!file.getPath().startsWith(root.getPath() + File.separator)
                || !file.isFile() || !file.getName().toLowerCase(Locale.ROOT).endsWith(".gif")
                || file.length() < 14) {
            throw new IOException("无法读取这张 GIF，请重新分享");
        }
        byte[] header = new byte[6];
        try (DataInputStream input = new DataInputStream(new FileInputStream(file))) {
            input.readFully(header);
        }
        String signature = new String(header, StandardCharsets.US_ASCII);
        if (!"GIF89a".equals(signature) && !"GIF87a".equals(signature)) {
            throw new IOException("文件不是 GIF，请重新生成");
        }
        return file;
    }
}
