/** Native Windows qualification: install only the initial candidate and report measured identity/security. */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdtemp, readFile, readdir, realpath, rm, rmdir, unlink, writeFile, mkdir } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve, win32 } from 'node:path';
import { extractFile, uncache } from '@electron/asar';
import { z } from 'zod';
import {
  createWindowsPowerShellEnvironment,
  verifyWindowsSignature,
  windowsProductIdentity,
} from '#main/windows-signature.js';
import { parseDesktopInstallation } from '#main/update-identity.js';
import { parseDesktopArtifactManifest } from '#shared/desktop-release.js';
/* oxlint-disable no-restricted-imports -- Native qualification scripts share one driver contract. */
import { createQualificationReinstallGuard, QualificationUnavailable } from './qualification-platform-types.mjs';
import type {
  QualificationCandidate,
  QualificationDriverOptions,
  QualificationPlatformDriver,
} from './qualification-platform-types.mjs';
import {
  assertWindowsConsumerHost,
  assertWindowsConsumerManual,
  hasWindowsInternetZone,
  windowsConsumerHostDigest,
} from './qualification-evidence.mjs';
import type {
  WindowsConsumerHost,
  WindowsConsumerInstall,
  WindowsConsumerAcceptance,
} from './qualification-evidence.mjs';
/* oxlint-enable no-restricted-imports */

const hashFile = async (path: string): Promise<string> => {
  const info = await lstat(path);
  const canonical = await realpath(path);
  if (!info.isFile() || canonical.toLowerCase() !== resolve(path).toLowerCase()) {
    throw new Error('Qualification requires a canonical regular file');
  }
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(path)) {
    if (!(bytes instanceof Uint8Array)) {
      throw new Error('Expected binary file data');
    }
    hash.update(bytes);
  }
  return hash.digest('hex');
};
const host = (): string => {
  if (
    process.platform !== 'win32' ||
    process.arch !== 'x64' ||
    process.env['TAU_QUALIFICATION_DISPOSABLE_HOST'] !== '1'
  ) {
    throw new QualificationUnavailable('Windows x64 disposable-host authorization is required');
  }
  const root = process.env['SystemRoot'];
  if (!root || !isAbsolute(root)) {
    throw new QualificationUnavailable('Absolute Windows system root unavailable');
  }
  return join(root, 'System32/WindowsPowerShell/v1.0/powershell.exe');
};
/**
 * Run one Windows PowerShell script on the disposable host and parse its JSON answer.
 *
 * @param script - The script; it must print one JSON document.
 * @param environment - Extra environment values the script reads.
 * @param limits - Run bounds: `timeoutMilliseconds` (default 60 000) and `maxBufferBytes` (default 1 MiB).
 * @returns The parsed answer.
 */
const powershell = (
  script: string,
  environment: Record<string, string> = {},
  limits?: Readonly<{ timeoutMilliseconds: number; maxBufferBytes: number }>,
): unknown => {
  const result = spawnSync(
    host(),
    [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(`$ErrorActionPreference='Stop'; ${script}`, 'utf16le').toString('base64'),
    ],
    {
      env: { ...createWindowsPowerShellEnvironment(process.env), ...environment },
      encoding: 'utf8',
      timeout: limits?.timeoutMilliseconds ?? 60_000,
      maxBuffer: limits?.maxBufferBytes ?? 1024 * 1024,
    },
  );
  if (result.status !== 0) {
    throw new QualificationUnavailable(`Windows observation failed: ${result.stderr || result.error?.message}`);
  }
  return JSON.parse(result.stdout) as unknown;
};
const tokenInterop = String.raw`Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class TauQualificationToken {
 [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
 [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
 [DllImport("advapi32.dll")] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
 [DllImport("advapi32.dll")] static extern bool GetTokenInformation(IntPtr token, int type, IntPtr data, int size, out int needed);
 [DllImport("advapi32.dll")] static extern IntPtr GetSidSubAuthorityCount(IntPtr sid);
 [DllImport("advapi32.dll")] static extern IntPtr GetSidSubAuthority(IntPtr sid, uint index);
 [DllImport("kernel32.dll", SetLastError=true)] static extern bool IsWow64Process2(IntPtr process, out ushort processMachine, out ushort nativeMachine);
 [DllImport("shell32.dll")] static extern int SHGetKnownFolderPath([MarshalAs(UnmanagedType.LPStruct)] Guid folder, uint flags, IntPtr token, out IntPtr path);
 public static string Programs() {
  IntPtr path; int result=SHGetKnownFolderPath(new Guid("5CD7AEE2-2219-4A67-B85D-6C9CE15660CB"),0x4000,IntPtr.Zero,out path);
  try {if(result!=0) throw new Exception("UserProgramFiles unavailable"); return Marshal.PtrToStringUni(path);}
  finally {if(path!=IntPtr.Zero) Marshal.FreeCoTaskMem(path);}
 }
 public static int[] Machine(int pid) {
  var process=OpenProcess(0x1000,false,pid);
  try { ushort emulated,native; if(process==IntPtr.Zero || !IsWow64Process2(process,out emulated,out native)) throw new Exception("Cannot observe native machine"); return new int[]{emulated,native}; }
  finally {if(process!=IntPtr.Zero) CloseHandle(process);}
 }
 public static int Read(int pid, int type) {
  var process=OpenProcess(0x1000,false,pid); IntPtr token=IntPtr.Zero;
  try { if(process==IntPtr.Zero || !OpenProcessToken(process,8,out token)) throw new Exception("Cannot inspect process token");
   int needed; GetTokenInformation(token,type,IntPtr.Zero,0,out needed); var data=Marshal.AllocHGlobal(needed);
   try { if(!GetTokenInformation(token,type,data,needed,out needed)) throw new Exception("Cannot inspect token information");
    if(type==25) {var sid=Marshal.ReadIntPtr(data); var count=Marshal.ReadByte(GetSidSubAuthorityCount(sid)); return Marshal.ReadInt32(GetSidSubAuthority(sid,(uint)(count-1)));}
    return Marshal.ReadInt32(data);
   } finally {Marshal.FreeHGlobal(data);}
  } finally {if(token!=IntPtr.Zero) CloseHandle(token); if(process!=IntPtr.Zero) CloseHandle(process);}
 }
}
'@`;

/** Read native OS/token/security state before any qualification profile is created. */
export const observeWindowsConsumerHost = (runner: string): WindowsConsumerHost => {
  const value = powershell(
    String.raw`${tokenInterop}
$os=Get-CimInstance Win32_OperatingSystem;
$identity=[Security.Principal.WindowsIdentity]::GetCurrent();
$machine=[TauQualificationToken]::Machine($PID);
$defender=$null; try { $mp=Get-MpComputerStatus; $defender=@{service=$mp.AMServiceEnabled;antivirus=$mp.AntivirusEnabled;realTime=$mp.RealTimeProtectionEnabled;mode=$mp.AMRunningMode} } catch {}
$existing=@(); foreach($path in @((Join-Path $env:APPDATA 'Tau'),(Join-Path $env:APPDATA 'Tau Staging'))) {if(Test-Path -LiteralPath $path){$existing+='profile'}};
$registrations=@(Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*','HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*','HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*' -ErrorAction SilentlyContinue | Where-Object {$_.DisplayName -in @('Tau','Tau Staging')}); if($registrations.Count){$existing+='installation'};
$hash=[Security.Cryptography.SHA256]::Create(); try {$idHash=([BitConverter]::ToString($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes($env:COMPUTERNAME+':'+$identity.User.Value)))).Replace('-','').ToLowerInvariant()} finally {$hash.Dispose()};
if([Diagnostics.Process]::GetCurrentProcess().SessionId -eq 0 -or ![Environment]::UserInteractive){throw 'Interactive consumer desktop unavailable'};
@{runner=$env:TAU_Q_RUNNER;identity=$idHash;osVersion=($os.Caption+' '+$os.Version);productType=[int]$os.ProductType;build=[int]$os.BuildNumber;processMachine=$machine[0];nativeMachine=$machine[1];elevated=[TauQualificationToken]::Read($PID,20);elevationType=[TauQualificationToken]::Read($PID,18);administrator=(@($identity.Groups | Where-Object {$_.Value -eq 'S-1-5-32-544'}).Count -gt 0);uacEnabled=(Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System').EnableLUA;defender=$defender;existing=$existing}|ConvertTo-Json -Depth 5 -Compress`,
    Object.fromEntries([['TAU_Q_RUNNER', runner]]),
  );
  return assertWindowsConsumerHost(value, false);
};

/**
 * The run's own per-user install directory, `%LOCALAPPDATA%\Programs\tau-q-<8 hex of the nonce>`: about as long as the
 * installer's own default (`Tau Staging`). The app ships native addons deep in `app.asar.unpacked`, such as sharp's
 * (`…\ndarray-pixels\node_modules\sharp\node_modules\@img\sharp-win32-x64\lib`), and the Windows loader cannot
 * resolve an addon's sibling DLLs from a directory longer than `MAX_PATH`. A longer name than a person's install
 * would fail those addons on the runner alone (`ERR_DLOPEN_FAILED`), so the row would not qualify what ships.
 *
 * @param localAppData - `%LOCALAPPDATA%`.
 * @param nonce - The run's nonce, a UUID.
 * @returns The absolute install directory.
 */
