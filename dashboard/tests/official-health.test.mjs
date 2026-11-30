import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import core from '../tunnel-health.cjs';
import health from '../connection-health.cjs';
const now=Date.parse('2026-11-30T02:00:00Z'),iso=t=>new Date(t).toISOString();
function fixture({status='ok',state='polling',success=now-20000,error=now-60000,failures=0,http=null,ready=true}={}){
 return {schema_version:1,live:true,ready,snapshot_at:iso(now),runtime:{started_at:iso(now-3600000)},components:{'control-plane':{status,state,details:{last_success:success===null?null:iso(success),last_error:iso(error),consecutive_failures:failures,http_status:http,next_retry:iso(now+10000),deadline_seconds:35}}}};
}
test('official poll success, ongoing long poll and old error are not outages',()=>{
 const r=core.structuredHealth(fixture(),now,()=>{throw Error('log must not be needed')});
 assert.equal(r.health,'ready');assert.equal(r.lastPollAt,now-20000);
 assert.equal(core.structuredHealth(fixture({success:now-121000}),now).health,'starting');
});
test('local readiness does not hide remote denial; later success clears it',()=>{
 for(const http of [401,403]){
  const data=fixture({status:'degraded',state:'backoff',error:now-1000,failures:3,http});
  const r=core.structuredHealth(data,now);
  assert.equal(r.health,'auth');assert.equal(r.lastPollAt,now-20000);
  assert.equal(core.structuredHealth(fixture({http,error:now-1000,success:now-500}),now).health,'ready');
 }
});
test('rate limit and temporary retry do not cause restart; stale or unsupported schema fails closed',()=>{
 const opt={status:'degraded',state:'backoff',error:now-1000,failures:1};
 assert.equal(core.structuredHealth(fixture({...opt,http:429}),now).retryAfterMs,10000);
 assert.equal(core.structuredHealth(fixture({...opt,http:503}),now).health,'starting');
 assert.equal(core.structuredHealth({...fixture(),schema_version:2},now).health,'starting');
 assert.equal(core.structuredHealth({...fixture(),snapshot_at:iso(now-31000)},now).health,'starting');
});
test('official endpoint primary, malformed JSON never falls back to old success',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'official-health-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const file=path.join(dir,'health.url');fs.writeFileSync(file,'http://127.0.0.1:32001',{mode:0o600});
 const urls=[];
 const opts={now:()=>now,polling:()=>{throw Error('logs unavailable')},fetchFn:async url=>{
  urls.push(url);return new Response(url.includes('details')?JSON.stringify(fixture()):'live');
 }};
 assert.equal((await core.checkHealthFile(file,opts)).health,'ready');
 assert.deepEqual(urls.map(x=>new URL(x).pathname),['/healthz','/health']);
 opts.fetchFn=async url=>new Response('not JSON');
 assert.equal((await core.checkHealthFile(file,opts)).health,'starting');
});
test('hung channel does not lock peer or subsequent probes; late results cannot overwrite',async()=>{
 let resolveOld,first=true;
 const snapshots=new health.HealthSnapshots(()=>1,c=>c==='terminal'&&first?(first=false,new Promise(r=>resolveOld=r)):Promise.resolve({mcp:true,tunnel:'ready'}),()=>now,20);
 const stuck=snapshots.refresh('terminal');
 assert.equal((await snapshots.refresh('browser')).tunnel,'ready');
 assert.equal(await stuck,null);
 const next=await snapshots.refresh('terminal');
 resolveOld({mcp:false,tunnel:'down'});
 await Promise.resolve();
 assert.equal(snapshots.read('terminal'),next);
});

test('separate operation locks are used by both recovery and dashboard controls',()=>{
 const server=fs.readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
 assert.match(server,/operations=new Set\(\)/);
 assert.match(server,/channelBusy\(target\)/);
 assert.match(server,/operations\.delete\(slot\)/);
 assert.ok(server.indexOf('clearTimeout(bodyDeadline)')<server.indexOf('operations.add(slot)'));
 const web=fs.readFileSync(new URL('../app.js',import.meta.url),'utf8');
 assert.match(web,/busyChannels\.includes\(group\)/);
});

test('upstream control-plane classifications distinguish failure, pause and stopped poller',()=>{
 const failure={status:'degraded',state:'backoff',error:now-1000,failures:2};
 for(const [category,http,reason] of [
  ['network_error',null,'POLL_NETWORK_ERROR'],['timeout',null,'POLL_TIMEOUT'],
  ['http_error',503,'POLL_PROVIDER_ERROR'],['request_error',null,'POLL_RETRYING']
 ]){
  const d=fixture({...failure,http});
  d.components['control-plane'].details.failure_category=category;
  const r=core.structuredHealth(d,now);
  assert.equal(r.health,'starting');assert.equal(r.reason,reason);
  assert.equal(r.lastPollAt,now-20000);assert.equal(r.nextPollAt,now+10000);
 }
 for(const [state,reason] of [['backpressured','POLL_BACKPRESSURE'],['stopped','POLL_STOPPED']]){
  const r=core.structuredHealth(fixture({state}),now);
  assert.equal(r.health,'starting');assert.equal(r.reason,reason);
 }
});
