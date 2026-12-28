const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),out=path.join(root,'release/regression-v1.32');
fs.mkdirSync(out,{recursive:true});
const results=[];
const suite=JSON.parse(fs.readFileSync(path.join(root,'release/regression-v1.30/existing-tests.json'),'utf8')).map(t=>t.test);
suite.push('test-storage-consistency.cjs','verify-icons.cjs','test-chengkong-ui.cjs','test-chat-layout.cjs');
for(const test of suite){
 const start=Date.now(),p=spawnSync(test.endsWith('.py')?'python':process.execPath,[path.join(root,'scripts',test)],{cwd:root,env:{...process.env,APP_AUDIT_DIR:out},encoding:'utf8',timeout:360000,maxBuffer:10*1024*1024});
 fs.writeFileSync(path.join(out,test+'.log'),(p.stdout||'')+'\n'+(p.stderr||'')+(p.error?.stack||''));
 results.push({test,exitCode:p.status,signal:p.signal,durationMs:Date.now()-start});
 fs.writeFileSync(path.join(out,'existing-tests.json'),JSON.stringify(results,null,2));
 console.log(test,p.status===0?'PASS':'FAIL',Date.now()-start);
 if(p.status!==0)console.log((p.stderr||p.stdout||'').slice(-2000));
}
if(results.some(t=>t.exitCode!==0))process.exitCode=1;
