'use strict';
// Shared, passive, fail-closed connection state for macOS and Windows.
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const FRESH_MS=30000, BROWSER_FRESH_MS=300000;
const fresh=(at,now,ttl=FRESH_MS)=>Number.isFinite(at)&&at<=now&&now-at<=ttl;
function browserEvidence(telemetry,now=Date.now(),failedAt=null){
  const last=Date.parse(telemetry?.lastConnectedAt||'');
  const evidence=(state,reason)=>({state,reason,lastConnectedAt:Number.isFinite(last)?last:null});
  const queue=telemetry?.browserQueue;
  if(queue?.quarantined===true){
    if(queue.recoveryState==='retrying')return evidence('recovering','BROWSER_RECOVERY_PENDING');
    if(queue.recoveryState==='needs_attention')return evidence('failed','BROWSER_RECOVERY_EVIDENCE_INVALID');
    if(queue.recoveryState==='awaiting_completion')return evidence('failed','BROWSER_RECOVERY_AWAITING_COMPLETION');
    return evidence('failed','BROWSER_QUEUE_QUARANTINED');
  }
  if(queue?.blocked===true)return evidence('failed','BROWSER_QUEUE_BLOCKED');
  if(Number.isFinite(failedAt)&&(!Number.isFinite(last)||last<=failedAt))return evidence('failed','BROWSER_CONNECTION_FAILED');
  if(!telemetry)return evidence('unknown','BROWSER_TELEMETRY_UNAVAILABLE');
  if(telemetry.browser==='degraded'||telemetry.transport==='unavailable')
    return evidence('failed','BROWSER_CONNECTION_FAILED');
  if(telemetry.browser==='connected'&&telemetry.transport==='ready'&&fresh(last,now,BROWSER_FRESH_MS)){
    if(typeof queue?.blocked!=='boolean'||typeof queue?.quarantined!=='boolean')
      return evidence('unknown','BROWSER_QUEUE_UNCONFIRMED');
    return evidence('ready',null);
  }
  return evidence('unknown','BROWSER_NOT_RECENTLY_VERIFIED');
}
function evaluate({running,mcp,tunnel,browser,backend,proxy,queue,checkedAt,lastCallAt},now=Date.now()){
  const current=fresh(checkedAt,now);
  let state='ready',reason=null;
  if(!running){state='stopped';reason='SERVICE_STOPPED'}
  else if(!current){state='unknown';reason='HEALTH_STALE'}
  else if(backend===false||proxy===false){state='degraded';reason='LOCAL_MCP_BACKEND_UNAVAILABLE'}
  else if(mcp!==true){state='degraded';reason='LOCAL_MCP_UNAVAILABLE'}
  else if(tunnel!=='ready'){state=tunnel==='auth'?'auth':tunnel==='unmonitored'?'unknown':'degraded';reason='TUNNEL_'+String(tunnel||'UNKNOWN').toUpperCase()}
  else if(browser&&browser.state!=='ready'){state=browser.state==='failed'?'degraded':browser.state==='recovering'?'recovering':'unknown';reason=browser.reason}
  return {state,reason,checkedAt:checkedAt||null,mcp:current&&mcp===true,tunnel:current?tunnel||'unknown':'unknown',
    backend:current?backend??null:null,proxy:current?proxy??null:null,queue:current?queue??null:null,
    browser:browser?current?browser.state:'unknown':null,browserReason:current?browser?.reason??null:null,lastBrowserAt:browser?.lastConnectedAt??null,
    lastCallAt:Number.isFinite(lastCallAt)?lastCallAt:null,
    // A local MCP tool call cannot prove which ChatGPT conversation invoked it.
    chatgpt:'unverified'};
}
// SSE dispatches whole events, not individual data lines. Only a matching
// JSON-RPC complete result is evidence; notifications and progress are not.
async function decodeMcpResponse(text,id,contentType){
  const {parseMcpMessages}=await import('../playwright/mcp-response.mjs');
  const frames=parseMcpMessages(text,contentType);
  let complete;
  for(const frame of frames){
    if(frame?.jsonrpc!=='2.0'||frame.id!==id||frame.method)continue;
    if(frame.error)throw Error('MCP response error');
    if(frame.result?.resultType==='complete'){
      if(complete)throw Error('Duplicate MCP result');
      complete=frame.result;
    }
  }
  if(!complete)throw Error('No matching complete MCP response');
  return complete;
}
async function requireMcp(url,required,fetchImpl=fetch){
  const parsed=new URL(url);
  if(parsed.protocol!=='http:'||parsed.hostname!=='127.0.0.1'||parsed.username||parsed.password)throw Error('Invalid local MCP URL');
  const protocol='2026-07-28';
  let id=0;
  for(const method of ['server/discover','tools/list']){
    const params={_meta:{'io.modelcontextprotocol/protocolVersion':protocol,
      'io.modelcontextprotocol/clientCapabilities':{},'io.modelcontextprotocol/clientInfo':{name:'McpGo-Readiness',version:'1.0.0'}}};
    const res=await fetchImpl(url,{method:'POST',redirect:'error',headers:{
      'content-type':'application/json','accept':'application/json, text/event-stream',
      'mcp-protocol-version':protocol,'mcp-method':method},body:JSON.stringify({jsonrpc:'2.0',id:++id,method,params}),
      signal:AbortSignal.timeout(4000)});
    if(!res.ok)throw Error(method+' HTTP '+res.status);
    const result=await decodeMcpResponse(await res.text(),id,res.headers?.get('content-type')||undefined);
    if(method==='server/discover'&&(!result.supportedVersions?.includes(protocol)||!result._meta?.['io.modelcontextprotocol/serverInfo']))throw Error('MCP discovery invalid');
    if(method==='tools/list'&&(!required.every(name=>result.tools?.some(t=>t.name===name))||
      (required.includes('browser_tabs')&&result.tools?.some(t=>t.name==='browser_run_code_unsafe'))))throw Error('MCP tools/list invalid');
  }
  return true;
}
// A read-only probe must release its caller even if a transport ignores abort.
function boundedProbe(work,timeoutMs,fallback){
  let timer;
  const deadline=new Promise(resolve=>{timer=setTimeout(()=>resolve(fallback),timeoutMs)});
  const result=Promise.resolve().then(work).catch(()=>fallback);
  return Promise.race([result,deadline]).finally(()=>clearTimeout(timer));
}
async function probeMcp(...args){return boundedProbe(()=>requireMcp(...args),8500,false)}

