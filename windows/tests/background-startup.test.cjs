'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {schedulerCommand,syncBackgroundStartup}=require('../app/background-startup.cjs');
const env={SystemRoot:'C:\\Windows'};
const executable="C:\\Program Files\\McpGo\\McpGo.exe";
test('native scheduler uses current interactive identity and no second network watchdog',()=>{
 const spec=schedulerCommand(executable,true,env);
 assert.equal(spec.file,'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
 assert.equal(spec.options.env.MCPGO_BACKGROUND_EXE,executable);
 const script=Buffer.from(spec.args.at(-1),'base64').toString('utf16le');
 assert.match(script,/-LogonType Interactive -RunLevel Limited/);
 assert.match(script,/-RestartCount 3 -RestartInterval \(New-TimeSpan -Minutes 1\)/);
 assert.match(script,/-MultipleInstances IgnoreNew/);
 assert.match(script,/-ExecutionTimeLimit \(\[TimeSpan\]::Zero\)/);
 assert.match(script,/Foreign task principal/);assert.match(script,/Foreign task action/);
 assert.equal(script.includes(executable),false,'path is an environment value, not interpolated code');
 assert.throws(()=>schedulerCommand('relative.exe',true,env));
});
test('only confirmed scheduler outcome changes startup mode',async()=>{
 const call=(error,output)=>(_file,_args,_options,done)=>done(error,output);
 assert.equal(await syncBackgroundStartup({executable,enabled:true,env,run:call(null,'scheduled\r\n')}),'scheduled');
 assert.equal(await syncBackgroundStartup({executable,enabled:false,env,run:call(null,'disabled')}),'disabled');
 await assert.rejects(syncBackgroundStartup({executable,enabled:true,env,run:call(null,'disabled')}),/UNCONFIRMED/);
 await assert.rejects(syncBackgroundStartup({executable,enabled:true,env,run:call(Error('timeout'),'scheduled')}),/UNCONFIRMED/);
});
