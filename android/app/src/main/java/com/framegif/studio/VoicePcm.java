package com.framegif.studio;

/** Shared by the native and WebView microphone paths after voice activity detection. */
final class VoicePcm {
    private VoicePcm() {}

    static byte[] toWav(byte[] pcm) {
        if (pcm == null || pcm.length == 0) return null;
        int rate = VoiceSegmenter.SAMPLE_RATE;
        byte[] trimmed = trimSilencePcm(pcm, rate);
        normalizePcmInPlace(trimmed);
        return wrapPcmAsWav(trimmed, rate, 1, 16);
    }

    private static byte[] trimSilencePcm(byte[] pcm, int sampleRate) {
        if (pcm == null || pcm.length < 6400) return pcm;
        int winBytes = (sampleRate / 50) * 2; // 20ms window = 640 bytes
        int totalWins = pcm.length / winBytes;
        if (totalWins < 8) return pcm;
        double[] winRms = new double[totalWins];
        double maxRms = 0.0;
        for (int w = 0; w < totalWins; w++) {
            int off = w * winBytes;
            double sum = 0.0;
            int samples = winBytes / 2;
            for (int i = 0; i < samples; i++) {
                int s = (pcm[off + i * 2] & 0xff) | (pcm[off + i * 2 + 1] << 8);
                sum += (double) s * (double) s;
            }
            winRms[w] = Math.sqrt(sum / samples);
            if (winRms[w] > maxRms) maxRms = winRms[w];
        }
        // Never trim a whole low-gain utterance or its softer first/last syllables.
        double cut = Math.max(8.0, Math.min(56.0, maxRms * 0.07));
        int startW = 0;
        while (startW < totalWins - 1 && winRms[startW] < cut) startW++;
        int endW = totalWins - 1;
        while (endW > startW && winRms[endW] < cut) endW--;
        int padWins = 6; // 120ms padding on both ends
        int sByte = Math.max(0, (startW - padWins) * winBytes);
        int eByte = Math.min(pcm.length, (endW + padWins + 1) * winBytes);
        int len = (eByte - sByte) & ~1;
        if (len < 3200 || len >= pcm.length - winBytes * 2) return pcm;
        byte[] out = new byte[len];
        System.arraycopy(pcm, sByte, out, 0, len);
        return out;
    }

    private static void normalizePcmInPlace(byte[] pcm) {
        int count = pcm.length / 2;
        if (count < 16) return;
        // 1. Remove microphone DC offset bias before peak-normalizing
        long sum = 0L;
        for (int i = 0; i + 1 < pcm.length; i += 2) {
            short s = (short) ((pcm[i] & 0xff) | (pcm[i + 1] << 8));
            sum += s;
        }
        int dc = (int) (sum / count);
        int peak = 0;
        for (int i = 0; i + 1 < pcm.length; i += 2) {
            int s = (short) ((pcm[i] & 0xff) | (pcm[i + 1] << 8)) - dc;
            if (s > 32767) s = 32767;
            else if (s < -32768) s = -32768;
            if (dc != 0) {
                pcm[i] = (byte) (s & 0xff);
                pcm[i + 1] = (byte) ((s >> 8) & 0xff);
            }
            int a = Math.abs(s);
            if (a > peak) peak = a;
        }
        // Only accepted speech reaches this point. Boost low-gain devices without
        // changing the signal used by the noise detector or clipping loud syllables.
        if (peak < 16 || peak >= 18000) return;
        float gain = Math.min(24f, 18000f / peak);
        if (gain <= 1.15f) return;
        for (int i = 0; i + 1 < pcm.length; i += 2) {
            int s = (pcm[i] & 0xff) | (pcm[i + 1] << 8);
            int v = Math.round(s * gain);
            if (v > 32767) v = 32767;
            else if (v < -32768) v = -32768;
            pcm[i] = (byte) (v & 0xff);
            pcm[i + 1] = (byte) ((v >> 8) & 0xff);
        }
    }

    private static byte[] wrapPcmAsWav(byte[] pcm, int sampleRate, int channels, int bitsPerSample) {
        int dataLen = pcm.length;
        int totalDataLen = dataLen + 36;
        int byteRate = sampleRate * channels * bitsPerSample / 8;
        int blockAlign = channels * bitsPerSample / 8;
        byte[] out = new byte[44 + dataLen];
        out[0] = 'R'; out[1] = 'I'; out[2] = 'F'; out[3] = 'F';
        out[4] = (byte) (totalDataLen & 0xff);
        out[5] = (byte) ((totalDataLen >> 8) & 0xff);
        out[6] = (byte) ((totalDataLen >> 16) & 0xff);
        out[7] = (byte) ((totalDataLen >> 24) & 0xff);
        out[8] = 'W'; out[9] = 'A'; out[10] = 'V'; out[11] = 'E';
        out[12] = 'f'; out[13] = 'm'; out[14] = 't'; out[15] = ' ';
        out[16] = 16; out[17] = 0; out[18] = 0; out[19] = 0;
        out[20] = 1; out[21] = 0; // PCM
        out[22] = (byte) channels; out[23] = 0;
        out[24] = (byte) (sampleRate & 0xff);
        out[25] = (byte) ((sampleRate >> 8) & 0xff);
        out[26] = (byte) ((sampleRate >> 16) & 0xff);
        out[27] = (byte) ((sampleRate >> 24) & 0xff);
        out[28] = (byte) (byteRate & 0xff);
        out[29] = (byte) ((byteRate >> 8) & 0xff);
        out[30] = (byte) ((byteRate >> 16) & 0xff);
        out[31] = (byte) ((byteRate >> 24) & 0xff);
        out[32] = (byte) blockAlign; out[33] = 0;
        out[34] = (byte) bitsPerSample; out[35] = 0;
        out[36] = 'd'; out[37] = 'a'; out[38] = 't'; out[39] = 'a';
        out[40] = (byte) (dataLen & 0xff);
        out[41] = (byte) ((dataLen >> 8) & 0xff);
        out[42] = (byte) ((dataLen >> 16) & 0xff);
        out[43] = (byte) ((dataLen >> 24) & 0xff);
        System.arraycopy(pcm, 0, out, 44, dataLen);
        return out;
    }
}