export const windowsQualificationInstallationPath = (localAppData: string, nonce: string): string => {
  const suffix = /^[\da-f]{8}/iu.exec(nonce)?.[0];
  if (!win32.isAbsolute(localAppData) || suffix === undefined) {
    throw new Error('Windows qualification needs an absolute LOCALAPPDATA and a UUID nonce');
  }
  return win32.join(localAppData, 'Programs', `tau-q-${suffix.toLowerCase()}`);
};
/** Admit an absent native-selected destination, including an absent Programs root, without creating it. */
export const admitWindowsConsumerDestination = async (programs: string, retained: boolean): Promise<string> => {
  if (!isAbsolute(programs) || retained) {
    throw new QualificationUnavailable('Consumer destination or retained installer registration already exists');
  }
  const destination = join(programs, 'tau-desktop');
  let ancestor = destination;
  // Missing ancestors are permitted; the first existing ancestor must resolve without links/reparse redirection.
  /* oxlint-disable no-await-in-loop -- Walk ancestors in dependency order; no path is created. */
  for (;;) {
    const info = await lstat(ancestor).catch((error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return undefined;
      }
      throw error;
    });
    if (info) {
      const canonical = await realpath(ancestor);
      if (
        ancestor === destination ||
        !info.isDirectory() ||
        canonical.toLowerCase() !== resolve(ancestor).toLowerCase()
      ) {
        throw new QualificationUnavailable('Consumer destination exists or its parent redirects');
      }
      return destination;
    }
    const parent = dirname(ancestor);
    if (parent === ancestor) {
      throw new QualificationUnavailable('Consumer destination has no canonical parent');
    }
    ancestor = parent;
  }
  /* oxlint-enable no-await-in-loop */
};

type WindowsConsumerRun = {
  host: WindowsConsumerHost;
  nonce: string;
  directory: string;
  origin: string;
  download(options: { url: string; directory: string; name: string }): Promise<{ path: string; browser: string }>;
};

/** Remove only the unchanged in-place NSIS uninstaller and its otherwise empty, canonical directory. */
export const removeWindowsUninstallerRemainder = async (options: {
  installationPath: string;
  uninstaller: string;
  sha256: string;
}): Promise<void> => {
  const { installationPath, uninstaller, sha256 } = options;
  const info = await lstat(installationPath).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return undefined;
    }
    throw error;
  });
  if (!info) {
    return;
  }
  const canonical = await realpath(installationPath);
  if (
    !info.isDirectory() ||
    canonical.toLowerCase() !== resolve(installationPath).toLowerCase() ||
    !/^Uninstall[^/\\]*\.exe$/iu.test(uninstaller)
  ) {
    throw new Error('Uninstaller remainder path redirects or is invalid');
  }
  const remaining = await readdir(installationPath);
  if (remaining.some((name) => name !== uninstaller)) {
    throw new Error('Uninstaller retained unexpected installation contents');
  }
  if (remaining.length > 0) {
    const path = join(installationPath, uninstaller);
    if ((await hashFile(path)) !== sha256) {
      throw new Error('Uninstaller remainder bytes changed');
    }
    await unlink(path);
  }
  // Never recursively remove the directory: concurrent or unexpected contents must refuse cleanup.
  await rmdir(installationPath);
};

