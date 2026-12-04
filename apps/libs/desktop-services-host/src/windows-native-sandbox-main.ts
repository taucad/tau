/**
 * Main's half of the Windows sandbox: resolve the bundled launcher once, and own the one in-app route to elevation,
 * "Set up Tau's sandbox" (Windows sandbox target state, W3; D3, I2). Kept apart from `windows-native-sandbox.ts` so the
 * kernel utility carries none of the setup or the shell composition.
 *
 * The installer provisions the sandbox (`apps/desktop/src/shared/windows-installer-include.ts`). The app never starts
 * setup on its own: no launch, Terminal open, agent call, retry or app start runs it. The action runs only when the
 * person clicks Set up on a surface that offers it, only in a state setup repairs, and one at a time, so two surfaces
 * cannot raise two prompts. A cancelled or failed prompt changes nothing; nothing runs again until the next click.
 *
 * @module
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, win32 } from 'node:path';

import { readWindowsNativeSandboxState, windowsSandboxStatesSetupRepairs } from '@taucad/native-process-core';
import type { WindowsSandboxStateReading } from '@taucad/native-process-core';
import { windowsSandboxActionName } from '@taucad/types/desktop-sandbox';
import type { WindowsSandboxSetUpOutcome } from '@taucad/types/desktop-sandbox';

import type { DesktopWindowsNativeSandbox } from '#native-kernels-frame.js';

/** The host environment, as far as setup reads it. */
type HostEnvironment = Readonly<Record<string, string | undefined>>;

/**
 * The Windows sandbox main composes, or `undefined` when it is off: only on Windows, with `TAU_WINDOWS_SHELL_SANDBOX=1`
 * (the same gate as the Terminal's shell, Q15; main composes it by default and drops it only for
 * `TAU_WINDOWS_SHELL_SANDBOX=0`) and the launcher this build ships. Off, a native kernel on Windows refuses to launch
 * rather than run uncontained, and the Terminal has no shell.
 *
 * @param input - The platform; the Windows sandbox environment main composed for the services utility
 *   (`windowsShellSandboxEnvironment`), never main's inherited one, so nothing that launches Tau chooses the executable
 *   the setup action runs elevated; and main's user-data folder.
 * @returns The launcher and the journal directory.
 */
export const resolveDesktopWindowsNativeSandbox = (
  input: Readonly<{
    platform?: NodeJS.Platform | undefined;
    sandboxEnvironment: Readonly<Record<string, string | undefined>>;
    userDataPath: string;
  }>,
): DesktopWindowsNativeSandbox | undefined => {
  const helperPath = input.sandboxEnvironment['TAU_WINDOWS_SANDBOX_HELPER'];
  if (
    (input.platform ?? process.platform) !== 'win32' ||
    input.sandboxEnvironment['TAU_WINDOWS_SHELL_SANDBOX'] !== '1' ||
    helperPath === undefined ||
    !existsSync(helperPath)
  ) {
    return undefined;
  }
  return { helperPath, journalDirectory: join(input.userDataPath, 'native-sandbox-journals') };
};

/** The component's file name, packaged beside the launcher (`libs/sandbox/scripts/build-windows-sandbox.mts`). */
export const windowsSandboxComponentName = 'tau-sandbox-component.exe';

/** Run one program and answer its standard output; rejects on a nonzero exit. */
export type WindowsSetupRunProgram = (
  file: string,
  arguments_: readonly string[],
  options: Readonly<{ timeoutMilliseconds: number }>,
) => Promise<string>;

const runProgram: WindowsSetupRunProgram = async (file, arguments_, { timeoutMilliseconds }) =>
  new Promise((resolve, reject) => {
    execFile(
      file,
      [...arguments_],
      { windowsHide: true, timeout: timeoutMilliseconds, maxBuffer: 64 * 1024 },
      (error, stdout, stderr) => {
        if (error === null) {
          resolve(stdout);
        } else {
          reject(new Error(`${error.message} ${stderr}`.trim(), { cause: error }));
        }
      },
    );
  });

