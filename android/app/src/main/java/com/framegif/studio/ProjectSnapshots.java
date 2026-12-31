package com.framegif.studio;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.MessageDigest;
import java.util.*;

/** Only complete snapshots become visible. Never delete the live tree during a restore. */
final class ProjectSnapshots {
    private static final int MAX_FILES = 1500, MAX_DIRS = 2000, KEEP = 20;
    // 项目目录可能包含多个大文件（如 9MB 的 pptx），16MB 上限会把常见项目卡死：提高到 96MB，
    // 同时用总占用上限控制磁盘：最多保留 20 个，且总量（不足 3 个时至少保留 3 个）不超过 512MB。
    private static final long MAX_BYTES = 96L * 1024 * 1024;
    private static final long MAX_TOTAL_BYTES = 512L * 1024 * 1024;
    private final File root, store;
    private final String project;

    ProjectSnapshots(File workspace, File base) throws Exception {
        root = workspace.getCanonicalFile();
        project = identity(root);
        store = new File(base, project);
        if (store.getCanonicalFile().toPath().startsWith(root.toPath()))
            throw new IOException("检查点不能保存在项目内");
    }

    static String identity(File directory) throws Exception {
        return hex(MessageDigest.getInstance("SHA-256").digest(
                directory.getCanonicalPath().getBytes(StandardCharsets.UTF_8)));
    }

    private static String hex(byte[] bytes) {
        StringBuilder out = new StringBuilder();
        for (byte b : bytes) out.append(String.format(Locale.ROOT, "%02x", b & 255));
        return out.toString();
    }

    static final class Snapshot {
        final String id, label;
        final long ts, bytes;
        final int files;
        final String digest;
        Snapshot(String id, String label, long ts, long bytes, int files, String digest) {
            this.id=id; this.label=label; this.ts=ts; this.bytes=bytes; this.files=files; this.digest=digest;
        }
    }

    private static final class Copy {
        final MessageDigest digest = MessageDigest.getInstance("SHA-256");
        final byte[] buffer = new byte[32768];
        long bytes;
        int files, dirs;
        Copy() throws Exception {}

        void tree(File src, File dst, int depth) throws Exception {
            if (depth > 80 || Files.isSymbolicLink(src.toPath()))
                throw new IOException("项目含符号链接或目录过深，无法完整复制");
            if (src.isDirectory()) {
                if (++dirs > MAX_DIRS) throw new IOException("项目目录过多，无法完整复制");
                File[] children = src.listFiles();
                if (children == null) throw new IOException("无法读取目录 " + src.getName());
                Arrays.sort(children, Comparator.comparing(File::getName));
                Files.createDirectory(dst.toPath());
                digest.update((byte)'D');
                for (File child : children) {
                    digest.update(child.getName().getBytes(StandardCharsets.UTF_8));
                    digest.update((byte)0);
                    tree(child, new File(dst, child.getName()), depth + 1);
                }
                digest.update((byte)'E');
                return;
            }
            if (!src.isFile() || ++files > MAX_FILES)
                throw new IOException("文件不可读或超过 1500 个，无法完整复制");
            long size = src.length();
            if (size > MAX_BYTES - bytes) throw new IOException("项目超过 96 MB，无法完整复制");
            digest.update((byte)'F');
            digest.update(Long.toString(size).getBytes(StandardCharsets.US_ASCII));
            digest.update((byte)0);
            long copied = 0;
            try (InputStream in = new FileInputStream(src);
                 OutputStream out = Files.newOutputStream(dst.toPath(), StandardOpenOption.CREATE_NEW)) {
                int n;
                while ((n = in.read(buffer)) != -1) {
                    copied += n;
                    if (copied > size) throw new IOException("复制时文件发生变化");
                    digest.update(buffer, 0, n);
                    out.write(buffer, 0, n);
                }
            }
            if (copied != size) throw new IOException("文件复制不完整");
            bytes += copied;
        }
    }

    // Only used for our own temporary trees and expired snapshots, never the user's original.
    private static void cleanup(File file) {
        if (!Files.isSymbolicLink(file.toPath())) {
            File[] children = file.listFiles();
            if (children != null) for (File child : children) cleanup(child);
        }
        try { Files.deleteIfExists(file.toPath()); } catch (IOException ignored) {}
    }