/** Wait for a complete JSON response; incomplete writes are retried only until the caller's deadline (milliseconds). */
export const readWindowsConsumerResponse = async (path: string, deadline: number): Promise<unknown> => {
  /* oxlint-disable no-await-in-loop -- Poll one operator response in order until its bounded deadline. */
  while (Date.now() < deadline) {
    try {
      return JSON.parse(await readFile(path, 'utf8')) as unknown;
    } catch (error) {
      if (!(error instanceof SyntaxError) && !(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
        throw error;
      }
    }
    await wait(Math.min(1000, Math.max(0, deadline - Date.now())));
  }
  /* oxlint-enable no-await-in-loop */
  throw new Error('Consumer response deadline expired');
};

const executeInstaller = (path: string, args: string[]): void => {
  host();
  const result = spawnSync(path, args, { windowsVerbatimArguments: true, encoding: 'utf8', timeout: 180_000 });
  if (result.status !== 0) {
    throw new Error(`Installer failed: ${result.status} ${result.stderr} ${result.error?.message ?? ''}`);
  }
};
/** One program run: its exit status and output. Injectable so the admission tests run on any host. */
export type WindowsQualificationRun = (
  file: string,
  arguments_: readonly string[],
  timeoutMilliseconds: number,
) => Readonly<{
  status: number | undefined;
  stdout: string;
  stderr: string;
  error?: Error | undefined;
}>;

const spawnProgram: WindowsQualificationRun = (file, arguments_, timeoutMilliseconds) => {
  const result = spawnSync(file, [...arguments_], {
    encoding: 'utf8',
    timeout: timeoutMilliseconds,
    windowsHide: true,
  });
  /* A program that could not start has no output streams, whatever the types say: answer empty ones beside its error. */
  if (result.error !== undefined) {
    return { status: undefined, stdout: '', stderr: '', error: result.error };
  }
  return { status: result.status ?? undefined, stdout: result.stdout, stderr: result.stderr };
};

const runOutcome = (label: string, result: ReturnType<WindowsQualificationRun>): string => {
  if (result.status !== 0) {
    throw new Error(
      `Windows sandbox ${label} failed: ${result.status} ${result.stderr.trim()} ${result.error?.message ?? ''}`.trim(),
    );
  }
  return result.stdout;
};

/** The runner account's SID, as the app's `runWindowsSandboxSetup` passes it to `setup --for-user`. */
export const readWindowsRunnerSid = (run: WindowsQualificationRun, systemRoot: string): string => {
  const identity = runOutcome(
    'account lookup',
    run(win32.join(systemRoot, 'System32', 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], 10_000),
  );
  const sid = /"(S-1-5-21(?:-\d+)+)"\s*$/u.exec(identity.trim())?.[1];
  if (sid === undefined) {
    throw new Error('Windows sandbox setup could not read the runner account SID');
  }
  return sid;
};

/**
 * Run the installed Windows sandbox helper's one-time elevated `setup` for this runner's account (operator decision
 * 2026-11-27: "qualification runs Build123d after the hosted runner (admin) runs setup"). A person's install asks for
 * it with one administrator prompt at install, or later through the app's Set up action; a hosted runner is an
 * administrator, so the qualification runs the same `setup --for-user <SID>` (`runWindowsSandboxSetup`) before the
 * renderer clicks Build123d (route qualification run 44709543167, windows-nsis-x64, timed out on `kernel-build123d` with the
 * sandbox off). It then confirms the helper's own `status` reads installed. The bounds are the app's own: 10 seconds
 * for `whoami`, 10 minutes for `setup` (`runWindowsSandboxSetup`).
 *
 * @param installationPath - The NSIS installation directory.
 * @param options - The system root and the program runner; injectable for tests.
 * @throws {Error} When the helper is missing, the account is unreadable, `setup` fails or `status` is not installed.
 */
export const setUpWindowsQualificationSandbox = (
  installationPath: string,
  options: Readonly<{
    systemRoot?: string | undefined;
    run?: WindowsQualificationRun | undefined;
  }> = {},
): void => {
  const run = options.run ?? spawnProgram;
  const systemRoot = options.systemRoot ?? process.env['SystemRoot'] ?? String.raw`C:\Windows`;
  const helper = win32.join(installationPath, 'resources', 'windows-sandbox', 'win32-x64', 'tau-windows-sandbox.exe');
  const sid = readWindowsRunnerSid(run, systemRoot);
  runOutcome('setup', run(helper, ['setup', '--for-user', sid], 600_000));
  const status = z
    .object({ installed: z.boolean() })
    .safeParse(JSON.parse(runOutcome('status', run(helper, ['status', '--quick'], 10_000))) as unknown);
  if (!status.success || !status.data.installed) {
    throw new Error('Windows sandbox setup completed but its status does not read installed');
  }
};

/**
 * The packaged sandbox binaries. A v1 build ships the helper alone. A W1 or W2 build ships the component
 * `tau-sandbox-component.exe` beside a launcher that keeps the helper's file name `tau-windows-sandbox.exe`; from W3 the
 * launcher has the charter's name `tau-sandbox-launcher.exe` (Windows sandbox target state, W1, W3 and Target design).
 * The component's presence is what tells v1 apart.
 */
const windowsSandboxBinaries = {
  helper: 'tau-windows-sandbox.exe',
  launcher: 'tau-sandbox-launcher.exe',
  component: 'tau-sandbox-component.exe',
} as const;

/**
 * The sandbox payload an installed build carries: `v1`, one helper that copies itself to `%ProgramData%` at setup
 * (every build before the Windows sandbox charter), or `component`, a launcher and the separately versioned component
 * (W1).
 */
export type WindowsSandboxLayout =
  | Readonly<{ kind: 'v1'; helper: string }>
  | Readonly<{ kind: 'component'; launcher: string; component: string }>;

/**
 * Find the sandbox payload under an installation's `resources/windows-sandbox`.
 *
 * @param installationPath - The NSIS installation directory.
 * @returns The layout: `component` when the component ships, with the renamed launcher when present and the helper's
 *   file name otherwise; `v1` when only the helper ships.
 * @throws {Error} When the installation carries no sandbox payload, a component without a launcher, or a renamed
 *   launcher without the component.
 */
export const windowsSandboxLayout = async (installationPath: string): Promise<WindowsSandboxLayout> => {
  const directory = join(installationPath, 'resources', 'windows-sandbox');
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  const find = (name: string): string | undefined => {
    const found = entries.filter((entry) => entry.isFile() && entry.name.toLowerCase() === name);
    if (found.length > 1) {
      throw new Error(`The installation carries more than one ${name}`);
    }
    return found[0] === undefined ? undefined : join(found[0].parentPath, found[0].name);
  };
  const component = find(windowsSandboxBinaries.component);
  const renamed = find(windowsSandboxBinaries.launcher);
  const helper = find(windowsSandboxBinaries.helper);
  if (component !== undefined) {
    const launcher = renamed ?? helper;
    if (launcher === undefined) {
      throw new Error('The installation carries the sandbox component without a launcher');
    }
    return { kind: 'component', launcher, component };
  }
  if (renamed !== undefined) {
    throw new Error('The installation carries the sandbox launcher without the component');
  }
  if (helper === undefined) {
    throw new Error('The installation carries no Windows sandbox payload');
  }
  return { kind: 'v1', helper };
};

/**
 * Which update drill a Windows chain runs across one update (charter W7). `first-candidate`: the installed build left a
 * v1 install and the update carries the component, so the run invokes the repair action once after the update and
 * asserts M01. `steady`: the installed build left a component install and the update carries the component, so no
 * process may start elevated. `not-applicable`: the update predates the component, so there is nothing to qualify (run
 * 47072692110 is that case). A component install updating to a v1 build is refused: the component is never downgraded
 * (I7). The installed side is what the machine reads ({@link observeWindowsSandboxBaseline}), never an input.
 */
export type WindowsUpdateDrillMode = 'steady' | 'first-candidate' | 'not-applicable';

export const windowsUpdateDrillMode = (
  a: Readonly<{ kind: 'v1' | 'component' }>,
  b: Readonly<{ kind: 'v1' | 'component' }>,
): WindowsUpdateDrillMode => {
  if (b.kind === 'v1') {
    if (a.kind === 'component') {
      throw new Error('The update chain goes from a sandbox component build back to a v1 helper build');
    }
    return 'not-applicable';
  }
  return a.kind === 'v1' ? 'first-candidate' : 'steady';
};

/** One process creation the Security log recorded (event 4688). */
export type WindowsProcessStart = Readonly<{
  recordId: number;
  time: string;
  pid: number;
  creatorPid: number;
  image: string;
  commandLine: string;
  /** `TokenElevationType`: 1 full token (UAC off, built-in administrator, service), 2 elevated, 3 limited. */
  elevationType: number | undefined;
  /** The mandatory label's RID: 4096 low, 8192 medium, 12288 high, 16384 system. */
  integrityRid: number | undefined;
}>;

/** The token the observer itself runs with, which every process it starts inherits. */
export type WindowsTokenBaseline = Readonly<{ elevationType: number; integrityRid: number }>;

export type WindowsElevationReason = 'token-raise' | 'consent' | 'sandbox-privileged' | 'runas-request';

export type WindowsElevatedStart = WindowsProcessStart &
  Readonly<{
    reasons: readonly WindowsElevationReason[];
    /** Started by Tau (its installation, a process it started, or the sandbox binaries) or by the elevation prompt. */
    attributed: boolean;
    /** The first elevated process of its subtree: one root is one elevation, so one prompt where UAC prompts. */
    root: boolean;
  }>;

const basenameOf = (path: string): string => win32.basename(path).toLowerCase();

/** The verb after a program in a Windows command line (`"C:\x\a.exe" setup --for-user S` answers `setup`). */
export const windowsCommandVerb = (commandLine: string): string | undefined => {
  const trimmed = commandLine.trimStart();
  const rest = trimmed.startsWith('"') ? trimmed.slice(trimmed.indexOf('"', 1) + 1) : trimmed.replace(/^\S+/u, '');
  return /^\s+([a-z][\w-]*)/iu.exec(rest)?.[1]?.toLowerCase();
};

const elevationReasons = (start: WindowsProcessStart, baseline: WindowsTokenBaseline): WindowsElevationReason[] => {
  const reasons: WindowsElevationReason[] = [];
  const image = basenameOf(start.image);
  if (
    (start.integrityRid !== undefined && start.integrityRid > baseline.integrityRid) ||
    (start.elevationType === 2 && baseline.elevationType !== 2)
  ) {
    reasons.push('token-raise');
  }
  if (image === 'consent.exe') {
    reasons.push('consent');
  }
  if (
    (image === windowsSandboxBinaries.helper || image === windowsSandboxBinaries.component) &&
    ['setup', 'revoke', 'migrate'].includes(windowsCommandVerb(start.commandLine) ?? '')
  ) {
    reasons.push('sandbox-privileged');
  }
  if (
    (['powershell.exe', 'pwsh.exe'].includes(image) && /-verb\s+['"]?runas\b/iu.test(start.commandLine)) ||
    image === 'runas.exe'
  ) {
    reasons.push('runas-request');
  }
  return reasons;
};

/**
 * Classify the process starts of one window. A start is elevated when its token is raised above the observer's
 * (integrity or UAC elevation type), when it is the elevation prompt, when it runs the sandbox's privileged verbs, or
 * when it asks for elevation (`Start-Process -Verb RunAs`). On a hosted runner, where UAC is off and every process
 * inherits the runner's administrator token, only the last three can be seen; on a consumer machine all four can.
 * Elevated starts that Tau did not cause (Windows maintenance) are kept but not attributed.
 *
 * @param options - The starts in record order, the observer's token and Tau's processes and directories at the start.
 * @returns Every elevated start, attributed or not, in record order.
 */
export const classifyWindowsElevations = (
  options: Readonly<{
    starts: readonly WindowsProcessStart[];
    baseline: WindowsTokenBaseline;
    tauPids: readonly number[];
    tauDirectories: readonly string[];
  }>,
): WindowsElevatedStart[] => {
  const directories = options.tauDirectories.map((directory) => `${win32.resolve(directory).toLowerCase()}\\`);
  const tau = new Set(options.tauPids);
  const counted = new Set<number>();
  const elevated: WindowsElevatedStart[] = [];
  for (const start of [...options.starts].sort((left, right) => left.recordId - right.recordId)) {
    const image = win32.resolve(start.image || 'unknown').toLowerCase();
    const lineage = tau.has(start.creatorPid) || directories.some((directory) => image.startsWith(directory));
    // A process id is reused once its process exits: an unrelated start takes the id out of Tau's set.
    if (lineage) {
      tau.add(start.pid);
    } else {
      tau.delete(start.pid);
    }
    const reasons = elevationReasons(start, options.baseline);
    if (reasons.length === 0) {
      counted.delete(start.pid);
      continue;
    }
    const attributed = lineage || reasons.includes('consent') || reasons.includes('sandbox-privileged');
    const root = attributed && !counted.has(start.creatorPid);
    if (attributed) {
      counted.add(start.pid);
    } else {
      counted.delete(start.pid);
    }
    elevated.push({ ...start, reasons, attributed, root });
  }
  return elevated;
};

/** When the harness clicked the app's repair action and when that click settled, on this host's clock. */
export type WindowsRepairWindow = Readonly<{ startedAt: string; endedAt: string }>;

/** The first elevated process of `start`'s subtree, following creators through the attributed elevated starts. */
const elevationRootOf = (
  start: WindowsElevatedStart,
  elevated: readonly WindowsElevatedStart[],
): WindowsElevatedStart | undefined => {
  let current = start;
  while (!current.root) {
    const child = current;
    const parent = elevated.findLast(
      (candidate) => candidate.attributed && candidate.pid === child.creatorPid && candidate.recordId < child.recordId,
    );
    if (parent === undefined) {
      return undefined;
    }
    current = parent;
  }
  return current;
};

/**
 * The program a PowerShell `Start-Process` in `commandLine` starts: its `-FilePath` operand (or the first positional
 * one), quoted or bare. `undefined` when the command line starts no process that way.
 */
export const windowsStartProcessTarget = (commandLine: string): string | undefined => {
  const match = /\bStart-Process\s+(?:-FilePath\s+)?(?:'((?:[^']|'')*)'|"([^"]*)"|([^\s;'"]+))/iu.exec(commandLine);
  const target = match?.[1]?.replaceAll("''", "'") ?? match?.[2] ?? match?.[3];
  return target === undefined || target.startsWith('-') ? undefined : target;
};

/**
 * U01 (charter I3): between the launch before an update and the launch after it, Tau starts no elevated process. On the
 * first candidate the only elevation is the repair action the harness clicked once in the app ("Set up Tau's
 * sandbox"), started while that click ran: the app's own request (`Start-Process -Verb RunAs` whose target is the
 * updated build's component, `runWindowsSandboxSetup`), the prompt Windows may show for it, and the one `setup` from
 * that component it runs, the only privileged start. Where UAC is off the setup is the request's child; where Windows
 * brokers the elevation, the setup's creator is outside Tau and it is a root of its own, still the same elevation. Any
 * other elevated root, or the same tree outside the click (the app elevating on its own, UX03), fails.
 *
 * @throws {Error} When the window holds any other attributed elevation.
 */
export const assertWindowsUpdateDrill = (
  options: Readonly<{
    mode: Exclude<WindowsUpdateDrillMode, 'not-applicable'>;
    elevated: readonly WindowsElevatedStart[];
    component: string;
    repair?: WindowsRepairWindow | undefined;
  }>,
): void => {
  const roots = options.elevated.filter((start) => start.root);
  const describe = (start: WindowsElevatedStart): string =>
    `${basenameOf(start.image)} (pid ${start.pid}, ${start.reasons.join('+')})`;
  if (options.mode === 'steady') {
    if (roots.length > 0) {
      throw new Error(
        `U01: Tau started ${roots.length} elevated process(es) across the update: ${roots.map((start) => describe(start)).join(', ')}`,
      );
    }
    return;
  }
  const { repair } = options;
  if (repair === undefined) {
    throw new Error('U01 (first candidate): the repair action was not clicked');
  }
  const component = win32.resolve(options.component).toLowerCase();
  const isComponent = (path: string | undefined): boolean =>
    path !== undefined && win32.resolve(path).toLowerCase() === component;
  const privileged = options.elevated.filter(
    (start) => start.attributed && start.reasons.includes('sandbox-privileged'),
  );
  const [setup] = privileged;
  const setupRoot = setup === undefined ? undefined : elevationRootOf(setup, options.elevated);
  const requests = roots.filter(
    (start) => start.reasons.includes('runas-request') && isComponent(windowsStartProcessTarget(start.commandLine)),
  );
  const prompts = roots.filter((start) => start.reasons.includes('consent'));
  const [request] = requests;
  const inClick = (start: WindowsElevatedStart): boolean => {
    const time = Date.parse(start.time);
    return time >= Date.parse(repair.startedAt) && time <= Date.parse(repair.endedAt);
  };
  const elevation = new Set([request, setupRoot, ...prompts]);
  if (
    setup === undefined ||
    request === undefined ||
    requests.length > 1 ||
    prompts.length > 1 ||
    privileged.length > 1 ||
    windowsCommandVerb(setup.commandLine) !== 'setup' ||
    !isComponent(setup.image) ||
    (setupRoot !== request && setupRoot !== setup) ||
    !roots.every((root) => elevation.has(root) && inClick(root))
  ) {
    throw new Error(
      `U01 (first candidate): expected exactly the repair action's setup from B's component, started by the click between ${repair.startedAt} and ${repair.endedAt}; saw ${roots.length === 0 ? 'none' : roots.map((start) => `${describe(start)} at ${start.time}`).join(', ')}`,
    );
  }
};

/**
 * The component's `status --quick` fields the charter fixes for every lane, as W1 prints them: `installed` always;
 * the installed component's integer `componentVersion`, `protocol`, `oldestSupportedLauncher` and `persons` only
 * when a record exists (a record a v1 helper wrote has no version or range).
 */
export const windowsComponentStatusSchema = z.looseObject({
  installed: z.boolean(),
  componentVersion: z.number().int().positive().optional(),
  protocol: z.number().int().nonnegative().optional(),
  oldestSupportedLauncher: z.number().int().nonnegative().optional(),
  persons: z.array(z.union([z.string(), z.looseObject({ sid: z.string() })])).default([]),
  /** W6: a v1 install is still there for `setup` to convert; the app reads it as `needs-repair`. */
  legacyInstall: z.boolean().optional(),
});
export type WindowsComponentStatus = z.infer<typeof windowsComponentStatusSchema>;

const personSids = (status: WindowsComponentStatus): string[] =>
  status.persons.map((person) => (typeof person === 'string' ? person : person.sid));

/** The `plan` answers the charter fixes. A plain word, a JSON string or `{ "plan": … }` are read alike. */
export const windowsComponentPlanSchema = z.enum(['current', 'provision', 'upgrade', 'migrate']);
export const parseWindowsComponentPlan = (stdout: string): z.infer<typeof windowsComponentPlanSchema> => {
  const text = stdout.trim();
  let value: unknown = text;
  if (text.startsWith('{') || text.startsWith('"')) {
    value = JSON.parse(text) as unknown;
    if (typeof value === 'object' && value !== null && 'plan' in value) {
      value = value.plan;
    }
  }
  return windowsComponentPlanSchema.parse(value);
};

/** What M01 needs to see after the one repair on a v1 install. */
export type WindowsMigrationObservation = Readonly<{
  sid: string;
  /** The updated build's component, before the repair: a v1 install is there to convert (W6). */
  legacyInstallBefore: boolean;
  planBefore: z.infer<typeof windowsComponentPlanSchema>;
  repair: WindowsRepairWindow;
  planAfter: z.infer<typeof windowsComponentPlanSchema>;
  status: WindowsComponentStatus;
  v1AccountSid: string;
  v1Account: number;
  v1Profile: number;
  programDataSandbox: boolean;
  v1FirewallRules: number;
  v1WfpMentions: number;
}>;

/**
 * M01 (charter W6): a v1 install reaches `ready` after one setup, and afterwards no `TauSandbox` account or profile, no
 * v1 rule or filter, and no `%ProgramData%\Tau\Sandbox` remain.
 *
 * @throws {Error} Naming every condition that does not hold.
 */
export const assertWindowsSandboxMigrated = (observation: WindowsMigrationObservation): void => {
  const problems = [
    observation.legacyInstallBefore ? undefined : 'status before repair did not report the v1 install (legacyInstall)',
    observation.planBefore === 'migrate'
      ? undefined
      : `plan before repair answered ${observation.planBefore}, not migrate`,
    observation.status.legacyInstall === true
      ? 'status after repair still reports the v1 install (legacyInstall)'
      : undefined,
    observation.planAfter === 'current'
      ? undefined
      : `plan after repair answered ${observation.planAfter}, not current`,
    personSids(observation.status).includes(observation.sid)
      ? undefined
      : 'the component record does not list this person',
    observation.status.installed && observation.status.componentVersion !== undefined
      ? undefined
      : 'the component record carries no component version',
    observation.status.protocol !== undefined &&
    observation.status.oldestSupportedLauncher !== undefined &&
    observation.status.protocol >= observation.status.oldestSupportedLauncher
      ? undefined
      : 'the component protocol is missing or below its oldest supported launcher',
    observation.v1Account === 0 ? undefined : 'the v1 TauSandbox account remains',
    observation.v1Profile === 0 ? undefined : 'the v1 TauSandbox profile remains',
    observation.programDataSandbox ? String.raw`%ProgramData%\Tau\Sandbox remains` : undefined,
    observation.v1FirewallRules === 0 ? undefined : `${observation.v1FirewallRules} v1 firewall rule(s) remain`,
    observation.v1WfpMentions === 0
      ? undefined
      : `${observation.v1WfpMentions} WFP filter line(s) still name the v1 account`,
  ].filter((problem) => problem !== undefined);
  if (problems.length > 0) {
    throw new Error(`M01: ${problems.join('; ')}`);
  }
};

/** The component's `status --quick`, parsed against the charter's fields. */
export const readWindowsComponentStatus = (component: string, run: WindowsQualificationRun): WindowsComponentStatus =>
  windowsComponentStatusSchema.parse(
    JSON.parse(runOutcome('component status', run(component, ['status', '--quick'], 10_000))) as unknown,
  );

/** The component's `plan --for-user <SID>` answer. */
export const readWindowsComponentPlan = (
  component: string,
  sid: string,
  run: WindowsQualificationRun,
): z.infer<typeof windowsComponentPlanSchema> =>
  parseWindowsComponentPlan(runOutcome('component plan', run(component, ['plan', '--for-user', sid], 10_000)));

/**
 * Provision the runner's sandbox after the initial install, as a person's machine would be. A v1 build is set up by its
 * helper, as the app's first-use prompt did. A component build is provisioned by its installer (charter W3); when the
 * record does not list the runner, the harness runs the same `setup --for-user <SID>` the installer runs and says so.
 *
 * @returns Who provisioned the sandbox.
 */
export const provisionWindowsQualificationSandbox = async (
  installationPath: string,
  options: Readonly<{ systemRoot?: string | undefined; run?: WindowsQualificationRun | undefined }> = {},
): Promise<'v1-helper' | 'installer' | 'harness'> => {
  const layout = await windowsSandboxLayout(installationPath);
  if (layout.kind === 'v1') {
    setUpWindowsQualificationSandbox(installationPath, options);
    return 'v1-helper';
  }
  const run = options.run ?? spawnProgram;
  const sid = readWindowsRunnerSid(run, options.systemRoot ?? process.env['SystemRoot'] ?? String.raw`C:\Windows`);
  if (personSids(readWindowsComponentStatus(layout.component, run)).includes(sid)) {
    return 'installer';
  }
  runOutcome('component setup', run(layout.component, ['setup', '--for-user', sid], 600_000));
  if (!personSids(readWindowsComponentStatus(layout.component, run)).includes(sid)) {
    throw new Error('Windows sandbox component setup completed but its record does not list the runner');
  }
  return 'harness';
};

/** The v1 install record `setup` wrote under `%ProgramData%` (record version 1). */
const v1RecordSchema = z.looseObject({ version: z.literal(1), accountSid: z.string().startsWith('S-1-5-') });

/** The v1 record's account SID on this machine, read before the update replaces the helper. */
export const readWindowsV1AccountSid = async (): Promise<string> => {
  const programData = process.env['ProgramData'];
  if (!programData || !isAbsolute(programData)) {
    throw new QualificationUnavailable('Absolute ProgramData unavailable');
  }
  return v1RecordSchema.parse(JSON.parse(await readFile(join(programData, 'Tau', 'Sandbox', 'install.json'), 'utf8')))
    .accountSid;
};

/** What build N left on this machine: a v1 helper's install, or a component install that serves the runner. */
export type WindowsSandboxBaseline =
  | Readonly<{ kind: 'v1'; v1AccountSid: string }>
  | Readonly<{ kind: 'component'; status: WindowsComponentStatus }>;

/**
 * Read what build N left on this machine once it is installed and provisioned, from the machine and not from an input:
 * `v1`, the record a v1 helper's setup wrote under `%ProgramData%` (its account SID kept for M01); or `component`, a
 * component install that lists the runner and reports no v1 install. The update drill's mode follows from it
 * ({@link windowsUpdateDrillMode}): a v1 baseline repairs once after the update (the first candidate), a component
 * baseline allows no elevation (every later run). No flag chooses between them.
 *
 * @param installationPath - Build N's installation directory.
 * @param options - The program runner, `SystemRoot` and the v1 record reader; injectable for tests.
 * @returns The baseline.
 * @throws {Error} When the machine contradicts the payload: a v1 helper with no v1 record, or a component install that
 *   does not serve the runner or still reports a v1 install.
 */
export const observeWindowsSandboxBaseline = async (
  installationPath: string,
  options: Readonly<{
    systemRoot?: string | undefined;
    run?: WindowsQualificationRun | undefined;
    readV1AccountSid?: (() => Promise<string>) | undefined;
  }> = {},
): Promise<WindowsSandboxBaseline> => {
  const layout = await windowsSandboxLayout(installationPath);
  if (layout.kind === 'v1') {
    return { kind: 'v1', v1AccountSid: await (options.readV1AccountSid ?? readWindowsV1AccountSid)() };
  }
  const run = options.run ?? spawnProgram;
  const sid = readWindowsRunnerSid(run, options.systemRoot ?? process.env['SystemRoot'] ?? String.raw`C:\Windows`);
  const status = readWindowsComponentStatus(layout.component, run);
  if (!status.installed || !personSids(status).includes(sid) || status.legacyInstall === true) {
    throw new Error(
      `Build N's sandbox component does not read as provisioned for the runner with no v1 install (installed ${String(status.installed)}, runner listed ${String(personSids(status).includes(sid))}, legacyInstall ${String(status.legacyInstall)})`,
    );
  }
  return { kind: 'component', status };
};

/**
 * The first candidate's repair: once, after the update, the person's click on the app's "Set up Tau's sandbox" (charter
 * Repair and upgrade; `repair` drives it in the shipping renderer), bracketed by what M01 reads: the updated build's
 * component reports the v1 install and plans `migrate` before, and after it plans `current` with no v1 state left.
 *
 * @param options - B's component, the v1 record's account SID read before the update, the click, and the program runner.
 * @returns The migration observation, with when the click ran; {@link assertWindowsSandboxMigrated} judges it.
 */
export const repairWindowsSandboxOnce = async (
  options: Readonly<{
    component: string;
    v1AccountSid: string;
    repair: () => Promise<void>;
    run?: WindowsQualificationRun | undefined;
    systemRoot?: string | undefined;
  }>,
): Promise<WindowsMigrationObservation> => {
  const run = options.run ?? spawnProgram;
  const sid = readWindowsRunnerSid(run, options.systemRoot ?? process.env['SystemRoot'] ?? String.raw`C:\Windows`);
  const legacyInstallBefore = readWindowsComponentStatus(options.component, run).legacyInstall === true;
  const planBefore = readWindowsComponentPlan(options.component, sid, run);
  const startedAt = new Date().toISOString();
  await options.repair();
  const repair = { startedAt, endedAt: new Date().toISOString() };
  const planAfter = readWindowsComponentPlan(options.component, sid, run);
  const status = readWindowsComponentStatus(options.component, run);
  const remains = z
    .strictObject({
      account: z.number().int(),
      profile: z.number().int(),
      programData: z.boolean(),
      rules: z.number().int(),
      wfp: z.number().int(),
    })
    .parse(
      powershell(
        String.raw`
$sid=$env:TAU_Q_V1_SID;
$account=@(Get-LocalUser -ErrorAction SilentlyContinue | Where-Object {$_.SID.Value -eq $sid}).Count;
$userProfile=@(Get-CimInstance Win32_UserProfile | Where-Object {$_.SID -eq $sid}).Count;
$programData=Test-Path -LiteralPath (Join-Path $env:ProgramData 'Tau\Sandbox');
$rules=@(Get-NetFirewallRule -ErrorAction SilentlyContinue | Where-Object {$_.Group -eq 'Tau Sandbox' -or $_.Name -like 'tau_sandbox_*'} | Where-Object {[string](($_ | Get-NetFirewallSecurityFilter).LocalUser) -match [regex]::Escape($sid)}).Count;
$dump=Join-Path $env:TEMP ('tau-q-wfp-'+[guid]::NewGuid()+'.xml');
try { & netsh.exe wfp show filters ('file='+$dump) | Out-Null; if($LASTEXITCODE -ne 0){throw 'netsh wfp show filters failed'}; $wfp=@(Select-String -LiteralPath $dump -SimpleMatch $sid).Count } finally { Remove-Item -LiteralPath $dump -ErrorAction SilentlyContinue };
@{account=$account;profile=$userProfile;programData=$programData;rules=$rules;wfp=$wfp}|ConvertTo-Json -Compress`,
        Object.fromEntries([['TAU_Q_V1_SID', options.v1AccountSid]]),
        { timeoutMilliseconds: 180_000, maxBufferBytes: 1024 * 1024 },
      ),
    );
  return {
    sid,
    legacyInstallBefore,
    planBefore,
    repair,
    planAfter,
    status,
    v1AccountSid: options.v1AccountSid,
    v1Account: remains.account,
    v1Profile: remains.profile,
    programDataSandbox: remains.programData,
    v1FirewallRules: remains.rules,
    v1WfpMentions: remains.wfp,
  };
};

const processStartSchema = z.object({
  recordId: z.number().int(),
  time: z.string(),
  pid: z.number().int(),
  creatorPid: z.number().int(),
  image: z.string().nullable(),
  commandLine: z.string().nullable(),
  elevation: z.string().nullable(),
  label: z.string().nullable(),
});

/** `%%1936`, `%%1937`, `%%1938`: TokenElevationType 1, 2 and 3 in event 4688. */
const elevationTypeOf = (value: string | undefined): number | undefined =>
  ({ '%%1936': 1, '%%1937': 2, '%%1938': 3 })[value?.trim() ?? ''];
const integrityOf = (label: string | undefined): number | undefined => {
  const rid = /^S-1-16-(\d+)$/u.exec(label?.trim() ?? '')?.[1];
  return rid === undefined ? undefined : Number(rid);
};

/** Read 4688 records after `recordId` from the Security log, as {@link WindowsProcessStart}s. */
const readWindowsProcessStarts = (recordId: number): WindowsProcessStart[] =>
  z
    .object({ events: z.array(processStartSchema) })
    .parse(
      powershell(
        String.raw`
$events=@(Get-WinEvent -LogName Security -FilterXPath ('*[System[EventID=4688 and EventRecordID>'+$env:TAU_Q_SINCE+']]') -ErrorAction SilentlyContinue);
$items=@(foreach($e in $events){ $x=[xml]$e.ToXml(); $d=@{}; foreach($n in $x.Event.EventData.Data){$d[[string]$n.Name]=[string]$n.'#text'};
 @{recordId=[long]$e.RecordId;time=$e.TimeCreated.ToUniversalTime().ToString('o');pid=[long][Convert]::ToInt64($d['NewProcessId'],16);creatorPid=[long][Convert]::ToInt64($d['ProcessId'],16);image=$d['NewProcessName'];commandLine=$d['CommandLine'];elevation=$d['TokenElevationType'];label=$d['MandatoryLabel']} });
@{events=$items}|ConvertTo-Json -Depth 4 -Compress`,
        Object.fromEntries([['TAU_Q_SINCE', String(recordId)]]),
        { timeoutMilliseconds: 300_000, maxBufferBytes: 256 * 1024 * 1024 },
      ),
    )
    .events.map((event) => ({
      recordId: event.recordId,
      time: event.time,
      pid: event.pid,
      creatorPid: event.creatorPid,
      image: event.image ?? '',
      commandLine: event.commandLine ?? '',
      elevationType: elevationTypeOf(event.elevation ?? undefined),
      integrityRid: integrityOf(event.label ?? undefined),
    }));

/** One observed window and its classification, as written to the drill evidence (command lines only for Tau's). */
export type WindowsElevationWindow = Readonly<{
  baseline: WindowsTokenBaseline;
  fromRecordId: number;
  startedAt: string;
  endedAt: string;
  control: Readonly<{ pid: number; recordId: number; commandLine: true }>;
  starts: number;
  elevated: readonly WindowsElevatedStart[];
}>;

/** Evidence form of a window: command lines of starts Tau did not cause are dropped (they are not Tau's to publish). */
export const windowsElevationEvidence = (window: WindowsElevationWindow): unknown => ({
  ...window,
  elevated: window.elevated.map((start) =>
    start.attributed
      ? { ...start, commandLine: start.commandLine.slice(0, 1024) }
      : { ...start, image: basenameOf(start.image), commandLine: undefined },
  ),
});

/** A started observation: plain data, so a later process (a workflow step) can collect it. */
export const windowsElevationObserverSchema = z.strictObject({
  recordId: z.number().int(),
  baseline: z.strictObject({ elevationType: z.number().int(), integrityRid: z.number().int() }),
  tauPids: z.array(z.number().int()),
  tauDirectories: z.array(z.string()),
  startedAt: z.string(),
  control: z.strictObject({ pid: z.number().int(), marker: z.string() }),
});
export type WindowsElevationObserver = z.infer<typeof windowsElevationObserverSchema>;

/**
 * Start recording process creation on this disposable host: Security auditing of process creation with command lines,
 * a larger Security log, the observer's own token as the baseline, and Tau's live processes. A control process is
 * started at once and must appear in the window, so an empty window can never mean an unobserved one.
 *
 * @param options - The live Tau main process, if any, and Tau's installation directories.
 * @returns The observation to pass to {@link collectWindowsElevations}.
 */
export const startWindowsElevationObserver = (
  options: Readonly<{ tauMainPid?: number | undefined; tauDirectories: readonly string[] }>,
): WindowsElevationObserver => {
  host();
  const started = z
    .object({
      recordId: z.number().int(),
      elevationType: z.number().int(),
      integrityRid: z.number().int(),
      processes: z.array(z.object({ pid: z.number().int(), parentPid: z.number().int() })),
    })
    .parse(
      powershell(
        String.raw`${tokenInterop}
& auditpol.exe /set '/subcategory:{0CCE922B-69AE-11D9-BED3-505054503030}' /success:enable | Out-Null; if($LASTEXITCODE -ne 0){throw 'auditpol could not enable process creation auditing'};
New-Item -Path 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Policies\System\Audit' -Force | Out-Null;
Set-ItemProperty -Path 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Policies\System\Audit' -Name ProcessCreationIncludeCmdLine_Enabled -Value 1 -Type DWord;
& wevtutil.exe sl Security /ms:536870912 | Out-Null; if($LASTEXITCODE -ne 0){throw 'wevtutil could not size the Security log'};
$last=@(Get-WinEvent -LogName Security -MaxEvents 1)[0].RecordId;
$processes=@(Get-CimInstance Win32_Process | ForEach-Object {@{pid=[int]$_.ProcessId;parentPid=[int]$_.ParentProcessId}});
@{recordId=[long]$last;elevationType=[TauQualificationToken]::Read($PID,18);integrityRid=[TauQualificationToken]::Read($PID,25);processes=$processes}|ConvertTo-Json -Depth 4 -Compress`,
        {},
        { timeoutMilliseconds: 120_000, maxBufferBytes: 16 * 1024 * 1024 },
      ),
    );
  const tauPids = new Set<number>(options.tauMainPid === undefined ? [] : [options.tauMainPid]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const entry of started.processes) {
      if (!tauPids.has(entry.pid) && tauPids.has(entry.parentPid) && entry.pid !== entry.parentPid) {
        tauPids.add(entry.pid);
        grew = true;
      }
    }
  }
  const startedAt = new Date().toISOString();
  const marker = `tau-elevation-control-${createHash('sha256').update(`${startedAt}:${process.pid}`).digest('hex').slice(0, 16)}`;
  const control = spawnSync(join(process.env['SystemRoot']!, 'System32', 'cmd.exe'), ['/d', '/c', 'rem', marker], {
    timeout: 30_000,
    windowsHide: true,
  });
  if (control.status !== 0) {
    throw new QualificationUnavailable('The elevation observer could not start its control process');
  }
  return {
    recordId: started.recordId,
    baseline: { elevationType: started.elevationType, integrityRid: started.integrityRid },
    tauPids: [...tauPids],
    tauDirectories: [...options.tauDirectories],
    startedAt,
    control: { pid: control.pid, marker },
  };
};

