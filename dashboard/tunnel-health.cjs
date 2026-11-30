const fs=require('node:fs');
const {assessPolling,readMetrics,parsePollDenial}=require('./polling-evidence.cjs');
const retryDeadlines=new Map();

// The official API is passive historical evidence, not a new remote probe.
// Keep only typed, bounded fields; never publish the complete diagnostic JSON.
function structuredHealth(d,now,readLegacyLog){
  const stamp=v=>typeof v==='string'?Date.parse(v):NaN;
  const root=stamp(d?.snapshot_at),started=stamp(d?.runtime?.started_at);
  const c=d?.components?.['control-plane'],v=c?.details;
  const unknown={health:'starting',reason:'POLL_EVIDENCE_UNAVAILABLE',source:'official'};
  if(d?.schema_version!==1||d.live!==true||!Number.isFinite(root)||root>now+1000||now-root>30000||
     !Number.isFinite(started)||started>root||!v||!c)return unknown;
  const valid=v=>Number.isFinite(v)&&v>=started&&v<=root+1000;
  const success=stamp(v.last_success),failure=stamp(v.last_error),next=stamp(v.next_retry);
  const lastPollAt=valid(success)?success:null;
  const result={source:'official',lastPollAt,pollState:['starting','idle','polling','backoff','backpressured','stopped'].includes(c.state)?c.state:null,...(valid(next)||Number.isFinite(next)&&next>root&&next-root<=86400000?{nextPollAt:next}:{})};
  const currentFailure=Number.isInteger(v.consecutive_failures)&&v.consecutive_failures>0&&valid(failure)&&
    (lastPollAt===null||failure>=lastPollAt);
  if(currentFailure&&(v.http_status===401||v.http_status===403)){
    let reason='TUNNEL_AUTH_REQUIRED';
    // v0.0.17 exposes the HTTP status but not the region denial subtype.
    // An optional owned log can refine the label, never establish health.
    try{
      const log=readLegacyLog?.(),e=log&&typeof log==='object'?log.denial:parsePollDenial(log);
      if(v.http_status===403&&e?.status===403&&e.reason==='TUNNEL_REGION_RESTRICTED'&&
         e.at>=Math.floor(started/1000)*1000&&Math.abs(e.at-failure)<2000)reason=e.reason;
    }catch{}
    return {...result,health:'auth',reason};
  }
  if(currentFailure&&v.http_status===429)
    return {...result,health:'throttled',reason:'RATE_LIMITED',retryAfterMs:Number.isFinite(next)?Math.max(0,next-now):30000};
  if(currentFailure)return {...result,health:'starting',reason:
    v.failure_category==='network_error'?'POLL_NETWORK_ERROR':
    v.failure_category==='timeout'?'POLL_TIMEOUT':
    Number.isInteger(v.http_status)&&v.http_status>=500&&v.http_status<=599?'POLL_PROVIDER_ERROR':'POLL_RETRYING'};
  // Upstream queue backpressure and stopped pollers are distinct from network loss.
  // Keep the last observed success, but never promote stale or paused evidence to ready.
  if(c.state==='backpressured')return {...result,health:'starting',reason:'POLL_BACKPRESSURE'};
  if(c.state==='stopped')return {...result,health:'starting',reason:'POLL_STOPPED'};
  if(c.status==='ok'&&lastPollAt!==null&&now-lastPollAt<=Math.max(120000,
     Number.isFinite(v.deadline_seconds)?Math.min(300000,v.deadline_seconds*2000):0))
    return {...result,health:d.ready===true?'ready':'starting',...(d.ready===true?{}:{reason:'READYZ_NOT_READY'})};
  return {...unknown,...result,reason:'POLL_NOT_CONFIRMED'};
}


