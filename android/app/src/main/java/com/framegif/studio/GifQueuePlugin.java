package com.framegif.studio;

import android.content.ClipData;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import com.getcapacitor.*;
import com.getcapacitor.annotation.CapacitorPlugin;
import org.json.*;
import java.util.UUID;
import java.io.File;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;

@CapacitorPlugin(name="GifQueue")
public class GifQueuePlugin extends Plugin {
    private volatile boolean copying;
    @PluginMethod public void copy(PluginCall call) {
        if(copying) {call.reject("正在准备副本，请稍候");return;}
        copying=true;
        new Thread(()->{
            File staged=null;
            try {
                // Complete startup cleanup before staging a new input file.
                GifService.snapshot(getContext());
                Uri uri=Uri.parse(call.getString("uri",""));
                if(!"file".equals(uri.getScheme())||uri.getPath()==null) throw new IllegalArgumentException();
                File input=GifFileValidation.validate(getContext().getCacheDir(),uri.getPath());
                String id=UUID.randomUUID().toString();
                staged=GifService.copyInput(getContext(),id);
                Files.copy(input.toPath(),staged.toPath(),StandardCopyOption.REPLACE_EXISTING);
                String filename=call.getString("filename","分享副本.gif");
                JSObject job=new JSObject().put("jobId",id).put("kind","gif").put("name",filename).put("filename",filename)
                    .put("variant","sharing").put("parentRecord",call.getInt("parentRecord",0));
                Intent intent=new Intent(getContext(),GifService.class);
                intent.setClipData(ClipData.newRawUri("gif",Uri.fromFile(staged)));
                intent.putExtra("batch",new JSONArray().put(job).toString());
                getContext().startForegroundService(intent);
                staged=null;
                call.resolve(new JSObject().put("jobId",id));
            } catch(Exception e) {call.reject("无法准备分享副本，请检查存储空间后重试");}
            finally {if(staged!=null)staged.delete();copying=false;}
        },"gif-copy-input").start();
    }
    @PluginMethod public void submit(PluginCall call) {
        try {
            MainActivity activity = (MainActivity)getActivity();
            Uri[] selection = activity.selection;
            JSArray batch = call.getArray("jobs");
            if (batch == null || batch.length() == 0 || selection.length < batch.length() || (!batch.optJSONObject(0).optBoolean("preview") && selection.length != batch.length()))
                throw new IllegalArgumentException();
            Intent intent = new Intent(activity, GifService.class);
            ClipData clip = null;
            JSArray keys = new JSArray();
            for (int i=0; i<batch.length(); i++) {
                Uri input = selection[i];
                if (input == null || !"content".equals(input.getScheme())) throw new IllegalArgumentException();
                if (clip == null) clip = ClipData.newRawUri("video", input);
                else clip.addItem(new ClipData.Item(input));
                String id = UUID.randomUUID().toString();
                batch.getJSONObject(i).put("jobId", id);
                keys.put(id);
            }
            intent.setClipData(clip);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            intent.putExtra("batch", batch.toString());
            activity.startForegroundService(intent);
            call.resolve(new JSObject().put("keys", keys));
            if (Build.VERSION.SDK_INT >= 33 && !activity.getPreferences(0).getBoolean("asked",false)) {
                activity.getPreferences(0).edit().putBoolean("asked",true).apply();
                activity.runOnUiThread(() -> {
                    if (!activity.isFinishing() && !activity.isDestroyed())
                        activity.requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, 771);
                });
            }
        } catch (Exception ex) {
            call.reject("无法添加任务，请重新选择视频。");
        }
    }

    @PluginMethod public void retry(PluginCall call) {
        try {
            String old=call.getString("jobId","");
            JSObject job=GifService.retryJob(getContext(),old);
            Uri uri=Uri.parse(job.getString("sourceUri"));
            try(android.os.ParcelFileDescriptor fd=getContext().getContentResolver().openFileDescriptor(uri,"r")) {
                if(fd==null) throw new IllegalStateException();
            }
            String id=UUID.randomUUID().toString();
            if("gif".equals(job.optString("kind"))) {
                File input=GifService.copyInput(getContext(),id);
                Files.copy(new File(uri.getPath()).toPath(),input.toPath(),StandardCopyOption.REPLACE_EXISTING);
                uri=Uri.fromFile(input);
            }
            job.put("jobId",id).put("retryFrom",old);
            Intent intent=new Intent(getContext(),GifService.class);
            intent.setClipData(ClipData.newRawUri("video",uri));
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            intent.putExtra("batch",new JSONArray().put(job).toString());
            getContext().startForegroundService(intent);
            call.resolve(new JSObject().put("jobId",id));
        } catch(Exception error) { call.reject("原视频无法读取，请重新选择视频。", "SOURCE_MISSING"); }
    }

    @PluginMethod public void status(PluginCall call) {
        call.resolve(new JSObject().put("jobs", GifService.snapshot(getContext())));
    }
    @PluginMethod public void dismiss(PluginCall call) {
        GifService.dismiss(getContext(), call.getString("jobId",""));
        call.resolve();
    }
}
