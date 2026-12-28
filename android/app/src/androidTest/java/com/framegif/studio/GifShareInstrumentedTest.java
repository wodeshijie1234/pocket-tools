package com.framegif.studio;
import static org.junit.Assert.*;
import android.content.*;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.provider.OpenableColumns;
import androidx.core.content.FileProvider;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import org.junit.Test;
import org.junit.runner.RunWith;
import java.io.*;
import java.util.*;

/** Runs on a device, using its actual FileProvider and MediaProvider. */
@RunWith(AndroidJUnit4.class)
public class GifShareInstrumentedTest {
    @Test public void gifBytesMetadataAndGrants() throws Exception {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        File folder = new File(context.getCacheDir(), "framegif/share-test");
        assertTrue(folder.isDirectory() || folder.mkdirs());
        File source = new File(folder, "中文 视频-表情.gif");
        byte[] data;
        try (InputStream in = InstrumentationRegistry.getInstrumentation().getContext().getAssets().open("share-fixture.gif")) {
            data = readBytes(in);
        }
        try (OutputStream out = new FileOutputStream(source)) { out.write(data); }
        ContentResolver resolver = context.getContentResolver();
        Uri media = null;
        try {
            assertEquals(source.getCanonicalFile(), GifFileValidation.validate(context.getCacheDir(), source.getPath()));
            Uri image = FileProvider.getUriForFile(context, context.getPackageName()+".gifimages", source);
            Uri file = FileProvider.getUriForFile(context, context.getPackageName()+".giffiles", source);
            checkMetadata(resolver, image, "image/gif", data);
            checkMetadata(resolver, file, "application/octet-stream", data);
            for (boolean asFile : new boolean[]{false,true}) for (int count : new int[]{1,3}) {
                ArrayList<Uri> uris = new ArrayList<>();
                for (int i=0;i<count;i++) uris.add(asFile?file:image);
                Intent send = GifShareIntent.create(uris, asFile);
                String mime = asFile?"application/octet-stream":"image/gif";
                assertEquals(mime,send.getType());
                assertEquals(count,send.getClipData().getItemCount());
                assertTrue(send.getClipData().getDescription().hasMimeType(mime));
                assertTrue((send.getFlags() & Intent.FLAG_GRANT_READ_URI_PERMISSION)!=0);
                assertEquals(count==1?Intent.ACTION_SEND:Intent.ACTION_SEND_MULTIPLE,send.getAction());
            }
            if (Build.VERSION.SDK_INT>=29) {
                media = GifShareMediaStore.publish(context,source);
                checkMetadata(resolver,media,"image/gif",data);
                assertEquals("media",media.getAuthority());
                assertEquals(media,GifShareMediaStore.publish(context,source));
                resolver.delete(media,null,null);
                Uri removed=media;
                media=GifShareMediaStore.publish(context,source);
                assertNotEquals(removed,media);
                checkMetadata(resolver,media,"image/gif",data);
            }
        } finally {
            if(media!=null)resolver.delete(media,null,null);
            source.delete();
        }
    }
    private static byte[] readBytes(InputStream input) throws IOException {
        ByteArrayOutputStream output=new ByteArrayOutputStream();
        byte[] buffer=new byte[8192];int n;
        while((n=input.read(buffer))!=-1)output.write(buffer,0,n);
        return output.toByteArray();
    }
    private void checkMetadata(ContentResolver resolver,Uri uri,String mime,byte[] expected) throws Exception {
        assertEquals(mime,resolver.getType(uri));
        try(Cursor row=resolver.query(uri,new String[]{OpenableColumns.DISPLAY_NAME,OpenableColumns.SIZE},null,null,null)) {
            assertNotNull(row);assertTrue(row.moveToFirst());assertTrue(row.getString(0).endsWith(".gif"));assertEquals(expected.length,row.getLong(1));
        }
        try(InputStream input=resolver.openInputStream(uri)){assertNotNull(input);assertArrayEquals(expected,readBytes(input));}
    }
}
