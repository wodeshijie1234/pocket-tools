package com.framegif.studio;

/** Monotonic times only. A rejected interval must never contribute even pre-roll to the next utterance. */
final class VoiceCapturePolicy {
    static final long TAIL_MS = 800;
    static final long MAX_UTTERANCE_MS = 30000;
    /** 扬声器外放期间主动聆听单段上限：6 秒强制切段送检/校准，杜绝连续视频外放卡死在「正在收音…」。 */
    static final long ACTIVE_MEDIA_MAX_UTTERANCE_MS = 6000;
    /** overrun 状态最长等待静音时间：超过即强制复位并重校底噪，绝不永久死等静音。 */
    static final long OVERRUN_MAX_WAIT_MS = 1200;
    static final long FOCUS_LIMIT_MS = 40000;
    static final long END_PAUSE_MS = 768;
    /** 主动点语音球/唤醒后收音：0.80 秒句末停顿，兼顾自然换气不截断与快速响应。 */
    static final long ACTIVE_END_PAUSE_MS = 800;
    private long blockedUntil;
    private long focusStart = -1;
    private long lastDuckAttemptMs = -1;
    private boolean mayPause;
    private final boolean duckOnly;

    VoiceCapturePolicy(boolean manual) { this(manual, false); }
    VoiceCapturePolicy(boolean manual, boolean duckOnly) {
        this.mayPause = manual;
        this.duckOnly = duckOnly;
    }

    // Remember the working source for consecutive utterances, separately for
    // foreground commands and wake-word detection. No device preference is persisted.
    static final class InputRoute {
        private final int primary, secondary;
        private volatile int preferred;

        InputRoute(int primary, int secondary) {
            this.primary = preferred = primary;
            this.secondary = secondary;
        }

        int preferred() { return preferred; }
        int other(int source) { return source == primary ? secondary : primary; }
        void signal(int source) { preferred = source; }
        void failed(int source) { preferred = other(source); }
    }

    boolean requestPause(long now, boolean playing) {
        if (duckOnly) {
            if (!playing) return false;
            if (focusStart >= 0) return false;
            if (lastDuckAttemptMs >= 0 && now - lastDuckAttemptMs < 3000L) return false;
            lastDuckAttemptMs = now;
            focusStart = now;
            return true;
        }
        if (!mayPause) return false;
        mayPause = false; // only on entry, never when the user starts another player later
        if (playing) focusStart = now;
        return playing;
    }

    boolean releasePause(long now, boolean playing, boolean speaking) {
        if (focusStart < 0) return false;
        long age = now - focusStart;
        if (duckOnly) {
            if (age < (playing ? FOCUS_LIMIT_MS : 2500L)) return false;
            focusStart = -1;
            return true;
        }
        if (age < (playing ? 1500 : speaking ? FOCUS_LIMIT_MS : 8500)) return false;
        focusStart = -1;
        return true;
    }

    void clearFocusTracking() {
        focusStart = -1;
    }

    synchronized void onPlayback(long now) {
        blockedUntil = Math.max(blockedUntil, now + TAIL_MS);
    }

    synchronized boolean blocked(long now, boolean playing) {
        if (playing) onPlayback(now);
        return now < blockedUntil;
    }

    static boolean complete(long pcmMs, long pauseMs, boolean manualEnd) {
        return complete(pcmMs, pauseMs, manualEnd, END_PAUSE_MS);
    }

    static boolean complete(long pcmMs, long pauseMs, boolean manualEnd, long endPauseMs) {
        return pcmMs < MAX_UTTERANCE_MS && (manualEnd || pauseMs >= endPauseMs);
    }

