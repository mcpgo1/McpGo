import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {TunnelRecovery} from '../tunnel-recovery.mjs';
const root=fs.mkdtempSync(path.join(os.tmpdir(),'mcpgo-recovery-tests-'));
after(()=>fs.rmSync(root,{recursive:true,force:true}));
function env(label='normal') {
 let time=1000000,health={terminal:'ready',playwright:'ready'};
 const calls=[];
 const recovery=new TunnelRecovery({
  file:path.join(root,label+'.json'),
  now:()=>time,random:()=>0,
  probe:async t=>({health:health[t]}),
  restart:async t=>{calls.push(t);return true}
 });
 return {recovery,calls,health,advance:ms=>{time+=ms},now:()=>time};
}
test('disabled by default; explicit start and stop persist across restart',async()=>{
 const e=env('desired');await e.recovery.tick();
 assert.deepEqual(e.calls,[]);assert.equal(e.recovery.snapshot().terminal.desired,false);
 e.recovery.setDesired('terminal',true);await e.recovery.tick();
 assert.equal(e.recovery.snapshot().terminal.status,'CONNECTED');
 let h=new TunnelRecovery({file:path.join(root,'desired.json'),probe:async()=>({health:'ready'}),restart:async()=>{throw Error('unexpected')}});
 assert.equal(h.snapshot().terminal.desired,true);
 h.setDesired('terminal',false);await h.tick();
 assert.equal(h.snapshot().terminal.status,'STOPPED_BY_USER');
 assert.equal(fs.statSync(path.join(root,'desired.json')).mode&0o777,0o600);
});
test('transient health failures do not restart; unrelated tunnel stays independent',async()=>{
 const e=env('transient');e.recovery.setDesired('terminal',true);e.recovery.setDesired('playwright',true);
 await e.recovery.tick();e.health.terminal='down';
 e.advance(15000);await e.recovery.tick();
 e.advance(15000);await e.recovery.tick();
 assert.deepEqual(e.calls,[]);assert.equal(e.recovery.snapshot().playwright.status,'CONNECTED');
 e.health.terminal='ready';e.advance(15000);await e.recovery.tick();
 assert.equal(e.recovery.snapshot().terminal.status,'CONNECTED');
});
test('3 confirmed failures restart only failing tunnel, and use backoff',async()=>{
 const e=env('backoff');e.recovery.setDesired('terminal',true);
 e.health.terminal='down';
 for(let n=0;n<3;n++){await e.recovery.tick();e.advance(15000)}
 assert.deepEqual(e.calls,['terminal']);assert.equal(e.recovery.snapshot().terminal.status,'RECOVERING');
 for(let n=0;n<2;n++){await e.recovery.tick();e.advance(5000)}
 assert.equal(e.calls.length,1);
});
test('live unready tunnel gets grace; unmonitored process is not killed',async()=>{
 const e=env('grace');e.recovery.setDesired('playwright',true);
 e.health.playwright='unmonitored';await e.recovery.tick();
 assert.equal(e.recovery.snapshot().playwright.status,'UNMONITORED');
 e.health.playwright='starting';
 for(let n=0;n<6;n++){e.advance(15000);await e.recovery.tick()}
 assert.deepEqual(e.calls,[]);
 e.advance(180000);for(let n=0;n<3;n++){await e.recovery.tick();e.advance(16000)}
 assert.deepEqual(e.calls,[],'Live but nonready tunnel is diagnosed, never killed just for /readyz 503');
 assert.equal(e.recovery.snapshot().playwright.lastProblem,'PROLONGED_NOT_READY');
});
test('authorization error and unknown persisted state are fail-closed',async()=>{
 const e=env('auth');e.recovery.setDesired('terminal',true);
 e.health.terminal='auth';for(let n=0;n<10;n++){e.advance(15000);await e.recovery.tick()}
 assert.deepEqual(e.calls,[]);assert.equal(e.recovery.snapshot().terminal.status,'AUTH_REQUIRED');
 fs.writeFileSync(path.join(root,'corrupt.json'),'{');
 const bad=new TunnelRecovery({file:path.join(root,'corrupt.json'),probe:async()=>({health:'down'}),restart:async()=>{throw Error('should not run')}});
 await bad.tick();assert.equal(bad.snapshot().terminal.desired,false);
});
test('circuit breaker stops after 6 attempts, without blocking other tunnel',async()=>{
 const e=env('breaker');e.recovery.setDesired('terminal',true);
 e.recovery.setDesired('playwright',true);e.health.terminal='down';
 for(let i=0;i<72;i++){await e.recovery.tick();e.advance(15000)}
 assert.equal(e.calls.length,6);
 assert.equal(e.recovery.snapshot().terminal.status,'NEEDS_ATTENTION');
 assert.equal(e.recovery.snapshot().playwright.status,'CONNECTED');
});
test('sleep/resume grace prevents immediate killing of slow reconnected tunnel',async()=>{
 const e=env('wakeup');e.recovery.setDesired('terminal',true);e.health.terminal='down';
 await e.recovery.tick();e.advance(90000);await e.recovery.tick();
 assert.equal(e.calls.length,0);assert.equal(e.recovery.snapshot().terminal.lastProblem,'TUNNEL_UNHEALTHY');
});

