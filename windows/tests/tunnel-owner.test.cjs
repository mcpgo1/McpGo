'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {ownerCommand,confirmTunnelAbsent}=require('../app/tunnel-owner.cjs');
const file='C:\\Program Files\\McpGo\\tunnel-client.exe',id='tunnel_fixture';
const env={SystemRoot:'C:\\Windows'};
test('Win32 process lookup is read-only and scoped to current session and tunnel id',()=>{
 const spec=ownerCommand(file,id,env);
 const script=Buffer.from(spec.args.at(-1),'base64').toString('utf16le');
 assert.match(script,/Get-CimInstance Win32_Process/);
 assert.match(script,/SessionId -eq \$session/);
 assert.match(script,/--control-plane/);
 assert.doesNotMatch(script,/Stop-Process|taskkill|Write-Output \$item/);
 assert.equal(spec.options.env.MCPGO_TUNNEL_ID,id);
 assert.throws(()=>ownerCommand(file,'bad id',env));
});
test('only affirmative absence allows a new process',async()=>{
 const run=(error,out)=>(_file,_args,_opts,done)=>done(error,out);
 assert.equal(await confirmTunnelAbsent({file,id,env,run:run(null,'absent')}),true);
 await assert.rejects(confirmTunnelAbsent({file,id,env,run:run(null,'present')}),/ALREADY_RUNNING/);
 for(const [e,out] of [[null,'unknown'],[null,''],[Error('timeout'),'absent']])
  await assert.rejects(confirmTunnelAbsent({file,id,env,run:run(e,out)}),/OWNER_UNKNOWN/);
});
