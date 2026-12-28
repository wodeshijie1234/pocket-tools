package com.framegif.studio;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.util.Base64;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import com.google.mlkit.vision.common.InputImage;
import com.google.mlkit.vision.text.TextRecognition;
import com.google.mlkit.vision.text.TextRecognizer;
import com.google.mlkit.vision.text.chinese.ChineseTextRecognizerOptions;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Fully on-device OCR (ML Kit Chinese bundled model — works offline, zero cost).
 * Input: imageBase64 (jpeg/png). Output: full recognized text.
 */
@CapacitorPlugin(name = "Ocr")
public class OcrPlugin extends Plugin {
    private static final ExecutorService OCR_EXEC = Executors.newSingleThreadExecutor();

    @PluginMethod
    public void recognizeText(PluginCall call) {
        final String b64 = call.getString("imageBase64", "");
        if (b64 == null || b64.trim().isEmpty()) {
            call.resolve(err("图片内容为空"));
            return;
        }
        OCR_EXEC.execute(() -> {
            byte[] bytes;
            try {
                bytes = Base64.decode(b64, Base64.DEFAULT);
            } catch (Throwable t) {
                call.resolve(err("图片解码失败"));
                return;
            }
            BitmapFactory.Options bounds = new BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            BitmapFactory.decodeByteArray(bytes, 0, bytes.length, bounds);
            if (bounds.outWidth <= 0 || bounds.outHeight <= 0) {
                call.resolve(err("图片无法解码"));
                return;
            }
            // Downscale to ~1600px longest edge: ML Kit accuracy plateaus well before that, speed wins.
            int maxSide = Math.max(bounds.outWidth, bounds.outHeight);
            int sample = 1;
            while (maxSide / (sample * 2) >= 1600) sample *= 2;
            BitmapFactory.Options o2 = new BitmapFactory.Options();
            o2.inSampleSize = sample;
            final Bitmap bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.length, o2);
            if (bitmap == null) {
                call.resolve(err("图片无法解码"));
                return;
            }
            final TextRecognizer recognizer =
                    TextRecognition.getClient(new ChineseTextRecognizerOptions.Builder().build());
            InputImage image = InputImage.fromBitmap(bitmap, 0);
            recognizer.process(image)
                    .addOnSuccessListener(visionText -> {
                        JSObject ret = new JSObject();
                        ret.put("ok", true);
                        ret.put("text", visionText == null ? "" : visionText.getText());
                        recognizer.close();
                        if (!bitmap.isRecycled()) bitmap.recycle();
                        call.resolve(ret);
                    })
                    .addOnFailureListener(e -> {
                        recognizer.close();
                        if (!bitmap.isRecycled()) bitmap.recycle();
                        JSObject ret = new JSObject();
                        ret.put("ok", false);
                        ret.put("error", e.getMessage() == null ? "识别失败" : e.getMessage());
                        call.resolve(ret);
                    });
        });
    }

    private static JSObject err(String msg) {
        JSObject ret = new JSObject();
        ret.put("ok", false);
        ret.put("error", msg);
        return ret;
    }
}
