package com.framegif.studio;

public final class VoiceCapturePolicyTest {
    static int checks;
    static void check(boolean ok, String reason) {
        if (!ok) throw new AssertionError(reason);
        checks++;
    }
    static short[] sound(int peak) {
        short[] samples = new short[1024];
        for (int i=0; i<samples.length; i++) samples[i]=(short)(peak*Math.sin(2*Math.PI*i/64));
        return samples;
    }

    static VoiceSegmenter.Event feed(VoiceSegmenter input, int frames, short[] samples, int sensitivity, boolean playing) {
        VoiceSegmenter.Event event = VoiceSegmenter.Event.NONE;
        for(int i=0; i<frames; i++) event=input.accept(samples,samples.length,sensitivity,playing);
        return event;
    }

    static void recordings() {
        short[] user=sound(3200), external=sound(22000), quiet=sound(30);
        for(int level=0;level<3;level++) {
            VoiceSegmenter audio = new VoiceSegmenter(false);
            feed(audio,250,external,level,true);
            check(!audio.speaking() && audio.duration()==0 && audio.finish(true,false)==null,"media never starts");
            feed(audio,10,user,level,false);
            check(audio.speaking() && audio.finish(true,true)==null,"playback during manual finish");
            check(audio.finish(false,false)==null,"read error discards partial speech");
            feed(audio,3,external,level,true);
            check(!audio.speaking() && audio.duration()==0,"mixed audio discarded");
            feed(audio,3,quiet,level,false);
            feed(audio,10,user,level,false);
            feed(audio,8,quiet,level,false);
            check(audio.finish(false,false)==null,"mid sentence pause");
            feed(audio,150,user,level,false);
            check(feed(audio,12,quiet,level,false)==VoiceSegmenter.Event.END,"end pause");
            byte[] clean = audio.finish(false,false);
            check(clean!=null && audio.duration()>10000,"clean long phrase");
            int peak=0;
            for(int i=0;i<clean.length;i+=2) peak=Math.max(peak,Math.abs((short)((clean[i]&255)|(clean[i+1]<<8))));
            check(peak==3200,"no speaker PCM in pre-roll");
            audio=new VoiceSegmenter(false);
            feed(audio,10,user,level,false);
            check(audio.finish(true,false)!=null,"immediate speech and manual finish");
            feed(audio,480,user,level,false);
            check(audio.duration()==0 && audio.finish(true,false)==null,"bounded overrun");
            check(feed(audio,12,quiet,level,false)==VoiceSegmenter.Event.REJECT,"overrun cannot execute suffix");
            audio=new VoiceSegmenter(false);
            feed(audio,1,external,level,false);
            feed(audio,12,quiet,level,false);
            check(audio.finish(true,false)==null,"isolated impact sound");
        }
    }

    public static void main(String[] args) {
        recordings();
        VoiceCapturePolicy passive = new VoiceCapturePolicy(false);
        check(!passive.requestPause(100, true), "standby must not steal audio focus");
        check(!passive.blocked(100, false), "silence is immediately available");
        check(passive.blocked(200, true), "speaker starts mid recording");
        check(passive.blocked(999, false), "tail protected");
        check(!passive.blocked(1000, false), "auto recovery");
        passive.onPlayback(1100);
        check(passive.blocked(1150, false), "short burst via callback");
        check(passive.blocked(1800, true) && passive.blocked(2500, false), "repeated playback extends tail");
        check(!passive.blocked(2600, false), "recovers after final burst");
        VoiceCapturePolicy manual = new VoiceCapturePolicy(true);
        check(manual.requestPause(100,true) && !manual.requestPause(101,true), "focus just once");
        check(manual.blocked(110,true), "granted focus is not proof of silence");
        check(!manual.releasePause(1200,true,false) && manual.releasePause(1600,true,false),"player ignores pause");
        manual = new VoiceCapturePolicy(true);
        check(!manual.requestPause(0,false) && !manual.requestPause(100,true),"later playback belongs to user");
        manual = new VoiceCapturePolicy(true);
        manual.requestPause(100,true);
        check(!manual.releasePause(8600,false,true), "do not interrupt long commands");
        check(manual.releasePause(8600,false,false),"idle focus timeout");
        check(!VoiceCapturePolicy.complete(8800,450,false),"compound sentence pause");
        check(VoiceCapturePolicy.complete(18000,800,false),"long command");
        check(VoiceCapturePolicy.complete(1200,0,true),"finish button");
        check(!VoiceCapturePolicy.complete(30000,0,true) && !VoiceCapturePolicy.complete(31000,1000,false),"never submit overrun");
        check(VoiceCapturePolicy.matchWakeWord("台词里有小袋小袋帮我打开微信", "小袋小袋")==null,"embedded wake");
        check("打开微信".equals(VoiceCapturePolicy.matchWakeWord("小戴，小带，打开微信","小袋小袋")),"homophone and punctuation");
        check("".equals(VoiceCapturePolicy.matchWakeWord("小袋，小袋！","助手 小袋小袋")),"wake only");
        check("打开微信".equals(VoiceCapturePolicy.matchWakeWord("小袋小袋打开微信","小袋,小袋小袋")),"longest matching alias");
        check("返回".equals(VoiceCapturePolicy.matchWakeWord("POCKET 返回", "pocket")),"English wake");
        System.out.println("Voice capture policy passed: "+checks);
    }
}
