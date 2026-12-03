# PROBE BRANCH ONLY (claude/windows-inapp-probe): watch the staged closure while the installed app prepares Build123d.
# Records, with UTC times: every delete or rename under the dependency store's tmp folder (a concurrent removal leaves
# delete-pending files that refuse opens as access denied), watcher overflows, and every 2 s the Tau, helper, Python
# and PowerShell processes. Names and times only.
param([Parameter(Mandatory)] [string] $Out, [int] $Minutes = 40, [switch] $Treat)
$ErrorActionPreference = 'Continue'
$tmp = Join-Path $env:APPDATA 'Tau Staging\config\dependencies\tmp'
$stamp = { (Get-Date).ToUniversalTime().ToString('o') }
$write = { param($line) Add-Content -LiteralPath $Out -Value "$(& $stamp) $line" }
& $write "watch start; tmp=$tmp; treat=$Treat"
$deadline = (Get-Date).AddMinutes($Minutes)
# Option C, as the host would do it: the moment the app creates its dependency store, write the store root's DACL
# through SetNamedSecurityInfoW, unprotected, keeping only its explicit ACEs. Windows recomputes the inherited ones,
# marks the root and every object under it auto-inherited, and objects created there later inherit that.
$store = Join-Path $env:APPDATA 'Tau Staging\config\dependencies'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.ComponentModel;
public static class StoreAcl {
  [DllImport("advapi32.dll", SetLastError=true, CharSet=CharSet.Unicode)]
  static extern bool ConvertStringSecurityDescriptorToSecurityDescriptorW(string s, uint rev, out IntPtr sd, IntPtr size);
  [DllImport("advapi32.dll", SetLastError=true)]
  static extern bool GetSecurityDescriptorDacl(IntPtr sd, out bool present, out IntPtr dacl, out bool def);
  [DllImport("advapi32.dll", SetLastError=true, CharSet=CharSet.Unicode)]
  static extern uint SetNamedSecurityInfoW(string p, int type, uint info, IntPtr o, IntPtr g, IntPtr dacl, IntPtr sacl);
  public static void AutoInherit(string path, string explicitDacl) {
    IntPtr sd; if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(explicitDacl, 1, out sd, IntPtr.Zero)) throw new Win32Exception();
    bool present, def; IntPtr dacl; GetSecurityDescriptorDacl(sd, out present, out dacl, out def);
    uint r = SetNamedSecurityInfoW(path, 1, 4 | 0x20000000 /* DACL | UNPROTECTED_DACL */, IntPtr.Zero, IntPtr.Zero, dacl, IntPtr.Zero);
    if (r != 0) throw new Win32Exception((int)r);
  }
}
'@
if ($Treat) {
  while (-not (Test-Path -LiteralPath $store) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 50 }
  $before = (Get-Acl -LiteralPath $store).Sddl
  $explicit = (@([regex]::Matches(($before -replace '^.*?D:[A-Z]*', '' -replace 'S:.*$', ''), '\([^)]*\)') | ForEach-Object { $_.Value } | Where-Object { $_ -notmatch '^\([AD]L?;[A-Z]*ID' })) -join ''
  [StoreAcl]::AutoInherit($store, "D:$explicit")
  & $write "TREAT store $store before $before"
  & $write "TREAT store after $((Get-Acl -LiteralPath $store).Sddl)"
} else {
  while (-not (Test-Path -LiteralPath $store) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 50 }
  & $write "CONTROL store $((Get-Acl -LiteralPath $store).Sddl)"
}
while (-not (Test-Path -LiteralPath $tmp) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 200 }
& $write "tmp exists=$(Test-Path -LiteralPath $tmp)"
& $write "STORE at first staging $((Get-Acl -LiteralPath $store).Sddl)"
# Every file and folder of a closure: whether the person can open it shared for read, write and delete (a holder that
# does not share read fails that), and any descriptor that is protected, not auto-inherited or carries an ACE that was
# not inherited. At most 40 findings per scan.
$scans = 0
$scan = {
  param($root, $why)
  $started = Get-Date
  $found = 0; $count = 0; $protected = 0
  foreach ($item in @(Get-ChildItem -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue)) {
    $count++
    $path = $item.FullName
    if (-not $item.PSIsContainer) {
      try { $s = [System.IO.File]::Open($path, 'Open', 'Read', [System.IO.FileShare]'ReadWrite, Delete'); $s.Dispose() }
      catch { if ($found -lt 40) { & $write "SCAN open $path : $($_.Exception.InnerException.Message ?? $_.Exception.Message)" }; $found++ }
    }
    try {
      $sddl = (Get-Acl -LiteralPath $path -ErrorAction Stop).Sddl
      $dacl = ($sddl -replace '^.*?D:', '' -replace 'S:.*$', '')
      $flags = ($dacl -replace '\(.*$', '')
      $explicit = @([regex]::Matches($dacl, '\(([AD]);([A-Z]*);') | Where-Object { $_.Groups[2].Value -notmatch 'ID' })
      if ($flags -match 'P') { $protected++ }
      if ($flags -match 'P' -or $flags -notmatch 'AI' -or $explicit.Count -gt 0) {
        if ($path -ne $root -and $found -lt 40) { & $write "SCAN acl $path : $sddl" }
        if ($path -ne $root) { $found++ }
      }
    } catch { if ($found -lt 40) { & $write "SCAN acl $path : $($_.Exception.Message)" }; $found++ }
  }
  & $write "SCAN done $root ($why): $count objects, $protected protected, $found findings in $([int]((Get-Date) - $started).TotalSeconds) s"
}
$watcher = [System.IO.FileSystemWatcher]::new($tmp)
$watcher.IncludeSubdirectories = $true
$watcher.InternalBufferSize = 65536
$watcher.NotifyFilter = [System.IO.NotifyFilters]'FileName, DirectoryName'
$deleted = 0
Register-ObjectEvent $watcher Deleted -SourceIdentifier del | Out-Null
Register-ObjectEvent $watcher Renamed -SourceIdentifier ren | Out-Null
Register-ObjectEvent $watcher Error -SourceIdentifier err | Out-Null
$watcher.EnableRaisingEvents = $true
# Every process start and stop on the host that is Tau's, the helper's, Python, PowerShell or the UAC consent UI, with
# its parent and (when it is still alive to be read) its command line: a short-lived helper call is caught here even
# when it starts and ends between two process samples.
Register-CimIndicationEvent -ClassName Win32_ProcessStartTrace -SourceIdentifier pstart | Out-Null
Register-CimIndicationEvent -ClassName Win32_ProcessStopTrace -SourceIdentifier pstop | Out-Null
$traced = '^(tau|Tau|consent|python|powershell|pwsh)'
$next = Get-Date
$sample = Get-Date
$seen = @{}
$labels = @{}
$nextLabel = Get-Date
$lastLive = ''
$published = Join-Path (Split-Path $tmp) 'c'
$scanned = @{}
$firstSeen = @{}
while ((Get-Date) -lt $deadline) {
  foreach ($event in @(Get-Event -ErrorAction SilentlyContinue)) {
    switch ($event.SourceIdentifier) {
      'del' {
        $deleted++
        $gone = $event.SourceEventArgs.FullPath
        if ($deleted -le 400 -or ($deleted % 1000) -eq 0) { & $write "DELETED #$deleted $gone" }
        # Post-seal scans no longer start here: see the published-closure poll below.
      }
      'pstart' {
        $e = $event.SourceEventArgs.NewEvent
        if ($e.ProcessName -match $traced -and $e.ProcessName -notmatch '^pwsh') {
          $line = try { (Get-CimInstance Win32_Process -Filter "ProcessId=$($e.ProcessID)" -ErrorAction Stop).CommandLine } catch { '' }
          if ($line.Length -gt 400) { $line = $line.Substring(0, 400) + '…' }
          & $write "START $($e.ProcessName)#$($e.ProcessID)<-$($e.ParentProcessID) $line"
        }
      }
      'pstop' {
        $e = $event.SourceEventArgs.NewEvent
        if ($e.ProcessName -match $traced -and $e.ProcessName -notmatch '^pwsh') { & $write "STOP $($e.ProcessName)#$($e.ProcessID) exit=$($e.ExitStatus)" }
      }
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
    # Staging descriptors are no longer sampled: every probe read stays out of the live staging folder.
    foreach ($root in @(if ($false) { Get-ChildItem -LiteralPath $tmp -Directory -ErrorAction SilentlyContinue | ForEach-Object { Join-Path $_.FullName '0' } })) {
      foreach ($relative in @('', 'python', 'python\Lib', 'python\Lib\encodings', 'python\Lib\encodings\__init__.py', 'python\Lib\encodings\aliases.py', 'python\Lib\site-packages', 'python\Lib\site-packages\OCP', 'python\Lib\site-packages\PIL', 'python\Lib\site-packages\psutil', 'python\Lib\site-packages\jedi', 'python\Lib\site-packages\jedi\__init__.py', 'python\Lib\site-packages\numpy', 'python\Lib\site-packages\fontTools', 'python\Lib\site-packages\pygments', 'python\Lib\site-packages\pyparsing', 'python\Lib\site-packages\requests', 'python\Lib\site-packages\stack_data', 'python\Lib\site-packages\requests\__init__.py', 'python\DLLs', 'python\Lib\asyncio', 'python\Lib\collections', 'python\Lib\ctypes', 'python\Lib\concurrent', 'python\Lib\json', 'python\Lib\importlib')) {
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
  # Each closure the app publishes (a sealed `c\<key>` with its receipt, renamed out of tmp): scan it once, a few
  # seconds after it appears. The scan never reads the live staging folder, whose removal a scan's open handles can
  # make fail (2088 probe run 47018853890 job 1).
  foreach ($closure in @(Get-ChildItem -LiteralPath $published -Directory -ErrorAction SilentlyContinue)) {
    if ($scanned.ContainsKey($closure.FullName)) { continue }
    if (-not (Test-Path -LiteralPath (Join-Path $closure.FullName 'receipt.json'))) { continue }
    if (-not $firstSeen.ContainsKey($closure.FullName)) { $firstSeen[$closure.FullName] = Get-Date; & $write "PUBLISHED $($closure.FullName)"; continue }
    if (((Get-Date) - $firstSeen[$closure.FullName]).TotalSeconds -lt 5) { continue }
    $scanned[$closure.FullName] = $true
    & $scan $closure.FullName 'published closure'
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
