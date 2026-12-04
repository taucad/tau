/**
 * Native kernel workers on Windows, contained by `tau-sandbox-launcher.exe launch` (`windows-sandbox/README.md`, "Launch
 * protocol"): the same launcher and the same installed component as the contained shell, with a per-launch AppContainer
 * package SID, read on the runtime root and the workspace mirror, write on the artifact root only, no network, and the
 * helper's kill-on-close job. The helper hashes the executable through a handle it holds until the process exists, so
 * a launch names the digest the host verified.
 *
 * The POSIX sandbox wraps a command line; Windows contains a process through a framed conversation with the helper.
 * {@link windowsNativeLaunchVector} therefore returns the helper's own command line carrying the launch, and
 * {@link spawnWindowsNative} speaks the protocol and answers as a child process whose standard streams are the worker's
 * and whose `exit` comes only once the helper has restored every folder permission it changed.
 *
 * Crash recovery: each launch journals its permission changes at `<journalDirectory>/<id>.acl.json` and records its
 * owner and helper processes at `<id>.native.json` before anything starts. {@link recoverWindowsNativeJournals} runs the
 * helper's `restore` for every journal whose owner and helper are gone, once, before this host's first launch.
 *
 * State: every attempt reads the sandbox's one typed state (charter D9, {@link WindowsSandboxState}) from the helper's
 * `status --quick`, and nothing about an earlier refusal is remembered. Each state change and each refusal is one record
 * line on standard error, which the desktop's kernel utility diagnostics turn into log records. A launch never starts
 * setup (charter D3, I2): the installer provisions the sandbox, and a state setup repairs is refused with that state, for
 * the desktop's one "Set up Tau's sandbox" action, which runs only on the person's click.
 */