/**
 * Read and classify every process started since {@link startWindowsElevationObserver}.
 *
 * @throws {QualificationUnavailable} When the control process is not in the window with its command line.
 */
export const collectWindowsElevations = (observer: WindowsElevationObserver): WindowsElevationWindow => {
  host();
  const starts = readWindowsProcessStarts(observer.recordId);
  const seen = starts.find(
    (start) => start.pid === observer.control.pid && start.commandLine.includes(observer.control.marker),
  );
  if (seen === undefined) {
    throw new QualificationUnavailable(
      'The elevation observer did not see its control process with its command line; the window is unobserved',
    );
  }
  return {
    baseline: observer.baseline,
    fromRecordId: observer.recordId,
    startedAt: observer.startedAt,
    endedAt: new Date().toISOString(),
    control: { pid: observer.control.pid, recordId: seen.recordId, commandLine: true },
    starts: starts.length,
    elevated: classifyWindowsElevations({
      starts,
      baseline: observer.baseline,
      tauPids: observer.tauPids,
      tauDirectories: observer.tauDirectories,
    }),
  };
};

/** What {@link createWindowsUpdateDrill} reads and does on the host; injectable for tests. */
export type WindowsUpdateDrillSeams = Readonly<{
  /** The sandbox payload the installation carries now. */
  layout: () => Promise<WindowsSandboxLayout>;
  /** What the installed build left on the machine ({@link observeWindowsSandboxBaseline}). */
  observeBaseline: () => Promise<WindowsSandboxBaseline>;
  startObserver: (tauMainPid: number) => WindowsElevationObserver;
  collect: (observer: WindowsElevationObserver) => WindowsElevationWindow;
  /** The first candidate's repair around the click ({@link repairWindowsSandboxOnce}). */
  repair: typeof repairWindowsSandboxOnce;
  /** The person's one click on Set up in the stage's app, answering the renderer's evidence of it. */
  clickSetUp: (stage: 'b' | 'c', pid: number) => Promise<unknown>;
  /** Write one transition's evidence, `qualification-update-drill-<from>-<to>.json`. */
  writeEvidence: (name: string, evidence: unknown) => Promise<void>;
}>;

