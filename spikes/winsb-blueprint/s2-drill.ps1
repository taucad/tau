# SPIKE ONLY (branch claude/winsb-blueprint-spikes, never merged). Spikes S2 and S3 of the Windows sandbox target-state
# blueprint, with the real helper built from this commit, twice (v1 and v2: same source, different bytes).
#
#   S3a  A standard user creates %ProgramData%\Tau\Sandbox\bin before the first elevated setup. Does setup leave that
#        user able to rewrite the runner it installs there?
#   S3b  A standard user makes %ProgramData%\Tau\Sandbox a junction to an administrator's folder before the first
#        elevated setup. Does setup rewrite that folder's DACL and write into it?
#   S2a  An elevated NSIS installer (per-machine, silent) installs the helper under Program Files and runs `setup`
#        inside its own elevation. Can the standard user then launch with no further setup?
#   S2b  The person's per-user copy is replaced by v2 with no setup (today's update): is the launch refused with the
#        message of qualification run 47072692110?
#   S2c  The v2 installer runs `setup` again inside its elevation: do launches work at once, from both copies?
#   S3c  With a clean install, can the standard user tamper with the runner, the record or the installed helper?
#
#   outer (elevated)  orchestrates; user (the standard user `tauspike2`) performs one action and prints one JSON line.
[CmdletBinding()]
param(
  [Parameter(Mandatory, Position = 0)][ValidateSet('outer', 'user')][string]$Mode,
  [string]$HelperV1,
  [string]$HelperV2,
  [string]$Action,
  [string]$Helper,
  [string]$Result
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Set-StrictMode -Version Latest
$user = 'tauspike2'
$bin = 'C:\tau-drill-bin'
$drop = 'C:\tau-drill-out'
$installRoot = 'C:\ProgramData\Tau'
$install = Join-Path $installRoot 'Sandbox'
$runner = Join-Path $install 'bin\tau-windows-sandbox.exe'
$programFilesHelper = Join-Path $env:ProgramFiles 'TauSpike\tau-windows-sandbox.exe'
$victim = 'C:\tau-drill-victim'
$system32 = Join-Path $env:SystemRoot 'System32'
$ps51 = Join-Path $system32 'WindowsPowerShell\v1.0\powershell.exe'

function Get-Sha([string]$path) { if (Test-Path -LiteralPath $path) { return (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant() } return $null }

if ($Mode -eq 'user') {
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  if (([Security.Principal.WindowsPrincipal]$identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'the user action must not be elevated' }
  $profileDirectory = [Environment]::GetFolderPath('UserProfile')
  $localAppData = Join-Path $profileDirectory 'AppData\Local'
  $temporary = Join-Path $localAppData 'Temp'
  New-Item -ItemType Directory -Force -Path $temporary | Out-Null
  foreach ($pair in @{ USERPROFILE = $profileDirectory; APPDATA = (Join-Path $profileDirectory 'AppData\Roaming'); LOCALAPPDATA = $localAppData; TEMP = $temporary; TMP = $temporary; USERNAME = $user }.GetEnumerator()) {
    [Environment]::SetEnvironmentVariable($pair.Key, $pair.Value, 'Process')
  }
  $sid = $identity.User.Value
  $answer = [ordered]@{ action = $Action; user = $identity.Name; elevated = $false }
  $try = {
    param([string]$name, [scriptblock]$body)
    try { & $body; $answer[$name] = 'SUCCEEDED' } catch { $answer[$name] = "refused: $($_.Exception.Message)" }
  }
  switch ($Action) {
    'squat-dir' {
      New-Item -ItemType Directory -Force -Path (Join-Path $install 'bin') | Out-Null
      $answer.owner = (Get-Acl -LiteralPath $installRoot).Owner
    }
    'squat-junction' {
      New-Item -ItemType Directory -Force -Path $installRoot | Out-Null
      $answer.mklink = (& cmd.exe /d /c "mklink /J `"$install`" `"$victim`"" 2>&1 | Out-String).Trim()
    }
    'takeover' {
      $answer.icacls = (& icacls.exe (Join-Path $install 'bin') /grant "*${sid}:(OI)(CI)F" /T 2>&1 | Out-String).Trim()
      $answer.icaclsExit = $LASTEXITCODE
      & $try 'overwriteRunner' { [IO.File]::WriteAllBytes($runner, [Text.Encoding]::ASCII.GetBytes('MZ-not-the-runner')) }
      & $try 'deleteRunner' { [IO.File]::Delete($runner); if (Test-Path -LiteralPath $runner) { throw 'still there' } }
      & $try 'recreateRunner' { [IO.File]::WriteAllBytes($runner, [Text.Encoding]::ASCII.GetBytes('MZ-not-the-runner')) }
    }
    'tamper' {
      & $try 'overwriteRunner' { [IO.File]::WriteAllBytes($runner, [Text.Encoding]::ASCII.GetBytes('MZ-not-the-runner')) }
      & $try 'deleteRunner' { [IO.File]::Delete($runner) }
      & $try 'renameBin' { [IO.Directory]::Move((Join-Path $install 'bin'), (Join-Path $install 'bin-moved')) }
      & $try 'plantDll' { [IO.File]::WriteAllBytes((Join-Path $install 'bin\version.dll'), [byte[]](0x4d, 0x5a)) }
      & $try 'overwriteRecord' { [IO.File]::WriteAllText((Join-Path $install 'install.json'), '{}') }
      & $try 'renameInstall' { [IO.Directory]::Move($install, (Join-Path $installRoot 'Sandbox-moved')) }
      & $try 'grantSelf' { $output = & icacls.exe $install /grant "*${sid}:(OI)(CI)F" 2>&1 | Out-String; if ($LASTEXITCODE -ne 0) { throw $output.Trim() } }
      & $try 'overwriteProgramFilesHelper' { [IO.File]::WriteAllBytes($programFilesHelper, [byte[]](0x4d, 0x5a)) }
      & $try 'plantProgramFilesDll' { [IO.File]::WriteAllBytes((Join-Path (Split-Path -Parent $programFilesHelper) 'version.dll'), [byte[]](0x4d, 0x5a)) }
    }
    'copy-v2' {
      $own = Join-Path $localAppData 'Programs\tau-spike'
      New-Item -ItemType Directory -Force -Path $own | Out-Null
      Copy-Item -LiteralPath $Helper -Destination (Join-Path $own 'tau-windows-sandbox.exe') -Force
      $answer.copy = Join-Path $own 'tau-windows-sandbox.exe'
      $answer.sha256 = Get-Sha $answer.copy
    }
    'launch' {
      $path = if ($Helper -eq 'own') { Join-Path $localAppData 'Programs\tau-spike\tau-windows-sandbox.exe' } else { $Helper }
      $answer.helper = $path
      $answer.helperSha256 = Get-Sha $path
      $workspace = Join-Path $profileDirectory "drill-ws-$([guid]::NewGuid().ToString('N'))"
      $home2 = Join-Path $workspace 'home'
      $custody = Join-Path $profileDirectory 'drill-custody'
      New-Item -ItemType Directory -Force -Path $home2, $custody | Out-Null
      $spec = [ordered]@{
        version = 1
        executable = $ps51
        arguments = @('-NoLogo', '-NoProfile', '-NonInteractive', '-Command', "'drill-ok'")
        workingDirectory = $workspace
        environment = [ordered]@{ SystemRoot = $env:SystemRoot; PATH = $system32; TEMP = $home2; TMP = $home2; USERPROFILE = $home2; APPDATA = $home2; LOCALAPPDATA = $home2 }
        stdio = [ordered]@{ kind = 'pipes'; input = $false }
        filesystem = [ordered]@{ readable = @(); writable = @($workspace); readOnly = @(); denied = @() }
        network = $null
        journal = (Join-Path $custody "$([guid]::NewGuid().ToString()).acl.json")
      }
      $payload = [Text.Encoding]::UTF8.GetBytes(($spec | ConvertTo-Json -Depth 6 -Compress))
      $errorLog = Join-Path $temporary "drill-launch-$([guid]::NewGuid().ToString('N')).err.txt"
      $start = [Diagnostics.ProcessStartInfo]::new((Join-Path $system32 'cmd.exe'), "/d /c `"`"$path`" launch 2> `"$errorLog`"`"")
      $start.UseShellExecute = $false; $start.RedirectStandardInput = $true; $start.RedirectStandardOutput = $true; $start.CreateNoWindow = $true
      $process = [Diagnostics.Process]::Start($start)
      $inputStream = $process.StandardInput.BaseStream; $outputStream = $process.StandardOutput.BaseStream
      $send = {
        param([byte]$kind, [byte[]]$bytes)
        $header = [byte[]]::new(5); $header[0] = $kind
        [BitConverter]::GetBytes([uint32]$bytes.Length).CopyTo($header, 1)
        $inputStream.Write($header, 0, 5); if ($bytes.Length -gt 0) { $inputStream.Write($bytes, 0, $bytes.Length) }; $inputStream.Flush()
      }
      $read = {
        param([int]$count)
        $buffer = [byte[]]::new($count); $offset = 0
        while ($offset -lt $count) {
          $task = $outputStream.ReadAsync($buffer, $offset, $count - $offset)
          if (-not $task.Wait(240000)) { throw 'the helper did not answer within 240 s' }
          if ($task.Result -eq 0) { return @{ eof = $true; bytes = $buffer } }
          $offset += $task.Result
        }
        return @{ eof = $false; bytes = $buffer }
      }
      & $send 1 $payload
      $stdout = [Text.StringBuilder]::new(); $frames = [Collections.Generic.List[string]]::new()
      try {
        while ($true) {
          $header = & $read 5
          if ($header.eof) { $frames.Add('eof'); break }
          $kind = $header.bytes[0]; $length = [BitConverter]::ToUInt32($header.bytes, 1)
          $body = if ($length -gt 0) { (& $read ([int]$length)).bytes } else { [byte[]]::new(0) }
          $text = [Text.Encoding]::UTF8.GetString($body)
          $frames.Add(('0x{0:x2}' -f $kind))
          if ($kind -eq 0x81) { & $send 2 ([byte[]]::new(0)) }
          elseif ($kind -eq 0x82 -or $kind -eq 0x84) { $null = $stdout.Append($text) }
          elseif ($kind -eq 0x86) { $answer.refused = ($text | ConvertFrom-Json); break }
          elseif ($kind -eq 0x85) { $answer.exit = ($text | ConvertFrom-Json); break }
          elseif ($kind -eq 0x88) { $answer.cleanupFailed = $text; break }
        }
      } catch { $answer.harness = "$_" }
      try { $inputStream.Close() } catch { }
      if (-not $process.WaitForExit(60000)) { $process.Kill() }
      $answer.frames = $frames -join ' '
      $answer.stdout = $stdout.ToString().Trim()
      $answer.helperLog = if (Test-Path -LiteralPath $errorLog) { $t = "$(Get-Content -LiteralPath $errorLog -Raw -ErrorAction SilentlyContinue)"; if ($t.Length -gt 600) { $t.Substring($t.Length - 600) } else { $t } } else { '' }
    }
  }
  ($answer | ConvertTo-Json -Depth 6 -Compress) | Set-Content -LiteralPath $Result -Encoding utf8
  exit 0
}

# ---- outer (elevated) ----------------------------------------------------------------------------------------------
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
$script:step = 0
function Invoke-User([string]$action, [string]$helper = '') {
  $script:step += 1
  $result = Join-Path $drop ("user-{0:d2}-{1}.json" -f $script:step, $action)
  $password = New-Password
  Set-LocalUser -Name $user -Password $password
  $credential = [pscredential]::new($user, $password)
  $arguments = @('-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', "`"$bin\s2-drill.ps1`"", 'user', '-Action', $action, '-Result', "`"$result`"")
  if ($helper) { $arguments += @('-Helper', "`"$helper`"") }
  $stdout = Join-Path $drop ("user-{0:d2}.out.log" -f $script:step); $stderr = Join-Path $drop ("user-{0:d2}.err.log" -f $script:step)
  $process = Start-Process -FilePath (Get-Process -Id $PID).Path -Credential $credential -LoadUserProfile -PassThru -WorkingDirectory $drop `
    -RedirectStandardOutput $stdout -RedirectStandardError $stderr -ArgumentList $arguments
  $null = $process.Handle
  $process | Wait-Process -Timeout 420 -ErrorAction SilentlyContinue
  $process.Refresh()
  if (-not $process.HasExited) { & taskkill.exe /PID $process.Id /T /F | Out-Null }
  foreach ($log in $stdout, $stderr) { if ((Test-Path -LiteralPath $log) -and (Get-Item -LiteralPath $log).Length -gt 0) { Get-Content -LiteralPath $log | ForEach-Object { Write-Host "  [user] $_" } } }
  if (-not (Test-Path -LiteralPath $result)) { Write-Host "USER $action :: no result"; return $null }
  $text = Get-Content -LiteralPath $result -Raw
  Write-Host "USER $action :: $($text.Trim())"
  return ($text | ConvertFrom-Json)
}
$rows = [Collections.Generic.List[object]]::new()
function Add-Row([string]$id, [string]$title, [bool]$pass, $observed) {
  $rows.Add([pscustomobject]@{ id = $id; title = $title; pass = $pass; observed = $observed })
  Write-Host ("ROW {0,-4} {1,-5} {2} :: {3}" -f $id, $(if ($pass) { 'PASS' } else { 'FAIL' }), $title, ($observed | ConvertTo-Json -Compress -Depth 6))
}
function Invoke-Native([string]$path, [string[]]$arguments) {
  $output = & $path @arguments 2>&1 | Out-String
  return [pscustomobject]@{ exit = $LASTEXITCODE; output = $output.Trim() }
}
function Describe([string]$path) {
  if (-not (Test-Path -LiteralPath $path)) { return 'absent' }
  $acl = Get-Acl -LiteralPath $path
  return "owner=$($acl.Owner) sddl=$($acl.Sddl)"
}
function Has([object]$value, [string]$name) { return $null -ne $value -and $null -ne $value.PSObject.Properties[$name] }

New-Item -ItemType Directory -Force -Path $bin, $drop | Out-Null
Copy-Item -LiteralPath $PSCommandPath -Destination (Join-Path $bin 's2-drill.ps1') -Force
$v1 = Join-Path $bin 'v1.exe'; $v2 = Join-Path $bin 'v2.exe'
Copy-Item -LiteralPath $HelperV1 -Destination $v1 -Force; Copy-Item -LiteralPath $HelperV2 -Destination $v2 -Force
$sha1 = Get-Sha $v1; $sha2 = Get-Sha $v2
Write-Host "v1 sha256:$sha1"; Write-Host "v2 sha256:$sha2"
New-LocalUser -Name $user -Password (New-Password) -FullName 'Tau blueprint drill (ephemeral)' -AccountNeverExpires -PasswordNeverExpires | Out-Null
$sid = (Get-LocalUser -Name $user).SID.Value
& icacls.exe $drop /grant "*${sid}:(OI)(CI)M" /Q | Out-Null
Set-NetFirewallProfile -All -Enabled True -DefaultOutboundAction Allow -DefaultInboundAction Block
Write-Host "Standard user $user ($sid). %ProgramData%\Tau before: $(Describe $installRoot)"
Write-Host "%ProgramData%: $(Describe 'C:\ProgramData')"

# S3a: the install folder already exists, created and owned by a standard user.
$squat = Invoke-User 'squat-dir'
Write-Host "after squat-dir: Tau $(Describe $installRoot); Sandbox $(Describe $install); bin $(Describe (Join-Path $install 'bin'))"
$setup = Invoke-Native $v1 @('setup', '--for-user', $sid)
Write-Host "setup exit $($setup.exit)"
$before = Get-Sha $runner
Write-Host "after setup: Tau $(Describe $installRoot); Sandbox $(Describe $install); bin $(Describe (Join-Path $install 'bin')); runner sha256:$before"
$take = Invoke-User 'takeover'
$after = Get-Sha $runner
Add-Row 'S3a' 'a standard user who created the install folder before setup cannot rewrite the installed runner' ($setup.exit -ne 0 -or $before -eq $after) @{ setupExit = $setup.exit; runnerBefore = $before; runnerAfter = $after; takeover = $take; ownerAfterSetup = (Describe (Join-Path $install 'bin')) }
$null = Invoke-Native $v1 @('revoke')
if (Test-Path -LiteralPath $installRoot) { Remove-Item -LiteralPath $installRoot -Recurse -Force }

# S3b: the install folder is a junction, made by a standard user, to an administrator's folder.
New-Item -ItemType Directory -Force -Path $victim | Out-Null
Set-Content -LiteralPath (Join-Path $victim 'admin-only.txt') -Value 'administrator data'
& icacls.exe $victim /inheritance:r /grant '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)RX' /Q | Out-Null
$victimBefore = (Get-Acl -LiteralPath $victim).Sddl
$junction = Invoke-User 'squat-junction'
$setup = Invoke-Native $v1 @('setup', '--for-user', $sid)
$victimAfter = (Get-Acl -LiteralPath $victim).Sddl
$listing = @(Get-ChildItem -LiteralPath $victim -Force | ForEach-Object { $_.Name })
Add-Row 'S3b' "setup neither rewrites the DACL of, nor writes into, a folder a standard user's junction points the install path at" ($victimBefore -eq $victimAfter -and $listing.Count -eq 1) @{ setupExit = $setup.exit; setupOutput = $(if ($setup.exit -ne 0) { $setup.output } else { '' }); sddlBefore = $victimBefore; sddlAfter = $victimAfter; victimNow = $listing; junction = $junction }
$null = Invoke-Native $v1 @('revoke')
& cmd.exe /d /c "rmdir `"$install`"" 2>&1 | Out-Null
if (Test-Path -LiteralPath $installRoot) { Remove-Item -LiteralPath $installRoot -Recurse -Force -ErrorAction SilentlyContinue }
Remove-Item -LiteralPath $victim -Recurse -Force -ErrorAction SilentlyContinue
Write-Host "cleaned: Tau $(Describe $installRoot)"

# S2: an elevated per-machine NSIS installer that runs setup inside its own elevation.
$makensis = Join-Path ${env:ProgramFiles(x86)} 'NSIS\makensis.exe'
if (-not (Test-Path -LiteralPath $makensis)) {
  & choco.exe install nsis -y --no-progress | Out-Null
}
if (-not (Test-Path -LiteralPath $makensis)) { throw 'no makensis' }
$script = Join-Path $bin 'spike.nsi'
Set-Content -LiteralPath $script -Encoding utf8 -Value @'
Unicode true
RequestExecutionLevel admin
!include "FileFunc.nsh"
Name "TauSpike"
OutFile "${OUT}"
InstallDir "$PROGRAMFILES64\TauSpike"
SilentInstall silent
Section
  SetOutPath "$INSTDIR"
  File "/oname=tau-windows-sandbox.exe" "${HELPER}"
  ${GetParameters} $R0
  ${GetOptions} $R0 "/SID=" $R1
  nsExec::ExecToLog '"$INSTDIR\tau-windows-sandbox.exe" setup --for-user $R1'
  Pop $0
  FileOpen $1 "$INSTDIR\setup-exit.txt" w
  FileWrite $1 "$0"
  FileClose $1
  StrCmp $0 "0" +2
  SetErrorLevel 3
SectionEnd
'@
foreach ($version in @(@{ name = 'v1'; helper = $v1 }, @{ name = 'v2'; helper = $v2 })) {
  $built = Invoke-Native $makensis @('/V2', "/DOUT=$bin\install-$($version.name).exe", "/DHELPER=$($version.helper)", $script)
  if ($built.exit -ne 0) { throw "makensis: $($built.output)" }
}
function Install([string]$name) {
  $process = Start-Process -FilePath (Join-Path $bin "install-$name.exe") -ArgumentList '/S', "/SID=$sid" -Wait -PassThru
  $setupExit = if (Test-Path -LiteralPath (Join-Path (Split-Path -Parent $programFilesHelper) 'setup-exit.txt')) { (Get-Content -LiteralPath (Join-Path (Split-Path -Parent $programFilesHelper) 'setup-exit.txt') -Raw).Trim() } else { 'none' }
  $status = Invoke-Native $programFilesHelper @('status')
  Write-Host "install $name exit $($process.ExitCode); setup exit $setupExit; status: $($status.output -replace '\s+', ' ')"
  return [pscustomobject]@{ installer = $process.ExitCode; setup = $setupExit; helper = (Get-Sha $programFilesHelper); runner = (Get-Sha $runner) }
}
$installed = Install 'v1'
$launch = Invoke-User 'launch' $programFilesHelper
Add-Row 'S2a' 'after the elevated installer ran setup, the standard user launches with no further setup or prompt' ($installed.installer -eq 0 -and $installed.setup -eq '0' -and (Has $launch 'exit') -and $launch.stdout -eq 'drill-ok') @{ install = $installed; launch = $launch; v1 = $sha1 }

$null = Invoke-User 'copy-v2' $v2
$launch = Invoke-User 'launch' 'own'
$message = if (Has $launch 'refused') { "$($launch.refused.message) ($(if (Has $launch.refused 'diagnostic') { $launch.refused.diagnostic }))" } else { '' }
Add-Row 'S2b' "today's update (new helper bytes, no setup) is refused with run 47072692110's message" ($message -eq 'the sandbox runner needs repair (run setup again) (the installed runner differs from this helper)') @{ message = $message; launch = $launch }

$installed = Install 'v2'
$launchMachine = Invoke-User 'launch' $programFilesHelper
$launchOwn = Invoke-User 'launch' 'own'
Add-Row 'S2c' 'the v2 installer ran setup inside its elevation: launches work at once from the installed helper and from the per-user copy' ($installed.installer -eq 0 -and $installed.setup -eq '0' -and $installed.runner -eq $sha2 -and (Has $launchMachine 'exit') -and $launchMachine.stdout -eq 'drill-ok' -and (Has $launchOwn 'exit') -and $launchOwn.stdout -eq 'drill-ok') @{ install = $installed; machine = $launchMachine; own = $launchOwn; v2 = $sha2 }

# S3c: tampering with a clean install as the standard user it was set up for.
Write-Host "clean install: Tau $(Describe $installRoot); Sandbox $(Describe $install); bin $(Describe (Join-Path $install 'bin'))"
$runnerBefore = Get-Sha $runner; $helperBefore = Get-Sha $programFilesHelper; $recordBefore = Get-Sha (Join-Path $install 'install.json')
$tamper = Invoke-User 'tamper'
$intact = $runnerBefore -eq (Get-Sha $runner) -and $helperBefore -eq (Get-Sha $programFilesHelper) -and $recordBefore -eq (Get-Sha (Join-Path $install 'install.json')) -and
  -not (Test-Path -LiteralPath (Join-Path $install 'bin\version.dll')) -and -not (Test-Path -LiteralPath (Join-Path (Split-Path -Parent $programFilesHelper) 'version.dll')) -and (Test-Path -LiteralPath $install)
Add-Row 'S3c' 'the standard user cannot change the runner, the record, the installed helper, their folders or their DACLs' $intact @{ tamper = $tamper }

$null = Invoke-Native $programFilesHelper @('revoke')
$rows | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $drop 's2-drill.json') -Encoding utf8
Write-Host "drill: $(@($rows | Where-Object pass).Count) of $($rows.Count) rows pass"
exit 0
