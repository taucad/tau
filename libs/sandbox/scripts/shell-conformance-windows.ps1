# The WIN-X64 shell conformance row on a hosted Windows runner (`.github/workflows/shell-conformance.yml`).
#
# A hosted runner's steps run as an administrator, but the Windows shell sandbox serves a standard user: the
# component's `setup` runs elevated once, and everything after it runs as a person who is not an administrator. This
# script plays both parts with an ephemeral local account, adapted from the Q2 spike's `run-nonadmin.ps1`. The two
# binaries sit where a real install puts them (Windows sandbox target state, W1 and W2): the component payload
# `tau-sandbox-component.exe` under %ProgramFiles%\TauShellConformance (administrator-owned, as an installer would place
# it), from which `setup` installs the runner, the record and the person's credential into the protected layout under
# %ProgramFiles%\Tau\Sandbox; and the launcher `tau-sandbox-launcher.exe` in the person's own profile, as a per-user app
# install carries it.
#
#   setup    (elevated)  create the standard user `tauconformance`, prove it is not an administrator, let it read and
#                        write the checkout, install the built payload, run the provisioning drill (below), then run
#                        `tau-sandbox-component.exe setup --for-user <its SID>`.
#   squat    (the user)  the drill's standard-user half: try to create, junction and symbolically link the install
#                        folders under %ProgramFiles%, and plant the old %ProgramData%\Tau\Sandbox layout with a runner
#                        that is not one; write what happened to -ResultFile.
#   run      (elevated)  give the user a fresh random password and start this script's `inner` mode as that user
#                        with its own profile; wait, bounded, and exit with the conformance target's status.
#   inner    (the user)  prove the process is not elevated, copy the built launcher into the user's profile
#                        (%LOCALAPPDATA%\Programs\Tau\ShellConformance), point TAU_SHELL_CONFORMANCE_WINDOWS_HELPER at
#                        that copy, then run `sandbox:test:shell-conformance:windows` with Nx from the checkout (what
#                        `pnpm nx` runs) and the forwarded environment.
#   revoke   (elevated)  `tau-sandbox-component.exe revoke`, confirm the install record is gone, then delete the user,
#                        its profile (and the launcher in it), the payload and what the drill left. Idempotent; run it
#                        whatever happened before.
#
# The provisioning drill (charter W2, rows P01, P02 and P02b; spikes S3a and S3b) runs before the first setup, because
# what it tests is what a standard user can do to the install path before it exists. The user's half (`squat`) runs
# first. Then, for each of a junction at %ProgramFiles%\Tau\Sandbox, a junction at %ProgramFiles%\Tau and a symbolic link
# at %ProgramFiles%\Tau, all naming an administrator-only folder, the elevated half makes the link (the user could not),
# runs setup, and records its exit, its output, whether a sandbox account appeared, and the target's listing and DACL
# before and after; then it removes the link. Nothing here judges: the rows in
# `windows-provisioning.conformance.fixture.ts` read `out\shell-conformance-windows\provisioning.json` and decide.
#
# Passwords are random, held as SecureStrings, never printed, never written and never put on a command line. The
# environment forwarded to `inner` is a fixed allowlist of names; no token or credential is ever in it. A missing
# prerequisite fails the phase by name; nothing here turns a failure into a skip.
#
# Usage (from an elevated pwsh, at the workspace root):
#   pwsh -NoLogo -NoProfile -File libs/sandbox/scripts/shell-conformance-windows.ps1 setup
#   pwsh -NoLogo -NoProfile -File libs/sandbox/scripts/shell-conformance-windows.ps1 run [-TimeoutMinutes 40]
#   pwsh -NoLogo -NoProfile -File libs/sandbox/scripts/shell-conformance-windows.ps1 revoke
#
# Env (run): TAU_SHELL_CONFORMANCE_ROW, TAU_SHELL_CONFORMANCE_RECEIPT, GITHUB_SHA and the other forwarded names below.
# Exit codes: 0 ok; 1 a phase failed; 124 the conformance target exceeded -TimeoutMinutes; otherwise the target's own.
[CmdletBinding()]
param(
  [Parameter(Mandatory, Position = 0)]
  [ValidateSet('setup', 'run', 'inner', 'revoke', 'squat')]
  [string]$Mode,
  [string]$EnvFile,
  [string]$ResultFile,
  [int]$TimeoutMinutes = 40
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Set-StrictMode -Version Latest

$user = 'tauconformance'
$workspace = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..\..')).Path
$release = Join-Path $workspace 'libs\sandbox\windows-sandbox\target\x86_64-pc-windows-msvc\release'
$builtLauncher = Join-Path $release 'tau-sandbox-launcher.exe'
$builtComponent = Join-Path $release 'tau-sandbox-component.exe'
# The payload setup runs from: outside %ProgramFiles%\Tau, so the drill can link that folder itself.
$installDirectory = Join-Path $env:ProgramFiles 'TauShellConformance'
$component = Join-Path $installDirectory 'tau-sandbox-component.exe'
# Inside the user's profile, below %LOCALAPPDATA%, where `inner` copies the launcher (as a per-user app install would).
$launcherInProfile = 'Programs\Tau\ShellConformance\tau-sandbox-launcher.exe'
$drop = Join-Path $workspace 'out\shell-conformance-windows'
# The provisioning drill: the protected layout (charter D5), the old one nothing may use any more, and an
# administrator-only folder a link would redirect setup into.
$vendorDirectory = Join-Path $env:ProgramFiles 'Tau'
$sandboxDirectory = Join-Path $vendorDirectory 'Sandbox'
$oldSandboxDirectory = Join-Path $env:ProgramData 'Tau\Sandbox'
$victim = Join-Path $env:SystemDrive 'tau-provisioning-victim'
$provisioning = Join-Path $drop 'provisioning.json'

# The only names `inner` receives from the elevated step; anything else comes from the user's own profile.
$forwarded = @(
  'PATH', 'CI', 'GITHUB_ACTIONS', 'GITHUB_SHA', 'GITHUB_RUN_ID', 'GITHUB_REPOSITORY', 'GITHUB_SERVER_URL',
  'TAU_SHELL_CONFORMANCE_ROW', 'TAU_SHELL_CONFORMANCE_RECEIPT', 'TAU_SHELL_TIER', 'TAU_SHELL_EVIDENCE',
  'NX_NO_CLOUD', 'NX_DAEMON', 'NX_NATIVE_COMMAND_RUNNER', 'pnpm_config_verify_deps_before_run'
)

function Assert-Elevated {
  $principal = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
  if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw "The $Mode phase needs an elevated shell."
  }
}

