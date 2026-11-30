import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import net from 'node:net';
import {fileURLToPath} from 'node:url';
import drain from '../../dashboard/terminal-drain.cjs';
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,ms=15000){
 const deadline=Date.now()+ms;
 do{const value=await fn();if(value)return value;await delay(50)}while(Date.now()<deadline);
 throw Error('condition timed out');
}
async function stop(child,signal='SIGTERM'){
 if(!child||child.exitCode!==null||child.signalCode!==null)return;
 const exited=new Promise(r=>child.once('exit',r));child.kill(signal);await exited;
}
const sparePort=()=>new Promise(resolve=>{
 const l=net.createServer().listen(0,'127.0.0.1',()=>{const p=l.address().port;l.close(()=>resolve(p))});
});
const proxyCode=`
const http=require('node:http');
const target=Number(process.argv[1]),port=Number(process.argv[2]);
http.createServer((req,res)=>{
 const up=http.request({host:'127.0.0.1',port:target,path:req.url,method:req.method,headers:req.headers},r=>{
 res.writeHead(r.statusCode,r.headers);r.pipe(res);
 });
 up.on('error',()=>res.destroy());res.on('close',()=>up.destroy());req.pipe(up);
}).listen(port,'127.0.0.1');
`;
test('isolated transport replacement keeps PTY and 4 jobs; lost response recovered once; server crash loses PTY',
 {skip:process.platform!=='darwin'?'native macOS PTY proof':false,timeout:35000},async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'mcpgo-transport-proof-'));
 const config=path.join(root,'config.json'),marker=path.join(root,'marker');
 const port=await sparePort(),proxyPort=await sparePort();
 const base='http://127.0.0.1:'+port,proxy='http://127.0.0.1:'+proxyPort;
 const serverFile=fileURLToPath(new URL('../stateless_server.js',import.meta.url));
 const env={...process.env,MCPGO_ONESHOT_PORT:String(port),MCPGO_ONESHOT_CONFIG:config,
  MCPGO_TERMINAL_CONFIG:path.join(root,'pty.json'),MCPGO_JOB_ROOT:path.join(root,'jobs'),MCPGO_TERMINAL_SYNC_WAIT_MS:'12000'};
 let server,transport,endpoint,seq=0,jobIds=[];
 const health=async()=>fetch(base+'/health',{signal:AbortSignal.timeout(1000)}).then(r=>r.json());
 const startServer=async()=>{
  server=spawn(process.execPath,[serverFile],{env,stdio:'ignore'});
  await until(()=>health().catch(()=>null));
  endpoint='/'+JSON.parse(fs.readFileSync(config,'utf8')).mcpPath;
 };
 const startTransport=async()=>{
  transport=spawn(process.execPath,['-e',proxyCode,String(port),String(proxyPort)],{stdio:'ignore'});
  await until(()=>fetch(proxy+'/health',{signal:AbortSignal.timeout(500)}).then(r=>r.ok).catch(()=>false));
 };
 const call=async(name,args={},allowError=false)=>{
  const res=await fetch(proxy+endpoint,{method:'POST',headers:{'content-type':'application/json'},
   body:JSON.stringify({jsonrpc:'2.0',id:++seq,method:'tools/call',params:{name,arguments:args}})});
  const r=(await res.json()).result;
  if(allowError)return r;
  assert.equal(r.isError,undefined,JSON.stringify(r));
  return JSON.parse(r.content[0].text);
 };
 try{
  await startServer();await startTransport();
  const pty=await call('terminal_create',{name:'isolated transport proof'});
  const key={session_id:pty.session_id,session_key:pty.session_key};
  const initial=await until(async()=>{const r=await call('terminal_read',key);return r.pid&&r.status==='running'?r:null});
  await call('terminal_send',{...key,text:'export MCPGO_TRANSPORT_PROOF=preserved'});
  const generation=(await health()).server_instance;
  for(let i=0;i<3;i++)jobIds.push((await call('job_start',{command:'sleep 8; printf job-'+i,cwd:root,timeout_ms:20000})).job_id);
  const lost=call('terminal_exec',{command:`printf 'once\\n' >> '${marker}'; sleep 8; printf marker-complete`,cwd:root,timeout_ms:20000}).then(()=>false,()=>true);
  await until(()=>fs.existsSync(marker));
  const occupied=await until(async()=>{const h=await health();return h.jobs.active===4&&h.active_requests===1?h:null});
  assert.equal(occupied.interactive_sessions,1);
  assert.equal(await drain.drainTerminal({read:health,limitMs:300}),true);
  const before=await health();assert.equal(before.active_requests,1);assert.equal(before.jobs.active,4);
  const oldPid=transport.pid;await stop(transport);assert.equal(await lost,true);
  await startTransport();assert.notEqual(transport.pid,oldPid);
  const after=await health();assert.equal(after.server_instance,generation);
  assert.equal(after.interactive_sessions,1);assert.equal(after.jobs.active,4);
  const current=await call('terminal_read',key);assert.equal(current.pid,initial.pid);
  await call('terminal_send',{...key,text:'printf "PROOF_%s" "$MCPGO_TRANSPORT_PROOF"'});
  await until(async()=>{const r=await call('terminal_read',key);return r.text.includes('PROOF_preserved')});
  const recovery=await call('mcpgo_recover',{limit:30});
  const found=recovery.operations.jobs.map(j=>j.job_id);
  assert.equal(found.length,4);for(const id of jobIds)assert.ok(found.includes(id));
  jobIds=found;
  for(const id of jobIds){
   const result=await until(async()=>{const r=await call('job_result',{job_id:id});return r.result_ready?r:null});
   assert.equal(result.state,'exited');assert.equal(result.exit_code,0);assert.equal(result.timed_out,false);
  }
  assert.equal(fs.readFileSync(marker,'utf8'),'once\n');
  await until(async()=>{const h=await health();return h.jobs.active===0&&Number.isFinite(h.jobs.checkedAt)?h:null});
  await stop(server,'SIGKILL');await startServer();
  const restarted=await health();assert.notEqual(restarted.server_instance,generation);
  assert.equal(restarted.interactive_sessions,0);assert.equal(restarted.lost_interactive_sessions,1);
  const lostPty=await call('terminal_read',key,true);assert.equal(lostPty.isError,true);assert.match(lostPty.content[0].text,/PTY_LOST_TERMINAL_RESTART/);
  const denied=await call('terminal_read',{...key,session_key:'wrong'},true);assert.match(denied.content[0].text,/SESSION_NOT_FOUND_OR_FORBIDDEN/);
  for(const id of jobIds)assert.equal((await call('job_result',{job_id:id})).exit_code,0);
  assert.equal(fs.readFileSync(marker,'utf8'),'once\n');
  console.log('PROOF: transport PID changed; Terminal instance and PTY PID preserved; 4 original Jobs recovered; marker=1; server crash explicitly loses PTY');
 }finally{
  // Only this fixture owns these children and its private registry.
  if(server&&server.exitCode===null&&server.signalCode===null){
   try{const recovered=await call('mcpgo_recover',{limit:30});for(const j of recovered.operations.jobs)
    if(['queued','starting','running','cancelling'].includes(j.state))await call('job_cancel',{job_id:j.job_id});
   }catch{}
  }
  await stop(transport);await stop(server);fs.rmSync(root,{recursive:true,force:true});
 }
});