    private File[] folders() {
        File[] dirs = store.listFiles(f -> f.isDirectory() && f.getName().matches("cp_[0-9]+_[a-f0-9]+"));
        if (dirs == null) return new File[0];
        Arrays.sort(dirs, Comparator.comparing(File::getName).reversed());
        return dirs;
    }

    Snapshot create(String label) throws Exception {
        Files.createDirectories(root.toPath());
        Files.createDirectories(store.toPath());
        long now = System.currentTimeMillis();
        String id = "cp_" + now + "_" + UUID.randomUUID().toString().replace("-", "");
        File temp = Files.createTempDirectory(store.toPath(), ".pending-").toFile();
        try {
            Copy copy = new Copy();
            copy.tree(root, new File(temp, "files"), 0);
            String hash = hex(copy.digest.digest());
            try (DataOutputStream out = new DataOutputStream(new FileOutputStream(new File(temp, "manifest")))) {
                out.writeUTF(project); out.writeUTF(id); out.writeUTF(label); out.writeLong(now);
                out.writeLong(copy.bytes); out.writeInt(copy.files); out.writeUTF(hash);
            }
            Files.move(temp.toPath(), new File(store, id).toPath(), StandardCopyOption.ATOMIC_MOVE);
            File[] all = folders();
            long total = 0;
            int kept = 0;
            for (File dir : all) {
                long sz = dirSize(dir);
                if (kept >= KEEP || (kept >= 3 && total + sz > MAX_TOTAL_BYTES)) { cleanup(dir); continue; }
                total += sz;
                kept++;
            }
            return new Snapshot(id, label, now, copy.bytes, copy.files, hash);
        } finally { cleanup(temp); }
    }

    private static long dirSize(File file) {
        if (file == null) return 0;
        if (file.isFile()) return file.length();
        long n = 0;
        File[] kids = file.isDirectory() ? file.listFiles() : null;
        if (kids != null) for (File k : kids) n += dirSize(k);
        return n;
    }

    private Snapshot read(File dir) throws Exception {
        try (DataInputStream in = new DataInputStream(new FileInputStream(new File(dir, "manifest")))) {
            if (!project.equals(in.readUTF()) || !dir.getName().equals(in.readUTF()))
                throw new IOException("检查点与当前项目不匹配");
            return new Snapshot(dir.getName(), in.readUTF(), in.readLong(), in.readLong(), in.readInt(), in.readUTF());
        }
    }

    List<Snapshot> list() throws Exception {
        List<Snapshot> snapshots = new ArrayList<>();
        for (File dir : folders()) snapshots.add(read(dir));
        return snapshots;
    }

    Snapshot find(String wanted) throws Exception {
        for (File dir : folders()) {
            if ("last".equals(wanted) || dir.getName().equals(wanted)) return read(dir);
        }
        throw new IOException("当前项目没有此检查点");
    }

    File restore(Snapshot snapshot) throws Exception {
        File source = new File(new File(store, snapshot.id), "files");
        if (!source.isDirectory() || !root.isDirectory() || root.getParentFile() == null)
            throw new IOException("项目或检查点目录不存在");
        // Stage on the target volume, so the two renames never become copy-and-delete.
        String suffix = UUID.randomUUID().toString();
        File stage = new File(root.getParentFile(), ".pocket-restore-" + suffix);
        File backup = new File(root.getParentFile(), root.getName() + ".before-restore-" + suffix);
        try {
            Copy copy = new Copy();
            copy.tree(source, stage, 0);
            if (copy.files != snapshot.files || copy.bytes != snapshot.bytes ||
                    !snapshot.digest.equals(hex(copy.digest.digest())))
                throw new IOException("检查点内容不完整，已取消恢复");
            Files.move(root.toPath(), backup.toPath(), StandardCopyOption.ATOMIC_MOVE);
            try {
                Files.move(stage.toPath(), root.toPath(), StandardCopyOption.ATOMIC_MOVE);
            } catch (Exception failure) {
                try { Files.move(backup.toPath(), root.toPath(), StandardCopyOption.ATOMIC_MOVE); }
                catch (Exception rollback) { throw new IOException("恢复失败，原始文件已保留在 " + backup, rollback); }
                throw failure;
            }
            return backup;
        } finally { cleanup(stage); }
    }
}