import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { realpathSync } from 'node:fs';
import { lstat, mkdir, open, readFile, readdir, realpath, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';

import { z } from 'zod';

import {
  createWindowsFrameDecoder,
  decodeWindowsHelperFrame,
  encodeWindowsFrame,
  encodeWindowsHostFrame,
  windowsAppOutdatedRequirement,
  windowsComponentOutdatedRequirement,
  windowsSandboxProtocolVersion,
} from '#shell/windows-sandbox-protocol.js';
import type { WindowsHelperFrame, WindowsLaunchSpec } from '#shell/windows-sandbox-protocol.js';

/** Starts the helper with arguments; tests replace it with a stand-in. @public */
export type WindowsNativeHelperSpawn = (arguments_: readonly string[]) => ChildProcessWithoutNullStreams;

/**
 * How this host reaches the Windows sandbox for native workers. The services host configures it, from the same
 * helper, gate and install the contained shell uses, before its first native launch.
 *
 * @public
 */
export type WindowsNativeSandboxOptions = Readonly<{
  /** `tau-sandbox-launcher.exe`, as the shell's composition resolves it. */
  helperPath: string;
  /** A host-owned directory outside every grant for this host's launch journals and receipts. */
  journalDirectory: string;
  /** Starts the helper; defaults to spawning {@link WindowsNativeSandboxOptions.helperPath} without a window. */
  spawnHelper?: WindowsNativeHelperSpawn | undefined;
  /** Whether a process exists; defaults to a signal-0 probe, which reads another account's process as alive. */
  processAlive?: ((pid: number) => boolean) | undefined;
}>;

/** The launch the host hands the helper: the shell's spec, with the native fields of protocol version 1. @public */
export type WindowsNativeLaunchSpec = WindowsLaunchSpec &
  Readonly<{
    /** `sha256:<64 lowercase hex>`: required for an executable outside `%ProgramFiles%` and `%SystemRoot%`. */
    executableDigest: string;
    stdio: Readonly<{ kind: 'pipes'; input: true }>;
    /** Never set: an omitted network is none at all (the AppContainer has no network capability). */
    network?: undefined;
  }>;

/** The host's own command for one native launch, as {@link windowsNativeLaunchVector} returns it. @public */
export type WindowsNativeLaunchRequest = Readonly<{
  executablePath: string;
  executableSha256: string;
  arguments: readonly string[];
  readablePaths: readonly string[];
  writablePath: string;
  workingDirectory: string;
}>;

const launchArgumentPrefix = '--tau-native-launch=';
/** Largest input frame sent; the helper's frame limit is far larger, and a smaller frame keeps the pipe moving. */
const inputFrameBytes = 1024 * 1024;
/** Host frame `close-input` (`0x06`): the worker's standard input reaches end of file. */
const closeInputFrameType = 0x06;
const hexDigest = /^[\da-f]{64}$/u;

const receiptSchema = z.strictObject({
  version: z.literal(1),
  executionId: z.uuid(),
  owner: z.strictObject({ pid: z.number().int().positive() }),
  launcherPid: z.number().int().positive().optional(),
  runnerPid: z.number().int().positive().optional(),
});
type Receipt = z.infer<typeof receiptSchema>;

const carriedLaunchSchema = z.strictObject({
  executionId: z.uuid(),
  executablePath: z.string().min(1),
  executableSha256: z.string().regex(hexDigest),
  arguments: z.array(z.string()),
  readablePaths: z.array(z.string().min(1)),
  writablePath: z.string().min(1),
  workingDirectory: z.string().min(1),
});
type CarriedLaunch = z.infer<typeof carriedLaunchSchema>;

let configured: WindowsNativeSandboxOptions | undefined;
let recovery: Promise<void> | undefined;
/* The state last written to diagnostics: only so a record is written when it changes. No launch decision reads it. */
let lastState: WindowsSandboxState | undefined;
/* The last `ready` reading, whose versions a launch refusal's record carries. */
let lastReading: WindowsSandboxStateReading | undefined;

/** The helper's own word that its elevated `setup` repairs a refusal (`windows-sandbox/src/launcher/win/launch.rs`). */
const setupRepairs = '(run setup again)';

/**
 * The one typed state of the Windows sandbox for this person (charter D9), read afresh on every attempt.
 *
 * - `ready`: a launch may go ahead.
 * - `not-provisioned`: no install record, or none for this person; setup has not run.
 * - `component-outdated`: the app's launcher speaks a protocol newer than the installed component serves.
 * - `app-outdated`: the app's launcher is older than the oldest launcher the installed component serves.
 * - `volume-not-granted`: a volume root lacks the sandbox's volume capability grant.
 * - `needs-repair`: an install record exists but something setup put in place is missing or damaged.
 * - `unsupported`: the helper cannot run or answer on this computer.
 *
 * @public
 */
export type WindowsSandboxState =
  | 'ready'
  | 'not-provisioned'
  | 'component-outdated'
  | 'app-outdated'
  | 'volume-not-granted'
  | 'needs-repair'
  | 'unsupported';

/** The states the elevated `setup` repairs; every other state but `ready` needs an app update or nothing helps. @public */
export const windowsSandboxStatesSetupRepairs: ReadonlySet<WindowsSandboxState> = new Set([
  'not-provisioned',
  'component-outdated',
  'volume-not-granted',
  'needs-repair',
]);

/**
 * One reading of {@link WindowsSandboxState}, with why and the versions it was read against. The component's fields
 * are those of `status --quick` (charter "Shared contracts"); a component from before the launcher protocol does not
 * print them, and they are left out.
 *
 * @public
 */
export type WindowsSandboxStateReading = Readonly<{
  state: WindowsSandboxState;
  /** Operator text: why this state. */
  reason: string;
  /**
   * The launcher protocol of the app's launcher: the `launcherProtocol` its `status --quick` prints, which is what the
   * component compares; {@link windowsSandboxProtocolVersion} for a launcher that prints none.
   */
  launcherProtocol: number;
  /** The installed component's version (`componentVersion`, an integer). */
  componentVersion?: number | undefined;
  /** The newest launcher protocol the installed component serves. */
  protocol?: number | undefined;
  /** The oldest launcher protocol the installed component serves. */
  oldestSupportedLauncher?: number | undefined;
  /** How many people the install record lists. */
  persons?: number | undefined;
}>;

/**
 * The line prefix of a sandbox diagnostics record on standard error. The desktop's `kernelUtilityDiagnostics`
 * (`apps/desktop/src/main/diagnostics.ts`) reads the JSON after it into the log; both sides pin this literal.
 *
 * @public
 */
export const windowsSandboxRecordPrefix = 'tau-windows-sandbox-record ';

/** How long `status --quick` may take; it reads the install record and a profile only. */
const statusMilliseconds = 10_000;

/** How long the full `status` may take; it also reads the volume roots and queries the firewall. */
const fullStatusMilliseconds = 60_000;

/*
 * `status --quick` (`windows-sandbox/README.md`, "Commands"): `{"installed":false}` before setup, else the install
 * record with `installed`, `persons`, `currentPerson` (whether the record lists the Windows user asking, each person
 * having their own sandbox account), `profilePresent` and the component's three protocol fields; the launcher adds its
 * own `launcherProtocol` to either, and `legacyInstall` to either when a v1 install is still there (charter W6).
 * `accountPresent` (the asking person's account), `volumeRootsGranted`,
 * `firewallEnabled` and `rulesPresent` come only without `--quick`.
 */
const protocolNumber = z.number().int().nonnegative();
const statusSchema = z.looseObject({
  installed: z.boolean().optional(),
  launcherProtocol: protocolNumber.optional(),
  profilePresent: z.boolean().optional(),
  accountPresent: z.boolean().optional(),
  volumeRootsGranted: z.boolean().optional(),
  firewallEnabled: z.boolean().optional(),
  rulesPresent: z.boolean().optional(),
  componentVersion: protocolNumber.optional(),
  protocol: protocolNumber.optional(),
  oldestSupportedLauncher: protocolNumber.optional(),
  persons: z.array(z.looseObject({ sid: z.string() })).optional(),
  currentPerson: z.boolean().optional(),
  legacyInstall: z.boolean().optional(),
});

const runHelper = async (
  options: WindowsNativeSandboxOptions,
  arguments_: readonly string[],
  milliseconds: number,
): Promise<Readonly<{ code: number | undefined; output: string; diagnostic: string; failure?: string }>> => {
  let helper: ChildProcessWithoutNullStreams;
  try {
    helper = helperSpawn(options)(arguments_);
  } catch (error) {
    return {
      code: undefined,
      output: '',
      diagnostic: '',
      failure: `the helper could not be started: ${String(error)}`,
    };
  }
  helper.stdin.end();
  let output = '';
  let diagnostic = '';
  helper.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    output = (output + chunk).slice(0, 64 * 1024);
  });
  helper.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    diagnostic = `${diagnostic}${chunk}`.slice(-2000);
  });
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      helper.kill();
      resolve({
        code: undefined,
        output,
        diagnostic,
        failure: `the helper did not answer within ${String(milliseconds / 1000)} s`,
      });
    }, milliseconds);
    helper.once('error', (error) => {
      clearTimeout(timer);
      resolve({ code: undefined, output, diagnostic, failure: `the helper could not be started: ${error.message}` });
    });
    helper.once('close', (exitCode) => {
      clearTimeout(timer);
      resolve({ code: exitCode ?? undefined, output, diagnostic });
    });
  });
};

