from pathlib import Path
p=Path('android/app/src/main/java/com/framegif/studio')
f=p/'MainActivity.java';s=f.read_text().replace('import android.os.Bundle;','''import android.os.Bundle;
import android.content.Intent;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import java.util.ArrayList;''');s=s.replace('''    volatile Uri[] selection = new Uri[0];''','''    volatile Uri[] selection = new Uri[0];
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
        });''');start=s.index('                return super.onShowFileChooser');end=s.index('\n            }',start);s=s[:start]+'''                if(pickerReply!=null) pickerReply.onReceiveValue(null);
                pickerReply=reply;
                Intent picker=new Intent(Intent.ACTION_OPEN_DOCUMENT).setType("video/*")
                    .addCategory(Intent.CATEGORY_OPENABLE).putExtra(Intent.EXTRA_ALLOW_MULTIPLE,true)
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION|Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
                try { videoPicker.launch(picker); } catch(RuntimeException error) { pickerReply=null; reply.onReceiveValue(null); }
                return true;'''+s[end:];f.write_text(s)
f=p/'GifQueuePlugin.java';s=f.read_text().replace('selection.length != batch.length()','(!batch.optJSONObject(0).optBoolean("preview") && selection.length != batch.length())');pos=s.index('    @PluginMethod public void status');s=s[:pos]+'''    @PluginMethod public void retry(PluginCall call) {
        try {
            String old=call.getString("jobId","");
            JSObject job=GifService.retryJob(getContext(),old);
            Uri uri=Uri.parse(job.getString("sourceUri"));
            try(android.os.ParcelFileDescriptor fd=getContext().getContentResolver().openFileDescriptor(uri,"r")) {
                if(fd==null) throw new IllegalStateException();
            }
            String id=UUID.randomUUID().toString();
            job.put("jobId",id).put("retryFrom",old);
            Intent intent=new Intent(getContext(),GifService.class);
            intent.setClipData(ClipData.newRawUri("video",uri));
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            intent.putExtra("batch",new JSONArray().put(job).toString());
            getContext().startForegroundService(intent);
            call.resolve(new JSObject().put("jobId",id));
        } catch(Exception error) { call.reject("原视频无法读取，请重新选择视频。", "SOURCE_MISSING"); }
    }

'''+s[pos:];f.write_text(s)
