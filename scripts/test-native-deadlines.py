"""Regression tests for alert delivery and native request deadlines, using loopback fixtures."""
import ast
import os
from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
tree = ast.parse((root / 'scripts/test-native-monitor.py').read_text(encoding='utf-8'))
sources = ast.literal_eval(next(node.value for node in tree.body if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == 'sources' for t in node.targets)))
sources.pop('com/framegif/studio/MonitorTest.java')
sources['com/getcapacitor/JSObject.java'] = '''package com.getcapacitor;
public class JSObject extends org.json.JSONObject {
 @Override public JSObject put(String key,Object value){super.put(key,value);return this;}
 @Override public JSObject put(String key,boolean value){super.put(key,value);return this;}
 @Override public JSObject put(String key,int value){super.put(key,value);return this;}
 @Override public JSObject put(String key,long value){super.put(key,value);return this;}
 @Override public JSObject put(String key,double value){super.put(key,value);return this;}
}'''
sources['com/getcapacitor/Plugin.java'] = '''package com.getcapacitor;
public class Plugin { public void notifyListeners(String name,JSObject event){} }'''
sources['com/getcapacitor/PluginCall.java'] = '''package com.getcapacitor;
public class PluginCall {
 public final JSObject input; public volatile JSObject result; public int resolves;
 public final java.util.concurrent.CountDownLatch done=new java.util.concurrent.CountDownLatch(1);
 public PluginCall(JSObject value){input=value;}
 public String getString(String key,String fallback){return input.optString(key,fallback);}
 public int getInt(String key,int fallback){return input.optInt(key,fallback);}
 public boolean getBoolean(String key,boolean fallback){return input.optBoolean(key,fallback);}
 public JSObject getObject(String key,JSObject fallback){Object v=input.opt(key);return v instanceof JSObject?(JSObject)v:fallback;}
 public void resolve(JSObject value){resolves++;result=value;done.countDown();}
}'''
sources['com/getcapacitor/PluginMethod.java'] = '''package com.getcapacitor; public @interface PluginMethod {}'''
sources['com/getcapacitor/annotation/CapacitorPlugin.java'] = '''package com.getcapacitor.annotation; public @interface CapacitorPlugin { String name(); }'''
sources['com/framegif/studio/MonitorAlertsPlugin.java'] = '''package com.framegif.studio;
public class MonitorAlertsPlugin {
 public static boolean enabled;
 public static int delivered;
 public static boolean postNotice(android.content.Context c,String message,boolean test){if(enabled)delivered++;return enabled;}
}'''
sources['com/framegif/studio/ReviewMonitor.java'] = r'''package com.framegif.studio;
import org.json.*; import com.getcapacitor.*; import android.content.Context;
import com.sun.net.httpserver.*; import java.nio.charset.StandardCharsets; import java.util.concurrent.*;
public class ReviewMonitor {
 static void check(boolean v,String m){if(!v)throw new AssertionError(m);}
 static JSONObject target(String kind,String url){return new JSONObject().put("id",kind).put("kind",kind).put("name","fixture")
  .put("url",url).put("method",kind.equals("ai")?"POST":"GET").put("apiKey","test-only").put("model","tiny")
  .put("keyword","").put("enabled",true).put("timeoutMs",2000).put("history",new JSONArray());}
 static JSONObject sample(long ts,boolean ok){return new JSONObject().put("ts",ts).put("ok",ok).put("status",ok?200:503).put("latencyMs",1).put("note","fixture");}
 static void review()throws Exception {
  Context context=new Context(); JSONObject site=target("http","http://127.0.0.1/");
  JSONObject state=new JSONObject().put("services",new JSONArray().put(site)).put("intervals",new JSONObject().put("http",900).put("ai",0))
    .put("alerts",new JSONObject().put("http",true));
  MonitorBackgroundStore.sync(context,state);
  long now=System.currentTimeMillis();
  String first=MonitorBackgroundStore.record(context,site,sample(now,false));
  check(first!=null,"First red event creates alert");
  check(MonitorAlertsPlugin.delivered==0,"No delivery while permission is denied");
  check(!MonitorBackgroundStore.sync(context,state).getJSONArray("services").getJSONObject(0).getBoolean("alertedRed"),"Failed notice remains pending");
  MonitorAlertsPlugin.enabled=true;
  String second=MonitorBackgroundStore.record(context,site,sample(now+900001,false));
  check(second!=null&&MonitorAlertsPlugin.delivered==1,"Pending red is delivered after permission enabled");
  check(MonitorBackgroundStore.record(context,site,sample(now+1800002,false))==null,"Continuous red is deduplicated after successful delivery");
  MonitorBackgroundStore.record(context,site,sample(now+1800003,true));
  check(MonitorBackgroundStore.record(context,site,sample(now+1800004,false))!=null&&MonitorAlertsPlugin.delivered==2,"Recovered service can alert again");
  JSONObject legacy=new JSONObject(state.toString());
  legacy.getJSONArray("services").getJSONObject(0).put("alertedRed",true).put("history",new JSONArray().put(sample(now,false)));
  Context.PREFS.clear();context.getSharedPreferences(MonitorBackgroundStore.PREFS,0).edit().putString("state",legacy.toString()).commit();
  check(!MonitorBackgroundStore.sync(context,legacy).getJSONArray("services").getJSONObject(0).getBoolean("alertedRed"),"Legacy unconfirmed flags are cleared once");
  System.out.println("Alert delivery passed: blocked permission, retry, successful acknowledgement, deduplication, recovery and legacy migration.");

  HttpServer server=HttpServer.create(new java.net.InetSocketAddress("127.0.0.1",0),0);
  ExecutorService workers=Executors.newCachedThreadPool();server.setExecutor(workers);
  server.createContext("/slow",e->{try{
   e.getRequestBody().readAllBytes();e.getResponseHeaders().set("Content-Type","text/event-stream");e.sendResponseHeaders(200,0);
   for(int i=0;i<6;i++){
    e.getResponseBody().write("data: {\"choices\":[{\"delta\":{\"content\":\"a\"}}]}\n\n".getBytes(StandardCharsets.UTF_8));
    e.getResponseBody().flush();Thread.sleep(600);
   }
   e.getResponseBody().write("data: [DONE]\n\n".getBytes(StandardCharsets.UTF_8));
  }catch(Exception ignored){}finally{e.close();}});
  server.createContext("/body",e->{try{
   e.getResponseHeaders().set("Content-Type","text/plain");e.sendResponseHeaders(200,0);
   for(int i=0;i<6;i++){e.getResponseBody().write('a');e.getResponseBody().flush();Thread.sleep(600);}
  }catch(Exception ignored){}finally{e.close();}});
  server.createContext("/fast",e->{try{byte[] bytes="data: {\"choices\":[{\"delta\":{\"content\":\"ok\"}}]}\n\ndata: [DONE]\n\n".getBytes(StandardCharsets.UTF_8);e.sendResponseHeaders(200,bytes.length);e.getResponseBody().write(bytes);}finally{e.close();}});
  server.createContext("/silent",e->{try{
   e.getRequestBody().readAllBytes();e.getResponseHeaders().set("Content-Type","text/event-stream");e.sendResponseHeaders(200,0);
   for(int i=0;i<6;i++){e.getResponseBody().write("data: {\"choices\":[{\"delta\":{\"role\":\"assistant\"}}]}\n\n".getBytes(StandardCharsets.UTF_8));e.getResponseBody().flush();Thread.sleep(600);}
  }catch(Exception ignored){}finally{e.close();}});
  server.start(); String url="http://127.0.0.1:"+server.getAddress().getPort()+"/slow";
  try {
   NetProbePlugin plugin=new NetProbePlugin();
   PluginCall call=new PluginCall(new JSObject().put("url",url).put("requestId","review").put("timeoutMs",2000).put("body","{}"));
   plugin.streamChat(call);check(call.done.await(8,TimeUnit.SECONDS),"Foreground completed");
   check(!call.result.getBoolean("ok")&&call.result.getString("errorKind").equals("timeout")&&call.result.getInt("totalMs")<2800,"Foreground has a fixed total deadline");
   check(call.result.getLong("ttftMs")>0&&call.result.getLong("ttftMs")<1000,"Foreground preserves actual first content after timeout");
   JSONObject bg=MonitorProbe.run(target("ai",url),new MonitorProbe.Operation());
   check(bg.getBoolean("ok")&&bg.getString("probeMode").equals("first-output"),"Background succeeds at first output despite slow completion");
   check(bg.getString("measurement").equals("ttft")&&bg.getLong("latencyMs")<1000&&bg.getLong("totalMs")<1000,"Background ends immediately after first output");
   PluginCall firstOnly=new PluginCall(new JSObject().put("url",url).put("requestId","first-only").put("timeoutMs",2000).put("stopAtFirstOutput",true).put("body","{}"));
   plugin.streamChat(firstOnly);check(firstOnly.done.await(1,TimeUnit.SECONDS),"First-output mode resolves before the slow tail");
   check(firstOnly.result.getBoolean("ok")&&firstOnly.result.getString("probeMode").equals("first-output")&&firstOnly.result.has("firstOutputPayload"),"Foreground probe returns its output independently of listener delivery");
   JSONObject silent=MonitorProbe.run(target("ai",url.replace("/slow","/silent")),new MonitorProbe.Operation());
   check(!silent.getBoolean("ok")&&silent.getLong("ttftMs")==0&&silent.getString("note").contains("超时"),"Role-only background stream still times out");
   PluginCall noOutput=new PluginCall(new JSObject().put("url",url.replace("/slow","/silent")).put("requestId","no-output").put("timeoutMs",2000).put("stopAtFirstOutput",true).put("body","{}"));
   plugin.streamChat(noOutput);check(noOutput.done.await(3,TimeUnit.SECONDS),"No-output deadline completed");
   check(!noOutput.result.getBoolean("ok")&&noOutput.result.getLong("ttftMs")==0&&noOutput.result.getString("errorKind").equals("timeout"),"Foreground role-only stream times out without inventing TTFT");
   PluginCall bodyCall=new PluginCall(new JSObject().put("url",url.replace("/slow","/body")).put("timeoutMs",1500));
   plugin.request(bodyCall);check(bodyCall.done.await(3,TimeUnit.SECONDS),"HTTP total deadline completed");
   check(!bodyCall.result.getBoolean("ok")&&bodyCall.result.getString("errorKind").equals("timeout"),"Slow HTTP body also times out");
   PluginCall chatCall=new PluginCall(new JSObject().put("url",url).put("requestId","chat").put("timeoutMs",2000).put("totalTimeout",false).put("body","{}"));
   plugin.streamChat(chatCall);check(chatCall.done.await(6,TimeUnit.SECONDS),"Interactive stream completed");
   check(chatCall.result.getBoolean("ok")&&chatCall.result.getInt("totalMs")>3000,"Interactive chat keeps its sliding timeout");
   PluginCall fresh=new PluginCall(new JSObject().put("url",url.replace("/slow","/fast")).put("requestId","fresh").put("timeoutMs",2000).put("body","{}"));
   plugin.streamChat(fresh);check(fresh.done.await(3,TimeUnit.SECONDS)&&fresh.result.getBoolean("ok"),"Fresh stream succeeds after earlier timeout");
   check(call.resolves==1&&bodyCall.resolves==1&&chatCall.resolves==1,"Late worker completion never resolves a call twice");
   System.out.println("Native deadlines passed: first-output probes, true no-output timeouts, total SSE/HTTP limits, interactive chat, retry and single completion.");
  } finally {server.stop(0);workers.shutdownNow();}
 }
 public static void main(String[] args){try{review();System.exit(0);}catch(Throwable e){e.printStackTrace();System.exit(1);}}
}'''
jar = Path(os.environ.get('MONITOR_TEST_JSON', Path(tempfile.gettempdir()) / 'gif-apk-tools/monitor-tests/json.jar'))
with tempfile.TemporaryDirectory(prefix='monitor-review-') as directory:
    folder = Path(directory)
    for name, source in sources.items():
        file = folder / name
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(source, encoding='utf-8')
    classes = folder / 'classes'
    classes.mkdir()
    production = root / 'android/app/src/main/java/com/framegif/studio'
    files = list(folder.rglob('*.java')) + [production / name for name in ('ModelStream.java', 'MonitorProbe.java', 'MonitorBackgroundStore.java', 'MonitorJobService.java', 'NetProbePlugin.java')]
    subprocess.run(['javac', '-encoding', 'UTF-8', '-cp', str(jar), '-d', str(classes), *map(str, files)], check=True)
    subprocess.run(['java', '-cp', str(classes) + os.pathsep + str(jar), 'com.framegif.studio.ReviewMonitor'], check=True, timeout=20)
