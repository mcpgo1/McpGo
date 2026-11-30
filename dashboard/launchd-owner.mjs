// Thin adapter for Apple's launchctl/plutil. No process supervision here.
import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
export function launchdJob(call,label,domain,expectedRoot=null){
  try{
    const out=call(['print',domain+'/'+label]);
    const pid=out.match(/(?:^|\n)\s*pid = (\d+)/)?.[1];
    const installed=out.match(/^\s*MCPGO_INSTALL_ROOT\s*=>\s*(.*?)\s*$/m)?.[1];
    return {loaded:true,running:!!pid,pid:pid?Number(pid):null,
      ...(expectedRoot===null?{}:{ownerConfirmed:installed===expectedRoot}),
      recoveryMode:/^\s*MCPGO_RECOVERY_MODE\s*=>\s*active\s*$/m.test(out)?'active':null};
  }catch(e){
    // launchctl 113 means the service does not exist in this domain.
    // Timeout, authorization or a missing domain is not proof of absence.
    const absent=e.status===113&&String(e.stderr||'').includes('Could not find service');
    return {loaded:absent?false:null,running:false,pid:null};
  }
}
export function adoptUnloadedAgent({plist,readJob,owned,exclusive,exec=execFileSync,uid=process.getuid()}){
  if(exclusive())return false;
  if(readJob().loaded!==false||!owned())throw Error('Не подтверждена остановка или владелец LaunchAgent');
  const st=fs.lstatSync(plist);
  if(!st.isFile()||st.isSymbolicLink()||st.uid!==uid)throw Error('Небезопасный LaunchAgent');
  const tmp=plist+'.mcpgo-'+process.pid+'.tmp';
  let created=false;
  try{
    fs.copyFileSync(plist,tmp,fs.constants.COPYFILE_EXCL);created=true;fs.chmodSync(tmp,0o600);
    const edit=(verb,key,type,value)=>exec('/usr/bin/plutil',[verb,key,type,value,tmp],{stdio:'pipe',timeout:5000});
    edit('-replace','KeepAlive','-bool','NO');
    edit('-replace','RunAtLoad','-bool','NO');
    try{edit('-replace','EnvironmentVariables.MCPGO_RECOVERY_MODE','-string','active')}
    catch{edit('-insert','EnvironmentVariables.MCPGO_RECOVERY_MODE','-string','active')}
    exec('/usr/bin/plutil',['-lint',tmp],{stdio:'pipe',timeout:5000});
    const current=fs.lstatSync(plist);
    if(readJob().loaded!==false||!owned()||current.ino!==st.ino||current.mtimeMs!==st.mtimeMs||current.isSymbolicLink())
      throw Error('Владелец агента изменился');
    fs.renameSync(tmp,plist);
    return true;
  }finally{if(created)try{fs.unlinkSync(tmp)}catch{}}
}
