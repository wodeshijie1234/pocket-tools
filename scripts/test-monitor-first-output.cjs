const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const turn=()=>new Promise(resolve=>setImmediate(resolve));
const encoder=new TextEncoder();
const event=delta=>'data: '+JSON.stringify({model:'fixture-model',choices:[{delta}]})+'\n\n';

async function main(){
  const listeners=new Map();let nativeResult,nativeArgs;
  global.window=global;
  const nativeHeaders=[{name:'NetProbe',methods:[{name:'addListener',rtype:'callback'},
    ...['streamChat','abortStream','removeListener'].map(name=>({name,rtype:'promise'}))]}];
  global.Capacitor={PluginHeaders:nativeHeaders,
    nativeCallback(plugin,method,args,callback){const id=crypto.randomUUID();listeners.set(id,callback);return id;},
    async nativePromise(plugin,method,args){
      if(method==='removeListener')return listeners.delete(args.callbackId);
      if(method==='streamChat'){nativeArgs=args;return nativeResult;}
    }
  };
  const {streamRelayChat}=await import('../android-ui/src/net-bridge.js');
  global.Capacitor.PluginHeaders=[];
  const options={url:'https://fixture.invalid',apiKey:'test-only',payload:{model:'fixture-model',stream:true},
    timeoutMs:250,stopAtFirstOutput:true};
  let controller,cancelled=false;
  global.fetch=async(_url,{signal})=>new Response(new ReadableStream({
    start(c){controller=c;signal.addEventListener('abort',()=>{try{c.error(new DOMException('Aborted','AbortError'));}catch{}});},
    cancel(){cancelled=true;}
  }),{headers:{'Content-Type':'text/event-stream'}});
  let task=streamRelayChat(options);await turn();
  controller.enqueue(encoder.encode(event({role:'assistant'})+event({content:' '})+event({content:'OK'})));
  let result=await task.promise;
  assert.equal(result.ok,true,'A valid first output must succeed even if the response never finishes');
  assert.ok(result.ttftMs>0&&result.totalMs<250,'Finish at first output, before the whole-response timeout');
  assert.equal(result.firstOutputKind,'content');assert.equal(cancelled,true,'Cancel the remaining response');
  assert.equal(result.probeMode,'first-output');

  cancelled=false;task=streamRelayChat(options);await turn();
  let settled=false;task.promise.then(()=>settled=true);
  controller.enqueue(encoder.encode(event({role:'assistant'})+event({content:'   '})));await turn();
  assert.equal(settled,false,'Role-only and whitespace frames are not a valid first output');
  controller.enqueue(encoder.encode(event({reasoning_content:'thinking'})));
  result=await task.promise;
  assert.equal(result.ok,true);assert.equal(result.firstOutputKind,'reasoning');
  assert.ok(result.reasoningMs>0);assert.equal(result.contentMs,0);

  task=streamRelayChat(options);await turn();
  controller.enqueue(encoder.encode(event({content:'OK'})+'data: {"error":{"message":"late failure"}}\n\n'));
  result=await task.promise;assert.equal(result.ok,true,'Events after the first output do not change a first-output probe');

  task=streamRelayChat(options);await turn();
  controller.enqueue(encoder.encode('data: {"error":{"message":"request rejected"}}\n\n'));
  result=await task.promise;assert.equal(result.ok,false);assert.match(result.error,/request rejected/);

  task=streamRelayChat({...options,timeoutMs:35});await turn();
  controller.enqueue(encoder.encode(event({role:'assistant'})));
  result=await task.promise;assert.equal(result.ok,false);assert.equal(result.ttftMs,0);
  assert.equal(result.errorKind,'timeout');

  global.fetch=async()=>new Response(JSON.stringify({choices:[{message:{content:'OK'}}]}),{headers:{'Content-Type':'application/json'}});
  result=await streamRelayChat(options).promise;
  assert.equal(result.ok,true);assert.equal(result.buffered,true);assert.equal(result.ttftMs,0);

  // The native result can overtake an asynchronously delivered listener event.
  global.Capacitor.PluginHeaders=nativeHeaders;
  nativeResult={ok:true,status:200,ttftMs:450,firstEventMs:40,contentMs:450,reasoningMs:0,
    firstOutputKind:'content',headerMs:30,totalMs:451,probeMode:'first-output',
    firstOutputPayload:JSON.stringify({model:'fixture-model',choices:[{delta:{content:'OK'}}]})};
  result=await streamRelayChat(options).promise;
  assert.equal(nativeArgs.stopAtFirstOutput,true);assert.equal(result.ok,true);
  assert.equal(result.text,'OK');assert.equal(result.ttftMs,450);assert.equal(result.firstEventMs,40);
  assert.equal(listeners.size,0);

  const source=fs.readFileSync(path.join(__dirname,'../android-ui/src/relay-monitor.js'),'utf8');
  const probeSource=source.slice(source.indexOf('async function probeSingleService'),source.indexOf('async function inspect'));
  let requested;
  const context={buildRelayEndpoint:base=>base+'/v1/chat/completions',Date,
    streamRelayChat(options){requested=options;return {promise:Promise.resolve({ok:true,status:200,
      ttftMs:450,totalMs:451,text:'OK',firstOutputKind:'content',probeMode:'first-output'})};}};
  vm.createContext(context);vm.runInContext(probeSource+';this.probe=probeSingleService;',context);
  const sample=await context.probe({kind:'ai',baseUrl:'https://fixture.invalid',model:'fixture-model',apiKey:'test-only'});
  assert.equal(requested.stopAtFirstOutput,true);assert.equal(sample.ok,true);assert.equal(sample.latencyMs,450);
  assert.equal(sample.probeMode,'first-output');
  assert.equal(requested.payload.max_tokens,undefined,'Do not truncate reasoning to a four-token completion budget');
  assert.equal(requested.payload.temperature,undefined,'Do not force unsupported sampling options');
  assert.equal(requested.payload.messages[0].content,'Reply with only the word OK','Foreground and background use the same probe prompt');
  console.log('First-output probes passed: unfinished stream, early reasoning, metadata exclusion, late error, true timeout, buffered fallback, native delivery order and real monitor request.');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
