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
    private volatile AudioFocusRequest focus;
    private final Handler handler;
    private final Runnable focusTimeout = this::releaseFocus;
    private volatile boolean lostFocus;
    private boolean registered;

    VoicePlaybackGuard(AudioManager audio, Handler handler, boolean manual, boolean hardGate) {
        this.audio = audio;
        this.handler = handler;
        this.hardGate = hardGate;
        policy = new VoiceCapturePolicy(manual);
        try {
            audio.registerAudioPlaybackCallback(this, handler);
            registered = true;
        } catch (RuntimeException ignored) { /* polling remains active */ }
        boolean playing = playing();
        long now = SystemClock.elapsedRealtime();
        if (playing) policy.onPlayback(now);
        if (policy.requestPause(now, playing) && audio != null) {
            try {
                AudioFocusRequest req = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                        .setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT)
                                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
                        .setOnAudioFocusChangeListener(change -> {
                            if (change < 0) {
                                lostFocus = true;
                                policy.onPlayback(SystemClock.elapsedRealtime());
                            }
                        }, handler).build();
                if (audio.requestAudioFocus(req) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED) {
                    focus = req;
                    // A blocked microphone read must not hold audio focus indefinitely.
                    if (handler != null && !handler.postDelayed(focusTimeout, VoiceCapturePolicy.FOCUS_LIMIT_MS)) releaseFocus();
                }
            } catch (RuntimeException ignored) { /* continue gating */ }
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
                if (usage == AudioAttributes.USAGE_ASSISTANCE_SONIFICATION
                        || usage == AudioAttributes.USAGE_NOTIFICATION
                        || usage == AudioAttributes.USAGE_NOTIFICATION_EVENT
                        || usage == AudioAttributes.USAGE_NOTIFICATION_COMMUNICATION_INSTANT) {
                    continue;
                }
                if (!privateRoute(attr)) return true;
            } catch (RuntimeException unknownRoute) {
                return true;
            }
        }
        return false;
    }

    private boolean playing() {
        if (audio == null) return false;
        try {
            // 媒体音量为 0（静音）时扬声器无外放声音，绝不误判为外放阻塞麦克风
            if (audio.getStreamVolume(AudioManager.STREAM_MUSIC) == 0) return false;
        } catch (RuntimeException ignored) {}
        try {
            if (hasPublicPlayback(audio.getActivePlaybackConfigurations())) return true;
        } catch (RuntimeException ignored) { /* some devices expose only isMusicActive */ }
        try {
            return audio.isMusicActive() && !privateRoute(
                    new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).build());
        } catch (RuntimeException unknown) { return false; }
    }

    boolean blocked(boolean speaking) {
        boolean playing = playing();
        long now = SystemClock.elapsedRealtime();
        if (focus != null && (lostFocus || policy.releasePause(now, playing, speaking))) releaseFocus();
        // 用户主动点语音球/唤醒后收音时，只礼貌请求 AudioFocus 暂停媒体，绝不硬锁麦克风导致「无法语音」！
        if (!hardGate) return false;
        return policy.blocked(now, playing);
    }

    private synchronized void releaseFocus() {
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
