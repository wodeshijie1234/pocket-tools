package com.framegif.studio;

import android.net.Uri;
import androidx.core.content.FileProvider;

/** Presents the unchanged GIF as a file attachment to receiving applications. */
public class GifFileShareProvider extends FileProvider {
    @Override public String getType(Uri uri) {
        return "application/octet-stream";
    }
}
