import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {TunnelRecovery} from '../tunnel-recovery.mjs';
import connectionHealth from '../connection-health.cjs';
import polling from '../polling-evidence.cjs';
const {assessPolling}=polling;
const epoch=new Date(2026,10,29,15,0,0).getTime();
const metric=(start,poll)=>`process_start_time_seconds ${start/1000}\ncommands_poll_last_successful_timestamp_seconds{otel_scope_name="fixture"} ${poll/1000}\ncommands_poll_errors_total{error_kind="other"} 3783\n`;
function denied(at){
 const d=new Date(at),pad=n=>String(n).padStart(2,'0');
 return `${d.getFullYear()}/${pad(d.getMonth()+1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())} WARN poll failed; backing off tunnel_id=fixture component=controlplane error="controlplane client: unexpected status 403: Forbidden: Country, region, or territory not supported" retry_in_ms=10000\n`;
}
test('real loopback HTTP 200, live poller 403: independent overview and recovery; later successful poll clears old refusal',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mcpgo-poll403-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 let now=epoch+10000, start=epoch, last=now-1000, log='';
 const server=http.createServer((req,res)=>{
   res.writeHead(200,{'content-type':'text/plain'});
   res.end(req.url==='/metrics'?metric(start,last):'ok');
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const base='http://127.0.0.1:'+server.address().port;
 const restarts=[];
 async function probe(channel){
   if(channel==='terminal')return {health:'ready'};
   for(const p of ['/healthz','/readyz'])assert.equal((await fetch(base+p)).status,200);
   return assessPolling(await (await fetch(base+'/metrics')).text(),log,now);
 }
 const recovery=new TunnelRecovery({file:path.join(dir,'recovery.json'),probe,now:()=>now,random:()=>0,mode:'active',network:()=> 'fixture',restart:async c=>{restarts.push(c);return true}});
 recovery.setDesired('terminal',true); recovery.setDesired('playwright',true);
 await recovery.tick();
 const before=recovery.snapshot().playwright.lastHealthyAt;
 assert.equal(recovery.snapshot().playwright.status,'CONNECTED');
 now+=10000;log=denied(now-1000);
 const refused=await probe('playwright');
 assert.equal(refused.health,'auth');assert.equal(refused.reason,'TUNNEL_REGION_RESTRICTED');
 const overview=connectionHealth.evaluate({running:true,mcp:true,tunnel:refused.health,checkedAt:now,browser:{state:'ready'},backend:true,proxy:true},now);
 assert.equal(overview.state,'auth');
 for(let i=0;i<3;i++){await recovery.tick();now+=1000}
 const after=recovery.snapshot();
 assert.equal(after.playwright.status,'AUTH_REQUIRED');
 assert.equal(after.playwright.lastHealthyAt,before);
 assert.equal(after.terminal.status,'CONNECTED');
 assert.ok(after.terminal.lastHealthyAt>before);
 assert.deepEqual(restarts,[]);
 last=now;now+=1000;await recovery.tick();
 assert.equal(recovery.snapshot().playwright.status,'CONNECTED');
 assert.ok(recovery.snapshot().playwright.lastHealthyAt>before);
 assert.deepEqual(restarts,[]);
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
