package com.framegif.studio;

/** Monotonic times only. A rejected interval must never contribute even pre-roll to the next utterance. */
final class VoiceCapturePolicy {
    static final long TAIL_MS = 800;
    static final long MAX_UTTERANCE_MS = 30000;
    static final long FOCUS_LIMIT_MS = 40000;
    static final long END_PAUSE_MS = 768;
    /** 主动点语音球/唤醒后收音：放宽句中换气停顿至 1.25 秒，避免长指令被截断成半句。 */
    static final long ACTIVE_END_PAUSE_MS = 1250;
    private long blockedUntil;
    private long focusStart = -1;
    private boolean mayPause;

    VoiceCapturePolicy(boolean manual) { mayPause = manual; }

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
        if (!mayPause) return false;
        mayPause = false; // only on entry, never when the user starts another player later
        if (playing) focusStart = now;
        return playing;
    }

    boolean releasePause(long now, boolean playing, boolean speaking) {
        if (focusStart < 0) return false;
        long age = now - focusStart;
        if (age < (playing ? 1500 : speaking ? FOCUS_LIMIT_MS : 8500)) return false;
        focusStart = -1;
        return true;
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

    /** Match custom wake phrase(s) (comma/space separated, punctuation & common homophone tolerant). */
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
        // Homophone normalization for default wake word "小袋"
        String normHomo = normStr
                .replace("小代", "小袋")
                .replace("小带", "小袋")
                .replace("晓袋", "小袋")
                .replace("小戴", "小袋");
        int matched = 0;
        for (String p : phrases) {
            String cleanP = p == null ? "" : p.replaceAll("[\\s，,。！!？?：:、·~—\\-]+", "").toLowerCase(java.util.Locale.ROOT);
            if (cleanP.length() > matched && (normStr.startsWith(cleanP) || normHomo.startsWith(cleanP))) {
                matched = cleanP.length();
            }
        }
        return matched == 0 ? null : raw.substring(mapIdx[matched]).trim();
    }
}
