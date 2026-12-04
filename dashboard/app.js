'use strict';
const working=new Set();
let last=null;
let receivedAt=null;
const presentation=globalThis.McpGoConnectionPresentation;
const $=id=>document.getElementById(id);
const mark=(id,on,label,warn=false)=>{const el=$(id); el.className='dotline'+(on?' on':warn?' warn':'');el.textContent=label;};
function render(data,received=false){
  if(received){last=data;receivedAt=Date.now();}
  const t=data.terminal,p=data.playwright;
  const rec=data.recovery||{};
  const textFor={CONNECTED:'Туннель готов',DEGRADED:'Подключение не готово',
    RECOVERING:'Восстановление соединения',OFFLINE:'Локальный MCP недоступен',
    AUTH_REQUIRED:'Нужна авторизация',NEEDS_ATTENTION:'Нужна проверка',
    STOPPED_BY_USER:'Процесс запускается вручную',
    UNMONITORED:'Мониторинг после следующего запуска',CHECKING:'Проверка подключения'};
  const tunnelLabel=(target,running)=>!running?'Не запущен':
    textFor[rec[target]?.status]||'Процесс запущен';

  const h=data.connectionHealth||{},now=Date.now();
  const fresh=c=>Number.isFinite(c?.checkedAt)&&c.checkedAt<=now&&now<=(c.expiresAt??c.checkedAt+30000)&&now-receivedAt<=30000;
  const terminal= presentation.project(h.terminal,rec.terminal,t.configured,now,receivedAt);
  const browser= presentation.project(h.browser,rec.playwright,p.configured&&p.extension?.configured!==false,now,receivedAt);
  const terminalOn=terminal.state==='ready',browserOn=browser.state==='ready';
  for(const [group,view] of [['terminal',terminal],['playwright',browser]]){
    const on=view.state==='ready';
    const el=$(group+'-state'); el.textContent=view.label;el.className='state'+(on?' on':['stopped','unconfigured'].includes(view.state)?'':' partial');
    $(group+'-health-detail').textContent=presentation.detail(view);
    const block=document.querySelector('[data-group="'+group+'"]');
    for(const btn of block.querySelectorAll('[data-action]'))btn.disabled=working.has(group)||((Array.isArray(data.busyChannels)?data.busyChannels.includes(group):data.busy)&&now-receivedAt<=30000)||(btn.dataset.action==='recover-tunnel'&&!view.canRecover);
  }
  mark('terminal-oneshot',fresh(h.terminal)&&h.terminal.mcp,fresh(h.terminal)&&h.terminal.mcp?'MCP готов'+(Number.isInteger(data.terminalActivity?.active_requests)?' · PTY: '+data.terminalActivity.interactive_sessions+' · Запросы: '+data.terminalActivity.active_requests+' · Jobs: '+(data.terminalActivity.jobs?.active??'?'):'')+(data.terminalActivity?.lost_interactive_sessions?' · Потеряны PTY: '+data.terminalActivity.lost_interactive_sessions:''):'MCP не подтверждён');
  mark('terminal-tunnel',fresh(h.terminal)&&h.terminal.tunnel==='ready',
    fresh(h.terminal)?(h.terminal.tunnel==='ready'?'Туннель готов':terminal.reason):'Нет актуальной проверки',t.tunnel.running&&rec.terminal?.status==='NEEDS_ATTENTION');
  mark('playwright-browser',fresh(h.browser)&&h.browser.browser==='ready'&&Date.now()-h.browser.lastBrowserAt<=300000,h.browser?.browserReason?.startsWith('BROWSER_RECOVERY_')||h.browser?.browserReason==='BROWSER_QUEUE_QUARANTINED'?browser.reason:h.browser?.browserReason==='BROWSER_QUEUE_BLOCKED'?'Очередь заблокирована':h.browser?.browser==='failed'?'Нет связи с расширением':browserOn?'Подключено':'Не подтверждено',p.browser.running&&!browserOn);
  const chromeState=p.browserSession?.browser || 'unknown';
  const chromeDetail=h.browser?.browserReason?.startsWith('BROWSER_RECOVERY_')||h.browser?.browserReason==='BROWSER_QUEUE_QUARANTINED'?browser.reason:
    h.browser?.browserReason==='BROWSER_QUEUE_BLOCKED'?'Очередь заблокирована':chromeState==='connected'?'Chrome подключён':
    chromeState==='degraded'?'Chrome: требуется восстановление':
    chromeState==='connecting'?'Chrome: подключение':
    chromeState==='recovering'?'Chrome: восстановление':'Chrome ещё не проверен';
  mark('playwright-proxy',fresh(h.browser)&&h.browser.mcp,
    p.proxyReady?(fresh(h.browser)&&h.browser.mcp?'MCP готов · '+chromeDetail:'MCP не подтверждён'):'Не запущен',
    p.proxy.running&&(p.mcpReady!==true||chromeState==='degraded'));
  mark('playwright-tunnel',fresh(h.browser)&&h.browser.tunnel==='ready',
    p.configured?(fresh(h.browser)?(h.browser.tunnel==='ready'?'Туннель готов':browser.reason):'Нет актуальной проверки'):'Не настроен',
    !p.configured||rec.playwright?.status==='NEEDS_ATTENTION');
  $('playwright-hint').textContent=p.extension && !p.extension.configured? 'Chrome Extension: '+p.extension.code+' — восстановите подключение в мастере McpGo.':!p.configured?
    'Для туннеля не хватает сохранённой конфигурации. Подробности в README.':
    rec.playwright?.desired?
    'Автовосстановление туннеля включено. Chrome, активные задачи и действия не перезапускаются.':
    'Нажмите «Запустить», чтобы включить автоматический контроль туннеля после успешного запуска.';
  $('updated').textContent='Статус: '+new Date(data.updatedAt).toLocaleTimeString('ru-RU');
}
let refreshing=false;
async function refresh(){
 if(refreshing)return;refreshing=true;
 try{const response=await fetch('/api/status',{cache:'no-store',signal:AbortSignal.timeout(5000)});if(!response.ok)throw Error('Ошибка связи с панелью');render(await response.json(),true);}
 catch(e){if(last)render(last);else{
  for(const group of ['terminal','playwright']){
   $(group+'-state').textContent='Не подтверждён';
   $(group+'-health-detail').textContent=presentation.detail(presentation.project(null,null,null));
   for(const btn of document.querySelectorAll('[data-group="'+group+'"] [data-action]'))btn.disabled=working.has(group)||btn.dataset.action==='recover-tunnel';
  }
 }flash(e.message,true);}
 finally{refreshing=false}
}
let noticeTimeout;
function flash(msg,error=false){const n=$('notice');n.textContent=msg;n.className='notice'+(error?' error':'');n.hidden=false;clearTimeout(noticeTimeout);noticeTimeout=setTimeout(()=>n.hidden=true,error?9000:3500);}
async function act(group,action){if(working.has(group))return;working.add(group);if(last)render(last);
  try{const response=await fetch('/api/action',{method:'POST',signal:AbortSignal.timeout(300000),headers:{'content-type':'application/json','x-mcp-hub':'dashboard'},body:JSON.stringify({group,action})});const obj=await response.json();if(!response.ok)throw Error(obj.error||'Действие не выполнено');if(obj.status)render(obj.status,true);flash(action==='start'?'Запуск выполнен':action==='stop'?'Остановлено':action==='restart'?'Перезапущено':action==='recover-tunnel'?'Попытка переподключения выполнена':'Открыто');}
  catch(e){flash(e.message,true);}finally{working.delete(group);if(last)render(last);await refresh();}
}
document.querySelectorAll('.service').forEach(el=>el.querySelectorAll('button[data-action]').forEach(btn=>btn.addEventListener('click',()=>act(el.dataset.group,btn.dataset.action))));
$('refresh').addEventListener('click',refresh);$('folder').addEventListener('click',()=>act('system','folder'));$('logs').addEventListener('click',()=>act('system','logs'));
$('verify-connection').onclick=()=>act('system','verify-connection');
refresh();setInterval(()=>{if(last)render(last);},1000);setInterval(refresh,3500);
