import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {TunnelRecovery} from '../tunnel-recovery.mjs';
import {TunnelRecovery as LegacyRecovery} from '../tunnel-recovery-legacy.mjs';
import connectionHealth from '../connection-health.cjs';
import polling from '../polling-evidence.cjs';
import {checkHealthFile} from '../tunnel-health.mjs';
const {assessPolling}=polling;
const epoch=new Date(2026,10,29,15,0,0).getTime();
const metric=(start,poll)=>`process_start_time_seconds ${start/1000}\ncommands_poll_last_successful_timestamp_seconds{otel_scope_name="fixture"} ${poll/1000}\ncommands_poll_errors_total{error_kind="other"} 3783\n`;
function denied(at){
 const d=new Date(at),pad=n=>String(n).padStart(2,'0');
 return `${d.getFullYear()}/${pad(d.getMonth()+1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())} WARN poll failed; backing off tunnel_id=fixture component=controlplane error="controlplane client: unexpected status 403: Forbidden: Country, region, or territory not supported" retry_in_ms=10000\n`;
}
for(const [mode,Controller] of [['active',TunnelRecovery],['legacy',LegacyRecovery]])
test(mode+': real loopback HTTP 200, live poller 403: independent overview and recovery; later successful poll clears old refusal',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mcpgo-poll403-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 let now=epoch+10000, start=epoch, last=now-1000, log='';
 async function fixture(channel,metrics){
   const server=http.createServer((req,res)=>{
     res.writeHead(req.url.startsWith('/health?')?404:200,{'content-type':'text/plain'});
     res.end(req.url==='/metrics'?metrics():'ok');
   });
   await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
   t.after(()=>new Promise(resolve=>server.close(resolve)));
   const file=path.join(dir,channel+'.url');
   fs.writeFileSync(file,'http://127.0.0.1:'+server.address().port,{mode:0o600});
   return file;
 }
 const file=await fixture('browser',()=>metric(start,last));
 const terminalFile=await fixture('terminal',()=>metric(start,now-1000));
 const restarts=[];
 async function probe(channel){
   if(channel==='terminal')return checkHealthFile(terminalFile,{polling:()=>({denial:null}),now:()=>now});
   return checkHealthFile(file,{polling:()=>log,now:()=>now});
 }
 const snapshots=new connectionHealth.HealthSnapshots(()=>1,async channel=>{
   const p=await probe(channel==='browser'?'playwright':channel);
   return {mcp:true,tunnel:p.health,tunnelProbe:p,backend:true,proxy:true,
     telemetry:{browser:'connected',transport:'ready',lastConnectedAt:new Date(now).toISOString(),browserQueue:{blocked:false,quarantined:false}}};
 },()=>now);
 const recovery=new Controller({file:path.join(dir,'recovery.json'),probe:async target=>(await snapshots.refresh(target==='playwright'?'browser':'terminal')).tunnelProbe,now:()=>now,random:()=>0,mode:'active',network:()=> 'fixture',restart:async c=>{restarts.push(c);return true}});
 recovery.setDesired('terminal',true); recovery.setDesired('playwright',true);
 await recovery.tick();
 await snapshots.refresh('browser');
 const before=recovery.snapshot().playwright.lastHealthyAt;
 assert.equal(before,last);
 assert.equal(snapshots.read('browser').lastSuccessAt,last);
 assert.equal(recovery.snapshot().playwright.status,'CONNECTED');
 now+=10000;log=denied(now-1000);
 const refused=await probe('playwright');
 assert.equal(refused.health,'auth');assert.equal(refused.reason,'TUNNEL_REGION_RESTRICTED');
 await snapshots.refresh('browser');
 const overview=connectionHealth.snapshotHealth('browser',true,snapshots.read('browser'),now);
 assert.equal(overview.state,'auth');
 assert.equal(overview.reason,'TUNNEL_REGION_RESTRICTED');
 assert.equal(overview.lastSuccessAt,before);
 assert.equal(overview.lastTunnelPollAt,before);
 for(let i=0;i<3;i++){await recovery.tick();now+=1000}
 const after=recovery.snapshot();
 assert.equal(after.playwright.status,'AUTH_REQUIRED');
 assert.equal(after.playwright.lastHealthyAt,before);
 assert.equal(after.terminal.status,'CONNECTED');
 assert.equal(connectionHealth.snapshotHealth('terminal',true,snapshots.read('terminal'),now).state,'ready');
 assert.ok(after.terminal.lastHealthyAt>before);
 assert.deepEqual(restarts,[]);
 assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'recovery.json'),'utf8')).targets.playwright.lastHealthyAt,before);
 last=now;now+=1000;await recovery.tick();
 assert.equal(recovery.snapshot().playwright.status,'CONNECTED');
 assert.ok(recovery.snapshot().playwright.lastHealthyAt>before);
 assert.deepEqual(restarts,[]);
 assert.equal(connectionHealth.snapshotHealth('browser',true,snapshots.read('browser'),now).state,'ready');
});
test('stale log from earlier process, missing evidence, and ambiguous same-second recovery',()=>{
 const err=denied(epoch+20000);
 assert.equal(assessPolling(metric(epoch+30000,epoch+31000),err,epoch+32000).health,'ready');
 assert.equal(assessPolling(metric(epoch,epoch+20000),err,epoch+21000).health,'auth');
 assert.equal(assessPolling(metric(epoch,epoch+21000),err,epoch+22000).health,'ready');
 assert.equal(assessPolling(metric(epoch,epoch+1000),'',epoch+200000).health,'starting');
 assert.equal(assessPolling(metric(epoch,epoch+1000),null,epoch+2000).health,'starting');
 assert.equal(assessPolling('','',epoch+2000).health,'starting');
 assert.equal(assessPolling(metric(epoch,epoch+1000),'unrelated 403',epoch+2000).health,'ready');
});

test('generation-scoped Windows stderr evidence and bounded owned Mac log tail',t=>{
 const line=denied(epoch+20000),parsed=polling.parsePollDenial(line);
 assert.deepEqual(parsed,{at:epoch+20000,status:403,reason:'TUNNEL_REGION_RESTRICTED'});
 assert.equal(assessPolling(metric(epoch,epoch+1000),{denial:parsed},epoch+21000).health,'auth');
 assert.equal(assessPolling(metric(epoch,epoch+22000),{denial:parsed},epoch+23000).health,'ready');
 assert.equal(assessPolling(metric(epoch+30000,epoch+31000),{denial:parsed},epoch+32000).health,'ready');
 assert.equal(assessPolling(metric(epoch+20001,epoch+20500),{denial:parsed},epoch+21000).health,'starting');
 if(process.platform!=='win32'){
   const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mcpgo-poll-log-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
   const log=path.join(dir,'err.log');fs.writeFileSync(log,'a'.repeat(polling.MAX_LOG)+'\n'+line+'partial');
   assert.equal(polling.ownedLogTail(log),line);
   fs.symlinkSync(log,path.join(dir,'link'));
   assert.equal(polling.ownedLogTail(path.join(dir,'link')),null);
 }
});
