import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const web=require('../connection-presentation.js');
const electron=require('../../windows/app/connection-presentation.js');
const checked=1000000,now=checked+1000;
const good={state:'ready',checkedAt:checked,expiresAt:checked+30000,lastSuccessAt:checked,mcp:true,tunnel:'ready'};
const bad={...good,state:'degraded',reason:'TUNNEL_DOWN',tunnel:'down'};
const recovery={desired:true,status:'RECOVERING',nextRetryAt:now+8000};
const cases=[
 {name:'healthy',c:good,configured:true,expected:'ready',recover:true},
 {name:'recovering',c:bad,rec:recovery,configured:true,expected:'recovering',recover:true},
 {name:'auth',c:{...bad,state:'auth',reason:'TUNNEL_AUTH',tunnel:'auth'},rec:recovery,configured:true,expected:'auth',recover:false},
 {name:'throttled',c:{...bad,reason:'TUNNEL_THROTTLED',tunnel:'throttled'},rec:recovery,configured:true,expected:'recovering',recover:false},
 {name:'MCP unavailable',c:{...bad,mcp:false,reason:'LOCAL_MCP_UNAVAILABLE'},configured:true,expected:'degraded',recover:false},
 {name:'short panel failure',c:good,configured:true,receivedAt:checked,now:checked+29999,expected:'ready',recover:true},
 {name:'snapshot expires despite successful panel',c:good,configured:true,receivedAt:checked+29000,now:checked+30001,expected:'stale',recover:false},
 {name:'cached stopped expires',c:null,rec:{desired:false,status:'STOPPED_BY_USER'},configured:true,receivedAt:checked,now:checked+30001,expected:'stale',recover:false},
 {name:'cached not configured expires',c:null,configured:false,receivedAt:checked,now:checked+30001,expected:'stale',recover:false},
 {name:'explicit stop with stale evidence',c:good,rec:{desired:false,status:'STOPPED_BY_USER',intentSource:'explicit'},configured:true,receivedAt:checked+30001,now:checked+30001,expected:'stopped',recover:false},
 {name:'not configured',c:null,rec:{desired:false,status:'STOPPED_BY_USER',intentSource:'unconfigured'},configured:false,expected:'unconfigured',recover:false},
 {name:'missing old intent must not stop live channel',c:good,rec:{desired:false,status:'STOPPED_BY_USER',intentSource:'new'},configured:true,expected:'ready',recover:true},
 {name:'initial no evidence',c:null,configured:true,expected:'unknown',recover:false},
 {name:'browser evidence expiry',c:{...good,browser:'ready',lastBrowserAt:now-300001},configured:true,expected:'unknown',recover:true},
 {name:'queue quarantine visible even when tunnel is down',c:{...bad,browser:'failed',browserReason:'BROWSER_QUEUE_QUARANTINED',queue:{quarantined:true}},rec:recovery,configured:true,expected:'recovering',recover:false},
 {name:'automatic browser recovery',c:{...good,state:'recovering',reason:'BROWSER_RECOVERY_PENDING',browser:'recovering',queue:{blocked:true,quarantined:true,nextRecoveryAt:now+3000}},configured:true,expected:'recovering',recover:false},
 {name:'provider region denial',c:{...bad,state:'auth',reason:'TUNNEL_REGION_RESTRICTED',tunnel:'auth'},rec:recovery,configured:true,expected:'auth',recover:false},
 {name:'simultaneous local and provider failure',c:{...bad,mcp:false,reason:'LOCAL_MCP_UNAVAILABLE',tunnelReason:'POLL_NETWORK_ERROR',pollState:'polling',lastTunnelPollAt:checked-5000},configured:true,expected:'degraded',recover:false},
 {name:'old launchd owner',c:good,rec:{desired:true,status:'UNMONITORED',lastProblem:'RECOVERY_OWNER_NOT_EXCLUSIVE'},configured:true,expected:'ready',recover:true},
 {name:'future clock evidence invalid',c:{...good,checkedAt:now+1},configured:true,expected:'stale',recover:false},
].map(c=>({now,receivedAt:checked,...c}));
const project=(api,x)=>api.project(x.c,x.rec,x.configured,x.now,x.receivedAt);
test('web and Electron load identical presentation and match expected states/actions',()=>{
 assert.equal(fs.readFileSync(new URL('../connection-presentation.js',import.meta.url),'utf8'),fs.readFileSync(new URL('../../windows/app/connection-presentation.js',import.meta.url),'utf8'));
 for(const x of cases){
  const view=project(web,x);assert.deepEqual(view,project(electron,x),x.name);
  assert.equal(view.state,x.expected,x.name);assert.equal(view.canRecover,x.recover,x.name);
  assert.equal(view.lastSuccessAt,x.c?.lastSuccessAt??null,x.name);
  assert.equal(view.nextRetryAt,['stale','stopped','unconfigured'].includes(view.state)?null:(x.c?.queue?.nextRecoveryAt??x.rec?.nextRetryAt??null),x.name);
  assert.match(web.detail(view,at=>String(at)),/Последняя успешная проверка: .*Следующая попытка:/);
 }
 assert.match(project(web,cases[14]).reason,/подтверждения завершения/);
 const simultaneous=project(web,cases.find(x=>x.name==='simultaneous local and provider failure'));
 assert.match(simultaneous.reason,/Локальный MCP.*Сетевая ошибка/);
 assert.match(web.detail(simultaneous,String),/Последний успешный polling: .*Запрос уже выполняется/);
});
test('SwiftUI projection matches exact JS state, text, timestamps, and action for all scenarios',{skip:process.platform!=='darwin'},()=>{
 const source=fs.readFileSync(new URL('../../native/main.swift',import.meta.url),'utf8');
 const recovery=source.match(/struct RecoveryChannelState: Decodable \{[^\n]+\}/)[0];
 const swift=source.slice(source.indexOf('struct ConnectionChannel: Decodable'),source.indexOf('// END Connection presentation'));
 const folder=fs.mkdtempSync(path.join(os.tmpdir(),'mcpgo-ui-parity-'));
 try{
  const program=path.join(folder,'main.swift');
  fs.writeFileSync(program,'import Foundation\n'+recovery+'\n'+swift+`
struct Scenario: Decodable {
 let c: ConnectionChannel?
 let rec: RecoveryChannelState?
 let configured: Bool?
 let now: Double
 let receivedAt: Double?
}
let scenarios = try JSONDecoder().decode([Scenario].self, from: FileHandle.standardInput.readDataToEndOfFile())
let views = scenarios.map { x -> [String:Any] in
 let v = ConnectionPresentation.project(x.c,x.rec,x.configured,now:x.now,receivedAt:x.receivedAt)
 return ["state":v.state,"label":v.label,"reason":v.reason,"lastSuccessAt":v.lastSuccessAt as Any? ?? NSNull(),"nextRetryAt":v.nextRetryAt as Any? ?? NSNull(),"canRecover":v.canRecover,"lastTunnelPollAt":v.lastTunnelPollAt as Any? ?? NSNull(),"retryInProgress":v.retryInProgress]
}
FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject:views))
`);
  const result=spawnSync('swift',[program],{input:JSON.stringify(cases),encoding:'utf8',timeout:90000});
  assert.equal(result.status,0,result.stderr||String(result.error));
  assert.deepEqual(JSON.parse(result.stdout),cases.map(x=>project(web,x)));
 }finally{fs.rmSync(folder,{recursive:true,force:true})}
});
test('real HTML entrypoints load projection before renderers; release/dev include module',()=>{
 for(const [filename,presentation,renderer] of [['../index.html','/connection-presentation.js','/app.js'],['../../windows/app/index.html','connection-presentation.js','renderer.js']]){
  const html=fs.readFileSync(new URL(filename,import.meta.url),'utf8');
  assert.ok(html.indexOf('src="'+presentation+'"')>=0&&html.indexOf('src="'+presentation+'"')<html.indexOf('src="'+renderer+'"'));
 }
 const server=fs.readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
 assert.match(server,/'\/connection-presentation.js':'connection-presentation.js'/);
 const builder=fs.readFileSync(new URL('../../scripts/build_release_dmg.py',import.meta.url),'utf8');
 assert.match(builder,/"app.js", "connection-presentation.js"/);
 const sync=fs.readFileSync(new URL('../../scripts/dev_sync_runtime.py',import.meta.url),'utf8');
 assert.match(sync,/"dashboard\/connection-presentation.js"/);
 assert.ok(require('../../windows/package.json').build.files.includes('app/*.js'));
});
test('persisted intent distinguishes new/unconfigured/migrated from explicit stop across controller readers',async()=>{
 const {TunnelRecovery}=await import('../tunnel-recovery.mjs');
 const {TunnelRecovery:Legacy}=await import('../tunnel-recovery-legacy.mjs');
 const folder=fs.mkdtempSync(path.join(os.tmpdir(),'mcpgo-intent-'));
 try{
  const options={file:path.join(folder,'state.json'),probe:async()=>({health:'ready'}),restart:async()=>false};
  const initial=new TunnelRecovery(options);
  assert.equal(initial.snapshot().terminal.intentSource,'new');
  initial.setDesired('terminal',false,'unconfigured');
  initial.setDesired('playwright',false);
  for(const Controller of [TunnelRecovery,Legacy]){
   const c=new Controller(options);
   assert.equal(c.snapshot().terminal.intentSource,'unconfigured');
   assert.equal(c.snapshot().playwright.intentSource,'explicit');
   assert.equal(c.snapshot().playwright.desired,false);
  }
  const resumed=new TunnelRecovery(options);
  resumed.setDesired('terminal',true,'migrated');
  assert.equal(new TunnelRecovery(options).snapshot().terminal.desired,true);
  assert.equal(new TunnelRecovery(options).snapshot().playwright.desired,false);
  fs.writeFileSync(options.file,'invalid');
  const corrupt=new TunnelRecovery(options);
  assert.equal(corrupt.snapshot().terminal.status,'NEEDS_ATTENTION');
  assert.notEqual(corrupt.snapshot().terminal.intentSource,'new');
 }finally{fs.rmSync(folder,{recursive:true,force:true})}
});
