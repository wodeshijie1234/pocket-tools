package com.framegif.studio;
import android.content.ClipData;
import android.content.ClipDescription;
import android.content.Intent;
import android.net.Uri;
import java.util.ArrayList;
final class GifShareIntent {
    static Intent create(ArrayList<Uri> uris, boolean originalFile) {
        if (uris.isEmpty()) throw new IllegalArgumentException("No GIF files");
        String mime = originalFile ? "application/octet-stream" : "image/gif";
        Intent send = new Intent(uris.size() == 1 ? Intent.ACTION_SEND : Intent.ACTION_SEND_MULTIPLE);
        send.setType(mime);
        if (uris.size() == 1) send.putExtra(Intent.EXTRA_STREAM, uris.get(0));
        else send.putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris);
        ClipData clip = new ClipData(new ClipDescription("GIF", new String[]{mime}), new ClipData.Item(uris.get(0)));
        for (int i = 1; i < uris.size(); i++) clip.addItem(new ClipData.Item(uris.get(i)));
        send.setClipData(clip);
        send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        return send;
    }
}
