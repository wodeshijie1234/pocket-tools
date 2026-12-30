package com.framegif.studio;

import java.io.ByteArrayOutputStream;
import java.util.ArrayDeque;

/** 16 kHz mono input. Only a clean pause or an explicit finish can yield PCM for transcription. */
final class VoiceSegmenter {
    static final int SAMPLE_RATE = 16000;
    enum Event { NONE, READY, MEDIA, START, END, TOO_LONG, REJECT, MIC_SILENT }

    private final ByteArrayOutputStream pcm = new ByteArrayOutputStream(65536);
    private final ArrayDeque<byte[]> preRoll = new ArrayDeque<>();
    private final boolean bargeIn;
    private final boolean activeCommand;
    private final long endPauseMs;
    private final long maxUtteranceMs;
    private AgentRules.VoiceGate gate;
    private boolean blocked, speaking, overrun, hasSignal, ready, mediaActiveDuringSpeech;
    private static final int FRAME_MS = 64;
    private static final int MAX_ONSET_GAP_MS = 128;
    private static final double INITIAL_FLOOR = 14;
    private int voiced, warmupFrames;
    private long silenceMs, speechMs, zeroMs, onsetGapMs, onsetSpanMs, overrunMs;
    private double floor = INITIAL_FLOOR, peak, max, sum, rms, lastZcr;
    private boolean lastBroadband;
    private int totalFrames, nonZeroFrames;
    private String lastRejectReason = "";

    VoiceSegmenter(boolean bargeIn) { this(bargeIn, false); }
    VoiceSegmenter(boolean bargeIn, boolean activeCommand) {
        this.bargeIn = bargeIn;
        this.activeCommand = activeCommand;
        this.endPauseMs = activeCommand ? VoiceCapturePolicy.ACTIVE_END_PAUSE_MS : 640L;
        // 待命唤醒词最长只录 5 秒（够说完唤醒词+短句），大幅缩短上传体积、杜绝嘈杂环境长录超时
        this.maxUtteranceMs = (!activeCommand && !bargeIn) ? 5000L : VoiceCapturePolicy.MAX_UTTERANCE_MS;
    }
    boolean speaking() { return speaking; }
    double level() { return rms; }
    double floorLevel() { return floor; }
    double maxLevel() { return max; }
    double avgLevel() { return voiced <= 0 ? 0 : (sum / voiced); }
    double lastZcr() { return lastZcr; }
    long speechDurationMs() { return speechMs; }
    float nonZeroRatio() { return totalFrames <= 0 ? 0f : (float) nonZeroFrames / (float) totalFrames; }
    String lastRejectReason() { return lastRejectReason; }
    long duration() { return pcm.size() * 500L / SAMPLE_RATE; }

    // Show low microphone levels even before the speech detector opens.
    float meter() {
        if (blocked || rms <= 1) return 0f;
        return (float) Math.min(1, Math.log1p(Math.max(0, rms - floor * .75) / 25) / Math.log(61));
    }

    private void clearCandidate() {
        voiced = 0;
        speechMs = onsetGapMs = onsetSpanMs = 0;
        peak = max = sum = 0;
    }

    private void reset() {
        speaking = false;
        mediaActiveDuringSpeech = false;
        silenceMs = zeroMs = 0;
        warmupFrames = 0;
        rms = 0;
        lastBroadband = false;
        floor = INITIAL_FLOOR;
        clearCandidate();
        pcm.reset();
        preRoll.clear();
    }

    private void addVoiced(long ms) {
        max = Math.max(max,rms);
        peak = Math.max(rms,peak*.96+rms*.04);
        sum += rms;
        voiced++;
        speechMs += ms;
    }

    private long activeEndPauseMs(int sensitivity) {
        if (!activeCommand) return endPauseMs;
        return sensitivity <= 0 ? 850L : (sensitivity >= 2 ? 650L : 750L);
    }

    private double activeMinOnset(int sensitivity) {
        return sensitivity <= 0 ? 20.0 : (sensitivity >= 2 ? 55.0 : 32.0);
    }

    private double activeOnsetRatio(int sensitivity) {
        return sensitivity <= 0 ? 1.45 : (sensitivity >= 2 ? 1.95 : 1.65);
    }

