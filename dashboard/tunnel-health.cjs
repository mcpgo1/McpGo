const fs=require('node:fs');
const {assessPolling,readMetrics}=require('./polling-evidence.cjs');
const retryDeadlines=new Map();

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
module.exports={checkHealthFile};
