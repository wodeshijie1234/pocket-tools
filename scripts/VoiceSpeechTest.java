package com.framegif.studio;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Random;

/** Replay 16 kHz mono signed little-endian PCM. Fixtures are local synthesized speech only. */
public final class VoiceSpeechTest {
    static boolean replay(short[] samples, double target, int level, int seed, boolean room) {
        final int length=1024;
        short[] frame = new short[length];
        double peak = 1;
        for (int i=0; i<samples.length; i+=length) {
            double ss=0;
            for (int j=i; j<i+length && j<samples.length; j++) ss+=(double)samples[j]*samples[j];
            peak=Math.max(peak, Math.sqrt(ss/length));
        }
        Random noise = new Random(seed);
        VoiceSegmenter vad = new VoiceSegmenter(false);
        double noiseSample=0;
        int leadFrames=room ? 18 : 4;
        for(int start=-length*leadFrames; start<samples.length+length*16; start+=length) {
            for(int j=0; j<length; j++) {
                int i=start+j;
                double voice=i<0 || i>=samples.length ? 0 : samples[i]*target/peak;
                // A band-limited background can look speech-like even before the command starts.
                noiseSample=room ? .85*noiseSample+noise.nextGaussian()*24 : noise.nextGaussian()*8;
                frame[j]=(short)Math.round(voice+noiseSample);
            }
            VoiceSegmenter.Event event=vad.accept(frame,frame.length,level,false);
            if (start<0 && vad.speaking()) throw new AssertionError("Noise activated the microphone");
            if (event==VoiceSegmenter.Event.END) {
                // Detect premature endpointing even if the truncated WAV has a loud peak.
                for (int i=start+length; i<samples.length; i++)
                    if (Math.abs((int)samples[i])>peak*.5) return false;
                byte[] wav = VoicePcm.toWav(vad.finish(false,false));
                if (wav == null || wav.length < 44+4096 || wav[0]!='R' || wav[8]!='W') return false;
                int max=0;
                for(int j=44; j<wav.length; j+=2) {
                    int sample = (short)((wav[j]&255)|(wav[j+1]<<8));
                    max = Math.max(max, Math.abs(sample));
                }
                return max >= 2000 && max < 32767;
            }
        }
        return false;
    }

    static int checkSet(String[] args, boolean room, int[] thresholds, int... targets) throws Exception {
        int missed=0;
        for(int target:targets) {
            int[] counts=new int[3];
            for(int i=0;i<args.length;i++) {
                byte[] pcm=Files.readAllBytes(Path.of(args[i]));
                short[] samples=new short[pcm.length/2];
                ByteBuffer.wrap(pcm).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer().get(samples);
                for(int level=0;level<3;level++) {
                    if(replay(samples,target,level,i,room)) counts[level]++;
                    else if(target>=thresholds[level]) missed++;
                }
            }
            System.out.printf("%s peak frame RMS %4d: %d/%d, %d/%d, %d/%d (sensitive, balanced, strong)%n",
                    room ? "Room" : "Quiet", target, counts[0],args.length,counts[1],args.length,counts[2],args.length);
        }
        return missed;
    }

    static boolean replayActiveUnderMedia(short[] samples, double mediaRms, double voiceRms, int seed) {
        final int length = 1024;
        short[] frame = new short[length];
        double peak = 1;
        for (int i = 0; i < samples.length; i += length) {
            double ss = 0;
            for (int j = i; j < i + length && j < samples.length; j++) ss += (double) samples[j] * samples[j];
            peak = Math.max(peak, Math.sqrt(ss / length));
        }
        Random noise = new Random(seed);
        VoiceSegmenter vad = new VoiceSegmenter(false, true);
        double bg = 0;
        // 24 frames (~1.5s) of continuous speaker media before user speaks, then 24 frames after
        int leadFrames = 24;
        for (int start = -length * leadFrames; start < samples.length + length * 24; start += length) {
            for (int j = 0; j < length; j++) {
                int i = start + j;
                double voice = (i < 0 || i >= samples.length) ? 0 : samples[i] * voiceRms / peak;
                bg = .78 * bg + noise.nextGaussian() * (mediaRms * .62);
                frame[j] = (short) Math.max(-32767, Math.min(32767, Math.round(voice + bg)));
            }
            VoiceSegmenter.Event event = vad.accept(frame, frame.length, 0, false, true);
            if (event == VoiceSegmenter.Event.END) {
                byte[] wav = VoicePcm.toWav(vad.finish(false, false));
                if (wav != null && wav.length >= 44 + 4096) return true;
            }
        }
        return false;
    }

    static void assertContinuousMediaNeverDeadlocks() {
        final int length = 1024;
        short[] frame = new short[length];
        Random noise = new Random(42);
        VoiceSegmenter vad = new VoiceSegmenter(false, true);
        double bg = 0;
        // Simulate 15 seconds of continuous speaker BGM with no human speech
        int frames = 15 * 16000 / length;
        boolean stuckForever = true;
        for (int f = 0; f < frames; f++) {
            for (int j = 0; j < length; j++) {
                bg = .78 * bg + noise.nextGaussian() * 450;
                frame[j] = (short) Math.max(-32767, Math.min(32767, Math.round(bg)));
            }
            VoiceSegmenter.Event ev = vad.accept(frame, frame.length, 0, false, true);
            if (ev == VoiceSegmenter.Event.END || ev == VoiceSegmenter.Event.REJECT) {
                // Must exit cleanly within <= 7s cap, never stuck for 30s!
                if (f * 64L > 8500L) throw new AssertionError("Media playback hung too long: " + (f * 64L) + "ms");
                stuckForever = false;
                break;
            }
        }
        // Either it never falsely triggered speaking, OR it exited cleanly within <= 8.5s
        if (vad.speaking() && stuckForever) {
            throw new AssertionError("Continuous media deadlocked active VoiceSegmenter!");
        }
        // Also verify VoiceCapturePolicy duckOnly allows re-ducking after cooldown
        VoiceCapturePolicy p = new VoiceCapturePolicy(true, true);
        if (!p.requestPause(1000L, true)) throw new AssertionError("Initial duck should succeed");
        p.clearFocusTracking();
        if (p.requestPause(2000L, true)) throw new AssertionError("Cooldown should prevent immediate re-duck");
        if (!p.requestPause(4500L, true)) throw new AssertionError("Re-duck after cooldown should succeed");
    }

    public static void main(String[] args) throws Exception {
        if(args.length==0) throw new AssertionError("No speech samples");
        int missed=checkSet(args,false,new int[]{120,240,480},120,240,480,1200,2500);
        missed+=checkSet(args,true,new int[]{240,480,480},240,480,1200);
        if(missed>0) throw new AssertionError("Weak or fragmented commands lost: "+missed);
        assertContinuousMediaNeverDeadlocks();
        int mediaHits = 0;
        for (int i = 0; i < args.length; i++) {
            byte[] pcm = Files.readAllBytes(Path.of(args[i]));
            short[] samples = new short[pcm.length / 2];
            ByteBuffer.wrap(pcm).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer().get(samples);
            if (replayActiveUnderMedia(samples, 400, 2200, i + 100)) mediaHits++;
        }
        System.out.printf("Active under continuous media (BGM=400, Voice=2200): %d/%d%n", mediaHits, args.length);
        if (mediaHits < args.length) throw new AssertionError("Missed active commands under media: " + (args.length - mediaHits));
    }
}
