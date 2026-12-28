const assert=require('node:assert/strict');
const {mock}=require('node:test');
const turn=()=>new Promise(resolve=>setImmediate(resolve));

async function main(){
  const listeners=new Map(), requests=new Map(), aborts=[];
  let latest;
  global.window=global;
  global.Capacitor={
    PluginHeaders:[{name:'NetProbe',methods:[
      {name:'addListener',rtype:'callback'},
      ...['streamChat','abortStream','removeListener'].map(name=>({name,rtype:'promise'}))
    ]}],
    nativeCallback(plugin,method,args,callback){
      const key=crypto.randomUUID();
      listeners.set(key,callback);
      return key;
    },
    async nativePromise(plugin,method,args){
      if(method==='removeListener')return listeners.delete(args.callbackId);
      if(method==='abortStream'){
        aborts.push(args.requestId);
        requests.get(args.requestId)?.({ok:false,aborted:true});
      }
      if(method==='streamChat'){
        latest=args;
        return new Promise(resolve=>requests.set(args.requestId,resolve));
      }
    }
  };
  const {streamConversation,chatFailure}=await import('../android-ui/src/chat-stream.js');
  const {streamRelayChat}=await import('../android-ui/src/net-bridge.js');
  mock.timers.enable({apis:['setTimeout']});
  const advance=ms=>mock.timers.tick(ms);
  const chunks=[];
  const request={url:'https://fixture.invalid',apiKey:'fixture',payload:{model:'demo',stream:true},
    onDelta:d=>chunks.push(d)};
  const emit=(elapsedMs,delta)=>listeners.forEach(cb=>cb({
    requestId:latest.requestId,elapsedMs,data:JSON.stringify({choices:[{delta}]})
  }));
  const native=streamConversation(request);
  await turn();
  assert.equal(latest.timeoutMs,300000);
  assert.equal(latest.totalTimeout,false);
  advance(299999);
  assert.equal(aborts.length,0);
  emit(299999,{reasoning_content:'思考'});
  for(let i=1;i<=6;i++){
    advance(89000);
    emit(299999+i*89000,{content:String(i)});
  }
  requests.get(latest.requestId)({ok:true,status:200,totalMs:834000});
  // Successful native calls drain outstanding bridge events for 25 ms before settling.
  await turn();advance(25);
  const finished=await native.promise;
  assert.equal(finished.ttftMs,299999);
  assert.equal(finished.text,'123456');
  assert.equal(listeners.size,0);
  advance(300000);
  assert.equal(aborts.length,0);

  const slow=streamConversation(request);
  await turn();
  advance(299999);
  emit(299999,{role:'assistant',content:' '});
  advance(1);
  assert.equal((await slow.promise).errorKind,'first');
  await turn();
  assert.deepEqual(aborts,[latest.requestId]);
  const partial=streamConversation(request);
  await turn();
  emit(150,{content:'一半'});
  advance(89999);
  assert.equal(aborts.length,1);
  advance(1);
  assert.equal((await partial.promise).errorKind,'idle');
  await turn();
  assert.equal(aborts.length,2);
  assert.equal(listeners.size,0);
  const probe=streamRelayChat({...request,timeoutMs:20000});
  await turn();
  assert.equal(latest.timeoutMs,20000);
  assert.equal(latest.totalTimeout,true);
  requests.get(latest.requestId)({ok:false,status:0,error:'连接超时'});
  assert.equal((await probe.promise).error,'连接超时');

  window.Capacitor.PluginHeaders=[];
  const encoder=new TextEncoder();
  let controller,signal;
  global.fetch=async(url,init)=>{
    signal=init.signal;
    return new Response(new ReadableStream({start(ctrl){controller=ctrl;}}),{headers:{'Content-Type':'text/event-stream'}});
  };
  const stream=streamConversation(request);
  await turn();
  advance(200000);
  for(let i=0;i<5;i++){
    advance(85000);
    assert.equal(signal.aborted,false);
    controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"a"}}]}\n\n'));
    await turn();
  }
  controller.enqueue(encoder.encode('data: [DONE]\n\n'));
  assert.equal((await stream.promise).text,'aaaaa');
  advance(300000);
  assert.equal(signal.aborted,false);
  mock.timers.reset();
  for (const [result,expected] of [
    [{status:504,error:'timeout'},/网关等待上游/],
    [{status:401,error:'fixture'},/认证失败/],
    [{status:0,error:'Failed to fetch'},/网络请求失败/],
    [{status:200,errorKind:'format'},/无法解析/],
    [{status:200,error:'未收到有效的模型回复'},/没有返回有效内容/]
  ]) {
    const label=chatFailure(result,'','fixture');
    assert.match(label,expected);
    assert.doesNotMatch(label,/fixture/);
  }
  console.log('Simulated native and browser streams: 299.999s first token, 834s generation, 300s timeout, 90s idle, cancellation, error hints and fixed probe deadline passed.');
}
let complete=false;
process.once('beforeExit',()=>{if(!complete){console.error('Unsettled stream test');process.exitCode=1;}});
main().then(()=>{complete=true;}).catch(error=>{console.error(error);process.exitCode=1;});
