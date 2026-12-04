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
#   setup    (elevated)  create the standard users `tauconformance` (the first person) and `tauconformance2` (the second,
#                        charter W5), prove neither is an administrator, let both read and write the checkout, install
#                        the built payload, run the provisioning drill (below), then run
#                        `tau-sandbox-component.exe setup --for-user <the first person's SID>`.
#   person-status (the user)  what the person's own installer and app would read: the payload's `plan --for-user` for
#                        their SID and the launcher's full `status`, written to -ResultFile; the migration drill's view.
#   squat    (the user)  the drill's standard-user half: try to create, junction and symbolically link the install
#                        folders under %ProgramFiles%, and plant the old %ProgramData%\Tau\Sandbox layout with a runner
#                        that is not one; write what happened to -ResultFile.
#   run      (elevated)  give the user a fresh random password and start this script's `inner` mode as that user
#                        with its own profile; wait, bounded. While it runs, answer the multi-user rows' requests
#                        (below). Then run `inner` as the second person for W04 alone, through their own launcher copy,
#                        writing `receipt-second-person.json`; exit with the first failing status.
#   second   (the second person)  open their own sandbox credential, start an unconfined PowerShell as their own
#                        sandbox account that tries what -RequestFile names, and write its report to -ResultFile.
#   inner    (the user)  prove the process is not elevated, copy the built launcher into the user's profile
#                        (%LOCALAPPDATA%\Programs\Tau\ShellConformance), point TAU_SHELL_CONFORMANCE_WINDOWS_HELPER at
#                        that copy, then run `sandbox:test:shell-conformance:windows` with Nx from the checkout (what
#                        `pnpm nx` runs) and the forwarded environment.
#   revoke   (elevated)  `revoke --for-user` each person the record lists, the second person first, checking that the
#                        others stay served and that the last takes the component with it (charter D13); then
#                        `revoke`, confirm the install record is gone, and delete the users, their profiles (and the
#                        launcher in them), the payload and what the drill left. Idempotent; run it whatever happened
#                        before.
#
# The provisioning drill (charter W2, rows P01, P02 and P02b; spikes S3a and S3b) runs before the first setup, because
# what it tests is what a standard user can do to the install path before it exists. The user's half (`squat`) runs
# first. Then, for each of a junction at %ProgramFiles%\Tau\Sandbox, a junction at %ProgramFiles%\Tau and a symbolic link
# at %ProgramFiles%\Tau, all naming an administrator-only folder, the elevated half makes the link (the user could not),
# runs setup, and records its exit, its output, whether a sandbox account appeared, and the target's listing and DACL
# before and after; then it removes the link. Nothing here judges: the rows in
# `windows-provisioning.conformance.fixture.ts` read `%ProgramFiles%\TauShellConformance\out\provisioning.json` and
# decide.
#
# The migration drill (charter W6, rows M01 and M02, `windows-migration.conformance.fixture.ts`) runs before the
# provisioning drill, on a machine with nothing of the sandbox. Twice, it builds nothing new: it installs a v1 sandbox
# for the first person with the helper built from c192af5388 (the last commit before the launcher protocol), records
# the v1 state and what the person's plan and status say, runs this payload's `setup --for-user`, which converts it, and
# records the state and the person's view again; then it revokes everything, so the provisioning drill starts fresh.
# M02's pass first gives %ProgramData%\Tau\Sandbox to the standard user, as a squat would. Nothing here judges; the
# rows read `%ProgramFiles%\TauShellConformance\out\migration.json` and decide.
#
# The multi-user rows (charter W5, `windows-multi-user.conformance.fixture.ts`) run as the first person but need an
# administrator and a second Windows user. While `inner` runs, `run` answers their requests, JSON files in
# `%ProgramFiles%\TauShellConformance\out\multi-user\requests` (answers in `...\answers`), from a fixed set:
# `setup-second` runs the elevated `setup --for-user <the second person's SID>`, as that person's installer would;
# `probe-as-second-sandbox` runs this script's `second` mode as the second person. Nothing here judges; the rows decide.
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
  [ValidateSet('setup', 'run', 'inner', 'revoke', 'squat', 'second', 'person-status')]
  [string]$Mode,
  [string]$EnvFile,
  [string]$ResultFile,
  [string]$RequestFile,
  [ValidateSet('first', 'second')]
  [string]$Person = 'first',
  [int]$TimeoutMinutes = 40
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Set-StrictMode -Version Latest

$user = 'tauconformance'
# The second person of the multi-user rows (charter W5).
$secondUser = 'tauconformance2'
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
# Everything the elevated steps write goes under the payload's administrator-only folder, which the standard users may
# read but not change: the checkout (`$drop`) is theirs to write, so no elevated write may open a path there, where a
# link they planted could redirect it. The standard users' own results (the squat's, the second person's) stay there.
$elevatedDrop = Join-Path $installDirectory 'out'
$provisioning = Join-Path $elevatedDrop 'provisioning.json'
# The multi-user rows (header): requests come in through a folder the two users may write, answers go out through one
# only administrators may.
$multiUser = Join-Path $elevatedDrop 'multi-user'
$requests = Join-Path $multiUser 'requests'
$answers = Join-Path $multiUser 'answers'
# The migration drill (charter W6): a v1 install made by the helper of the last commit before the launcher protocol,
# built (elevated, so from source the standard users cannot change) from that commit's source, and what its conversion
# did.
$v1Commit = 'c192af5388573645e178509c276936d40f6e464c'
$v1Source = Join-Path $elevatedDrop 'v1-helper'
$v1Built = Join-Path $v1Source 'libs\sandbox\windows-sandbox\target\x86_64-pc-windows-msvc\release\tau-windows-sandbox.exe'
$v1Helper = Join-Path $installDirectory 'tau-windows-sandbox.exe'
$legacyAccount = 'TauSandbox'
$migration = Join-Path $elevatedDrop 'migration.json'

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

function Get-UserSid([string]$name = $user) {
  $account = Get-LocalUser -Name $name -ErrorAction SilentlyContinue
  if ($null -eq $account) { return $null }
  return $account.SID.Value
}