/**
 * The update drill across a chain's updates (charter W7, row U01): each update is a window from the launch before it to
 * the launch after it. After every launch but the last, what that build left on the machine is read and a window opens;
 * before the next launch the update's payload is read, and a v1 install updating to the component (the first
 * candidate) gets the person's one click on Set up; after it, the window is collected, written, and judged. A repair
 * that fails still writes its window's evidence before its error is thrown.
 *
 * @param seams - The host reads and actions.
 * @returns The two hooks the route calls around each stage's render.
 */
export const createWindowsUpdateDrill = (
  seams: WindowsUpdateDrillSeams,
): Readonly<{
  beforeLaunch: (stage: 'a' | 'b' | 'c', pid: number) => Promise<void>;
  afterLaunch: (stage: 'a' | 'b' | 'c', pid: number) => Promise<void>;
}> => {
  let installed: WindowsSandboxBaseline | undefined;
  let window: { from: 'a' | 'b'; observer: WindowsElevationObserver } | undefined;
  let next: WindowsSandboxLayout | undefined;
  let migration: WindowsMigrationObservation | undefined;
  let setUp: unknown;
  const write = async (
    transition: Readonly<{
      from: 'a' | 'b';
      to: 'b' | 'c';
      mode: WindowsUpdateDrillMode;
      installed: WindowsSandboxBaseline;
      update: WindowsSandboxLayout;
      observed: WindowsElevationWindow;
      failure?: unknown;
    }>,
  ) =>
    seams.writeEvidence(`qualification-update-drill-${transition.from}-${transition.to}.json`, {
      row: 'U01',
      mode: transition.mode,
      installed: transition.installed.kind,
      update: transition.update.kind,
      ...(migration ? { migration, setUp } : {}),
      ...(transition.failure === undefined
        ? {}
        : {
            failure:
              transition.failure instanceof Error ? transition.failure.message : JSON.stringify(transition.failure),
          }),
      window: windowsElevationEvidence(transition.observed),
    });
  return {
    async beforeLaunch(stage, pid) {
      if (stage === 'a' || window === undefined || installed === undefined) {
        return;
      }
      next = await seams.layout();
      migration = undefined;
      setUp = undefined;
      const mode = windowsUpdateDrillMode(installed, next);
      if (mode !== 'first-candidate' || installed.kind !== 'v1' || next.kind !== 'component') {
        return;
      }
      const { from, observer } = window;
      const update = next;
      const baseline = installed;
      try {
        // The first candidate: the person's one click on Set up, after the update and before the stage's render.
        migration = await seams.repair({
          component: next.component,
          v1AccountSid: installed.v1AccountSid,
          repair: async () => {
            setUp = await seams.clickSetUp(stage, pid);
          },
        });
      } catch (error) {
        // Keep the window's classified starts for the failed repair; the stage still fails with the repair's error.
        await (async () =>
          write({
            from,
            to: stage,
            mode,
            installed: baseline,
            update,
            observed: seams.collect(observer),
            failure: error,
          }))().catch(() => undefined);
        window = undefined;
        throw error;
      }
    },
    async afterLaunch(stage, pid) {
      if (window !== undefined && installed !== undefined && next !== undefined && stage !== 'a') {
        const observed = seams.collect(window.observer);
        const mode = windowsUpdateDrillMode(installed, next);
        await write({ from: window.from, to: stage, mode, installed, update: next, observed });
        if (mode === 'first-candidate') {
          assertWindowsSandboxMigrated(migration!);
        }
        if (mode !== 'not-applicable' && next.kind === 'component') {
          assertWindowsUpdateDrill({
            mode,
            elevated: observed.elevated,
            component: next.component,
            repair: migration?.repair,
          });
        }
      }
      window = undefined;
      if (stage === 'c') {
        return;
      }
      // Every launch but the last: read what this build left, then observe its update, whatever the last one was.
      installed = await seams.observeBaseline();
      window = { from: stage, observer: seams.startObserver(pid) };
    },
  };
};

