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
            Bitmap bitmap = null;
            TextRecognizer recognizer = null;
            try {
                byte[] bytes = Base64.decode(b64, Base64.DEFAULT);
                BitmapFactory.Options bounds = new BitmapFactory.Options();
                bounds.inJustDecodeBounds = true;
                BitmapFactory.decodeByteArray(bytes, 0, bytes.length, bounds);
                if (bounds.outWidth <= 0 || bounds.outHeight <= 0) {
                    call.resolve(err("图片无法解码"));
                    return;
                }
                // Downscale to ~1600px longest edge: ML Kit accuracy plateaus well before that, speed & memory win.
                int maxSide = Math.max(bounds.outWidth, bounds.outHeight);
                int sample = 1;
                while (maxSide / (sample * 2) >= 1600) sample *= 2;
                BitmapFactory.Options o2 = new BitmapFactory.Options();
                o2.inSampleSize = sample;
                o2.inPreferredConfig = Bitmap.Config.ARGB_8888;
                bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.length, o2);
                if (bitmap == null) {
                    call.resolve(err("图片无法解码"));
                    return;
                }
                final Bitmap finalBmp = bitmap;
                final TextRecognizer finalRec = TextRecognition.getClient(new ChineseTextRecognizerOptions.Builder().build());
                recognizer = finalRec;
                InputImage image = InputImage.fromBitmap(finalBmp, 0);
                finalRec.process(image)
                        .addOnSuccessListener(visionText -> {
                            try {
                                JSObject ret = new JSObject();
                                ret.put("ok", true);
                                ret.put("text", visionText == null ? "" : visionText.getText());
                                call.resolve(ret);
                            } catch (Throwable t) {
                                call.resolve(err("结果处理失败"));
                            } finally {
                                try { finalRec.close(); } catch (Throwable ignored) {}
                                try { if (!finalBmp.isRecycled()) finalBmp.recycle(); } catch (Throwable ignored) {}
                            }
                        })
                        .addOnFailureListener(e -> {
                            try {
                                String msg = e == null || e.getMessage() == null ? "识别失败" : e.getMessage();
                                call.resolve(err(msg));
                            } finally {
                                try { finalRec.close(); } catch (Throwable ignored) {}
                                try { if (!finalBmp.isRecycled()) finalBmp.recycle(); } catch (Throwable ignored) {}
                            }
                        });
            } catch (Throwable t) {
                try { if (recognizer != null) recognizer.close(); } catch (Throwable ignored) {}
                try { if (bitmap != null && !bitmap.isRecycled()) bitmap.recycle(); } catch (Throwable ignored) {}
                String msg = t.getMessage();
                call.resolve(err("图片识字引擎异常：" + (msg == null || msg.trim().isEmpty() ? t.getClass().getSimpleName() : msg)));
            }
        });
    }

    private static JSObject err(String msg) {
        JSObject ret = new JSObject();
        ret.put("ok", false);
        ret.put("error", msg);
        return ret;
    }
}