    /** Match custom wake phrase(s) (comma/space separated, punctuation, prefix filler & common homophone tolerant). */
    static String matchWakeWord(String raw, String wakeWordPhrase) {
        if (raw == null || raw.isEmpty() || wakeWordPhrase == null || wakeWordPhrase.isEmpty()) return null;
        String[] phrases = wakeWordPhrase.split("[,，、;；\\s]+");
        // Strip punctuation/spaces while keeping index map back to original raw string
        StringBuilder norm = new StringBuilder();
        int[] mapIdx = new int[raw.length() + 1];
        for (int i = 0; i < raw.length(); i++) {
            char c = raw.charAt(i);
            if (" \t\r\n，,。！!？?：:、·~—-".indexOf(c) >= 0) continue;
            mapIdx[norm.length()] = i;
            norm.append(Character.toLowerCase(c));
        }
        mapIdx[norm.length()] = raw.length();
        String normStr = norm.toString();
        // Homophone normalization for default wake word "小袋" (ASR frequent homophones)
        String normHomo = normStr
                .replace("小代", "小袋")
                .replace("小带", "小袋")
                .replace("晓袋", "小袋")
                .replace("小戴", "小袋")
                .replace("小呆", "小袋")
                .replace("小待", "小袋")
                .replace("小贷", "小袋")
                .replace("小黛", "小袋")
                .replace("小大", "小袋")
                .replace("消袋", "小袋")
                .replace("校袋", "小袋")
                .replace("晓代", "小袋")
                .replace("小德", "小袋")
                .replace("小得", "小袋")
                .replace("小豆", "小袋")
                .replaceAll("口袋(?!妖怪|影院|工具|助手)", "小袋");
        int bestEnd = -1;
        int bestLen = 0;
        for (String p : phrases) {
            String cleanP = p == null ? "" : p.replaceAll("[\\s，,。！!？?：:、·~—\\-]+", "").toLowerCase(java.util.Locale.ROOT);
            if (cleanP.isEmpty()) continue;
            int idx = findWithinPrefix(normStr, cleanP, 4);
            if (idx < 0) idx = findWithinPrefix(normHomo, cleanP, 4);
            if (idx >= 0 && cleanP.length() > bestLen) {
                bestLen = cleanP.length();
                bestEnd = idx + cleanP.length();
            }
            // 通用自定义唤醒词容错：长度 >= 3 时允许 1 个同音错字（如「贾维斯」识别成「加维斯」、「你好口袋」识别成「你好口带」）
            if (bestEnd < 0 && cleanP.length() >= 3 && normHomo.length() >= cleanP.length()) {
                int maxStart = Math.min(4, normHomo.length() - cleanP.length());
                for (int st = 0; st <= maxStart; st++) {
                    int same = 0;
                    for (int j = 0; j < cleanP.length(); j++) {
                        if (normHomo.charAt(st + j) == cleanP.charAt(j)) same++;
                    }
                    if (same >= cleanP.length() - 1) {
                        bestLen = cleanP.length();
                        bestEnd = st + cleanP.length();
                        break;
                    }
                }
            }
            // 叠词唤醒词（如「小袋小袋」）：若 VAD 截掉首音节只识别到单次「小袋」，且整句就是「小袋」或紧跟其他内容（非「小袋子」）时放行
            if (bestEnd < 0 && cleanP.length() >= 4 && cleanP.length() % 2 == 0) {
                String half = cleanP.substring(0, cleanP.length() / 2);
                if (cleanP.equals(half + half)) {
                    int hIdx = findWithinPrefix(normHomo, half, 2);
                    if (hIdx >= 0) {
                        int hEnd = hIdx + half.length();
                        boolean isBagWord = hEnd < normHomo.length() && normHomo.charAt(hEnd) == '子';
                        if (!isBagWord && (hEnd == normHomo.length() || hEnd + 2 <= normHomo.length())) {
                            bestLen = half.length();
                            bestEnd = hEnd;
                        }
                    }
                }
            }
        }
        if (bestEnd < 0) return null;
        return raw.substring(mapIdx[Math.min(bestEnd, normStr.length())])
                .replaceFirst("^[\\s，,。！!？?：:、·~—\\-]+", "")
                .trim();
    }

    private static int findWithinPrefix(String haystack, String needle, int maxOffset) {
        int idx = haystack.indexOf(needle);
        return (idx >= 0 && idx <= maxOffset) ? idx : -1;
    }
}
