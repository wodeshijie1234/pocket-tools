const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const turn=()=>new Promise(resolve=>setImmediate(resolve));

async function main(){
  const listeners=new Map(),requests=new Map();let latest;
  global.window=global;
  global.Capacitor={PluginHeaders:[{name:'NetProbe',methods:[{name:'addListener',rtype:'callback'},
    ...['streamChat','abortStream','removeListener'].map(name=>({name,rtype:'promise'}))]}],
    nativeCallback(plugin,method,args,callback){const id=crypto.randomUUID();listeners.set(id,callback);return id;},
    async nativePromise(plugin,method,args){
      if(method==='removeListener')return listeners.delete(args.callbackId);
      if(method==='streamChat'){latest=args;return new Promise(resolve=>requests.set(args.requestId,resolve));}
    }
  };
  const {streamRelayChat,createSseDecoder}=await import('../android-ui/src/net-bridge.js');
  const options={url:'https://fixture.invalid',apiKey:'test-only',payload:{model:'tiny',stream:true}};
  const emit=(ms,delta)=>listeners.forEach(cb=>cb({requestId:latest.requestId,elapsedMs:ms,data:JSON.stringify({choices:[{delta}]})}));
  let task=streamRelayChat(options);await turn();
  emit(20,{role:'assistant'});emit(30,{content:' '});emit(700,{reasoning_content:'thinking'});emit(2400,{content:'OK'});
  requests.get(latest.requestId)({ok:true,status:200,totalMs:2900,headerMs:10});
  let result=await task.promise;
  assert.equal(result.ttftMs,700);assert.equal(result.reasoningMs,700);assert.equal(result.contentMs,2400);
  assert.equal(result.firstOutputKind,'reasoning');assert.equal(result.totalMs,2900);
  task=streamRelayChat(options);await turn();emit(340,{content:'OK'});
  requests.get(latest.requestId)({ok:false,status:200,totalMs:2000,errorKind:'timeout',error:'连接超时'});
  result=await task.promise;assert.equal(result.ok,false);assert.equal(result.ttftMs,340);assert.equal(result.totalMs,2000);
  task=streamRelayChat(options);await turn();
  requests.get(latest.requestId)({ok:true,status:200,totalMs:3300,rawFallback:JSON.stringify({choices:[{message:{content:'OK'}}]})});
  result=await task.promise;assert.equal(result.buffered,true);assert.equal(result.ttftMs,0);assert.equal(result.totalMs,3300);
  assert.equal(listeners.size,0);

  const events=[];const parser=createSseDecoder((data,ms)=>events.push({data,ms}));
  parser.push('\uFEFF: keepalive\r',2);
  parser.push('\ndata: {"choices":[{\r\ndata: "delta":{"content":"OK"}}]}\r',50);
  assert.equal(events.length,0);
  parser.push('\n\r\n',70);
  assert.equal(JSON.parse(events[0].data).choices[0].delta.content,'OK');assert.equal(events[0].ms,70);
  parser.push('data: [DONE]\n\n',80);assert.equal(parser.ended,true);

  window.Capacitor.PluginHeaders=[];
  const originalPerformance=global.performance;let now=0,controller;
  global.performance={now:()=>now};const encoder=new TextEncoder();
  global.fetch=async()=>new Response(new ReadableStream({start(c){controller=c;}}),{headers:{'Content-Type':'text/plain'}});
  task=streamRelayChat(options);await turn();
  now=50;controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"role":"assistant"}}]}\n\n'));await turn();
  now=900;controller.enqueue(encoder.encode('data: {"choices":[{\ndata: "delta":{"reasoning_content":"think"}}]}\n\n'));await turn();
  now=2900;controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"OK"}}]}\n\n'));await turn();
  now=3300;controller.enqueue(encoder.encode('data: [DONE]\n\n'));
  result=await task.promise;
  assert.equal(result.ttftMs,900);assert.equal(result.reasoningMs,900);assert.equal(result.contentMs,2900);
  assert.equal(result.buffered,false);assert.equal(result.totalMs,3300);
  global.fetch=async()=>{now=800;return new Response(JSON.stringify({choices:[{message:{content:'OK'}}]}),{headers:{'Content-Type':'application/json'}});};
  now=0;result=await streamRelayChat(options).promise;
  assert.equal(result.ttftMs,0);assert.equal(result.buffered,true);assert.equal(result.totalMs,800);
  global.performance=originalPerformance;

  const source=fs.readFileSync(path.join(__dirname,'../android-ui/src/relay-monitor.js'),'utf8');
  const helpers=source.slice(source.indexOf('function timingLabel'),source.indexOf('function isTimeout'));
  const context={};vm.createContext(context);vm.runInContext(helpers+';this.average=timingAverage;this.label=timingLabel;',context);
  const ai={kind:'ai'};
  const history=[{ok:true,latencyMs:400,measurement:'ttft'},{ok:true,latencyMs:800,measurement:'ttft'},
    {ok:false,latencyMs:20000,measurement:'ttft'},{ok:true,latencyMs:900,measurement:'response'}];
  assert.equal(context.average(ai,history),700);
  assert.equal(context.average(ai,history.slice(2)),900);
  assert.equal(context.label(ai,{ok:true,latencyMs:900,measurement:'response'}),'响应');
  assert.equal(context.label(ai,{ok:false,latencyMs:20000,measurement:'ttft'}),'耗时');
  assert.equal(context.label(ai,{ok:false,timingVersion:2,measurement:'ttft',firstOutputKind:'reasoning'}),'思考首字');
  const matching=source.slice(source.indexOf('function modelEndpoint'),source.indexOf('function defaultRelayState'));
  const matcher={URL,buildRelayEndpoint:base=>base+'/v1/chat/completions'};
  vm.createContext(matcher);vm.runInContext(matching+';this.matches=matchesModel;',matcher);
  const station={baseUrl:'https://fixture.invalid',apiKey:'account-a'};
  const service={kind:'ai',baseUrl:station.baseUrl,apiKey:'account-b',model:'tiny'};
  assert.equal(matcher.matches(service,station,'tiny'),false);
  service.apiKey='Bearer account-a';assert.equal(matcher.matches(service,station,'tiny'),true);
  console.log('Timing passed: native/browser reasoning and answer separation, metadata exclusion, partial timeout, buffered response, multiline SSE and valid-sample averages.');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
