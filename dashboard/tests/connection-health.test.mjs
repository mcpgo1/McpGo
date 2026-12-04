import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import health from '../connection-health.cjs';
const now=1800000000000;
const good={running:true,mcp:true,tunnel:'ready',checkedAt:now};
const clearQueue={active:false,waiting:0,blocked:false,quarantined:false};
test('a live PID and open port cannot create green health without fresh MCP and tunnel proof',()=>{
 assert.equal(health.evaluate({...good,mcp:false},now).state,'degraded');
 assert.equal(health.evaluate({...good,tunnel:'auth'},now).state,'auth');
 assert.equal(health.evaluate({...good,tunnel:'down'},now).state,'degraded');
 assert.equal(health.evaluate({...good,tunnel:'starting'},now).state,'degraded');
 assert.equal(health.evaluate({...good,tunnel:'unmonitored'},now).state,'unknown');
 assert.equal(health.evaluate({...good,checkedAt:now-30001},now).state,'unknown');
 assert.equal(health.evaluate({...good,checkedAt:now+1},now).state,'unknown');
 assert.equal(health.evaluate({...good,running:false},now).state,'stopped');
 assert.equal(health.evaluate(good,now).state,'ready');
 assert.equal(health.evaluate(good,now).chatgpt,'unverified');
});
test('reproduced false-green: extension lost while MCP and tunnel still ready',()=>{
 const lastConnectedAt=new Date(now-1000).toISOString();
 const connected=health.browserEvidence({browser:'connected',transport:'ready',browserQueue:clearQueue,lastConnectedAt},now);
 assert.equal(health.evaluate({...good,browser:connected},now).state,'ready');
 const failed=health.browserEvidence({browser:'degraded',transport:'ready',browserQueue:clearQueue,lastConnectedAt},now);
 assert.equal(health.evaluate({...good,browser:failed},now).state,'degraded');
 assert.equal(health.evaluate({...good,browser:failed},now).reason,'BROWSER_CONNECTION_FAILED');
 assert.equal(health.evaluate({...good,browser:health.browserEvidence(null,now)},now).state,'unknown');
});
test('failed explicit verification overrides older success until a newer successful call',()=>{
 const old={browser:'connected',transport:'ready',browserQueue:clearQueue,lastConnectedAt:new Date(now-100).toISOString()};
 assert.equal(health.browserEvidence(old,now,now-50).state,'failed');
 assert.equal(health.browserEvidence({...old,lastConnectedAt:new Date(now).toISOString()},now,now-50).state,'ready');
});
test('idle browser is unknown rather than broken or indefinitely green',()=>{
 const telemetry={browser:'connected',transport:'ready',browserQueue:clearQueue,lastConnectedAt:new Date(now-301000).toISOString()};
 const b=health.browserEvidence(telemetry,now);
 assert.equal(b.state,'unknown');assert.equal(b.reason,'BROWSER_NOT_RECENTLY_VERIFIED');
 assert.equal(health.evaluate({...good,browser:b},now).state,'unknown');
});
test('health probe does not call tools or wake Chrome; rejects unsafe tool lists',async()=>{
 const methods=[];
 const mock=async(_url,opts)=>{
  const {method:m,id}=JSON.parse(opts.body);methods.push(m);
  return {ok:true,text:async()=>JSON.stringify({jsonrpc:'2.0',id,result:{resultType:'complete',
   supportedVersions:['2026-07-28'],_meta:{'io.modelcontextprotocol/serverInfo':{name:'fake',version:'1'}},tools:[{name:'browser_tabs'},{name:'browser_snapshot'}]}})};
 };
 assert.equal(await health.probeMcp('http://127.0.0.1:8940/mcp',['browser_tabs'],mock),true);
 assert.deepEqual(methods,['server/discover','tools/list']);
 assert.equal(await health.probeMcp('http://example.com/mcp',['browser_tabs'],()=>{throw Error('forbidden')}),false);
 assert.equal(await health.probeMcp('http://127.0.0.1:8940/mcp',['browser_tabs'],async(_url,opts)=>({ok:true,text:async()=>JSON.stringify({jsonrpc:'2.0',id:JSON.parse(opts.body).id,result:{resultType:'complete',supportedVersions:['2026-07-28'],_meta:{'io.modelcontextprotocol/serverInfo':{name:'fake',version:'1'}},tools:[{name:'browser_tabs'},{name:'browser_run_code_unsafe'}]}})})),false);
});
test('tunnel health distinguishes rate limits, auth, startup and liveness',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mcpgo-typed-health-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const f=path.join(dir,'health.url');fs.writeFileSync(f,'http://127.0.0.1:12345',{mode:0o600});
 for(const [code,expected] of [[200,'ready'],[403,'auth'],[429,'throttled'],[503,'starting']])
  assert.equal(await health.tunnelHealth(f,async url=>({status:url.endsWith('/healthz')?200:code})),expected);
 assert.equal(await health.tunnelHealth(f,async()=>{throw Error('connection lost')}),'down');
 assert.equal(await health.tunnelHealth(f,async()=>({status:403})),'auth');
});
test('history records transitions only and remains after restart',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mcpgo-health-history-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const f=path.join(dir,'history.json'),h=new health.HealthHistory(f);
 h.observe('browser',{state:'ready',reason:null},now);
 h.observe('browser',{state:'ready',reason:null},now+1);
 h.observe('browser',{state:'degraded',reason:'BROWSER_CONNECTION_FAILED'},now+2);
 h.observe('browser',{state:'ready',reason:null},now+3);
 assert.deepEqual(new health.HealthHistory(f).snapshot().map(e=>e.state),['ready','degraded','ready']);
 assert.equal(fs.readFileSync(f,'utf8').includes('token'),false);
});