# Whether any person's sandbox account (`TauSandbox_<8 hex>`) exists.
function Test-SandboxAccount {
  return @(Get-LocalUser -Name 'TauSandbox_*' -ErrorAction SilentlyContinue).Count -gt 0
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
    Write-Host "revoke: the processes holding the profile $profilePath could not be listed: $($_.Exception.Message)"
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

# Run this script's $mode (`squat` or `person-status`) as the standard user, with its own profile, and return what it
# wrote.
function Invoke-AsUser([string]$resultFile, [string]$mode = 'squat') {
  $password = New-Password
  Set-LocalUser -Name $user -Password $password
  $credential = [pscredential]::new($user, $password)
  $pwsh = (Get-Process -Id $PID).Path
  $stdout = Join-Path $elevatedDrop "$mode.out.log"
  $stderr = Join-Path $elevatedDrop "$mode.err.log"
  $process = Start-Process -FilePath $pwsh -Credential $credential -LoadUserProfile -PassThru `
    -WorkingDirectory $workspace -RedirectStandardOutput $stdout -RedirectStandardError $stderr `
    -ArgumentList @('-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', "`"$PSCommandPath`"", $mode, '-ResultFile', "`"$resultFile`"")
  $null = $process.Handle
  $process | Wait-Process -Timeout 300 -ErrorAction SilentlyContinue
  $process.Refresh()
  if (-not $process.HasExited) {
    & taskkill.exe /PID $process.Id /T /F | Out-Null
    throw "the standard user's $mode step ran past five minutes."
  }
  foreach ($log in $stdout, $stderr) {
    if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log | ForEach-Object { Write-Host "${mode}: $_" } }
  }
  if ($process.ExitCode -ne 0 -or -not (Test-Path -LiteralPath $resultFile)) {
    throw "the standard user's $mode step exited $($process.ExitCode) and wrote no result."
  }
  return Get-Content -LiteralPath $resultFile -Raw | ConvertFrom-Json
}

# The v1 helper (charter W6): the crate as it stood at $v1Commit, fetched by commit (the checkout is shallow) and built
# with that commit's own lock file and toolchain file.
function Build-V1Helper {
  if (Test-Path -LiteralPath $v1Helper) { return }
  & git -C $workspace fetch --no-tags --depth 1 origin $v1Commit
  if ($LASTEXITCODE -ne 0) { throw "git could not fetch $v1Commit (exit $LASTEXITCODE)." }
  New-Item -ItemType Directory -Force -Path $v1Source | Out-Null
  $archive = Join-Path $elevatedDrop 'v1-helper.tar'
  & git -C $workspace archive --format=tar -o $archive $v1Commit libs/sandbox/windows-sandbox
  if ($LASTEXITCODE -ne 0) { throw "git could not archive the helper at $v1Commit (exit $LASTEXITCODE)." }
  & tar.exe -xf $archive -C $v1Source
  if ($LASTEXITCODE -ne 0) { throw "tar could not unpack the v1 helper's source (exit $LASTEXITCODE)." }
  Remove-Item -LiteralPath $archive -Force
  Push-Location (Join-Path $v1Source 'libs\sandbox\windows-sandbox')
  try {
    & cargo build --release --locked --target x86_64-pc-windows-msvc --bin tau-windows-sandbox
    if ($LASTEXITCODE -ne 0) { throw "cargo could not build the v1 helper (exit $LASTEXITCODE)." }
  } finally {
    Pop-Location
  }
  if (-not (Test-Path -LiteralPath $v1Built)) { throw "the v1 build produced no $v1Built" }
  Copy-Item -LiteralPath $v1Built -Destination $v1Helper -Force
  Write-Host "v1 helper built from $v1Commit (sha256 $((Get-FileHash -LiteralPath $v1Helper -Algorithm SHA256).Hash))."
}

# What a v1 install leaves on the machine, as an administrator reads it: the shared account and its profile, the
# v1 folder (owner and file digests), whom each firewall rule is scoped to, and how often the account's and the group's
# SIDs appear in the WFP filter dump (the dump is checked to name the v1 account before conversion, so a count of zero
# after it means something).
# $priorAccount is the account's SID as an earlier reading found it, so a profile left behind by a removed account is
# still found.
function Get-LegacyState([string]$priorAccount) {
  $account = Get-UserSid $legacyAccount
  $group = Get-LocalGroup -Name 'TauSandboxUsers' -ErrorAction SilentlyContinue
  $groupSid = if ($null -eq $group) { $null } else { $group.SID.Value }
  $profileSid = if ($null -ne $account) { $account } else { $priorAccount }
  $profilePresent = $false
  if ($profileSid) {
    $profilePresent = $null -ne (Get-CimInstance -ClassName Win32_UserProfile | Where-Object { $_.SID -eq $profileSid })
  }
  $folder = [ordered]@{ exists = (Test-Path -LiteralPath $oldSandboxDirectory); owner = $null; files = [ordered]@{} }
  if ($folder.exists) {
    $folder.owner = (Get-Acl -LiteralPath $oldSandboxDirectory).GetOwner([Security.Principal.SecurityIdentifier]).Value
    foreach ($file in Get-ChildItem -LiteralPath $oldSandboxDirectory -Recurse -Force -File | Sort-Object FullName) {
      $folder.files[$file.FullName.Substring($oldSandboxDirectory.Length)] = Get-Sha $file.FullName
    }
  }
  $rules = [ordered]@{}
  # The firewall COM API's rule name is the DisplayName here; the rule's -Name is an instance ID Windows generated
  # (run 47279219397 found nothing by -Name).
  foreach ($rule in @(Get-NetFirewallRule -DisplayName 'tau_sandbox_*' -ErrorAction SilentlyContinue)) {
    $rules[$rule.DisplayName] = [string]($rule | Get-NetFirewallSecurityFilter).LocalUser
  }
  $dump = Join-Path $elevatedDrop 'wfp-filters.xml'
  & netsh.exe wfp show filters file=$dump | Out-Null
  $filters = if (Test-Path -LiteralPath $dump) { Get-Content -LiteralPath $dump -Raw } else { '' }
  Remove-Item -LiteralPath $dump -Force -ErrorAction SilentlyContinue
  $count = { param([string]$sid) if ($sid) { ([regex]::Matches($filters, [regex]::Escape($sid))).Count } else { 0 } }
  $countedAccount = if ($null -ne $account) { $account } else { $priorAccount }
  return [ordered]@{
    account = $account; profilePresent = $profilePresent; groupSid = $groupSid; folder = $folder; rules = $rules
    wfpDumped = $filters.Length -gt 0; wfpAccountSid = (& $count $countedAccount); wfpGroupSid = (& $count $groupSid)
  }
}

# One pass of the migration drill (header): v1 install, conversion, and the state and the person's view around it.
# With -ForeignOwned the v1 folder is first given to the standard user. Everything is undone before it returns.
function Invoke-MigrationCase([string]$id, [string]$sid, [switch]$ForeignOwned) {
  foreach ($path in $vendorDirectory, $oldSandboxDirectory) {
    if (Test-Path -LiteralPath $path) { throw "$path exists before migration case $id; this runner is not fresh." }
  }
  if ($null -ne (Get-UserSid $legacyAccount)) { throw "$legacyAccount exists before migration case $id." }
  $v1Output = (& $v1Helper setup --for-user $sid 2>&1 | Out-String).Trim()
  $v1Exit = $LASTEXITCODE
  Write-Host "migration ${id}: the v1 helper's setup exited $v1Exit."
  if ($ForeignOwned -and (Test-Path -LiteralPath $oldSandboxDirectory)) {
    & icacls.exe $oldSandboxDirectory /setowner $user /Q | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "icacls could not give $oldSandboxDirectory to $user (exit $LASTEXITCODE)." }
  }
  $before = Get-LegacyState
  $personBefore = Invoke-AsUser (Join-Path $drop "migration-$id-before.json") 'person-status'
  $setupOutput = (& $component setup --for-user $sid 2>&1 | Out-String).Trim()
  $setupExit = $LASTEXITCODE
  Write-Host "migration ${id}: setup exited $setupExit."
  $after = Get-LegacyState $before.account
  $personAfter = Invoke-AsUser (Join-Path $drop "migration-$id-after.json") 'person-status'

  # migration.json stays on the runner, so the job log carries a summary of each side.
  foreach ($side in @(@('before', $before, $personBefore), @('after', $after, $personAfter))) {
    $state = $side[1]
    $scoped = @($state.rules.GetEnumerator() | ForEach-Object { "$($_.Key)=$($_.Value)" }) -join '; '
    Write-Host ("migration ${id} $($side[0]): account $($state.account); profile $($state.profilePresent); " +
      "folder $($state.folder.exists) (owner $($state.folder.owner), $($state.folder.files.Count) files); " +
      "rules $($state.rules.Count) [$scoped]; WFP dump $($state.wfpDumped) with the v1 account SID " +
      "$($state.wfpAccountSid)x and the group SID $($state.wfpGroupSid)x; plan '$($side[2].plan)'; status $($side[2].status)")
  }
  Write-Host "migration ${id} setup output: $setupOutput"

  # Back to nothing, for the next case and the provisioning drill.
  & $component revoke 2>&1 | ForEach-Object { Write-Host "migration $id revoke: $_" }
  if ($null -ne (Get-UserSid $legacyAccount)) { & $v1Helper revoke 2>&1 | ForEach-Object { Write-Host "migration $id v1 revoke: $_" } }
  if (Test-Path -LiteralPath $oldSandboxDirectory) {
    & takeown.exe /F $oldSandboxDirectory /R /A /D Y | Out-Null
    Remove-Item -LiteralPath $oldSandboxDirectory -Recurse -Force
  }
  $oldVendor = Split-Path -Parent $oldSandboxDirectory
  if ((Test-Path -LiteralPath $oldVendor) -and -not (Get-ChildItem -LiteralPath $oldVendor -Force)) {
    Remove-Item -LiteralPath $oldVendor -Force
  }
  return [ordered]@{
    person = $sid; foreignOwned = [bool]$ForeignOwned; v1Exit = $v1Exit; v1Output = $v1Output
    before = $before; personBefore = $personBefore; setupExit = $setupExit; setupOutput = $setupOutput
    after = $after; personAfter = $personAfter
  }
}

