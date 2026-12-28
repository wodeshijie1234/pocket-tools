"""Run the production background scheduler/store/probe with Android API test doubles.
Requires org.json in %TEMP%/gif-apk-tools/monitor-tests/json.jar or MONITOR_TEST_JSON.
This covers behavior and persistence semantics, not a physical device's Doze scheduler.
"""
from pathlib import Path
import os, subprocess, tempfile

root=Path(__file__).resolve().parents[1]
jar=Path(os.environ.get('MONITOR_TEST_JSON',Path(tempfile.gettempdir())/'gif-apk-tools/monitor-tests/json.jar'))
if not jar.is_file(): raise SystemExit('Missing test-only org.json jar. Set MONITOR_TEST_JSON to its path.')
sources={
'android/content/SharedPreferences.java': '''package android.content; public class SharedPreferences {
 public final java.util.Map<String,String> data=new java.util.HashMap<>();
 public String getString(String key,String fallback){return data.getOrDefault(key,fallback);}
 public Editor edit(){return new Editor();} public class Editor {
 public Editor putString(String k,String v){data.put(k,v);return this;} public boolean commit(){return true;}}}''',
'android/content/Context.java': '''package android.content; public class Context {
 public static final int MODE_PRIVATE=0;
 public static final java.util.Map<String,SharedPreferences> PREFS=new java.util.HashMap<>();
 public static final android.app.job.JobScheduler SCHEDULER=new android.app.job.JobScheduler();
 public SharedPreferences getSharedPreferences(String n,int m){return PREFS.computeIfAbsent(n,k->new SharedPreferences());}
 public <T> T getSystemService(Class<T> type){return type.cast(SCHEDULER);}
 public Context getApplicationContext(){return this;}}''',
'android/content/ComponentName.java': '''package android.content; public record ComponentName(Context context,Class<?> type) {}''',
'android/os/PersistableBundle.java': '''package android.os; public class PersistableBundle extends java.util.HashMap<String,String> {
 public void putString(String k,String v){put(k,v);} public String getString(String k,String fallback){return getOrDefault(k,fallback);}}''',
'android/os/SystemClock.java': '''package android.os; public class SystemClock { public static long elapsedRealtime(){return System.nanoTime()/1000000;} }''',
'android/app/job/JobInfo.java': '''package android.app.job; public class JobInfo {
 public static final int NETWORK_TYPE_ANY=1; public int id,network; public long period; public boolean persisted;
 public android.os.PersistableBundle extras; public long getIntervalMillis(){return period;}
 public static class Builder {private final JobInfo job=new JobInfo();
 public Builder(int id,android.content.ComponentName component){job.id=id;}
 public Builder setRequiredNetworkType(int v){job.network=v;return this;}
 public Builder setPersisted(boolean v){job.persisted=v;return this;}
 public Builder setPeriodic(long v){if(v<900000)throw new AssertionError();job.period=v;return this;}
 public Builder setExtras(android.os.PersistableBundle v){job.extras=v;return this;}
 public JobInfo build(){return job;}}}''',
'android/app/job/JobScheduler.java': '''package android.app.job; public class JobScheduler {
 public static final int RESULT_SUCCESS=1; public final java.util.Map<Integer,JobInfo> jobs=new java.util.HashMap<>();
 public int schedules; public int schedule(JobInfo job){jobs.put(job.id,job);schedules++;return RESULT_SUCCESS;}
 public JobInfo getPendingJob(int id){return jobs.get(id);} public void cancel(int id){jobs.remove(id);}}''',
'android/app/job/JobParameters.java': '''package android.app.job; public record JobParameters(int id,android.os.PersistableBundle extras) {
 public int getJobId(){return id;} public android.os.PersistableBundle getExtras(){return extras;}}''',
'android/app/job/JobService.java': '''package android.app.job; public abstract class JobService extends android.content.Context {
 public volatile int completed; public volatile boolean reschedule;
 public abstract boolean onStartJob(JobParameters p); public abstract boolean onStopJob(JobParameters p);
 public void jobFinished(JobParameters p,boolean retry){reschedule=retry;completed++;} public void onDestroy(){} }''',
'com/framegif/studio/MonitorAlertsPlugin.java': '''package com.framegif.studio; public class MonitorAlertsPlugin {
 public static final java.util.List<String> SENT=new java.util.concurrent.CopyOnWriteArrayList<>();
 public static boolean postNotice(android.content.Context c,String message,boolean test){SENT.add(message);return true;}}''',
'com/framegif/studio/MonitorTest.java': r'''package com.framegif.studio;
import org.json.*; import android.content.Context; import android.app.job.*;
import com.sun.net.httpserver.*; import java.nio.charset.StandardCharsets; import java.util.concurrent.*;
public class MonitorTest {
 static int requests; static String requestBody,authorization;
 static void check(boolean value,String message){if(!value)throw new AssertionError(message);}
 static JSONObject copy(JSONObject value)throws Exception{return new JSONObject(value.toString());}
 static JSONObject service(String id,String kind,String url)throws Exception {
  return new JSONObject().put("id",id).put("name",id).put("kind",kind).put("url",url).put("apiKey",kind.equals("ai")?"test-only":"")
   .put("model",kind.equals("ai")?"tiny":"").put("method",kind.equals("ai")?"POST":"GET").put("keyword","")
   .put("enabled",true).put("timeoutMs",3000).put("history",new JSONArray());
 }
 static JSONObject state(JSONObject... services)throws Exception {
  return new JSONObject().put("services",new JSONArray(services)).put("intervals",new JSONObject().put("ai",15).put("http",1800))
   .put("alerts",new JSONObject().put("ai",true).put("http",true));
 }
 static JSONObject sample(long ts,boolean ok,long ms)throws Exception{return new JSONObject().put("ts",ts).put("ok",ok).put("latencyMs",ms).put("status",ok?200:503).put("note",ok?"正常":"HTTP 503");}
 static void reply(HttpExchange exchange,int status,String type,String body)throws java.io.IOException {
  requests++;authorization=exchange.getRequestHeaders().getFirst("Authorization");requestBody=new String(exchange.getRequestBody().readAllBytes(),StandardCharsets.UTF_8);
  exchange.getResponseHeaders().set("Content-Type",type);byte[] bytes=body.getBytes(StandardCharsets.UTF_8);
  exchange.sendResponseHeaders(status,bytes.length);exchange.getResponseBody().write(bytes);exchange.close();
 }
 static void await(java.util.function.BooleanSupplier done)throws Exception {
  long end=System.currentTimeMillis()+5000;while(!done.getAsBoolean()&&System.currentTimeMillis()<end)Thread.sleep(10);check(done.getAsBoolean(),"Worker timeout");
 }
 public static void main(String[] args)throws Exception {
  Context context=new Context();
  HttpServer server=HttpServer.create(new java.net.InetSocketAddress("127.0.0.1",0),0);
  ExecutorService serverPool=Executors.newCachedThreadPool();server.setExecutor(serverPool);
  server.createContext("/health",e->reply(e,200,"text/plain","ready"));
  server.createContext("/bad",e->reply(e,503,"text/plain","offline"));
  server.createContext("/sse",e->{try{
   requests++;authorization=e.getRequestHeaders().getFirst("Authorization");requestBody=new String(e.getRequestBody().readAllBytes(),StandardCharsets.UTF_8);
   e.getResponseHeaders().set("Content-Type","text/event-stream");e.sendResponseHeaders(200,0);
   e.getResponseBody().write("data: {\"choices\":[{\"delta\":{\"role\":\"assistant\"}}]}\n\n".getBytes(StandardCharsets.UTF_8));e.getResponseBody().flush();Thread.sleep(90);
   e.getResponseBody().write("data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"ok\"}}]}\n\ndata: [DONE]\n\n".getBytes(StandardCharsets.UTF_8));e.close();
  }catch(Exception ignored){e.close();}});
  server.createContext("/json",e->reply(e,200,"application/json","{\"choices\":[{\"message\":{\"content\":\"ok\"}}]}"));
  server.createContext("/staged",e->{try{
   e.getRequestBody().readAllBytes();e.getResponseHeaders().set("Content-Type","text/plain");e.sendResponseHeaders(200,0);
   e.getResponseBody().write("\uFEFF: keepalive\r\ndata: {\"choices\":[{\"delta\":{\"role\":\"assistant\"}}]}\r\n\r\n".getBytes(StandardCharsets.UTF_8));e.getResponseBody().flush();Thread.sleep(120);
   e.getResponseBody().write("data: {\"choices\":[{\r\ndata: \"delta\":{\"reasoning_content\":\"thinking\"}}]}\r\n\r\n".getBytes(StandardCharsets.UTF_8));e.getResponseBody().flush();Thread.sleep(180);
   e.getResponseBody().write("data: {\"choices\":[{\"delta\":{\"content\":\"OK\"}}]}\n\n".getBytes(StandardCharsets.UTF_8));e.getResponseBody().flush();Thread.sleep(100);
   e.getResponseBody().write("data: [DONE]\n\n".getBytes(StandardCharsets.UTF_8));
  }catch(Exception ignored){}finally{e.close();}});
  server.createContext("/empty",e->reply(e,200,"text/event-stream","data: {\"choices\":[{\"delta\":{\"role\":\"assistant\"}}]}\n\ndata: [DONE]\n\n"));
  server.createContext("/error",e->reply(e,200,"text/event-stream","data: {\"error\":{\"message\":\"test-only-secret\"}}\n\n"));
  server.createContext("/slow",e->{try{requests++;Thread.sleep(4000);reply(e,200,"text/plain","late");}catch(Exception ignored){e.close();}});
  server.createContext("/redirect",e->{e.getResponseHeaders().set("Location","/health");e.sendResponseHeaders(302,-1);e.close();});
  server.start();String base="http://127.0.0.1:"+server.getAddress().getPort();
  try {
   JSONObject model=service("model","ai",base+"/sse"), site=service("site","http",base+"/health");
   JSONObject result=MonitorProbe.run(model,new MonitorProbe.Operation());
   check(result.getBoolean("ok")&&result.getLong("latencyMs")>=70&&result.getString("measurement").equals("ttft"),"Actual first reasoning content");
   check(authorization.equals("Bearer test-only"),"Model authorization");JSONObject body=new JSONObject(requestBody);
   check(body.getString("model").equals("tiny")&&body.getBoolean("stream")&&!body.has("max_tokens")&&!body.has("temperature"),"Probe avoids truncating reasoning or forcing sampling options");
   check(body.getJSONArray("messages").getJSONObject(0).getString("content").equals("Reply with only the word OK"),"Short probe prompt");
   model.put("url",base+"/json");result=MonitorProbe.run(model,new MonitorProbe.Operation());check(result.getBoolean("ok")&&result.getString("measurement").equals("response"),"Buffered response");
   check(result.getLong("ttftMs")==0&&result.getLong("contentMs")==0,"Buffered response never invents a first token");
   model.put("url",base+"/staged");result=MonitorProbe.run(model,new MonitorProbe.Operation());
   check(result.getBoolean("ok")&&result.getString("firstOutputKind").equals("reasoning"),"Multiline SSE and wrong content type still stream");
   check(result.getLong("ttftMs")>=100&&result.getLong("contentMs")==0,"Metadata excluded and probe ends on reasoning before answer");
   check(result.getLong("firstEventMs")<result.getLong("ttftMs"),"First data frame is separate from first model output");
   check(result.getLong("totalMs")<300&&result.getLong("latencyMs")==result.getLong("ttftMs"),"No wait for completion after first output");
   check(result.getString("probeMode").equals("first-output"),"Probe mode is explicit");
   model.put("url",base+"/empty");check(!MonitorProbe.run(model,new MonitorProbe.Operation()).getBoolean("ok"),"Role is not output");
   model.put("url",base+"/error");result=MonitorProbe.run(model,new MonitorProbe.Operation());check(!result.getBoolean("ok")&&!result.toString().contains("secret"),"Safe error result");
   model.put("url",base+"/redirect");check(MonitorProbe.run(model,new MonitorProbe.Operation()).getInt("status")==302,"No credential redirects");
   site.put("keyword","ready");check(MonitorProbe.run(site,new MonitorProbe.Operation()).getBoolean("ok"),"Keyword success");check(authorization==null,"Site has no key");
   site.put("keyword","absent");check(!MonitorProbe.run(site,new MonitorProbe.Operation()).getBoolean("ok"),"Keyword failure");
   site.put("url",base+"/bad");check(MonitorProbe.run(site,new MonitorProbe.Operation()).getInt("status")==503,"HTTP failure");
   site.put("url",base+"/slow").put("timeoutMs",2000);long start=System.currentTimeMillis();result=MonitorProbe.run(site,new MonitorProbe.Operation());
   check(!result.getBoolean("ok")&&result.getString("note").contains("超时")&&System.currentTimeMillis()-start<3000,"Bounded deadline");
   MonitorProbe.Operation cancelled=new MonitorProbe.Operation();cancelled.cancel();boolean threw=false;
   try{MonitorProbe.run(site,cancelled);}catch(java.io.InterruptedIOException e){threw=true;}check(threw,"Cancelled work is not a failed sample");
   System.out.println("Native probes: HTTP, keywords, SSE first content, JSON fallback, errors, credential isolation, deadline and cancellation passed.");

   model=service("model","ai",base+"/sse");site=service("site","http",base+"/health");JSONObject original=state(model,site);
   JSONObject snapshot=MonitorBackgroundStore.sync(context,original);
   check(snapshot.getJSONObject("schedules").getJSONObject("ai").getInt("intervalSec")==900,"Minimum background period");
   check(Context.SCHEDULER.jobs.get(5192).period==1800000&&Context.SCHEDULER.jobs.get(5191).persisted,"Independent persisted jobs");
   check(Context.SCHEDULER.jobs.get(5191).extras.size()==1&&!Context.SCHEDULER.jobs.get(5191).extras.toString().contains("test-only"),"No credentials in Job extras");
   check(!snapshot.toString().contains("test-only"),"No credentials in snapshot");int schedules=Context.SCHEDULER.schedules;
   MonitorBackgroundStore.sync(context,original);check(Context.SCHEDULER.schedules==schedules,"Unchanged sync retains schedule");
   long now=System.currentTimeMillis();
   check(MonitorBackgroundStore.record(context,model,sample(now,true,5000))==null,"Green threshold");
   check(MonitorBackgroundStore.record(context,model,sample(now+1,true,10000))==null,"Yellow threshold");
   check(MonitorBackgroundStore.record(context,model,sample(now+2,true,10001))!=null,"Red slow alert");
   check(MonitorBackgroundStore.record(context,model,sample(now+3,false,10))==null,"Deduplicated red");
   check(MonitorBackgroundStore.record(context,model,sample(now+4,true,10))==null,"Recovered");
   check(MonitorBackgroundStore.record(context,model,sample(now+5,false,10))!=null,"Alert after recovery");
   snapshot=MonitorBackgroundStore.sync(new Context(),original);
   check(snapshot.getJSONArray("services").getJSONObject(0).getLong("lastCheckAt")==now+5,"Stale foreground cannot overwrite background");
   check(snapshot.getJSONArray("services").getJSONObject(0).getBoolean("alertedRed"),"Dedup survives recreated process context");
   for(int i=6;i<44;i++)MonitorBackgroundStore.record(context,model,sample(now+i,true,5));
   snapshot=MonitorBackgroundStore.sync(context,original);check(snapshot.getJSONArray("services").getJSONObject(0).getJSONArray("history").length()==30,"History cap");
   check(MonitorBackgroundStore.due(context,"ai",now+900000).isEmpty(),"Recent foreground check suppresses duplicate background");
   JSONObject changed=copy(original);changed.getJSONArray("services").getJSONObject(0).put("url",base+"/json");MonitorBackgroundStore.sync(context,changed);
   check(MonitorBackgroundStore.record(context,model,sample(now+50,false,1))==null,"Edited endpoint rejects old response");
   changed.getJSONObject("intervals").put("ai",0);MonitorBackgroundStore.sync(context,changed);
   check(!Context.SCHEDULER.jobs.containsKey(5191)&&Context.SCHEDULER.jobs.containsKey(5192),"Disable cancels only that group");
   System.out.println("Native persistence: independent schedules, process recreation, history merge, stale rejection, thresholds, recovery alerts and cancellation passed.");

   Context.PREFS.clear();Context.SCHEDULER.jobs.clear();MonitorAlertsPlugin.SENT.clear();
   JSONObject bad=service("job-site","http",base+"/bad");MonitorBackgroundStore.sync(context,state(bad));
   android.os.PersistableBundle extras=new android.os.PersistableBundle();extras.putString("kind","http");JobParameters params=new JobParameters(5192,extras);
   MonitorJobService job=new MonitorJobService();MonitorJobService.setForeground(false);int before=requests;
   check(job.onStartJob(params),"Background job starts");await(()->job.completed==1);
   check(requests==before+1&&MonitorAlertsPlugin.SENT.size()==1,"Job checked and notified without WebView");
   snapshot=MonitorBackgroundStore.sync(context,state(bad));check(snapshot.getJSONArray("services").getJSONObject(0).getJSONArray("history").getJSONObject(0).getString("source").equals("background"),"Job result persisted");
   MonitorJobService.setForeground(true);check(!job.onStartJob(params),"Foreground suppresses Job");job.onDestroy();
   Context.PREFS.clear();JSONObject slow=service("slow","http",base+"/slow");MonitorBackgroundStore.sync(context,state(slow));
   MonitorJobService second=new MonitorJobService();MonitorJobService.setForeground(false);before=requests;check(second.onStartJob(params),"Second job");final int wanted=before+1;await(()->requests>=wanted);
   MonitorJobService.setForeground(true);await(()->second.completed==1);
   snapshot=MonitorBackgroundStore.sync(context,state(slow));check(snapshot.getJSONArray("services").getJSONObject(0).getJSONArray("history").isEmpty(),"Return to foreground creates no false failure");second.onDestroy();
   System.out.println("Native JobService: background execution, stored result, native alert, foreground suppression and cancellation passed.");
  } finally {server.stop(0);serverPool.shutdownNow();}
 }
}'''
}
with tempfile.TemporaryDirectory(prefix='monitor-java-') as folder:
    folder=Path(folder)
    for name,content in sources.items():
        dest=folder/name;dest.parent.mkdir(parents=True,exist_ok=True);dest.write_text(content,encoding='utf-8')
    classes=folder/'classes';classes.mkdir()
    production=root/'android/app/src/main/java/com/framegif/studio'
    files=list(folder.rglob('*.java'))+[production/name for name in ('ModelStream.java','MonitorProbe.java','MonitorBackgroundStore.java','MonitorJobService.java')]
    subprocess.run(['javac','-encoding','UTF-8','-cp',str(jar),'-d',str(classes),*map(str,files)],check=True)
    subprocess.run(['java','-cp',str(classes)+os.pathsep+str(jar),'com.framegif.studio.MonitorTest'],check=True,timeout=30)
