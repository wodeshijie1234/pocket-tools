"""Run offline checks with JDK 17+ and temporary Android share UI doubles. No phone, network or account needed."""
from pathlib import Path
import os
import shutil
import subprocess
import tempfile
import zipfile
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]
J = ROOT/"android/app/src/main/java/com/framegif/studio"
def save(path, source):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(source, encoding="utf-8")

def jdk_tool(name):
    tool = shutil.which(name, path=str(Path(os.environ["JAVA_HOME"])/"bin")) if "JAVA_HOME" in os.environ else shutil.which(name)
    if not tool:
        raise SystemExit("Use a JDK via JAVA_HOME or PATH")
    return tool

with tempfile.TemporaryDirectory(prefix="share-check-") as temp:
 d=Path(temp)

 sources=[]
 def stub(rel,source):
  f=d/(rel+".java")
  save(f,'package '+'.'.join(rel.split('/')[:-1])+';\n'+source)
  sources.append(str(f))
 stub('android/content/ClipData','''public class ClipData { public static ClipData newRawUri(String name,android.net.Uri uri){return new ClipData();} }''')
 stub('android/content/Intent','''public class Intent {
 public static final int FLAG_ACTIVITY_NEW_TASK=1,FLAG_GRANT_READ_URI_PERMISSION=2;
 public static final String ACTION_SEND="send",EXTRA_STREAM="stream",EXTRA_TITLE="title";
 public String pkg="",type="",action; public int flags;public Object file;public ClipData clip;
 public Intent(String a){action=a;} public Intent setPackage(String p){pkg=p;return this;}
 public Intent setType(String t){type=t;return this;} public Intent putExtra(String k,Object v){if(k.equals(EXTRA_STREAM))file=v;return this;}
 public Intent addFlags(int f){flags=f;return this;} public void setClipData(ClipData c){clip=c;}
 }''')
 stub('android/net/Uri','''public class Uri { public String getScheme(){return "content";} }''')
 stub('android/os/Bundle','''public class Bundle {public String value; public void putCharSequence(String k,CharSequence v){value=v.toString();}}''')
 stub('android/os/SystemClock','''public class SystemClock {static long t;public static long elapsedRealtime(){return t;}public static void sleep(long ms){t+=ms;}}''')
 stub('android/view/accessibility/AccessibilityNodeInfo','''import java.util.*;
 public class AccessibilityNodeInfo {
 public static final int ACTION_SET_TEXT=1,ACTION_CLICK=2;
 public static final String ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE="text";
 public boolean edit,click; public String label,pkg,hint="";
 public List<AccessibilityNodeInfo> children=new ArrayList<>();
 public java.util.function.Consumer<android.os.Bundle> act;
 public AccessibilityNodeInfo(String p,String l){pkg=p;label=l;}
 public int getChildCount(){return children.size();}
 public AccessibilityNodeInfo getChild(int n){return children.get(n);}
 public String getPackageName(){return pkg;} public String getText(){return label;}
 public String getContentDescription(){return "";}public String getHintText(){return hint;}
 public boolean isPassword(){return false;} public boolean isShowingHintText(){return false;}
 public boolean refresh(){return true;}public boolean isVisibleToUser(){return true;}public boolean isEnabled(){return true;}
 public boolean isEditable(){return edit;}public boolean isClickable(){return click;}
 public int getWindowId(){return 1;} public void recycle(){} public AccessibilityNodeInfo getParent(){return null;}
 public boolean performAction(int a,android.os.Bundle b){act.accept(b);return true;}
 public boolean performAction(int a){act.accept(null);return true;}
 }''')
 stub('com/framegif/studio/PhoneAgentAccessibilityService',r'''import android.view.accessibility.AccessibilityNodeInfo;
 import android.content.Intent;
 class PhoneAgentAccessibilityService {
  int stage=0,sends=0,reads=0,opened=0,results=0;
  String mode,query="",pkg="com.tencent.mm";
  String name="计划-37389.pdf";
  android.net.Uri uri=new android.net.Uri();
  PhoneAgentAccessibilityService(String m){mode=m;}
  public void startActivity(Intent i){
    if(!i.pkg.equals(pkg)||i.flags!=3||i.clip==null||!i.action.equals("send")||i.file!=uri||!i.type.equals("application/pdf"))throw new AssertionError("Wrong send payload");
    opened++;
  }
  public void watchShare(String pkg){}
  public boolean shareConfirmed(String pkg){return false;}
  AccessibilityNodeInfo n(String l){return new AccessibilityNodeInfo(pkg,l);}
  public AccessibilityNodeInfo getRootInActiveWindow(){
    AccessibilityNodeInfo r=n("");
    if(stage==0){
      r.children.add(n("选择一个聊天"));
      var search=n("搜索");search.click=true;search.act=b->stage=1;r.children.add(search);
    }else if(stage==1){
      var field=n(query);field.edit=true;field.hint="搜索";field.act=b->{query=b.value;stage=2;};r.children.add(field);
    }else if(stage==2){
      results++;
      var field=n(mode.equals("edited") && results>1?"李四":query);field.edit=true;r.children.add(field);
      var who=n("张三");who.click=true;who.act=b->stage=3;r.children.add(who);
      if(mode.equals("group"))r.children.add(n("群聊"));
      if(mode.equals("duplicate") || (mode.equals("late") && results>1))r.children.add(n("张三"));
    }else if(stage==3){
      reads++;
      if(mode.equals("app"))r.pkg="other";
      r.children.add(n("发送给："));
      r.children.add(n(mode.equals("changed")&&reads>1?"李四":"张三"));
      r.children.add(n(mode.equals("wrong")?"其他.pdf":name));
      if(mode.equals("duplicate-file"))r.children.add(n(name));
      if(mode.equals("group-confirm"))r.children.add(n("群聊"));
      var btn=n("发送");btn.click=true;btn.act=b->{stage=4;sends++;};r.children.add(btn);
    }else if(stage==4){
      if(mode.equals("ok"))r.children.add(n("发送成功"));
      if(mode.equals("failure"))r.children.add(n("发送失败"));
    }
    return r;
  }
  public static void main(String[] args){
    for (String mode:new String[]{"ok","duplicate","changed","wrong","app","failure","no-receipt","cancel","late","edited","group","duplicate-file","group-confirm"}){
      var svc=new PhoneAgentAccessibilityService(mode);
      var to=FileDelivery.parse("写一份PDF计划并用微信发给好友张三");
      String reason=FileShareDriver.send(svc,to,svc.uri,"application/pdf",svc.name,()->!mode.equals("cancel")||svc.stage<3);
      int expected=mode.matches("ok|failure|no-receipt")?1:0;
      if(svc.opened!=1||svc.sends!=expected||mode.equals("ok")!=reason.isEmpty())throw new AssertionError(mode+" "+svc.sends+" "+reason);
    }
    System.out.println("Android share driver stubs passed: intent, search, exact name, duplicate, changed confirmation, wrong attachment, app switch, receipt, cancellation.");
  }
 }''')

 stub('android/os/Handler','''public class Handler {
    public Runnable timeout;
    public boolean postDelayed(Runnable task,long ms){if(ms!=40000)throw new AssertionError();timeout=task;return true;}
    public void removeCallbacks(Runnable task){if(timeout==task)timeout=null;}
 }''')
 stub('android/os/Build','public class Build {public static class VERSION {public static int SDK_INT=35;}}')
 stub('android/media/AudioAttributes','''public class AudioAttributes {
    public static int USAGE_ASSISTANT=1, USAGE_MEDIA=2, CONTENT_TYPE_SPEECH=3;
    public static class Builder {
        public Builder setUsage(int value) {return this;}
        public Builder setContentType(int value) {return this;}
        public AudioAttributes build() {return new AudioAttributes();}
    }
 }''')
 stub('android/media/AudioPlaybackConfiguration','''public class AudioPlaybackConfiguration {
    public AudioAttributes getAudioAttributes(){return new AudioAttributes();}
 }''')
 stub('android/media/AudioDeviceInfo','''public class AudioDeviceInfo {
    public static final int TYPE_WIRED_HEADPHONES=3,TYPE_WIRED_HEADSET=4,TYPE_USB_HEADSET=22,TYPE_BLE_HEADSET=26,TYPE_HEARING_AID=23;
    public int type;
    public AudioDeviceInfo(int t){type=t;}
    public int getType(){return type;}
 }''')
 stub('android/media/AudioFocusRequest','''public class AudioFocusRequest {
    public static class Builder {
        public Builder(int gain){if(gain!=AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)throw new AssertionError();}
        public Builder setAudioAttributes(AudioAttributes attr){return this;}
        public Builder setOnAudioFocusChangeListener(java.util.function.IntConsumer fn,android.os.Handler h){return this;}
        public AudioFocusRequest build(){return new AudioFocusRequest();}
    }
 }''')
 stub('android/media/AudioManager','''import java.util.*;
 public class AudioManager {
    public static final int AUDIOFOCUS_GAIN_TRANSIENT=2,AUDIOFOCUS_REQUEST_GRANTED=1;
    public static class AudioPlaybackCallback {public void onPlaybackConfigChanged(List<AudioPlaybackConfiguration> configs){}}
    public AudioPlaybackCallback callback;
    public int requests, releases, grant=1;
    public boolean active=true, pausedByFocus, music, noConfig;
    public List<AudioDeviceInfo> outputs=List.of(new AudioDeviceInfo(2));
    public List<AudioPlaybackConfiguration> getActivePlaybackConfigurations(){
        if(noConfig) throw new UnsupportedOperationException();
        return active ? List.of(new AudioPlaybackConfiguration()) : List.of();
    }
    public List<AudioDeviceInfo> getAudioDevicesForAttributes(AudioAttributes a){if(outputs==null)throw new IllegalStateException();return outputs;}
    public boolean isMusicActive(){return music;}
    public void registerAudioPlaybackCallback(AudioPlaybackCallback c, android.os.Handler h){callback=c;}
    public void unregisterAudioPlaybackCallback(AudioPlaybackCallback c){if(c==callback)callback=null;}
    public int requestAudioFocus(AudioFocusRequest r){requests++; if(pausedByFocus)active=false; return grant;}
    public void abandonAudioFocusRequest(AudioFocusRequest r){releases++;}
 }''')
 stub('com/framegif/studio/PlaybackTest','''import android.media.*;
 import android.os.SystemClock;
 import java.util.*;
 public class PlaybackTest {
    static void check(boolean b){if(!b)throw new AssertionError();}
    public static void main(String[] args){
        AudioManager audio=new AudioManager();
        try(var gate=new VoicePlaybackGuard(audio,null,false)){
            check(audio.requests==0 && gate.blocked(false));
            audio.outputs=List.of(new AudioDeviceInfo(4));
            check(gate.blocked(false));
            SystemClock.sleep(900);
            check(!gate.blocked(false));
            audio.outputs=List.of(new AudioDeviceInfo(4),new AudioDeviceInfo(2));
            check(gate.blocked(true));
            audio.active=false;
            SystemClock.sleep(900);
            check(!gate.blocked(false));
            audio.callback.onPlaybackConfigChanged(List.of(new AudioPlaybackConfiguration()));
            check(gate.blocked(false));
        }
        check(audio.callback==null && audio.releases==0);
        audio=new AudioManager();
        audio.pausedByFocus=true;
        try(var gate=new VoicePlaybackGuard(audio,null,true)){
            check(audio.requests==1 && gate.blocked(false));
            SystemClock.sleep(900);
            check(!gate.blocked(false));
            SystemClock.sleep(8500);
            check(!gate.blocked(false) && audio.releases==1);
        }
        check(audio.releases==1);
        audio=new AudioManager();
        audio.grant=0;
        try(var gate=new VoicePlaybackGuard(audio,null,true)){
            SystemClock.sleep(15000);
            check(gate.blocked(false) && audio.requests==1);
        }
        check(audio.releases==0);
        audio=new AudioManager();
        audio.noConfig=true; audio.music=true;
        try(var gate=new VoicePlaybackGuard(audio,null,false)){
            check(gate.blocked(false));
        }
        audio=new AudioManager();
        audio.outputs=List.of(new AudioDeviceInfo(27));
        try(var gate=new VoicePlaybackGuard(audio,null,true)){
            SystemClock.sleep(1700);
            check(gate.blocked(false) && audio.releases==1);
        }
        audio=new AudioManager();
        audio.outputs=null;
        try(var gate=new VoicePlaybackGuard(audio,null,false)){
            check(gate.blocked(false) && !audio.music);
        }
        var handler = new android.os.Handler();
        audio=new AudioManager();
        audio.pausedByFocus=true;
        try(var gate=new VoicePlaybackGuard(audio,handler,true)){
            check(handler.timeout!=null);
            handler.timeout.run();
            check(handler.timeout==null && audio.releases==1);
        }
        check(audio.releases==1);
        try(var gate=new VoicePlaybackGuard(new AudioManager(),handler,true)){
            check(handler.timeout!=null);
        }
        check(handler.timeout==null);
        System.out.println("Playback guard passed: standby, private/mixed/unknown routes, callback, focus refusal, release, stalled reads, non-cooperating player.");
    }
 }''')
 stub('com/framegif/studio/SpreadsheetTest',r'''import java.io.File;
 public class SpreadsheetTest {
    public static void main(String[] args) throws Exception {
        File dir = new File(args[0]);
        SpreadsheetWriter.buildXlsx(dir, "A/B:测试", "\ufeff编号,备注,金额,订单号,公式文本\r\n0012,\"深圳,南山\n二楼\",-12.5,12345678901234567890,=2+3\r\n<测试>&,重复,0,0012,重复", "fixture");
        try {
            SpreadsheetWriter.buildXlsx(dir,"测试","标题\n\"未完成", "bad");
            throw new AssertionError("incomplete CSV accepted");
        } catch(IllegalArgumentException expected) {}
    }
 }''')
 classes = ["SpreadsheetWriter","VoicePlaybackGuard","AgentRules","FileDelivery","FileShareDriver","TaskTime","VoiceCapturePolicy","VoiceSegmenter","VoicePcm"]
 tests = ["AgentRulesTest","FileDeliveryTest","VoiceCapturePolicyTest"]
 subprocess.run([jdk_tool("javac"),"-encoding","UTF-8","-d",str(d),
                 *(str(J/(name+".java")) for name in classes),
                 *(str(ROOT/"scripts"/(name+".java")) for name in tests), *sources],check=True)
 for name in tests+["PlaybackTest","PhoneAgentAccessibilityService"]:
    subprocess.run([jdk_tool("java"),"-Dfile.encoding=UTF-8","-cp",str(d),"com.framegif.studio."+name],check=True)

 subprocess.run([jdk_tool("java"),"-Dfile.encoding=UTF-8","-cp",str(d),"com.framegif.studio.SpreadsheetTest",str(d)],check=True)
 with zipfile.ZipFile(d/"agent-docs/fixture.xlsx") as archive:
    xml = {name:ET.fromstring(archive.read(name)) for name in archive.namelist()}
    for rel in xml["xl/_rels/workbook.xml.rels"]:
        assert "xl/"+rel.attrib["Target"] in xml
    assert any(r.attrib["Target"]=="styles.xml" for r in xml["xl/_rels/workbook.xml.rels"])
    assert xml["xl/workbook.xml"].find(".//{*}sheet").attrib["name"] == "AB测试"
    strings = xml["xl/sharedStrings.xml"]
    table = ["".join(node.itertext()) for node in strings]
    assert len(table) == int(strings.attrib["uniqueCount"]) == len(set(table))
    sheet = xml["xl/worksheets/sheet1.xml"]
    assert sheet.find(".//{*}f") is None
    cells = {}
    for cell in sheet.iterfind(".//{*}c"):
        value = cell.find("{*}v").text
        cells[cell.attrib["r"]] = table[int(value)] if cell.get("t")=="s" else float(value)
    assert cells["A1"]=="编号" and cells["A2"]=="0012" and cells["B2"]=="深圳,南山\n二楼"
    assert cells["C2"]==-12.5 and cells["D2"]=="12345678901234567890" and cells["E2"]=="=2+3"
    assert cells["A3"]=="<测试>&" and cells["B3"]==cells["E3"]=="重复" and cells["D3"]=="0012"
    print("Generated XLSX reopened: XML, relationships, styles, quoted CSV, identifiers, numeric values and literal formulas passed.")
