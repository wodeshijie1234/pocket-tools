package com.framegif.studio;

import android.accessibilityservice.AccessibilityService;
import android.app.Activity;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.DocumentsContract;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Base64;
import android.view.Display;

import androidx.activity.result.ActivityResult;
import androidx.core.content.FileProvider;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.PrivateKey;
import java.security.cert.X509Certificate;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.Enumeration;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicReference;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;
import java.util.zip.ZipOutputStream;

/**
 * 开发工具 JS 桥（实验）：只允许在 App 私有目录 files/dev_workspace（工作副本）内读写，
 * 绝不触碰运行中的 App、安装包或工作副本之外的任何路径。
 *
 * 方法：workspaceInfo / readFile / grep / applyPatch / writeFile / listFiles / logcat / screencap /
 *      runShell / buildLiteApp / importWorkspace / exportWorkspace
 *
 * buildLiteApp 把工作副本内的 HTML/JS 轻应用打包成独立 APK（模板壳 + 改包名/名称 + 注入 assets/www
 * + 本地密钥 v2 签名）并调起系统安装界面；安装确认始终由用户在系统弹窗完成。
 *
 * 所有方法都不抛未捕获异常，失败统一返回 {ok:false, error}。
 * 前端另有总闸（st.devToolsEnabled），未开启时这些工具根本不会进入工具列表。
 */
@CapacitorPlugin(name = "DevTools")
public class DevToolsPlugin extends Plugin {

    private static final String WORKSPACE_DIR = "dev_workspace";
    private static final String PROJECTS_PREFS = "dev_projects";
    private static final int BINARY_MAX_BYTES = 32 * 1024 * 1024;
    private static final int READ_BINARY_MAX_BYTES = 24 * 1024 * 1024;
    // 当前调用作用的根目录：空 = 工作副本；有值 = 已登记的外部项目文件夹（由每次调用的 root 参数决定）
    private static final ThreadLocal<File> ACTIVE_ROOT = new ThreadLocal<>();
    private static final String BACKUP_DIR = "dev_backups";
    private static final String SHOT_DIR = ".screenshots";
    private static final String IMPORT_ZIP_PATH = "/sdcard/Download/dev_workspace.zip";
    private static final String EXPORT_ZIP_PATH = "/sdcard/Download/dev_workspace_out.zip";
    private static final String LITE_TEMPLATE_ASSET = "lite_shell.apk";
    private static final String LITE_PKG_PREFIX = "com.pocketlite.";
    private static final String LITE_OUT_DIR = "dev_out";
    private static final int LIST_MAX_ITEMS = 400;
    private static final String DEFAULT_GLOB = "**/*.{js,java,xml,json,md,txt,html,css}";
    private static final String[] SKIP_DIRS = {"node_modules", "build", ".git", ".gradle", ".idea"};
    private static final int READ_MAX_BYTES = 200 * 1024;
    private static final int GREP_MAX_FILE_BYTES = 2 * 1024 * 1024;
    private static final int SHELL_OUTPUT_MAX_CHARS = 8 * 1024;
    private static final int SHELL_TIMEOUT_DEFAULT_MS = 8000;
    private static final int LOGCAT_APP_MAX_LINES = 500;
    private static final int LOGCAT_SYSTEM_MAX_LINES = 200;
    private static final long ZIP_MAX_TOTAL_BYTES = 200L * 1024 * 1024;

    private static final ExecutorService IO = Executors.newCachedThreadPool();
    // Serialize project writes, snapshots and restores. Shell timeouts still use the separate IO pool.
    private static final ExecutorService PROJECT_IO = Executors.newSingleThreadExecutor();

    // ------------------------------------------------------------------
    // 基础工具
    // ------------------------------------------------------------------

    private File rootDir() {
        File override = ACTIVE_ROOT.get();
        if (override != null) return override;
        return new File(getContext().getFilesDir(), WORKSPACE_DIR);
    }

    private Set<String> registeredProjectRoots() {
        Set<String> out = new HashSet<>();
        try {
            Set<String> raw = getContext().getSharedPreferences(PROJECTS_PREFS, Context.MODE_PRIVATE)
                    .getStringSet("roots", new HashSet<String>());
            if (raw != null) {
                for (String s : raw) {
                    try { out.add(new File(s).getCanonicalPath()); } catch (Throwable ignored) { out.add(s); }
                }
            }
        } catch (Throwable ignored) {
        }
        return out;
    }

    private static String projectRootArg(PluginCall call) {
        try {
            JSONObject d = call.getData();
            String r = d == null ? "" : d.optString("root", "");
            return r == null ? "" : r.trim();
        } catch (Throwable t) {
            return "";
        }
    }

    /** 校验外部项目根目录：必须是绝对路径、不在应用私有目录、已登记、存在且可读写。 */
    private File validateProjectRoot(String rootArg) {
        try {
            if (rootArg == null || rootArg.trim().isEmpty()) return null;
            File r = new File(rootArg.trim());
            if (!r.isAbsolute()) return null;
            r = r.getCanonicalFile();
            if (isInside(getContext().getFilesDir(), r)) return null;
            String rp = r.getCanonicalPath();
            boolean known = false;
            for (String s : registeredProjectRoots()) {
                if (rp.equals(s) || rp.startsWith(s + File.separator)) { known = true; break; }
            }
            if (!known) return null;
            if (!r.exists() && !r.mkdirs() && !r.isDirectory()) return null;
            if (!r.isDirectory()) return null;
            if (!r.canRead() || !r.canWrite()) return null;
            return r;
        } catch (Throwable t) {
            return null;
        }
    }

    private File backupRootDir() {
        return new File(getContext().getFilesDir(), BACKUP_DIR);
    }

    private static JSObject ok() {
        JSObject o = new JSObject();
        o.put("ok", true);
        return o;
    }

    private static JSObject err(String msg) {
        JSObject o = new JSObject();
        o.put("ok", false);
        o.put("error", msg == null || msg.trim().isEmpty() ? "未知错误" : msg);
        return o;
    }

    private interface Task {
        JSObject run() throws Exception;
    }

    private void bg(final PluginCall call, final Task task) {
        PROJECT_IO.execute(() -> {
            JSObject ret;
            final File prevRoot = ACTIVE_ROOT.get();
            try {
                String rootArg = projectRootArg(call);
                if (!rootArg.isEmpty()) {
                    File r = validateProjectRoot(rootArg);
                    if (r == null) {
                        ACTIVE_ROOT.remove();
                        try { call.resolve(err("项目文件夹不可用或未授权：" + rootArg + "（请确认已开启「所有文件访问权限」且该目录已登记为项目文件夹）")); } catch (Throwable ignored) {}
                        return;
                    }
                    ACTIVE_ROOT.set(r);
                }
                ret = task.run();
                if (ret == null) ret = ok();
            } catch (IllegalArgumentException e) {
                ret = err(e.getMessage());
            } catch (Throwable t) {
                String m = t.getMessage();
                ret = err(m == null || m.isEmpty() ? t.getClass().getSimpleName() : m);
            } finally {
                if (prevRoot == null) ACTIVE_ROOT.remove(); else ACTIVE_ROOT.set(prevRoot);
            }
            try {
                call.resolve(ret);
            } catch (Throwable ignored) {
            }
        });
    }

    // ------------------------------------------------------------------
    // 项目文件夹（外部本地目录，需「所有文件访问权限」）
    // ------------------------------------------------------------------

    @PluginMethod
    public void storageStatus(final PluginCall call) {
        bg(call, () -> {
            boolean all = Build.VERSION.SDK_INT >= 30 && Environment.isExternalStorageManager();
            JSONArray roots = new JSONArray();
            for (String s : registeredProjectRoots()) roots.put(s);
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("allFiles", all);
            ret.put("sdkInt", Build.VERSION.SDK_INT);
            String def = "/storage/emulated/0";
            try { def = Environment.getExternalStorageDirectory().getAbsolutePath(); } catch (Throwable ignored) {}
            ret.put("defaultRoot", def);
            ret.put("roots", roots);
            return ret;
        });
    }