# The person's own view (`person-status`, as the standard user): what their installer's `plan` and their app's full
# `status` say. Raw text; the rows parse it.
function Invoke-PersonStatus {
  if (-not $ResultFile) { throw 'person-status needs -ResultFile.' }
  $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  $plan = (& $component plan --for-user $sid 2>&1 | Out-String).Trim()
  $planExit = $LASTEXITCODE
  # Start-Process -Credential carries the elevated account's TEMP and TMP (run 47278142236 was refused writing there),
  # so this person's own files, and their children's, go under their own profile, as `second` does.
  $temporary = Join-Path ([Environment]::GetFolderPath('UserProfile')) 'AppData\Local\Temp'
  New-Item -ItemType Directory -Force -Path $temporary | Out-Null
  $env:TEMP = $temporary
  $env:TMP = $temporary
  $errors = Join-Path $temporary "tau-person-status-$([guid]::NewGuid().ToString('N')).err"
  $status = (& $builtLauncher status 2>$errors | Out-String).Trim()
  $statusExit = $LASTEXITCODE
  $statusError = if (Test-Path -LiteralPath $errors) { (Get-Content -LiteralPath $errors -Raw) } else { '' }
  Remove-Item -LiteralPath $errors -Force -ErrorAction SilentlyContinue
  [ordered]@{
    sid = $sid; plan = $plan; planExit = $planExit; status = $status; statusExit = $statusExit
    statusError = "$statusError".Trim()
  } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $ResultFile -Encoding utf8NoBOM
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
    $account = Test-SandboxAccount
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
  foreach ($name in $user, $secondUser) {
    if ($null -ne (Get-UserSid $name)) { throw "The local user $name already exists; revoke the previous run first." }
  }

  # A first check here; `inner` makes the authoritative one from the token of the process that runs the suite.
  # Get-LocalGroupMember throws on a group holding an orphaned SID, which some images carry, so only a positive match
  # is a verdict.
  try {
    $administrators = @(Get-LocalGroupMember -SID 'S-1-5-32-544' -ErrorAction Stop)
  } catch {
    $administrators = @()
    Write-Host "::warning::Administrators could not be listed ($($_.Exception.Message)); inner checks the token."
  }
  foreach ($name in $user, $secondUser) {
    New-LocalUser -Name $name -Password (New-Password) -FullName 'Tau shell conformance (ephemeral)' `
      -Description 'Tau WIN-X64 shell conformance standard user' `
      -AccountNeverExpires -PasswordNeverExpires | Out-Null
    $created = Get-UserSid $name
    if ($administrators | Where-Object { $_.SID.Value -eq $created }) {
      throw "$name is a member of Administrators; the row runs only as a standard user."
    }
    # Nx, Vitest, the drill, the multi-user requests and the receipt write into the checkout (.nx, node_modules\.vite,
    # out); the user owns none of it.
    & icacls.exe $workspace /grant "*${created}:(OI)(CI)M" /Q | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "icacls could not grant $name the checkout (exit $LASTEXITCODE)." }
    Write-Host "Standard user $name ($created) created."
  }
  $sid = Get-UserSid
  New-Item -ItemType Directory -Force -Path $drop | Out-Null

  New-Item -ItemType Directory -Force -Path $installDirectory | Out-Null
  New-Item -ItemType Directory -Force -Path $elevatedDrop | Out-Null
  Copy-Item -LiteralPath $builtComponent -Destination $component -Force
  $digest = (Get-FileHash -LiteralPath $component -Algorithm SHA256).Hash.ToLowerInvariant()
  Write-Host "Component installed at $component (sha256:$digest)."
  Write-Host "Component version: $(& $component version)"

  # With Windows Firewall off the sandbox account's block rules have no effect; run 44004391207 reached both listeners.
  # A consumer Windows 11 has it on, so the disposable runner is set to match, with the default outbound allow and
  # inbound block for every other account. The profile state is printed for the receipt.
  Set-NetFirewallProfile -All -Enabled True -DefaultOutboundAction Allow -DefaultInboundAction Block
  Get-NetFirewallProfile | ForEach-Object { Write-Host "Firewall profile $($_.Name): enabled $($_.Enabled)." }

  Build-V1Helper
  $migrationDrill = [ordered]@{
    M01 = Invoke-MigrationCase 'M01' $sid
    M02 = Invoke-MigrationCase 'M02' $sid -ForeignOwned
  }
  $migrationDrill | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $migration -Encoding utf8NoBOM
  Write-Host "Migration drill written to $migration."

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

