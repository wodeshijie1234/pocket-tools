package com.framegif.studio;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.util.Log;
import androidx.activity.result.ActivityResult;
import androidx.core.content.FileProvider;
import com.getcapacitor.*;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.util.ArrayList;

@CapacitorPlugin(name = "GifFileShare")
public class GifFileSharePlugin extends Plugin {
    private volatile boolean presenting;
    @PluginMethod public void share(PluginCall call) { present(call, true); }
    @PluginMethod public void shareGif(PluginCall call) { present(call, false); }
    private void present(PluginCall call, boolean originalFile) {
        if (presenting) { call.reject("分享面板已经打开"); return; }
        presenting = true;
        try {
            JSArray sources = call.getArray("uris");
            if (sources == null) { sources = new JSArray(); sources.put(call.getString("uri", "")); }
            if (sources.length() == 0) throw new IllegalArgumentException();
            // Validate the entire batch before publishing any media items.
            ArrayList<File> files = new ArrayList<>();
            for (int i = 0; i < sources.length(); i++) {
                Uri source = Uri.parse(sources.getString(i));
                if (!"file".equals(source.getScheme()) || source.getPath() == null) throw new IllegalArgumentException();
                files.add(GifFileValidation.validate(getContext().getCacheDir(), source.getPath()));
            }
            ArrayList<Uri> uris = new ArrayList<>();
            for (File file : files) {
                Uri shared;
                if (!originalFile && Build.VERSION.SDK_INT >= 29) {
                    try { shared = GifShareMediaStore.publish(getContext(), file); }
                    catch (Exception mediaError) {
                        Log.w("GifShare", "Media publication failed, using GIF content provider", mediaError);
                        shared = imageUri(file);
                    }
                } else if (!originalFile) shared = imageUri(file);
                else shared = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".giffiles", file);
                uris.add(shared);
            }
            Intent send = GifShareIntent.create(uris, originalFile);
            Intent chooser = Intent.createChooser(send, originalFile ? "发送 GIF 原文件" : "分享 GIF");
            chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            getActivity().runOnUiThread(() -> {
                try { startActivityForResult(call, chooser, "shareResult"); }
                catch (Exception error) {
                    presenting = false;
                    call.reject("无法打开分享，请重试", error);
                }
            });
        } catch (Exception error) {
            presenting = false;
            call.reject("无法打开分享，请重试", error);
        }
    }
    private Uri imageUri(File file) {
        return FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".gifimages", file);
    }
    @ActivityCallback private void shareResult(PluginCall call, ActivityResult result) {
        presenting = false;
        if (call != null) call.resolve();
    }
}