type SandboxStatus = z.infer<typeof statusSchema>;

/* The state an answered `status --quick` describes, and why, for a launcher speaking `launcherProtocol`. */
const stateOfStatus = (status: SandboxStatus, launcherProtocol: number): readonly [WindowsSandboxState, string] => {
  /*
   * A v1 install (charter W6): a helper from before the launcher protocol set the sandbox up with one shared account.
   * Nothing runs on it; the Set up action's one prompt converts it, with or without a v2 record beside it.
   */
  if (status.legacyInstall === true) {
    return ['needs-repair', 'migrate: the sandbox was set up by an earlier Tau and needs converting once'];
  }
  if (status.installed !== true) {
    return ['not-provisioned', 'the sandbox has not been set up on this computer'];
  }
  if (status.persons?.length === 0) {
    return ['not-provisioned', 'the sandbox install lists no person'];
  }
  /*
   * Each person has their own sandbox account (charter D8), so another person's setup provisions nobody else: the
   * launcher says whether the record lists the Windows user running this app. A launcher from before it says nothing,
   * and its own refusal then decides, logged with its state.
   */
  if (status.currentPerson === false) {
    return ['not-provisioned', 'the sandbox is set up on this computer, but not for this Windows user'];
  }
  /* The launcher refuses a component from before the protocol `component-outdated`, as it does here. */
  if (
    status.componentVersion === undefined ||
    status.protocol === undefined ||
    status.oldestSupportedLauncher === undefined
  ) {
    return ['component-outdated', 'the installed component predates the launcher protocol'];
  }
  if (launcherProtocol > status.protocol) {
    return [
      'component-outdated',
      `this app's launcher speaks protocol ${String(launcherProtocol)}, newer than the installed component's ${String(status.protocol)}`,
    ];
  }
  if (launcherProtocol < status.oldestSupportedLauncher) {
    return [
      'app-outdated',
      `this app's launcher speaks protocol ${String(launcherProtocol)}, older than the oldest the installed component serves (${String(status.oldestSupportedLauncher)})`,
    ];
  }
  if (status.accountPresent === false) {
    return ['needs-repair', 'the sandbox account is missing or was recreated'];
  }
  if (status.profilePresent === false) {
    return ['needs-repair', 'the sandbox account has no profile'];
  }
  if (status.volumeRootsGranted === false) {
    return ['volume-not-granted', "the sandbox's volume capability is not granted on the volume roots"];
  }
  /* The network fence, which only the full `status` reads. Setup restores its rules but does not turn the firewall on,
     so a firewall that is off is answered first: setting up cannot make that sandbox ready. */
  if (status.firewallEnabled === false) {
    return ['unsupported', 'Windows Firewall is off for a network profile, so the sandbox cannot fence the network'];
  }
  if (status.rulesPresent === false) {
    return ['needs-repair', "the sandbox's firewall rules or filters are missing"];
  }
  return ['ready', 'the sandbox is set up'];
};

/**
 * Read the sandbox's state from the helper's `status --quick`, which never elevates. Called on every attempt: no
 * earlier answer or refusal is remembered, so a cause repaired outside the app clears on the next attempt. With
 * `full`, the full `status` also reads the account, the volume roots and the network fence, which `launch` checks and
 * `--quick` skips: what the Set up action reads before it offers a prompt for a sandbox the quick read calls `ready`.
 *
 * @public
 * @param options - The configured sandbox.
 * @param reading - `full` for the full `status`.
 * @returns The state, its reason and the versions it was read against.
 */
