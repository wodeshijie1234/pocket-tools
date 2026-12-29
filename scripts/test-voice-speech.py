"""Windows-only regression using offline Mandarin SAPI voices, with no user recordings or API calls."""
from pathlib import Path
import os
import shutil
import subprocess
import tempfile

scripts = Path(__file__).resolve().parent
src = scripts.parent / 'android/app/src/main/java/com/framegif/studio'
jdk = Path(os.environ['JAVA_HOME'])/'bin' if 'JAVA_HOME' in os.environ else Path()
with tempfile.TemporaryDirectory(prefix="speech-fixture-") as temp:
    d = Path(temp)
    commands = r"""
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
    $format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
    $voices = $synth.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.Name -eq 'zh-CN' }
    $n = 0
    foreach($voice in $voices) {
        $synth.SelectVoice($voice.VoiceInfo.Name)
        foreach($text in @('打开微信','返回','小袋小袋','帮我把今天的天气整理成一份表格','发给小林')) {
            $stream = [System.IO.File]::Create((Join-Path (Get-Location) "speech-$n.pcm"))
            try {
                $synth.SetOutputToAudioStream($stream, $format)
                $synth.Speak($text)
                $synth.SetOutputToNull()
            } finally { $stream.Dispose() }
            $n++
        }
    }
} finally { $synth.Dispose() }
"""
    subprocess.run([os.environ.get('VOICE_TEST_SHELL') or shutil.which('pwsh.exe') or 'powershell.exe','-NoProfile','-Command',commands],cwd=d,check=True)
    fixtures = sorted(d.glob("*.pcm"))
    if not fixtures or any(f.stat().st_size < 3200 for f in fixtures):
        raise SystemExit("Requires a local Mandarin SAPI voice")
    subprocess.run([jdk/'javac.exe','-encoding','UTF-8','-d',d,
                    *(src/(c+'.java') for c in ['AgentRules','VoiceSegmenter','VoiceCapturePolicy','VoicePcm']),
                    scripts/'VoiceSpeechTest.java'],check=True)
    raise SystemExit(subprocess.run([jdk/'java.exe','-cp',d,'com.framegif.studio.VoiceSpeechTest',*fixtures]).returncode)
