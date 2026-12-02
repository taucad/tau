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
$sample = Get-Date
$seen = @{}
$labels = @{}
$nextLabel = Get-Date
$lastLive = ''
while ((Get-Date) -lt $deadline) {
  foreach ($event in @(Get-Event -ErrorAction SilentlyContinue)) {
    switch ($event.SourceIdentifier) {
      'del' { $deleted++; if ($deleted -le 400 -or ($deleted % 1000) -eq 0) { & $write "DELETED #$deleted $($event.SourceEventArgs.FullPath)" } }
      'ren' { & $write "RENAMED $($event.SourceEventArgs.OldFullPath) -> $($event.SourceEventArgs.FullPath)" }
      'err' { & $write "WATCHER ERROR $($event.SourceEventArgs.GetException().Message)" }
    }
    Remove-Event -EventIdentifier $event.EventIdentifier
  }
  # Each second: the descriptors (owner, DACL, label) of the staged closure's interpreter path and the live sandbox
  # launches in the helper ledger, each written only when it changed.
  if ((Get-Date) -ge $sample) {
    $sample = (Get-Date).AddMilliseconds(250)
    $labelled = (Get-Date) -ge $nextLabel
    if ($labelled) { $nextLabel = (Get-Date).AddSeconds(2) }
    foreach ($root in @(Get-ChildItem -LiteralPath $tmp -Directory -ErrorAction SilentlyContinue | ForEach-Object { Join-Path $_.FullName '0' })) {
      foreach ($relative in @('', 'python', 'python\Lib', 'python\Lib\encodings', 'python\Lib\encodings\__init__.py', 'python\Lib\encodings\aliases.py')) {
        $path = if ($relative) { Join-Path $root $relative } else { $root }
        $now = try {
          $acl = Get-Acl -LiteralPath $path -ErrorAction Stop
          $label = if ($labelled) { @(& icacls $path | ForEach-Object { if ($_ -match '(Mandatory Label\\[^:]+:\S+)') { $Matches[1] } }) -join ',' } else { $labels[$path] }
          $labels[$path] = $label
          "$($acl.Sddl) label=$label"
        } catch { "unavailable: $($_.Exception.Message)" }
        if ($seen[$path] -ne $now) { $seen[$path] = $now; & $write "SDDL $path => $now" }
      }
    }
    $ledger = Join-Path $env:LOCALAPPDATA 'Tau\windows-sandbox\live'
    $live = if (Test-Path -LiteralPath $ledger) {
      @(Get-ChildItem -LiteralPath $ledger -Filter '*.journal' -File | ForEach-Object {
        # Shared for delete: the launch deletes its journal at teardown, and a reader without that share fails it.
        $read = { param($file) $stream = [System.IO.File]::Open($file, 'Open', 'Read', [System.IO.FileShare]'ReadWrite, Delete'); try { [System.IO.StreamReader]::new($stream).ReadToEnd() } finally { $stream.Dispose() } }
        $journal = (& $read $_.FullName).Trim()
        $roots = @((& $read $journal) -split "`n" | Where-Object { $_.StartsWith('{"kind":"root"') } | ForEach-Object {
          $r = $_ | ConvertFrom-Json; "$($r.path)[$(if ($r.group) {'deny'} elseif ($r.labeled) {'write'} else {'read'})]" })
        "$($_.BaseName): $($roots -join '; ')"
      }) -join ' || '
    } else { 'no ledger' }
    if ($live -ne $lastLive) { $lastLive = $live; & $write "LIVE $live" }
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
