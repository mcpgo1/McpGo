import {test} from 'node:test';
import assert from 'node:assert/strict';
import drain from '../terminal-drain.cjs';
const clock=()=>{let now=0;return {now:()=>now,sleep:async ms=>{now+=ms}}};
const status=(active_requests,server_instance='one')=>({active_requests,server_instance,interactive_sessions:1,jobs:{active:4}});
test('open PTY and four running jobs do not block replacement',async()=>{
 const c=clock();assert.equal(await drain.drainTerminal({...c,read:async()=>status(0)}),true);assert.equal(c.now(),0);
});
test('requests receive a bounded drain, not an unbounded wait',async()=>{
 const c=clock();let calls=0;
 assert.equal(await drain.drainTerminal({...c,limitMs:300,read:async()=>{calls++;return status(1)}}),true);
 assert.equal(c.now(),300);assert.equal(calls,4);
});
test('abort drain on generation or desired change, unknown telemetry or server replacement',async()=>{
 const c=clock();let i=0;
 assert.equal(await drain.drainTerminal({...c,read:async()=>status(1,String(++i))}),false);
 assert.equal(await drain.drainTerminal({...c,read:async()=>null}),false);
 assert.equal(await drain.drainTerminal({...c,read:async()=>({active:0,interactive_sessions:0})}),false);
 let allowed=true;
 assert.equal(await drain.drainTerminal({...c,canAct:()=>allowed,read:async()=>{allowed=false;return status(0)}}),false);
});
