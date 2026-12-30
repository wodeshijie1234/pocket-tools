package com.framegif.studio;

import android.content.Context;
import android.content.res.AssetManager;
import android.util.Log;

import com.k2fsa.sherpa.onnx.FeatureConfig;
import com.k2fsa.sherpa.onnx.KeywordSpotter;
import com.k2fsa.sherpa.onnx.KeywordSpotterConfig;
import com.k2fsa.sherpa.onnx.KeywordSpotterResult;
import com.k2fsa.sherpa.onnx.OnlineModelConfig;
import com.k2fsa.sherpa.onnx.OnlineStream;
import com.k2fsa.sherpa.onnx.OnlineTransducerModelConfig;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.Map;
import java.util.Set;

/**
 * 本地离线流式语音唤醒引擎（Sherpa-ONNX Zipformer WenetSpeech 3.3M INT8）：
 * - 100% 离线运行，0 流量、0 听写费用、~50-150ms 秒级唤醒；
 * - 内置 20,915 字汉字→声母/韵母拼音表，支持用户在设置中随时自定义任意中文唤醒词（免训练即改即生效）；
 * - 若设备非 arm64 或初始化失败，安全降级回现有云端待命路径，绝不崩溃。
 */
final class SherpaKwsEngine {
    private static final String TAG = "SherpaKws";
    private static final String ASSET_DIR = "sherpa-kws";
    private static volatile SherpaKwsEngine sInstance = null;
    private static final Object LOCK = new Object();

    private final KeywordSpotter spotter;
    private final Map<Character, String> hanziMap;
    private final int sensitivityLevel;
    private volatile boolean released = false;

    private SherpaKwsEngine(KeywordSpotter spotter, Map<Character, String> hanziMap, int sensitivityLevel) {
        this.spotter = spotter;
        this.hanziMap = hanziMap;
        this.sensitivityLevel = sensitivityLevel;
    }

