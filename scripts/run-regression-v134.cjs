const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),out=path.join(root,'release/regression-v1.34');
const javaHome=process.env.JAVA_HOME || path.join(process.env.TEMP || '', 'gif-apk-tools/jdk/zulu21.50.19-ca-jdk21.0.11-win_x64');
const env={...process.env,APP_AUDIT_DIR:out};
if(fs.existsSync(path.join(javaHome,'bin/javac.exe'))){env.JAVA_HOME=javaHome;env.PATH=path.join(javaHome,'bin')+path.delimiter+(process.env.PATH || '');}
fs.mkdirSync(out,{recursive:true});
const results=[];
const suite=JSON.parse(fs.readFileSync(path.join(root,'release/regression-v1.30/existing-tests.json'),'utf8')).map(t=>t.test);
suite.push('test-storage-consistency.cjs','verify-icons.cjs','test-chengkong-ui.cjs','test-chat-layout.cjs','test-monitor-first-output.cjs','test-navigation-v134.cjs');
for(const test of suite){
 const start=Date.now(),p=spawnSync(test.endsWith('.py')?'python':process.execPath,[path.join(root,'scripts',test)],{cwd:root,env,encoding:'utf8',timeout:360000,maxBuffer:10*1024*1024});
 fs.writeFileSync(path.join(out,test+'.log'),(p.stdout||'')+'\n'+(p.stderr||'')+(p.error?.stack||''));
 results.push({test,exitCode:p.status,signal:p.signal,durationMs:Date.now()-start});
 fs.writeFileSync(path.join(out,'existing-tests.json'),JSON.stringify(results,null,2));
 console.log(test,p.status===0?'PASS':'FAIL',Date.now()-start);
 if(p.status!==0)console.log((p.stderr||p.stdout||'').slice(-2000));
}
if(results.some(t=>t.exitCode!==0))process.exitCode=1;