    @PluginMethod
    public void openAllFilesSettings(final PluginCall call) {
        bg(call, () -> {
            Context ctx = getContext();
            boolean opened = false;
            try {
                Intent i = new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, Uri.parse("package:" + ctx.getPackageName()));
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(i);
                opened = true;
            } catch (Throwable t) {
                try {
                    Intent i2 = new Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION);
                    i2.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    ctx.startActivity(i2);
                    opened = true;
                } catch (Throwable ignored) {
                }
            }
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("opened", opened);
            return ret;
        });
    }

    @PluginMethod
    public void addProjectRoot(final PluginCall call) {
        final String dirArg = call.getString("dir", "");
        final boolean create = !Boolean.FALSE.equals(call.getBoolean("create", Boolean.TRUE));
        bg(call, () -> {
            String d = dirArg == null ? "" : dirArg.trim();
            if (d.isEmpty()) return err("缺少项目文件夹路径");
            File f = new File(d);
            if (!f.isAbsolute()) return err("必须是绝对路径，例如 /sdcard/Download/PocketProjects/demo");
            f = f.getCanonicalFile();
            if (isInside(getContext().getFilesDir(), f)) return err("不能使用应用私有目录做项目文件夹");
            if (create && !f.exists() && !f.mkdirs() && !f.isDirectory()) {
                return err("目录不存在且无法创建（请确认已开启「所有文件访问权限」）：" + d);
            }
            if (!f.isDirectory()) return err("不是目录：" + d);
            if (!f.canWrite()) return err("目录不可写：" + d);
            Set<String> roots = registeredProjectRoots();
            roots.add(f.getCanonicalPath());
            getContext().getSharedPreferences(PROJECTS_PREFS, Context.MODE_PRIVATE).edit()
                    .putStringSet("roots", new HashSet<>(roots)).apply();
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("dir", f.getCanonicalPath());
            return ret;
        });
    }

    @PluginMethod
    public void removeProjectRoot(final PluginCall call) {
        final String dirArg = call.getString("dir", "");
        bg(call, () -> {
            String d = dirArg == null ? "" : dirArg.trim();
            if (d.isEmpty()) return err("缺少项目文件夹路径");
            String canon = new File(d).getCanonicalPath();
            Set<String> roots = registeredProjectRoots();
            roots.remove(canon);
            getContext().getSharedPreferences(PROJECTS_PREFS, Context.MODE_PRIVATE).edit()
                    .putStringSet("roots", new HashSet<>(roots)).apply();
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("removed", canon);
            return ret;
        });
    }

    /** 删除工作副本/项目根里的单个文件或空目录（只允许 skills/ 下的技能文件），用于卸载技能包。 */
    @PluginMethod
    public void removePath(final PluginCall call) {
        final JSONObject data = call.getData();
        bg(call, () -> {
            String path = data.optString("path", "").trim();
            if (path.isEmpty()) return err("缺少 path");
            if (!(path.startsWith("skills/") || path.equals("skills"))) {
                return err("只允许删除 skills/ 目录内的文件：" + path);
            }
            File f = resolvePath(path, false);
            if (!f.exists()) return err("文件不存在：" + path);
            if (f.isDirectory()) {
                return err("目标不是文件，不能按文件删除：" + path);
            }
            // 删除前把原内容备份到 dev_backups
            try {
                String ts = new SimpleDateFormat("yyyyMMdd-HHmmss-SSS", Locale.US).format(new Date());
                File bk = new File(new File(backupRootDir(), ts), relPath(f));
                byte[] old = Files.readAllBytes(f.toPath());
                writeBytes(bk, old);
            } catch (Exception e) {
                return err("备份原文件失败，未删除：" + (e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage()));
            }
            boolean deleted = f.delete();
            if (!deleted) return err("删除失败：" + path);
            // 顺手清理空的技能目录 skills/<name>
            File skillDir = f.getParentFile();
            File skillsRoot = skillDir == null ? null : skillDir.getParentFile();
            if (skillDir != null && skillsRoot != null && "skills".equals(skillsRoot.getName())) {
                String[] kids = skillDir.list();
                if (kids != null && kids.length == 0) {
                    //noinspection ResultOfMethodCallIgnored
                    skillDir.delete();
                }
            }
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("removed", relPath(f));
            return ret;
        });
    }

    @PluginMethod
    public void listProjectRoots(final PluginCall call) {
        bg(call, () -> {
            JSONArray roots = new JSONArray();
            for (String s : registeredProjectRoots()) roots.put(s);
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("roots", roots);
            return ret;
        });
    }

    /** 调系统文件夹选择器（SAF），把选中的目录换算成手机内部存储上的真实绝对路径。 */
    @PluginMethod
    public void pickFolder(final PluginCall call) {
        try {
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION
                    | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                    | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
            getActivity().runOnUiThread(() -> {
                try {
                    startActivityForResult(call, intent, "pickFolderResult");
                } catch (Throwable t) {
                    JSObject o = err("无法打开系统文件夹选择器");
                    try { call.resolve(o); } catch (Throwable ignored) {}
                }
            });
        } catch (Throwable t) {
            try { call.resolve(err("无法打开系统文件夹选择器")); } catch (Throwable ignored) {}
        }
    }

    @ActivityCallback
    private void pickFolderResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        try {
            if (result == null || result.getResultCode() != Activity.RESULT_OK || result.getData() == null
                    || result.getData().getData() == null) {
                JSObject o = err("已取消选择");
                o.put("cancelled", true);
                call.resolve(o);
                return;
            }
            Uri tree = result.getData().getData();
            try {
                getContext().getContentResolver().takePersistableUriPermission(tree,
                        Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            } catch (Throwable ignored) {}
            String docId = DocumentsContract.getTreeDocumentId(tree);
            int sep = docId == null ? -1 : docId.indexOf(':');
            String vol = sep >= 0 ? docId.substring(0, sep) : "primary";
            String rel = sep >= 0 ? docId.substring(sep + 1) : (docId == null ? "" : docId);
            File base;
            if ("primary".equalsIgnoreCase(vol)) {
                base = Environment.getExternalStorageDirectory();
            } else {
                base = new File("/storage/" + vol);
                if (!base.isDirectory()) {
                    call.resolve(err("只支持手机内部存储里的文件夹，请重新选择"));
                    return;
                }
            }
            File dir = rel == null || rel.isEmpty() ? base : new File(base, rel);
            if (!dir.isDirectory()) {
                call.resolve(err("所选位置不是文件夹"));
                return;
            }
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("dir", dir.getCanonicalPath());
            ret.put("name", dir.getName());
            call.resolve(ret);
        } catch (Throwable t) {
            try { call.resolve(err("无法解析所选文件夹：" + (t.getMessage() == null ? t.getClass().getSimpleName() : t.getMessage()))); } catch (Throwable ignored) {}
        }
    }

    /** 写入二进制文件（base64 传入），如图标 PNG；沿用工作副本/项目根的备份规则。 */
    @PluginMethod
    public void writeBinary(final PluginCall call) {
        final JSONObject data = call.getData();
        bg(call, () -> {
            String path = data.optString("path", "").trim();
            if (path.isEmpty()) return err("缺少 path");
            String b64 = data.optString("base64", "");
            if (b64.startsWith("data:")) {
                int comma = b64.indexOf(',');
                if (comma >= 0) b64 = b64.substring(comma + 1);
            }
            b64 = b64.replaceAll("\\s+", "");
            if (b64.isEmpty()) return err("缺少 base64 内容");
            byte[] bytes;
            try {
                bytes = Base64.decode(b64, Base64.DEFAULT);
            } catch (Throwable t) {
                return err("base64 解码失败");
            }
            if (bytes.length == 0) return err("内容为空");
            if (bytes.length > BINARY_MAX_BYTES) return err("内容过大（" + bytes.length + " 字节），单文件上限 " + BINARY_MAX_BYTES + " 字节");
            boolean overwrite = data.optBoolean("overwrite", false);
            File f = resolvePath(path, false);
            if (f.exists() && f.isDirectory()) return err("目标是目录，不能当文件写入：" + path);
            if (f.exists() && !overwrite) return err("文件已存在：" + path + "（覆盖请传 overwrite:true）");
            boolean existed = f.exists();
            String backupRel = "";
            if (existed) {
                try {
                    byte[] old = Files.readAllBytes(f.toPath());
                    String ts = new SimpleDateFormat("yyyyMMdd-HHmmss-SSS", Locale.US).format(new Date());
                    File bk = new File(new File(backupRootDir(), ts), relPath(f));
                    writeBytes(bk, old);
                    backupRel = "dev_backups/" + ts + "/" + relPath(f);
                } catch (Exception e) {
                    return err("备份原文件失败，未写入：" + (e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage()));
                }
            }
            File parent = f.getParentFile();
            if (parent != null && !parent.exists()) parent.mkdirs();
            writeBytes(f, bytes);
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("path", relPath(f));
            ret.put("bytes", bytes.length);
            ret.put("created", !existed);
            ret.put("overwritten", existed);
            if (existed) ret.put("backup", backupRel);
            return ret;
        });
    }

    /**
     * 把调用方给的相对路径解析到工作副本内。拒绝绝对路径、包含 ".." 的路径、
     * 以及 canonicalPath 不在 root 下的路径（含软链接逃逸）。
     */
    private File resolvePath(String relPath, boolean allowRoot) throws Exception {
        String p = relPath == null ? "" : relPath.trim();
        if (p.indexOf('\0') >= 0) throw new IllegalArgumentException("路径非法");
        if (p.isEmpty()) {
            if (allowRoot) return rootDir().getCanonicalFile();
            throw new IllegalArgumentException("路径为空");
        }
        if (p.startsWith("/") || p.startsWith("\\") || p.matches("^[A-Za-z]:.*")) {
            throw new IllegalArgumentException("不允许绝对路径，只允许工作副本内的相对路径：" + p);
        }
        String[] parts = p.split("[/\\\\]+");
        for (String part : parts) {
            if ("..".equals(part)) throw new IllegalArgumentException("路径不允许包含 ..：" + p);
        }
        File root = rootDir().getCanonicalFile();
        File target = new File(root, p).getCanonicalFile();
        String rp = root.getPath();
        String tp = target.getPath();
        if (!(tp.equals(rp) || tp.startsWith(rp + File.separator))) {
            throw new IllegalArgumentException("路径越界，只允许工作副本内路径：" + p);
        }
        if (!allowRoot && tp.equals(rp)) throw new IllegalArgumentException("路径不能是工作副本根目录");
        return target;
    }

    private String relPath(File f) throws Exception {
        File root = rootDir().getCanonicalFile();
        String rp = root.getPath();
        String fp = f.getCanonicalFile().getPath();
        if (fp.equals(rp)) return "";
        if (fp.startsWith(rp + File.separator)) return fp.substring(rp.length() + 1).replace('\\', '/');
        return f.getName();
    }

    private static boolean isBinary(byte[] head) {
        int n = Math.min(head.length, 8000);
        for (int i = 0; i < n; i++) {
            if (head[i] == 0) return true;
        }
        return false;
    }

    private static boolean isCrlfStyle(String s) {
        int crlf = 0, lf = 0;
        for (int i = 0; i < s.length(); i++) {
            if (s.charAt(i) == '\n') {
                if (i > 0 && s.charAt(i - 1) == '\r') crlf++;
                else lf++;
            }
        }
        return crlf > 0 && crlf >= lf;
    }

    private static String normalizeLf(String s) {
        return s == null ? "" : s.replace("\r\n", "\n").replace('\r', '\n');
    }

    private static String toCrlf(String s) {
        return s.replace("\r\n", "\n").replace("\n", "\r\n");
    }

    private static void writeBytes(File f, byte[] data) throws Exception {
        File parent = f.getParentFile();
        if (parent != null && !parent.exists()) parent.mkdirs();
        try (FileOutputStream fos = new FileOutputStream(f)) {
            fos.write(data);
            fos.flush();
        }
    }

    private static void copyStream(InputStream is, OutputStream os) throws Exception {
        byte[] buf = new byte[8192];
        int n;
        while ((n = is.read(buf)) > 0) os.write(buf, 0, n);
    }

    private static void deleteRecursive(File f) {
        if (f == null || !f.exists()) return;
        File[] kids = f.listFiles();
        if (kids != null) {
            for (File k : kids) deleteRecursive(k);
        }
        //noinspection ResultOfMethodCallIgnored
        f.delete();
    }

    private static String brief(String s) {
        if (s == null) return "";
        String t = s.replace('\n', ' ').trim();
        return t.length() > 160 ? t.substring(0, 160) + "…" : t;
    }

    private int countFiles(File dir) {
        if (dir == null || !dir.isDirectory()) return 0;
        int n = 0;
        File[] kids = dir.listFiles();
        if (kids == null) return 0;
        for (File k : kids) {
            if (k.isDirectory()) n += countFiles(k);
            else n++;
        }
        return n;
    }

    // ------------------------------------------------------------------
    // workspaceInfo
    // ------------------------------------------------------------------

    @PluginMethod
    public void workspaceInfo(PluginCall call) {
        bg(call, () -> {
            File root = rootDir().getCanonicalFile();
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("root", root.getAbsolutePath());
            ret.put("exists", root.exists() && root.isDirectory());
            ret.put("fileCount", root.exists() ? countFiles(root) : 0);
            ret.put("backupRoot", backupRootDir().getAbsolutePath());
            ret.put("shizukuReady", VdAgent.isShizukuReady());
            ret.put("accessibilityReady", PhoneAgentAccessibilityService.getInstance() != null);
            return ret;
        });
    }

    // ------------------------------------------------------------------
    // read_binary：把工作副本/项目根里的二进制文件（Office 文档等）以 base64 读回前端解析
    // ------------------------------------------------------------------

    @PluginMethod
    public void readBinary(PluginCall call) {
        final JSONObject data = call.getData();
        bg(call, () -> {
            String path = data.optString("path", "");
            File f = resolvePath(path, false);
            if (!f.exists()) return err("文件不存在：" + path);
            if (!f.isFile()) return err("不是文件：" + path);
            if (f.length() > READ_BINARY_MAX_BYTES) {
                return err("文件过大（" + (f.length() / 1048576) + "MB，上限 24MB）：" + path);
            }
            byte[] bytes;
            try {
                bytes = Files.readAllBytes(f.toPath());
            } catch (Exception e) {
                return err("读取失败：" + (e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage()));
            }
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("path", relPath(f));
            ret.put("bytes", bytes.length);
            ret.put("base64", Base64.encodeToString(bytes, Base64.NO_WRAP));
            return ret;
        });
    }

    // ------------------------------------------------------------------
    // read_file
    // ------------------------------------------------------------------

    @PluginMethod
    public void readFile(PluginCall call) {
        final JSONObject data = call.getData();
        bg(call, () -> {
            String path = data.optString("path", "");
            int start = Math.max(1, data.optInt("start", 1));
            int limit = data.optInt("limit", 400);
            if (limit <= 0) limit = 400;
            if (limit > 2000) limit = 2000;
            File f = resolvePath(path, false);
            if (!f.exists()) return err("文件不存在：" + path);
            if (!f.isFile()) return err("不是文件：" + path);
            if (f.length() > 8L * 1024 * 1024) return err("文件过大（>8MB），无法读取：" + path);
            byte[] bytes = Files.readAllBytes(f.toPath());
            if (isBinary(bytes)) return err("这是二进制文件，无法按文本读取：" + path);
            String content = new String(bytes, StandardCharsets.UTF_8);
            String[] rawLines = content.split("\n", -1);
            int total = rawLines.length;
            // 末尾换行会多切出一个空串，行数按真实行计算
            if (total > 0 && rawLines[total - 1].isEmpty() && content.endsWith("\n")) total--;
            StringBuilder sb = new StringBuilder();
            int bytesOut = 0;
            int end = start - 1;
            boolean truncated = false;
            boolean hasMore = false;
            for (int i = start - 1; i < total; i++) {
                if (i - (start - 1) >= limit) {
                    hasMore = true;
                    break;
                }
                String line = rawLines[i];
                if (line.endsWith("\r")) line = line.substring(0, line.length() - 1);
                String piece = (i + 1) + "\t" + line + "\n";
                int pieceBytes = piece.getBytes(StandardCharsets.UTF_8).length;
                if (bytesOut + pieceBytes > READ_MAX_BYTES) {
                    truncated = true;
                    break;
                }
                sb.append(piece);
                bytesOut += pieceBytes;
                end = i + 1;
            }
            if (truncated) sb.append("…（内容超过 200KB，已截断；可调大 start 继续读取）\n");
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("path", relPath(f));
            ret.put("start", start);
            ret.put("end", end);
            ret.put("totalLines", Math.max(total, 0));
            ret.put("hasMore", hasMore || truncated);
            ret.put("truncated", truncated);
            ret.put("text", sb.toString());
            return ret;
        });
    }

    /** 读取工作区内文本文件的原始内容（不截断行、不带行号），供 App 内预览 SVG/HTML 等产出物。 */
    @PluginMethod
    public void readWorkspaceText(final PluginCall call) {
        bg(call, () -> {
            File f = resolvePath(call.getString("path", ""), false);
            if (!f.isFile()) return err("文件不存在：" + relPath(f));
            if (f.length() > 4L * 1024 * 1024) return err("文件过大（>4MB），无法预览");
            byte[] bytes = Files.readAllBytes(f.toPath());
            if (isBinary(bytes)) return err("这是二进制文件，无法按文本预览：" + relPath(f));
            JSObject ret = ok();
            ret.put("path", relPath(f));
            ret.put("text", new String(bytes, StandardCharsets.UTF_8));
            ret.put("bytes", bytes.length);
            return ret;
        });
    }

    // ------------------------------------------------------------------
    // grep
    // ------------------------------------------------------------------

    private static String globToRegex(String glob) {
        StringBuilder sb = new StringBuilder("^");
        int i = 0;
        int n = glob.length();
        while (i < n) {
            char c = glob.charAt(i);
            if (c == '*') {
                if (i + 1 < n && glob.charAt(i + 1) == '*') {
                    if (i + 2 < n && glob.charAt(i + 2) == '/') {
                        sb.append("(?:.*/)?");
                        i += 3;
                    } else {
                        sb.append(".*");
                        i += 2;
                    }
                } else {
                    sb.append("[^/]*");
                    i++;
                }
            } else if (c == '?') {
                sb.append("[^/]");
                i++;
            } else if (c == '{') {
                int close = glob.indexOf('}', i);
                if (close > i) {
                    String[] alts = glob.substring(i + 1, close).split(",");
                    sb.append("(?:");
                    for (int k = 0; k < alts.length; k++) {
                        if (k > 0) sb.append("|");
                        sb.append(Pattern.quote(alts[k]));
                    }
                    sb.append(")");
                    i = close + 1;
                } else {
                    sb.append("\\{");
                    i++;
                }
            } else {
                sb.append(Pattern.quote(String.valueOf(c)));
                i++;
            }
        }
        sb.append("$");
        return sb.toString();
    }

    private void collectFiles(File dir, List<File> out, int depth) {
        if (dir == null || !dir.isDirectory() || depth > 20) return;
        File[] kids = dir.listFiles();
        if (kids == null) return;
        for (File k : kids) {
            String name = k.getName();
            if (k.isDirectory()) {
                boolean skip = false;
                for (String s : SKIP_DIRS) if (s.equals(name)) { skip = true; break; }
                if (!skip) collectFiles(k, out, depth + 1);
            } else if (k.isFile()) {
                out.add(k);
            }
        }
    }

    private static boolean isInside(File root, File f) throws Exception {
        String rp = root.getCanonicalFile().getPath();
        String fp = f.getCanonicalFile().getPath();
        return fp.equals(rp) || fp.startsWith(rp + File.separator);
    }

    @PluginMethod
    public void grep(PluginCall call) {
        final JSONObject data = call.getData();
        bg(call, () -> {
            String patternStr = data.optString("pattern", "");
            if (patternStr.isEmpty()) return err("pattern 不能为空");
            boolean ignoreCase = data.optBoolean("ignore_case", false);
            int maxResults = data.optInt("max_results", 80);
            if (maxResults <= 0) maxResults = 80;
            if (maxResults > 1000) maxResults = 1000;
            String glob = data.optString("glob", "");
            if (glob.trim().isEmpty()) glob = DEFAULT_GLOB;
            String pathArg = data.optString("path", "");

            Pattern pat;
            try {
                int flags = ignoreCase ? (Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE) : 0;
                pat = Pattern.compile(patternStr, flags);
            } catch (Exception e) {
                return err("正则表达式无效：" + e.getMessage());
            }
            Pattern globPat = Pattern.compile(globToRegex(glob.trim()));
            File root = rootDir().getCanonicalFile();
            if (!root.exists()) return err("工作副本不存在（" + root.getAbsolutePath() + "）");
            File target = resolvePath(pathArg, true);
            List<File> files = new ArrayList<>();
            if (target.isFile()) {
                files.add(target);
            } else if (target.isDirectory()) {
                collectFiles(target, files, 0);
            } else {
                return err("路径不存在：" + pathArg);
            }
            List<String> matches = new ArrayList<>();
            int scanned = 0;
            boolean truncated = false;
            outer:
            for (File f : files) {
                if (!isInside(root, f)) continue;
                String rel = relPath(f);
                if (!target.isFile() && !globPat.matcher(rel).matches()) continue;
                if (f.length() > GREP_MAX_FILE_BYTES) continue;
                byte[] bytes;
                try {
                    bytes = Files.readAllBytes(f.toPath());
                } catch (Exception e) {
                    continue;
                }
                if (isBinary(bytes)) continue;
                scanned++;
                String content = new String(bytes, StandardCharsets.UTF_8);
                String[] lines = content.split("\n", -1);
                for (int i = 0; i < lines.length; i++) {
                    String line = lines[i];
                    if (line.endsWith("\r")) line = line.substring(0, line.length() - 1);
                    if (pat.matcher(line).find()) {
                        String shown = line.length() > 400 ? line.substring(0, 400) + "…" : line;
                        matches.add(rel + ":" + (i + 1) + ": " + shown);
                        if (matches.size() >= maxResults) {
                            truncated = true;
                            break outer;
                        }
                    }
                }
            }
            String text = String.join("\n", matches);
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("count", matches.size());
            ret.put("truncated", truncated);
            ret.put("scannedFiles", scanned);
            ret.put("path", pathArg == null || pathArg.trim().isEmpty() ? "" : relPath(target));
            ret.put("glob", glob.trim());
            ret.put("text", text);
            ret.put("lines", new JSArray(matches));
            return ret;
        });
    }

    // ------------------------------------------------------------------
    // apply_patch
    // ------------------------------------------------------------------

    private static class EditSpec {
        String path;
        String oldText;
        String newText;
        boolean replaceAll;
    }

    private static void flushHunk(List<EditSpec> out, String path, StringBuilder oldBuf, StringBuilder newBuf) {
        if (path == null || oldBuf == null || newBuf == null) return;
        EditSpec e = new EditSpec();
        e.path = path;
        e.oldText = oldBuf.toString();
        e.newText = newBuf.toString();
        e.replaceAll = false;
        if (!e.oldText.isEmpty()) out.add(e);
    }

    /** 极简 unified diff 解析：每个 hunk 当作一个 old→new 替换，逐字校验。 */
    private static List<EditSpec> parseUnifiedPatch(String patch) {
        List<EditSpec> out = new ArrayList<>();
        String[] lines = patch.replace("\r\n", "\n").split("\n", -1);
        String curPath = null;
        StringBuilder oldBuf = null;
        StringBuilder newBuf = null;
        boolean inHunk = false;
        for (String line : lines) {
            if (line.startsWith("diff --git ") || line.startsWith("index ")) {
                if (inHunk) {
                    flushHunk(out, curPath, oldBuf, newBuf);
                    inHunk = false;
                }
                continue;
            }
            if (line.startsWith("--- ")) {
                if (inHunk) {
                    flushHunk(out, curPath, oldBuf, newBuf);
                    inHunk = false;
                }
                continue;
            }
            if (line.startsWith("+++ ")) {
                String p = line.substring(4).trim();
                int tab = p.indexOf('\t');
                if (tab >= 0) p = p.substring(0, tab).trim();
                if (p.startsWith("b/") || p.startsWith("a/")) p = p.substring(2);
                curPath = p;
                continue;
            }
            if (line.startsWith("@@")) {
                if (inHunk) flushHunk(out, curPath, oldBuf, newBuf);
                oldBuf = new StringBuilder();
                newBuf = new StringBuilder();
                inHunk = true;
                continue;
            }
            if (!inHunk) continue;
            if (line.startsWith("\\")) continue;
            char c = line.isEmpty() ? ' ' : line.charAt(0);
            String rest = line.isEmpty() ? "" : line.substring(1);
            if (c == ' ') {
                oldBuf.append(rest).append('\n');
                newBuf.append(rest).append('\n');
            } else if (c == '-') {
                oldBuf.append(rest).append('\n');
            } else if (c == '+') {
                newBuf.append(rest).append('\n');
            }
        }
        if (inHunk) flushHunk(out, curPath, oldBuf, newBuf);
        return out;
    }

    private static int countOccurrences(String text, String sub) {
        if (sub.isEmpty()) return 0;
        int count = 0;
        int idx = 0;
        while (true) {
            int found = text.indexOf(sub, idx);
            if (found < 0) break;
            count++;
            idx = found + sub.length();
        }
        return count;
    }

    @PluginMethod
    public void applyPatch(PluginCall call) {
        final JSONObject data = call.getData();
        bg(call, () -> {
            List<EditSpec> specs = new ArrayList<>();
            JSONArray edits = data.optJSONArray("edits");
            if (edits != null) {
                for (int i = 0; i < edits.length(); i++) {
                    JSONObject e = edits.optJSONObject(i);
                    if (e == null) return err("edits[" + i + "] 不是对象");
                    EditSpec spec = new EditSpec();
                    spec.path = e.optString("path", "");
                    if (spec.path.trim().isEmpty()) return err("edits[" + i + "] 缺少 path");
                    if (!e.has("old")) return err("edits[" + i + "] 缺少 old");
                    spec.oldText = e.optString("old", "");
                    spec.newText = e.has("new") ? e.optString("new", "") : "";
                    spec.replaceAll = e.optBoolean("replace_all", false);
                    specs.add(spec);
                }
            }
            String patch = data.optString("patch", "");
            if (specs.isEmpty() && !patch.trim().isEmpty()) {
                specs = parseUnifiedPatch(patch);
            }
            if (specs.isEmpty()) return err("没有可应用的修改（需要 edits 数组或 patch 文本）");

            File root = rootDir().getCanonicalFile();
            if (!root.exists()) return err("工作副本不存在（" + root.getAbsolutePath() + "）");

            // 第一阶段：全部在内存里校验并试算，任何一条失败则整批不落盘
            Map<String, File> files = new LinkedHashMap<>();
            Map<String, byte[]> originals = new LinkedHashMap<>();
            Map<String, String> working = new LinkedHashMap<>();
            Map<String, Boolean> crlfStyle = new LinkedHashMap<>();
            Map<String, Integer> counts = new LinkedHashMap<>();
            for (int i = 0; i < specs.size(); i++) {
                EditSpec spec = specs.get(i);
                File f = resolvePath(spec.path, false);
                if (!f.exists()) return err("第 " + (i + 1) + " 条修改失败：文件不存在：" + spec.path);
                if (!f.isFile()) return err("第 " + (i + 1) + " 条修改失败：不是文件：" + spec.path);
                String key = f.getCanonicalPath();
                if (!working.containsKey(key)) {
                    byte[] bytes = Files.readAllBytes(f.toPath());
                    if (isBinary(bytes)) return err("第 " + (i + 1) + " 条修改失败：二进制文件不支持：" + spec.path);
                    String raw = new String(bytes, StandardCharsets.UTF_8);
                    files.put(key, f);
                    originals.put(key, bytes);
                    working.put(key, normalizeLf(raw));
                    crlfStyle.put(key, isCrlfStyle(raw));
                    counts.put(key, 0);
                }
                String cur = working.get(key);
                String oldN = normalizeLf(spec.oldText);
                String newN = normalizeLf(spec.newText);
                if (oldN.isEmpty()) return err("第 " + (i + 1) + " 条修改失败：old 不能为空");
                int occ = countOccurrences(cur, oldN);
                if (occ == 0) return err("第 " + (i + 1) + " 条修改失败：未找到与 old 逐字一致的原文（文件 " + relPath(f) + "）");
                if (spec.replaceAll) {
                    working.put(key, cur.replace(oldN, newN));
                    counts.put(key, counts.get(key) + occ);
                } else {
                    if (occ > 1) return err("第 " + (i + 1) + " 条修改失败：old 在文件中出现 " + occ + " 次，不唯一（文件 " + relPath(f) + "，可设 replace_all 或补充上下文）");
                    int idx = cur.indexOf(oldN);
                    working.put(key, cur.substring(0, idx) + newN + cur.substring(idx + oldN.length()));
                    counts.put(key, counts.get(key) + 1);
                }
            }

            // 第二阶段：先备份原文件，再落盘
            String ts = new SimpleDateFormat("yyyyMMdd-HHmmss-SSS", Locale.US).format(new Date());
            File backupDir = new File(backupRootDir(), ts);
            List<String> backupList = new ArrayList<>();
            for (Map.Entry<String, File> en : files.entrySet()) {
                File f = en.getValue();
                File bk = new File(backupDir, relPath(f));
                writeBytes(bk, originals.get(en.getKey()));
                backupList.add(relPath(f));
            }
            List<String> written = new ArrayList<>();
            try {
                for (Map.Entry<String, File> en : files.entrySet()) {
                    File f = en.getValue();
                    String key = en.getKey();
                    String next = working.get(key);
                    if (crlfStyle.getOrDefault(key, false)) next = toCrlf(next);
                    writeBytes(f, next.getBytes(StandardCharsets.UTF_8));
                    written.add(key);
                }
            } catch (Exception e) {
                // 尽力回滚已写入的文件
                for (String key : written) {
                    try {
                        File f = files.get(key);
                        if (f != null) writeBytes(f, originals.get(key));
                    } catch (Throwable ignored) {
                    }
                }
                return err("写入失败，已尝试回滚：" + (e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage()));
            }
            JSArray fileArr = new JSArray();
            int totalChanges = 0;
            for (Map.Entry<String, File> en : files.entrySet()) {
                File f = en.getValue();
                int c = counts.get(en.getKey());
                totalChanges += c;
                JSONObject item = new JSONObject();
                item.put("path", relPath(f));
                item.put("changes", c);
                item.put("crlf", crlfStyle.getOrDefault(en.getKey(), false));
                fileArr.put(item);
            }
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("files", fileArr);
            ret.put("totalChanges", totalChanges);
            ret.put("backupDir", "dev_backups/" + ts);
            ret.put("backedUp", new JSArray(backupList));
            return ret;
        });
    }

    // ------------------------------------------------------------------
    // write_file（新建 / 显式覆盖，仅工作副本内）
    // ------------------------------------------------------------------

    @PluginMethod
    public void writeFile(PluginCall call) {
        final JSONObject data = call.getData();
        bg(call, () -> {
            String path = data.optString("path", "").trim();
            if (path.isEmpty()) return err("缺少 path");
            if (!data.has("content") || data.isNull("content")) return err("缺少 content");
            String content = data.optString("content", "");
            boolean overwrite = data.optBoolean("overwrite", false);
            if (content.indexOf('\0') >= 0) return err("content 含 NUL 字符，不支持二进制内容");
            byte[] bytes = content.getBytes(StandardCharsets.UTF_8);
            if (bytes.length > READ_MAX_BYTES) return err("内容过大（" + bytes.length + " 字节），单文件上限 " + READ_MAX_BYTES + " 字节");

            File f = resolvePath(path, false);
            if (f.exists() && f.isDirectory()) return err("目标是目录，不能当文件写入：" + path);
            if (f.exists() && !overwrite) {
                return err("文件已存在：" + path + "（修改已有文件请做精确替换；或显式传 overwrite:true 覆盖，覆盖前会自动备份）");
            }
            boolean existed = f.exists();
            String backupRel = "";
            if (existed) {
                try {
                    byte[] old = Files.readAllBytes(f.toPath());
                    String ts = new SimpleDateFormat("yyyyMMdd-HHmmss-SSS", Locale.US).format(new Date());
                    File bk = new File(new File(backupRootDir(), ts), relPath(f));
                    writeBytes(bk, old);
                    backupRel = "dev_backups/" + ts + "/" + relPath(f);
                } catch (Exception e) {
                    return err("备份原文件失败，未写入：" + (e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage()));
                }
            }
            writeBytes(f, bytes);
            int lines = content.isEmpty() ? 0 : content.split("\n", -1).length - (content.endsWith("\n") ? 1 : 0);
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("path", relPath(f));
            ret.put("bytes", bytes.length);
            ret.put("lines", lines);
            ret.put("created", !existed);
            ret.put("overwritten", existed);
            if (existed) ret.put("backup", backupRel);
            return ret;
        });
    }

    /** Write generated documents inside the explicitly selected and registered project root. */
    @PluginMethod
    public void saveProjectDeliverable(PluginCall call) {
        final JSONObject data = call.getData();
        if (data == null || data.optString("root", "").trim().isEmpty()) {
            call.resolve(err("缺少已选择的项目文件夹"));
            return;
        }
        bg(call, () -> {
            String path = data.optString("path", data.optString("filename", "")).trim();
            String content = data.optString("content", "");
            String ext = data.optString("docType", "").trim().toLowerCase(Locale.ROOT);
            String xlsxStyle = data.optString("xlsxStyle", "");
            boolean overwrite = data.optBoolean("overwrite", false);
            boolean openAfter = data.optBoolean("openAfter", false);
            boolean shareAfter = data.optBoolean("shareAfter", false);
            if (path.isEmpty()) return err("缺少文件名");
            if (content.trim().isEmpty()) return err("文件内容不能为空");
            if (content.getBytes(StandardCharsets.UTF_8).length > 16L * 1024 * 1024) return err("文件内容过大（上限 16MB）");

            File target = resolvePath(path, false);
            String fileName = target.getName();
            int dot = fileName.lastIndexOf('.');
            String fileExt = dot > 0 && dot < fileName.length() - 1 ? fileName.substring(dot + 1).toLowerCase(Locale.ROOT) : "";
            if (ext.isEmpty()) ext = fileExt;
            if ("markdown".equals(ext)) ext = "md";
            if ("word".equals(ext)) ext = "docx";
            if ("excel".equals(ext)) ext = "xlsx";
            if ("htm".equals(ext)) ext = "html";
            if (!ext.matches("html|svg|md|txt|csv|json|pdf|docx|xlsx")) return err("不支持的文件格式：" + ext);
            if (!fileExt.isEmpty() && !fileExt.equals(ext)) return err("文件名扩展名与所选格式不一致");
            if (fileExt.isEmpty()) target = new File(target.getParentFile(), fileName + "." + ext).getCanonicalFile();
            if (target.exists() && target.isDirectory()) return err("目标是文件夹，不能写入文件：" + path);
            if (target.exists() && !overwrite) return err("项目里已存在同名文件：" + relPath(target) + "（请换一个文件名）");

            String title = target.getName();
            int finalDot = title.lastIndexOf('.');
            String stem = finalDot > 0 ? title.substring(0, finalDot) : title;
            File generated = SimpleDocWriter.buildDocument(getContext(), ext, stem, content,
                    "project-export-" + java.util.UUID.randomUUID().toString().replace("-", ""),
                    "xlsx".equals(ext) ? xlsxStyle : "");
            boolean existed = target.exists();
            if (existed) {
                String ts = new SimpleDateFormat("yyyyMMdd-HHmmss-SSS", Locale.US).format(new Date());
                File backup = new File(new File(backupRootDir(), ts), relPath(target));
                writeBytes(backup, Files.readAllBytes(target.toPath()));
            }
            byte[] bytes = Files.readAllBytes(generated.toPath());
            writeBytes(target, bytes);
            generated.delete();
            try {
                Uri savedUri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", target);
                RecentFilesStore.record(getContext(), target.getName(), SimpleDocWriter.mimeFor(target.getName()), savedUri.toString());
            } catch (Throwable ignored) {}

            boolean chooserStarted = false;
            if (openAfter || shareAfter) {
                Activity activity = getActivity();
                if (activity != null) {
                    CountDownLatch done = new CountDownLatch(1);
                    AtomicReference<Boolean> started = new AtomicReference<>(false);
                    final File saved = target;
                    final boolean doShare = shareAfter;
                    activity.runOnUiThread(() -> {
                        try { started.set(SimpleDocWriter.showChooser(getContext(), null, saved, SimpleDocWriter.mimeFor(saved.getName()), doShare)); }
                        finally { done.countDown(); }
                    });
                    if (done.await(5, TimeUnit.SECONDS)) chooserStarted = Boolean.TRUE.equals(started.get());
                }
            }
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("savedToProject", true);
            ret.put("path", relPath(target));
            ret.put("filename", target.getName());
            ret.put("bytes", bytes.length);
            ret.put("chooserStarted", chooserStarted);
            return ret;
        });
    }

    /**
     * 打开/分享当前工作区（工作副本或项目文件夹）里的产出文件，例如 write_file 生成的 index.html。
     * 只允许工作区内的相对路径；打开前不复制文件，直接通过 FileProvider 授权给目标应用。
     */
    @PluginMethod
    public void openWorkspaceFile(final PluginCall call) {
        final boolean share = Boolean.TRUE.equals(call.getBoolean("share", false));
        bg(call, () -> {
            File target = resolvePath(call.getString("path", ""), false);
            if (!target.isFile()) return err("文件不存在：" + relPath(target));
            if (target.length() > 64L * 1024 * 1024) return err("文件过大，无法打开");
            final String mime = SimpleDocWriter.mimeFor(target.getName());
            boolean started = false;
            Activity activity = getActivity();
            if (activity != null) {
                CountDownLatch done = new CountDownLatch(1);
                AtomicReference<Boolean> began = new AtomicReference<>(false);
                final File saved = target;
                activity.runOnUiThread(() -> {
                    try {
                        began.set(SimpleDocWriter.showChooser(getContext().getApplicationContext(), null, saved, mime, share));
                    } catch (Throwable ignored) {
                    } finally {
                        done.countDown();
                    }
                });
                try { done.await(5, TimeUnit.SECONDS); } catch (Throwable ignored) {}
                started = Boolean.TRUE.equals(began.get());
            }
            if (!started) return err(share ? "没有可用的应用来分享这个文件" : "没有可用的应用来打开这个文件");
            JSObject ret = ok();
            ret.put("chooserStarted", true);
            return ret;
        });
    }

    // ------------------------------------------------------------------
    // 进程 / Shizuku 执行辅助
    // ------------------------------------------------------------------

    private static String runProcess(String[] cmd, long timeoutMs) throws Exception {
        ProcessBuilder pb = new ProcessBuilder(cmd);
        pb.redirectErrorStream(true);
        Process p = pb.start();
        final ByteArrayOutputStream out = new ByteArrayOutputStream();
        Thread reader = new Thread(() -> {
            try (InputStream is = p.getInputStream()) {
                byte[] buf = new byte[8192];
                int n;
                while ((n = is.read(buf)) > 0) out.write(buf, 0, n);
            } catch (Throwable ignored) {
            }
        }, "devtools-proc");
        reader.start();
        boolean done = p.waitFor(timeoutMs, TimeUnit.MILLISECONDS);
        if (!done) {
            try { p.destroy(); } catch (Throwable ignored) {}
            try { reader.join(300); } catch (Throwable ignored) {}
            return null;
        }
        reader.join(1000);
        return out.toString("UTF-8");
    }

    private static String execWithTimeout(final IVdService svc, final String cmd, long timeoutMs) {
        Future<String> fut = IO.submit(() -> svc.exec(cmd));
        try {
            return fut.get(timeoutMs, TimeUnit.MILLISECONDS);
        } catch (TimeoutException e) {
            fut.cancel(true);
            return "ERR timeout";
        } catch (Throwable t) {
            fut.cancel(true);
            return "ERR " + (t.getMessage() == null ? t.getClass().getSimpleName() : t.getMessage());
        }
    }

    private static String stripExitPrefix(String out) {
        if (out == null) return "";
        if (out.startsWith("exit=")) {
            int nl = out.indexOf('\n');
            if (nl < 0) return "";
            return out.substring(nl + 1);
        }
        return out;
    }

    private static String stripStderrBlock(String s) {
        if (s == null) return "";
        int idx = s.indexOf("\n[stderr]");
        return idx >= 0 ? s.substring(0, idx) : s;
    }

    // ------------------------------------------------------------------
    // logcat
    // ------------------------------------------------------------------

    private static int minPriority(String level) {
        if (level == null) return -1;
        String l = level.trim().toUpperCase(Locale.ROOT);
        if (l.isEmpty()) return -1;
        switch (l) {
            case "V": case "VERBOSE": return 0;
            case "D": case "DEBUG": return 1;
            case "I": case "INFO": return 2;
            case "W": case "WARN": case "WARNING": return 3;
            case "E": case "ERROR": return 4;
            case "F": case "FATAL": return 5;
            case "A": case "ASSERT": return 6;
            default: return -1;
        }
    }

    private static int linePriority(String line) {
        // 01-01 12:00:00.000  1234  1234 D Tag: msg
        Matcher m = Pattern.compile("^\\d{2}-\\d{2}\\s+\\d{2}:\\d{2}:\\d{2}\\.\\d+\\s+\\d+\\s+\\d+\\s+([VDIWEFA])\\s").matcher(line);
        if (!m.find()) return -1;
        switch (m.group(1)) {
            case "V": return 0;
            case "D": return 1;
            case "I": return 2;
            case "W": return 3;
            case "E": return 4;
            case "F": return 5;
            default: return 6;
        }
    }

    private static final String[] LOGCAT_NOISE_TAGS = {
            "View", "VRI[", "BLASTBufferQueue", "OpenGLRenderer", "EGL_emulation", "libEGL",
            "VideoCapabilities", "SurfaceUtils", "BufferQueueConsumer", "GraphicBufferSource",
            "BpBinder", "IPCThreadState", "Choreographer", "InputDispatcher", "WindowManager",
            "Resources", "PackageManager", "DecorView", "InsetsController", "InputMethodManager",
            "HardwareRenderer", "RenderThread", "hwui", "FrameEvents", "Chatty",
            "InsetsSourceConsumer", "SensorManager", "NotificationManager", "ProfileInstaller",
            "CapacitorCookies", "ProfileInstallerInitializer", "ActivityThread", "ActivityManager",
            "LoadedApk", "AppCompatDelegate", "EdgeToEdge", "WindowInsets", "DisplayManager",
            "SystemUiVisibility", "BLASTBufferQueue_Java", "RenderInspector", "InputTransport",
            "AccessibilityManager", "ViewRootImpl", "WebViewFactory", "WebView", "chromium",
            "LazyClosure"
    };

    /** 从 logcat 行里取 TAG（形如 "12-31 01:02:03.456  1234  1234 I Tag: msg" 的 Tag）；取不到返回空串。 */
    private static String logTagOf(String line) {
        java.util.regex.Matcher m = java.util.regex.Pattern
                .compile("^\\d{2}-\\d{2}\\s+\\d{2}:\\d{2}:\\d{2}\\.\\d+\\s+\\d+\\s+\\d+\\s+[VDIWEFA]\\s+([^:]+):").matcher(line);
        return m.find() ? m.group(1).trim() : "";
    }

    private static boolean isNoiseLine(String line) {
        if (line.contains("Capacitor/Console")) return true;
        // WebView 每帧刷的 setRequestedFrameRate / mWNT / onFrameDraw 等
        if (line.contains("setRequestedFrameRate")) return true;
        if (line.contains("Capacitor/Plugin") || line.contains("Capacitor: callback")) return true;
        String tag = logTagOf(line);
        if (!tag.isEmpty()) {
            for (String noise : LOGCAT_NOISE_TAGS) {
                if (tag.equals(noise) || tag.startsWith(noise)) return true;
            }
        }
        return false;
    }

    private static String filterLogLines(String raw, int minPrio, int maxLines) {
        if (raw == null) return "";
        String[] lines = raw.replace("\r\n", "\n").split("\n");
        List<String> kept = new ArrayList<>();
        for (String line : lines) {
            if (line.trim().isEmpty()) continue;
            if (isNoiseLine(line)) continue;
            if (minPrio >= 0) {
                int p = linePriority(line);
                if (p >= 0 && p < minPrio) continue;
            }
            kept.add(line);
        }
        int from = Math.max(0, kept.size() - maxLines);
        StringBuilder sb = new StringBuilder();
        for (int i = from; i < kept.size(); i++) {
            if (i > from) sb.append('\n');
            sb.append(kept.get(i));
        }
        return sb.toString();
    }

    @PluginMethod
    public void logcat(PluginCall call) {
        final JSONObject data = call.getData();
        bg(call, () -> {
            long t0 = System.currentTimeMillis();
            String source = data.optString("source", "app");
            if (!"system".equals(source)) source = "app";
            String level = data.optString("level", "");
            int minPrio = minPriority(level);
            int want = data.optInt("lines", "system".equals(source) ? 100 : 200);
            int cap = "system".equals(source) ? LOGCAT_SYSTEM_MAX_LINES : LOGCAT_APP_MAX_LINES;
            if (want <= 0) want = cap;
            if (want > cap) want = cap;

            String raw;
            if ("system".equals(source)) {
                if (!VdAgent.isShizukuReady()) return err("Shizuku 未就绪或未授权，无法读取系统日志（可改用 source=app 读取本应用日志）");
                IVdService svc = VdAgent.obtainService();
                if (svc == null) return err("Shizuku 服务未连接，无法读取系统日志");
                String out = execWithTimeout(svc, "logcat -d -t " + want, 5000);
                if (out == null || out.startsWith("ERR")) return err("读取系统日志失败：" + brief(out));
                if (!out.startsWith("exit=0")) return err("读取系统日志失败：" + brief(out));
                raw = stripStderrBlock(stripExitPrefix(out));
            } else {
                // 多读一些再过滤（过滤会去掉 Console 刷屏），最后只保留 want 行
                // 原始行放大抓取（帧率类噪音很多，过滤后要保证仍有足够有效行）
                int fetch = Math.min(4000, Math.max(want * 8, want + 300));
                String[] cmd = {"logcat", "-d", "-t", String.valueOf(fetch), "--pid=" + android.os.Process.myPid()};
                String out = runProcess(cmd, 5000);
                if (out == null) return err("读取日志超时（5s）");
                raw = out;
            }
            String text = filterLogLines(raw, minPrio, want);
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("source", source);
            ret.put("lineCount", text.isEmpty() ? 0 : text.split("\n").length);
            ret.put("elapsedMs", System.currentTimeMillis() - t0);
            ret.put("text", text);
            return ret;
        });
    }

    // ------------------------------------------------------------------
    // screencap
    // ------------------------------------------------------------------

    private Bitmap takeViaAccessibility() throws Exception {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return null;
        PhoneAgentAccessibilityService svc = PhoneAgentAccessibilityService.getInstance();
        if (svc == null) return null;
        final CountDownLatch latch = new CountDownLatch(1);
        final AtomicReference<Bitmap> ref = new AtomicReference<>(null);
        try {
            svc.takeScreenshot(Display.DEFAULT_DISPLAY, svc.getMainExecutor(), new AccessibilityService.TakeScreenshotCallback() {
                @Override
                public void onSuccess(AccessibilityService.ScreenshotResult result) {
                    Bitmap hw = null;
                    try {
                        hw = Bitmap.wrapHardwareBuffer(result.getHardwareBuffer(), result.getColorSpace());
                        if (hw != null) ref.set(hw.copy(Bitmap.Config.ARGB_8888, false));
                    } catch (Throwable ignored) {
                    } finally {
                        try { result.getHardwareBuffer().close(); } catch (Throwable ignored) {}
                        try { if (hw != null) hw.recycle(); } catch (Throwable ignored) {}
                        latch.countDown();
                    }
                }

                @Override
                public void onFailure(int errorCode) {
                    latch.countDown();
                }
            });
            latch.await(3000, TimeUnit.MILLISECONDS);
        } catch (Throwable ignored) {
        }
        return ref.get();
    }

    @PluginMethod
    public void screencap(PluginCall call) {
        final JSONObject data = call.getData();
        bg(call, () -> {
            String saveTo = data.optString("save_to", "").trim();
            File target;
            if (saveTo.isEmpty()) {
                String name = "shot-" + System.currentTimeMillis() + ".png";
                target = new File(new File(rootDir(), SHOT_DIR), name);
                // 确保 .screenshots 在 root 内（不做 resolvePath 的 ".." 检查之外的额外限制）
                target = target.getCanonicalFile();
                File root = rootDir().getCanonicalFile();
                if (!target.getPath().startsWith(root.getPath() + File.separator)) return err("截图路径越界");
            } else {
                if (!saveTo.toLowerCase(Locale.ROOT).endsWith(".png")) saveTo = saveTo + ".png";
                target = resolvePath(saveTo, false);
            }
            File parent = target.getParentFile();
            if (parent != null && !parent.exists()) parent.mkdirs();

            Bitmap bmp = null;
            String method = "";
            try {
                bmp = takeViaAccessibility();
                if (bmp != null) method = "accessibility";
            } catch (Throwable ignored) {
                bmp = null;
            }
            if (bmp != null) {
                try {
                    try (FileOutputStream fos = new FileOutputStream(target)) {
                        if (!bmp.compress(Bitmap.CompressFormat.PNG, 100, fos)) {
                            return err("截图保存失败（PNG 编码失败）");
                        }
                        fos.flush();
                    }
                    int w = bmp.getWidth();
                    int h = bmp.getHeight();
                    JSObject ret = new JSObject();
                    ret.put("ok", true);
                    ret.put("path", relPath(target));
                    ret.put("width", w);
                    ret.put("height", h);
                    ret.put("bytes", target.length());
                    ret.put("method", method);
                    return ret;
                } finally {
                    try { bmp.recycle(); } catch (Throwable ignored) {}
                }
            }

            // 无障碍不可用：走 Shizuku screencap -p。
            // 截图像素太大不能经 binder 传 base64（>1MB 会 DeadObjectException）：
            // 让 shell 直接把 PNG 写到 App 外部私有目录（Android/data/<pkg>/files/），App 再读回来。
            if (!VdAgent.isShizukuReady()) return err("无障碍服务未开启且 Shizuku 未就绪，无法截屏");
            IVdService svc = VdAgent.obtainService();
            if (svc == null) return err("Shizuku 服务未连接，无法截屏");
            File ext = getContext().getExternalFilesDir(null);
            if (ext == null || (!ext.exists() && !ext.mkdirs())) return err("截屏失败：应用外部私有目录不可用");
            File tmpPng = new File(ext, "dt_shot_" + System.currentTimeMillis() + ".png");
            //noinspection ResultOfMethodCallIgnored
            tmpPng.delete();
            String out = execWithTimeout(svc, "screencap -p '" + tmpPng.getAbsolutePath() + "'", 8000);
            if (out == null || !out.startsWith("exit=0")) {
                //noinspection ResultOfMethodCallIgnored
                tmpPng.delete();
                return err("截屏失败：" + brief(out));
            }
            if (!tmpPng.exists() || tmpPng.length() < 8) {
                //noinspection ResultOfMethodCallIgnored
                tmpPng.delete();
                return err("截屏失败：screencap 未生成文件");
            }
            byte[] png = Files.readAllBytes(tmpPng.toPath());
            //noinspection ResultOfMethodCallIgnored
            tmpPng.delete();
            if ((png[0] & 0xFF) != 0x89 || png[1] != 0x50 || png[2] != 0x4E || png[3] != 0x47) {
                return err("截屏失败：生成内容不是有效 PNG");
            }
            writeBytes(target, png);
            BitmapFactory.Options opts = new BitmapFactory.Options();
            opts.inJustDecodeBounds = true;
            BitmapFactory.decodeByteArray(png, 0, png.length, opts);
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("path", relPath(target));
            ret.put("width", opts.outWidth > 0 ? opts.outWidth : 0);
            ret.put("height", opts.outHeight > 0 ? opts.outHeight : 0);
            ret.put("bytes", png.length);
            ret.put("method", "shizuku");
            return ret;
        });
    }

    // ------------------------------------------------------------------
    // run_adb（Shizuku 只读白名单）
    // ------------------------------------------------------------------

    private static final String[][] SHELL_BLACKLIST = {
            {"\\b(?:pm|cmd\\s+package)\\s+(?:install|uninstall|disable|enable|clear|grant|revoke|hide|unhide|default-state|set-installer|abandon)\\b",
                    "禁止安装/卸载/停用/授权类命令（pm install/uninstall/disable/clear/grant…）"},
            {"\\b(?:am|cmd\\s+activity)\\b", "禁止使用 am 启动/停止应用"},
            {"\\bforce[-_]stop\\b", "禁止 force-stop 停止应用"},
            {"\\b(?:reboot|shutdown|poweroff|halt)\\b", "禁止重启/关机类命令"},
            {"\\b(?:rm|rmdir|mv|chmod|chown|dd|mkfs|mount|umount|kill|killall|pkill|svc|setprop)\\b",
                    "禁止删除/移动/改权限/杀进程/系统服务变更类命令"},
            {"\\bsettings\\s+(?:put|delete|reset)\\b", "禁止修改系统设置（settings put/delete/reset）"},
            {"\\bwm\\s+(?:size|density)\\s*[^\\s|]", "禁止修改 wm size/density（只允许读取）"},
            {"com\\.framegif\\.studio.*\\b(?:stop|kill|disable|clear|uninstall|install|force|reboot|svc)\\b",
                    "禁止对 com.framegif.studio 执行停机/卸载类命令"},
            {"\\b(?:stop|kill|disable|clear|uninstall|install|force|reboot|svc)\\b.*com\\.framegif\\.studio",
                    "禁止对 com.framegif.studio 执行停机/卸载类命令"}
    };

    private static final Pattern[] SHELL_BLACKLIST_PATTERNS = buildBlacklistPatterns();

    private static Pattern[] buildBlacklistPatterns() {
        Pattern[] arr = new Pattern[SHELL_BLACKLIST.length];
        for (int i = 0; i < SHELL_BLACKLIST.length; i++) {
            arr[i] = Pattern.compile(SHELL_BLACKLIST[i][0], Pattern.CASE_INSENSITIVE | Pattern.DOTALL);
        }
        return arr;
    }

    private static String shellRejectReason(String raw) {
        String s = raw.trim();
        if (s.isEmpty()) return "命令为空";
        if (s.length() > 2000) return "命令过长（最多 2000 字符）";
        if (s.contains("\n") || s.contains("\r")) return "命令不允许包含换行";
        if (s.contains(";") || s.contains("&&") || s.contains("||") || s.contains("&")
                || s.contains(">") || s.contains("<") || s.contains("`") || s.contains("$(")) {
            return "不允许组合命令、重定向或子命令，仅支持单条只读诊断命令（可用单个管道接 head/tail/grep/wc）";
        }
        for (int i = 0; i < SHELL_BLACKLIST_PATTERNS.length; i++) {
            if (SHELL_BLACKLIST_PATTERNS[i].matcher(s).find()) return "命令命中黑名单：" + SHELL_BLACKLIST[i][1];
        }
        String[] segs = s.split("\\|", -1);
        if (segs.length == 0) return "命令为空";
        for (int i = 0; i < segs.length; i++) {
            String seg = segs[i].trim();
            if (seg.isEmpty()) return "命令格式错误：管道两侧不能为空";
            if (i == 0) {
                if (!isWhitelistedFirstSegment(seg)) {
                    return "命令不在只读诊断白名单内（允许：dumpsys、pidof、ps、getprop、logcat、uiautomator dump、wm size、wm density、settings get、cmd package resolve-activity、pm path、input tap/swipe/text/keyevent）";
                }
            } else {
                // 管道后续段只允许只读筛选器，且不允许带路径（防止读任意文件）
                if (!seg.matches("^(?:head|tail|wc|grep)(?:\\s+.*)?$")) {
                    return "管道后续只允许 head/tail/wc/grep 只读筛选器：" + seg;
                }
                if (seg.contains("/") || seg.contains("\\")) return "管道筛选器不允许带文件路径：" + seg;
            }
        }
        return null;
    }

    private static boolean isWhitelistedFirstSegment(String seg) {
        String c = seg.trim();
        if (c.matches("^dumpsys(?:\\s+.*)?$")) return true;
        if (c.matches("^pidof(?:\\s+.*)?$")) return true;
        if (c.matches("^ps(?:\\s+.*)?$")) return true;
        if (c.matches("^getprop(?:\\s+.*)?$")) return true;
        if (c.matches("^logcat(?:\\s+.*)?$")) return true;
        if (c.matches("^uiautomator\\s+dump(?:\\s+.*)?$")) return true;
        if (c.matches("^wm\\s+size$")) return true;
        if (c.matches("^wm\\s+density$")) return true;
        if (c.matches("^settings\\s+get(?:\\s+.*)?$")) return true;
        if (c.matches("^cmd\\s+package\\s+resolve-activity(?:\\s+.*)?$")) return true;
        if (c.matches("^pm\\s+path(?:\\s+.*)?$")) return true;
        if (c.matches("^input\\s+(?:tap|swipe|text|keyevent)(?:\\s+.*)?$")) return true;
        return false;
    }

    @PluginMethod
    public void runShell(PluginCall call) {
        final JSONObject data = call.getData();
        bg(call, () -> {
            String cmd = data.optString("command", "").trim();
            int timeoutMs = data.optInt("timeout_ms", SHELL_TIMEOUT_DEFAULT_MS);
            if (timeoutMs < 1000) timeoutMs = 1000;
            if (timeoutMs > 20000) timeoutMs = 20000;
            String reason = shellRejectReason(cmd);
            if (reason != null) {
                JSObject ret = err(reason);
                ret.put("rejected", true);
                ret.put("command", cmd);
                return ret;
            }
            if (!VdAgent.isShizukuReady()) {
                return err("Shizuku 未就绪或未授权，无法执行诊断命令（请先在「设置 → 系统与授权管理」授权 Shizuku）");
            }
            IVdService svc = VdAgent.obtainService();
            if (svc == null) return err("Shizuku 服务未连接，无法执行诊断命令");
            long t0 = System.currentTimeMillis();
            String out = execWithTimeout(svc, cmd, timeoutMs);
            if (out == null || "ERR timeout".equals(out)) {
                return err("命令执行超时（" + timeoutMs + "ms）");
            }
            if (out.startsWith("ERR ")) return err("命令执行失败：" + brief(out));
            int exitCode = -1;
            if (out.startsWith("exit=")) {
                int nl = out.indexOf('\n');
                String head = nl < 0 ? out.substring(5) : out.substring(5, nl);
                try { exitCode = Integer.parseInt(head.trim()); } catch (Throwable ignored) {}
                out = nl < 0 ? "" : out.substring(nl + 1);
            }
            out = stripStderrBlock(out);
            boolean truncated = false;
            if (out.length() > SHELL_OUTPUT_MAX_CHARS) {
                out = out.substring(0, SHELL_OUTPUT_MAX_CHARS);
                truncated = true;
            }
            JSObject ret = new JSObject();
            ret.put("ok", exitCode == 0);
            ret.put("exitCode", exitCode);
            ret.put("output", out);
            ret.put("truncated", truncated);
            ret.put("elapsedMs", System.currentTimeMillis() - t0);
            ret.put("command", cmd);
            if (exitCode != 0) ret.put("error", "命令返回非 0 退出码（" + exitCode + "）");
            return ret;
        });
    }

    // ------------------------------------------------------------------
    // importWorkspace / exportWorkspace
    // ------------------------------------------------------------------

    private String shizukuCopyInto(final String src, final File dst, long timeoutMs) {
        try {
            if (!VdAgent.isShizukuReady()) return "Shizuku 未就绪";
            IVdService svc = VdAgent.obtainService();
            if (svc == null) return "Shizuku 服务未连接";
            String out = execWithTimeout(svc, "cp '" + src + "' '" + dst.getAbsolutePath() + "'", timeoutMs);
            if (out == null) return "Shizuku 执行超时";
            if (!out.startsWith("exit=0")) return brief(out);
            return null;
        } catch (Throwable t) {
            return t.getMessage() == null ? t.getClass().getSimpleName() : t.getMessage();
        }
    }

    /**
     * 兜底：App 读不到外部私有目录里的拷入文件时（例如目录曾被其他 uid 创建），
     * 让 Shizuku 以 shell 身份把 /sdcard/Download/dev_workspace.zip 分块 base64 传回，
     * 写入 App 自己的 cacheDir。chunk 终止条件按原始块长度判断，避免换行导致提前截断。
     */
    private String fetchZipViaChunks(File dst) {
        try {
            IVdService svc = VdAgent.obtainService();
            if (svc == null) return "Shizuku 服务未连接";
            final int CHUNK = 180000;
            StringBuilder b64 = new StringBuilder();
            int offset = 1;
            while (true) {
                String out = execWithTimeout(svc, "base64 '" + IMPORT_ZIP_PATH + "' | tail -c +" + offset + " | head -c " + CHUNK, 15000);
                if (out == null || out.startsWith("ERR")) return "分块读取超时或失败：" + brief(out);
                if (!out.startsWith("exit=0")) return "分块读取失败：" + brief(out);
                String rawBody = stripStderrBlock(stripExitPrefix(out));
                b64.append(rawBody.replaceAll("\\s+", ""));
                if (rawBody.length() < CHUNK) break;
                offset += CHUNK;
            }
            if (b64.length() == 0) return "zip 为空或不存在";
            byte[] data = Base64.decode(b64.toString(), Base64.DEFAULT);
            if (data.length == 0) return "zip 解码为空";
            writeBytes(dst, data);
            return null;
        } catch (Throwable t) {
            return t.getMessage() == null ? t.getClass().getSimpleName() : t.getMessage();
        }
    }

    @PluginMethod
    public void importWorkspace(PluginCall call) {
        bg(call, () -> {
            File root = rootDir().getCanonicalFile();
            Context ctx = getContext();
            File ext = ctx.getExternalFilesDir(null);
            if (ext == null) return err("应用外部私有目录不可用");
            if (!ext.exists() && !ext.mkdirs()) return err("无法创建应用外部私有目录");
            File tmpZip = new File(ext, "dev_workspace_import.zip");
            //noinspection ResultOfMethodCallIgnored
            tmpZip.delete();

            boolean copied = false;
            File direct = new File(IMPORT_ZIP_PATH);
            if (direct.exists() && direct.canRead() && direct.isFile()) {
                try (InputStream is = new FileInputStream(direct); OutputStream os = new FileOutputStream(tmpZip)) {
                    copyStream(is, os);
                    copied = tmpZip.exists() && tmpZip.length() > 0;
                } catch (Throwable ignored) {
                    copied = false;
                }
            }
            if (!copied) {
                String copyErr = shizukuCopyInto(IMPORT_ZIP_PATH, tmpZip, 15000);
                if (copyErr != null) {
                    return err("读取 " + IMPORT_ZIP_PATH + " 失败：" + copyErr + "（请确认已 adb push dev_workspace.zip 到 /sdcard/Download/，且 Shizuku 已授权）");
                }
            }
            if (!tmpZip.exists() || tmpZip.length() == 0) return err("导入失败：压缩包为空或未找到 " + IMPORT_ZIP_PATH);

            // 如果 App 读不到外部私有目录里的拷入文件（EACCES），改走分块 base64 传回 App 自己的 cacheDir
            boolean readable = false;
            try (InputStream probe = new FileInputStream(tmpZip)) {
                readable = probe.read() >= 0;
            } catch (Throwable ignored) {
                readable = false;
            }
            if (!readable) {
                //noinspection ResultOfMethodCallIgnored
                tmpZip.delete();
                File cacheZip = new File(ctx.getCacheDir(), "dev_workspace_import.zip");
                String chunkErr = fetchZipViaChunks(cacheZip);
                if (chunkErr != null) return err("读取 " + IMPORT_ZIP_PATH + " 失败：" + chunkErr);
                tmpZip = cacheZip;
            }

            // 先校验全部条目（不允许 ..、绝对路径、越界、过大），通过后才清空旧目录
            int entryCount = 0;
            long totalSize = 0;
            try (ZipFile zf = new ZipFile(tmpZip)) {
                Enumeration<? extends ZipEntry> en = zf.entries();
                while (en.hasMoreElements()) {
                    ZipEntry e = en.nextElement();
                    String name = e.getName().replace('\\', '/');
                    if (name.isEmpty()) continue;
                    if (name.startsWith("/") || name.matches("^[A-Za-z]:.*")) return err("zip 内路径非法（绝对路径）：" + name);
                    String[] parts = name.split("/");
                    for (String part : parts) {
                        if ("..".equals(part)) return err("zip 内路径非法（包含 ..）：" + name);
                    }
                    File dest = new File(root, name).getCanonicalFile();
                    String rp = root.getPath();
                    String dp = dest.getPath();
                    if (!(dp.equals(rp) || dp.startsWith(rp + File.separator))) return err("zip 内路径越界：" + name);
                    if (!e.isDirectory()) {
                        entryCount++;
                        totalSize += Math.max(0, e.getSize());
                        if (totalSize > ZIP_MAX_TOTAL_BYTES) return err("zip 解压后体积过大（超过 200MB），已中止");
                    }
                }
            } catch (Exception e) {
                return err("压缩包无法解析：" + (e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage()));
            }
            if (entryCount == 0) return err("压缩包内没有文件");

            deleteRecursive(root);
            if (!root.mkdirs() && !root.exists()) return err("无法重建工作副本目录");
            int files = 0;
            long bytes = 0;
            try (ZipFile zf = new ZipFile(tmpZip)) {
                Enumeration<? extends ZipEntry> en = zf.entries();
                while (en.hasMoreElements()) {
                    ZipEntry e = en.nextElement();
                    String name = e.getName().replace('\\', '/');
                    if (name.isEmpty()) continue;
                    File dest = new File(root, name).getCanonicalFile();
                    if (e.isDirectory()) {
                        dest.mkdirs();
                        continue;
                    }
                    File parent = dest.getParentFile();
                    if (parent != null && !parent.exists()) parent.mkdirs();
                    try (InputStream is = zf.getInputStream(e); OutputStream os = new FileOutputStream(dest)) {
                        byte[] buf = new byte[8192];
                        int n;
                        while ((n = is.read(buf)) > 0) {
                            os.write(buf, 0, n);
                            bytes += n;
                        }
                    }
                    files++;
                }
            }
            //noinspection ResultOfMethodCallIgnored
            tmpZip.delete();
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("files", files);
            ret.put("bytes", bytes);
            ret.put("root", root.getAbsolutePath());
            ret.put("source", IMPORT_ZIP_PATH);
            ret.put("shizuku", true);
            return ret;
        });
    }

    @PluginMethod
    public void exportWorkspace(PluginCall call) {
        bg(call, () -> {
            File root = rootDir().getCanonicalFile();
            if (!root.exists() || !root.isDirectory()) return err("工作副本不存在（" + root.getAbsolutePath() + "）");
            Context ctx = getContext();
            File ext = ctx.getExternalFilesDir(null);
            if (ext == null) return err("应用外部私有目录不可用");
            if (!ext.exists() && !ext.mkdirs()) return err("无法创建应用外部私有目录");
            File tmpZip = new File(ext, "dev_workspace_export.zip");
            //noinspection ResultOfMethodCallIgnored
            tmpZip.delete();

            List<File> all = new ArrayList<>();
            collectFiles(root, all, 0);
            int files = 0;
            long rawBytes = 0;
            try (ZipOutputStream zos = new ZipOutputStream(new FileOutputStream(tmpZip))) {
                for (File f : all) {
                    if (!isInside(root, f)) continue;
                    String rel = relPath(f);
                    // 隐私：截图目录不进导出包
                    if (rel.startsWith(SHOT_DIR + "/") || rel.equals(SHOT_DIR)) continue;
                    ZipEntry ze = new ZipEntry(rel);
                    zos.putNextEntry(ze);
                    try (InputStream is = new FileInputStream(f)) {
                        byte[] buf = new byte[8192];
                        int n;
                        while ((n = is.read(buf)) > 0) {
                            zos.write(buf, 0, n);
                            rawBytes += n;
                        }
                    }
                    zos.closeEntry();
                    files++;
                }
            } catch (Exception e) {
                //noinspection ResultOfMethodCallIgnored
                tmpZip.delete();
                return err("打包工作副本失败：" + (e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage()));
            }

            String method = "";
            String copyErr = shizukuCopyInto(tmpZip.getAbsolutePath(), new File(EXPORT_ZIP_PATH), 15000);
            if (copyErr == null) {
                method = "shizuku";
            } else {
                // 兜底：MediaStore 写入 Downloads（App 自己创建的条目无需存储权限）
                try {
                    ContentValues cv = new ContentValues();
                    cv.put(MediaStore.MediaColumns.DISPLAY_NAME, "dev_workspace_out.zip");
                    cv.put(MediaStore.MediaColumns.MIME_TYPE, "application/zip");
                    cv.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                    Uri uri = ctx.getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv);
                    if (uri == null) throw new Exception("MediaStore insert 返回空");
                    try (InputStream is = new FileInputStream(tmpZip); OutputStream os = ctx.getContentResolver().openOutputStream(uri)) {
                        if (os == null) throw new Exception("无法打开输出流");
                        copyStream(is, os);
                        os.flush();
                    }
                    method = "mediastore";
                } catch (Throwable t) {
                    //noinspection ResultOfMethodCallIgnored
                    tmpZip.delete();
                    return err("导出失败：Shizuku 拷贝失败（" + copyErr + "），MediaStore 写入失败（" + (t.getMessage() == null ? t.getClass().getSimpleName() : t.getMessage()) + "）");
                }
            }
            long zipBytes = tmpZip.exists() ? tmpZip.length() : 0;
            //noinspection ResultOfMethodCallIgnored
            tmpZip.delete();
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("path", EXPORT_ZIP_PATH);
            ret.put("files", files);
            ret.put("bytes", rawBytes);
            ret.put("zipBytes", zipBytes);
            ret.put("method", method);
            JSObject zipInfo = new JSObject();
            zipInfo.put("path", EXPORT_ZIP_PATH);
            ret.put("zip", zipInfo);
            return ret;
        });
    }
    // ------------------------------------------------------------------
    // listFiles
    // ------------------------------------------------------------------

    @PluginMethod
    public void listFiles(final PluginCall call) {
        final String pathArg = call.getString("path", "");
        final int depthArg = call.getInt("depth", 2);
        bg(call, () -> {
            final int depth = Math.max(1, Math.min(4, depthArg));
            File base = resolvePath(pathArg, true);
            if (!base.isDirectory()) return err("不是目录：" + pathArg);
            List<String> items = new ArrayList<>();
            boolean[] truncated = new boolean[]{false};
            walkFiles(base, 1, depth, items, truncated);
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("path", relPath(base));
            ret.put("count", items.size());
            ret.put("truncated", truncated[0]);
            ret.put("entries", items);
            return ret;
        });
    }

    private void walkFiles(File dir, int level, int maxDepth, List<String> out, boolean[] truncated) {
        if (truncated[0]) return;
        File[] kids = dir.listFiles();
        if (kids == null) return;
        java.util.Arrays.sort(kids, (a, b) -> a.getName().compareToIgnoreCase(b.getName()));
        for (File k : kids) {
            if (out.size() >= LIST_MAX_ITEMS) { truncated[0] = true; return; }
            String n = k.getName();
            if (n.startsWith(".") || k.isDirectory() && java.util.Arrays.asList(SKIP_DIRS).contains(n)) continue;
            String rel;
            try { rel = relPath(k); } catch (Exception e) { continue; }
            if (k.isDirectory()) {
                out.add(rel + "/");
                if (level < maxDepth) walkFiles(k, level + 1, maxDepth, out, truncated);
            } else {
                out.add(rel + " (" + k.length() + "B)");
            }
        }
    }

    // ------------------------------------------------------------------
    // buildLiteApp：手机内把 HTML/JS 轻应用打包成可安装 APK 并调起安装界面
    // ------------------------------------------------------------------

    private static synchronized java.security.KeyStore.PrivateKeyEntry liteSigningEntry() throws Exception {
        final String alias = "pocket.lite.signer.v1";
        java.security.KeyStore ks = java.security.KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (!ks.containsAlias(alias)) {
            android.security.keystore.KeyGenParameterSpec spec =
                    new android.security.keystore.KeyGenParameterSpec.Builder(alias,
                            android.security.keystore.KeyProperties.PURPOSE_SIGN |
                            android.security.keystore.KeyProperties.PURPOSE_VERIFY)
                    .setKeySize(2048)
                    .setDigests(android.security.keystore.KeyProperties.DIGEST_SHA256,
                            android.security.keystore.KeyProperties.DIGEST_SHA512)
                    .setSignaturePaddings(android.security.keystore.KeyProperties.SIGNATURE_PADDING_RSA_PKCS1)
                    .build();
            java.security.KeyPairGenerator generator = java.security.KeyPairGenerator.getInstance("RSA", "AndroidKeyStore");
            generator.initialize(spec);
            generator.generateKeyPair();
        }
        return (java.security.KeyStore.PrivateKeyEntry) ks.getEntry(alias, null);
    }

    private static String liteDetectTitle(File indexHtml) {
        try (InputStream in = new FileInputStream(indexHtml)) {
            byte[] buf = new byte[16384];
            int n = in.read(buf);
            if (n <= 0) return "";
            String head = new String(buf, 0, n, StandardCharsets.UTF_8);
            Matcher m = Pattern.compile("<title[^>]*>([\\s\\S]*?)</title>", Pattern.CASE_INSENSITIVE).matcher(head);
            if (m.find()) {
                String t = m.group(1).replaceAll("\\s+", " ").trim();
                return t.length() > 24 ? t.substring(0, 24) : t;
            }
        } catch (Throwable ignored) {
        }
        return "";
    }

    /** 把 assets 里的模板壳 APK 解到缓存目录（每次覆盖，避免模板更新后仍用旧壳）。 */
    private File extractLiteTemplate() throws Exception {
        File tpl = new File(getContext().getCacheDir(), "lite_shell_tpl.apk");
        try (InputStream in = getContext().getAssets().open(LITE_TEMPLATE_ASSET);
             FileOutputStream out = new FileOutputStream(tpl)) {
            copyStream(in, out);
        }
        return tpl;
    }

    private boolean canInstallPackages(Context ctx) {
        try {
            return ctx.getPackageManager().canRequestPackageInstalls();
        } catch (Throwable ignored) {
            return true;
        }
    }

    private boolean launchApkInstaller(Context ctx, File apk) {
        final AtomicReference<Boolean> done = new AtomicReference<>(false);
        final CountDownLatch latch = new CountDownLatch(1);
        new Handler(Looper.getMainLooper()).post(() -> {
            try {
                Uri uri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", apk);
                Intent intent = new Intent(Intent.ACTION_VIEW);
                intent.setDataAndType(uri, "application/vnd.android.package-archive");
                intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(intent);
                done.set(true);
            } catch (Throwable ignored) {
            }
            latch.countDown();
        });
        try {
            latch.await(6, TimeUnit.SECONDS);
        } catch (InterruptedException ignored) {
        }
        return Boolean.TRUE.equals(done.get());
    }

    private void openInstallPermissionSettings(Context ctx) {
        try {
            Intent i = new Intent(android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + ctx.getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(i);
        } catch (Throwable ignored) {
        }
    }

    @PluginMethod
    public void buildLiteApp(final PluginCall call) {
        final String pathArg = call.getString("path", "");
        final String nameArg = String.valueOf(call.getString("name", ""));
        final String iconArg = String.valueOf(call.getString("icon", ""));
        final boolean install = !Boolean.FALSE.equals(call.getBoolean("install", Boolean.TRUE));
        bg(call, () -> {
            final Context ctx = getContext();
            File dir = resolvePath(pathArg, true);
            if (!dir.isDirectory()) return err("项目目录不存在：" + pathArg + "（先看看项目里有哪些文件）");
            File index = new File(dir, "index.html");
            if (!index.isFile()) return err("目录里没有 index.html：轻应用入口必须是项目目录下的 index.html（" + pathArg + "）");

            String label = nameArg == null || nameArg.equals("null") ? "" : nameArg.trim();
            if (label.isEmpty()) label = liteDetectTitle(index);
            if (label.isEmpty()) label = dir.getName();
            if (label.length() > 24) label = label.substring(0, 24);
            String pkg = LITE_PKG_PREFIX + "a" + ProjectSnapshots.identity(dir).substring(0, 24);

            File outDir = new File(ctx.getFilesDir(), LITE_OUT_DIR);
            if (!outDir.exists()) outDir.mkdirs();
            File outApk = new File(outDir, pkg + ".apk");
            File template = extractLiteTemplate();
            java.security.KeyStore.PrivateKeyEntry signer = liteSigningEntry();
            PrivateKey key = signer.getPrivateKey();
            List<X509Certificate> chain = java.util.Collections.singletonList((X509Certificate) signer.getCertificate());

            byte[] iconPng = null;
            if (iconArg != null && !iconArg.isEmpty() && !"null".equals(iconArg)) {
                File iconFile = resolvePath(iconArg, false);
                if (!iconFile.isFile()) return err("图标文件不存在：" + iconArg + "（先生成一张图标图片保存到项目里）");
                byte[] rawIcon = Files.readAllBytes(iconFile.toPath());
                if (rawIcon.length > 12 * 1024 * 1024) return err("图标文件过大（上限 12MB）");
                Bitmap srcBmp = BitmapFactory.decodeByteArray(rawIcon, 0, rawIcon.length);
                if (srcBmp == null) return err("图标文件无法解码为图片（需 PNG/JPG）：" + iconArg);
                int w = srcBmp.getWidth(), h = srcBmp.getHeight();
                int sq = Math.min(w, h);
                Bitmap square = Bitmap.createBitmap(srcBmp, (w - sq) / 2, (h - sq) / 2, sq, sq);
                Bitmap scaled = Bitmap.createScaledBitmap(square, 192, 192, true);
                ByteArrayOutputStream bos = new ByteArrayOutputStream();
                scaled.compress(Bitmap.CompressFormat.PNG, 100, bos);
                iconPng = bos.toByteArray();
                if (scaled != srcBmp) scaled.recycle();
                if (square != srcBmp) square.recycle();
                srcBmp.recycle();
            }
            LiteAppBuilder.Result r = LiteAppBuilder.build(template, dir, label, pkg, key, chain, outApk, iconPng);

            boolean started = false;
            String note = "";
            if (install) {
                if (!canInstallPackages(ctx)) {
                    openInstallPermissionSettings(ctx);
                    note = "本应用还没有「安装未知应用」权限，已打开系统设置页；请打开开关后再说一次「打包并安装」";
                } else if (launchApkInstaller(ctx, outApk)) {
                    started = true;
                    note = "已调起系统安装界面，请在手机上点「安装」确认";
                } else {
                    note = "APK 已生成，但调起系统安装界面失败；可用导出功能取走 APK，或稍后重试";
                }
            }
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("packageName", r.packageName);
            ret.put("label", r.label);
            ret.put("apkPath", outApk.getAbsolutePath());
            ret.put("apkBytes", r.apkBytes);
            ret.put("webFiles", r.webFiles);
            ret.put("icon", iconPng == null ? "default" : (r.iconEntry == null ? "unsupported" : "custom"));
            ret.put("installStarted", started);
            if (!note.isEmpty()) ret.put("note", note);
            return ret;
        });
    }

    // ------------------------------------------------------------------
    // 检查点：工作区快照与回退（对应 chat 的编辑前自动快照 + list_checkpoints / restore_checkpoint）
    // ------------------------------------------------------------------

    private static final String CHECKPOINT_DIR = "dev_checkpoints";
    private ProjectSnapshots snapshots() throws Exception {
        return new ProjectSnapshots(rootDir(), new File(getContext().getFilesDir(), CHECKPOINT_DIR));
    }

    private static JSObject describe(ProjectSnapshots.Snapshot s) {
        JSObject item = new JSObject();
        item.put("id", s.id);
        item.put("label", s.label);
        item.put("ts", s.ts);
        item.put("files", s.files);
        item.put("bytes", s.bytes);
        return item;
    }

    @PluginMethod
    public void createCheckpoint(final PluginCall call) {
        bg(call, () -> {
            String label = call.getString("label", "").trim();
            JSObject ret = describe(snapshots().create(label.substring(0, Math.min(60, label.length()))));
            ret.put("ok", true);
            return ret;
        });
    }

    @PluginMethod
    public void listCheckpoints(final PluginCall call) {
        bg(call, () -> {
            JSONArray items = new JSONArray();
            for (ProjectSnapshots.Snapshot s : snapshots().list()) items.put(describe(s));
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("count", items.length());
            ret.put("items", items);
            return ret;
        });
    }

    @PluginMethod
    public void restoreCheckpoint(final PluginCall call) {
        bg(call, () -> {
            ProjectSnapshots store = snapshots();
            ProjectSnapshots.Snapshot snapshot = store.find(call.getString("id", "last"));
            File backup = store.restore(snapshot);
            JSObject ret = describe(snapshot);
            ret.put("ok", true);
            ret.put("backup", backup.getAbsolutePath());
            ret.put("restoredFiles", snapshot.files);
            ret.put("restoredBytes", snapshot.bytes);
            return ret;
        });
    }
}