// Independent single-flight channels. Every read observes identity, so a PID
// change immediately invalidates the old evidence even before the next probe.
class HealthSnapshots {
  constructor(identity,collect,clock=Date.now,timeoutMs=12000){
    this.identity=identity;this.collect=collect;this.clock=clock;this.timeoutMs=timeoutMs;
    this.channels={terminal:{generation:0},browser:{generation:0}};
  }
  invalidate(channel){
    const state=this.channels[channel];
    state.generation++;state.snapshot=null;state.flight=null;
  }
  sync(channel,key=this.identity(channel)){
    const state=this.channels[channel];
    if(state.key!==key){this.invalidate(channel);state.key=key;}
    return state;
  }
  read(channel,key){return this.sync(channel,key).snapshot??null}
  refresh(channel){
    const state=this.sync(channel);
    if(state.flight)return state.flight;
    const generation=state.generation;
    let timer;
    const deadline=new Promise(resolve=>{timer=setTimeout(()=>resolve(null),this.timeoutMs)});
    const collect=Promise.resolve().then(()=>this.collect(channel)).catch(()=>null);
    const flight=Promise.race([collect,deadline]).then(value=>{
      const current=this.sync(channel);
      if(current.generation!==generation||!value)return null;
      const now=this.clock(),previous=current.snapshot;
      const healthy=value.mcp===true&&value.tunnel==='ready'&&
        (channel==='terminal'||value.backend===true&&value.proxy===true&&browserEvidence(value.telemetry,now,value.failedAt).state==='ready');
      return current.snapshot=Object.freeze({...value,checkedAt:now,expiresAt:now+FRESH_MS,generation,
        lastSuccessAt:healthy?(Number.isFinite(value.tunnelProbe?.lastPollAt)?value.tunnelProbe.lastPollAt:now):previous?.lastSuccessAt??null});
    }).finally(()=>{
      clearTimeout(timer);
      if(state.flight===flight)state.flight=null;
    });
    state.flight=flight;
    return flight;
  }
}
function snapshotHealth(channel,running,data,now=Date.now(),failedAt=null){
  const d=data??{};
  const result=evaluate({running,mcp:d.mcp,tunnel:d.tunnel,checkedAt:d.checkedAt,
    backend:channel==='browser'&&data?d.backend===true:d.backend,proxy:channel==='browser'&&data?d.proxy===true:d.proxy,queue:channel==='browser'&&d.telemetry?.browserQueue?{
      active:d.telemetry.browserQueue.active===true,waiting:Number.isFinite(d.telemetry.browserQueue.waiting)?d.telemetry.browserQueue.waiting:null,
      blocked:d.telemetry.browserQueue.blocked===true,quarantined:d.telemetry.browserQueue.quarantined===true,
      recoveryState:d.telemetry.browserQueue.recoveryState??null,
      nextRecoveryAt:Number.isFinite(d.telemetry.browserQueue.nextRecoveryAt)?d.telemetry.browserQueue.nextRecoveryAt:null}:null,
    lastCallAt:d.telemetry?.lastSuccessfulCallAt,
    browser:channel==='browser'?browserEvidence(d.telemetry,now,failedAt):null},now);
  if(result.state==='auth'&&['TUNNEL_REGION_RESTRICTED','TUNNEL_AUTH_REQUIRED'].includes(d.tunnelProbe?.reason))result.reason=d.tunnelProbe.reason;
  if(result.reason==='TUNNEL_STARTING'&&['POLL_RETRYING','POLL_NOT_CONFIRMED','POLL_EVIDENCE_UNAVAILABLE','POLL_NETWORK_ERROR','POLL_TIMEOUT','POLL_PROVIDER_ERROR','POLL_BACKPRESSURE','POLL_STOPPED'].includes(d.tunnelProbe?.reason))result.reason=d.tunnelProbe.reason;
  return {...result,generation:d.generation??null,expiresAt:d.expiresAt??null,lastSuccessAt:d.lastSuccessAt??null,
    lastTunnelPollAt:d.tunnelProbe?.lastPollAt??null,tunnelReason:d.tunnelProbe?.reason??null,tunnelSource:d.tunnelProbe?.source??null,nextPollAt:d.tunnelProbe?.nextPollAt??null,pollState:d.tunnelProbe?.pollState??null};
}
async function readTelemetry(url,fetchImpl=fetch){
  return boundedProbe(async()=>{
    const r=await fetchImpl(url,{redirect:'error',signal:AbortSignal.timeout(1500)});
    return r.ok?await r.json():null;
  },2000,null);
}
async function tunnelHealth(file,fetchImpl=fetch){
  try{
    const stat=fs.lstatSync(file);
    if(!stat.isFile()||stat.isSymbolicLink()||stat.size>2048)return 'unmonitored';
    if(process.platform!=='win32'&&(stat.mode&0o077)!==0)return 'unmonitored';
    const url=new URL(fs.readFileSync(file,'utf8').trim());
    if(url.protocol!=='http:'||url.hostname!=='127.0.0.1'||!url.port||url.username||url.password||url.pathname!=='/'||url.search||url.hash)return 'unmonitored';
    const live=await fetchImpl(url.origin+'/healthz',{redirect:'error',signal:AbortSignal.timeout(2500)});
    if(live.status===401||live.status===403)return 'auth';
    if(live.status===429)return 'throttled';
    if(live.status!==200)return 'down';
    const ready=await fetchImpl(url.origin+'/readyz',{redirect:'error',signal:AbortSignal.timeout(2500)});
    return ready.status===200?'ready':ready.status===401||ready.status===403?'auth':ready.status===429?'throttled':'starting';
  }catch(e){return e?.code==='ENOENT'?'unmonitored':'down'}
}
// Only write state transitions and fixed codes. Bounded and atomic, no URL/token/tool args.
class HealthHistory {
  constructor(file){this.file=file;this.events=[];this.previous={};try{
    const st=fs.lstatSync(file);
    if(st.isFile()&&!st.isSymbolicLink()&&st.size<262144){
      const old=JSON.parse(fs.readFileSync(file,'utf8'));
      if(Array.isArray(old))this.events=old.filter(e=>e&&['terminal','browser'].includes(e.channel)&&
        ['ready','stopped','degraded','unknown','auth'].includes(e.state)&&Number.isFinite(e.at)&&
        (e.reason===null||typeof e.reason==='string'&&/^[A-Z_]{1,64}$/.test(e.reason))).slice(-200);
    }
  }catch{}}
  observe(channel,value,now=Date.now()){
    if(!['terminal','browser'].includes(channel))return;
    const state=value.state,reason=value.reason||null,key=state+':'+reason;
    if(this.previous[channel]===key)return;
    this.previous[channel]=key;
    this.events.push({channel,state,reason,at:now});this.events=this.events.slice(-200);
    let tmp;
    try{
      const dir=path.dirname(this.file);fs.mkdirSync(dir,{recursive:true,mode:0o700});
      if(fs.lstatSync(dir).isSymbolicLink())return;
      tmp=this.file+'.'+crypto.randomBytes(5).toString('hex')+'.tmp';
      fs.writeFileSync(tmp,JSON.stringify(this.events)+'\n',{flag:'wx',mode:0o600});
      fs.renameSync(tmp,this.file);
    }catch{}finally{if(tmp)try{fs.unlinkSync(tmp)}catch{}}
  }
  snapshot(){return this.events.slice(-20)}
}
module.exports={boundedProbe,HealthSnapshots,snapshotHealth,decodeMcpResponse,requireMcp,evaluate,browserEvidence,fresh,probeMcp,tunnelHealth,readTelemetry,HealthHistory,FRESH_MS,BROWSER_FRESH_MS};