export const readWindowsNativeSandboxState = async (
  options: WindowsNativeSandboxOptions,
  reading: Readonly<{ full?: boolean | undefined }> = {},
): Promise<WindowsSandboxStateReading> => {
  const run =
    reading.full === true
      ? await runHelper(options, ['status'], fullStatusMilliseconds)
      : await runHelper(options, ['status', '--quick'], statusMilliseconds);
  const stderr = run.diagnostic.trim() === '' ? '' : `; stderr: ${run.diagnostic.trim()}`;
  if (run.failure !== undefined || run.code !== 0) {
    return {
      state: 'unsupported',
      reason: `the sandbox helper's status did not answer: ${run.failure ?? `exit ${String(run.code)}`}${stderr}`,
      launcherProtocol: windowsSandboxProtocolVersion,
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(run.output);
  } catch {
    parsed = undefined;
  }
  const answer = statusSchema.safeParse(parsed);
  if (!answer.success) {
    return {
      state: 'unsupported',
      reason: `the sandbox helper's status is not a status: ${JSON.stringify(run.output.slice(0, 200))}${stderr}`,
      launcherProtocol: windowsSandboxProtocolVersion,
    };
  }
  const status = answer.data;
  const launcherProtocol = status.launcherProtocol ?? windowsSandboxProtocolVersion;
  const versions = {
    launcherProtocol,
    ...(status.componentVersion === undefined ? {} : { componentVersion: status.componentVersion }),
    ...(status.protocol === undefined ? {} : { protocol: status.protocol }),
    ...(status.oldestSupportedLauncher === undefined
      ? {}
      : { oldestSupportedLauncher: status.oldestSupportedLauncher }),
    ...(status.persons === undefined ? {} : { persons: status.persons.length }),
  };
  const [state, reason] = stateOfStatus(status, launcherProtocol);
  return { state, reason, ...versions };
};

/**
 * The state a launch refusal names, when it names one. A refusal that names none (a digest mismatch, another launch
 * holding the sandbox) leaves the state as the attempt read it.
 *
 * @param refusal - The helper's refusal.
 * @returns The state, or `undefined`.
 */
const refusalState = (
  refusal: Extract<WindowsHelperFrame, { type: 'refused' }>['refusal'],
): WindowsSandboxState | undefined => {
  if (refusal.status === 'unsupported') {
    return 'unsupported';
  }
  if (refusal.requirement === windowsComponentOutdatedRequirement) {
    return 'component-outdated';
  }
  if (refusal.requirement === windowsAppOutdatedRequirement) {
    return 'app-outdated';
  }
  /* The launcher's refusal messages (`launcher/win/launch.rs`); the refusal names no requirement for these. */
  if (refusal.message.includes('is not set up')) {
    return 'not-provisioned';
  }
  if (refusal.message.includes('volume capability is not granted')) {
    return 'volume-not-granted';
  }
  return refusal.message.includes(setupRepairs) ? 'needs-repair' : undefined;
};

type SandboxRecord = Readonly<
  { kind: 'state'; previous?: WindowsSandboxState | undefined } | { kind: 'refusal'; refusal: string }
> &
  WindowsSandboxStateReading;

/* One line, one write: the desktop reads it out of the kernel utility's standard error. */
const writeRecord = (record: SandboxRecord): void => {
  try {
    process.stderr.write(`${windowsSandboxRecordPrefix}${JSON.stringify(record)}\n`);
  } catch {
    // Diagnostics never fail a launch.
  }
};

/* Write the reading when its state differs from the last one written. */
const noteState = (reading: WindowsSandboxStateReading): void => {
  if (reading.state === lastState) {
    return;
  }
  const previous = lastState;
  lastState = reading.state;
  writeRecord({ kind: 'state', ...(previous === undefined ? {} : { previous }), ...reading });
};

const refuse = (reading: WindowsSandboxStateReading, refusal: string): Error => {
  writeRecord({ kind: 'refusal', refusal, ...reading });
  return new Error(refusal);
};

/**
 * Configure, or with `undefined` clear, how native workers reach the Windows sandbox in this process.
 *
 * @public
 * @param options - The helper, its journal directory and its install check.
 */
export const configureWindowsNativeSandbox = (options: WindowsNativeSandboxOptions | undefined): void => {
  configured = options;
  recovery = undefined;
  lastState = undefined;
  lastReading = undefined;
};

/**
 * Why this host cannot contain a native worker, for the preparation host's `nativeContainment`: refused before
 * anything downloads. Windows contains native workers only once a host configured the helper
 * ({@link configureWindowsNativeSandbox}); every other OS contains them in its own sandbox.
 *
 * @public
 * @param indicators - The host's operating system.
 * @param packageName - The package whose native variant is asked for.
 * @returns The refusal, or `undefined` when this host contains native workers.
 */
export const nativeSandboxRefusal = (indicators: Readonly<{ os: string }>, packageName: string): string | undefined =>
  indicators.os === 'win32' && configured === undefined
    ? `Native kernels do not run on Windows in this Tau: it has no Windows sandbox, and no native worker runs unsandboxed. Use macOS or Linux (glibc) for ${packageName}.`
    : undefined;

const defaultProcessAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !(error instanceof Error && 'code' in error && error.code === 'ESRCH');
  }
};

const helperSpawn = (options: WindowsNativeSandboxOptions): WindowsNativeHelperSpawn =>
  options.spawnHelper ??
  ((arguments_) =>
    spawn(options.helperPath, [...arguments_], {
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    }));

/**
 * Make a folder the person owns, and everything under it, auto-inherited (`SE_DACL_AUTO_INHERITED`) through the
 * helper's `auto-inherit` (README "Subcommands"), so objects later created there are auto-inherited too. It adds and
 * removes no ACE. Tau's dependency store needs it on an imaged profile whose folders are not auto-inherited, such as a
 * hosted runner's: objects unpacked there start without the flag, and an object created while a shell launch's
 * propagation walks its folder can come out protected, beyond every later grant (route qualification run
 * 46861860425).
 *
 * @public
 * @param helperPath - `tau-sandbox-launcher.exe`.
 * @param folder - An existing folder, by its real path.
 * @param spawnHelper - Starts the helper; tests replace it.
 * @returns The folder's DACL as SDDL, as the helper reads it back.
 * @throws {Error} With the helper's reason when it refuses or fails.
 */
