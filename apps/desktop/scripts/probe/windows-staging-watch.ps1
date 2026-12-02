# PROBE BRANCH ONLY (claude/windows-inapp-probe): watch the staged closure while the installed app prepares Build123d.
# Records, with UTC times: every delete or rename under the dependency store's tmp folder (a concurrent removal leaves
# delete-pending files that refuse opens as access denied), watcher overflows, and every 2 s the Tau, helper, Python
# and PowerShell processes. Names and times only.
param([Parameter(Mandatory)] [string] $Out, [int] $Minutes = 40)
$ErrorActionPreference = 'Continue'
$tmp = Join-Path $env:APPDATA 'Tau Staging\config\dependencies\tmp'
$stamp = { (Get-Date).ToUniversalTime().ToString('o') }
$write = { param($line) Add-Content -LiteralPath $Out -Value "$(& $stamp) $line" }
& $write "watch start; tmp=$tmp"
$deadline = (Get-Date).AddMinutes($Minutes)
while (-not (Test-Path -LiteralPath $tmp) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 200 }
& $write "tmp exists=$(Test-Path -LiteralPath $tmp)"
$watcher = [System.IO.FileSystemWatcher]::new($tmp)
$watcher.IncludeSubdirectories = $true
$watcher.InternalBufferSize = 65536
$watcher.NotifyFilter = [System.IO.NotifyFilters]'FileName, DirectoryName'
$deleted = 0
Register-ObjectEvent $watcher Deleted -SourceIdentifier del | Out-Null
Register-ObjectEvent $watcher Renamed -SourceIdentifier ren | Out-Null
Register-ObjectEvent $watcher Error -SourceIdentifier err | Out-Null
$watcher.EnableRaisingEvents = $true
$next = Get-Date
while ((Get-Date) -lt $deadline) {
  foreach ($event in @(Get-Event -ErrorAction SilentlyContinue)) {
    switch ($event.SourceIdentifier) {
      'del' { $deleted++; if ($deleted -le 400 -or ($deleted % 1000) -eq 0) { & $write "DELETED #$deleted $($event.SourceEventArgs.FullPath)" } }
      'ren' { & $write "RENAMED $($event.SourceEventArgs.OldFullPath) -> $($event.SourceEventArgs.FullPath)" }
      'err' { & $write "WATCHER ERROR $($event.SourceEventArgs.GetException().Message)" }
    }
    Remove-Event -EventIdentifier $event.EventIdentifier
  }
  if ((Get-Date) -ge $next) {
    $procs = @(Get-CimInstance Win32_Process -Filter "Name LIKE 'Tau%' OR Name LIKE 'tau%' OR Name LIKE 'python%' OR Name LIKE 'powershell%'" -ErrorAction SilentlyContinue |
      ForEach-Object { "$($_.Name)#$($_.ProcessId)<-$($_.ParentProcessId)" })
    & $write "PROCS $($procs -join ' ')"
    $next = (Get-Date).AddSeconds(2)
  }
  Start-Sleep -Milliseconds 100
}
& $write "watch end; deleted=$deleted"