test('channel snapshots are independent and status reads never start a probe',async()=>{
 let clock=now,identities={terminal:'1:2',browser:'3:4:5'},calls=[];
 const snapshots=new health.HealthSnapshots(c=>identities[c],async c=>{
   calls.push(c);return {mcp:true,tunnel:'ready',backend:true,proxy:true,
     telemetry:{browser:'connected',transport:'ready',browserQueue:clearQueue,lastConnectedAt:new Date(clock).toISOString()}};
 },()=>clock);
 assert.equal(snapshots.read('terminal'),null);
 assert.deepEqual(calls,[]);
 await Promise.all(['terminal','browser'].map(c=>snapshots.refresh(c)));
 const terminal=snapshots.read('terminal'),browser=snapshots.read('browser');
 assert.equal(terminal.lastSuccessAt,now);
 assert.equal(terminal.expiresAt,now+30000);
 identities.browser='3:99:5';
 assert.equal(snapshots.read('browser'),null);
 assert.equal(snapshots.read('terminal'),terminal);
 assert.equal(health.snapshotHealth('terminal',true,terminal,clock).state,'ready');
 await snapshots.refresh('browser');
 assert.notEqual(snapshots.read('browser').generation,browser.generation);
 assert.deepEqual(calls,['terminal','browser','browser']);
 clock+=30001;
 assert.equal(health.snapshotHealth('terminal',true,terminal,clock).state,'unknown');
});

test('late prior-generation result cannot overwrite fresh browser evidence or clear its flight',async()=>{
 let key='1:2:3',resolvers=[];
 const snapshots=new health.HealthSnapshots(()=>key,()=>new Promise(resolve=>resolvers.push(resolve)),()=>now);
 const old=snapshots.refresh('browser');
 await Promise.resolve();
 key='1:9:3';
 const next=snapshots.refresh('browser');
 await Promise.resolve();
 assert.equal(snapshots.read('browser'),null);
 resolvers[0]({mcp:true,tunnel:'ready'});
 assert.equal(await old,null);
 assert.equal(snapshots.refresh('browser'),next);
 resolvers[1]({mcp:false,tunnel:'down'});
 const current=await next;
 assert.equal(snapshots.read('browser'),current);
 assert.equal(current.mcp,false);
 assert.equal(current.lastSuccessAt,null);
});

test('quarantine and a blocked queue are explicit diagnoses; ordinary active queue remains healthy',()=>{
 const telemetry={browser:'connected',transport:'ready',browserQueue:clearQueue,lastConnectedAt:new Date(now).toISOString()};
 for(const [queue,reason] of [
   [{active:true,waiting:1,quarantined:true,blocked:true},'BROWSER_QUEUE_QUARANTINED'],
   [{active:true,waiting:8,quarantined:false,blocked:true},'BROWSER_QUEUE_BLOCKED']
 ]){
   const state=health.snapshotHealth('browser',true,{...good,backend:true,proxy:true,telemetry:{...telemetry,browserQueue:queue}},now);
   assert.equal(state.state,'degraded');assert.equal(state.reason,reason);
   assert.deepEqual(state.queue,{...queue,recoveryState:null,nextRecoveryAt:null});
 }
 assert.equal(health.snapshotHealth('browser',true,{...good,backend:true,proxy:true,
   telemetry:{...telemetry,browserQueue:{active:true,waiting:1,quarantined:false,blocked:false}}},now).state,'ready');
 assert.equal(health.snapshotHealth('browser',true,{...good,backend:false,proxy:true,telemetry},now).reason,'LOCAL_MCP_BACKEND_UNAVAILABLE');
 for(const [phase,reason,expected] of [
   ['retrying','BROWSER_RECOVERY_PENDING','recovering'],
   ['awaiting_completion','BROWSER_RECOVERY_AWAITING_COMPLETION','degraded'],
   ['needs_attention','BROWSER_RECOVERY_EVIDENCE_INVALID','degraded']
 ]){
  const queue={...clearQueue,blocked:true,quarantined:true,recoveryState:phase,nextRecoveryAt:phase==='retrying'?now+1000:null};
  const h=health.snapshotHealth('browser',true,{...good,backend:true,proxy:true,telemetry:{...telemetry,browserQueue:queue}},now);
  assert.equal(h.state,expected);assert.equal(h.reason,reason);assert.deepEqual(h.queue,queue);
 }
});

