import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
test('job health remains responsive while registry telemetry is calculated off-thread', {timeout:30000},async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'mcpgo-activity-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 for(let i=0;i<500;i++){
  const folder=path.join(root,i.toString(16).padStart(48,'0'));
  fs.mkdirSync(folder);fs.writeFileSync(path.join(folder,'status.json'),JSON.stringify({state:'exited'}));
 }
 const script=`const assert=require('node:assert/strict');const jobs=require(process.argv[1]);const m=jobs.createActivityMonitor({intervalMs:50});const first=m.read();assert.equal(first.active,null);const until=Date.now()+10000;const timer=setInterval(()=>{const r=m.read();if(r.active===0){assert.equal(r.uncertain,0);clearInterval(timer);m.stop();console.log('PASS')}else if(Date.now()>until){clearInterval(timer);m.stop();process.exitCode=1}},10);`;
 const child=spawn(process.execPath,['-e',script,path.resolve('terminal/job_runtime.js')],{env:{...process.env,MCPGO_JOB_ROOT:root},stdio:['ignore','pipe','pipe']});
 let out='',err='';child.stdout.on('data',v=>out+=v);child.stderr.on('data',v=>err+=v);
 const code=await new Promise(resolve=>child.on('exit',resolve));
 assert.equal(code,0,err);assert.match(out,/PASS/);
});
