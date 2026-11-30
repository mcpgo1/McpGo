const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const os=require('node:os');

const TARGETS=['terminal','playwright'];
const BACKOFF=[5000,10000,20000,40000,80000,120000];
const WINDOW=15*60*1000;
const NOT_READY_GRACE=180000;
const FAILURES_REQUIRED=3;
function networkSignature(){
  return Object.entries(os.networkInterfaces()).flatMap(([name,list])=>(list||[]).filter(a=>!a.internal).map(a=>name+':'+a.address)).sort().join('|');
}
function blank(desired=false) {
  return {desired,status:desired?'CHECKING':'STOPPED_BY_USER',
    failures:0,attempts:[],nextRetryAt:null,lastHealthyAt:null,notReadySince:null,
    lastProblem:null,successes:0,configured:null,userDesired:null,exhaustedKind:null};
}
function readRecord(file) {
  try {
    const disk=JSON.parse(fs.readFileSync(file,'utf8'));
    if(disk.version!==1 || !disk.targets || typeof disk.targets!=='object')throw Error('BAD_VERSION');
    return Object.fromEntries(TARGETS.map(t=>{
      const a=disk.targets[t];
      if(!a||typeof a.desired!=='boolean'||!Array.isArray(a.attempts))throw Error('BAD_STATE');
      return [t,{...blank(a.desired),...a,attempts:a.attempts.filter(x=>Number.isFinite(x))}];
    }));
  } catch(e) {
    if(e.code==='ENOENT')return Object.fromEntries(TARGETS.map(t=>[t,{...blank(),intentSource:"new"}]));
    // Corrupt records must not trigger automated restarts.
    return Object.fromEntries(TARGETS.map(t=>[t,{...blank(),status:'NEEDS_ATTENTION',lastProblem:'STATE_UNREADABLE'}]));
  }
}
function persist(file,targets) {
  const folder=path.dirname(file);
  fs.mkdirSync(folder,{recursive:true,mode:0o700});
  const temp=file+'.'+crypto.randomBytes(6).toString('hex')+'.tmp';
  try {
    fs.writeFileSync(temp,JSON.stringify({version:1,targets})+'\n',{flag:'wx',mode:0o600});
    fs.renameSync(temp,file);
    fs.chmodSync(file,0o600);
  } finally {
    try{fs.unlinkSync(temp)}catch(e){if(e.code!=='ENOENT')throw e}
  }
}
// Per-channel single flight. A generation is invalidated synchronously on
// intent change, shutdown, or replacement of the runtime owner.
class TunnelRecovery {
  constructor({file,probe,restart,now=Date.now,random=Math.random,canAct=()=>true,
    owner=()=>true,observe=()=>{},mode='active',interval=5000,
    setTimer=setTimeout,clearTimer=clearTimeout,network=networkSignature}) {
    Object.assign(this,{file,probe,restart,now,random,canAct,owner,observe,mode,interval,setTimer,clearTimer,network});
    this.targets=readRecord(file);
    this.slots=Object.fromEntries(TARGETS.map(t=>[t,{generation:0,flight:null,timer:null,pending:false,exit:false,lastTick:null}]));
    this.running=false;
  }
  snapshot(){return Object.fromEntries(TARGETS.map(t=>[t,{...this.targets[t],attempts:this.targets[t].attempts.length}]))}
  save(){persist(this.file,this.targets)}
  setDesired(t,desired,intentSource="explicit"){
    if(!TARGETS.includes(t)||typeof desired!=='boolean')throw Error('INVALID_TARGET');
    this.update(t,{...blank(desired),configured:this.targets[t].configured,userDesired:intentSource==="explicit"?desired:null,intentSource});
  }
  configure(t,configured,changed=false){
    if(!TARGETS.includes(t)||typeof configured!=='boolean')throw Error('INVALID_TARGET');
    const s=this.targets[t];
    if(s.lastProblem==='STATE_UNREADABLE'||(!changed&&s.configured===configured))return;
    const userDesired=s.userDesired??(s.intentSource==="explicit"||(!s.intentSource&&s.configured===null)?s.desired:null);
    const desired=configured&&(userDesired??true);
    const intentSource=userDesired!==null?"explicit":configured?"migrated":"unconfigured";
    this.update(t,{...blank(desired),configured,userDesired,intentSource});
  }
  update(t,state){
    const slot=this.slots[t];slot.generation++;slot.exit=false;slot.pending=false;
    this.cancel(t);
    const next={...this.targets,[t]:state};
    persist(this.file,next);this.targets=next;
    if(state.desired&&this.running)this.request(t);
  }
  valid(t,g,s){return this.slots[t].generation===g&&this.targets[t]===s&&s.desired&&this.owner(t)}
  cancel(t){const slot=this.slots[t];if(slot.timer!==null)this.clearTimer(slot.timer);slot.timer=null}
  start(){if(this.running)return;this.running=true;for(const t of TARGETS)this.request(t)}
  stop(){this.running=false;for(const t of TARGETS){const slot=this.slots[t];slot.generation++;slot.pending=false;slot.exit=false;this.cancel(t)}}
  wake(){for(const t of TARGETS){const s=this.targets[t];if(!s.desired)continue;
    this.slots[t].generation++;s.failures=0;this.request(t)}}
  exited(t){if(!this.targets[t]?.desired)return;this.slots[t].exit=true;this.request(t)}
  request(t){
    if(!this.running||!this.targets[t].desired)return;
    const slot=this.slots[t];this.cancel(t);
    if(slot.flight){slot.pending=true;return}
    void this.run(t).catch(()=>{});
  }
  manual(t){
    if(!this.targets[t]?.desired||this.slots[t].flight||this.mode==='shadow')return Promise.resolve(false);
    return this.run(t,true);
  }
  run(t,manual=false){
    const slot=this.slots[t];if(slot.flight)return slot.flight;
    if(!this.targets[t].desired||!this.owner(t))return Promise.resolve();
    const g=slot.generation,s=this.targets[t],before=s.status+':'+s.lastProblem+':'+s.attempts.length;
    const flight=Promise.resolve().then(()=>this.check(t,g,s,manual)).finally(()=>{
      slot.flight=null;
      try{if(this.valid(t,g,s)){
        this.save();
        if(before!==s.status+':'+s.lastProblem+':'+s.attempts.length)this.observe(t,this.snapshot()[t]);
      }}finally{
      if(this.running&&this.targets[t].desired){
        const delay=slot.pending?0:this.interval;slot.pending=false;
        this.cancel(t);slot.timer=this.setTimer(()=>{slot.timer=null;this.request(t)},delay);
        slot.timer?.unref?.();
      }}
    });
    slot.flight=flight;return flight;
  }
  async tick(){await Promise.all(TARGETS.map(t=>this.run(t)));return this.snapshot()}
  async check(t,g,s,manual=false){
    const slot=this.slots[t],valid=()=>this.valid(t,g,s),allowed=()=>valid()&&this.canAct(t,manual)&&this.network()===network;
    if(!valid())return;
    const started=this.now();
    const network=this.network();
    if(slot.network!==undefined&&network!==slot.network){s.failures=0;}
    slot.network=network;
    if(network===''){s.status='OFFLINE';s.lastProblem='NETWORK_OFFLINE';s.failures=0;return;}
    if(slot.lastTick!==null&&started-slot.lastTick>60000){s.failures=0;s.nextRetryAt=Math.max(s.nextRetryAt||0,started+30000)}
    slot.lastTick=started;
    if(s.rateLimitedUntil>started)return;
    let p;try{p=await this.probe(t)}catch{p={health:'down',reason:'HEALTH_CHECK_FAILED'}}
    if(!valid())return;
    const now=this.now(),exited=p.exited===true||(slot.exit&&p.health!=='ready');
    slot.exit=false;
    if(p.health==='auth'){s.authBlocked=true;s.status='AUTH_REQUIRED';s.lastProblem='AUTH_REQUIRED';s.failures=0;return}
    if(p.health==='ready'&&!exited&&!manual){
      s.authBlocked=false;s.rateLimitedUntil=null;s.status='CONNECTED';s.lastHealthyAt=Number.isFinite(p.lastPollAt)?p.lastPollAt:now;s.failures=0;s.notReadySince=null;s.nextRetryAt=null;s.lastProblem=null;
      if(++s.successes>=2){s.successes=2;s.attempts=[];s.exhaustedKind=null}return;
    }
    s.successes=0;
    if(p.health==='throttled'){
      s.status='DEGRADED';s.lastProblem='RATE_LIMITED';s.failures=0;
      s.rateLimitedUntil=now+(Number.isFinite(p.retryAfterMs)?Math.max(0,p.retryAfterMs):30000);
      s.nextRetryAt=Math.max(s.nextRetryAt||0,s.rateLimitedUntil);return;
    }
    if(p.health==='offline'||p.health==='unmonitored'){
      s.status=p.health==='offline'?'OFFLINE':'UNMONITORED';s.lastProblem=p.reason||'NETWORK_OFFLINE';s.failures=0;return;
    }
    if(s.authBlocked||s.status==='AUTH_REQUIRED'){s.status='AUTH_REQUIRED';s.lastProblem='AUTH_REQUIRED';return;}
    if(p.health==='starting'&&!exited&&!manual){
      s.notReadySince??=now;
      const prolonged=now-s.notReadySince>NOT_READY_GRACE;
      s.status=prolonged?'NEEDS_ATTENTION':'DEGRADED';
      s.lastProblem=prolonged?'PROLONGED_NOT_READY':'TUNNEL_NOT_READY';return;
    }
    if(p.health!=='down'&&!exited&&!manual)return;
    const kind=exited?'exit':String(p.reason||'TUNNEL_UNHEALTHY').slice(0,64);
    // Azure Circuit Breaker pattern: Open -> one Half-Open trial after a
    // cooldown; never replay a command, only allow the existing fenced
    // local-process replacement. Keep the open marker across app reloads.
    const halfOpen=Boolean(s.exhaustedKind||s.lastProblem==='RETRY_BUDGET_EXHAUSTED');
    if(halfOpen){
      s.exhaustedKind??=kind;
      // Migrate records from the old permanently-open breaker. The last
      // attempt (if available) establishes the earliest safe trial time.
      s.nextRetryAt=Math.max(Number.isFinite(s.nextRetryAt)?s.nextRetryAt:0,
        s.attempts.length?Math.max(...s.attempts)+WINDOW:0);
      if(!s.nextRetryAt)s.nextRetryAt=now+WINDOW;
      if(now<s.nextRetryAt){s.status='NEEDS_ATTENTION';s.lastProblem='RETRY_BUDGET_EXHAUSTED';return;}
    }
    s.notReadySince=null;s.failures=exited||manual?FAILURES_REQUIRED:s.failures+1;
    s.status='DEGRADED';s.lastProblem=exited?'TUNNEL_PROCESS_STOPPED':String(p.reason||'TUNNEL_UNHEALTHY').slice(0,64);
    if(s.failures<FAILURES_REQUIRED||!allowed())return;
    if(s.nextRetryAt!==null&&now<s.nextRetryAt){s.status='RECOVERING';return}
    s.attempts=s.attempts.filter(x=>now-x<WINDOW);
    if(!halfOpen&&s.attempts.length>=BACKOFF.length){s.status='NEEDS_ATTENTION';s.lastProblem='RETRY_BUDGET_EXHAUSTED';s.exhaustedKind=kind;s.nextRetryAt=now+WINDOW;return}
    if(this.mode==='shadow'){s.status='RECOVERING';s.lastProblem='SHADOW_WOULD_RESTART';return}
    // Reserve and persist BEFORE the effect. A crash cannot reset the budget.
    const previous=[...s.attempts],previousNext=s.nextRetryAt;
    s.attempts.push(now);s.nextRetryAt=now+Math.round((halfOpen?WINDOW:BACKOFF[s.attempts.length-1])*(1+0.2*this.random()));
    this.save();
    if(!allowed())return;
    try{
      const acted=await this.restart(t,{...p,manual},allowed);
      if(!valid())return;
      if(!acted){s.attempts=previous;s.nextRetryAt=previousNext;s.lastProblem='RESTART_DEFERRED';return false}
    }catch{if(!valid())return;s.lastProblem='RESTART_FAILED';s.status='RECOVERING';return false}
    s.failures=0;s.status='RECOVERING';return true;
  }
}
function recoveryMode(value=process.env.MCPGO_RECOVERY_MODE){return ['shadow','active'].includes(value)?value:'legacy'}
module.exports={TunnelRecovery,recoveryMode,recoveryConstants:{BACKOFF,WINDOW,NOT_READY_GRACE,FAILURES_REQUIRED}};