async function checkHealthFile(file,{fetchFn=fetch,timeoutMs=2500,polling,now=Date.now}={}) {
  let urlString;
  try {
    const stat=fs.lstatSync(file);
    if(!stat.isFile() || stat.isSymbolicLink() || stat.size>2048 || (process.platform!=='win32'&&(stat.mode&0o077)!==0))return {health:'unmonitored',reason:'UNSAFE_HEALTH_FILE'};
    urlString=fs.readFileSync(file,'utf8').trim();
  } catch(e) {
    if(e.code==='ENOENT')return {health:'unmonitored',reason:'NO_HEALTH_URL'};
    return {health:'unmonitored',reason:'HEALTH_FILE_UNREADABLE'};
  }
  let url;
  try {url=new URL(urlString)}
  catch{return {health:'unmonitored',reason:'INVALID_HEALTH_URL'}}
  if(url.protocol!=='http:'||url.hostname!=='127.0.0.1'||!url.port||
    !Number.isInteger(Number(url.port))||url.username||url.password||
    !['/',''].includes(url.pathname)||url.search||url.hash)
    return {health:'unmonitored',reason:'UNSAFE_HEALTH_URL'};
  const base='http://127.0.0.1:'+url.port;
  const old=retryDeadlines.get(file);
  if(old?.base===base&&old.until>now())
    return {health:'throttled',reason:'RATE_LIMITED',retryAfterMs:old.until-now()};
  retryDeadlines.delete(file);
  const throttle=response=>{
    const result=throttled(response,now());
    if(Number.isFinite(result.retryAfterMs)&&result.retryAfterMs>0){
      if(retryDeadlines.size>=128)retryDeadlines.delete(retryDeadlines.keys().next().value);
      retryDeadlines.set(file,{base,until:now()+result.retryAfterMs});
    }
    return result;
  };
  try {
    const live=await fetchFn(base+'/healthz',{redirect:'error',signal:AbortSignal.timeout(timeoutMs)});
    if(live.status===401||live.status===403)return {health:'auth'};
    if(live.status===429)return throttle(live);
    if(live.status!==200)return {health:'down',reason:'HEALTHZ_UNAVAILABLE'};
    if(polling){
      // Fall back only for a runtime which explicitly does not implement the API.
      // A malformed/unreachable supported API is unknown, not affirmative readiness.
      try{
        const official=await fetchFn(base+'/health?details=true',{redirect:'error',signal:AbortSignal.timeout(timeoutMs)});
        if(official.status!==404&&official.status!==405){
          if(official.status===401||official.status===403)return {health:'auth',reason:'TUNNEL_AUTH_REQUIRED',source:'official'};
          if(official.status===429)return throttle(official);
          if(official.status!==200)return {health:'starting',reason:'POLL_EVIDENCE_UNAVAILABLE',source:'official'};
          const body=await readMetrics(official);
          return structuredHealth(JSON.parse(body),now(),polling);
        }
      }catch{return {health:'starting',reason:'POLL_EVIDENCE_UNAVAILABLE',source:'official'}}
    }
    const ready=await fetchFn(base+'/readyz',{redirect:'error',signal:AbortSignal.timeout(timeoutMs)});
    if(ready.status===200){
      // Local readiness is insufficient for the bundled poller.
      // Legacy direct callers may still use local-only health; both real
      // platform adapters must supply generation-bound polling evidence.
      if(!polling)return {health:'ready'};
      try{
        const metrics=await readMetrics(await fetchFn(base+'/metrics',{redirect:'error',signal:AbortSignal.timeout(timeoutMs)}));
        return assessPolling(metrics,polling(),now());
      }catch{return {health:'starting',reason:'POLL_EVIDENCE_UNAVAILABLE'}}
    }
    if(ready.status===401||ready.status===403)return {health:'auth'};
    if(ready.status===429)return throttle(ready);
    // During startup or network failure, the process is live: never restart
    // immediately. The controller provides a lengthy grace period.
    return {health:'starting',reason:'READYZ_NOT_READY'};
  } catch {return {health:'down',reason:'HEALTH_REQUEST_FAILED'}}
}

function throttled(response,now){
  const value=response.headers?.get?.('retry-after')?.trim();
  const delay=value&&/^\d+$/.test(value)?Number(value)*1000:value?Date.parse(value)-now:NaN;
  return {health:'throttled',reason:'RATE_LIMITED',...(Number.isFinite(delay)?{retryAfterMs:Math.max(0,delay)}:{})};
}
module.exports={checkHealthFile,structuredHealth};
