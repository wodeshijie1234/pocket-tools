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
    private AgentRules.VoiceGate gate;
    private boolean first = true, blocked, speaking, overrun;
    private int onset, voiced;
    private long silenceMs, speechMs, zeroMs;
    private double floor = 140, peak, max, sum, rms;

    VoiceSegmenter(boolean bargeIn) { this.bargeIn = bargeIn; }
    boolean speaking() { return speaking; }
    double level() { return rms; }
    long duration() { return pcm.size() * 500L / SAMPLE_RATE; }

    private void reset() {
        speaking = false;
        silenceMs = speechMs = zeroMs = 0;
        onset = voiced = 0;
        rms = peak = max = sum = 0;
        floor = 140;
        pcm.reset();
        preRoll.clear();
    }

    Event accept(short[] frame, int n, int sensitivity, boolean media) {
        boolean changed = first || blocked != media;
        if (changed) {
            first = false;
            blocked = media;
            reset();
        }
        if (blocked) return changed ? Event.MEDIA : Event.NONE;
        if (!speaking) {
            AgentRules.VoiceGate next = AgentRules.VoiceGate.forLevel(bargeIn ? Math.max(1, sensitivity) : sensitivity);
            if (gate != next) { gate = next; onset = 0; }
        }
        long ms = Math.max(1L, n * 1000L / SAMPLE_RATE);
        int crossings = 0;
        double squares = 0;
        for (int i=0; i<n; i++) {
            squares += (double)frame[i]*frame[i];
            if (i>0 && (frame[i]>=0)!=(frame[i-1]>=0)) crossings++;
        }
        rms = Math.sqrt(squares/n);
        zeroMs = rms <= 1 ? zeroMs + ms : 0;
        if (zeroMs >= 3500) return Event.MIC_SILENT;
        if (overrun) {
            silenceMs = rms < gate.minOnset * 0.6 ? silenceMs + ms : 0;
            return silenceMs >= VoiceCapturePolicy.END_PAUSE_MS ? Event.REJECT : Event.NONE;
        }
        byte[] raw = new byte[n*2];
        for (int i=0; i<n; i++) {
            raw[2*i] = (byte)frame[i];
            raw[2*i+1] = (byte)(frame[i] >> 8);
        }
        if (!speaking) {
            preRoll.addLast(raw);
            if (preRoll.size() > 8) preRoll.removeFirst();
            // Do not calibrate the noise floor on the user's opening syllables.
            double threshold = Math.max(gate.minOnset + (bargeIn ? 80 : 0), Math.min(gate.maxOnset, floor*gate.onsetRatio));
            double zcr = (double) crossings / Math.max(1,n-1);
            if (rms >= threshold && zcr >= .008 && zcr <= .52) {
                if (++onset >= gate.frames) {
                    speaking = true;
                    speechMs = gate.frames*ms;
                    peak = max = sum = rms;
                    voiced = 1;
                    for (byte[] chunk : preRoll) pcm.write(chunk,0,chunk.length);
                    preRoll.clear();
                    return Event.START;
                }
            } else {
                onset = 0;
                floor = .90*floor + .10*Math.min(rms, gate == AgentRules.VoiceGate.SENSITIVE ? 420 : 880);
            }
            return changed ? Event.READY : Event.NONE;
        }
        pcm.write(raw,0,raw.length);
        if (duration() >= VoiceCapturePolicy.MAX_UTTERANCE_MS) {
            overrun = true;
            reset();
            return Event.TOO_LONG;
        }
        double hold = Math.max(Math.max(gate.minOnset*.58, floor*gate.holdRatio), Math.min(peak*.28, gate.maxOnset*.65));
        if (rms >= hold) {
            max = Math.max(max,rms);
            peak = Math.max(rms,peak*.96+rms*.04);
            sum += rms;
            voiced++;
            speechMs += ms;
            silenceMs = 0;
        } else silenceMs += ms;
        return VoiceCapturePolicy.complete(duration(),silenceMs,false) ? Event.END : Event.NONE;
    }

    byte[] finish(boolean manualEnd, boolean media) {
        if (blocked || media || overrun || !speaking || pcm.size()<6400 || voiced==0
                || !VoiceCapturePolicy.complete(duration(),silenceMs,manualEnd)
                || !gate.accepts(speechMs,floor,max,sum/voiced)) return null;
        return pcm.toByteArray();
    }
}