/** A PowerShell single-quoted literal. */
const powerShellLiteral = (value: string): string => `'${value.replaceAll("'", "''")}'`;

/** How Windows words a cancelled or declined elevation prompt (`ERROR_CANCELLED`, 1223). */
const cancelledPrompt = /canceled by the user|cancelled by the user|\b1223\b/iu;

/** The outcome of {@link runWindowsSandboxSetup}. @public */
export type WindowsSandboxSetupRun =
  | Readonly<{ status: 'completed' }>
  | Readonly<{ status: 'cancelled' | 'failed'; message: string }>;

/**
 * Run the component's `setup --for-user <SID>` elevated, through the fixed Windows PowerShell's `Start-Process -Verb
 * RunAs -Wait`, so Windows shows one prompt naming the component and its publisher: the same `setup` the installer
 * runs. The SID is the current person's, read with System32's `whoami /user` before anything elevates, so the account
 * that approves the prompt never decides whose sandbox it is.
 *
 * @public
 * @param componentPath - `tau-sandbox-component.exe` beside the launcher.
 * @param options - The host environment, for `SystemRoot`, and the program runner; injectable for tests.
 * @returns `completed`, or why not: the prompt was cancelled or declined, or setup failed.
 */
export const runWindowsSandboxSetup = async (
  componentPath: string,
  options: Readonly<{ environment?: HostEnvironment | undefined; run?: WindowsSetupRunProgram | undefined }> = {},
): Promise<WindowsSandboxSetupRun> => {
  const environment = options.environment ?? process.env;
  const run = options.run ?? runProgram;
  const systemRoot = environment['SystemRoot'] ?? environment['SYSTEMROOT'] ?? String.raw`C:\Windows`;
  const system32 = win32.join(systemRoot, 'System32');
  let sid: string;
  try {
    const identity = await run(win32.join(system32, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], {
      timeoutMilliseconds: 10_000,
    });
    const match = /"(S-1-\d+(?:-\d+)+)"\s*$/u.exec(identity.trim());
    if (match?.[1] === undefined) {
      return { status: 'failed', message: 'Tau could not read your Windows account.' };
    }
    sid = match[1];
  } catch (error) {
    return {
      status: 'failed',
      message: `Tau could not read your Windows account: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const script = [
    "$ErrorActionPreference = 'Stop'",
    `$setup = Start-Process -FilePath ${powerShellLiteral(componentPath)} -ArgumentList @('setup', '--for-user', ${powerShellLiteral(sid)}) -Verb RunAs -Wait -PassThru`,
    'exit $setup.ExitCode',
  ].join('; ');
  try {
    await run(
      win32.join(system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
      { timeoutMilliseconds: 10 * 60_000 },
    );
    return { status: 'completed' };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { status: cancelledPrompt.test(message) ? 'cancelled' : 'failed', message };
  }
};

/** "Set up Tau's sandbox", as main holds it. @public */
export type WindowsSandboxSetUpAction = Readonly<{
  /** Run the action for one click; concurrent clicks share one run and one prompt. */
  setUp: () => Promise<WindowsSandboxSetUpOutcome>;
}>;

/**
 * Compose "Set up Tau's sandbox", the only in-app route to elevation. Each click first reads the sandbox's state, in
 * full when the quick read says `ready` (the account, the volume roots and the network fence a launch checks); a sandbox that reads
 * `ready` answers `set-up` with no prompt. Only a state setup repairs (`not-provisioned`, `component-outdated`,
 * `volume-not-granted`, `needs-repair`) raises the prompt, and the full state is read again after it, so `set-up` means
 * the sandbox reads `ready`. A click while a setup runs joins it. Nothing is remembered between clicks: a cancelled
 * prompt is raised again only by the next click.
 *
 * @public
 * @param sandbox - The launcher main resolved; the component is the one beside it.
 * @param options - The environment setup runs with, a log, and for tests the state reader and the elevated run.
 * @returns The action.
 */
export const createWindowsSandboxSetUpAction = (
  sandbox: DesktopWindowsNativeSandbox,
  options: Readonly<{
    environment?: HostEnvironment | undefined;
    log?: ((event: string, detail: unknown, level?: 'info' | 'warn') => void) | undefined;
    readState?: ((full: boolean) => Promise<WindowsSandboxStateReading>) | undefined;
    runSetup?: ((componentPath: string) => Promise<WindowsSandboxSetupRun>) | undefined;
  }> = {},
): WindowsSandboxSetUpAction => {
  const environment = options.environment ?? process.env;
  const readState =
    options.readState ??
    (async (full: boolean) =>
      readWindowsNativeSandboxState(
        { helperPath: sandbox.helperPath, journalDirectory: sandbox.journalDirectory },
        { full },
      ));
  const elevate =
    options.runSetup ?? (async (componentPath: string) => runWindowsSandboxSetup(componentPath, { environment }));
  const log = (detail: Readonly<Record<string, unknown>>, level?: 'info' | 'warn'): void => {
    options.log?.('windows-sandbox.set-up', { action: windowsSandboxActionName, ...detail }, level);
  };
  let running: Promise<WindowsSandboxSetUpOutcome> | undefined;

  const once = async (): Promise<WindowsSandboxSetUpOutcome> => {
    /* The quick read misses the account, the volume roots and the network fence, which a launch refuses as "run setup again"; a
       quick `ready` is read in full before the click is answered. */
    const quick = await readState(false);
    const before = quick.state === 'ready' ? await readState(true) : quick;
    if (before.state === 'ready') {
      /* Set up already, such as from another window: whatever waited on it goes ahead, with no prompt. */
      log({ status: 'set-up', state: before.state, componentVersion: before.componentVersion });
      return { status: 'set-up' };
    }
    if (!windowsSandboxStatesSetupRepairs.has(before.state)) {
      log({ status: 'not-offered', state: before.state, reason: before.reason });
      return {
        status: 'not-set-up',
        reason: 'not-offered',
        message: `Setting up does not help in this state (${before.state}: ${before.reason}).`,
      };
    }
    const componentPath = join(dirname(sandbox.helperPath), windowsSandboxComponentName);
    if (!existsSync(componentPath)) {
      log({ status: 'failed', state: before.state, reason: 'no component beside the launcher' }, 'warn');
      return { status: 'not-set-up', reason: 'failed', message: 'This Tau has no sandbox component to set up.' };
    }
    log({ status: 'started', state: before.state });
    const outcome = await elevate(componentPath);
    if (outcome.status !== 'completed') {
      log({ status: outcome.status, state: before.state, message: outcome.message }, 'warn');
      return { status: 'not-set-up', reason: outcome.status, message: outcome.message };
    }
    const after = await readState(true);
    if (after.state !== 'ready') {
      log({ status: 'failed', state: after.state, reason: after.reason }, 'warn');
      return {
        status: 'not-set-up',
        reason: 'failed',
        message: `Setup finished, but Tau's sandbox is not ready (${after.state}: ${after.reason}).`,
      };
    }
    log({ status: 'set-up', componentVersion: after.componentVersion });
    return { status: 'set-up' };
  };

  /* One run at a time: a click while it runs joins it, and nothing stays behind once it settles. */
  const guarded = async (): Promise<WindowsSandboxSetUpOutcome> => {
    try {
      return await once();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log({ status: 'failed', message }, 'warn');
      return { status: 'not-set-up', reason: 'failed', message };
    } finally {
      running = undefined;
    }
  };

  return {
    setUp: async () => {
      running ??= guarded();
      return running;
    },
  };
};