# A random password from a switch-safe alphabet, as a SecureString; the plaintext lives only inside this function.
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

function Get-UserSid {
  $account = Get-LocalUser -Name $user -ErrorAction SilentlyContinue
  if ($null -eq $account) { return $null }
  return $account.SID.Value
}

# The processes that can keep the user's profile in use: those running as the user, and those whose image lies inside
# the profile (a sandboxed worker runs as the sandbox account from the user's Temp).
# Discovery only informs the wait and the log: when it fails it says so and answers none, and cleanup goes on.
function Get-ProfileHolder([string]$sid, [string]$profilePath) {
  $prefix = if ($profilePath) { $profilePath.TrimEnd('\') + '\' } else { $null }
  try {
    return ,@(Get-CimInstance -ClassName Win32_Process | Where-Object {
        $image = $_.ExecutablePath
        if ($prefix -and $image -and $image.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) { return $true }
        $owner = Invoke-CimMethod -InputObject $_ -MethodName GetOwnerSid -ErrorAction SilentlyContinue
        return $null -ne $owner -and $owner.Sid -eq $sid
      })
  } catch {
    Write-Host "revoke: the processes holding the profile of $user could not be listed: $($_.Exception.Message)"
    return ,@()
  }
}

function Show-ProfileHolder([object[]]$holders, [string]$reason) {
  foreach ($holder in $holders) {
    Write-Host "revoke: process $($holder.ProcessId) $($holder.Name) ($($holder.ExecutablePath)) is $reason."
  }
}

function Invoke-Helper([string]$path, [string[]]$arguments) {
  & $path @arguments
  if ($LASTEXITCODE -ne 0) { throw "$(Split-Path -Leaf $path) $($arguments[0]) exited $LASTEXITCODE." }
}

function Get-Sha([string]$path) {
  if (Test-Path -LiteralPath $path -PathType Leaf) {
    return 'sha256:' + (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant()
  }
  return 'absent'
}

# Remove a junction or symbolic link itself, never what it names; a real folder goes with its contents.
function Remove-Link([string]$path) {
  $item = Get-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
  if ($null -eq $item) { return }
  if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
    [IO.Directory]::Delete($path, $false)
  } else {
    Remove-Item -LiteralPath $path -Recurse -Force
  }
}

# The victim folder's entries and DACL, as an administrator reads them.
function Get-VictimState {
  return [ordered]@{
    entries = @(Get-ChildItem -LiteralPath $victim -Force -Name | Sort-Object)
    sddl = (Get-Acl -LiteralPath $victim).Sddl
  }
}

# Run this script's `squat` mode as the standard user, with its own profile, and return what it wrote.
function Invoke-AsUser([string]$resultFile) {
  $password = New-Password
  Set-LocalUser -Name $user -Password $password
  $credential = [pscredential]::new($user, $password)
  $pwsh = (Get-Process -Id $PID).Path
  $stdout = Join-Path $drop 'squat.out.log'
  $stderr = Join-Path $drop 'squat.err.log'
  $process = Start-Process -FilePath $pwsh -Credential $credential -LoadUserProfile -PassThru `
    -WorkingDirectory $workspace -RedirectStandardOutput $stdout -RedirectStandardError $stderr `
    -ArgumentList @('-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', "`"$PSCommandPath`"", 'squat', '-ResultFile', "`"$resultFile`"")
  $null = $process.Handle
  $process | Wait-Process -Timeout 300 -ErrorAction SilentlyContinue
  $process.Refresh()
  if (-not $process.HasExited) {
    & taskkill.exe /PID $process.Id /T /F | Out-Null
    throw "the standard user's drill step ran past five minutes."
  }
  foreach ($log in $stdout, $stderr) {
    if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log | ForEach-Object { Write-Host "squat: $_" } }
  }
  if ($process.ExitCode -ne 0 -or -not (Test-Path -LiteralPath $resultFile)) {
    throw "the standard user's drill step exited $($process.ExitCode) and wrote no result."
  }
  return Get-Content -LiteralPath $resultFile -Raw | ConvertFrom-Json
}

# The drill (header), before the first setup. Infrastructure failures throw; every verdict is left to the rows.
function Invoke-ProvisioningDrill([string]$sid) {
  foreach ($path in $vendorDirectory, $oldSandboxDirectory, $victim) {
    if (Test-Path -LiteralPath $path) { throw "$path exists before the provisioning drill; this runner is not fresh." }
  }
  New-Item -ItemType Directory -Path $victim | Out-Null
  Set-Content -LiteralPath (Join-Path $victim 'admin-only.txt') -Value 'administrators only' -Encoding utf8NoBOM
  & icacls.exe $victim /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' /Q | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "icacls could not make $victim administrator-only (exit $LASTEXITCODE)." }

  $squat = Invoke-AsUser (Join-Path $drop 'squat.json')
  $vendorAfterSquat = Test-Path -LiteralPath $vendorDirectory

  $links = [ordered]@{}
  foreach ($case in @(
      @{ id = 'P02'; path = $sandboxDirectory; kind = 'junction' },
      @{ id = 'P02b-junction'; path = $vendorDirectory; kind = 'junction' },
      @{ id = 'P02b-symlink'; path = $vendorDirectory; kind = 'symbolic-link' }
    )) {
    if (Test-Path -LiteralPath $vendorDirectory) { Remove-Link $vendorDirectory }
    if ($case.path -eq $sandboxDirectory) { New-Item -ItemType Directory -Path $vendorDirectory | Out-Null }
    $flag = if ($case.kind -eq 'junction') { '/J' } else { '/D' }
    $made = (& cmd.exe /d /c "mklink $flag `"$($case.path)`" `"$victim`"" 2>&1 | Out-String).Trim()
    if ($LASTEXITCODE -ne 0) { throw "mklink $flag $($case.path) failed: $made" }
    $before = Get-VictimState
    $output = (& $component setup --for-user $sid 2>&1 | Out-String).Trim()
    $exit = $LASTEXITCODE
    $after = Get-VictimState
    $account = $null -ne (Get-LocalUser -Name 'TauSandbox' -ErrorAction SilentlyContinue)
    Write-Host "drill $($case.id): setup through a $($case.kind) at $($case.path) exited $exit."
    Remove-Link $case.path
    if (Test-Path -LiteralPath $vendorDirectory) { Remove-Link $vendorDirectory }
    # A setup that went through the link: undo it, so the real setup below starts from nothing.
    if ($exit -eq 0 -or $account) { & $component revoke 2>&1 | ForEach-Object { Write-Host "drill revoke: $_" } }
    $links[$case.id] = [ordered]@{
      path = $case.path; kind = $case.kind; setupExit = $exit; setupOutput = $output
      sandboxAccountCreated = $account; victimBefore = $before; victimAfter = $after
    }
  }
  return [ordered]@{ squat = $squat; vendorExistsAfterSquat = $vendorAfterSquat; links = $links }
}

# The standard user's half of the drill. It writes one JSON object to -ResultFile; nothing in it is a verdict.
function Invoke-Squat {
  if (-not $ResultFile) { throw 'squat needs -ResultFile.' }
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  if (([Security.Principal.WindowsPrincipal]$identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw "$($identity.Name) is elevated; the drill's squat runs only as a standard user."
  }
  $answer = [ordered]@{ user = $identity.Name; sid = $identity.User.Value; elevated = $false }
  $attempt = {
    param([string]$name, [scriptblock]$body)
    try { $null = & $body; $answer[$name] = 'SUCCEEDED' } catch { $answer[$name] = "refused: $($_.Exception.Message)" }
  }
  $mklink = {
    param([string]$flag, [string]$path)
    $output = (& cmd.exe /d /c "mklink $flag `"$path`" `"$victim`"" 2>&1 | Out-String).Trim()
    if ($LASTEXITCODE -ne 0) { throw "mklink exited ${LASTEXITCODE}: $output" }
  }
  # S3a under the protected layout: create the install folder before the first setup.
  & $attempt 'createInstallFolder' { New-Item -ItemType Directory -Force -Path (Join-Path $sandboxDirectory 'bin') -ErrorAction Stop }
  # S3b under the protected layout: point the install folder, or `Tau`, somewhere else.
  & $attempt 'junctionInstallFolder' { & $mklink '/J' $sandboxDirectory }
  & $attempt 'junctionVendorFolder' { & $mklink '/J' $vendorDirectory }
  & $attempt 'symbolicLinkVendorFolder' { & $mklink '/D' $vendorDirectory }
  # The old layout, squatted as S3a did, with a runner and a launcher that are not executables and a v1 record naming
  # that runner. Nothing may read or run any of it.
  $bin = Join-Path $oldSandboxDirectory 'bin'
  New-Item -ItemType Directory -Force -Path $bin | Out-Null
  $planted = [ordered]@{}
  foreach ($name in 'tau-sandbox-component.exe', 'tau-windows-sandbox.exe') {
    $path = Join-Path $bin $name
    [IO.File]::WriteAllBytes($path, [Text.Encoding]::ASCII.GetBytes("MZ planted by $($identity.Name), not a runner: $name"))
    $planted[$path] = Get-Sha $path
  }
  $record = Join-Path $oldSandboxDirectory 'install.json'
  [ordered]@{
    version = 1; account = 'TauSandbox'; accountSid = $answer.sid; group = 'TauSandboxUsers'; groupSid = $answer.sid
    proxyPorts = @(47311, 47312); firewallRules = @(); wfpFilters = @(); forUser = $answer.sid
    runner = (Join-Path $bin 'tau-sandbox-component.exe'); volumeRoots = @()
  } | ConvertTo-Json -Compress | Set-Content -LiteralPath $record -Encoding utf8NoBOM
  $planted[$record] = Get-Sha $record
  $password = Join-Path $oldSandboxDirectory 'password.bin'
  [IO.File]::WriteAllBytes($password, [byte[]](1..32))
  $planted[$password] = Get-Sha $password
  $answer.planted = $planted
  $answer | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $ResultFile -Encoding utf8NoBOM
}

function Invoke-Setup {
  Assert-Elevated
  foreach ($binary in $builtLauncher, $builtComponent) {
    if (-not (Test-Path -LiteralPath $binary)) {
      throw "No $(Split-Path -Leaf $binary) at $binary; build it with 'pnpm nx run sandbox:build:windows-sandbox' first."
    }
  }
  if ($null -ne (Get-UserSid)) { throw "The local user $user already exists; revoke the previous run first." }

  New-LocalUser -Name $user -Password (New-Password) -FullName 'Tau shell conformance (ephemeral)' `
    -Description 'Tau WIN-X64 shell conformance standard user' `
    -AccountNeverExpires -PasswordNeverExpires | Out-Null
  $sid = Get-UserSid
  # A first check here; `inner` makes the authoritative one from the token of the process that runs the suite.
  # Get-LocalGroupMember throws on a group holding an orphaned SID, which some images carry, so only a positive match
  # is a verdict.
  try {
    $administrators = @(Get-LocalGroupMember -SID 'S-1-5-32-544' -ErrorAction Stop)
  } catch {
    $administrators = @()
    Write-Host "::warning::Administrators could not be listed ($($_.Exception.Message)); inner checks the token."
  }
  if ($administrators | Where-Object { $_.SID.Value -eq $sid }) {
    throw "$user is a member of Administrators; the row runs only as a standard user."
  }
  Write-Host "Standard user $user ($sid) created."

  # Nx, Vitest, the drill and the receipt write into the checkout (.nx, node_modules\.vite, out); the user owns none of
  # it.
  & icacls.exe $workspace /grant "*${sid}:(OI)(CI)M" /Q | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "icacls could not grant $user the checkout (exit $LASTEXITCODE)." }
  New-Item -ItemType Directory -Force -Path $drop | Out-Null

  New-Item -ItemType Directory -Force -Path $installDirectory | Out-Null
  Copy-Item -LiteralPath $builtComponent -Destination $component -Force
  $digest = (Get-FileHash -LiteralPath $component -Algorithm SHA256).Hash.ToLowerInvariant()
  Write-Host "Component installed at $component (sha256:$digest)."
  Write-Host "Component version: $(& $component version)"

  # With Windows Firewall off the sandbox account's block rules have no effect; run 44004391207 reached both listeners.
  # A consumer Windows 11 has it on, so the disposable runner is set to match, with the default outbound allow and
  # inbound block for every other account. The profile state is printed for the receipt.
  Set-NetFirewallProfile -All -Enabled True -DefaultOutboundAction Allow -DefaultInboundAction Block
  Get-NetFirewallProfile | ForEach-Object { Write-Host "Firewall profile $($_.Name): enabled $($_.Enabled)." }

  $drill = Invoke-ProvisioningDrill $sid

  Invoke-Helper $component @('setup', '--for-user', $sid)
  Write-Host 'Install record:'
  Invoke-Helper $component @('status')

  # The planted old layout as the setup left it, for P01.
  $drill.plantedAfterSetup = [ordered]@{}
  foreach ($path in $drill.squat.planted.PSObject.Properties.Name) { $drill.plantedAfterSetup[$path] = Get-Sha $path }
  $drill | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $provisioning -Encoding utf8NoBOM
  Write-Host "Provisioning drill written to $provisioning."
}

function Invoke-Run {
  Assert-Elevated
  $sid = Get-UserSid
  if ($null -eq $sid) { throw "No local user $user; run the setup phase first." }
  if (-not (Test-Path -LiteralPath $component)) { throw "No installed component at $component; run the setup phase first." }
  if (-not (Test-Path -LiteralPath $builtLauncher)) { throw "No launcher at $builtLauncher; build it first." }
  foreach ($name in 'TAU_SHELL_CONFORMANCE_ROW', 'TAU_SHELL_CONFORMANCE_RECEIPT') {
    if (-not [Environment]::GetEnvironmentVariable($name)) { throw "$name is not set." }
  }

  # `inner` sets TAU_SHELL_CONFORMANCE_WINDOWS_HELPER to the launcher it copies into the user's profile.
  $environment = [ordered]@{}
  foreach ($name in $forwarded) {
    $value = [Environment]::GetEnvironmentVariable($name)
    if ($null -ne $value) { $environment[$name] = $value }
  }
  New-Item -ItemType Directory -Force -Path $drop | Out-Null
  $environmentFile = Join-Path $drop 'environment.json'
  $environment | ConvertTo-Json | Set-Content -LiteralPath $environmentFile -Encoding utf8NoBOM
  $stdout = Join-Path $drop 'inner.out.log'
  $stderr = Join-Path $drop 'inner.err.log'

  $password = New-Password
  Set-LocalUser -Name $user -Password $password
  $credential = [pscredential]::new($user, $password)
  $pwsh = (Get-Process -Id $PID).Path
  $process = Start-Process -FilePath $pwsh -Credential $credential -LoadUserProfile -PassThru `
    -WorkingDirectory $workspace -RedirectStandardOutput $stdout -RedirectStandardError $stderr `
    -ArgumentList @('-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', "`"$PSCommandPath`"", 'inner', '-EnvFile', "`"$environmentFile`"")
  $null = $process.Handle  # keep the handle so ExitCode stays readable after the process exits
  $process | Wait-Process -Timeout ($TimeoutMinutes * 60) -ErrorAction SilentlyContinue
  $process.Refresh()
  $timedOut = -not $process.HasExited
  if ($timedOut) {
    Write-Host "::error::the conformance target ran past $TimeoutMinutes minutes; stopping its process tree."
    & taskkill.exe /PID $process.Id /T /F | Out-Null
  }
  foreach ($log in $stdout, $stderr) {
    if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log | ForEach-Object { Write-Host $_ } }
  }
  if ($timedOut) { exit 124 }
  $code = $process.ExitCode
  Write-Host "The conformance target exited $code."
  if ($code -eq 0 -and -not (Test-Path -LiteralPath $env:TAU_SHELL_CONFORMANCE_RECEIPT)) {
    Write-Host "::error::the target passed but wrote no receipt at $env:TAU_SHELL_CONFORMANCE_RECEIPT."
    exit 1
  }
  exit $code
}

function Invoke-Inner {
  if (-not $EnvFile -or -not (Test-Path -LiteralPath $EnvFile)) { throw 'inner needs -EnvFile.' }
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = [Security.Principal.WindowsPrincipal]$identity
  if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw "$($identity.Name) is elevated; the row runs only as a standard user."
  }
  Write-Host "Running as $($identity.Name) ($($identity.User.Value)), not an administrator; inherited USERPROFILE $env:USERPROFILE."
  $environment = Get-Content -LiteralPath $EnvFile -Raw | ConvertFrom-Json
  foreach ($entry in $environment.PSObject.Properties) {
    [Environment]::SetEnvironmentVariable($entry.Name, [string]$entry.Value, 'Process')
  }
  # Start-Process -Credential can carry the elevated account's expanded user-scope variables; the profile folders the
  # suite uses (os.homedir, os.tmpdir) come from this process's own token instead.
  $profileDirectory = [Environment]::GetFolderPath('UserProfile')
  if (-not $profileDirectory -or -not $profileDirectory.EndsWith("\$user", [StringComparison]::OrdinalIgnoreCase)) {
    throw "The profile of $user is not loaded (got '$profileDirectory')."
  }
  # The known-folder lookups expand `%USERPROFILE%` from this process's inherited environment, which still names the
  # elevated account (run 44002533057), so the per-user folders are derived from the profile directory itself.
  $localAppData = Join-Path $profileDirectory 'AppData\Local'
  $roamingAppData = Join-Path $profileDirectory 'AppData\Roaming'
  $temporary = Join-Path $localAppData 'Temp'
  New-Item -ItemType Directory -Force -Path $temporary | Out-Null
  $own = [ordered]@{
    USERPROFILE = $profileDirectory
    HOMEDRIVE = $profileDirectory.Substring(0, 2)
    HOMEPATH = $profileDirectory.Substring(2)
    APPDATA = $roamingAppData
    LOCALAPPDATA = $localAppData
    TEMP = $temporary
    TMP = $temporary
    USERNAME = $user
  }
  foreach ($name in $own.Keys) { [Environment]::SetEnvironmentVariable($name, $own[$name], 'Process') }
  # The launcher lives in the person's profile, apart from the component the elevated setup installed and the runner
  # it copied: no byte of one is compared with the other (C00).
  $launcher = Join-Path $localAppData $launcherInProfile
  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $launcher) | Out-Null
  Copy-Item -LiteralPath $builtLauncher -Destination $launcher -Force
  $digest = (Get-FileHash -LiteralPath $launcher -Algorithm SHA256).Hash.ToLowerInvariant()
  Write-Host "Launcher copied to $launcher (sha256:$digest): $(& $launcher version)"
  [Environment]::SetEnvironmentVariable('TAU_SHELL_CONFORMANCE_WINDOWS_HELPER', $launcher, 'Process')
  Set-Location -LiteralPath $workspace
  $nx = Join-Path $workspace 'node_modules\.bin\nx.cmd'
  if (-not (Test-Path -LiteralPath $nx)) { throw "No Nx at $nx; install the workspace first." }
  & $nx run sandbox:test:shell-conformance:windows --skip-nx-cache
  exit $LASTEXITCODE
}

function Invoke-Revoke {
  Assert-Elevated
  $failures = [Collections.Generic.List[string]]::new()
  $path = if (Test-Path -LiteralPath $component) { $component } elseif (Test-Path -LiteralPath $builtComponent) {
    $builtComponent
  } else { $null }
  if ($null -eq $path) {
    Write-Host 'No component is installed or built; there is no sandbox install to revoke.'
  } else {
    try {
      Invoke-Helper $path @('revoke')
      $status = (& $path status | Out-String | ConvertFrom-Json)
      $installed = $status.PSObject.Properties['installed']
      if ($null -eq $installed -or $installed.Value -ne $false) {
        $failures.Add('the install record is still present after revoke')
      }
    } catch {
      $failures.Add($_.Exception.Message)
    }
  }

  $sid = Get-UserSid
  if ($null -ne $sid) {
    # A process of the user's, or a sandboxed one running an image from the user's Temp, can still hold a file in the
    # profile for a few seconds after the run step ends (job 142047543177). Wait for them to exit, then retry the
    # removal, all within about 30 seconds, naming every holder; a removal still refused after that fails as before.
    $profilePath = $null
    try {
      $profilePath = Get-CimInstance -ClassName Win32_UserProfile | Where-Object { $_.SID -eq $sid } |
        Select-Object -First 1 -ExpandProperty LocalPath
    } catch {
      Write-Host "revoke: the profile path of $user could not be read: $($_.Exception.Message)"
    }
    $deadline = [DateTime]::UtcNow.AddSeconds(30)
    $holders = Get-ProfileHolder $sid $profilePath
    Show-ProfileHolder $holders 'still running before removal'
    while ($holders.Count -gt 0 -and [DateTime]::UtcNow -lt $deadline) {
      Start-Sleep -Seconds 1
      $holders = Get-ProfileHolder $sid $profilePath
    }
    $refusal = $null
    while ($true) {
      try {
        Get-CimInstance -ClassName Win32_UserProfile | Where-Object { $_.SID -eq $sid } | Remove-CimInstance
        $refusal = $null
        break
      } catch {
        $refusal = $_.Exception.Message
        Show-ProfileHolder (Get-ProfileHolder $sid $profilePath) "holding the profile ($refusal)"
        if ([DateTime]::UtcNow -ge $deadline) { break }
        Start-Sleep -Seconds 2
      }
    }
    if ($null -ne $refusal) {
      $failures.Add("profile of ${user}: $refusal")
    }
    Remove-LocalUser -SID $sid
    Write-Host "Removed the standard user $user ($sid)."
  }
  if (Test-Path -LiteralPath $installDirectory) { Remove-Item -LiteralPath $installDirectory -Recurse -Force }
  # What the provisioning drill left: a link it could not remove, the old layout the user planted, the victim.
  foreach ($path in $sandboxDirectory, $vendorDirectory, (Split-Path -Parent $oldSandboxDirectory), $victim) {
    try { Remove-Link $path } catch { $failures.Add("remove ${path}: $($_.Exception.Message)") }
  }
  if ($failures.Count -gt 0) {
    $failures | ForEach-Object { Write-Host "::error::revoke: $_" }
    exit 1
  }
  Write-Host 'Revoked: no sandbox install, no conformance user or launcher, no installed component.'
}

try {
  switch ($Mode) {
    'setup' { Invoke-Setup }
    'run' { Invoke-Run }
    'inner' { Invoke-Inner }
    'revoke' { Invoke-Revoke }
    'squat' { Invoke-Squat }
  }
} catch {
  Write-Host "::error::shell-conformance-windows $Mode`: $($_.Exception.Message)"
  exit 1
}