test('authorization and prolonged-not-ready states recover on actual readiness',async()=>{
 const e=env('auth-reset');e.recovery.setDesired('terminal',true);
 e.health.terminal='auth';await e.recovery.tick();
 assert.equal(e.recovery.snapshot().terminal.status,'AUTH_REQUIRED');
 e.health.terminal='ready';e.advance(15000);await e.recovery.tick();
 assert.equal(e.recovery.snapshot().terminal.status,'CONNECTED');
 e.health.terminal='starting';e.advance(15000);await e.recovery.tick();
 for(let i=0;i<13;i++){e.advance(15000);await e.recovery.tick()}
 assert.equal(e.recovery.snapshot().terminal.status,'NEEDS_ATTENTION');
 e.health.terminal='ready';e.advance(15000);await e.recovery.tick();
 assert.equal(e.recovery.snapshot().terminal.status,'CONNECTED');
 assert.deepEqual(e.calls,[]);
});
test('rate-limited tunnel does not restart',async()=>{
 const e=env('throttle');e.recovery.setDesired('terminal',true);
 e.health.terminal='throttled';for(let i=0;i<10;i++){await e.recovery.tick();e.advance(15000)}
 assert.equal(e.recovery.snapshot().terminal.lastProblem,'RATE_LIMITED');
 assert.deepEqual(e.calls,[]);
});

