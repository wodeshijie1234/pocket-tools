const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../android-ui/src/monitor-background.js'),'utf8')
  .replace(/^import .*$/mg,'').replace('export function createBackgroundMonitor','function createBackgroundMonitor');
const state={intervals:{ai:15,http:1800},alerts:{ai:true,http:true},services:[{
  id:'model',name:'model',kind:'ai',url:'https://fixture.invalid/v1/chat/completions',baseUrl:'https://fixture.invalid',
  apiKey:'test-only',model:'tiny',enabled:true,timeoutMs:20000,history:[{ts:1,ok:true,latencyMs:8}]
}]};
let persist=0,updates=0,active=0,maxActive=0,responder;
const calls=[];
const context={window:{Capacitor:{PluginHeaders:[{name:'MonitorBackground'}]}},
  registerPlugin:()=>({sync:async input=>{
    calls.push(input);maxActive=Math.max(maxActive,++active);
    try{return await responder(input);}finally{active--;}
  }}),
  buildRelayEndpoint:(url)=>url.replace(/\/+$/,'').replace(/\/chat\/completions$/,'').replace(/\/v1$/,'')+'/v1/chat/completions'};
vm.createContext(context);vm.runInContext(source+';this.make=createBackgroundMonitor',context);
const bridge=context.make({getState:()=>state,persist:()=>persist++,onChanged:()=>updates++});
const reply=(ts,red=true)=>({schedules:{ai:{scheduled:true},http:{scheduled:true}},services:[{
  id:'model',history:[{ts,ok:!red,latencyMs:12000,source:'background'}],alertedRed:red
}]});
async function main(){
  responder=async()=>reply(9);
  await bridge.sync();
  assert.equal(state.services[0].history[0].ts,9);assert.equal(state.services[0].alertedRed,true);
  assert.equal(persist,1);assert.equal(bridge.ready,true);
  assert.match(bridge.description('ai',15,1),/15 分钟/);
  assert.match(bridge.description('http',1800,1),/30 分钟/);
  assert.match(bridge.description('ai',0,1),/关闭/);
  assert.equal(calls[0].state.services[0].url,'https://fixture.invalid/v1/chat/completions');
  assert.equal(calls[0].state.services[0].apiKey,'test-only');
  assert.deepEqual(Object.keys(calls[0].state).sort(),['alertDeliveryVersion','alerts','intervals','services']);
  assert.equal(calls[0].state.alertDeliveryVersion,2);
  responder=async()=>reply(2);
  await bridge.sync();assert.equal(state.services[0].history[0].ts,9);
  responder=async()=>{state.services[0].baseUrl='https://changed.invalid';return reply(20);};
  await bridge.sync();assert.equal(state.services[0].history[0].ts,9);
  responder=async()=>{throw Error('mock failure');};await bridge.sync();
  assert.match(bridge.description('ai',15,1),/未安排成功/);
  responder=async()=>{await new Promise(resolve=>setTimeout(resolve,10));return reply(30,false);};
  await Promise.all([bridge.sync(),bridge.sync(),bridge.sync()]);
  assert.equal(maxActive,1);assert.equal(state.services[0].history[0].ts,30);
  assert.equal(state.services[0].alertedRed,false);
  state.services[0].history[0].ok=false;
  responder=async()=>{
    state.services[0].alertedRed=true;
    const response=reply(30);
    response.services[0].alertedRed=false;
    return response;
  };
  await bridge.sync();
  assert.equal(state.services[0].alertedRed,true,'A stale sync cannot undo a newly delivered notification');
  context.window.Capacitor.PluginHeaders=[];
  assert.match(bridge.description('ai',15,1),/网页预览/);
  console.log('Background bridge: merged latest samples, rejected stale endpoints, serialized sync, preserved alert deduplication and recovered from bridge errors.');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
