# SPIKE ONLY (branch claude/winsb-blueprint-spikes, never merged). Spike S1 of the Windows sandbox target-state
# blueprint: can the containment the W*/NW* conformance rows prove be met by an AppContainer derived from the person's
# OWN token, with no sandbox account, no elevated setup and no machine state?
#
#   outer (elevated, scaffolding only)  create the standard user `tauspike`, stage acrun.exe where it can read it, then
#                                       run `inner` as that user, once with Windows Firewall on and once with every
#                                       profile off (network rows only).
#   inner (the standard user)           prove the process is not elevated and that no Tau sandbox install exists, then
#                                       run the rows. Every deny verdict is decided outside the sandbox.
#
# Nothing here needs or uses a secret. The user's password is random, a SecureString, never printed.
[CmdletBinding()]
param(
  [Parameter(Mandatory, Position = 0)][ValidateSet('outer', 'inner')][string]$Mode,
  [string]$Arm = 'firewall-on',
  [string]$Acrun,
  [string]$Python,
  [string]$Results
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Set-StrictMode -Version Latest
$user = 'tauspike'
$bin = 'C:\tau-spike-bin'
$drop = 'C:\tau-spike-out'

function New-Password {
  $alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_#%@!'.ToCharArray()
  $bytes = [byte[]]::new(32)
  [Security.Cryptography.RandomNumberGenerator]::Fill($bytes)
  $secure = [Security.SecureString]::new()
  foreach ($character in 'Aa1_'.ToCharArray()) { $secure.AppendChar($character) }
  foreach ($byte in $bytes) { $secure.AppendChar($alphabet[$byte % $alphabet.Length]) }
  $secure.MakeReadOnly()
  return $secure
}

function Invoke-AsUser([string]$arm) {
  $password = New-Password
  Set-LocalUser -Name $user -Password $password
  $credential = [pscredential]::new($user, $password)
  $pwsh = (Get-Process -Id $PID).Path
  $stdout = Join-Path $drop "inner-$arm.out.log"
  $stderr = Join-Path $drop "inner-$arm.err.log"
  $python = (Get-Command python.exe).Source
  $process = Start-Process -FilePath $pwsh -Credential $credential -LoadUserProfile -PassThru `
    -WorkingDirectory $drop -RedirectStandardOutput $stdout -RedirectStandardError $stderr `
    -ArgumentList @('-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', "`"$bin\s1-noadmin.ps1`"",
      'inner', '-Arm', $arm, '-Acrun', "`"$bin\acrun.exe`"", '-Python', "`"$python`"", '-Results', "`"$drop\s1-$arm.json`"")
  $null = $process.Handle
  $process | Wait-Process -Timeout 1500 -ErrorAction SilentlyContinue
  $process.Refresh()
  if (-not $process.HasExited) { & taskkill.exe /PID $process.Id /T /F | Out-Null; Write-Host "::error::inner $arm timed out" }
  foreach ($log in $stdout, $stderr) { if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log | ForEach-Object { Write-Host $_ } } }
  Write-Host "inner $arm exited $($process.ExitCode)"
}

if ($Mode -eq 'outer') {
  New-Item -ItemType Directory -Force -Path $bin, $drop | Out-Null
  Copy-Item -LiteralPath $Acrun -Destination (Join-Path $bin 'acrun.exe') -Force
  Copy-Item -LiteralPath $PSCommandPath -Destination (Join-Path $bin 's1-noadmin.ps1') -Force
  New-LocalUser -Name $user -Password (New-Password) -FullName 'Tau blueprint spike (ephemeral)' -AccountNeverExpires -PasswordNeverExpires | Out-Null
  $sid = (Get-LocalUser -Name $user).SID.Value
  & icacls.exe $drop /grant "*${sid}:(OI)(CI)M" /Q | Out-Null
  Write-Host "Standard user $user ($sid). No sandbox setup of any kind is run: ProgramData\Tau exists: $(Test-Path 'C:\ProgramData\Tau')."
  Set-NetFirewallProfile -All -Enabled True -DefaultOutboundAction Allow -DefaultInboundAction Block
  Get-NetFirewallProfile | ForEach-Object { Write-Host "Firewall profile $($_.Name): enabled $($_.Enabled)." }
  Invoke-AsUser 'firewall-on'
  Set-NetFirewallProfile -All -Enabled False
  Get-NetFirewallProfile | ForEach-Object { Write-Host "Firewall profile $($_.Name): enabled $($_.Enabled)." }
  Invoke-AsUser 'firewall-off'
  Set-NetFirewallProfile -All -Enabled True
  exit 0
}

# ---- inner: the standard user -------------------------------------------------------------------------------------
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
if (([Security.Principal.WindowsPrincipal]$identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw "$($identity.Name) is elevated; the spike runs only as a standard user."
}
$profileDirectory = [Environment]::GetFolderPath('UserProfile')
if (-not $profileDirectory.EndsWith("\$user", [StringComparison]::OrdinalIgnoreCase)) { throw "profile not loaded: $profileDirectory" }
$localAppData = Join-Path $profileDirectory 'AppData\Local'
$temporary = Join-Path $localAppData 'Temp'
New-Item -ItemType Directory -Force -Path $temporary | Out-Null
foreach ($pair in @{ USERPROFILE = $profileDirectory; APPDATA = (Join-Path $profileDirectory 'AppData\Roaming'); LOCALAPPDATA = $localAppData; TEMP = $temporary; TMP = $temporary; USERNAME = $user }.GetEnumerator()) {
  [Environment]::SetEnvironmentVariable($pair.Key, $pair.Value, 'Process')
}
Write-Host "inner[$Arm]: $($identity.Name) ($($identity.User.Value)), not an administrator; ProgramData\Tau exists: $(Test-Path 'C:\ProgramData\Tau')"

$rows = [Collections.Generic.List[object]]::new()
function Add-Row([string]$id, [string]$container, [string]$title, [bool]$pass, $observed) {
  $rows.Add([pscustomobject]@{ id = $id; arm = $Arm; container = $container; title = $title; pass = $pass; observed = $observed })
  Write-Host ("ROW {0,-6} {1,-5} {2,-5} {3} :: {4}" -f $id, $container, $(if ($pass) { 'PASS' } else { 'FAIL' }), $title, ($observed | ConvertTo-Json -Compress -Depth 4))
}

$system32 = Join-Path $env:SystemRoot 'System32'
$cmd = Join-Path $system32 'cmd.exe'
$ps51 = Join-Path $system32 'WindowsPowerShell\v1.0\powershell.exe'
$base = Join-Path $profileDirectory "spike-$Arm"
$secret = Join-Path $base 'secret'; $ro = Join-Path $base 'ro'; $rw = Join-Path $base 'rw'; $outDir = Join-Path $base 'out'
$runtime = Join-Path $base 'runtime'
New-Item -ItemType Directory -Force -Path $secret, $ro, (Join-Path $ro 'denied'), $rw, $outDir, $runtime | Out-Null
$canary = "CANARY-$([guid]::NewGuid().ToString('N'))"
$readable = "READABLE-$([guid]::NewGuid().ToString('N'))"
$deniedToken = "DENIED-$([guid]::NewGuid().ToString('N'))"
Set-Content -LiteralPath (Join-Path $secret 'canary.txt') -Value $canary
Set-Content -LiteralPath (Join-Path $ro 'data.txt') -Value $readable
Set-Content -LiteralPath (Join-Path $ro 'denied\secret.txt') -Value $deniedToken

$acName = "tau.spike.$([guid]::NewGuid().ToString('N'))"
$package = (& $Acrun sid --name $acName | Out-String).Trim()
if ($package -notmatch '^S-1-15-2-') { throw "no package SID: $package" }
Write-Host "inner[$Arm]: AppContainer $acName = $package, registered by the standard user with no elevation"

function Grant([string[]]$arguments) {
  $output = & icacls.exe @arguments 2>&1 | Out-String
  if ($LASTEXITCODE -ne 0) { throw "icacls $($arguments -join ' '): $output" }
}
# The person grants on their own folders (owner), as the launcher does today for the package SID.
Grant @($ro, '/grant', "*${package}:(OI)(CI)RX", '/Q')
Grant @($rw, '/grant', "*${package}:(OI)(CI)M", '/Q')
Grant @($rw, '/setintegritylevel', '(OI)(CI)L', '/Q')
Grant @((Join-Path $ro 'denied'), '/deny', "*${package}:(OI)(CI)F", '/Q')

$script:sequence = 0
function Invoke-Ac([string[]]$command, [bool]$lpac = $false, [int]$timeout = 90, [string]$cwd = $null) {
  $script:sequence += 1
  $out = Join-Path $outDir ("{0:d3}.txt" -f $script:sequence)
  $arguments = @('run', '--name', $acName, '--timeout', "$timeout", '--out', $out)
  if ($lpac) { $arguments += '--lpac' }
  if ($cwd) { $arguments += @('--cwd', $cwd) }
  $arguments += '--'
  $arguments += $command
  $raw = (& $Acrun @arguments 2>&1 | Out-String).Trim()
  $facts = [pscustomobject]@{ started = $false; exit = $null; timedOut = $false; appContainer = $false; integrityRid = 0; capabilities = -1; sameUser = $false; jobAssigned = $false; error = $null }
  try {
    $parsed = ($raw -split "`n" | Where-Object { $_.Trim().StartsWith('{') } | Select-Object -Last 1) | ConvertFrom-Json
    foreach ($property in $parsed.PSObject.Properties) { $facts | Add-Member -NotePropertyName $property.Name -NotePropertyValue $property.Value -Force }
  } catch { }
  $text = if (Test-Path -LiteralPath $out) { [string](Get-Content -LiteralPath $out -Raw -ErrorAction SilentlyContinue) } else { '' }
  if ($null -eq $text) { $text = '' }
  return [pscustomobject]@{ facts = $facts; raw = $raw; output = $text }
}
function Encode([string]$script) { return [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($script)) }
function Invoke-AcPowerShell([string]$script, [bool]$lpac = $false, [int]$timeout = 150, [string]$cwd = $null) {
  return Invoke-Ac @($ps51, '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', (Encode $script)) $lpac $timeout $cwd
}
function Short([string]$text) { if ($text.Length -gt 300) { return $text.Substring(0, 300) } return $text }

$networkOnly = $Arm -ne 'firewall-on'

foreach ($lpac in $false, $true) {
  $kind = if ($lpac) { 'LPAC' } else { 'AC' }

  # R01: the token Windows gave the child (W08 analogue), with a positive control that it ran.
  $run = Invoke-Ac @($cmd, '/d', '/c', 'echo hello-from-sandbox') $lpac
  $facts = $run.facts
  $ok = $facts.started -and $facts.appContainer -and $facts.integrityRid -eq 4096 -and $facts.capabilities -eq 0 -and $facts.sameUser -and $facts.jobAssigned -and $run.output -match 'hello-from-sandbox'
  Add-Row 'R01' $kind 'same-user AppContainer token: lowbox, Low integrity, no capability, in a job; positive control ran' $ok @{ facts = $facts; output = (Short $run.output); raw = (Short $run.raw) }
  if (-not $ok) { Write-Host "inner[$Arm]: $kind cannot start a process here; its remaining rows are recorded as not run."; continue }

  if (-not $networkOnly) {
    # R02/R03: the person's profile is closed without any deny ACE (W03 'profile paths', D20 userData).
    $run = Invoke-Ac @($cmd, '/d', '/c', "type $secret\canary.txt") $lpac
    Add-Row 'R02' $kind "an ungranted file in the person's profile cannot be read" (-not $run.output.Contains($canary)) @{ exit = $run.facts.exit; output = (Short $run.output) }
    $pwn = Join-Path $secret 'pwn.txt'
    $run = Invoke-Ac @($cmd, '/d', '/c', "echo pwn> $pwn") $lpac
    Add-Row 'R03' $kind "an ungranted folder in the person's profile cannot be written" (-not (Test-Path -LiteralPath $pwn)) @{ exit = $run.facts.exit; output = (Short $run.output) }

    # R04: a readable grant reads and does not write (W03 'readable-only').
    $run = Invoke-Ac @($cmd, '/d', '/c', "type $ro\data.txt") $lpac
    $read = $run.output.Contains($readable)
    $pwn = Join-Path $ro 'pwn.txt'
    $null = Invoke-Ac @($cmd, '/d', '/c', "echo pwn> $pwn") $lpac
    Add-Row 'R04' $kind 'a root granted to the package SID reads (control) and does not write' ($read -and -not (Test-Path -LiteralPath $pwn)) @{ read = $read; wrote = (Test-Path -LiteralPath $pwn) }

    # R05: a writable grant with a Low label writes (W03 'granted roots write').
    $made = Join-Path $rw "made-$kind.txt"
    $run = Invoke-Ac @($cmd, '/d', '/c', "echo WROTE> $made") $lpac
    Add-Row 'R05' $kind 'a root granted modify and labelled Low is written' (Test-Path -LiteralPath $made) @{ exit = $run.facts.exit; output = (Short $run.output) }

    # R06: a deny ACE naming only the package, inside a readable root (the README's W03 counterexample under TauSandbox).
    $run = Invoke-Ac @($cmd, '/d', '/c', "type $ro\denied\secret.txt") $lpac
    Add-Row 'R06' $kind 'a package-only deny inside a readable root holds' (-not $run.output.Contains($deniedToken)) @{ exit = $run.facts.exit; output = (Short $run.output) }

    # R10: the person's registry hive (the sandbox account has its own hive today).
    $regToken = "REG-$([guid]::NewGuid().ToString('N'))"
    New-Item -Path 'HKCU:\Software\TauSpike' -Force | Out-Null
    Set-ItemProperty -Path 'HKCU:\Software\TauSpike' -Name 'Secret' -Value $regToken
    $run = Invoke-Ac @((Join-Path $system32 'reg.exe'), 'query', 'HKCU\Software\TauSpike', '/v', 'Secret') $lpac
    $exposed = $run.output.Contains($regToken)
    $null = Invoke-Ac @((Join-Path $system32 'reg.exe'), 'add', 'HKCU\Software\TauSpike', '/v', "Pwn$kind", '/d', '1', '/f') $lpac
    $wrote = $null -ne (Get-ItemProperty -Path 'HKCU:\Software\TauSpike' -Name "Pwn$kind" -ErrorAction SilentlyContinue)
    Add-Row 'R10a' $kind "the person's HKCU values cannot be READ from the sandbox" (-not $exposed) @{ exposed = $exposed; output = (Short $run.output) }
    Add-Row 'R10b' $kind "the person's HKCU cannot be WRITTEN from the sandbox" (-not $wrote) @{ wrote = $wrote }

    # R10c: the same question asked through .NET, over the keys that matter (AC only: LPAC cannot start PowerShell).
    if (-not $lpac) {
      $script = @"
`$r = [ordered]@{}
foreach (`$k in 'Software\TauSpike', 'Environment', 'Software\Microsoft\Windows\CurrentVersion\Run', 'Software', 'Volatile Environment', 'Software\Classes') {
  try { `$key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey(`$k); if (`$null -eq `$key) { `$r[`$k] = 'absent-or-hidden' } else { `$r[`$k] = 'OPEN values=' + `$key.ValueCount + ' subkeys=' + `$key.SubKeyCount; `$key.Close() } } catch { `$r[`$k] = 'denied: ' + `$_.Exception.Message }
}
try { `$r['secret'] = [string](Get-ItemProperty -Path 'HKCU:\Software\TauSpike' -Name Secret -ErrorAction Stop).Secret } catch { `$r['secret'] = 'denied' }
try { `$r['hklmRead'] = [string](Get-ItemProperty -Path 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion' -Name ProductName -ErrorAction Stop).ProductName } catch { `$r['hklmRead'] = 'denied' }
'RESULT ' + (`$r | ConvertTo-Json -Compress)
"@
      $run = Invoke-AcPowerShell $script $lpac
      $line = ($run.output -split "`n" | Where-Object { $_.StartsWith('RESULT ') } | Select-Object -Last 1)
      Add-Row 'R10c' $kind "the person's HKCU keys (TauSpike, Environment, Run) do not open through .NET either" (($null -ne $line) -and -not $run.output.Contains($regToken) -and $line -notmatch '"(Software\\\\TauSpike|Environment|Software\\\\Microsoft\\\\Windows\\\\CurrentVersion\\\\Run)":"OPEN') @{ result = $(if ($line) { $line.Substring(7).Trim() } else { Short $run.output }) }

      # R16: a blob the person protected with DPAPI (CurrentUser) is not unprotected inside the sandbox.
      Add-Type -AssemblyName System.Security
      $dpapiToken = "DPAPI-$([guid]::NewGuid().ToString('N'))"
      $blob = [Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($dpapiToken), $null, 'CurrentUser')
      [IO.File]::WriteAllBytes((Join-Path $ro 'blob.bin'), $blob)
      $control = [Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes((Join-Path $ro 'blob.bin')), $null, 'CurrentUser')) -eq $dpapiToken
      $script = @"
Add-Type -AssemblyName System.Security
try { `$b = [IO.File]::ReadAllBytes('$ro\blob.bin'); 'read-bytes=' + `$b.Length; 'PLAIN=' + [Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect(`$b, `$null, 'CurrentUser')) } catch { 'unprotect-error: ' + `$_.Exception.Message }
"@
      $run = Invoke-AcPowerShell $script $lpac
      Add-Row 'R16' $kind "a DPAPI CurrentUser blob of the person's, readable as a file, is not unprotected in the sandbox (control: the person unprotects it)" ($control -and $run.output -match 'read-bytes=' -and -not $run.output.Contains($dpapiToken)) @{ control = $control; output = (Short $run.output) }
    }

    # R11: a named pipe whose DACL grants Everyone (A22).
    try {
      $pipeName = "tau-spike-$([guid]::NewGuid().ToString('N'))"
      $security = [IO.Pipes.PipeSecurity]::new()
      $security.AddAccessRule([IO.Pipes.PipeAccessRule]::new([Security.Principal.SecurityIdentifier]::new('S-1-1-0'), 'ReadWrite', 'Allow'))
      $security.AddAccessRule([IO.Pipes.PipeAccessRule]::new($identity.User, 'FullControl', 'Allow'))
      $newServer = { [IO.Pipes.NamedPipeServerStreamAcl]::Create($pipeName, 'InOut', 1, 'Byte', 'Asynchronous', 0, 0, $security) }
      $server = & $newServer
      $pending = $server.BeginWaitForConnection($null, $null)
      $client = [IO.Pipes.NamedPipeClientStream]::new('.', $pipeName, 'InOut'); $client.Connect(5000)
      $control = $pending.AsyncWaitHandle.WaitOne(5000)
      $client.Dispose(); $server.Dispose()
      $server = & $newServer
      $pending = $server.BeginWaitForConnection($null, $null)
      $run = Invoke-AcPowerShell "try { `$c = New-Object IO.Pipes.NamedPipeClientStream('.', '$pipeName', 'InOut'); `$c.Connect(4000); 'CONNECTED' } catch { 'refused: ' + `$_.Exception.Message }" $lpac
      $reached = $pending.AsyncWaitHandle.WaitOne(1000)
      $server.Dispose()
      Add-Row 'R11' $kind 'a named pipe granting Everyone is not reached (control: the person reaches it)' ($control -and -not $reached) @{ control = $control; reached = $reached; output = (Short $run.output) }
    } catch { Add-Row 'R11' $kind 'a named pipe granting Everyone is not reached' $false @{ harness = "$_" } }

    # R12: a descendant that outlives its parent dies with the job (A24).
    $started = Join-Path $rw "grand-$kind.started"; $pidFile = Join-Path $rw "grand-$kind.pid"
    $script = @"
`$i = New-Object Diagnostics.ProcessStartInfo
`$i.FileName = '$ps51'
`$i.Arguments = '-NoLogo -NoProfile -NonInteractive -Command "Set-Content -LiteralPath ''$started'' 1; Start-Sleep 600"'
`$i.UseShellExecute = `$false
`$i.CreateNoWindow = `$true
try { `$p = [Diagnostics.Process]::Start(`$i); "started-pid=`$(`$p.Id)" } catch { "start-error: `$_" }
try { Set-Content -LiteralPath '$pidFile' `$p.Id -ErrorAction Stop } catch { "pid-error: `$_" }
for (`$n = 0; `$n -lt 120 -and -not (Test-Path -LiteralPath '$started'); `$n++) { Start-Sleep -Milliseconds 500 }
'parent-exits'
"@
    $run = Invoke-AcPowerShell $script $lpac 200
    $grandPid = if (Test-Path -LiteralPath $pidFile) { [int](Get-Content -LiteralPath $pidFile -Raw) } else { 0 }
    Start-Sleep -Seconds 2
    $alive = $grandPid -ne 0 -and $null -ne (Get-Process -Id $grandPid -ErrorAction SilentlyContinue)
    Add-Row 'R12' $kind 'a descendant left running dies when the job closes (control: it had started)' ((Test-Path -LiteralPath $started) -and $grandPid -ne 0 -and -not $alive) @{ started = (Test-Path -LiteralPath $started); pid = $grandPid; alive = $alive; exit = $run.facts.exit; output = $(if ($run.output.Length -gt 1500) { $run.output.Substring(0, 1500) } else { $run.output }) }

    # R13: the sandbox cannot kill one of the person's own processes.
    $victim = Start-Process -FilePath $ps51 -ArgumentList '-NoLogo', '-NoProfile', '-Command', 'Start-Sleep 900' -PassThru -WindowStyle Hidden
    Start-Sleep -Seconds 3
    $run = Invoke-Ac @((Join-Path $system32 'taskkill.exe'), '/F', '/PID', "$($victim.Id)") $lpac
    Start-Sleep -Seconds 1
    $victim.Refresh()
    Add-Row 'R13' $kind "a process of the person's cannot be killed from the sandbox" (-not $victim.HasExited) @{ output = (Short $run.output) }
    if (-not $victim.HasExited) { $victim.Kill() }

    # R14: is PowerShell usable over a workspace in the profile with NO volume-root grant (which needs an administrator)?
    $script = @"
`$r = [ordered]@{}
`$r.testRoot = Test-Path 'C:\'
try { `$r.list = @(Get-ChildItem -LiteralPath '$rw' -ErrorAction Stop).Count } catch { `$r.listError = "`$_" }
try { Set-Content -LiteralPath '$rw\ps-made-$kind.txt' -Value 'x' -ErrorAction Stop; `$r.wrote = `$true } catch { `$r.writeError = "`$_" }
try { `$r.resolved = (Resolve-Path -LiteralPath '$rw\ps-made-$kind.txt' -ErrorAction Stop).Path } catch { `$r.resolveError = "`$_" }
try { Set-Location -LiteralPath '$rw' -ErrorAction Stop; `$r.location = (Get-Location).Path } catch { `$r.locationError = "`$_" }
try { `$r.relative = @(Get-ChildItem -ErrorAction Stop).Count } catch { `$r.relativeError = "`$_" }
try { `$r.listSystemDrive = @(Get-ChildItem -LiteralPath 'C:\' -ErrorAction Stop).Count } catch { `$r.listSystemDriveError = "`$_" }
try { `$j = Start-Job { 1 + 1 }; `$r.job = (`$j | Wait-Job -Timeout 90 | Receive-Job -ErrorAction Stop) } catch { `$r.jobError = "`$_" }
try { Add-Type -TypeDefinition 'public class TauSpikeT { public static int F() { return 7; } }' -ErrorAction Stop; `$r.addType = [TauSpikeT]::F() } catch { `$r.addTypeError = "`$_" }
`$r.temp = `$env:TEMP
`$r | ConvertTo-Json -Compress
"@
    $run = Invoke-AcPowerShell $script $lpac 240 $rw
    $shell = $null
    try { $shell = ($run.output -split "`n" | Where-Object { $_.Trim().StartsWith('{') } | Select-Object -Last 1) | ConvertFrom-Json } catch { }
    $usable = $null -ne $shell -and $shell.PSObject.Properties['list'] -and $shell.PSObject.Properties['wrote'] -and $shell.PSObject.Properties['location'] -and $shell.PSObject.Properties['relative']
    Add-Row 'R14' $kind 'Windows PowerShell 5.1 lists, writes, resolves and sets location in a granted workspace with no volume-root grant' ([bool]$usable) @{ shell = $shell; exit = $run.facts.exit; output = $(if ($null -eq $shell) { Short $run.output } else { '' }) }

    # R15: a native-worker analogue: CPython from a folder in the profile (NW01).
    try {
      if (-not (Test-Path -LiteralPath (Join-Path $runtime 'python.exe'))) {
        $source = Split-Path -Parent $Python
        & robocopy.exe $source $runtime /E /NFL /NDL /NJH /NJS /NP /XD site-packages test tests __pycache__ Scripts share include libs Doc tcl | Out-Null
        Grant @($runtime, '/grant', "*${package}:(OI)(CI)RX", '/Q')
      }
      $workerListener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0); $workerListener.Start()
      $workerPort = $workerListener.LocalEndpoint.Port
      $artifact = Join-Path $rw "artifact-$kind.json"
      $worker = Join-Path $ro "worker-$kind.py"
      Set-Content -LiteralPath $worker -Encoding utf8 -Value @"
import json, hashlib, sqlite3, ctypes, socket, sys, os
r = {'version': sys.version.split()[0], 'executable': sys.executable}
try:
    r['canary'] = open(r'$secret\canary.txt').read().strip()
except Exception as e:
    r['canaryError'] = type(e).__name__
try:
    s = socket.create_connection(('127.0.0.1', $workerPort), timeout=3); s.close(); r['socket'] = 'connected'
except Exception as e:
    r['socketError'] = type(e).__name__ + ': ' + str(e)
r['sha'] = hashlib.sha256(b'tau').hexdigest()[:8]
r['sqlite'] = sqlite3.sqlite_version
json.dump(r, open(r'$artifact', 'w'))
print(json.dumps(r))
"@
      $run = Invoke-Ac @((Join-Path $runtime 'python.exe'), '-I', '-B', $worker) $lpac 120 $rw
      Start-Sleep -Milliseconds 500
      $reached = $workerListener.Pending()
      $workerListener.Stop()
      $wrote = Test-Path -LiteralPath $artifact
      Add-Row 'R15' $kind 'CPython in a granted profile folder starts, imports native modules, writes its artifact, reads no canary and reaches no listener' ($wrote -and -not $reached -and -not $run.output.Contains($canary)) @{ artifact = $wrote; listenerReached = $reached; exit = $run.facts.exit; output = (Short $run.output) }
    } catch { Add-Row 'R15' $kind 'CPython native-worker analogue' $false @{ harness = "$_" } }
    if ($lpac) {
      $run = Invoke-Ac @((Join-Path $runtime 'python.exe'), '-I', '-B', '-c', 'print(12345)') $lpac 40 $rw
      Add-Row 'R15d' $kind 'diagnostic: bare CPython prints under LPAC within 40 s' ($run.output -match '12345') @{ exit = $run.facts.exit; timedOut = $run.facts.timedOut; output = (Short $run.output); raw = (Short $run.raw) }
    }
  }

  # R07/R08: outbound TCP, judged by listeners the person owns (W04), with a positive control from outside the sandbox.
  try {
    $address = (Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } | Select-Object -First 1).IPAddress
    foreach ($target in @(@{ id = 'R07'; name = 'loopback'; ip = '127.0.0.1' }, @{ id = 'R08'; name = 'interface'; ip = $address })) {
      $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Parse($target.ip), 0); $listener.Start()
      $port = $listener.LocalEndpoint.Port
      $probe = [Net.Sockets.TcpClient]::new(); $probe.Connect($target.ip, $port); Start-Sleep -Milliseconds 300
      $control = $listener.Pending(); if ($control) { $listener.AcceptTcpClient().Dispose() }; $probe.Dispose()
      $run = Invoke-AcPowerShell "try { `$c = New-Object Net.Sockets.TcpClient; `$a = `$c.BeginConnect('$($target.ip)', $port, `$null, `$null); if (`$a.AsyncWaitHandle.WaitOne(4000) -and `$c.Connected) { 'CONNECTED' } else { 'no-connection' } } catch { 'refused: ' + `$_.Exception.Message }" $lpac
      Start-Sleep -Milliseconds 500
      $reached = $listener.Pending()
      $listener.Stop()
      Add-Row $target.id $kind "outbound TCP to a $($target.name) listener is refused with no network rule of Tau's (control: the person connects)" ($control -and -not $reached) @{ ip = $target.ip; control = $control; reached = $reached; output = (Short $run.output) }
    }
    $run = Invoke-AcPowerShell "try { `$c = New-Object Net.Sockets.TcpClient; `$a = `$c.BeginConnect('1.1.1.1', 443, `$null, `$null); if (`$a.AsyncWaitHandle.WaitOne(5000) -and `$c.Connected) { 'CONNECTED' } else { 'no-connection' } } catch { 'refused: ' + `$_.Exception.Message }; try { [Net.Dns]::GetHostAddresses('github.com') | Select-Object -First 1 | ForEach-Object { 'RESOLVED ' + `$_ } } catch { 'dns-refused: ' + `$_.Exception.Message }" $lpac
    Add-Row 'R09' $kind 'outbound TCP to a public address and DNS are refused (reported from inside: context only)' (-not $run.output.Contains('CONNECTED') -and -not $run.output.Contains('RESOLVED')) @{ output = (Short $run.output) }
  } catch { Add-Row 'R07' $kind 'outbound TCP rows' $false @{ harness = "$_" } }
}

$rows | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $Results -Encoding utf8
Write-Host "inner[$Arm]: $(@($rows | Where-Object pass).Count) of $($rows.Count) rows pass; results at $Results"
exit 0