export const autoInheritWindowsFolder = async (
  helperPath: string,
  folder: string,
  spawnHelper?: WindowsNativeHelperSpawn,
): Promise<string> => {
  const start: WindowsNativeHelperSpawn =
    spawnHelper ??
    ((arguments_) =>
      spawn(helperPath, [...arguments_], { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }));
  const helper = start(['auto-inherit', '--path', folder]);
  helper.stdin.end();
  let output = '';
  let diagnostic = '';
  helper.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    output = (output + chunk).slice(0, 64 * 1024);
  });
  helper.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    diagnostic = `${diagnostic}${chunk}`.slice(-2000);
  });
  const code = await new Promise<number | undefined>((resolve, reject) => {
    helper.once('error', reject);
    helper.once('close', (exitCode) => {
      resolve(exitCode ?? undefined);
    });
  });
  let reported: unknown;
  try {
    reported = code === 0 ? JSON.parse(output.trim()) : undefined;
  } catch {
    reported = undefined;
  }
  const answer = z.object({ autoInherited: z.literal(true), dacl: z.string() }).safeParse(reported);
  if (!answer.success) {
    throw new Error(
      `The Windows sandbox could not make ${folder} auto-inherited: ${diagnostic.trim() || `exit ${String(code)}`}`,
    );
  }
  return answer.data.dacl;
};

const journalDirectoryOf = async (options: WindowsNativeSandboxOptions): Promise<string> => {
  await mkdir(options.journalDirectory, { recursive: true, mode: 0o700 });
  return realpath(options.journalDirectory);
};

const receiptPath = (directory: string, executionId: string): string => join(directory, `${executionId}.native.json`);
/** Derived, never read from a receipt, so a rewritten receipt cannot aim `restore` elsewhere. */
const journalPath = (directory: string, executionId: string): string => join(directory, `${executionId}.acl.json`);

const exists = async (path: string): Promise<boolean> => {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return false;
    }
    throw error;
  }
};

/* Written and flushed, then renamed into place, so a crash leaves the old receipt or the new one. */
const persistReceipt = async (directory: string, receipt: Receipt): Promise<void> => {
  const target = receiptPath(directory, receipt.executionId);
  const temporary = `${target}.${randomUUID()}.tmp`;
  const handle = await open(temporary, 'wx', 0o600);
  try {
    await handle.writeFile(JSON.stringify(receipt));
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await rename(temporary, target);
  } finally {
    await rm(temporary, { force: true });
  }
};

/** Run the helper's `restore --journal <path>`; resolves only when the helper confirms and the journal is gone. */
const restoreJournal = async (options: WindowsNativeSandboxOptions, journal: string): Promise<void> => {
  const helper = helperSpawn(options)(['restore', '--journal', journal]);
  helper.stdin.end();
  let diagnostic = '';
  helper.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    diagnostic = `${diagnostic}${chunk}`.slice(-2000);
  });
  helper.stdout.resume();
  const code = await new Promise<number | undefined>((resolve, reject) => {
    helper.once('error', reject);
    helper.once('close', (exitCode) => {
      resolve(exitCode ?? undefined);
    });
  });
  if (code !== 0 || (await exists(journal))) {
    throw new Error(
      `The Windows sandbox could not restore the folder permissions of an earlier native launch (${journal}): ${diagnostic.trim() || `exit ${String(code)}`}`,
    );
  }
};

/**
 * Restore every journal an earlier native launch of any Tau process left behind, when its owner and its helper are
 * gone, and forget receipts with nothing left to restore. A journal whose owner or helper still runs is left alone.
 *
 * @public
 * @param options - The configured sandbox.
 * @returns Once every such journal is restored.
 * @throws {Error} When the helper cannot restore one: a later launch must not grant over unrestored permissions.
 */
export const recoverWindowsNativeJournals = async (options: WindowsNativeSandboxOptions): Promise<void> => {
  const directory = await journalDirectoryOf(options);
  const alive = options.processAlive ?? defaultProcessAlive;
  const names = await readdir(directory);
  for (const name of names.filter((entry) => /^[\da-f-]{36}\.native\.json$/u.test(entry)).toSorted()) {
    const executionId = name.slice(0, -'.native.json'.length);
    // oxlint-disable-next-line no-await-in-loop -- one restore at a time: each runs the helper.
    const receipt = receiptSchema.parse(JSON.parse(await readFile(join(directory, name), 'utf8')));
    if (receipt.executionId !== executionId) {
      throw new Error(`Native sandbox receipt ${name} names another launch.`);
    }
    const running = [receipt.owner.pid, receipt.launcherPid, receipt.runnerPid].some(
      (pid) => pid !== undefined && pid !== process.pid && alive(pid),
    );
    if (running || receipt.owner.pid === process.pid) {
      continue;
    }
    const journal = journalPath(directory, executionId);
    // oxlint-disable-next-line no-await-in-loop -- see above.
    if (await exists(journal)) {
      // oxlint-disable-next-line no-await-in-loop -- see above.
      await restoreJournal(options, journal);
    }
    // oxlint-disable-next-line no-await-in-loop -- see above.
    await rm(join(directory, name), { force: true });
  }
};

/**
 * Write a launch refusal to diagnostics, with the state it names and the versions of the last `ready` reading. Logged,
 * never remembered: the next attempt reads the state afresh, so a repair outside the app clears it.
 *
 * @param refusal - The helper's refusal.
 * @param current - Whether the launch ran under the sandbox configured now, so its state is this process's.
 * @returns The refusal as text.
 */
const noteRefusal = (
  refusal: Extract<WindowsHelperFrame, { type: 'refused' }>['refusal'],
  current: boolean,
): string => {
  const text = refusal.diagnostic ? `${refusal.message} (${refusal.diagnostic})` : refusal.message;
  const reading: WindowsSandboxStateReading = {
    launcherProtocol: windowsSandboxProtocolVersion,
    ...lastReading,
    state: refusalState(refusal) ?? lastReading?.state ?? 'ready',
    reason: text,
  };
  if (current) {
    noteState(reading);
  }
  writeRecord({ kind: 'refusal', refusal: `the helper refused the native launch: ${text}`, ...reading });
  return text;
};

