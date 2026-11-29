'use strict';
// Adapter helper only: no timers outside this bounded wait, no restart owner.
// PTY and Jobs belong to the local server, not to the tunnel. Never replay.
async function drainTerminal({read,canAct=()=>true,now=Date.now,sleep=ms=>new Promise(r=>setTimeout(r,ms)),limitMs=3000}){
 const deadline=now()+limitMs;
 let instance=null;
 do{
  if(!canAct())return false;
  const t=await read();
  if(!canAct()||!t||!Number.isInteger(t.active_requests)||t.active_requests<0||typeof t.server_instance!=='string')return false;
  if(instance===null)instance=t.server_instance;
  if(instance!==t.server_instance)return false;
  if(t.active_requests===0||now()>=deadline)return true;
  await sleep(Math.min(100,Math.max(0,deadline-now())));
 }while(true);
}
module.exports={drainTerminal};