    private int lastSensitivity = 1;

    Event accept(short[] frame, int n, int sensitivity, boolean media) {
        return accept(frame, n, sensitivity, media, false);
    }

    Event accept(short[] frame, int n, int sensitivity, boolean media, boolean mediaPlaying) {
        lastSensitivity = Math.max(0, Math.min(2, sensitivity));
        boolean changed = blocked != media;
        if (changed) {
            ready = false;
            blocked = media;
            overrun = false;
            overrunMs = 0;
            reset();
        }
        if (blocked) return changed ? Event.MEDIA : Event.NONE;
        if (!speaking) {
            AgentRules.VoiceGate next = AgentRules.VoiceGate.forLevel(bargeIn ? Math.max(1, sensitivity) : sensitivity);
            if (gate != next) { gate = next; clearCandidate(); }
        }
        long ms = Math.max(1L, n * 1000L / SAMPLE_RATE);
        // Remove DC bias before measuring level and zero crossings. A biased quiet mic
        // otherwise never crosses zero and can turn even loud speech into "silence".
        long total = 0;
        double squares = 0;
        for (int i=0; i<n; i++) {
            total += frame[i];
            squares += (double)frame[i]*frame[i];
        }
        double mean = (double)total/n;
        double lastLevel = rms;
        rms = Math.sqrt(Math.max(0, squares/n - mean*mean));
        totalFrames++;
        if (rms > 1) nonZeroFrames++;
        zeroMs = rms <= 1 ? zeroMs + ms : 0;
        boolean becameReady = !ready && rms > 1;
        if (becameReady) ready = hasSignal = true;
        // A silenced source at startup should be retried promptly. Normal quiet pauses
        // from a working mic with a hardware noise gate must not keep reopening it.
        if (zeroMs >= (hasSignal ? 8000 : 1536) && !speaking) return Event.MIC_SILENT;
        // A steady mains hum or broadband hiss must not start a recording or
        // indefinitely postpone the end of a real one. Keep all samples in the PCM.
        int crossings = 0;
        for (int i=1; i<n; i++) {
            if ((frame[i]>=mean)!=(frame[i-1]>=mean)) crossings++;
        }
        double zcr = (double)crossings/Math.max(1,n-1);
        lastZcr = zcr;
        boolean voiceBand = activeCommand ? (zcr >= .005 && zcr <= .48) : (zcr >= .009 && zcr <= .42);
        // At mic startup the room itself can be louder than the default floor.
        // Learn steady broadband noise from consecutive similar frames, without
        // waiting for a silent calibration period or sacrificing an opening vowel.
        // 中文唤醒词含大量清擦音/送气音（如「小袋」「贾维斯」），待命 ZCR 阈值放宽至 0.28，避免吞掉软音首字，同时仍拦住 0.32+ 稳态嘶嘶风扇底噪
        boolean broadband = zcr >= (activeCommand ? .32 : .28);
        boolean steadyNoise = broadband && lastBroadband && lastLevel > 0
                && Math.abs(rms - lastLevel) <= .22 * lastLevel;
        lastBroadband = broadband;
        boolean speechLike = voiceBand && !steadyNoise;
        if (steadyNoise && !speaking && !overrun && voiced == 1 && max <= rms*1.3) {
            // The first frame was also background. Otherwise freeze the noise
            // estimate across gaps so a soft second syllable remains audible.
            clearCandidate();
            floor = Math.max(floor, rms);
        }
        if (overrun) {
            overrunMs += ms;
            silenceMs = !speechLike || rms < Math.max(gate.minOnset, floor*gate.holdRatio) ? silenceMs + ms : 0;
            if (silenceMs >= VoiceCapturePolicy.END_PAUSE_MS || overrunMs >= VoiceCapturePolicy.OVERRUN_MAX_WAIT_MS) {
                overrun = false;
                overrunMs = 0;
                floor = Math.max(INITIAL_FLOOR, Math.min(rms, 2400));
                lastRejectReason = "overrun_reset";
                return Event.REJECT;
            }
            return Event.NONE;
        }
        byte[] raw = new byte[n*2];
        for (int i=0; i<n; i++) {
            raw[2*i] = (byte)frame[i];
            raw[2*i+1] = (byte)(frame[i] >> 8);
        }
        boolean activeMedia = activeCommand && mediaPlaying;
        if (!speaking) {
            preRoll.addLast(raw);
            if (preRoll.size() > 8) preRoll.removeFirst();
            // 主动收音前 2 帧校准底噪；待命唤醒仅前 1 帧(64ms)校准，兼顾防误触发与唤醒灵敏度
            int needWarmup = activeCommand ? 2 : (bargeIn ? 0 : 1);
            if (warmupFrames < needWarmup) {
                warmupFrames++;
                if (rms > floor) floor = Math.min(rms, activeMedia ? 2400 : 600);
                return becameReady ? Event.READY : Event.NONE;
            }
            double mediaRatio = lastSensitivity <= 0 ? 1.45 : (lastSensitivity >= 2 ? 1.75 : 1.55);
            double threshold = activeMedia
                    ? Math.max(120, Math.min(2800, floor * mediaRatio))
                    : (activeCommand
                        ? Math.max(activeMinOnset(lastSensitivity), Math.min(gate.maxOnset * .75, floor * activeOnsetRatio(lastSensitivity)))
                        : Math.max(gate.minOnset + (bargeIn ? 80 : 0), Math.min(gate.maxOnset, floor*gate.onsetRatio)));
            // Count voiced time across short syllable gaps. Do not lose the opening
            // frames from the peak, mean or duration checks at the end of the phrase.
            if (voiced > 0) onsetSpanMs += ms;
            if (onsetSpanMs > gate.frames*FRAME_MS + MAX_ONSET_GAP_MS*2) clearCandidate();
            // Once a syllable has crossed the opening threshold, count its quieter
            // vowels against the hold threshold, not as another independent onset.
            double required = voiced == 0 ? threshold
                    : (activeMedia
                        ? Math.max(90, Math.min(threshold, floor * 1.25))
                        : (activeCommand
                            ? Math.max(activeMinOnset(lastSensitivity) * .72, Math.min(threshold, floor * (lastSensitivity >= 2 ? 1.38 : 1.20)))
                            : Math.max(Math.min(max*.08, gate.maxOnset*.5),
                                    Math.max(gate.minOnset*.75, Math.min(threshold, floor*gate.holdRatio)))));
            if (rms >= required && speechLike) {
                if (voiced == 0) onsetSpanMs = ms;
                onsetGapMs = 0;
                addVoiced(ms);
                int requiredMs = activeMedia ? 160 : (activeCommand ? (lastSensitivity >= 2 ? 160 : 128) : gate.frames*FRAME_MS);
                if (max >= threshold*(activeMedia ? 1.9 : 2.5) && !bargeIn) {
                    requiredMs = Math.min(requiredMs, activeMedia ? 128 : gate.minMs);
                }
                if (speechMs >= requiredMs) {
                    speaking = true;
                    mediaActiveDuringSpeech = activeMedia;
                    for (byte[] chunk : preRoll) pcm.write(chunk,0,chunk.length);
                    preRoll.clear();
                    return Event.START;
                }
            } else {
                if (voiced > 0) {
                    onsetGapMs += ms;
                    if (onsetGapMs > MAX_ONSET_GAP_MS) clearCandidate();
                }
                if (voiced == 0) {
                    double weight = activeMedia ? (rms < floor ? .22 : .18) : (rms < floor ? .28 : .10);
                    double ambient = activeMedia ? Math.min(rms, 2400) : Math.min(rms, Math.max(48, floor * 3));
                    floor = Math.max(activeMedia ? 14 : 4, floor + weight * (ambient - floor));
                }
            }
            return becameReady ? Event.READY : Event.NONE;
        }
        if (activeMedia) mediaActiveDuringSpeech = true;
        pcm.write(raw,0,raw.length);
        long effectiveMaxMs = (activeCommand && (activeMedia || mediaActiveDuringSpeech))
                ? VoiceCapturePolicy.ACTIVE_MEDIA_MAX_UTTERANCE_MS : maxUtteranceMs;
        if (duration() >= effectiveMaxMs) {
            // 待命模式达上限、或外放期间主动模式达 6 秒上限：直接切段送检/校验，绝不卡死在 30s overrun！
            if ((!activeCommand && !bargeIn) || (activeCommand && (activeMedia || mediaActiveDuringSpeech))) {
                return Event.END;
            }
            overrun = true;
            overrunMs = 0;
            reset();
            return Event.TOO_LONG;
        }
        double hold = (activeCommand && (activeMedia || mediaActiveDuringSpeech))
                ? Math.max(Math.max(80, floor * 1.25), Math.min(peak * .30, 2600))
                : (activeCommand
                    ? Math.max(activeMinOnset(lastSensitivity) * .85, Math.max(floor * (lastSensitivity >= 2 ? 1.50 : 1.35), Math.min(peak * .24, gate.maxOnset * .55)))
                    : Math.max(Math.max(gate.minOnset*.80, floor*gate.holdRatio), Math.min(peak*.26, gate.maxOnset*.65)));
        if (speechLike && rms >= hold) {
            addVoiced(ms);
            silenceMs = 0;
        } else if (voiceBand && rms > lastLevel*1.1 && rms >= Math.max(gate.minOnset*.5, floor*1.22)
                && rms >= Math.min(peak*.08, gate.maxOnset*.5)) {
            // Once the speaker is established, let a quieter rising syllable
            // postpone the endpoint without using it to qualify a new command.
            silenceMs = 0;
        } else silenceMs += ms;
        return VoiceCapturePolicy.complete(duration(),silenceMs,false,activeEndPauseMs(lastSensitivity)) ? Event.END : Event.NONE;
    }