/* The sentence a launch refused in each state carries; the reading's reason follows it. */
const stateSentences: Readonly<Record<Exclude<WindowsSandboxState, 'ready'>, string>> = {
  'not-provisioned': 'the Windows sandbox has not been set up on this computer',
  'component-outdated': 'the Windows sandbox on this computer is older than this Tau needs and must be set up again',
  'app-outdated': 'this Tau is older than the Windows sandbox on this computer serves; update Tau',
  'volume-not-granted': 'the Windows sandbox needs to be set up again for a volume on this computer',
  'needs-repair': 'the Windows sandbox needs to be set up again on this computer',
  unsupported: 'the Windows sandbox cannot run on this computer',
};

const stateRefusal = (reading: WindowsSandboxStateReading & { state: Exclude<WindowsSandboxState, 'ready'> }): string =>
  `${stateSentences[reading.state]} (${reading.state}: ${reading.reason})`;

/**
 * Whether this process can contain a native worker on Windows, decided afresh on every attempt: the sandbox is
 * configured, its state ({@link readWindowsNativeSandboxState}) is `ready`, and every journal an earlier crash left is
 * restored. Each state change and each refusal is written to diagnostics ({@link windowsSandboxRecordPrefix}). It never
 * starts setup: any other state is refused with that state, whatever it is (charter D3).
 *
 * @public
 * @returns The configured sandbox.
 * @throws {Error} With the state and its reason when it cannot; the caller reports the native runtime unavailable.
 */
export const ensureWindowsNativeSandbox = async (): Promise<WindowsNativeSandboxOptions> => {
  const options = configured;
  if (options === undefined) {
    throw new Error('the Windows sandbox is not enabled in this Tau build');
  }
  const reading = await readWindowsNativeSandboxState(options);
  noteState(reading);
  if (reading.state !== 'ready') {
    throw refuse(reading, stateRefusal({ ...reading, state: reading.state }));
  }
  lastReading = reading;
  recovery ??= recoverWindowsNativeJournals(options);
  const attempt = recovery;
  try {
    await attempt;
  } catch (error) {
    // A later launch retries: a restore may now succeed.
    if (recovery === attempt) {
      recovery = undefined;
    }
    throw error;
  }
  return options;
};

/**
 * The helper command line for one native launch: the helper, `launch`, and the launch itself, which
 * {@link spawnWindowsNative} sends as the spec frame. It records the launch's receipt before anything starts.
 *
 * @public
 * @param request - Executable and its verified digest, arguments and the paths it may use.
 * @returns The vector.
 * @throws {Error} When the sandbox is unavailable or the digest is malformed.
 */
export const windowsNativeLaunchVector = async (request: WindowsNativeLaunchRequest): Promise<readonly string[]> => {
  const options = await ensureWindowsNativeSandbox();
  if (!hexDigest.test(request.executableSha256)) {
    throw new Error('a native launch on Windows needs its executable’s verified sha256 digest');
  }
  const directory = await journalDirectoryOf(options);
  const executionId = randomUUID();
  await persistReceipt(directory, { version: 1, executionId, owner: { pid: process.pid } });
  const carried: CarriedLaunch = {
    executionId,
    /*
     * The helper refuses an executable whose final name differs (a link, a junction, an 8.3 short name such as a
     * runner's `RUNNER~1` temp folder) and compares the grants with its folder, so every path goes as its long one.
     */
    executablePath: await realpath(request.executablePath),
    executableSha256: request.executableSha256,
    arguments: [...request.arguments],
    readablePaths: await Promise.all(request.readablePaths.map(async (path) => realpath(path))),
    writablePath: await realpath(request.writablePath),
    workingDirectory: await realpath(request.workingDirectory),
  };
  return [
    options.helperPath,
    'launch',
    `${launchArgumentPrefix}${Buffer.from(JSON.stringify(carried), 'utf8').toString('base64url')}`,
  ];
};

const readCarriedLaunch = (vector: readonly string[]): CarriedLaunch => {
  const argument = vector[2];
  if (vector.length !== 3 || vector[1] !== 'launch' || !argument?.startsWith(launchArgumentPrefix)) {
    throw new Error('Not a Windows native sandbox launch vector.');
  }
  return carriedLaunchSchema.parse(
    JSON.parse(Buffer.from(argument.slice(launchArgumentPrefix.length), 'base64url').toString('utf8')),
  );
};

const stringEnvironment = (environment: NodeJS.ProcessEnv): Record<string, string> =>
  Object.fromEntries(
    Object.entries(environment).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
  );

/**
 * The spec frame for one launch: the worker's paths, environment and digest, with no network.
 *
 * @internal
 * @param launch - The carried launch.
 * @param environment - The worker's environment.
 * @param journal - Where the helper journals each descriptor it changes.
 * @returns The spec.
 */
