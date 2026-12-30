package com.framegif.studio;

import java.io.*;
import java.nio.file.*;
import java.util.Comparator;

public final class ProjectSnapshotsTest {
    interface Attempt { void run() throws Exception; }
    static void rejected(Attempt a) throws Exception {
        try { a.run(); } catch (IOException expected) { return; }
        throw new AssertionError("expected a failed operation");
    }

    public static void main(String[] args) throws Exception {
        Path base = Files.createTempDirectory("pocket-project-test");
        try {
            File store = base.resolve("snapshots").toFile();
            Path root = Files.createDirectories(base.resolve("a/demo"));
            Path other = Files.createDirectories(base.resolve("b/demo"));
            ProjectSnapshots a = new ProjectSnapshots(root.toFile(), store);
            ProjectSnapshots b = new ProjectSnapshots(other.toFile(), store);
            String id = ProjectSnapshots.identity(root.toFile());
            assert id.equals(ProjectSnapshots.identity(root.resolve(".").toFile()));
            assert !id.substring(0,24).equals(ProjectSnapshots.identity(other.toFile()).substring(0,24));
            Files.writeString(root.resolve(".config"), "hidden");
            Files.createDirectory(root.resolve("empty"));
            Files.writeString(root.resolve("index.html"), "before");
            ProjectSnapshots.Snapshot first = a.create("v1");
            assert first.files == 2 && a.list().size() == 1 && b.list().isEmpty();
            rejected(() -> b.find(first.id));
            rejected(() -> b.restore(first));
            Files.writeString(other.resolve("index.html"), "unrelated");
            b.create("other");
            assert a.find("last").id.equals(first.id);
            Files.writeString(root.resolve("index.html"), "after");
            Files.writeString(root.resolve("new.txt"), "new");
            Path prior = a.restore(first).toPath();
            assert Files.readString(root.resolve(".config")).equals("hidden");
            assert Files.readString(root.resolve("index.html")).equals("before");
            assert Files.isDirectory(root.resolve("empty"));
            assert Files.readString(prior.resolve("index.html")).equals("after");
            assert Files.readString(prior.resolve("new.txt")).equals("new");
            assert Files.readString(other.resolve("index.html")).equals("unrelated");
            Files.writeString(store.toPath().resolve(id).resolve(first.id).resolve("files/index.html"), "broken");
            rejected(() -> a.restore(first));
            assert Files.readString(root.resolve("index.html")).equals("before");
            Path big = root.resolve("big.dat");
            try (RandomAccessFile f = new RandomAccessFile(big.toFile(), "rw")) { f.setLength(16777217); }
            rejected(() -> a.create("oversize"));
            assert Files.size(big) == 16777217;
            Files.delete(big);
            for (int i = 0; i < 501; i++) Files.createFile(root.resolve("file" + i));
            rejected(() -> a.create("too-many"));
            assert a.list().size() == 1 && Files.exists(root.resolve("file500"));
            for (int i = 0; i < 21; i++) b.create("history");
            assert b.list().size() == 20 && a.list().size() == 1;
            System.out.println("PASS isolated snapshots, complete restore, backup, tamper detection, limits, retention, project IDs");
        } finally {
            try (var files = Files.walk(base)) {
                for (Path path : files.sorted(Comparator.reverseOrder()).toList()) Files.delete(path);
            }
        }
    }
}
