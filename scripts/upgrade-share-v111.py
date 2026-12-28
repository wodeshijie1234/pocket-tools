from pathlib import Path
p=Path('android/app/src/main/java/com/framegif/studio/GifFileSharePlugin.java');s=p.read_text().replace('import java.io.File;','import java.io.File;\nimport java.util.ArrayList;');start=s.index('            Uri source =');end=s.index('            send.addFlags',start);s=s[:start]+'''            JSArray sources=call.getArray("uris");
            if(sources==null) { sources=new JSArray(); sources.put(call.getString("uri", "")); }
            if(sources.length()==0) throw new IllegalArgumentException();
            ArrayList<Uri> uris=new ArrayList<>();
            ClipData clip=null;
            for(int i=0;i<sources.length();i++) {
                Uri source=Uri.parse(sources.getString(i));
                if(!"file".equals(source.getScheme()) || source.getPath()==null) throw new IllegalArgumentException();
                File file=GifFileValidation.validate(getContext().getCacheDir(),source.getPath());
                Uri shared=FileProvider.getUriForFile(getContext(),getContext().getPackageName()+".giffiles",file);
                uris.add(shared);
                if(clip==null) clip=ClipData.newUri(getContext().getContentResolver(),file.getName(),shared);
                else clip.addItem(new ClipData.Item(shared));
            }
            Intent send=new Intent(uris.size()==1 ? Intent.ACTION_SEND : Intent.ACTION_SEND_MULTIPLE);
            send.setType("application/octet-stream");
            if(uris.size()==1) send.putExtra(Intent.EXTRA_STREAM,uris.get(0));
            else send.putParcelableArrayListExtra(Intent.EXTRA_STREAM,uris);
            send.setClipData(clip);
'''+s[end:];p.write_text(s)
# Stay within the existing trim behavior for this release.
p=Path('android-ui/src/main.js');s=p.read_text().replace('const trimMax = mediaDuration.toFixed(1);','const trimMax = Math.min(mediaDuration,20).toFixed(1);').replace('Math.max(Number(endRange.value)-20,Math.min(val, maxStart))','Math.min(val, maxStart)').replace('Math.min(Number(startRange.value)+20,Math.max(minEnd, val))','Math.max(minEnd, val)');p.write_text(s)