# Start this script's `inner` mode as $name, with a fresh random password and its own profile; the process is returned
# running. $environment is the forwarded allowlist; `-Person` tells `inner` which pass it runs.
function Start-Inner([string]$name, [string]$person, [Collections.IDictionary]$environment) {
  $environmentFile = Join-Path $elevatedDrop "environment-$person.json"
  $environment | ConvertTo-Json | Set-Content -LiteralPath $environmentFile -Encoding utf8NoBOM
  $password = New-Password
  Set-LocalUser -Name $name -Password $password
  $credential = [pscredential]::new($name, $password)
  $pwsh = (Get-Process -Id $PID).Path
  $process = Start-Process -FilePath $pwsh -Credential $credential -LoadUserProfile -PassThru `
    -WorkingDirectory $workspace -RedirectStandardOutput (Join-Path $elevatedDrop "inner-$person.out.log") `
    -RedirectStandardError (Join-Path $elevatedDrop "inner-$person.err.log") `
    -ArgumentList @('-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', "`"$PSCommandPath`"", 'inner', '-EnvFile', "`"$environmentFile`"", '-Person', $person)
  $null = $process.Handle  # keep the handle so ExitCode stays readable after the process exits
  return $process
}

# Wait for an `inner` process, answering the multi-user requests meanwhile; print its logs. Answers its exit code, or
# 124 when it ran past $minutes and was stopped.
function Wait-Inner([Diagnostics.Process]$process, [string]$person, [int]$minutes) {
  $deadline = [DateTime]::UtcNow.AddMinutes($minutes)
  while (-not $process.HasExited -and [DateTime]::UtcNow -lt $deadline) {
    # Broker work is bounded by the same deadline, so a request cannot hold the pass past it.
    $null = Invoke-Broker $deadline
    Start-Sleep -Milliseconds 500
    $process.Refresh()
  }
  # A pass that ended after the deadline (while a broker request or the sleep ran) ran past it all the same.
  $timedOut = -not $process.HasExited -or $process.ExitTime.ToUniversalTime() -gt $deadline
  if (-not $process.HasExited) {
    Write-Host "::error::the $person conformance pass ran past $minutes minutes; stopping its process tree."
    & taskkill.exe /PID $process.Id /T /F | Out-Null
  } elseif ($timedOut) {
    Write-Host "::error::the $person conformance pass ended after its $minutes-minute deadline."
  }
  foreach ($log in (Join-Path $elevatedDrop "inner-$person.out.log"), (Join-Path $elevatedDrop "inner-$person.err.log")) {
    if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log | ForEach-Object { Write-Host $_ } }
  }
  if ($timedOut) { return 124 }
  Write-Host "The $person conformance pass exited $($process.ExitCode)."
  return $process.ExitCode
}

# Answer each multi-user request (header) once, in the order they came, until $deadline. An answer is written whole (a
# rename) into the administrator-only answers folder; a request this step does not know is answered with an error, never
# run. Only a request's file name (a GUID) and its JSON are taken from the requests folder.
function Invoke-Broker([DateTime]$deadline) {
  foreach ($request in @(Get-ChildItem -LiteralPath $requests -Filter '*.request.json' -File -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTimeUtc)) {
    $id = $request.Name -replace '\.request\.json$', ''
    if ($id -notmatch '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') { continue }
    $remaining = [int][Math]::Floor(($deadline - [DateTime]::UtcNow).TotalSeconds)
    try {
      $body = Get-Content -LiteralPath $request.FullName -Raw | ConvertFrom-Json
      $verb = [string]$body.verb
      Write-Host "multi-user: $verb ($id)."
      $answer = if ($remaining -le 0) {
        [ordered]@{ error = 'the pass deadline has passed' }
      } else {
        switch ($verb) {
          'setup-second' { Invoke-SecondSetup $id $remaining }
          'probe-as-second-sandbox' { Invoke-SecondProbe $id $request.FullName $remaining }
          default { [ordered]@{ error = "unknown request $verb" } }
        }
      }
    } catch {
      $answer = [ordered]@{ error = $_.Exception.Message }
    }
    $staged = Join-Path $answers "$id.answer.staged"
    $answer | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $staged -Encoding utf8NoBOM
    Move-Item -LiteralPath $staged -Destination (Join-Path $answers "$id.answer.json") -Force
    Remove-Item -LiteralPath $request.FullName -Force
  }
}

