'use strict';
// Read-only Win32 process inspection before replacing a poller. Never kill an
// unknown process and never emit command lines, IDs or environment values.
const {execFile}=require('node:child_process');
const path=require('node:path');
const SCRIPT=String.raw`
$ErrorActionPreference='Stop'
$session=(Get-Process -Id $PID).SessionId
$name=$env:MCPGO_TUNNEL_IMAGE
$id=$env:MCPGO_TUNNEL_ID
$pattern='(?:^|\s)--control-plane\.tunnel-id(?:\s+|=)(?:"([^"]+)"|([^\s"]+))(?=\s|$)'
$instances=@(Get-CimInstance Win32_Process -Filter ("Name = '"+$name+"'") | Where-Object {$_.SessionId -eq $session})
foreach($item in $instances){
 if([string]::IsNullOrWhiteSpace($item.CommandLine)){Write-Output 'unknown';exit 0}
 $match=[regex]::Match($item.CommandLine,$pattern)
 if(-not $match.Success){Write-Output 'unknown';exit 0}
 $other=if($match.Groups[1].Success){$match.Groups[1].Value}else{$match.Groups[2].Value}
 if($other -eq $id){Write-Output 'present';exit 0}
}
Write-Output 'absent'
`;
function ownerCommand(file,id,env=process.env){
 const image=path.win32.basename(file);
 if(!/^[a-z0-9_.-]+\.exe$/i.test(image)||!/^tunnel_[a-z0-9_]{3,128}$/.test(id))throw Error('INVALID_TUNNEL_OWNER_QUERY');
 const systemRoot=env.SystemRoot||env.WINDIR;
 if(!systemRoot||!path.win32.isAbsolute(systemRoot))throw Error('WINDOWS_SYSTEM_ROOT_UNAVAILABLE');
 return {file:path.win32.join(systemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
  args:['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(SCRIPT,'utf16le').toString('base64')],
  options:{windowsHide:true,timeout:8000,maxBuffer:4096,env:{...env,MCPGO_TUNNEL_IMAGE:image,MCPGO_TUNNEL_ID:id}}};
}
function confirmTunnelAbsent({file,id,run=execFile,env=process.env}){
 const spec=ownerCommand(file,id,env);
 return new Promise((resolve,reject)=>run(spec.file,spec.args,spec.options,(error,stdout)=>{
  const result=String(stdout||'').trim();
  if(error||result!=='absent')return reject(Error(result==='present'?'TUNNEL_OWNER_ALREADY_RUNNING':'TUNNEL_OWNER_UNKNOWN'));
  resolve(true);
 }));
}
module.exports={ownerCommand,confirmTunnelAbsent};