    byte[] finish(boolean manualEnd, boolean media) {
        lastRejectReason = "";
        long curEndPauseMs = activeEndPauseMs(lastSensitivity);
        boolean reachedStandbyCap = !activeCommand && !bargeIn && duration() >= maxUtteranceMs;
        boolean reachedActiveMediaCap = activeCommand && mediaActiveDuringSpeech
                && duration() >= VoiceCapturePolicy.ACTIVE_MEDIA_MAX_UTTERANCE_MS;
        if (blocked || media || overrun || !speaking || pcm.size()<4096 || voiced==0
                || (!reachedStandbyCap && !reachedActiveMediaCap && !VoiceCapturePolicy.complete(duration(),silenceMs,manualEnd,curEndPauseMs))) {
            if (speaking && !blocked && !media) {
                lastRejectReason = String.format(java.util.Locale.ROOT,
                        "short/incomplete(pcm=%d,voiced=%d,dur=%dms,pause=%dms)", pcm.size(), voiced, duration(), silenceMs);
            }
            return null;
        }
        if (activeCommand) {
            // 扬声器外放期间若全程只是平坦稳态 BGM（未出现高出外放底噪的人声突峰），本地直接丢弃，避免空耗 STT 造成盲窗
            if (mediaActiveDuringSpeech && !manualEnd && max < Math.max(90, floor * 1.35)) {
                lastRejectReason = String.format(java.util.Locale.ROOT,
                        "media_steady(dur=%dms,max=%.0f,floor=%.0f)", duration(), max, floor);
                return null;
            }
            // 主动指令收音按所选灵敏度档位过滤低能量误触发（灵敏 20/1.30x · 均衡 32/1.45x · 强抗干扰 55/1.75x）
            double minMax = Math.max(activeMinOnset(lastSensitivity), floor * (lastSensitivity <= 0 ? 1.30 : (lastSensitivity >= 2 ? 1.75 : 1.45)));
            if (!manualEnd && (speechMs < 128 || max < minMax)) {
                lastRejectReason = String.format(java.util.Locale.ROOT,
                        "active_low_L%d(speech=%dms,max=%.0f,floor=%.0f)", lastSensitivity, speechMs, max, floor);
                return null;
            }
            return pcm.toByteArray();
        }
        double avg = sum / voiced;
        if (!gate.accepts(speechMs,floor,max,avg)) {
            lastRejectReason = String.format(java.util.Locale.ROOT,
                    "gate_%s(speech=%dms,floor=%.0f,max=%.0f,avg=%.0f)", gate.name(), speechMs, floor, max, avg);
            return null;
        }
        return pcm.toByteArray();
    }
}