    static SherpaKwsEngine getOrInit(Context ctx, int sensitivityLevel) {
        if (ctx == null) return null;
        int lvl = Math.max(0, Math.min(2, sensitivityLevel));
        SherpaKwsEngine cur = sInstance;
        if (cur != null && !cur.released && cur.sensitivityLevel == lvl) {
            return cur;
        }
        synchronized (LOCK) {
            cur = sInstance;
            if (cur != null && !cur.released && cur.sensitivityLevel == lvl) {
                return cur;
            }
            Map<Character, String> map = (cur != null && cur.hanziMap != null) ? cur.hanziMap : loadHanziMap(ctx.getAssets());
            if (cur != null) {
                cur.releaseQuietly();
                sInstance = null;
            }
            // 原生崩溃防死循环保险丝：若上次在 native KeywordSpotter 初始化期间异常退出，本次直接跳过离线引擎回落云端，绝不导致 App 进不去
            android.content.SharedPreferences guardPrefs = ctx.getApplicationContext()
                    .getSharedPreferences("pocket_kws_guard", Context.MODE_PRIVATE);
            int curVer = 0;
            try { curVer = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0).versionCode; } catch (Throwable ignored) {}
            if (guardPrefs.getInt("failed_ver", -1) == curVer && guardPrefs.getBoolean("init_crash", false)) {
                Log.w(TAG, "Skipping Sherpa-ONNX KWS due to previous native init crash on versionCode=" + curVer);
                return null;
            }
            guardPrefs.edit().putInt("failed_ver", curVer).putBoolean("init_crash", true).commit();
            try {
                long t0 = android.os.SystemClock.elapsedRealtime();
                AssetManager am = ctx.getApplicationContext().getAssets();

                FeatureConfig feat = new FeatureConfig();
                feat.setSampleRate(VoiceSegmenter.SAMPLE_RATE);
                feat.setFeatureDim(80);

                OnlineTransducerModelConfig transducer = new OnlineTransducerModelConfig();
                transducer.setEncoder(ASSET_DIR + "/encoder.int8.onnx");
                transducer.setDecoder(ASSET_DIR + "/decoder.onnx");
                transducer.setJoiner(ASSET_DIR + "/joiner.int8.onnx");

                OnlineModelConfig model = new OnlineModelConfig();
                model.setTransducer(transducer);
                model.setTokens(ASSET_DIR + "/tokens.txt");
                model.setNumThreads(2);
                model.setProvider("cpu");
                model.setDebug(false);

                KeywordSpotterConfig cfg = new KeywordSpotterConfig();
                cfg.setFeatConfig(feat);
                cfg.setModelConfig(model);
                cfg.setMaxActivePaths(4);
                cfg.setKeywordsFile(ASSET_DIR + "/keywords.txt");
                cfg.setNumTrailingBlanks(1);
                // 灵敏度档位映射：0=灵敏，1=均衡，2=强抗干扰
                if (lvl == 0) {
                    cfg.setKeywordsScore(1.8f);
                    cfg.setKeywordsThreshold(0.18f);
                } else if (lvl == 2) {
                    cfg.setKeywordsScore(1.25f);
                    cfg.setKeywordsThreshold(0.33f);
                } else {
                    cfg.setKeywordsScore(1.5f);
                    cfg.setKeywordsThreshold(0.25f);
                }

                KeywordSpotter ks = new KeywordSpotter(am, cfg);
                guardPrefs.edit().putBoolean("init_crash", false).apply();
                SherpaKwsEngine engine = new SherpaKwsEngine(ks, map, lvl);
                sInstance = engine;
                Log.i(TAG, "Sherpa-ONNX KWS initialized in " + (android.os.SystemClock.elapsedRealtime() - t0)
                        + "ms (lvl=" + lvl + ", dict=" + map.size() + ")");
                return engine;
            } catch (Throwable t) {
                guardPrefs.edit().putBoolean("init_crash", false).apply();
                Log.w(TAG, "Sherpa-ONNX KWS unavailable, fallback to cloud standby: " + t.getMessage());
                return null;
            }
        }
    }

    private static Map<Character, String> loadHanziMap(AssetManager am) {
        Map<Character, String> map = new HashMap<>(24576);
        try (BufferedReader br = new BufferedReader(
                new InputStreamReader(am.open(ASSET_DIR + "/hanzi-pinyin.txt"), StandardCharsets.UTF_8))) {
            String line;
            while ((line = br.readLine()) != null) {
                int tab = line.indexOf('\t');
                if (tab == 1 && line.length() > 2) {
                    map.put(line.charAt(0), line.substring(2).trim());
                }
            }
        } catch (Throwable t) {
            Log.w(TAG, "Failed to load hanzi-pinyin.txt: " + t.getMessage());
        }
        return map;
    }

    /** 将用户配置的中文唤醒词（支持逗号/空格分隔多词）转为 Sherpa-ONNX tokens 规格字符串。 */
    static String buildKeywordsSpec(String rawPhrases, Map<Character, String> dict) {
        if (rawPhrases == null || rawPhrases.trim().isEmpty() || dict == null || dict.isEmpty()) return "";
        String[] parts = rawPhrases.split("[,，、;；\\s]+");
        Set<String> lines = new LinkedHashSet<>();
        for (String p : parts) {
            String clean = p == null ? "" : p.replaceAll("[\\s，,。！!？?：:、·~—\\-]+", "").trim();
            if (clean.length() < 2) continue;
            StringBuilder toks = new StringBuilder();
            int matchedChars = 0;
            for (int i = 0; i < clean.length(); i++) {
                String py = dict.get(clean.charAt(i));
                if (py == null || py.isEmpty()) {
                    matchedChars = 0;
                    break;
                }
                if (toks.length() > 0) toks.append(' ');
                toks.append(py);
                matchedChars++;
            }
            if (matchedChars >= 2) {
                lines.add(toks + " @" + clean);
            }
        }
        if (lines.isEmpty()) return "";
        StringBuilder out = new StringBuilder();
        for (String l : lines) {
            if (out.length() > 0) out.append('\n');
            out.append(l);
        }
        return out.toString();
    }

    boolean isReady() {
        return !released && spotter != null;
    }

    OnlineStream createStream(String wakeWordPhrase) {
        if (!isReady()) return null;
        String spec = buildKeywordsSpec(wakeWordPhrase, hanziMap);
        if (spec.isEmpty()) return null;
        try {
            return spotter.createStream(spec);
        } catch (Throwable t) {
            Log.w(TAG, "createStream failed for spec=[" + spec + "]: " + t.getMessage());
            return null;
        }
    }

    void resetStream(OnlineStream stream) {
        if (!isReady() || stream == null) return;
        try { spotter.reset(stream); } catch (Throwable ignored) {}
    }

    /** 喂入 16kHz PCM 帧并即时检测唤醒词；命中返回唤醒词文本，未命中返回 null。 */
    String feedAndDetect(OnlineStream stream, short[] pcm, int len) {
        if (!isReady() || stream == null || pcm == null || len <= 0) return null;
        try {
            float[] samples = new float[len];
            for (int i = 0; i < len; i++) {
                samples[i] = pcm[i] / 32768.0f;
            }
            stream.acceptWaveform(samples, VoiceSegmenter.SAMPLE_RATE);
            while (spotter.isReady(stream)) {
                spotter.decode(stream);
            }
            KeywordSpotterResult res = spotter.getResult(stream);
            if (res != null) {
                String kw = res.getKeyword();
                if (kw != null && !kw.trim().isEmpty()) {
                    spotter.reset(stream);
                    return kw.trim();
                }
            }
        } catch (Throwable t) {
            Log.w(TAG, "feedAndDetect error: " + t.getMessage());
        }
        return null;
    }

    private void releaseQuietly() {
        released = true;
        try {
            if (spotter != null) spotter.release();
        } catch (Throwable ignored) {}
    }
}
