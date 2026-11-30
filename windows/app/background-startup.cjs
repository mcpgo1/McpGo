'use strict';
// Delegate logon and bounded supervisor crash recovery to Windows Task
// Scheduler. This is not a second tunnel watchdog. Use the logged-in user
// (interactive token), not SYSTEM: Chrome and DPAPI need that session.
const {execFile}=require('node:child_process');
const path=require('node:path');
const SCRIPT=String.raw`
$ErrorActionPreference = 'Stop'
Import-Module ScheduledTasks -ErrorAction Stop
$identity=[Security.Principal.WindowsIdentity]::GetCurrent()
$name='McpGo-ConnectionAgent-'+$identity.User.Value
$exe=$env:MCPGO_BACKGROUND_EXE
$enabled=$env:MCPGO_BACKGROUND_ENABLED -eq '1'
$existing=@(Get-ScheduledTask -TaskPath '\' | Where-Object { $_.TaskName -eq $name })
if($existing.Count -gt 1){throw 'Ambiguous task'}
if($existing.Count -eq 1){
  $old=$existing[0]
  if($old.Principal.UserId -ne $identity.Name -and $old.Principal.UserId -ne $identity.User.Value){throw 'Foreign task principal'}
  if($old.Actions.Count -ne 1 -or $old.Actions[0].Execute -ne $exe -or $old.Actions[0].Arguments -ne '--background'){throw 'Foreign task action'}
}
if(-not $enabled){
  if($existing.Count -eq 1){Unregister-ScheduledTask -TaskName $name -TaskPath '\' -Confirm:$false}
  Write-Output 'disabled'
  exit 0
}
if(-not [IO.File]::Exists($exe)){throw 'Missing executable'}
if($existing.Count -eq 1 -and $old.State -ne 'Disabled' -and $old.Settings.RestartCount -eq 3 -and $old.Settings.RestartInterval -eq 'PT1M' -and $old.Settings.ExecutionTimeLimit -eq 'PT0S' -and $old.Settings.MultipleInstances -eq 'IgnoreNew'){
  Write-Output 'scheduled'
  exit 0
}
$action=New-ScheduledTaskAction -Execute $exe -Argument '--background' -WorkingDirectory ([IO.Path]::GetDirectoryName($exe))
$trigger=New-ScheduledTaskTrigger -AtLogOn -User $identity.Name
$principal=New-ScheduledTaskPrincipal -UserId $identity.Name -LogonType Interactive -RunLevel Limited
$settings=New-ScheduledTaskSettingsSet -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName $name -TaskPath '\' -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description 'McpGo background connection agent' -Force | Out-Null
Write-Output 'scheduled'
`;
function schedulerCommand(executable,enabled,env=process.env){
 if(!path.win32.isAbsolute(executable)||!executable.toLowerCase().endsWith('.exe')||typeof enabled!=='boolean')throw Error('INVALID_BACKGROUND_STARTUP');
 const systemRoot=env.SystemRoot||env.WINDIR;
 if(!systemRoot||!path.win32.isAbsolute(systemRoot))throw Error('WINDOWS_SYSTEM_ROOT_UNAVAILABLE');
 return {file:path.win32.join(systemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
  args:['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(SCRIPT,'utf16le').toString('base64')],
  options:{windowsHide:true,timeout:15000,maxBuffer:32768,env:{...env,MCPGO_BACKGROUND_EXE:executable,MCPGO_BACKGROUND_ENABLED:enabled?'1':'0'}}};
}
function syncBackgroundStartup({executable,enabled,run=execFile,env=process.env}){
 const spec=schedulerCommand(executable,enabled,env);
 return new Promise((resolve,reject)=>run(spec.file,spec.args,spec.options,(error,stdout)=>{
  if(error)return reject(Error('BACKGROUND_TASK_UNCONFIRMED'));
  const result=String(stdout||'').trim();
  if(result!==(enabled?'scheduled':'disabled'))return reject(Error('BACKGROUND_TASK_UNCONFIRMED'));
  resolve(result);
 }));
}
module.exports={schedulerCommand,syncBackgroundStartup};
