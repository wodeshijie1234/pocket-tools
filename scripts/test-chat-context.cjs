const assert=require('node:assert/strict');

async function main(){
  const {buildMessages}=await import('../android-ui/src/chat-files.js');
  const current=content=>({role:'user',content,files:[]});
  const failed=content=>({role:'assistant',content,error:'请求失败'});
  const thread=messages=>({messages});

  assert.deepEqual(await buildMessages(
    thread([current('先前问题'),failed('')]),current('继续'),[],'',2
  ),[{role:'user',content:'先前问题\n\n继续'}]);

  assert.deepEqual(await buildMessages(
    thread([current('问题'),failed('收到的部分内容'),current('后续问题'),{role:'assistant',content:'完整回复'}]),
    current('新问题'),[],'',4
  ),[
    {role:'user',content:'问题'},
    {role:'assistant',content:'收到的部分内容'},
    {role:'user',content:'后续问题'},
    {role:'assistant',content:'完整回复'},
    {role:'user',content:'新问题'}
  ]);

  assert.deepEqual(await buildMessages(
    thread([current('只重试这个问题'),failed('旧的部分')]),current('只重试这个问题'),[],'',0
  ),[{role:'user',content:'只重试这个问题'}]);

  const withSystem=await buildMessages(thread([]),current('正文'),[], '系统规则');
  assert.deepEqual(withSystem,[
    {role:'system',content:'系统规则'},
    {role:'user',content:'正文'}
  ]);
  const isolated=await buildMessages({contextStart:2,messages:[current('旧地址'),failed('')]},current('继续'),[],'');
  assert.deepEqual(isolated,[{role:'user',content:'继续'}]);
  const history=Array.from({length:10},(_,i)=>[current('第'+i+'题'),failed('')]).flat();
  const tail=await buildMessages(thread(history),current('继续'),[],'');
  assert.doesNotMatch(tail[0].content,/第3题/);
  assert.match(tail[0].content,/第4题.*第9题.*继续/s);
  const longAnswer='开头'+'文'.repeat(12000)+'结尾';
  const clipped=await buildMessages(thread([current('写一篇长文'),{role:'assistant',content:longAnswer}]),current('继续'),[],'',2,4096);
  assert.match(clipped[1].content,/^开头.*中间内容已省略.*结尾$/s);
  assert.ok(clipped[1].content.length * 0.75 < 4096 * 0.85);
  const big=thread([current('字'.repeat(50000)),{role:'assistant',content:'词'.repeat(50000)}]);
  assert.deepEqual(await buildMessages(big,current('继续'),[],'',2,32768),[{role:'user',content:'继续'}]);
  assert.equal((await buildMessages(big,current('继续'),[],'',2,131072)).length,3);
  assert.equal((await buildMessages(big,current('继续'),[],'',2,-1)).length,3);
  await assert.rejects(buildMessages(thread([]),current('字'.repeat(50000)),[],'',0,32768),/超过所选上下文/);
  await assert.rejects(buildMessages(thread([]),current('读附件'),[{kind:'text',size:150000,data:'字'.repeat(50000)}],'',0,32768),/超过所选上下文/);
  console.log('Failed-turn continuation, partial output, retry context and system prompt passed.');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
