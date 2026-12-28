package com.framegif.studio;
import android.net.Uri;
import androidx.core.content.FileProvider;
/** Explicit GIF type even when filenames contain spaces or non-ASCII characters. */
public class GifImageShareProvider extends FileProvider {
    @Override public String getType(Uri uri) { return "image/gif"; }
}
