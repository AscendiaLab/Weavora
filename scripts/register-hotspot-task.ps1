param(
  [int]$EveryHours = 1
)
$ErrorActionPreference = "Stop"
$ProjectRoot = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$Node = (Get-Command node).Source
$Arguments = ''"{0}\src\cli.mjs" watch'' -f $ProjectRoot
$Action = New-ScheduledTaskAction -Execute $Node -Argument $Arguments -WorkingDirectory $ProjectRoot
$Trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(2) -RepetitionInterval (New-TimeSpan -Hours $EveryHours) -RepetitionDuration (New-TimeSpan -Days 3650)
$Principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName "Weavora-Tech-Hotspots" -Action $Action -Trigger $Trigger -Principal $Principal -Force
Write-Host "已注册每 $EveryHours 小时执行一次的 Weavora-Tech-Hotspots 任务。"


