import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {extensionStatus} from '../launchers/browser.mjs';
import {TunnelRecovery} from './tunnel-recovery.mjs';
import {launchdJob,adoptUnloadedAgent} from './launchd-owner.mjs';
import {checkHealthFile} from './tunnel-health.mjs';
import {mcpVersions} from './mcp-versions.mjs';
import connectionHealth from './connection-health.cjs';
import terminalDrain from './terminal-drain.cjs';
import pollingEvidence from './polling-evidence.cjs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const execAsync=promisify(execFile);

const DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(DIR, '..');
const PORT = 8969;
const DOMAIN = `gui/${process.getuid()}`;
const AGENTS = path.join(os.homedir(), 'Library/LaunchAgents');
const groups = {
  terminal: ['com.chatterminalhub.oneshot','com.chatterminalhub.tunnel'],
  'terminal-tunnel': ['com.chatterminalhub.tunnel'],
  playwright: ['com.mcphub.playwright.browser','com.mcphub.playwright.proxy','com.mcphub.playwright.tunnel'],
};
const ports = {browser: 8931, proxy: 8940};

const TUNNEL_LABEL = 'com.chatterminalhub.tunnel';
const TUNNEL_DIR = path.join(process.env.HOME, 'Library/Application Support/ChatTerminalHub');
const TUNNEL_SCRIPT = path.join(TUNNEL_DIR, 'run-tunnel.sh');
const TUNNEL_SOURCE = path.join(ROOT, 'terminal/run-tunnel.sh');
const TUNNEL_PLIST = path.join(AGENTS, TUNNEL_LABEL + '.plist');

const RECOVERY_FILE=path.join(os.homedir(),'Library','Application Support','McpGo','tunnel-recovery-state.json');
const RECOVERY_URL_FILES={
  terminal:path.join(os.homedir(),'Library','Application Support','McpGo','terminal','tunnel-health.url'),
  playwright:path.join(os.homedir(),'Library','Application Support','McpGo','playwright','tunnel-health.url')
};
const RECOVERY_LABELS={terminal:TUNNEL_LABEL,playwright:'com.mcphub.playwright.tunnel'};
function agentOwned(label){
  const plist=path.join(AGENTS,label+'.plist');
  try {
    const owner=execFileSync('/usr/libexec/PlistBuddy',
      ['-c','Print :EnvironmentVariables:MCPGO_INSTALL_ROOT',plist],
      {encoding:'utf8',timeout:3500,stdio:['ignore','pipe','ignore']}).trim();
    return owner===ROOT;
  }catch{return false}
}
function exclusiveAgent(label){
  if(!agentOwned(label))return false;
  try{
    const plist=path.join(AGENTS,label+'.plist');
    const read=key=>execFileSync('/usr/libexec/PlistBuddy',['-c','Print :'+key,plist],
      {encoding:'utf8',timeout:3500,stdio:['ignore','pipe','ignore']}).trim();
    if(read('KeepAlive')!=='false'||read('RunAtLoad')!=='false'||read('EnvironmentVariables:MCPGO_RECOVERY_MODE')!=='active')return false;
    const j=job(label);
    // A changed plist is not proof of a changed loaded LaunchAgent. Only
    // agents bootstrapped with the active marker can be managed by this owner.
    return j.loaded===false||(j.loaded===true&&j.ownerConfirmed===true&&j.recoveryMode==='active');
  }catch{return false}
}
const recoveryOptions={
  file:RECOVERY_FILE,
  canAct:(channel,manual)=>!channelBusy(channel)||manual===true,
  probe:async target=>{
    const label=RECOVERY_LABELS[target],j=job(label);
    if(!exclusiveAgent(label))return {health:'unmonitored',reason:'RECOVERY_OWNER_NOT_EXCLUSIVE'};
    const channel=target==='terminal'?'terminal':'browser',key=channelKey(channel);
    const evidence=await refreshHealth(channel);
    if(!evidence||channelKey(channel)!==key)return {health:'offline',reason:'PROCESS_GENERATION_CHANGED'};
    if(!evidence.mcp||(channel==='browser'&&(!evidence.backend||!evidence.proxy)))
      return {health:'offline',reason:'LOCAL_MCP_BACKEND_UNAVAILABLE',pid:j.pid};
    return {...evidence.tunnelProbe,pid:j.pid,key};
  },
  restart:async(target,observed,allowed=()=>true)=>{
    if(channelBusy(target)&&!observed?.manual)return false;
    const label=RECOVERY_LABELS[target],j=job(label);
    if(!agentOwned(label)||!exclusiveAgent(label))return false;
    if(observed && Object.hasOwn(observed,'pid') && j.pid!==observed.pid)return false;
    if(!(await alive(target==='playwright'?ports.proxy:12848)))return false;
    const channel=target==='terminal'?'terminal':'browser',localPid=job(groups.terminal[0]).pid;
    const owns=()=>allowed()&&(!channelBusy(target)||observed?.manual)&&channelKey(channel)===observed.key&&job(label).pid===j.pid&&agentOwned(label)&&exclusiveAgent(label);
    if(j.running){
      if(channel==='terminal'){if(!await terminalDrain.drainTerminal({read:()=>connectionHealth.readTelemetry('http://127.0.0.1:12848/health'),canAct:()=>owns()&&localPid!=null&&job(groups.terminal[0]).pid===localPid}))return false;}
      else {const telemetry=await connectionHealth.readTelemetry('http://127.0.0.1:8940/healthz');if(!telemetry?.browserQueue||telemetry.browserQueue.active||telemetry.browserQueue.waiting>0||telemetry.browserQueue.quarantined)return false;}
    }
    if((channelBusy(target)&&!observed?.manual)||!allowed()||channelKey(target==='terminal'?'terminal':'browser')!==observed.key||job(label).pid!==j.pid||!agentOwned(label)||(!exclusiveAgent(label)))return false;
    // Never restart terminal/server, job_worker, Chrome or MCP proxy here.
    if(j.loaded===false){
      if(!allowed()||job(label).loaded!==false)return false;
      call(['bootstrap',DOMAIN,path.join(AGENTS,label+'.plist')]);
      if(!allowed()||!exclusiveAgent(label)||job(label).running)return true;
    }
    call(['kickstart',...(j.running?['-k']:[]),DOMAIN+'/'+label]);
    return true;
  }
};
const recovery=new TunnelRecovery({...recoveryOptions,
  observe:(channel,state)=>console.info('Tunnel recovery',channel,state.status,state.lastProblem,state.attempts)});