function controlled(label,overrides={}){
 let time=1000000,next=0,network='online';
 const timers=new Map(),calls=[],probes=[];
 const health={terminal:{health:'ready'},playwright:{health:'ready'}};
 const file=path.join(root,label+'.json');
 const flush=async()=>{for(let i=0;i<30;i++)await Promise.resolve()};
 const recovery=new TunnelRecovery({file,now:()=>time,random:()=>0,network:()=>network,
  setTimer:(fn,delay)=>{const id=++next;timers.set(id,{fn,at:time+delay});return id},
  clearTimer:id=>timers.delete(id),
  probe:async t=>{probes.push(t);return health[t]},
  restart:async(t,p,allowed)=>{if(!allowed())return false;calls.push(t);return true},
  ...overrides});
 return {recovery,health,file,calls,probes,timers,flush,now:()=>time,
  setNetwork:value=>{network=value},
  advance:async ms=>{const end=time+ms;for(;;){
    await flush();
    const item=[...timers.entries()].sort((a,b)=>a[1].at-b[1].at)[0];
    if(!item||item[1].at>end)break;
    time=item[1].at;timers.delete(item[0]);item[1].fn();
  }time=end;await flush()}};
}
test('Stop invalidates an in-flight probe before it can restart; persisted intent survives reopen',async()=>{
 let release;
 const e=controlled('late-stop',{probe:()=>new Promise(r=>release=r)});
 e.recovery.setDesired('terminal',true);
 const pending=e.recovery.tick();await e.flush();
 e.recovery.setDesired('terminal',false);release({health:'down',exited:true});await pending;
 assert.deepEqual(e.calls,[]);
 assert.equal(e.recovery.snapshot().terminal.status,'STOPPED_BY_USER');
 const again=new TunnelRecovery({file:e.file,probe:async()=>({health:'down',exited:true}),restart:async()=>assert.fail('stopped')});
 await again.tick();assert.equal(again.snapshot().terminal.desired,false);
});
test('adapter rechecks intent and owner after a drain; reservation is persisted before the effect',async()=>{
 let release,entered=false,owner=true,actions=0,e;
 e=controlled('drain-owner',{
  owner:()=>owner,probe:async()=>({health:'down',exited:true}),
  restart:async(_t,_p,allowed)=>{
   assert.equal(JSON.parse(fs.readFileSync(e.file,'utf8')).targets.terminal.attempts.length,1);
   entered=true;await new Promise(r=>release=r);
   if(!allowed())return false;actions++;return true;
  }});
 e.recovery.setDesired('terminal',true);
 const p=e.recovery.tick();await e.flush();assert.equal(entered,true);
 owner=false;e.recovery.setDesired('terminal',false);release();await p;
 assert.equal(actions,0);assert.equal(e.recovery.snapshot().terminal.desired,false);
});
test('one owner handles concurrent exit and health; slow terminal never holds browser',async()=>{
 let release,terminalChecks=0,e;
 e=controlled('single-flight',{probe:async t=>{
  if(t==='playwright')return {health:'ready'};
  terminalChecks++;if(terminalChecks===1)return new Promise(r=>release=r);
  return {health:'down',exited:true};
 }});
 e.recovery.setDesired('terminal',true);e.recovery.setDesired('playwright',true);
 e.recovery.start();await e.flush();
 assert.equal(e.recovery.snapshot().playwright.status,'CONNECTED');
 e.recovery.exited('terminal');e.recovery.exited('terminal');e.recovery.wake();
 await e.flush();assert.equal(terminalChecks,1);
 release({health:'down',exited:true});await e.flush();
 assert.deepEqual(e.calls,[],'pre-wake evidence cannot act');
 await e.advance(0);assert.deepEqual(e.calls,['terminal']);
 assert.equal(e.recovery.snapshot().terminal.attempts,1);
 e.recovery.stop();assert.equal(e.timers.size,0);
});
test('503 waits while process lives; confirmed exit immediately enters same budget',async()=>{
 const e=controlled('503-exit');e.recovery.setDesired('terminal',true);
 e.health.terminal={health:'starting'};e.recovery.start();await e.advance(200000);
 assert.equal(e.recovery.snapshot().terminal.status,'NEEDS_ATTENTION');assert.deepEqual(e.calls,[]);
 e.health.terminal={health:'down',exited:true};
 e.recovery.exited('terminal');await e.flush();
 assert.deepEqual(e.calls,['terminal']);assert.equal(e.recovery.snapshot().terminal.attempts,1);
 e.recovery.stop();
});
test('Retry-After holds the recovery budget; auth remains latched through offline and exit',async()=>{
 const e=controlled('rate-auth');e.recovery.setDesired('terminal',true);
 e.health.terminal={health:'throttled',retryAfterMs:45000};
 e.recovery.start();await e.flush();const count=e.probes.length;
 e.health.terminal={health:'down',exited:true};e.recovery.exited('terminal');await e.advance(44000);
 assert.equal(e.probes.length,count);assert.deepEqual(e.calls,[]);
 e.health.terminal={health:'auth'};await e.advance(1000);
 assert.equal(e.recovery.snapshot().terminal.status,'AUTH_REQUIRED');
 e.health.terminal={health:'offline'};await e.advance(5000);
 e.health.terminal={health:'down',exited:true};e.recovery.exited('terminal');await e.flush();
 assert.equal(e.recovery.snapshot().terminal.status,'AUTH_REQUIRED');assert.deepEqual(e.calls,[]);
 e.health.terminal={health:'ready'};await e.advance(5000);
 assert.equal(e.recovery.snapshot().terminal.status,'CONNECTED');e.recovery.stop();
});
test('return from offline starts fresh probe without spending budget while disconnected',async()=>{
 const e=controlled('network-return');e.recovery.setDesired('terminal',true);
 e.setNetwork('');e.health.terminal={health:'down',exited:true};
 e.recovery.start();await e.advance(120000);
 assert.equal(e.recovery.snapshot().terminal.status,'OFFLINE');assert.deepEqual(e.calls,[]);
 e.setNetwork('online-again');e.recovery.wake();await e.flush();
 assert.equal(e.probes.length,1);assert.deepEqual(e.calls,['terminal']);e.recovery.stop();
});
test('shadow has no process effects; explicit stop survives configured settings changes',async()=>{
 const e=controlled('shadow',{mode:'shadow'});e.recovery.configure('terminal',true);
 e.health.terminal={health:'down',exited:true};await e.recovery.tick();
 assert.equal(e.recovery.snapshot().terminal.lastProblem,'SHADOW_WOULD_RESTART');assert.deepEqual(e.calls,[]);
 e.recovery.setDesired('terminal',false);e.recovery.configure('terminal',true,true);
 assert.equal(e.recovery.snapshot().terminal.desired,false);
 const r=new TunnelRecovery({file:e.file,probe:async()=>assert.fail('stopped'),restart:async()=>assert.fail('stopped')});
 r.configure('terminal',false);r.configure('terminal',true,true);await r.tick();
 assert.equal(r.snapshot().terminal.desired,false);
});
test('open breaker persists across reload and permits one fenced half-open trial after cooldown',async()=>{
 const e=controlled('persistent-budget');e.recovery.setDesired('terminal',true);
 e.health.terminal={health:'down',exited:true};e.recovery.start();await e.advance(600000);
 assert.equal(e.calls.length,6);assert.equal(e.recovery.snapshot().terminal.lastProblem,'RETRY_BUDGET_EXHAUSTED');
 const due=e.recovery.snapshot().terminal.nextRetryAt;
 assert.ok(due>e.now());
 e.recovery.stop();
 let now=e.now(),calls=0,health={health:'down',exited:true};
 const r=new TunnelRecovery({file:e.file,network:()=> 'online',now:()=>now,random:()=>0,
  probe:async()=>health,restart:async()=>{calls++;return true}});
 await r.tick();assert.equal(calls,0);
 while(now+30000<due){now+=30000;await r.tick();assert.equal(calls,0)}
 now=due;await r.tick();assert.equal(calls,1);
 now+=5000;await r.tick();assert.equal(calls,1);
 assert.equal(r.snapshot().terminal.lastProblem,'RETRY_BUDGET_EXHAUSTED');
 health={health:'ready'};await r.tick();await r.tick();
 assert.equal(r.snapshot().terminal.status,'CONNECTED');
 assert.equal(r.snapshot().terminal.attempts,0);
 assert.equal(r.snapshot().terminal.exhaustedKind,null);
});