const packageSchema = z.object({
  version: z.string(),
  tauDesktop: z.object({
    channel: z.enum(['production', 'staging']).default('production'),
    sourceCommit: z.string(),
    environmentOverrides: z.literal(false).optional(),
  }),
});
/** Admission mirrors desktopManifestFields: production and disabled overrides are omitted. */
export const windowsQualificationPackageSchema = packageSchema;

/** Check exact installer bytes before granting the native installer any execution authority. */
export const verifyWindowsQualificationArtifact = async (candidate: QualificationCandidate): Promise<string> => {
  const manifest = parseDesktopArtifactManifest(candidate.manifest);
  if (candidate.route !== 'windows-nsis') {
    throw new Error('Wrong Windows route');
  }
  const artifact = manifest.artifacts.find((item) => item.kind === 'windows-nsis');
  if (!artifact) {
    throw new Error('Missing NSIS artifact');
  }
  const path = join(candidate.artifactDirectory, artifact.name);
  const info = await lstat(path);
  if ((await hashFile(path)) !== artifact.sha256 || info.size !== artifact.size) {
    throw new Error('NSIS candidate bytes differ');
  }
  return path;
};

/** Extract exact authenticated NSIS payload bytes without executing the installer. */
export const windowsQualificationPayloadHashes = async (
  candidate: QualificationCandidate,
): Promise<{ executableSha256: string; asarSha256: string }> => {
  const installer = await verifyWindowsQualificationArtifact(candidate);
  const scratch = await realpath(await mkdtemp(join(tmpdir(), 'tau-qualification-nsis-')));
  const unpack = (source: string, destination: string): void => {
    const result = spawnSync('7z', ['x', '-y', `-o${destination}`, source], {
      encoding: 'utf8',
      timeout: 180_000,
      maxBuffer: 1024 * 1024,
    });
    if (result.status !== 0) {
      throw new QualificationUnavailable(`NSIS payload extraction failed: ${result.stderr || result.error?.message}`);
    }
  };
  try {
    const container = join(scratch, 'container');
    unpack(installer, container);
    const entries = await readdir(container, { recursive: true, withFileTypes: true });
    const archives = entries.filter((entry) => entry.isFile() && entry.name === 'app-64.7z');
    if (archives.length !== 1) {
      throw new Error('NSIS must contain exactly one x64 payload');
    }
    const payload = join(scratch, 'payload');
    unpack(join(archives[0]!.parentPath, archives[0]!.name), payload);
    return {
      executableSha256: await hashFile(join(payload, 'Tau.exe')),
      asarSha256: await hashFile(join(payload, 'resources/app.asar')),
    };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
};

/** Release mode requires a configured exact Authenticode publisher; fixture mode is diagnostic only. */
export const createWindowsQualificationDriver = (
  options: QualificationDriverOptions & { publisher?: string; cleanHost?: WindowsConsumerRun },
): QualificationPlatformDriver & { windowsAcceptance?(): WindowsConsumerAcceptance } => {
  host();
  let { installationPath } = options;
  if (!isAbsolute(installationPath) || /["\r\n]/u.test(installationPath)) {
    throw new Error('Unsafe installation path');
  }
  if (options.mode === 'release' && !options.publisher?.trim()) {
    throw new QualificationUnavailable('Release qualification requires the configured Authenticode publisher');
  }
  if (options.cleanHost && options.mode !== 'release') {
    throw new QualificationUnavailable('Consumer qualification requires signed release candidates');
  }
  const installs: WindowsConsumerInstall[] = [];
  const visibleInstall = async (candidate: QualificationCandidate, stage: 'initial' | 'reinstall'): Promise<void> => {
    const run = options.cleanHost!;
    const manifest = parseDesktopArtifactManifest(candidate.manifest);
    if (manifest.channel !== 'staging') {
      throw new Error('Consumer qualification is staging only');
    }
    // Package-windows.mts uses oneClick/per-user with maker name tau-desktop. NSIS 26.18 resolves
    // UserProgramFiles/tau-desktop, unless its UUID-v5 application registration retains a previous location.
    const destination = z.strictObject({ programs: z.string(), retained: z.boolean() }).parse(
      powershell(String.raw`${tokenInterop}
@{programs=[TauQualificationToken]::Programs();retained=(Test-Path 'HKCU:\Software\0a1de57f-6fb2-5d9c-9ba2-127e3cd9dca5')}|ConvertTo-Json -Compress`),
    );
    const selectedPath = await admitWindowsConsumerDestination(destination.programs, destination.retained);
    if (stage === 'reinstall' && selectedPath.toLowerCase() !== installationPath.toLowerCase()) {
      throw new Error('Consumer destination changed');
    }
    installationPath = selectedPath;
    const artifact = manifest.artifacts.find((entry) => entry.kind === 'windows-nsis')!;
    const directory = join(run.directory, stage);
    await mkdir(directory, { recursive: false });
    const url = new URL(`/releases/${encodeURIComponent(manifest.tag)}/${artifact.name}`, run.origin).href;
    const download = await run.download({ url, directory, name: artifact.name });
    const info = await lstat(download.path);
    if ((await hashFile(download.path)) !== artifact.sha256 || info.size !== artifact.size) {
      throw new Error('Browser installer bytes differ');
    }
    await verifyWindowsSignature({
      path: download.path,
      publisher: options.publisher!,
      ...windowsProductIdentity(manifest, 'installer'),
    });
    const zoneIdentifier = z
      .string()
      .parse(
        powershell(
          String.raw`Get-Content -LiteralPath $env:TAU_Q_DOWNLOAD -Stream Zone.Identifier -Raw | ConvertTo-Json`,
          Object.fromEntries([['TAU_Q_DOWNLOAD', download.path]]),
        ),
      );
    if (!hasWindowsInternetZone(zoneIdentifier)) {
      throw new Error('Internet-zone MOTW unavailable');
    }
    const binding = {
      nonce: run.nonce,
      hostSha256: windowsConsumerHostDigest(run.host),
      stage,
      artifactSha256: artifact.sha256,
      requestedAt: Date.now(),
    };
    await writeFile(
      join(directory, 'request.json'),
      JSON.stringify({
        ...binding,
        installer: download.path,
        responseTemplate: {
          ...binding,
          observedAt: null,
          observer: null,
          launchedFrom: null,
          defaultDestination: null,
          freshCapturesForRequest: null,
          smartScreen: { checkAppsAndFiles: 'unknown', result: 'unknown', publisher: null },
          uac: 'unknown',
          installer: 'unknown',
          screenshots: ['security-settings', 'installer-result'].map((kind) => ({
            kind,
            name: null,
            capturedAt: null,
            sha256: null,
            size: null,
          })),
        },
        instruction:
          'Open this exact download through Explorer or browser downloads without command-line arguments or changing destination. Capture new screenshots for this request; never reuse prior captures. Observe SmartScreen, publisher, UAC and visible installation. Save response.json plus referenced screenshots in this directory. Never disable protection or supply administrator credentials.',
      }),
      { flag: 'wx' },
    );
    const response = await readWindowsConsumerResponse(join(directory, 'response.json'), Date.now() + 1_800_000);
    const manual = assertWindowsConsumerManual(response, binding, options.publisher!);
    if (manual.observedAt > Date.now()) {
      throw new Error('Future manual observation');
    }
    await Promise.all(
      manual.screenshots.map(async (screenshot) => {
        const path = join(directory, screenshot.name);
        const file = await lstat(path);
        if (
          file.birthtimeMs < binding.requestedAt ||
          file.mtimeMs < binding.requestedAt ||
          file.mtimeMs > Date.now() ||
          (await hashFile(path)) !== screenshot.sha256 ||
          file.size !== screenshot.size
        ) {
          throw new Error('Manual screenshot bytes differ');
        }
      }),
    );
    const registered = z
      .string()
      .min(1)
      .parse(
        powershell(String.raw`
$user=@(Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*' -ErrorAction SilentlyContinue | Where-Object {$_.DisplayName -eq 'Tau Staging'}); if($user.Count -ne 1){throw 'Expected one per-user registration'};
[string](Get-ItemProperty -LiteralPath ('HKCU:\Software\'+$user[0].PSChildName)).InstallLocation | ConvertTo-Json`),
      );
    const canonical = await realpath(registered);
    if (
      canonical.toLowerCase() !== installationPath.toLowerCase() ||
      canonical.toLowerCase() !== resolve(registered).toLowerCase()
    ) {
      throw new Error('Consumer installation escaped its per-user location');
    }
    installationPath = canonical;
    installs.push({
      stage,
      artifact: { name: artifact.name, sha256: artifact.sha256, size: artifact.size },
      download: { browser: download.browser, url, sha256: artifact.sha256, size: info.size, zoneIdentifier },
      installedPath: installationPath,
      requestedAt: binding.requestedAt,
      completedAt: Date.now(),
      manual,
    });
  };
  const lifecycle = createQualificationReinstallGuard();
  let installed = false;
  let active: QualificationCandidate | undefined;
  const verifyInstalledSignature = async (
    path: string,
    release: Parameters<typeof windowsProductIdentity>[0],
  ): Promise<void> => {
    if (options.mode === 'release') {
      await verifyWindowsSignature({
        path,
        publisher: options.publisher!,
        ...windowsProductIdentity(release, 'executable'),
      });
    }
  };
  const observe: QualificationPlatformDriver['observe'] = async (candidate) => {
    host();
    const manifest = parseDesktopArtifactManifest(candidate.manifest);
    const expected = await windowsQualificationPayloadHashes(candidate);
    const executablePath = join(installationPath, 'Tau.exe');
    const asar = join(installationPath, 'resources/app.asar');
    const executableSha256 = await hashFile(executablePath);
    const asarSha256 = await hashFile(asar);
    if (executableSha256 !== expected.executableSha256) {
      throw new Error('Installed Windows executable differs from authenticated NSIS');
    }
    if (asarSha256 !== expected.asarSha256) {
      throw new Error('Installed Windows payload differs from authenticated NSIS');
    }
    uncache(asar);
    const metadata = packageSchema.parse(JSON.parse(extractFile(asar, 'package.json').toString()));
    if (
      metadata.version !== manifest.version ||
      metadata.tauDesktop.sourceCommit !== manifest.sourceCommit ||
      metadata.tauDesktop.channel !== manifest.channel
    ) {
      throw new Error('Installed Windows source identity differs');
    }
    const marker = parseDesktopInstallation(
      JSON.parse(await readFile(join(installationPath, 'resources/desktop-installation.json'), 'utf8')),
      { platform: 'win32', arch: 'x64', channel: manifest.channel, version: manifest.version },
    );
    if (
      marker.route !== 'windows-nsis' ||
      marker.tag !== manifest.tag ||
      marker.sourceCommit !== manifest.sourceCommit ||
      marker.trust !== (options.mode === 'release' ? 'release' : 'test') ||
      (options.mode === 'release' && marker.publisher !== options.publisher)
    ) {
      throw new Error('Installed Windows trust/identity differs');
    }
    const name = manifest.channel === 'staging' ? 'Tau Staging' : 'Tau';
    await verifyInstalledSignature(executablePath, manifest);
    const scheme = manifest.channel === 'staging' ? 'tau-staging' : 'tau';
    const registration = z
      .object({
        user: z.number(),
        machine: z.number(),
        command: z.string(),
        machineProtocol: z.boolean(),
        installation: z.string(),
      })
      .parse(
        powershell(
          String.raw`
$user=@(Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*' -ErrorAction SilentlyContinue | Where-Object {$_.DisplayName -eq $env:TAU_Q_NAME});
$machine=@(Get-ItemProperty 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*','HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*' -ErrorAction SilentlyContinue | Where-Object {$_.DisplayName -eq $env:TAU_Q_NAME});
$key='HKCU:\Software\Classes\'+$env:TAU_Q_SCHEME+'\shell\open\command';
# electron-builder stores InstallLocation under Software/<GUID>, separate from its same-GUID uninstall entry.
@{user=$user.Count;machine=$machine.Count;command=(Get-Item $key).GetValue('');machineProtocol=(Test-Path ('HKLM:\Software\Classes\'+$env:TAU_Q_SCHEME));installation=[string](Get-ItemProperty -LiteralPath ('HKCU:\Software\'+$user[0].PSChildName)).InstallLocation} | ConvertTo-Json -Compress`,
          Object.fromEntries([
            ['TAU_Q_NAME', name],
            ['TAU_Q_SCHEME', scheme],
          ]),
        ),
      );
    if (
      registration.user !== 1 ||
      registration.machine !== 0 ||
      registration.machineProtocol ||
      registration.command.toLowerCase() !== `"${executablePath}" "%1"`.toLowerCase() ||
      resolve(registration.installation).toLowerCase() !== resolve(installationPath).toLowerCase()
    ) {
      throw new Error('Windows per-user registration differs from installed executable');
    }
    active = candidate;
    lifecycle.observed(candidate);
    return {
      route: 'windows-nsis',
      channel: manifest.channel,
      tag: manifest.tag,
      version: manifest.version,
      sourceCommit: manifest.sourceCommit,
      executablePath,
      executableSha256,
      asarSha256,
      installationPath,
      measurements: {
        registration: JSON.stringify(registration),
        trust: options.mode,
        expectedExecutableSha256: expected.executableSha256,
        expectedAsarSha256: expected.asarSha256,
        candidateArtifactSha256: manifest.artifacts.find((item) => item.kind === 'windows-nsis')!.sha256,
      },
    };
  };
  return {
    ...(options.cleanHost
      ? {
          windowsAcceptance: (): WindowsConsumerAcceptance => ({ kind: 'vm', host: options.cleanHost!.host, installs }),
        }
      : {}),
    async install(candidate) {
      if (installed) {
        throw new Error('Driver installs initial baseline only; use shipping updater for later candidates');
      }
      const manifest = parseDesktopArtifactManifest(candidate.manifest);
      const existingPath = await lstat(installationPath).catch((error: unknown) => {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
          return undefined;
        }
        throw error;
      });
      const name = manifest.channel === 'staging' ? 'Tau Staging' : 'Tau';
      const existingRegistrations = z.number().parse(
        powershell(
          String.raw`
$items=@(Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*','HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*','HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*' -ErrorAction SilentlyContinue | Where-Object {$_.DisplayName -eq $env:TAU_Q_NAME}); $items.Count | ConvertTo-Json`,
          Object.fromEntries([['TAU_Q_NAME', name]]),
        ),
      );
      if (existingPath ?? existingRegistrations !== 0) {
        throw new QualificationUnavailable(
          'Clean Windows qualification requires absent target and channel installation',
        );
      }
      const path = await verifyWindowsQualificationArtifact(candidate);
      if (options.mode === 'release') {
        await verifyWindowsSignature({
          path,
          publisher: options.publisher!,
          ...windowsProductIdentity(manifest, 'installer'),
        });
      }
      if (options.cleanHost) {
        await visibleInstall(candidate, 'initial');
      } else {
        executeInstaller(path, ['/S', `/D=${installationPath}`]);
        /* The hosted runner is an administrator: set the sandbox up before any renderer step uses Build123d. A fixture
           installer (`test-windows-package`) carries a synthetic payload with no helper and runs no renderer. */
        if (options.mode === 'release') {
          console.log(
            `Windows sandbox provisioned by: ${await provisionWindowsQualificationSandbox(installationPath)}`,
          );
        }
      }
      installed = true;
      lifecycle.installed();
      return observe(candidate);
    },
    async reinstall(candidate, preservedFiles) {
      lifecycle.admit(candidate, preservedFiles);
      await Promise.all(
        preservedFiles.map(async (file) => {
          if ((await hashFile(file.path)) !== file.sha256) {
            throw new Error('Preserved file changed before reinstall');
          }
        }),
      );
      const path = await verifyWindowsQualificationArtifact(candidate);
      const manifest = parseDesktopArtifactManifest(candidate.manifest);
      if (options.mode === 'release') {
        await verifyWindowsSignature({
          path,
          publisher: options.publisher!,
          ...windowsProductIdentity(manifest, 'installer'),
        });
      }
      if (options.cleanHost) {
        await visibleInstall(candidate, 'reinstall');
      } else {
        executeInstaller(path, ['/S', `/D=${installationPath}`]);
      }
      const observation = await observe(candidate);
      await Promise.all(
        preservedFiles.map(async (file) => {
          if ((await hashFile(file.path)) !== file.sha256) {
            throw new Error('Reinstall changed preserved user file');
          }
        }),
      );
      return observation;
    },
    observe,
    async measureSecurity(processes) {
      const ids = [processes.mainPid, ...processes.rendererPids, ...processes.nativeChildPids];
      if (
        processes.rendererPids.length === 0 ||
        processes.nativeChildPids.length === 0 ||
        ids.some((pid) => !Number.isSafeInteger(pid) || pid < 1) ||
        new Set(ids).size !== ids.length
      ) {
        throw new QualificationUnavailable('Live distinct main, renderer and native child PIDs are required');
      }
      const result = powershell(
        String.raw`
${tokenInterop}
$items=@(); foreach($idValue in ($env:TAU_Q_PIDS | ConvertFrom-Json)) {
 $p=Get-CimInstance Win32_Process -Filter ('ProcessId='+$idValue); if(!$p.ExecutablePath -or !$p.CommandLine){throw 'Process observation unavailable'};
 $items+=@{pid=[int]$idValue;executable=$p.ExecutablePath;commandLine=$p.CommandLine;measurements=@{parentPid=[string]$p.ParentProcessId;integrityRid=[string][TauQualificationToken]::Read($idValue,25);elevated=[string][TauQualificationToken]::Read($idValue,20);appContainer=[string][TauQualificationToken]::Read($idValue,29)}};
}
$os=Get-CimInstance Win32_OperatingSystem;
@{platform='win32';architecture=$env:PROCESSOR_ARCHITECTURE;osVersion=($os.Caption+' '+$os.Version+' '+$os.BuildNumber);measurements=@{runnerElevated=[string][TauQualificationToken]::Read($PID,20);uacEnabled=[string](Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System').EnableLUA;trustMode=$env:TAU_Q_MODE};processes=$items}|ConvertTo-Json -Depth 6 -Compress`,
        Object.fromEntries([
          ['TAU_Q_PIDS', JSON.stringify(ids)],
          ['TAU_Q_MODE', options.mode],
        ]),
      );
      const observation = z
        .object({
          platform: z.string(),
          architecture: z.string(),
          osVersion: z.string(),
          measurements: z.record(z.string(), z.string()),
          processes: z.array(
            z.object({
              pid: z.number(),
              executable: z.string(),
              commandLine: z.string(),
              measurements: z.record(z.string(), z.string()),
            }),
          ),
        })
        .parse(result);
      if (options.cleanHost) {
        observation.measurements['consumerHost'] = JSON.stringify(
          observeWindowsConsumerHost(options.cleanHost.host.runner),
        );
      }
      return observation;
    },
    async remove(preservedFiles) {
      lifecycle.assertRemoval();
      if (!active) {
        throw new Error('No observed installation to remove');
      }
      await Promise.all(
        preservedFiles.map(async (file) => {
          if ((await hashFile(file.path)) !== file.sha256) {
            throw new Error('Preserved file changed before uninstall');
          }
        }),
      );
      const files = await readdir(installationPath);
      const uninstallers = files.filter((name) => /^Uninstall.*\.exe$/iu.test(name));
      if (uninstallers.length !== 1) {
        throw new Error('Ambiguous uninstaller');
      }
      const uninstaller = uninstallers[0]!;
      const uninstallerSha256 = await hashFile(join(installationPath, uninstaller));
      executeInstaller(join(installationPath, uninstaller), ['/S', `_?=${installationPath}`]);
      try {
        await lstat(join(installationPath, 'Tau.exe'));
        throw new Error('Uninstaller retained executable');
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
          throw error;
        }
      }
      await removeWindowsUninstallerRemainder({ installationPath, uninstaller, sha256: uninstallerSha256 });
      await Promise.all(
        preservedFiles.map(async (file) => {
          if ((await hashFile(file.path)) !== file.sha256) {
            throw new Error('Uninstall changed preserved user file');
          }
        }),
      );
      lifecycle.removed(preservedFiles);
    },
  };
};
