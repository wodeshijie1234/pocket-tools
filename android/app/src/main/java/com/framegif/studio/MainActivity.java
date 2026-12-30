package com.framegif.studio;

import android.os.Bundle;
import androidx.activity.result.PickVisualMediaRequest;
import androidx.core.content.FileProvider;
import java.io.File;
import android.database.Cursor;
import android.provider.DocumentsContract;
import android.provider.DocumentsContract.Document;
import android.widget.Toast;
import android.content.Intent;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import java.util.ArrayList;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.ValueCallback;
import android.net.Uri;
import com.getcapacitor.BridgeWebChromeClient;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import androidx.core.view.WindowCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    final AppGuard guard=new AppGuard(this);
    private final android.os.Handler schedUiHandler = new android.os.Handler(android.os.Looper.getMainLooper());
    private Runnable schedUiPoll = null;
    volatile Uri[] selection = new Uri[0];
    private ValueCallback<Uri[]> pickerReply;
    private final ActivityResultLauncher<Intent> videoPicker=registerForActivityResult(
        new ActivityResultContracts.StartActivityForResult(), result -> {
            ValueCallback<Uri[]> reply=pickerReply; pickerReply=null;
            if(reply==null) return;
            ArrayList<Uri> files=new ArrayList<>();
            Intent data=result.getData();
            if(result.getResultCode()==RESULT_OK && data!=null) {
                if(data.getClipData()!=null) for(int i=0;i<data.getClipData().getItemCount();i++) files.add(data.getClipData().getItemAt(i).getUri());
                else if(data.getData()!=null) files.add(data.getData());
                for(Uri uri:files) try { getContentResolver().takePersistableUriPermission(uri,Intent.FLAG_GRANT_READ_URI_PERMISSION); } catch(SecurityException ignored) {}
            }
            if(!files.isEmpty()) {
                selection=files.toArray(new Uri[0]);
                GifService.pruneGrants(this,selection);
                reply.onReceiveValue(selection.clone());
            } else reply.onReceiveValue(null);
        });

    private ValueCallback<Uri[]> mediaReply;
    private File captureFile;
    private Uri captureUri;

    private void finishMedia(Uri[] files) {
        ValueCallback<Uri[]> reply=mediaReply;
        mediaReply=null;
        if (reply!=null) reply.onReceiveValue(files);
    }

    private final ActivityResultLauncher<PickVisualMediaRequest> albumPicker=registerForActivityResult(
        new ActivityResultContracts.PickMultipleVisualMedia(30),
        files -> finishMedia(files.isEmpty()?null:files.toArray(new Uri[0]))
    );

    private final ActivityResultLauncher<Uri> takePhoto=registerForActivityResult(
        new ActivityResultContracts.TakePicture(), saved -> {
            boolean ready=saved && captureFile!=null && captureFile.length()>0;
            if (!ready && captureFile!=null) captureFile.delete();
            finishMedia(ready?new Uri[]{captureUri}:null);
            captureUri=null;
            captureFile=null;
        }
    );

    private void choosePhoto(ValueCallback<Uri[]> reply, boolean camera) {
        finishMedia(null);
        mediaReply=reply;
        try {
            if (camera) {
                // Camera apps write a full-size photo into the private cache. No broad storage permission.
                File dir=new File(getCacheDir(),"chat-camera");
                if (!dir.isDirectory() && !dir.mkdirs()) throw new java.io.IOException();
                File[] older=dir.listFiles();
                if (older!=null) for (File photo:older) {
                    if (photo.getName().startsWith("snap-") && photo.lastModified()<System.currentTimeMillis()-3600000L) photo.delete();
                }
                captureFile=File.createTempFile("snap-",".jpg",dir);
                captureUri=FileProvider.getUriForFile(this,getPackageName()+".fileprovider",captureFile);
                takePhoto.launch(captureUri);
            } else {
                albumPicker.launch(new PickVisualMediaRequest.Builder()
                    .setMediaType(ActivityResultContracts.PickVisualMedia.ImageOnly.INSTANCE).build());
            }
        } catch (Exception e) {
            if (captureFile!=null) captureFile.delete();
            captureFile=null;
            captureUri=null;
            finishMedia(null);
            Toast.makeText(this,camera?"无法打开相机，请从相册选择":"无法打开相册，请从文件选择",Toast.LENGTH_SHORT).show();
        }
    }

    // A temporary, read-only grant for the folder chosen in the chat composer.
    private ValueCallback<Uri[]> folderReply;
    private final ActivityResultLauncher<Uri> folderPicker=registerForActivityResult(
        new ActivityResultContracts.OpenDocumentTree(), tree -> {
            ValueCallback<Uri[]> reply=folderReply;
            folderReply=null;
            if (reply==null) return;
            if (tree==null) { reply.onReceiveValue(null); return; }
            getBridge().execute(() -> {
                ArrayList<Uri> files=new ArrayList<>();
                try {
                    String parent=DocumentsContract.getTreeDocumentId(tree);
                    Uri children=DocumentsContract.buildChildDocumentsUriUsingTree(tree,parent);
                    String[] columns={Document.COLUMN_DOCUMENT_ID,Document.COLUMN_DISPLAY_NAME,Document.COLUMN_MIME_TYPE};
                    try (Cursor rows=getContentResolver().query(children,columns,null,null,null)) {
                        // Include one extra match so the composer can report its six-item limit.
                        while (rows!=null && files.size()<7 && rows.moveToNext()) {
                            String name=rows.getString(1), type=rows.getString(2);
                            if (name==null || name.startsWith(".") || Document.MIME_TYPE_DIR.equals(type)) continue;
                            if (type!=null && (type.startsWith("image/") || type.startsWith("text/")) ||
                                name.matches("(?i).+\\.(png|jpe?g|gif|webp|avif|heic|bmp|pdf|docx|xlsx|pptx|txt|md|markdown|csv|tsv|jsonl?|xml|html|css|js|cjs|mjs|jsx|ts|tsx|py|java|kt|go|swift|rb|rs|php|c|cpp|h|sh|sql|yaml|yml|ini|toml|log|srt|vtt)")) {
                                files.add(DocumentsContract.buildDocumentUriUsingTree(tree,rows.getString(0)));
                            }
                        }
                    }
                } catch (Exception e) {
                    files.clear();
                }
                runOnUiThread(() -> {
                    if (files.isEmpty()) Toast.makeText(this,"未能读取文件夹中的图片或文件",Toast.LENGTH_SHORT).show();
                    reply.onReceiveValue(files.isEmpty()?null:files.toArray(new Uri[0]));
                });
            });
        });

    @Override public void onStart() {
        super.onStart();
        MonitorJobService.setForeground(true);
        guard.started();
        handleNavigateIntent(getIntent());
        handleShareIntent(getIntent());
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleNavigateIntent(intent);
        handleShareIntent(intent);
    }

    private volatile boolean pendingNavigateToChat = false;
    private volatile String pendingShareDeliverJson = null;

    // Receive system ACTION_SEND / ACTION_SEND_MULTIPLE shares from File Manager, WeChat, QQ, Gallery, etc.
    private void handleShareIntent(Intent intent) {
        if (intent == null) return;
        final String action = intent.getAction();
        if (!Intent.ACTION_SEND.equals(action) && !Intent.ACTION_SEND_MULTIPLE.equals(action)) return;

        final String rawText = intent.getStringExtra(Intent.EXTRA_TEXT);
        final String subject = intent.getStringExtra(Intent.EXTRA_SUBJECT);
        final String intentMime = intent.getType() != null ? intent.getType() : "*/*";

        final ArrayList<Uri> uris = new ArrayList<>();
        if (Intent.ACTION_SEND.equals(action)) {
            Uri single = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            if (single != null) uris.add(single);
        } else {
            ArrayList<Uri> multi = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (multi != null) {
                for (Uri u : multi) if (u != null && !uris.contains(u)) uris.add(u);
            }
        }
        android.content.ClipData clip = intent.getClipData();
        if (clip != null) {
            for (int i = 0; i < clip.getItemCount(); i++) {
                Uri u = clip.getItemAt(i).getUri();
                if (u != null && !uris.contains(u)) uris.add(u);
            }
        }

        // Clear action so onStart / config change won't replay the same share twice.
        try {
            intent.setAction(Intent.ACTION_MAIN);
            intent.removeExtra(Intent.EXTRA_STREAM);
            intent.removeExtra(Intent.EXTRA_TEXT);
            intent.removeExtra(Intent.EXTRA_SUBJECT);
            intent.setClipData(null);
        } catch (Throwable ignored) {}

        final String sharedText = (rawText != null && !rawText.trim().isEmpty())
                ? rawText.trim()
                : (subject != null ? subject.trim() : "");
        if (uris.isEmpty() && sharedText.isEmpty()) return;

        // Copy shared content:// URIs immediately while temporary read permission is active.
        new Thread(() -> {
            org.json.JSONArray filesArr = new org.json.JSONArray();
            int skippedTooLarge = 0;
            File dir = new File(getCacheDir(), "incoming_share");
            if (!dir.isDirectory()) dir.mkdirs();
            File[] oldFiles = dir.listFiles();
            long cutoff = System.currentTimeMillis() - 2L * 3600L * 1000L;
            if (oldFiles != null) {
                for (File f : oldFiles) {
                    if (f.lastModified() < cutoff) try { f.delete(); } catch (Throwable ignored) {}
                }
            }
            int limit = Math.min(uris.size(), 6);
            for (int i = 0; i < limit; i++) {
                Uri uri = uris.get(i);
                try {
                    String mime = getContentResolver().getType(uri);
                    if (mime == null || mime.trim().isEmpty() || "*/*".equals(mime)) mime = intentMime;
                    String displayName = resolveShareDisplayName(uri, mime, i);
                    File outFile = new File(dir, System.currentTimeMillis() + "_" + i + "_" + sanitizeShareFilename(displayName));
                    long copied = 0L;
                    final long maxBytes = 24L * 1024L * 1024L;
                    boolean tooLarge = false;
                    try (java.io.InputStream in = getContentResolver().openInputStream(uri);
                         java.io.FileOutputStream out = new java.io.FileOutputStream(outFile)) {
                        if (in == null) continue;
                        byte[] buf = new byte[16384];
                        int n;
                        while ((n = in.read(buf)) > 0) {
                            copied += n;
                            if (copied > maxBytes) { tooLarge = true; break; }
                            out.write(buf, 0, n);
                        }
                        out.flush();
                    }
                    if (tooLarge || copied <= 0L) {
                        try { outFile.delete(); } catch (Throwable ignored) {}
                        if (tooLarge) skippedTooLarge++;
                        continue;
                    }
                    org.json.JSONObject fo = new org.json.JSONObject();
                    fo.put("name", displayName);
                    fo.put("mime", mime != null ? mime : "application/octet-stream");
                    fo.put("size", copied);
                    fo.put("path", outFile.getAbsolutePath());
                    filesArr.put(fo);
                } catch (Throwable ignored) {}
            }
            if (filesArr.length() == 0 && sharedText.isEmpty()) return;
            try {
                org.json.JSONObject payload = new org.json.JSONObject();
                payload.put("id", java.util.UUID.randomUUID().toString());
                payload.put("text", sharedText);
                payload.put("files", filesArr);
                payload.put("skippedTooLarge", skippedTooLarge);
                payload.put("totalShared", uris.size());
                String json = payload.toString();
                PhoneAgentPlugin.setPendingIncomingShare(json);
                pendingShareDeliverJson = json;
                runOnUiThread(this::deliverIncomingShare);
            } catch (Throwable ignored) {}
        }, "PocketShareCopy").start();
    }

    private String resolveShareDisplayName(Uri uri, String mime, int idx) {
        String name = null;
        try (Cursor c = getContentResolver().query(uri, new String[]{android.provider.OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (c != null && c.moveToFirst()) name = c.getString(0);
        } catch (Throwable ignored) {}
        if (name == null || name.trim().isEmpty()) {
            String seg = uri.getLastPathSegment();
            if (seg != null && !seg.trim().isEmpty()) {
                int slash = seg.lastIndexOf('/');
                name = slash >= 0 ? seg.substring(slash + 1) : seg;
            }
        }
        if (name == null || name.trim().isEmpty()) name = "分享文件_" + (idx + 1);
        name = name.trim();
        if (!name.contains(".") && mime != null && !mime.contains("*")) {
            String ext = android.webkit.MimeTypeMap.getSingleton().getExtensionFromMimeType(mime);
            if (ext != null && !ext.isEmpty()) name = name + "." + ext;
        }
        return name;
    }

    private static String sanitizeShareFilename(String name) {
        String s = name == null ? "file" : name.replaceAll("[\\\\/:*?\"<>|\\s]+", "_");
        if (s.length() > 80) {
            int dot = s.lastIndexOf('.');
            String ext = (dot > 0 && s.length() - dot <= 10) ? s.substring(dot) : "";
            s = s.substring(0, 68) + ext;
        }
        return s.isEmpty() ? "file" : s;
    }

    private void deliverIncomingShare() {
        final String json = pendingShareDeliverJson;
        if (json == null || json.isEmpty()) return;
        final android.os.Handler h = new android.os.Handler(android.os.Looper.getMainLooper());
        final int[] attempts = {0};
        final Runnable[] task = new Runnable[1];
        task[0] = () -> {
            if (pendingShareDeliverJson == null || isFinishing() || isDestroyed()) return;
            attempts[0]++;
            if (bridge == null || bridge.getWebView() == null) {
                if (attempts[0] < 50) h.postDelayed(task[0], 300L);
                return;
            }
            String jsArg = org.json.JSONObject.quote(pendingShareDeliverJson);
            bridge.getWebView().evaluateJavascript(
                "typeof window.__pocketReceiveShare==='function' ? (window.__pocketReceiveShare(JSON.parse(" + jsArg + "))===true) : false",
                value -> {
                    if (value != null && value.contains("true")) {
                        pendingShareDeliverJson = null;
                        PhoneAgentPlugin.setPendingIncomingShare(null);
                    } else if (attempts[0] < 50) {
                        h.postDelayed(task[0], 300L);
                    }
                });
        };
        h.post(task[0]);
    }

    private String pendingSchedTaskId = null;

    // Status-bar chip / scheduled notification tap -> deep link into the WebView SPA.
    private void handleNavigateIntent(Intent intent) {
        if (intent == null) return;
        String nav = intent.getStringExtra("pocket_navigate");
        if ("sched".equals(nav)) {
            pendingSchedTaskId = intent.getStringExtra("pocket_sched_id");
            if (pendingSchedTaskId == null) pendingSchedTaskId = "";
            try {
                intent.removeExtra("pocket_navigate");
                intent.removeExtra("pocket_sched_id");
            } catch (Throwable ignored) {}
            navigateWebViewToScheduledTask();
            return;
        }
        if (!"chat".equals(nav)) return;
        pendingNavigateToChat = true;
        try { intent.removeExtra("pocket_navigate"); } catch (Throwable ignored) {}
        navigateWebViewToChat();
    }

    private void navigateWebViewToScheduledTask() {
        if (pendingSchedTaskId == null) return;
        final String targetId = pendingSchedTaskId;
        final android.os.Handler h = new android.os.Handler(android.os.Looper.getMainLooper());
        final int[] attempts = {0};
        final Runnable[] task = new Runnable[1];
        task[0] = () -> {
            if (pendingSchedTaskId == null || isFinishing() || isDestroyed()) return;
            attempts[0]++;
            if (bridge == null || bridge.getWebView() == null) {
                if (attempts[0] < 40) h.postDelayed(task[0], 300L);
                return;
            }
            String jsId = org.json.JSONObject.quote(targetId);
            bridge.getWebView().evaluateJavascript(
                "typeof window.__pocketOpenScheduledTask==='function' ? (window.__pocketOpenScheduledTask(" + jsId + ")===true) : false", value -> {
                    if (value != null && value.contains("true")) {
                        pendingSchedTaskId = null;
                    } else if (attempts[0] < 40) {
                        h.postDelayed(task[0], 300L);
                    }
                });
        };
        h.post(task[0]);
    }

    private void navigateWebViewToChat() {
        if (!pendingNavigateToChat) return;
        final android.os.Handler h = new android.os.Handler(android.os.Looper.getMainLooper());
        final int[] attempts = {0};
        final Runnable[] task = new Runnable[1];
        task[0] = () -> {
            if (!pendingNavigateToChat || isFinishing() || isDestroyed()) return;
            attempts[0]++;
            if (bridge == null || bridge.getWebView() == null) {
                // WebView 还没挂好（冷启动/进程重建），继续等，别把这次跳转丢了
                if (attempts[0] < 40) h.postDelayed(task[0], 300L);
                return;
            }
            bridge.getWebView().evaluateJavascript(
                "typeof window.__pocketNavigate==='function' ? (window.__pocketNavigate('chat')===true) : false", value -> {
                    if (value != null && value.contains("true")) {
                        pendingNavigateToChat = false;
                    } else if (attempts[0] < 40) {
                        h.postDelayed(task[0], 300L);
                    }
                });
        };
        h.post(task[0]);
    }

    @Override public void onPause() {
        super.onPause();
        schedUiHandler.removeCallbacksAndMessages(null);
        schedUiPoll = null;
        // Keep WebView JS engine running smoothly in background while Voice Agent is actively controlling another app,
        // and while a streaming chat reply is still being received (切后台不打断流式输出)!
        // 此时挂一个前台服务保活：否则 App 会很快被系统当成缓存进程冻结，正在读取的 SSE 连接会被掐断。
        if (NetProbePlugin.hasActiveStream() && !PhoneAgentAccessibilityService.isAgentBusy()) {
            ChatStreamKeepAliveService.acquire(this);
        }
        if ((PhoneAgentAccessibilityService.isAgentBusy() || NetProbePlugin.hasActiveStream()) && bridge != null && bridge.getWebView() != null) {
            try {
                bridge.getWebView().onResume();
                bridge.getWebView().resumeTimers();
            } catch (Throwable ignored) {}
        }
    }

    @Override public void onStop() {
        guard.stopped();
        MonitorJobService.setForeground(false);
        if (bridge != null) bridge.getWebView().evaluateJavascript(
            "window.dispatchEvent(new Event('frame-background'))", null);
        super.onStop();
        if (NetProbePlugin.hasActiveStream() && !PhoneAgentAccessibilityService.isAgentBusy()) {
            ChatStreamKeepAliveService.acquire(this);
        }
        if ((PhoneAgentAccessibilityService.isAgentBusy() || NetProbePlugin.hasActiveStream()) && bridge != null && bridge.getWebView() != null) {
            try {
                bridge.getWebView().onResume();
                bridge.getWebView().resumeTimers();
            } catch (Throwable ignored) {}
        }
    }

    @Override public void onResume() {
        super.onResume();
        // 用户点「停止」后按返回回到本 App（有些机型无障碍拦不到返回键，只是退回本 App）：自动切到语音对话页待命
        if (PhoneAgentAccessibilityService.consumeBackToChatArm()) pendingNavigateToChat = true;
        if (pendingNavigateToChat) navigateWebViewToChat();
        if (pendingShareDeliverJson != null) deliverIncomingShare();
        if (bridge != null) bridge.getWebView().evaluateJavascript(
            "window.dispatchEvent(new Event('frame-resume'))", null);
        // 前台轮询兜底：App 打开期间每 8 秒检查到期定时任务（alarm 分发可能有窗口延迟）。
        if (schedUiPoll == null) {
            schedUiPoll = new Runnable() {
                @Override public void run() {
                    try { ScheduledTaskExecutor.pollDue(MainActivity.this); } catch (Throwable ignored) {}
                    schedUiHandler.postDelayed(this, 8000L);
                }
            };
            schedUiHandler.postDelayed(schedUiPoll, 3000L);
        }
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(GifQueuePlugin.class);
        registerPlugin(GifFileSharePlugin.class);
        registerPlugin(NetProbePlugin.class);
        registerPlugin(DouyinMediaPlugin.class);
        registerPlugin(DocStudioPlugin.class);
        registerPlugin(MonitorAlertsPlugin.class);
        registerPlugin(MonitorBackgroundPlugin.class);
        registerPlugin(QrImagePlugin.class);
        registerPlugin(PocketSettingsPlugin.class);
        registerPlugin(OtaUpdaterPlugin.class);
        registerPlugin(PhoneAgentPlugin.class);
        registerPlugin(ScheduledTaskPlugin.class);
        registerPlugin(DevToolsPlugin.class);
        registerPlugin(CinemaPlayerPlugin.class);
        super.onCreate(savedInstanceState);
        if (bridge == null) return;
        guard.create();
        try {
            WebSettings ws = bridge.getWebView().getSettings();
            ws.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
            ws.setMediaPlaybackRequiresUserGesture(false);
        } catch (Throwable ignored) {}
        // The WebView previews the first file. The service reads the same picker
        // grants directly, without passing video bytes through the JS bridge.
        bridge.getWebView().setWebChromeClient(new BridgeWebChromeClient(bridge) {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> reply, FileChooserParams params) {
                // Only video jobs need persistent grants and the native encoder's selection.
                String[] types = params.getAcceptTypes();
                if (types.length==1 && "image/*".equalsIgnoreCase(types[0])) {
                    choosePhoto(reply, params.isCaptureEnabled());
                    return true;
                }
                if (types.length==1 && "application/x-pocket-folder".equalsIgnoreCase(types[0])) {
                    if (folderReply!=null) folderReply.onReceiveValue(null);
                    folderReply=reply;
                    try { folderPicker.launch(null); }
                    catch (RuntimeException e) {
                        folderReply=null;
                        reply.onReceiveValue(null);
                        Toast.makeText(MainActivity.this,"无法打开文件夹选择器",Toast.LENGTH_SHORT).show();
                    }
                    return true;
                }
                if (types.length != 1 || !"video/*".equalsIgnoreCase(types[0])) {
                    return super.onShowFileChooser(view, reply, params);
                }
                if(pickerReply!=null) pickerReply.onReceiveValue(null);
                pickerReply=reply;
                Intent picker=new Intent(Intent.ACTION_OPEN_DOCUMENT).setType("video/*")
                    .addCategory(Intent.CATEGORY_OPENABLE).putExtra(Intent.EXTRA_ALLOW_MULTIPLE,true)
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION|Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
                try { videoPicker.launch(picker); } catch(RuntimeException error) { pickerReply=null; reply.onReceiveValue(null); }
                return true;
            }
        });
        EdgeToEdge.enable(this);
        // Match the launch poster even on WebViews with native inset padding.
        // SystemBars restores the home theme's background when the poster fades.
        bridge.executeOnMainThread(() -> getWindow().getDecorView().setBackgroundColor(0xff08090f));
        WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView())
                .setAppearanceLightStatusBars(false);
        WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView())
                .setAppearanceLightNavigationBars(false);
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (guard.locked()) { moveTaskToBack(true); return; }
                bridge.getWebView().evaluateJavascript(
                    "typeof window.frameBack === 'function' && window.frameBack()", handled -> {
                        if (!"true".equals(handled)) {
                            setEnabled(false);
                            getOnBackPressedDispatcher().onBackPressed();
                            setEnabled(true);
                        }
                    });
            }
        });
    }
}
