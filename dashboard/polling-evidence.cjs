'use strict';
// Only fixed fields from the bundled client's loopback Prometheus endpoint and
// its own stderr. Do not persist or return raw logs, metric labels or secrets.
const MAX_METRICS=512*1024, MAX_LOG=64*1024;
const POLL_MAX_AGE_MS=120000;
function parseMetrics(text){
  if(typeof text!=='string'||Buffer.byteLength(text)>MAX_METRICS)return null;
  const out={};
  for(const line of text.split(/\r?\n/)){
    const m=/^(process_start_time_seconds|commands_poll_last_successful_timestamp_seconds)(?:\{[^\r\n]*\})?\s+([0-9.eE+-]+)\s*$/.exec(line);
    if(!m)continue;
    const n=Number(m[2])*1000;
    if(!Number.isFinite(n)||n<=0||Object.hasOwn(out,m[1]))return null;
    out[m[1]]=n;
  }
  const startedAt=out.process_start_time_seconds;
  if(!Number.isFinite(startedAt))return null;
  return {startedAt,lastPollAt:out.commands_poll_last_successful_timestamp_seconds??null};
}
function parsePollDenial(text){
  if(typeof text!=='string'||Buffer.byteLength(text)>MAX_LOG)return null;
  let result=null;
  for(const line of text.split(/\r?\n/)){
    // Go slog text format, local time, second precision. Exact component/message
    // and status prefix, not arbitrary 403 in browser traffic or error bodies.
    const m=/^(\d{4})\/(\d{2})\/(\d{2}) (\d{2}):(\d{2}):(\d{2}) WARN poll failed; backing off\b.*\bcomponent=controlplane\s+error="controlplane client: unexpected status (401|403):/.exec(line);
    if(!m)continue;
    const [,y,mo,d,h,mi,s,status]=m;
    const date=new Date(+y,+mo-1,+d,+h,+mi,+s);
    if(date.getFullYear()!==+y||date.getMonth()!==+mo-1||date.getDate()!==+d||date.getHours()!==+h||date.getMinutes()!==+mi||date.getSeconds()!==+s)continue;
    const at=date.getTime();
    const reason=status==='403'&&line.includes('Country, region, or territory not supported')?'TUNNEL_REGION_RESTRICTED':'TUNNEL_AUTH_REQUIRED';
    if(!result||at>=result.at)result={at,status:Number(status),reason};
  }
  return result;
}
function assessPolling(metrics,stderr,now=Date.now()){
  const m=parseMetrics(metrics);
  if(!m||m.startedAt>now||m.lastPollAt>now||m.lastPollAt!==null&&m.lastPollAt<m.startedAt)
    return {health:'starting',reason:'POLL_EVIDENCE_UNAVAILABLE'};
  const e=parsePollDenial(stderr);
  // A log line records only whole seconds. Exclude an earlier process,
  // and require a strictly later successful second to clear a denial.
  if(e&&e.at>=Math.ceil(m.startedAt/1000)*1000&&e.at<=now&&
    (m.lastPollAt===null||Math.floor(m.lastPollAt/1000)*1000<=e.at)&&
    now-e.at<=POLL_MAX_AGE_MS)
    return {health:'auth',reason:e.reason,lastPollAt:m.lastPollAt};
  if(m.lastPollAt===null||now-m.lastPollAt>POLL_MAX_AGE_MS)
    return {health:'starting',reason:'POLL_NOT_CONFIRMED',lastPollAt:m.lastPollAt};
  // If log is unavailable, don't assert remote readiness based on a possibly
  // preceding successful poll. Caller must supply an owned stderr snapshot.
  if(typeof stderr!=='string'||Buffer.byteLength(stderr)>MAX_LOG)
    return {health:'starting',reason:'POLL_EVIDENCE_UNAVAILABLE',lastPollAt:m.lastPollAt};
  return {health:'ready',lastPollAt:m.lastPollAt};
}
module.exports={parseMetrics,parsePollDenial,assessPolling,MAX_METRICS,MAX_LOG,POLL_MAX_AGE_MS};
