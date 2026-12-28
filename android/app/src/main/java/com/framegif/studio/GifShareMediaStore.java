package com.framegif.studio;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.net.Uri;
import android.os.Environment;
import android.provider.MediaStore;
import androidx.annotation.RequiresApi;
import java.io.*;
import java.security.MessageDigest;

/** Publishes original GIF bytes, without bitmap decoding or re-encoding. */
final class GifShareMediaStore {
    @RequiresApi(29)
    static synchronized Uri publish(Context context, File source) throws Exception {
        ContentResolver resolver = context.getContentResolver();
        String digest;
        try (InputStream in = new FileInputStream(source)) { digest = sha256(in); }
        String name = "framegif-" + digest + ".gif";
        SharedPreferences index = context.getSharedPreferences("gif-share-media", Context.MODE_PRIVATE);
        String cached = index.getString(digest, null);
        if (cached != null) {
            Uri uri = Uri.parse(cached);
            if (matches(resolver, uri, source.length(), digest)) return uri;
            index.edit().remove(digest).apply();
        }
        // Recover publication if the process stopped before the preference index was written.
        Uri collection = MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
        String relativePath = Environment.DIRECTORY_PICTURES + "/口袋妖怪/";
        try (Cursor rows = resolver.query(collection, new String[]{MediaStore.Images.Media._ID},
                MediaStore.Images.Media.DISPLAY_NAME + "=? AND " + MediaStore.Images.Media.RELATIVE_PATH
                        + "=? AND " + MediaStore.Images.Media.IS_PENDING + "=0",
                new String[]{name, relativePath}, null)) {
            if (rows != null) while (rows.moveToNext()) {
                Uri uri = android.content.ContentUris.withAppendedId(collection, rows.getLong(0));
                if (matches(resolver, uri, source.length(), digest)) {
                    index.edit().putString(digest, uri.toString()).apply();
                    return uri;
                }
            }
        }
        ContentValues values = new ContentValues();
        values.put(MediaStore.Images.Media.DISPLAY_NAME, name);
        values.put(MediaStore.Images.Media.MIME_TYPE, "image/gif");
        values.put(MediaStore.Images.Media.RELATIVE_PATH, relativePath);
        values.put(MediaStore.Images.Media.IS_PENDING, 1);
        Uri uri = resolver.insert(collection, values);
        if (uri == null) throw new IOException("Could not create GIF media item");
        try {
            try (InputStream input = new FileInputStream(source);
                 OutputStream output = resolver.openOutputStream(uri, "w")) {
                if (output == null) throw new IOException("Could not write GIF media item");
                byte[] buffer = new byte[65536];
                int count;
                while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
            }
            try (InputStream input = resolver.openInputStream(uri)) {
                if (input == null || !digest.equals(sha256(input)))
                    throw new IOException("GIF copy verification failed");
            }
            values.clear();
            values.put(MediaStore.Images.Media.IS_PENDING, 0);
            if (resolver.update(uri, values, null, null) != 1)
                throw new IOException("Could not publish GIF media item");
            if (!matches(resolver, uri, source.length(), digest))
                throw new IOException("GIF metadata verification failed");
            index.edit().putString(digest, uri.toString()).apply();
            return uri;
        } catch (Exception error) {
            try { resolver.delete(uri, null, null); } catch (Exception ignored) { }
            throw error;
        }
    }
    private static boolean matches(ContentResolver resolver, Uri uri, long size, String digest) {
        if (!"content".equals(uri.getScheme()) || !"media".equals(uri.getAuthority())) return false;
        try {
            if (!"image/gif".equals(resolver.getType(uri))) return false;
            try (Cursor row = resolver.query(uri, new String[]{MediaStore.Images.Media.SIZE}, null, null, null)) {
                if (row == null || !row.moveToFirst() || row.getLong(0) != size) return false;
            }
            try (InputStream input = resolver.openInputStream(uri)) {
                return input != null && digest.equals(sha256(input));
            }
        } catch (Exception inaccessible) { return false; }
    }
    private static String sha256(InputStream input) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        byte[] buffer = new byte[65536];
        int count;
        while ((count = input.read(buffer)) != -1) digest.update(buffer, 0, count);
        StringBuilder result = new StringBuilder(64);
        for (byte value : digest.digest()) result.append(String.format(java.util.Locale.ROOT, "%02x", value & 255));
        return result.toString();
    }
}
