package com.framegif.studio;

import android.media.AudioAttributes;
import android.media.AudioDeviceInfo;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.AudioPlaybackConfiguration;
import android.os.Build;
import android.os.Handler;
import android.os.SystemClock;
import java.util.List;

/** One guard per recording. Focus is a request to pause, never proof that playback stopped. */
final class VoicePlaybackGuard extends AudioManager.AudioPlaybackCallback implements AutoCloseable {
    private final AudioManager audio;
    private final VoiceCapturePolicy policy;
    private final boolean hardGate;
    private final boolean duckOnly;
    private volatile AudioFocusRequest focus;
    private final Handler handler;
    private final Runnable focusTimeout = this::releaseFocus;
    private volatile boolean lostFocus;
    private volatile boolean lastPublicPlaying;
    private volatile String blockReason = "";
    private boolean registered;

    VoicePlaybackGuard(AudioManager audio, Handler handler, boolean manual, boolean hardGate) {
        this(audio, handler, manual, hardGate, false);
    }

    VoicePlaybackGuard(AudioManager audio, Handler handler, boolean manual, boolean hardGate, boolean duckOnly) {
        this.audio = audio;
        this.handler = handler;
        this.hardGate = hardGate;
        this.duckOnly = duckOnly;
        policy = new VoiceCapturePolicy(manual, duckOnly);
        try {
            audio.registerAudioPlaybackCallback(this, handler);
            registered = true;
        } catch (RuntimeException ignored) { /* polling remains active */ }
        boolean playing = playing();
        lastPublicPlaying = playing;
        long now = SystemClock.elapsedRealtime();
        if (playing) policy.onPlayback(now);
        maybeAcquireFocus(now, playing);
    }

    private synchronized void maybeAcquireFocus(long now, boolean playing) {
        if (audio == null || focus != null) return;
        if (!policy.requestPause(now, playing)) return;
        try {
            int gain = duckOnly
                    ? AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK
                    : AudioManager.AUDIOFOCUS_GAIN_TRANSIENT;
            AudioFocusRequest req = new AudioFocusRequest.Builder(gain)
                    .setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
                    .setOnAudioFocusChangeListener(change -> {
                        if (change < 0) {
                            lostFocus = true;
                            policy.onPlayback(SystemClock.elapsedRealtime());
                        }
                    }, handler).build();
            if (audio.requestAudioFocus(req) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED) {
                lostFocus = false;
                focus = req;
                // A blocked microphone read must not hold audio focus indefinitely.
                if (handler != null && !handler.postDelayed(focusTimeout, VoiceCapturePolicy.FOCUS_LIMIT_MS)) releaseFocus();
            } else {
                policy.clearFocusTracking();
            }
        } catch (RuntimeException ignored) {
            policy.clearFocusTracking();
        }
    }

    @Override public void onPlaybackConfigChanged(List<AudioPlaybackConfiguration> configs) {
        try {
            if (hasPublicPlayback(configs)) policy.onPlayback(SystemClock.elapsedRealtime());
        } catch (RuntimeException unknown) { policy.onPlayback(SystemClock.elapsedRealtime()); }
    }

    // Enumerating connected devices does not say which one is playing. A2DP also includes speakers.
    private boolean privateRoute(AudioAttributes attributes) {
        if (Build.VERSION.SDK_INT < 33) return false;
        List<AudioDeviceInfo> devices = audio.getAudioDevicesForAttributes(attributes);
        if (devices == null || devices.isEmpty()) return false;
        for (AudioDeviceInfo device : devices) {
            if (device == null) return false;
            switch (device.getType()) {
                case AudioDeviceInfo.TYPE_WIRED_HEADPHONES:
                case AudioDeviceInfo.TYPE_WIRED_HEADSET:
                case AudioDeviceInfo.TYPE_USB_HEADSET:
                case AudioDeviceInfo.TYPE_BLE_HEADSET:
                case AudioDeviceInfo.TYPE_HEARING_AID:
                    break;
                default: return false;
            }
        }
        return true;
    }

    private boolean hasPublicPlayback(List<AudioPlaybackConfiguration> configs) {
        if (configs == null) return false;
        for (AudioPlaybackConfiguration c : configs) {
            try {
                AudioAttributes attr = c.getAudioAttributes();
                if (attr == null) continue;
                int usage = attr.getUsage();
                // 仅拦截真正的媒体/游戏/通话外放；忽略 USAGE_UNKNOWN、系统提示音、无障碍、通知等，避免三星/小米后台残留 AudioTrack 永久锁死待命唤醒麦克风
                boolean isMediaOrCall = (usage == AudioAttributes.USAGE_MEDIA
                        || usage == AudioAttributes.USAGE_GAME
                        || usage == AudioAttributes.USAGE_VOICE_COMMUNICATION
                        || usage == AudioAttributes.USAGE_VOICE_COMMUNICATION_SIGNALLING);
                if (!isMediaOrCall) continue;
                if (!privateRoute(attr)) {
                    blockReason = "usage=" + usage;
                    return true;
                }
            } catch (RuntimeException unknownRoute) {
                blockReason = "playback_err";
                return true;
            }
        }
        return false;
    }

    private boolean playing() {
        if (audio == null) {
            blockReason = "";
            return false;
        }
        try {
            // 媒体音量为 0（静音）时扬声器无外放声音，绝不误判为外放阻塞麦克风
            if (audio.getStreamVolume(AudioManager.STREAM_MUSIC) == 0) {
                blockReason = "";
                return false;
            }
        } catch (RuntimeException ignored) {}
        try {
            if (hasPublicPlayback(audio.getActivePlaybackConfigurations())) return true;
        } catch (RuntimeException ignored) { /* some devices expose only isMusicActive */ }
        try {
            boolean music = audio.isMusicActive() && !privateRoute(
                    new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).build());
            blockReason = music ? "isMusicActive" : "";
            return music;
        } catch (RuntimeException unknown) {
            blockReason = "";
            return false;
        }
    }

    String lastBlockReason() { return blockReason; }

    boolean isPublicPlaying() { return lastPublicPlaying; }

    boolean blocked(boolean speaking) {
        boolean playing = playing();
        lastPublicPlaying = playing;
        long now = SystemClock.elapsedRealtime();
        if (focus != null && (lostFocus || policy.releasePause(now, playing, speaking))) releaseFocus();
        if (duckOnly && playing && focus == null) maybeAcquireFocus(now, true);
        // 用户主动点语音球/唤醒后收音时，使用 MAY_DUCK 临时压低外放（不暂停视频），绝不硬锁麦克风导致「无法语音」！
        if (!hardGate) return false;
        return policy.blocked(now, playing);
    }

    private synchronized void releaseFocus() {
        policy.clearFocusTracking();
        if (focus == null) return;
        if (handler != null) handler.removeCallbacks(focusTimeout);
        try { audio.abandonAudioFocusRequest(focus); } catch (RuntimeException ignored) {}
        focus = null;
    }

    @Override public void close() {
        if (registered) {
            try { audio.unregisterAudioPlaybackCallback(this); } catch (RuntimeException ignored) {}
            registered = false;
        }
        releaseFocus();
    }
}
