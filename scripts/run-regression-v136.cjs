const fs=require('node:fs'),path=require('node:path'),{execFile}=require('node:child_process');
const root=path.resolve(__dirname,'..'),out=path.join(root,'release/regression-v1.36');
const javaHome=process.env.JAVA_HOME || path.join(process.env.TEMP || '', 'gif-apk-tools/jdk/zulu21.50.19-ca-jdk21.0.11-win_x64');
const env={...process.env,APP_AUDIT_DIR:out};
if(fs.existsSync(path.join(javaHome,'bin/javac.exe'))){env.JAVA_HOME=javaHome;env.PATH=path.join(javaHome,'bin')+path.delimiter+(process.env.PATH || '');}
fs.mkdirSync(out,{recursive:true});
if(fs.existsSync(path.join(out,'existing-tests.json'))) {
 const archive=path.join(out,'previous-run-'+Date.now());
 fs.mkdirSync(archive);
 for(const file of fs.readdirSync(out).filter(f=>f==='existing-tests.json'||f.endsWith('.log')))fs.renameSync(path.join(out,file),path.join(archive,file));
}
const results=[];
// Separate output files, one result writer. Keep timing-sensitive browser tests together.
const groups=[
 ['test-monitor-timing-ui.cjs','test-monitor-alert-delivery.cjs','test-monitor-background-ui.cjs','test-monitor-split.cjs','test-launch.cjs','test-tools.cjs','test-features.cjs','test-chat-layout.cjs','test-chengkong-ui.cjs'],
 ['test-app.cjs','check-native-share.cjs','test-storage-consistency.cjs','test-navigation-v135.cjs'],
 ['test-preferences.cjs','test-chat-context.cjs','test-chat-stream.cjs','test-monitor-background.cjs','test-monitor-timing.cjs','test-monitor-first-output.cjs','test-native-deadlines.py','test-native-monitor.py','test-native-share.py','test-copy-native.py','verify-icons.cjs']
];
async function runGroup(tests) {
 for(const test of tests) {
   const start=Date.now();
   const result=await new Promise(resolve=>{
     execFile(test.endsWith('.py')?'python':process.execPath,[path.join(root,'scripts',test)],
       {cwd:root,env,encoding:'utf8',timeout:360000,maxBuffer:10*1024*1024,windowsHide:true},
       (error,stdout,stderr)=>resolve({error,stdout,stderr}));
   });
   const {error,stdout,stderr}=result;
   fs.writeFileSync(path.join(out,test+'.log'),stdout+'\n'+stderr+(error?.stack || ''));
   const row={test,exitCode:error ? error.code??null : 0,signal:error?.signal||null,durationMs:Date.now()-start};
   results.push(row);
   fs.writeFileSync(path.join(out,'existing-tests.json'),JSON.stringify(results,null,2));
   console.log(test,error?'FAIL':'PASS',row.durationMs);
   if(error)console.log((stderr||stdout||error.message).slice(-1800));
 }
}
Promise.all(groups.map(runGroup)).then(()=>{
 if(results.length!==24 || results.some(t=>t.exitCode!==0))process.exitCode=1;
}).catch(error=>{console.error(error);process.exitCode=1;});
