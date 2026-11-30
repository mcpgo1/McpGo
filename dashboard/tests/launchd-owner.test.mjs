import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {launchdJob,adoptUnloadedAgent} from '../launchd-owner.mjs';
test('only launchctl confirmed absence is safe to bootstrap',()=>{
 const error=(status,stderr)=>()=>{throw Object.assign(Error('launchctl'),{status,stderr})};
 assert.equal(launchdJob(error(113,'Could not find service'), 't','gui/1').loaded,false);
 for(const e of [error(null,'timeout'),error(113,'Could not find domain'),error(1,'denied')])
  assert.equal(launchdJob(e,'t','gui/1').loaded,null);
 assert.deepEqual(launchdJob(()=> 'pid = 42\n MCPGO_RECOVERY_MODE => active\n','t','gui/1'),{loaded:true,running:true,pid:42,recoveryMode:'active'});
});
test('loaded configuration must prove exact installation owner',()=>{
 const call=()=> 'pid = 42\n MCPGO_INSTALL_ROOT => /Users/test/Library/Application Support/McpGo/Runtime\n MCPGO_RECOVERY_MODE => active\n';
 assert.equal(launchdJob(call,'t','gui/1','/Users/test/Library/Application Support/McpGo/Runtime').ownerConfirmed,true);
 assert.equal(launchdJob(call,'t','gui/1','/other/Runtime').ownerConfirmed,false);
 assert.equal(launchdJob(()=> 'pid = 42\n','t','gui/1','/other/Runtime').ownerConfirmed,false);
});
test('foreign, loaded or unknown agent cannot be adopted',()=>{
 for(const [loaded,owned] of [[true,true],[null,true],[false,false]])
  assert.throws(()=>adoptUnloadedAgent({plist:'/nonexistent',readJob:()=>({loaded}),owned:()=>owned,exclusive:()=>false,uid:0}),/владелец/);
});
test('real Apple plutil adopts an unloaded fixture, preserving other settings',{skip:process.platform!=='darwin'},t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mcpgo-launchd-fixture-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const plist=path.join(dir,'test.plist');
 fs.copyFileSync(new URL('../../launchagents/com.chatterminalhub.tunnel.plist',import.meta.url),plist);
 let loaded=false;
 const opts={plist,readJob:()=>({loaded}),owned:()=>true,exclusive:()=>false};
 assert.equal(adoptUnloadedAgent(opts),true);
 const read=key=>execFileSync('/usr/libexec/PlistBuddy',['-c','Print :'+key,plist],{encoding:'utf8'}).trim();
 assert.equal(read('KeepAlive'),'false');assert.equal(read('RunAtLoad'),'false');
 assert.equal(read('EnvironmentVariables:MCPGO_RECOVERY_MODE'),'active');
 assert.equal(read('Label'),'com.chatterminalhub.tunnel');
 loaded=true;assert.throws(()=>adoptUnloadedAgent(opts),/остановка/);
});