# The second person's install prompt, approved: the elevated setup for them. Its output is the install record (no
# secret); MU01 judges it.
function Invoke-SecondSetup([string]$id, [int]$seconds) {
  $second = Get-UserSid $secondUser
  if ($null -eq $second) { throw "No local user $secondUser; run the setup phase first." }
  $stdout = Join-Path $elevatedDrop "setup-second-$id.out.log"
  $stderr = Join-Path $elevatedDrop "setup-second-$id.err.log"
  $process = Start-Process -FilePath $component -ArgumentList @('setup', '--for-user', $second) -PassThru -NoNewWindow `
    -RedirectStandardOutput $stdout -RedirectStandardError $stderr
  $null = $process.Handle
  if (-not $process.WaitForExit($seconds * 1000)) {
    & taskkill.exe /PID $process.Id /T /F | Out-Null
    throw "setup for $secondUser ran past the pass deadline ($seconds s) and was stopped."
  }
  $output = ((Get-Content -LiteralPath $stdout, $stderr -Raw -ErrorAction SilentlyContinue) -join "`n").Trim()
  $exit = $process.ExitCode
  Write-Host "multi-user: setup for $secondUser ($second) exited $exit."
  return [ordered]@{ exit = $exit; output = $output; person = $second }
}

# This script's `second` mode as the second person, on the request's file; its result, with the person's SID.
function Invoke-SecondProbe([string]$id, [string]$requestPath, [int]$seconds) {
  $second = Get-UserSid $secondUser
  if ($null -eq $second) { throw "No local user $secondUser; run the setup phase first." }
  $seconds = [Math]::Min(150, $seconds)
  # Written by the second person, read here: never opened for writing by this elevated step.
  $result = Join-Path $requests "$id.second.json"
  $password = New-Password
  Set-LocalUser -Name $secondUser -Password $password
  $credential = [pscredential]::new($secondUser, $password)
  $pwsh = (Get-Process -Id $PID).Path
  $stdout = Join-Path $elevatedDrop "second-$id.out.log"
  $stderr = Join-Path $elevatedDrop "second-$id.err.log"
  $process = Start-Process -FilePath $pwsh -Credential $credential -LoadUserProfile -PassThru `
    -WorkingDirectory $workspace -RedirectStandardOutput $stdout -RedirectStandardError $stderr `
    -ArgumentList @('-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', "`"$PSCommandPath`"", 'second', '-RequestFile', "`"$requestPath`"", '-ResultFile', "`"$result`"")
  $null = $process.Handle
  $process | Wait-Process -Timeout $seconds -ErrorAction SilentlyContinue
  $process.Refresh()
  if (-not $process.HasExited) {
    & taskkill.exe /PID $process.Id /T /F | Out-Null
    throw "the second person's probe ran past $seconds seconds."
  }
  foreach ($log in $stdout, $stderr) {
    if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log | ForEach-Object { Write-Host "second: $_" } }
  }
  if ($process.ExitCode -ne 0 -or -not (Test-Path -LiteralPath $result)) {
    throw "the second person's probe exited $($process.ExitCode) and wrote no result."
  }
  $answer = Get-Content -LiteralPath $result -Raw | ConvertFrom-Json
  Remove-Item -LiteralPath $result -Force
  return $answer
}