export const windowsNativeLaunchSpec = (
  launch: Omit<CarriedLaunch, 'executionId'>,
  environment: NodeJS.ProcessEnv,
  journal: string,
): WindowsNativeLaunchSpec => ({
  version: windowsSandboxProtocolVersion,
  executable: launch.executablePath,
  executableDigest: `sha256:${launch.executableSha256}`,
  arguments: launch.arguments,
  workingDirectory: launch.workingDirectory,
  environment: stringEnvironment(environment),
  stdio: { kind: 'pipes', input: true },
  filesystem: { readable: launch.readablePaths, writable: [launch.writablePath], readOnly: [], denied: [] },
  journal,
});

const sandboxedChild = Symbol('tau.windowsSandboxedChild');

/**
 * Whether a child came from {@link spawnWindowsNative}: ending it is the helper's `terminate`, so the helper still
 * restores permissions, never a process-tree kill of the helper.
 *
 * @public
 * @param child - A child process.
 * @returns Whether it is a Windows sandboxed native worker.
 */
export const isWindowsSandboxedChild = (child: ChildProcessWithoutNullStreams): boolean => sandboxedChild in child;

/**
 * Start the helper for a vector from {@link windowsNativeLaunchVector} and speak the launch protocol. The answer is a
 * child process: `stdin`, `stdout` and `stderr` are the worker's; `kill()` sends `terminate`; `exit` and `close` come
 * once the helper reported the worker's exit and restored every permission, or, when the helper died first, once this
 * host ran its `restore`. A refusal before anything ran is an `error`.
 *
 * @public
 * @param vector - The launch vector.
 * @param options - The worker's working directory and environment.
 * @returns The worker, as a child process.
 */
