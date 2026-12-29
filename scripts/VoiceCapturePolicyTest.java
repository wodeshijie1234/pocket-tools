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

    static void quietInput() {
        short[] zero = new short[1024], dc = new short[1024], soft = sound(280);
        java.util.Arrays.fill(dc, (short)1500);
        for (int i=0; i<soft.length; i++) soft[i] += 1500;
        short[] hiss = new short[1024];
        java.util.Random rnd = new java.util.Random(17);
        for (int i=0; i<hiss.length; i++) hiss[i] = (short)Math.round(rnd.nextGaussian()*90);
        for (int level=0; level<3; level++) {
            VoiceSegmenter input = new VoiceSegmenter(false);
            check(feed(input,1,zero,level,false)==VoiceSegmenter.Event.NONE, "no ready on empty input");
            check(feed(input,23,zero,level,false)==VoiceSegmenter.Event.MIC_SILENT,"silent source retry");
            input = new VoiceSegmenter(false);
            check(feed(input,24,dc,level,false)==VoiceSegmenter.Event.MIC_SILENT && input.meter()==0,
                    "constant DC is not a signal");
            input = new VoiceSegmenter(false);
            feed(input,3,zero,level,false);
            check(feed(input,1,soft,level,false)==VoiceSegmenter.Event.READY,"ready on first real input");
            check(!input.speaking() && input.meter()>.2 && input.meter()<1,"soft voice visible before onset");
            feed(input,2,dc,level,false);
            feed(input,3,soft,level,false);
            check(input.speaking(),"soft speech with DC and short syllable gap");
            check(feed(input,12,dc,level,false)==VoiceSegmenter.Event.END,"soft command ends");
            check(VoicePcm.toWav(input.finish(false,false))!=null,"soft command yields WAV");
            feed(input,2,soft,level,true);
            check(input.meter()==0 && input.finish(true,false)==null,"blocked waveform and discarded recording");
            feed(input,1,soft,level,false);
            check(feed(input,32,zero,level,false)==VoiceSegmenter.Event.NONE,"working source tolerates gated silence");
            input = new VoiceSegmenter(false);
            short[] hum = new short[1024];
            for (int i=0; i<hum.length; i++) hum[i] = (short)(300*Math.sin(i*2*Math.PI*60/16000));
            feed(input,40,hum,level,false);
            check(!input.speaking() && input.finish(true,false)==null,"60Hz hum is not speech");
            input = new VoiceSegmenter(false);
            feed(input,50,hiss,level,false);
            check(!input.speaking() && input.finish(true,false)==null,"continuous hiss cannot start a recording");
            input = new VoiceSegmenter(false);
            feed(input,10,soft,level,false);
            check(feed(input,12,hiss,level,false)==VoiceSegmenter.Event.END && input.finish(false,false)!=null,
                    "background hiss cannot hold the mic open");
        }
    }

    public static void main(String[] args) {
        recordings();
        quietInput();
        VoiceCapturePolicy.InputRoute active = new VoiceCapturePolicy.InputRoute(1,6);
        VoiceCapturePolicy.InputRoute standby = new VoiceCapturePolicy.InputRoute(6,1);
        check(active.preferred()==1 && standby.preferred()==6, "independent initial sources");
        active.failed(1);
        check(active.preferred()==6, "silent source switches");
        active.signal(6);
        check(active.preferred()==6, "next command reuses working fallback");
        active.failed(6);
        check(active.preferred()==1 && standby.preferred()==6, "retry does not affect standby");
        standby.signal(standby.other(standby.preferred()));
        check(standby.preferred()==1, "remember successful second open");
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
