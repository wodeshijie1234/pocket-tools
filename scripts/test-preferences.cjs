const assert=require('node:assert/strict');
(async()=>{
 let value=null;
 global.localStorage={getItem:()=>value,setItem:(k,v)=>value=v};
 const {readPreferences,savePreferences}=await import('../android-ui/src/preferences.js');
 assert.equal(readPreferences().limit,'auto');assert.equal(readPreferences().fpsMode,'auto');
 value=JSON.stringify({fps:23,size:'320',limit:'10',fit:'contain',share:'file'});
 let prefs=readPreferences();
 assert.equal(prefs.limit,'auto');assert.equal(prefs.fps,23);assert.equal(prefs.size,'320');assert.equal(prefs.share,'file');
 savePreferences({limit:'20',fpsMode:'manual'});assert.equal(readPreferences().fpsMode,'manual');assert.equal(readPreferences().limit,'20');
 savePreferences({limit:'auto'});assert.equal(readPreferences().limit,'auto');
 value='bad json';assert.equal(readPreferences().limit,'auto');
 console.log('Automatic default, one-time limit migration, retained unrelated preferences and remembered manual/auto choices passed');
})().catch(e=>{console.error(e);process.exitCode=1});