export const spawnWindowsNative = (
  vector: readonly string[],
  options: { readonly cwd: string; readonly env: NodeJS.ProcessEnv },
): ChildProcessWithoutNullStreams => {
  const sandbox = configured;
  const { executionId, ...launch } = readCarriedLaunch(vector);
  // oxlint-disable-next-line unicorn/prefer-event-target -- the answer stands in for a ChildProcess, an EventEmitter.
  const child = new EventEmitter() as EventEmitter & {
    -readonly [Key in keyof ChildProcessWithoutNullStreams]: ChildProcessWithoutNullStreams[Key];
  } & { [sandboxedChild]: true };
  if (sandbox === undefined || vector[0] !== sandbox.helperPath) {
    throw new Error('The Windows native sandbox is not configured for this launch vector.');
  }
  const directory = realpathSync(sandbox.journalDirectory);
  const spawnHelper = helperSpawn(sandbox);
  const helper = spawnHelper(['launch']);
  const decoder = createWindowsFrameDecoder();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  let phase: 'awaiting-ready' | 'arming' | 'starting' | 'running' | 'ended' = 'awaiting-ready';
  let reported: Extract<WindowsHelperFrame, { type: 'exit' }>['exit'] | undefined;
  let refusal: Extract<WindowsHelperFrame, { type: 'refused' }>['refusal'] | undefined;
  let cleanupFailure: string | undefined;
  let protocolFailure: Error | undefined;
  /* Read through a call, so a check after an await sees the phase as it is then. */
  const inPhase = (expected: typeof phase): boolean => phase === expected;
  const queued: Array<Uint8Array<ArrayBuffer>> = [];
  let inputEnded = false;

  const sendToHelper = (bytes: Uint8Array<ArrayBuffer>, callback?: () => void): void => {
    if (helper.stdin.writable) {
      helper.stdin.write(bytes, callback);
    } else {
      callback?.();
    }
  };
  const inputFrames = (chunk: Uint8Array<ArrayBuffer>): Array<Uint8Array<ArrayBuffer>> => {
    const frames: Array<Uint8Array<ArrayBuffer>> = [];
    for (let offset = 0; offset < chunk.byteLength; offset += inputFrameBytes) {
      frames.push(encodeWindowsHostFrame({ type: 'input', bytes: chunk.slice(offset, offset + inputFrameBytes) }));
    }
    return frames;
  };
  const closeInput = (): void => {
    sendToHelper(encodeWindowsFrame(closeInputFrameType, new Uint8Array(0)));
  };
  const flush = (): void => {
    for (const frame of queued.splice(0)) {
      sendToHelper(frame);
    }
    if (inputEnded) {
      closeInput();
    }
  };

  child.stdin = new Writable({
    write(chunk: Uint8Array<ArrayBuffer>, _encoding, callback) {
      const frames = inputFrames(new Uint8Array(chunk));
      if (phase !== 'running') {
        queued.push(...frames);
        callback();
        return;
      }
      const last = frames.pop();
      for (const frame of frames) {
        sendToHelper(frame);
      }
      if (last === undefined) {
        callback();
      } else {
        sendToHelper(last, callback);
      }
    },
    final(callback) {
      inputEnded = true;
      if (phase === 'running') {
        closeInput();
      }
      callback();
    },
  });
  child.stdout = stdout as unknown as ChildProcessWithoutNullStreams['stdout'];
  child.stderr = stderr as unknown as ChildProcessWithoutNullStreams['stderr'];
  child.stdio = [
    child.stdin,
    child.stdout,
    child.stderr,
    undefined,
    undefined,
  ] as unknown as ChildProcessWithoutNullStreams['stdio'];
  child.pid = helper.pid;
  child.exitCode = null;
  child.signalCode = null;
  child.killed = false;
  child[sandboxedChild] = true;
  child.kill = (): boolean => {
    if (phase === 'ended') {
      return false;
    }
    child.killed = true;
    // Terminate ends the job; closing the helper's input ends it too, should the frame not arrive.
    sendToHelper(encodeWindowsHostFrame({ type: 'terminate' }));
    helper.stdin.end();
    return true;
  };

  const fail = (error: Error): void => {
    protocolFailure ??= error;
    child.kill();
  };

  const arm = async (pids: Readonly<{ launcherPid: number; runnerPid: number }>): Promise<void> => {
    await persistReceipt(directory, { version: 1, executionId, owner: { pid: process.pid }, ...pids });
  };

  const onFrame = (frame: WindowsHelperFrame): void => {
    switch (frame.type) {
      case 'ready': {
        if (phase !== 'awaiting-ready') {
          fail(new Error('The Windows sandbox helper reported ready twice.'));
          return;
        }
        phase = 'arming';
        // async-iife: bootstrap -- the start frame waits for the durable record; a failure ends the launch.
        void (async () => {
          try {
            // The helper's processes are on record before the worker starts, so a crash from here on is recoverable.
            await arm({ launcherPid: frame.ready.launcherPid, runnerPid: frame.ready.runnerPid });
          } catch (error) {
            fail(error instanceof Error ? error : new Error(String(error)));
            return;
          }
          if (inPhase('arming')) {
            phase = 'starting';
            sendToHelper(encodeWindowsHostFrame({ type: 'start' }));
          }
        })();
        return;
      }
      case 'started': {
        if (phase === 'starting') {
          phase = 'running';
          flush();
        }
        return;
      }
      case 'stdout': {
        stdout.write(frame.bytes);
        return;
      }
      case 'stderr':
      case 'output': {
        stderr.write(frame.bytes);
        return;
      }
      case 'exit': {
        reported = frame.exit;
        return;
      }
      case 'refused': {
        refusal = frame.refusal;
        return;
      }
      case 'cleanup-failed': {
        cleanupFailure = frame.message;
        break;
      }
    }
  };

  let helperDiagnostic = '';

  const settle = async (helperCode: number | undefined): Promise<void> => {
    phase = 'ended';
    const journal = journalPath(directory, executionId);
    const confirmed = reported !== undefined && cleanupFailure === undefined;
    let restoreFailure: Error | undefined;
    if (confirmed) {
      await rm(journal, { force: true });
    } else if (await exists(journal)) {
      try {
        await restoreJournal(sandbox, journal);
      } catch (error) {
        restoreFailure = error instanceof Error ? error : new Error(String(error));
      }
    }
    if (restoreFailure === undefined) {
      await rm(receiptPath(directory, executionId), { force: true });
    }
    stdout.end();
    stderr.end();
    if (refusal !== undefined && reported === undefined) {
      const text = noteRefusal(refusal, configured === sandbox);
      child.emit('error', new Error(`The Windows sandbox refused the native launch: ${text}`));
      return;
    }
    if (restoreFailure !== undefined) {
      // The worker is gone but a folder may still carry its grant: the receipt stays for the next start's recovery.
      child.emit('error', restoreFailure);
      return;
    }
    if (protocolFailure !== undefined) {
      child.emit(
        'error',
        new Error(`The Windows sandbox launch failed: ${protocolFailure.message}`, { cause: protocolFailure }),
      );
      return;
    }
    if (cleanupFailure !== undefined) {
      child.emit(
        'error',
        new Error(`The Windows sandbox could not confirm the native worker's cleanup: ${cleanupFailure}`),
      );
      return;
    }
    if (reported === undefined) {
      const reason = helperDiagnostic.trim() || `the helper exited ${String(helperCode)}`;
      child.emit('error', new Error(`The Windows sandbox helper ended before the native worker did: ${reason}`));
      return;
    }
    // ChildProcess reports an absent code or signal as null.
    const code = reported.exitCode ?? null; // oxlint-disable-line unicorn/no-null -- ChildProcess's own contract.
    const signal = (reported.signal as NodeJS.Signals | undefined) ?? null; // oxlint-disable-line unicorn/no-null -- as above.
    child.exitCode = code;
    child.signalCode = signal;
    child.emit('exit', code, signal);
    child.emit('close', code, signal);
  };

  const attach = (): void => {
    const current = helper;
    current.stdout.on('data', (chunk: Uint8Array<ArrayBuffer>) => {
      try {
        for (const raw of decoder.push(new Uint8Array(chunk))) {
          onFrame(decodeWindowsHelperFrame(raw));
        }
      } catch (error) {
        fail(error instanceof Error ? error : new Error(String(error)));
      }
    });
    current.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      helperDiagnostic = `${helperDiagnostic}${chunk}`.slice(-2000);
    });
    current.stdin.on('error', () => {
      // The helper closing its input first is reported through its exit.
    });
    current.once('error', (error) => {
      phase = 'ended';
      stdout.end();
      stderr.end();
      // async-iife: bootstrap -- nothing ran, so only the receipt is left; the caller hears the error.
      void (async () => {
        await rm(receiptPath(directory, executionId), { force: true });
        child.emit('error', error);
      })();
    });
    current.once('close', (code) => {
      // async-iife: bootstrap -- settlement reaches the caller as this child's own exit or error.
      void settle(code ?? undefined);
    });
    sendToHelper(
      encodeWindowsHostFrame({
        type: 'spec',
        spec: windowsNativeLaunchSpec(
          { ...launch, workingDirectory: realpathSync(options.cwd) },
          options.env,
          journalPath(directory, executionId),
        ),
      }),
    );
  };
  attach();
  return child as unknown as ChildProcessWithoutNullStreams;
};