function setRecoveryDesired(channel,desired){recovery.setDesired(channel,desired);}

function plistEdit(args) {
  execFileSync('/usr/libexec/PlistBuddy', ['-c', args, TUNNEL_PLIST], {stdio:'pipe', timeout:5000});
}
function plistRead(key) {
  try {return execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :' + key, TUNNEL_PLIST], {encoding:'utf8',timeout:5000}).trim();}
  catch {return null;}
}
function ensureTerminalTunnel() {
  if(!agentOwned(TUNNEL_LABEL))throw Error('Не подтверждён владелец Terminal LaunchAgent');
  fs.mkdirSync(TUNNEL_DIR, {recursive:true,mode:0o700});
  const source=fs.existsSync(TUNNEL_SOURCE) ? TUNNEL_SOURCE : TUNNEL_SCRIPT;
  if(!fs.existsSync(source)) throw Error('Не найден run-tunnel.sh — переустановите терминальный компонент');
  if(source !== TUNNEL_SCRIPT) {
    const content=fs.readFileSync(source);
    if(!fs.existsSync(TUNNEL_SCRIPT) || !fs.readFileSync(TUNNEL_SCRIPT).equals(content)) {
      const temp=TUNNEL_SCRIPT + '.tmp-' + process.pid;
      try {fs.writeFileSync(temp,content,{mode:0o700,flag:'wx'});fs.renameSync(temp,TUNNEL_SCRIPT);}
      finally {try {fs.unlinkSync(temp);}catch {}}
    }
  }
  fs.chmodSync(TUNNEL_SCRIPT,0o700);
  if(!fs.existsSync(TUNNEL_PLIST)) {
    const template=path.join(ROOT,'launchagents',TUNNEL_LABEL+'.plist');
    if(!fs.existsSync(template)) throw Error('Не найден шаблон LaunchAgent терминального туннеля');
    throw Error('LaunchAgent не установлен — завершите штатную настройку McpGo');
  }
  let changed=false;
  if((plistRead('ProgramArguments:0')!==TUNNEL_SCRIPT||plistRead('WorkingDirectory')!==null)&&job(TUNNEL_LABEL).loaded!==false)throw Error('Требуется явное переподключение старого Terminal LaunchAgent');
  if(plistRead('ProgramArguments:0')!==TUNNEL_SCRIPT) {
    // ProgramArguments contains only index 0; use it rather than creating index 1.
    plistEdit('Set :ProgramArguments:0 ' + TUNNEL_SCRIPT);
    changed=true;
  }
  if(plistRead('WorkingDirectory')!==null) {plistEdit('Delete :WorkingDirectory');changed=true;}
  if(changed) {
    execFileSync('/usr/bin/plutil',['-lint',TUNNEL_PLIST],{stdio:'pipe',timeout:5000});
    // load() registers the now-unloaded agent after ownership migration.
  }
  return changed;
}

// Terminal and Playwright have independent mutation locks. Read-only
// verification uses its own slot; it cannot freeze the process controls.
const operations=new Set();
const operationGroup=group=>group==='terminal-tunnel'?'terminal':group;
const channelBusy=group=>operations.has(operationGroup(group));
function call(args) {
  return execFileSync('/bin/launchctl', args, {encoding:'utf8', timeout: 7000, stdio:['ignore','pipe','pipe']});
}
function job(label) {return launchdJob(call,label,DOMAIN,ROOT);}

function alive(port) {
  return new Promise(resolve => {
    const s = net.connect({host:'127.0.0.1',port});
    s.setTimeout(450);
    s.once('connect',()=>{s.destroy(); resolve(true);});
    s.once('error',()=>{s.destroy(); resolve(false);});
    s.once('timeout',()=>{s.destroy(); resolve(false);});
  });
}
async function waitPort(port, ms=16000) {
  const until=Date.now()+ms;
  do {if (await alive(port)) return true; await new Promise(r=>setTimeout(r,320));} while(Date.now()<until);
  return false;
}
const healthHistory=new connectionHealth.HealthHistory(path.join(os.homedir(),'Library','Application Support','McpGo','connection-health-history.json'));
let browserVerificationFailure=null;
function channelJobs(channel){return groups[channel==='terminal'?'terminal':'playwright'].map(job)}
function jobsKey(services){return services.map(x=>x.loaded===null||(x.loaded===true&&!x.ownerConfirmed)?'unknown':x.running?x.pid:0).join(':')}
function channelKey(channel){return jobsKey(channelJobs(channel))}
function extensionKey(services=channelJobs('browser')){return jobsKey(services.slice(0,2))}
const snapshots=new connectionHealth.HealthSnapshots(channelKey,async channel=>{
  const services=channelJobs(channel);
  const terminal=channel==='terminal';
  const url=terminal?terminalEndpoint():'http://127.0.0.1:8940/mcp';
  const local=services[0].running&&(terminal||services[1].running);
  const [mcp,tunnelProbe,telemetry,backend,proxy]=await Promise.all([
    local&&url?connectionHealth.probeMcp(url,terminal?['terminal_exec']:['browser_tabs','browser_snapshot']):false,
    services.at(-1).running?connectionHealth.boundedProbe(()=>checkHealthFile(RECOVERY_URL_FILES[terminal?'terminal':'playwright'],{polling:()=>pollingEvidence.ownedLogTail(path.join(os.homedir(),'Library','Logs','McpGo',RECOVERY_LABELS[terminal?'terminal':'playwright']+'.err.log'))}),10000,{health:'starting',reason:'POLL_EVIDENCE_UNAVAILABLE'}):services.at(-1).loaded===null?{health:'unmonitored',reason:'LAUNCHD_STATE_UNKNOWN'}:{health:'down',exited:true},
    (terminal?services[0]:services[1]).running?connectionHealth.readTelemetry(terminal?'http://127.0.0.1:12848/health':'http://127.0.0.1:8940/healthz'):null,
    terminal?null:services[0].running&&alive(ports.browser),
    terminal?null:services[1].running&&alive(ports.proxy)
  ]);
  return {mcp,tunnel:tunnelProbe.health,tunnelProbe,telemetry,backend,proxy,failedAt:!terminal&&browserVerificationFailure?.key===extensionKey()?browserVerificationFailure.at:null};
});
function channelHealth(channel,services=channelJobs(channel),evidence=snapshots.read(channel,jobsKey(services))){
  const failure=browserVerificationFailure;
  const health=connectionHealth.snapshotHealth(channel,services.every(x=>x.running),evidence,Date.now(),
    channel==='browser'&&failure?.key===extensionKey(services)?failure.at:null);
  if(services.some(x=>x.loaded===null||(x.loaded===true&&!x.ownerConfirmed)))return {...health,state:'unknown',reason:'LAUNCHD_STATE_UNKNOWN'};
  return health;
}
async function refreshHealth(channel){
  const evidence=await snapshots.refresh(channel);
  if(evidence)healthHistory.observe(channel,channelHealth(channel));
  return evidence;
}
function terminalEndpoint(){
  try{
    const file=path.join(os.homedir(),'Library','Application Support','McpGo','terminal','stateless-config.json');
    const route=JSON.parse(fs.readFileSync(file,'utf8')).mcpPath;
    return /^exec\/[a-f0-9]{64}$/.test(route)?'http://127.0.0.1:12848/'+route:null;
  }catch{return null}
}
function channelConfiguration(){
  const keyDir=path.join(os.homedir(),'Library','Application Support','McpGo','playwright');
  const hasFile=file=>{try{const st=fs.lstatSync(file);return st.isFile()&&!st.isSymbolicLink()&&st.size>0}catch{return false}};
  const hasKey=service=>{try{execFileSync('/usr/bin/security',['find-generic-password','-a',os.userInfo().username,'-s',service],{stdio:'ignore',timeout:2500});return true}catch{return false}};
  return {terminal:hasFile(path.join(os.homedir(),'.config','tunnel-client','chat-terminal-hub.yaml'))&&hasKey('com.chat-terminal-hub.openai.tunnel'),
    playwright:hasFile(path.join(keyDir,'tunnel.id'))&&(hasFile(path.join(keyDir,'tunnel.key'))||hasKey('com.mcphub.playwright.openai.tunnel'))};
}
function migrateRecoveryIntent(){
  const configured=channelConfiguration();
  for(const [channel,state] of Object.entries(recovery.snapshot())){
    if(!['new','unconfigured'].includes(state.intentSource))continue;
    if(!configured[channel]){
      if(state.intentSource==='new')recovery.setDesired(channel,false,'unconfigured');
      continue;
    }
    const label=RECOVERY_LABELS[channel];
    const current=job(label);
    if(current.loaded===null||(current.loaded===true&&!current.ownerConfirmed))continue;
    recovery.setDesired(channel,current.loaded===true&&agentOwned(label),'migrated');
  }
}
async function status() {
  const terminal=channelJobs('terminal'),browser=channelJobs('browser');
  const evidence=snapshots.read('browser',jobsKey(browser));
  const te=snapshots.read('terminal',jobsKey(terminal)),activity=connectionHealth.fresh(te?.checkedAt,Date.now())?te.telemetry:null;
  const health={terminal:channelHealth('terminal',terminal),browser:channelHealth('browser',browser,evidence)};
  const backend=health.browser.backend===true,proxy=health.browser.proxy===true;
  const browserSession=connectionHealth.fresh(evidence?.checkedAt,Date.now())?evidence.telemetry:null;
  const mcpReady=backend&&proxy&&health.browser.mcp;
  const {terminal:terminalConfigured,playwright:configured}=channelConfiguration();
  return {installationRoot:ROOT,busy:operations.size>0,busyChannels:[...operations],mcpVersions:mcpVersions(ROOT),recovery:recovery.snapshot(),connectionHealth:health,connectionHistory:healthHistory.snapshot(),terminal:{oneshot:terminal[0],tunnel:terminal[1],configured:terminalConfigured},terminalActivity:activity?{active_requests:activity.active_requests,interactive_sessions:activity.interactive_sessions,jobs:activity.jobs,lost_interactive_sessions:activity.lost_interactive_sessions}:null,playwright:{browser:browser[0],proxy:browser[1],tunnel:browser[2],backend,proxyReady:proxy,mcpReady,browserSession,configured,extension:extensionStatus()},updatedAt:new Date().toISOString()};
}
// launchd supervises the dashboard itself. The controller may replace
// only active-marked tunnels; an old loaded agent must first be drained.
function adoptTunnelAgent(label) {
  if(!Object.values(RECOVERY_LABELS).includes(label))return;
  return adoptUnloadedAgent({plist:path.join(AGENTS,label+'.plist'),readJob:()=>job(label),
    owned:()=>agentOwned(label),exclusive:()=>exclusiveAgent(label)});
}
function load(label) {
  if(!agentOwned(label))throw Error('Не подтверждён владелец LaunchAgent');
  if(label===TUNNEL_LABEL) ensureTerminalTunnel();
  const current=job(label);
  if(current.loaded===null||(current.loaded===true&&!current.ownerConfirmed))throw Error('Не удалось подтвердить состояние или владельца launchd');
  if(Object.values(RECOVERY_LABELS).includes(label)&&current.loaded===false)adoptTunnelAgent(label);
  if(current.loaded===false)call(['bootstrap',DOMAIN,`${AGENTS}/${label}.plist`]);
  const after=job(label);
  if(after.loaded!==true||!after.ownerConfirmed)throw Error('Не подтверждена регистрация LaunchAgent');
  if(!after.running)call(['kickstart',`${DOMAIN}/${label}`]);
}
function unload(label) {
  if(!agentOwned(label))throw Error('Не подтверждён владелец LaunchAgent');
  const current=job(label);
  if(current.loaded===null||(current.loaded===true&&!current.ownerConfirmed))throw Error('Не удалось подтвердить состояние или владельца launchd');
  if(current.loaded===true)call(['bootout',`${DOMAIN}/${label}`]);
}
async function waitFor(predicate, timeout=25000) {
  const until=Date.now()+timeout;
  do {if(await predicate()) return true; await new Promise(r=>setTimeout(r,350));} while(Date.now()<until);
  return false;
}
async function action(group,verb) {
  if (!Object.hasOwn(groups,group) || !['start','stop','restart'].includes(verb)) throw Error('Неизвестное действие');
  if(group==='playwright' && verb!=='stop') {
    const extension=extensionStatus();
    if(!extension.configured)throw Error(extension.code+' — откройте McpGo → Настройка → Chrome Extension и восстановите подключение.');
  }
  if (verb==='stop' || verb==='restart') {
    for (const label of [...groups[group]].reverse()) unload(label);
    // launchd bootout is asynchronous: never bootstrap a still-registered label.
    if (!await waitFor(async()=>groups[group].every(label=>job(label).loaded===false),15000))
      throw Error('Службы ещё выгружаются — повторный запуск отменён');
    if(group==='terminal' && !await waitFor(async()=>!(await alive(12848)),15000))
      throw Error('Терминал ещё закрывает порт 12848 — повторный запуск отменён');
    if (group==='playwright') {
      const stopped=await waitFor(async()=>
        groups.playwright.every(label=>job(label).loaded===false) &&
        !(await alive(ports.browser)) && !(await alive(ports.proxy)),25000);
      if (!stopped) throw Error('Playwright не остановился полностью — новый запуск отменён');
    }
  }
  if (verb==='start' || verb==='restart') {
    if(group==='terminal' || group==='terminal-tunnel') ensureTerminalTunnel();
    if(group==='playwright') {
      load(groups[group][0]);
      if(!await waitFor(async()=>job(groups[group][0]).running && await alive(ports.browser),35000))
        throw Error('Playwright не открыл порт 8931 — проверьте ~/Library/Logs/McpGo/com.mcphub.playwright.browser.err.log');
      load(groups[group][1]);
      if(!await waitFor(async()=>job(groups[group][1]).running && await alive(ports.proxy),15000))
        throw Error('MCP proxy не открыл порт 8940 — проверьте logs/playwright/proxy.err.log');
      // Wait for a working MCP initialize before starting the outbound tunnel.
      let mcpInitialized=false;
      for(let retry=0;retry<10;retry++) {
        try {
          await execAsync(process.execPath,[`${ROOT}/playwright/probe.mjs`],{
            env:{...process.env,PLAYWRIGHT_MCP_URL:'http://127.0.0.1:8940/mcp',PLAYWRIGHT_MCP_REJECT_UNSAFE:'1'},
            timeout:12000,maxBuffer:65536});
          mcpInitialized=true;break;
        } catch {await new Promise(r=>setTimeout(r,900));}
      }
      if(!mcpInitialized) throw Error('Браузер открыл порт, но MCP не готов — запуск туннеля отменён');
      load(groups[group][2]);
      if(!await waitFor(async()=>job(groups[group][2]).running,12000))
        throw Error('Туннель не запустился — проверьте logs/playwright/tunnel.err.log');
      // Verify an actual MCP handshake, not merely a transient PID or listening socket.
      await new Promise(r=>setTimeout(r,3500));
      const final=await status();
      if (!final.playwright.browser.running || !final.playwright.proxy.running || !final.playwright.tunnel.running || !final.playwright.backend || !final.playwright.proxyReady)
        throw Error('Playwright не прошёл проверку готовности после запуска');
      try {
        await execAsync(process.execPath,[`${ROOT}/playwright/probe.mjs`],{
          env:{...process.env,PLAYWRIGHT_MCP_URL:'http://127.0.0.1:8940/mcp',PLAYWRIGHT_MCP_REJECT_UNSAFE:'1',PLAYWRIGHT_MCP_VERIFY_TABS:'1'},
          timeout:44000,maxBuffer:65536});
      } catch {throw Error('Chrome Extension не подтвердило доступ к вкладкам. Проверьте профиль Chrome и токен в настройках McpGo.');}
    } else {
      if(group==='terminal') {
        load(groups.terminal[0]);
        if(!await waitFor(async()=>job(groups.terminal[0]).running && await alive(12848),16000))
          throw Error('Terminal MCP не открыл порт 12848 — проверьте журнал oneshot');
        load(groups.terminal[1]);
      } else for(const label of groups[group]) load(label);
      if(!await waitFor(async()=>groups[group].every(label=>job(label).running),12000))
        throw Error('Не все службы запустились — проверьте журнал туннеля');
      await new Promise(r=>setTimeout(r,1800));
      if(!groups[group].every(label=>job(label).running))
        throw Error('Служба завершилась сразу после запуска — проверьте журнал туннеля');
    }
  }
}

const json=(res,code,data)=>{res.writeHead(code,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});res.end(JSON.stringify(data));};
const server = http.createServer(async (req,res)=>{
  const host=req.headers.host || '';
  if(host!==`127.0.0.1:${PORT}` && host!==`localhost:${PORT}`){res.writeHead(403);return res.end('forbidden');}
  res.setHeader('x-content-type-options','nosniff');
  res.setHeader('referrer-policy','no-referrer');
  res.setHeader('x-frame-options','DENY');
  res.setHeader('content-security-policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  const url=new URL(req.url,`http://${host}`);
  if(req.method==='GET' && url.pathname==='/api/status') return json(res,200,await status());
  if(req.method==='POST' && url.pathname==='/api/action') {
    const origin=req.headers.origin || '';
    if(!['http://127.0.0.1:8969','http://localhost:8969'].includes(origin) || req.headers['x-mcp-hub']!=='dashboard' || !String(req.headers['content-type']).startsWith('application/json')) return json(res,403,{error:'Недопустимый запрос'});
    // A client disconnect or incomplete body must not acquire a mutation lock.
    let body='',group,verb;
    const bodyDeadline=setTimeout(()=>req.destroy(),5000);
    try {
      for await (const chunk of req) {body+=chunk; if(body.length>2000) throw Error('Слишком длинный запрос');}
      ({group,action:verb}=JSON.parse(body));
    }catch(e){if(!res.destroyed)return json(res,400,{error:'Некорректный запрос'});return;}
    finally{clearTimeout(bodyDeadline);}
    const slot=operationGroup(group);
    if(!['terminal','playwright','system'].includes(slot))return json(res,400,{error:'Неизвестная группа'});
    if(operations.has(slot))return json(res,409,{error:'Действие для этого канала уже выполняется'});
    operations.add(slot);
    try {
      if(group==='system' && verb==='logs') execFileSync('/usr/bin/open',[`${ROOT}/logs`],{timeout:4000});
      else if(group==='system' && verb==='folder') execFileSync('/usr/bin/open',[ROOT],{timeout:4000});
      else if(['terminal','playwright'].includes(group)&&verb==='recover-tunnel'){
        const label=RECOVERY_LABELS[group],j=job(label);
        if(exclusiveAgent(label)){
          if(!await recovery.manual(group))throw Error('Туннель нельзя безопасно переподключить.');
          return json(res,200,{ok:true,status:await status()});
        }
        const channel=group==='terminal'?'terminal':'browser';
        snapshots.invalidate(channel);
        const e=await refreshHealth(channel);
        const local=e?.mcp&&(channel==='terminal'||e.backend===true&&e.proxy===true),tunnel=e?.tunnel,t=e?.telemetry;
        const localPid=job(groups.terminal[0]).pid,key=channelKey(channel);
        const owns=()=>channelKey(channel)===key&&job(label).pid===j.pid&&agentOwned(label);
        const inUse=channel==='terminal'?!(await terminalDrain.drainTerminal({read:()=>connectionHealth.readTelemetry('http://127.0.0.1:12848/health'),canAct:()=>owns()&&localPid!=null&&job(groups.terminal[0]).pid===localPid})):!t?.browserQueue||t.browserQueue.active||t.browserQueue.waiting>0||t.browserQueue.quarantined;
        if(!local||inUse||tunnel==='auth'||tunnel==='throttled'||!j.loaded||!j.ownerConfirmed||!owns())
          throw Error('Туннель нельзя безопасно переподключить. Проверьте авторизацию, MCP и активные задачи.');
        // Explicit drained handoff, preserving the local MCP processes.
        unload(label);
        if(!await waitFor(()=>job(label).loaded===false,15000))throw Error('Старый агент ещё работает');
        adoptTunnelAgent(label);
        load(label);
        snapshots.invalidate(channel);
        setRecoveryDesired(group,true);
      }
      else if(group==='system' && verb==='verify-connection'){
        const browser=channelJobs('browser'),key=extensionKey(browser);
        if(browser[0].running&&browser[1].running&&extensionStatus().configured){
          const ok=await new Promise(resolve=>execFile(process.execPath,[path.join(ROOT,'playwright','probe.mjs')],{
            env:{...process.env,PLAYWRIGHT_MCP_URL:'http://127.0.0.1:8940/mcp',PLAYWRIGHT_MCP_REJECT_UNSAFE:'0',PLAYWRIGHT_MCP_VERIFY_TABS:'1'},
            timeout:45000,maxBuffer:65536},error=>resolve(!error)));
          if(extensionKey()===key){
            browserVerificationFailure=ok?null:{key,at:Date.now()};
            snapshots.invalidate('browser');
          }
        }
        await Promise.all(['terminal','browser'].map(refreshHealth));
      }
      else {
        if((verb==='stop'||verb==='restart') && ['terminal','terminal-tunnel','playwright'].includes(group))
          setRecoveryDesired(group==='playwright'?'playwright':'terminal',false);
        if(verb==='start'&&['terminal','terminal-tunnel','playwright'].includes(group))
          setRecoveryDesired(group==='playwright'?'playwright':'terminal',true);
        if(['terminal','terminal-tunnel','playwright'].includes(group))
          snapshots.invalidate(group==='playwright'?'browser':'terminal');
        await action(group,verb);
        if((verb==='start'||verb==='restart') &&
           ['terminal','terminal-tunnel','playwright'].includes(group))
          setRecoveryDesired(group==='playwright'?'playwright':'terminal',true);
      }
      return json(res,200,{ok:true,status:await status()});
    } catch(e) {return json(res,500,{error:String(e.message||'Ошибка').slice(0,280),status:await status()});}
    finally {operations.delete(slot);}
  }
  if(req.method!=='GET') {res.writeHead(405);return res.end('Method not allowed');}
  const pages={'/':'index.html','/index.html':'index.html','/app.js':'app.js','/connection-presentation.js':'connection-presentation.js','/style.css':'style.css'};
  const name=pages[url.pathname];
  if(!name) {res.writeHead(404);return res.end('Not found');}
  const mime=name.endsWith('.js')?'application/javascript':name.endsWith('.css')?'text/css':'text/html';
  res.writeHead(200,{'content-type':mime+'; charset=utf-8','cache-control':'no-store'});
  fs.createReadStream(path.join(DIR,name)).pipe(res);
});
for(const channel of ['terminal','browser']){
  const tick=()=>{void refreshHealth(channel).catch(()=>{})};
  tick();setInterval(tick,5000).unref();
}
server.listen(PORT,'127.0.0.1',()=>console.log(`McpGo ready: http://127.0.0.1:${PORT}`));
// A loaded legacy agent retains ownership until explicit drained handoff.
migrateRecoveryIntent();recovery.start();