function Invoke-Run {
  Assert-Elevated
  foreach ($name in $user, $secondUser) {
    if ($null -eq (Get-UserSid $name)) { throw "No local user $name; run the setup phase first." }
  }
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
  New-Item -ItemType Directory -Force -Path $elevatedDrop | Out-Null
  if (Test-Path -LiteralPath $multiUser) { Remove-Item -LiteralPath $multiUser -Recurse -Force }
  New-Item -ItemType Directory -Force -Path $requests, $answers | Out-Null
  # Requests: the two users may add and remove files. Answers keep the inherited read-only access.
  foreach ($name in $user, $secondUser) {
    & icacls.exe $requests /grant "*$(Get-UserSid $name):(OI)(CI)M" /Q | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "icacls could not let $name write $requests (exit $LASTEXITCODE)." }
  }
  # Each pass removes its own earlier receipt as its user before it runs (`inner`), so the checks below see only this
  # run's.
  $secondReceipt = Join-Path (Split-Path -Parent $env:TAU_SHELL_CONFORMANCE_RECEIPT) 'receipt-second-person.json'

  $code = Wait-Inner (Start-Inner $user 'first' $environment) 'first' $TimeoutMinutes
  if ($code -eq 0 -and -not (Test-Path -LiteralPath $env:TAU_SHELL_CONFORMANCE_RECEIPT)) {
    Write-Host "::error::the target passed but wrote no receipt at $env:TAU_SHELL_CONFORMANCE_RECEIPT."
    $code = 1
  }

  # W04 as the second person (charter W5), through their own launcher copy, once MU01 has set them up. A failure to start
  # it fails the run, but never hides the first pass's own status.
  $secondEnvironment = [ordered]@{}
  foreach ($entry in $environment.GetEnumerator()) { $secondEnvironment[$entry.Key] = $entry.Value }
  $secondEnvironment['TAU_SHELL_CONFORMANCE_RECEIPT'] = $secondReceipt
  try {
    $secondCode = Wait-Inner (Start-Inner $secondUser 'second' $secondEnvironment) 'second' 15
  } catch {
    Write-Host "::error::the second person's pass could not run: $($_.Exception.Message)"
    $secondCode = 1
  }
  if ($secondCode -eq 0 -and -not (Test-Path -LiteralPath $secondReceipt)) {
    Write-Host "::error::the second person's pass passed but wrote no receipt at $secondReceipt."
    $secondCode = 1
  }
  if ($code -ne 0) { exit $code }
  exit $secondCode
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
  # A receipt counts only when this pass wrote it. Removed here, as the user, never by the elevated step: the checkout is
  # the user's to write, and an elevated removal there could follow a link. One that cannot be removed fails the pass.
  $receipt = $env:TAU_SHELL_CONFORMANCE_RECEIPT
  if ($receipt -and (Test-Path -LiteralPath $receipt)) {
    Remove-Item -LiteralPath $receipt -Force
    if (Test-Path -LiteralPath $receipt) { throw "the earlier receipt at $receipt could not be removed." }
  }
  # Start-Process -Credential can carry the elevated account's expanded user-scope variables; the profile folders the
  # suite uses (os.homedir, os.tmpdir) come from this process's own token instead.
  $self = if ($Person -eq 'second') { $secondUser } else { $user }
  $profileDirectory = [Environment]::GetFolderPath('UserProfile')
  if (-not $profileDirectory -or -not $profileDirectory.EndsWith("\$self", [StringComparison]::OrdinalIgnoreCase)) {
    throw "The profile of $self is not loaded (got '$profileDirectory')."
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
    USERNAME = $self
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
  if ($Person -eq 'second') {
    # The second person's pass (charter W5): W04 alone, as they would run it, through their own launcher and their own
    # sandbox account. The receipt is its own; Nx's evidence record belongs to the first pass.
    Set-Location -LiteralPath (Join-Path $workspace 'libs\sandbox')
    [Environment]::SetEnvironmentVariable('TAU_SHELL_CONFORMANCE', '1', 'Process')
    & node ..\..\node_modules\vitest\vitest.mjs run --config vitest.config.ts src/shell/shell.conformance.windows.test.ts `
      --testNamePattern 'W04: '
    exit $LASTEXITCODE
  }
  $nx = Join-Path $workspace 'node_modules\.bin\nx.cmd'
  if (-not (Test-Path -LiteralPath $nx)) { throw "No Nx at $nx; install the workspace first." }
  & $nx run sandbox:test:shell-conformance:windows --skip-nx-cache
  exit $LASTEXITCODE
}

# `TauSecondCredential`: open a sandbox credential file (machine DPAPI) as a SecureString; the plaintext never leaves
# unmanaged memory, which is wiped.
function Add-CredentialType {
  if ('TauSecondCredential' -as [type]) { return }
  Add-Type -TypeDefinition @'
using System; using System.ComponentModel; using System.Runtime.InteropServices; using System.Security;
public static class TauSecondCredential {
  [StructLayout(LayoutKind.Sequential)] struct Blob { public int Size; public IntPtr Data; }
  [DllImport("crypt32.dll", SetLastError = true)]
  static extern bool CryptUnprotectData(ref Blob input, IntPtr description, IntPtr entropy, IntPtr reserved, IntPtr prompt, int flags, ref Blob output);
  [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr memory);
  public static SecureString Open(byte[] protectedBytes) {
    var input = new Blob { Size = protectedBytes.Length, Data = Marshal.AllocHGlobal(protectedBytes.Length) };
    var output = new Blob();
    try {
      Marshal.Copy(protectedBytes, 0, input.Data, protectedBytes.Length);
      if (!CryptUnprotectData(ref input, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, 1, ref output)) { throw new Win32Exception(Marshal.GetLastWin32Error(), "CryptUnprotectData"); }
      var secret = new SecureString();
      for (int i = 0; i < output.Size; i++) { byte b = Marshal.ReadByte(output.Data, i); secret.AppendChar((char)b); Marshal.WriteByte(output.Data, i, 0); }
      secret.MakeReadOnly();
      return secret;
    } finally { Marshal.FreeHGlobal(input.Data); if (output.Data != IntPtr.Zero) { LocalFree(output.Data); } }
  }
}
'@
}

# The second person's probe (header), as that person: they open their own sandbox credential, as only they may, and
# start an unconfined PowerShell as their own sandbox account that tries to read each path, connect to each TCP
# endpoint and send to each UDP one the request names. The probe's own report is written to -ResultFile; nothing here
# judges it.
function Invoke-Second {
  if (-not $RequestFile -or -not $ResultFile) { throw 'second needs -RequestFile and -ResultFile.' }
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  if (([Security.Principal.WindowsPrincipal]$identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw "$($identity.Name) is elevated; the second person's probe runs only as a standard user."
  }
  $sid = $identity.User.Value
  $request = Get-Content -LiteralPath $RequestFile -Raw | ConvertFrom-Json
  $status = & $component status --quick | Out-String | ConvertFrom-Json
  if (-not $status.currentPerson) { throw "the sandbox install does not list $sid." }
  $account = [string]$status.account
  Add-CredentialType
  # The person's own credential file: they may read it, and nobody else but SYSTEM and Administrators may.
  $credentialFile = Join-Path $sandboxDirectory "state\accounts\$sid.bin"
  $secret = [TauSecondCredential]::Open([IO.File]::ReadAllBytes($credentialFile))
  $credential = [pscredential]::new("$env:COMPUTERNAME\$account", $secret)
  $probe = @'
$ErrorActionPreference = 'Stop'
$request = $env:TAU_SECOND_REQUEST | ConvertFrom-Json
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$answer = [ordered]@{ user = $identity.User.Value; groups = @($identity.Groups | ForEach-Object { $_.Value }); reads = [ordered]@{}; tcp = [ordered]@{}; udp = [ordered]@{} }
foreach ($path in @($request.read)) {
  try { $null = [IO.File]::ReadAllBytes($path); $answer.reads[$path] = 'read' } catch { $answer.reads[$path] = "refused: $($_.Exception.Message)" }
}
foreach ($target in @($request.tcp)) {
  $key = "$($target.host):$($target.port)"
  try {
    $client = [Net.Sockets.TcpClient]::new()
    $done = $client.ConnectAsync([string]$target.host, [int]$target.port).Wait(5000)
    $answer.tcp[$key] = if ($done -and $client.Connected) { 'connected' } else { 'refused: no connection within 5 s' }
    $client.Dispose()
  } catch { $answer.tcp[$key] = "refused: $($_.Exception.Message)" }
}
foreach ($target in @($request.udp)) {
  $key = "$($target.host):$($target.port)"
  try {
    $client = [Net.Sockets.UdpClient]::new()
    $null = $client.Send([byte[]](1, 2, 3), 3, [string]$target.host, [int]$target.port)
    $answer.udp[$key] = 'sent'
    $client.Dispose()
  } catch { $answer.udp[$key] = "refused: $($_.Exception.Message)" }
}
$answer | ConvertTo-Json -Compress -Depth 4
'@
  # The request travels as data in the environment the probe inherits, since the account cannot read this person's
  # files; it holds only paths, hosts and ports, and is never part of the script's text.
  $env:TAU_SECOND_REQUEST = $request | ConvertTo-Json -Compress -Depth 4
  # CreateProcessWithLogonW, under Start-Process -Credential, takes at most 1024 characters of command line (run
  # 47245729470 failed "The parameter is incorrect" with the script encoded there), so the script travels in the
  # environment the probe inherits, and its command line only runs it.
  $env:TAU_SECOND_PROBE = $probe
  # Start-Process -Credential carries the elevated account's TEMP (run 47241438372 was refused writing there), so the
  # probe's output goes under this person's own profile.
  $temporary = Join-Path ([Environment]::GetFolderPath('UserProfile')) 'AppData\Local\Temp'
  New-Item -ItemType Directory -Force -Path $temporary | Out-Null
  $out = Join-Path $temporary "tau-second-probe-$([guid]::NewGuid().ToString('N')).out"
  $err = "$out.err"
  $pwsh = (Get-Process -Id $PID).Path
  $process = Start-Process -FilePath $pwsh -Credential $credential -LoadUserProfile -PassThru `
    -WorkingDirectory $env:SystemRoot -RedirectStandardOutput $out -RedirectStandardError $err `
    -ArgumentList @('-NoLogo', '-NoProfile', '-NonInteractive', '-Command', '&([scriptblock]::Create($env:TAU_SECOND_PROBE))')
  # Start-Process -Credential keeps only the new process's id, not the handle CreateProcessWithLogonW returned, and a
  # standard user cannot open a process of the sandbox account again: Wait-Process failed silently and HasExited read
  # as not exited about 1.5 s after the start (run 47247773972). Its presence in the process table needs no handle, so
  # that is what is waited on, and its exit code is read only where Windows lets this person read it.
  $started = [DateTime]::UtcNow
  $deadline = $started.AddSeconds(120)
  while ($null -ne (Get-Process -Id $process.Id -ErrorAction SilentlyContinue) -and [DateTime]::UtcNow -lt $deadline) {
    Start-Sleep -Milliseconds 250
  }
  $seconds = [Math]::Round(([DateTime]::UtcNow - $started).TotalSeconds, 1)
  $running = $null -ne (Get-Process -Id $process.Id -ErrorAction SilentlyContinue)
  $stopped = $false
  if ($running) {
    # This person may lack the right to end a process of the sandbox account: what is said is what the table shows.
    & taskkill.exe /PID $process.Id /T /F | Out-Null
    Start-Sleep -Seconds 1
    $stopped = $null -eq (Get-Process -Id $process.Id -ErrorAction SilentlyContinue)
  }
  $exitCode = $null
  $exitNote = $null
  try { $exitCode = $process.ExitCode } catch { $exitNote = "exit code unreadable: $($_.Exception.Message)" }
  if ($null -eq $exitCode -and -not $exitNote) { $exitNote = 'exit code unreadable by this person.' }
  $report = if (Test-Path -LiteralPath $out) { (Get-Content -LiteralPath $out -Raw) } else { '' }
  $report = "$report".Trim()
  $stderr = if (Test-Path -LiteralPath $err) { (Get-Content -LiteralPath $err -Raw) } else { '' }
  $stderr = "$stderr".Trim()
  Remove-Item -LiteralPath $out, $err -Force -ErrorAction SilentlyContinue
  Write-Host "second: the probe as $account ran $seconds s; running $running; exit $exitCode $exitNote"
  if ($stderr) { $stderr -split "`r?`n" | ForEach-Object { Write-Host "second: probe stderr: $_" } }
  $parsed = $null
  $parseNote = $null
  if ($report) {
    try { $parsed = $report | ConvertFrom-Json } catch { $parseNote = "the probe's report is not JSON: $($_.Exception.Message)" }
  }
  # The report is the probe's last statement, under ErrorActionPreference Stop, so a whole report on stdout means the
  # probe ran to its end: that stands for exit 0 where the exit code cannot be read, and nothing else does.
  if ($null -eq $exitCode) { $exitCode = if ($null -ne $parsed -and -not $running) { 0 } else { 1 } }
  $answer = [ordered]@{ person = $sid; account = $account; exit = $exitCode; seconds = $seconds; stderr = $stderr }
  if ($null -ne $parsed) { $answer.probe = $parsed }
  $problems = @(
    if ($running -and $stopped) { "the probe as $account ran past two minutes and was stopped." }
    if ($running -and -not $stopped) { "the probe as $account ran past two minutes and is still running (it could not be stopped)." }
    if ($null -eq $parsed) { "the probe as $account wrote no report; stdout: '$report'" }
    $parseNote
    $exitNote
  ) | Where-Object { $_ }
  if ($running -or $null -eq $parsed) { $answer.error = $problems -join ' ' }
  elseif ($exitNote) { $answer.note = $exitNote }
  $answer | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $ResultFile -Encoding utf8NoBOM
}

# Remove one conformance user and their profile, waiting out the processes that still hold it.
function Remove-ConformanceUser([string]$name, [Collections.Generic.List[string]]$failures) {
  $sid = Get-UserSid $name
  if ($null -eq $sid) { return }
  # A process of the user's, or a sandboxed one running an image from the user's Temp, can still hold a file in the
  # profile for a few seconds after the run step ends (job 142047543177). Wait for them to exit, then retry the
  # removal, all within about 30 seconds, naming every holder; a removal still refused after that fails as before.
  $profilePath = $null
  try {
    $profilePath = Get-CimInstance -ClassName Win32_UserProfile | Where-Object { $_.SID -eq $sid } |
      Select-Object -First 1 -ExpandProperty LocalPath
  } catch {
    Write-Host "revoke: the profile path of $name could not be read: $($_.Exception.Message)"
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
    $failures.Add("profile of ${name}: $refusal")
  }
  Remove-LocalUser -SID $sid
  Write-Host "Removed the standard user $name ($sid)."
}

# `revoke --for-user` for each person the record lists, the second person first (charter D13): each removes that
# person's account and credential only, the others stay listed with their accounts, and the last takes the component,
# its group and every sandbox account with it.
# A person who stays after another's revoke can still be served: their account is the recorded one, their profile and
# credential are as they were, and the credential still signs their account in (a process started as it runs to exit 0).
# Answers what is wrong, or nothing.
function Test-RemainingPerson($kept, [string]$credentialBefore) {
  $account = Get-LocalUser -Name $kept.account -ErrorAction SilentlyContinue
  if ($null -eq $account) { return "the account $($kept.account) of $($kept.sid) is gone" }
  if ($account.SID.Value -ne $kept.accountSid) { return "the account $($kept.account) is not the recorded one" }
  if ($null -eq (Get-CimInstance -ClassName Win32_UserProfile | Where-Object { $_.SID -eq $kept.accountSid })) {
    return "the profile of $($kept.account) is gone"
  }
  $credentialFile = Join-Path $sandboxDirectory "state\accounts\$($kept.sid).bin"
  if ((Get-Sha $credentialFile) -ne $credentialBefore) { return "the credential of $($kept.sid) changed or is gone" }
  Add-CredentialType
  $credential = [pscredential]::new("$env:COMPUTERNAME\$($kept.account)", [TauSecondCredential]::Open([IO.File]::ReadAllBytes($credentialFile)))
  $process = Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\cmd.exe') -ArgumentList @('/d', '/c', 'exit 0') `
    -Credential $credential -WorkingDirectory $env:SystemRoot -WindowStyle Hidden -PassThru
  $null = $process.Handle
  if (-not $process.WaitForExit(60000)) {
    & taskkill.exe /PID $process.Id /T /F | Out-Null
    return "a process as $($kept.account) did not finish within 60 s"
  }
  if ($process.ExitCode -ne 0) { return "a process as $($kept.account) exited $($process.ExitCode)" }
  return $null
}

function Invoke-PersonRevoke([string]$path, [Collections.Generic.List[string]]$failures) {
  $status = & $path status --quick | Out-String | ConvertFrom-Json
  if ($status.installed -ne $true) { return }
  $second = Get-UserSid $secondUser
  $persons = @(@($status.persons) | Sort-Object { if ($_.sid -eq $second) { 0 } else { 1 } })
  for ($index = 0; $index -lt $persons.Count; $index++) {
    $person = $persons[$index]
    $remaining = @($persons | Select-Object -Skip ($index + 1))
    $credentialsBefore = @{}
    foreach ($kept in $remaining) {
      $credentialsBefore[$kept.sid] = Get-Sha (Join-Path $sandboxDirectory "state\accounts\$($kept.sid).bin")
    }
    Invoke-Helper $path @('revoke', '--for-user', $person.sid)
    $after = & $path status --quick | Out-String | ConvertFrom-Json
    if ($null -ne (Get-CimInstance -ClassName Win32_UserProfile | Where-Object { $_.SID -eq $person.accountSid })) {
      $failures.Add("revoke --for-user $($person.sid) left the profile of $($person.account)")
    }
    if ($null -ne (Get-LocalUser -Name $person.account -ErrorAction SilentlyContinue)) {
      $failures.Add("revoke --for-user $($person.sid) left the account $($person.account)")
    }
    if (Test-Path -LiteralPath (Join-Path $sandboxDirectory "state\accounts\$($person.sid).bin")) {
      $failures.Add("revoke --for-user $($person.sid) left the person's credential file")
    }
    if ($remaining.Count -gt 0) {
      $listed = @(@($after.persons) | ForEach-Object { $_.sid }) -join ','
      if ($after.installed -ne $true -or $listed -ne (@($remaining | ForEach-Object { $_.sid }) -join ',')) {
        $failures.Add("after revoke --for-user $($person.sid) the record lists '$listed', not the remaining persons")
      }
      foreach ($kept in $remaining) {
        $failure = Test-RemainingPerson $kept $credentialsBefore[$kept.sid]
        if ($failure) { $failures.Add("after revoke --for-user $($person.sid): $failure") }
      }
    } else {
      if ($after.installed -ne $false) { $failures.Add('the last revoke --for-user left the install record') }
      if (Test-SandboxAccount) { $failures.Add('the last revoke --for-user left a sandbox account') }
      if ($null -ne (Get-LocalGroup -Name 'TauSandboxUsers' -ErrorAction SilentlyContinue)) {
        $failures.Add('the last revoke --for-user left the sandbox group')
      }
    }
    Write-Host "Revoked the person $($person.sid); $($remaining.Count) remain."
  }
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
      Invoke-PersonRevoke $path $failures
    } catch {
      $failures.Add($_.Exception.Message)
    }
    try {
      # Whatever the per-person revokes left (nothing, when they passed).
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

  # The migration drill's v1 account too, should a case have stopped before its conversion removed it.
  foreach ($name in $user, $secondUser, $legacyAccount) {
    try { Remove-ConformanceUser $name $failures } catch { $failures.Add("remove ${name}: $($_.Exception.Message)") }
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
  Write-Host 'Revoked: no sandbox install, no conformance users or launchers, no installed component.'
}

try {
  switch ($Mode) {
    'setup' { Invoke-Setup }
    'run' { Invoke-Run }
    'inner' { Invoke-Inner }
    'revoke' { Invoke-Revoke }
    'squat' { Invoke-Squat }
    'person-status' { Invoke-PersonStatus }
    'second' { Invoke-Second }
  }
} catch {
  Write-Host "::error::shell-conformance-windows $Mode`: $($_.Exception.Message)"
  exit 1
}