test('JSON, multiline SSE and service events use the same strict matching complete response',async()=>{
 const result={resultType:'complete',tools:[{name:'terminal_exec'}]};
 const reply={jsonrpc:'2.0',id:2,result};
 const json=JSON.stringify(reply);
 const sse=': heartbeat\r\n\r\nevent: message\r\ndata:{"jsonrpc":"2.0",\r\ndata: "id":2,\r\ndata: "result":'+JSON.stringify(result)+'}\r\n\r\n';
 const events='event: message\ndata:{"jsonrpc":"2.0","method":"notifications/progress"}\n\n'+
  'data:'+JSON.stringify({...reply,id:1})+'\n\n'+
  'data:'+JSON.stringify({...reply,result:{resultType:'partial'}})+'\n\n'+sse;
 for(const [raw,type] of [[json,'application/json'],[sse,'text/event-stream'],[events,'text/event-stream']])
   assert.deepEqual(await health.decodeMcpResponse(raw,2,type),result);
 for(const raw of [JSON.stringify({...reply,id:1}),JSON.stringify({...reply,id:'2'}),
   JSON.stringify({...reply,result:{resultType:'partial'}}),sse.trimEnd(),
   JSON.stringify({jsonrpc:'2.0',id:2,error:{code:-32000}})])
   await assert.rejects(health.decodeMcpResponse(raw,2));
});

test('missing queue evidence and explicit extension failure cannot create green browser health',()=>{
 const telemetry={browser:'connected',transport:'ready',lastConnectedAt:new Date(now-100).toISOString()};
 assert.equal(health.browserEvidence(telemetry,now).reason,'BROWSER_QUEUE_UNCONFIRMED');
 assert.equal(health.browserEvidence(null,now,now-50).state,'failed');
 const h=health.snapshotHealth('browser',true,{...good,tunnel:'auth',backend:true,proxy:true,
   telemetry:{...telemetry,browserQueue:{...clearQueue,quarantined:true}}},now);
 assert.equal(h.state,'auth');
 assert.equal(h.browserReason,'BROWSER_QUEUE_QUARANTINED');
 assert.equal(h.mcp,true);
});

test('last success is preserved across a failed refresh within the same generation',async()=>{
 let clock=now,mcp=true;
 const snapshots=new health.HealthSnapshots(()=> '1:2',async()=>({mcp,tunnel:'ready'}),()=>clock);
 await snapshots.refresh('terminal');
 clock+=5000;mcp=false;
 await snapshots.refresh('terminal');
 assert.equal(snapshots.read('terminal').checkedAt,clock);
 assert.equal(snapshots.read('terminal').lastSuccessAt,now);
 assert.equal(health.snapshotHealth('terminal',true,snapshots.read('terminal'),clock).state,'degraded');
});

test('MCP readiness accepts real multiline SSE framing for both requests, rejects unrelated and unfinished replies',async()=>{
 const modes=['json','sse','wrong-id','partial'];
 for(const mode of modes){
   const ids=[];
   const mock=async(_url,opts)=>{
     const {id,method}=JSON.parse(opts.body);ids.push(id);
     const result={resultType:mode==='partial'?'partial':'complete',supportedVersions:['2026-07-28'],
       _meta:{'io.modelcontextprotocol/serverInfo':{name:'fake',version:'1'}},tools:[{name:'terminal_exec'}]};
     const message={jsonrpc:'2.0',id:mode==='wrong-id'?id+100:id,result};
     if(mode==='json')return new Response(JSON.stringify(message));
     const sse=':ping\n\ndata:{"jsonrpc":"2.0","method":"notifications/progress"}\n\n'+
       'data:{"jsonrpc":"2.0",\ndata: "id":'+message.id+',\ndata: "result":'+JSON.stringify(result)+'}\n\n';
     return new Response(sse,{headers:{'content-type':'text/event-stream'}});
   };
   assert.equal(await health.probeMcp('http://127.0.0.1:12848/mcp',['terminal_exec'],mock),['json','sse'].includes(mode));
   assert.deepEqual(ids,['json','sse'].includes(mode)?[1,2]:[1]);
 }
});
