'use strict';
// Pure presentation contract. Mirrored byte-for-byte in the packaged Electron
// renderer (no Node integration); fixtures verify the Swift implementation.
(function(root){
 const reasons={
  SERVICE_STOPPED:'Служба остановлена',HEALTH_STALE:'Данные устарели',
  LOCAL_MCP_UNAVAILABLE:'Локальный MCP не отвечает',LOCAL_MCP_BACKEND_UNAVAILABLE:'Backend или прокси Playwright не отвечает',
  BROWSER_QUEUE_QUARANTINED:'Ожидание подтверждения завершения операции Playwright',
  BROWSER_RECOVERY_PENDING:'Автоматическое восстановление Playwright',
  BROWSER_RECOVERY_AWAITING_COMPLETION:'Ожидание подтверждения завершения предыдущей операции',
  BROWSER_RECOVERY_EVIDENCE_INVALID:'Не удалось проверить журнал выполнения Playwright',
  BROWSER_QUEUE_BLOCKED:'Очередь Playwright заблокирована',BROWSER_QUEUE_UNCONFIRMED:'Нет данных очереди Playwright',TUNNEL_AUTH:'Требуется авторизация туннеля',TUNNEL_AUTH_REQUIRED:'Требуется авторизация туннеля',TUNNEL_REGION_RESTRICTED:'Провайдер ограничил подключение по региону',
  TUNNEL_OWNER_ALREADY_RUNNING:'Обнаружен другой экземпляр туннеля; запуск заблокирован',TUNNEL_OWNER_UNKNOWN:'Не удалось подтвердить отсутствие старого туннеля',
  LAUNCHD_STATE_UNKNOWN:'Не удалось проверить состояние launchd',RECOVERY_OWNER_NOT_EXCLUSIVE:'Для автовосстановления требуется безопасное переподключение старого агента',RETRY_BUDGET_EXHAUSTED:'Пауза после повторных отказов',
  POLL_NETWORK_ERROR:'Сетевая ошибка при связи с OpenAI',POLL_TIMEOUT:'OpenAI не ответил вовремя',POLL_PROVIDER_ERROR:'Временная ошибка сервера OpenAI',POLL_BACKPRESSURE:'Polling приостановлен: очередь занята',POLL_STOPPED:'Polling остановлен',POLL_RETRYING:'Провайдер повторяет подключение',POLL_NOT_CONFIRMED:'Нет свежего успешного polling',POLL_EVIDENCE_UNAVAILABLE:'Нет данных о polling',TUNNEL_DOWN:'Туннель не отвечает',TUNNEL_STARTING:'Туннель не готов',TUNNEL_THROTTLED:'Ограничение запросов',
  TUNNEL_UNMONITORED:'Туннель не проверяется',TUNNEL_UNKNOWN:'Туннель не проверяется',
  BROWSER_CONNECTION_FAILED:'Нет связи с Chrome Extension',BROWSER_NOT_RECENTLY_VERIFIED:'Доступ к вкладкам давно не проверялся',
  BROWSER_TELEMETRY_UNAVAILABLE:'Нет телеметрии браузера',NOT_CONFIGURED:'Канал ещё не настроен',
  STOPPED_BY_USER:'Остановлено пользователем',NO_SNAPSHOT:'Нет актуальной проверки',RECOVERING:'Восстановление соединения'
 };
 const labels={ready:'Подключено',stopped:'Остановлено',unconfigured:'Не настроено',stale:'Данные устарели',
  auth:'Авторизация',degraded:'Нарушена связь',unknown:'Не подтверждён',recovering:'Восстановление'};
 function project(c,rec,configured,now=Date.now(),receivedAt=null){
  const checked=c?.checkedAt, expires=c?.expiresAt;
  const finite=Number.isFinite;
  const panelExpired=finite(receivedAt)&&(now<receivedAt||now-receivedAt>30000);
  const fresh=finite(checked)&&checked<=now&&now<=(finite(expires)?expires:checked+30000);
  let state=c?.state||'unknown',reason=c?.reason||null;
  if(panelExpired){state='stale';reason='HEALTH_STALE'}
  else if(configured===false){state='unconfigured';reason='NOT_CONFIGURED'}
  else if(rec?.desired===false&&rec.status==='STOPPED_BY_USER'&&configured===true&&!['new','unconfigured'].includes(rec.intentSource)){state='stopped';reason=rec.intentSource==='migrated'?'SERVICE_STOPPED':'STOPPED_BY_USER'}
  else if(finite(checked)&&!fresh){state='stale';reason='HEALTH_STALE'}
  else if(!fresh){state='unknown';reason='NO_SNAPSHOT'}
  else if(state==='ready'&&c.browser!=null&&(!finite(c.lastBrowserAt)||c.lastBrowserAt>now||now-c.lastBrowserAt>300000)){
   state='unknown';reason='BROWSER_NOT_RECENTLY_VERIFIED';
  }else if(state!=='ready'&&rec?.desired===true&&rec.status==='RECOVERING'&&state!=='auth'){
   state='recovering';reason=reason||'RECOVERING';
  }
  if(!Object.hasOwn(labels,state))state='unknown';
  const visible=!['stale','stopped','unconfigured'].includes(state)&&fresh;
  const extra=visible?[...new Set([c?.tunnelReason,c?.browserReason,rec?.lastProblem])].filter(code=>code&&code!==reason&&Object.hasOwn(reasons,code)):[];
  return {state,label:labels[state],reason:(reason?reasons[reason]||reason:state==='ready'?'Локальный MCP и связь с OpenAI подтверждены':'Соединение не подтверждено')+extra.map(code=>' · '+reasons[code]).join(''),
   canRecover:fresh&&!panelExpired&&configured===true&&(rec?.desired!==false||rec?.intentSource==='new')&&c?.mcp===true&&!['auth','throttled'].includes(c.tunnel)&&!c.queue?.blocked&&!c.queue?.quarantined,
   lastSuccessAt:finite(c?.lastSuccessAt)?c.lastSuccessAt:null,
   lastTunnelPollAt:visible&&finite(c?.lastTunnelPollAt)?c.lastTunnelPollAt:null,
   retryInProgress:visible&&c?.pollState==='polling',
   nextRetryAt:!['stale','stopped','unconfigured'].includes(state)?(finite(c?.queue?.nextRecoveryAt)&&c.queue.nextRecoveryAt>=now?c.queue.nextRecoveryAt:finite(c?.nextPollAt)&&c.nextPollAt>=now?c.nextPollAt:rec?.desired===true&&finite(rec.nextRetryAt)?rec.nextRetryAt:null):null};
 }
 function detail(p,format=at=>new Date(at).toLocaleString('ru-RU')){
  return p.reason+' · Последняя успешная проверка: '+(p.lastSuccessAt==null?'—':format(p.lastSuccessAt))+
   (p.lastTunnelPollAt==null?'':' · Последний успешный polling: '+format(p.lastTunnelPollAt))+
   ' · Следующая попытка: '+(p.nextRetryAt==null?(p.retryInProgress?'Запрос уже выполняется':'—'):format(p.nextRetryAt));
 }
 const api={project,detail};
 if(typeof module!=='undefined'&&module.exports)module.exports=api;else root.McpGoConnectionPresentation=api;
})(globalThis);
