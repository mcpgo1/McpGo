import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {modernHeaders,modernParams} from '../mcp-modern-protocol.mjs';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,ms=5000){
 const end=Date.now()+ms;
 do{const r=await fn();if(r)return r;await sleep(25)}while(Date.now()<end);
 throw Error('condition timed out');
}
async function listen(server){await new Promise(r=>server.listen(0,'127.0.0.1',r));return server.address().port}
test('idle monitor refreshes confirmed Chrome without changing tabs; reports real disconnect and recovers', {timeout:20000},async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'mcpgo-idle-monitor-'));
 let reads=0,monitors=0,mutations=0,disconnected=false,invalid=false,init=0;
 const server=http.createServer(async(req,res)=>{
  let raw='';for await(const c of req)raw+=c;const d=JSON.parse(raw||'{}');
  if(d.method==='notifications/initialized'){res.writeHead(202);return res.end()}
  let result;
  if(d.method==='initialize'){init++;result={protocolVersion:'2025-03-26',serverInfo:{name:'Fixture'},capabilities:{tools:{}}}}
  else if(d.method==='tools/list')result={tools:[{name:'browser_tabs'}]};
  else if(d.method==='tools/call'){
   if(d.params?.name==='browser_tabs'&&d.params?.arguments?.action==='list'){
    reads++;if(String(d.id).startsWith('mcpgo-idle-health-'))monitors++;
    result={...(disconnected?{isError:true}:{}),content:[{type:'text',text:disconnected?'Playwright extension did not connect':invalid?'unexpected reply':'### Result\n- 0: (current) [Home](https://example.com/)'}]};
   }else{mutations++;result={isError:true,content:[{type:'text',text:'unexpected mutation'}]}}
  }else result={};
  res.writeHead(200,{'content-type':'application/json','mcp-session-id':'idle-fixture'});res.end(JSON.stringify({jsonrpc:'2.0',id:d.id,result}));
 });
 const backend=await listen(server),reservation=http.createServer(),port=await listen(reservation);await new Promise(r=>reservation.close(r));
 const proxy=spawn(process.execPath,[fileURLToPath(new URL('../restricted-proxy.mjs',import.meta.url)),'shared'],{env:{...process.env,NODE_ENV:'test',MCPGO_TEST_BROWSER_MONITOR_TICK_MS:'80',MCPGO_TEST_BROWSER_MONITOR_AGE_MS:'180',MCPGO_PROXY_PORT:String(port),MCPGO_BACKEND_PORT:String(backend),MCPGO_EXECUTION_ROOT:root,MCPGO_ACTION_ROOT:path.join(root,'actions')},stdio:'ignore'});
 const base='http://127.0.0.1:'+port;
 const health=()=>fetch(base+'/healthz').then(r=>r.json());
 let id=0;
 async function call(method,params={}){
  params=modernParams(params,'Idle Health Test');
  const r=await fetch(base+'/mcp',{method:'POST',headers:modernHeaders(method,params),body:JSON.stringify({jsonrpc:'2.0',id:++id,method,params})});
  assert.equal(r.status,200);return r.json();
 }
 try{
  await until(()=>health().catch(()=>null));
  await sleep(250);assert.equal(init,0);assert.equal(reads,0);
  const ws=await call('tools/call',{name:'mcpgo_workspace',arguments:{}});
  const workspace=ws.result.structuredContent.workspace_id;
  await call('tools/call',{name:'browser_tabs',arguments:{action:'list',workspace_id:workspace}});
  const first=await health();assert.equal(first.browser,'connected');
  const fresh=await until(async()=>{const d=await health();return monitors>0&&d.lastConnectedAt>first.lastConnectedAt?d:null});
  assert.equal(fresh.browser,'connected');assert.equal(init,1);assert.equal(mutations,0);
  disconnected=true;
  const fail=await until(async()=>{const d=await health();return d.browser==='degraded'?d:null});
  assert.equal(fail.lastFailureCode,'BROWSER_CONNECTION_FAILED');assert.ok(fail.cooldownMs>0);
  assert.equal(fail.browserQueue.quarantined,false);
  disconnected=false;invalid=true;
  const unknown=await until(async()=>{const d=await health();return d.lastFailureCode==='BROWSER_MONITOR_UNCONFIRMED'?d:null},7000);
  assert.equal(unknown.lastConnectedAt,fail.lastConnectedAt);
  invalid=false;
  await until(async()=>{const d=await health();return d.browser==='connected'&&d.lastConnectedAt>fail.lastConnectedAt?d:null});
  assert.equal(mutations,0);assert.equal(init,1);
 }finally{
  const exited=new Promise(r=>proxy.once('exit',r));proxy.kill('SIGTERM');await exited;
  server.closeAllConnections?.();await new Promise(r=>server.close(r));fs.rmSync(root,{recursive:true,force:true});
 }
});
