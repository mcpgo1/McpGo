import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';

// Only a matching backend completion marker or matching terminal RPC reply
// releases this durable fence. Neither socket closure nor elapsed time does.
export class ExecutionFence {
 constructor(port,root=process.env.MCPGO_EXECUTION_ROOT||path.join(os.homedir(),'.mcpgo-browser-execution')){
  this.root=root;this.port=String(port);this.file=path.join(root,this.port+'.pending.json');
 }
 pending(){
  try{const record=JSON.parse(fs.readFileSync(this.file,'utf8'));
   if(typeof record.token!=='string'||!record.token.startsWith(this.port+':')||!/^\d{1,5}:[a-f0-9-]{36}$/.test(record.token))throw Error('INVALID_EXECUTION_FENCE');
   return record.token;}
  catch(e){if(e.code==='ENOENT')return null;throw e;}
 }
 begin(){
  const token=this.port+':'+randomUUID();
  fs.mkdirSync(this.root,{recursive:true,mode:0o700});
  const fd=fs.openSync(this.file,'wx',0o600);
  try{fs.writeFileSync(fd,JSON.stringify({token}));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  return token;
 }
 marker(token){return path.join(this.root,token.replace(':','-')+'.done');}
 isolated(token){return this.pending()===token&&fs.existsSync(this.isolationMarker(token));}
 isolationMarker(token){return this.marker(token)+'.isolated';}
 proved(token){return this.pending()===token&&(fs.existsSync(this.marker(token))||fs.existsSync(this.isolationMarker(token)));}
 // Atomically exchange the proved old fence for the one recovery probe.
 // A proxy crash cannot leave a dispatchable gap between proof and probe.
 advance(token){
  if(!this.proved(token))throw Error('EXECUTION_NOT_PROVED');
  const next=this.port+':'+randomUUID(),tmp=this.file+'.'+randomUUID()+'.tmp';
  const fd=fs.openSync(tmp,'wx',0o600);
  try{fs.writeFileSync(fd,JSON.stringify({token:next}));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  try{fs.renameSync(tmp,this.file);}finally{try{fs.unlinkSync(tmp);}catch{}}
  this.removeMarkers(token);
  return next;
 }
 removeMarkers(token){
  for(const file of [this.marker(token),this.isolationMarker(token)])
   try{fs.unlinkSync(file);}catch(e){if(e.code!=='ENOENT')throw e;}
 }
 clear(token){
  if(this.pending()!==token)throw Error('EXECUTION_FENCE_CHANGED');
  fs.unlinkSync(this.file);
  this.removeMarkers(token);
 }
}
// Backend-side proof is written only after the actual awaited tool returns.
// Used by integration fixtures too, never by the proxy to manufacture proof.
export function markExecutionComplete(token,root=process.env.MCPGO_EXECUTION_ROOT||path.join(os.homedir(),'.mcpgo-browser-execution')){
 if(typeof token!=='string'||!/^\d{1,5}:[a-f0-9-]{36}$/.test(token))return;
 const fence=new ExecutionFence(token.split(':')[0],root);
 if(fence.pending()!==token)return;
 try{fs.writeFileSync(fence.marker(token),'',{flag:'wx',mode:0o600});}
 catch(e){if(e.code!=='EEXIST')throw e;}
}

// Controller handoff ONLY. Call with the exact token captured before a
// controlled isolation of the old executor; ordinary PID/health timeout,
// tunnel replacement, or arbitrary caller input is not isolation evidence.
export function markExecutorIsolated(token,root){
 if(typeof token!=='string'||!/^\d{1,5}:[a-f0-9-]{36}$/.test(token))return false;
 const fence=new ExecutionFence(token.split(':')[0],root);
 if(fence.pending()!==token)return false;
 try{fs.writeFileSync(fence.isolationMarker(token),'',{flag:'wx',mode:0o600});}
 catch(e){if(e.code!=='EEXIST')throw e;}
 return true;
}
