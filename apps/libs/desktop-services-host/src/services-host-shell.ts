/**
 * The desktop's contained shell (desktop shell blueprint W4; D1, D3, D9, D14, F5).
 *
 * One probe per services utility, run lazily and memoized: it proves the platform's provider and the machine's own shell
 * before anything is offered. Every project host hands in its own run→checkout map, and the one shell service reads a
 * call's checkout from whichever project owns that run, so an unknown run is refused and never defaults to a project.
 * The same project answers the run's permission mode and records each finished call (W9).
 * The agent registry reads the probe at every listing, so `shell` appears once the probe is ready and never before; the
 * Terminal (W5) reads the same memoized probe through {@link DesktopShell.probe}. On Windows the installer provisions the
 * sandbox, and nothing here starts setup (Windows sandbox target state, D3, I2): while the sandbox's state is one setup
 * repairs, the probe answers `provisioning-required` with the charter's in-place message, no shell is listed, and the
 * answer is read again at the next probe, so main's "Set up Tau's sandbox" action, run on the person's click, takes
 * effect at the next use.
 *
 * @module
 */
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';

import { probeHostShell } from '@taucad/shell-service';
import type {
  HostShell,
  PermissionMode,
  ShellCheckout,
  ShellOutput,
  ShellProjectExecutions,
  ShellProbe,
  ShellRunRequest,
  ShellUnavailable,
} from '@taucad/shell-service';
import { readWindowsNativeSandboxState } from '@taucad/native-process-core';
import type { WindowsSandboxStateReading } from '@taucad/native-process-core';
import { createSandboxShellProvider, createWindowsShellProvider } from '@taucad/native-process-core/shell';
import type { SandboxShellProviderOptions, ShellProvider } from '@taucad/native-process-core/shell';
import { windowsSandboxMessage, windowsSandboxSetupStates } from '@taucad/types/desktop-sandbox';
import type { WindowsSandboxSetupState } from '@taucad/types/desktop-sandbox';

/** The host environment, as far as shell composition reads it. */
type HostEnvironment = Readonly<Record<string, string | undefined>>;

/** @public */
export type DesktopShellOptions = Readonly<{
  /** Tau's app data (Electron `userData`, the config directory): denied whole, never grantable. */
  appDataRoots: readonly string[];
  /**
   * Admitted project roots beyond the ones whose hosts registered here, read per launch: every project but the run's
   * own is denied whole.
   */
  projectRoots?: (() => readonly string[]) | undefined;
  /** On Linux, the Tau-owned bubblewrap (`linuxInstallation(...).bwrap`); a portable AppImage has none. */
  bwrapPath?: string | undefined;
  platform?: NodeJS.Platform | undefined;
  home?: string | undefined;
  /** On Linux, the host-owned file journalling protected-path stand-ins, swept at the next start after a crash. */
  standInJournal?: string | undefined;
  /**
   * On Linux, the `tau-store-guard` this build ships (`resources/store-guard/linux-x64`): the Terminal then writes the
   * project's git store through it where it can start, and keeps the store read-only where it cannot (Linux Terminal
   * git parity blueprint, R3 and OD2). Absent, the store stays read-only.
   */
  storeGuardPath?: string | undefined;
  /**
   * The bundled git's toolchain ({@link bundledGitToolchain}): readable, and first on both shells' `PATH`, so the agent
   * and the Terminal run the git the revision engine records with.
   */
  toolchain?: Readonly<{ roots: readonly string[]; bins: readonly string[] }> | undefined;
  /**
   * Injected for tests; otherwise {@link desktopShellProvider}. The shell owns it: a probe that leaves no shell closes
   * it.
   */
  provider?: ShellProvider | undefined;
  /**
   * The environment composition reads: `TAU_WINDOWS_SHELL_SANDBOX` and `TAU_WINDOWS_SANDBOX_HELPER` on Windows.
   * Defaults to `process.env`.
   */
  environment?: HostEnvironment | undefined;
  log?: ((event: string, detail?: unknown, level?: 'info' | 'warn') => void) | undefined;
}>;

/** One project's permission hooks (W9): the store's `permissionModeOfRun` and `recordShellCall` for that project. */
export type DesktopShellProjectHooks = Readonly<{
  /** The run's chat mode, read per call after recall; a project without one reads Ask. */
  permissionModeOf?: ((runId: ShellRunRequest['runId']) => Promise<PermissionMode>) | undefined;
  /** Record one finished call; reporting only, never fatal. */
  recordCall?: ((call: Readonly<{ request: ShellRunRequest; output: ShellOutput }>) => Promise<void>) | undefined;
}>;

/**
 * One project's run→checkout map, carrying that project's side of shell startup recovery when its host has one (I7).
 *
 * @public
 */
export type DesktopShellCheckouts = ReadonlyMap<string, ShellCheckout> &
  Readonly<{ executions?: ShellProjectExecutions | undefined }>;

/** @public */
export type DesktopShell = Readonly<{
  /** The memoized probe; the first call starts it. */
  probe: () => Promise<ShellProbe>;
  /**
   * The shell one project's registry offers: register the project's run→checkout map and permission hooks, and read
   * the probe at every listing and call.
   */
  forProject: (
    projectRoot: string,
    checkouts: DesktopShellCheckouts,
    hooks?: DesktopShellProjectHooks,
  ) => () => HostShell | undefined;
  /** Forget a project's runs once its host is gone. */
  release: (projectRoot: string) => void;
}>;

/**
 * The shell toolchain for the `git` this build ships: its payload folder readable, and its `bin` folder and the exec
 * path that holds its `git-lfs` on `PATH`. Git starts its LFS filter through its own exec path, so `git status` on a
 * project with large files works without a `git-lfs` of the machine's own, and `git-lfs` is there to type as well.
 * Without a bundled git (a development tree, a platform with no payload) the shell keeps the machine's `PATH`.
 *
 * @param gitExecutable - The bundled `git` (`TAU_GIT_EXECUTABLE`), `<payload>/bin/git`.
 * @returns The toolchain, or `undefined` when no git is bundled.
 */
export const bundledGitToolchain = (
  gitExecutable: string | undefined,
): Readonly<{ roots: readonly string[]; bins: readonly string[] }> | undefined => {
  if (gitExecutable === undefined || gitExecutable === '') {
    return undefined;
  }
  const bin = dirname(gitExecutable);
  const payload = dirname(bin);
  /* MinGit keeps its exec path, and so `git-lfs.exe`, under `mingw64` (the Windows payload, OQ3). */
  const execPath = [
    { path: join(payload, 'libexec', 'git-core'), lfs: 'git-lfs' },
    { path: join(payload, 'mingw64', 'libexec', 'git-core'), lfs: 'git-lfs.exe' },
  ].find((candidate) => existsSync(join(candidate.path, candidate.lfs)))?.path;
  return { roots: [payload], bins: execPath === undefined ? [bin] : [bin, execPath] };
};

/**
 * Resolve the supervisor beside the launched utility entry, even when this module lives in a shared bundle chunk.
 * Source execution retains the provider's default supervisor.
 *
 * @returns The bundled supervisor, or `undefined` during source execution.
 */
export const bundledShellSupervisor = (): SandboxShellProviderOptions['supervisor'] => {
  if (import.meta.url.endsWith('.ts')) {
    return undefined;
  }
  const entry = process.argv[1];
  if (!entry) {
    throw new Error('The desktop shell utility has no launched entry path');
  }
  return { executablePath: process.execPath, arguments: [join(dirname(entry), 'shell-supervisor.js')] };
};

/**
 * The launcher's file name, packaged under `<resources>/windows-sandbox/win32-x64/` by `desktop:prepare-windows-sandbox`
 * (`libs/sandbox/scripts/build-windows-sandbox.mts`), beside the component `tau-sandbox-component.exe`.
 */
const windowsSandboxHelperName = 'tau-sandbox-launcher.exe';

/**
 * Where the Windows shell sandbox helper is: `TAU_WINDOWS_SANDBOX_HELPER` when set (main sets it to the packaged
 * helper, `windowsShellSandboxEnvironment` in the desktop app); in source execution, the release build in the sandbox
 * library's Cargo target; packaged, `<resources>/windows-sandbox/win32-x64/tau-sandbox-launcher.exe`. It does not check
 * that the file exists.
 *
 * @param input - The environment, Electron's resources folder and whether this module runs from source; each defaults
 *   to this process's own.
 * @returns The helper path, or `undefined` for a bundled module with no resources folder.
 */
export const bundledWindowsSandboxHelper = (
  input: Readonly<{
    environment?: HostEnvironment | undefined;
    resourcesPath?: string | undefined;
    source?: boolean | undefined;
  }> = {},
): string | undefined => {
  const override = (input.environment ?? process.env)['TAU_WINDOWS_SANDBOX_HELPER'];
  if (override !== undefined && override !== '') {
    return override;
  }
  if (input.source ?? import.meta.url.endsWith('.ts')) {
    return fileURLToPath(
      new URL(
        `../../../../libs/sandbox/windows-sandbox/target/x86_64-pc-windows-msvc/release/${windowsSandboxHelperName}`,
        import.meta.url,
      ),
    );
  }
  const resources = input.resourcesPath ?? (Reflect.get(process, 'resourcesPath') as string | undefined);
  return resources === undefined || resources === ''
    ? undefined
    : win32.join(resources, 'windows-sandbox', 'win32-x64', windowsSandboxHelperName);
};

/**
 * The Windows sandbox helper this host composes, or `undefined` while the sandbox is off: only with
 * `TAU_WINDOWS_SHELL_SANDBOX=1`, which main composes by default on Windows and drops only when it was started with
 * `TAU_WINDOWS_SHELL_SANDBOX=0` (Q15; on by default since WIN-X64 conformance run 45966873741), and a helper that
 * exists.
 *
 * @param environment - The host environment.
 * @returns The helper path.
 */
const enabledWindowsSandboxHelper = (environment: HostEnvironment): string | undefined => {
  if (environment['TAU_WINDOWS_SHELL_SANDBOX'] !== '1') {
    return undefined;
  }
  const helper = bundledWindowsSandboxHelper({ environment });
  return helper !== undefined && existsSync(helper) ? helper : undefined;
};

/** What the shell says, beside the in-place message, while the sandbox waits for its setup. */
const windowsSetupRecovery = "The shell and the Terminal are off on this PC until Tau's sandbox is set up.";

/**
 * Why an enabled Windows sandbox has no shell: its state is one setup repairs. The message is the charter's in-place
 * text for that state, and the Terminal pane offers Set up beside it, which runs main's action, never this utility's.
 */
const windowsSetupNeeded = (state: WindowsSandboxSetupState, diagnostic?: string): ShellUnavailable => ({
  status: 'unavailable',
  code: 'provisioning-required',
  message: windowsSandboxMessage(state),
  recovery: windowsSetupRecovery,
  ...(diagnostic === undefined ? {} : { diagnostic }),
});

/**
 * The launcher's own word that its elevated `setup` repairs a refusal: a missing sandbox account or network rules
 * (`libs/sandbox/windows-sandbox/src/launcher/win/launch.rs`).
 */
const windowsSetupRepairs = '(run setup again)';

/**
 * The answer for an enabled Windows sandbox whose state is not `ready`, or `undefined` when the probe may run.
 *
 * @param reading - The sandbox's state, read from the launcher's `status --quick`.
 * @returns `provisioning-required` for a state setup repairs, `sandbox-unavailable` otherwise.
 */
const windowsStateAnswer = (reading: WindowsSandboxStateReading): ShellUnavailable | undefined => {
  if (reading.state === 'ready') {
    return undefined;
  }
  const setupState = windowsSandboxSetupStates.find((state) => state === reading.state);
  if (setupState !== undefined) {
    return windowsSetupNeeded(setupState, reading.reason);
  }
  return reading.state === 'app-outdated'
    ? {
        status: 'unavailable',
        code: 'sandbox-unavailable',
        message: "This version of Tau is older than Tau's sandbox on this PC serves.",
        recovery: 'Update Tau, then start the Terminal again.',
        diagnostic: reading.reason,
      }
    : {
        status: 'unavailable',
        code: 'sandbox-unavailable',
        message: "Tau's sandbox cannot run on this PC right now.",
        recovery: 'Restart Tau. If it happens again, reinstall Tau to restore its sandbox.',
        diagnostic: reading.reason,
      };
};

/**
 * A probe refusal the launcher's own `setup` repairs (an account or rule removed after setup), as the state that
 * offers Set up; every other answer stands.
 *
 * @param probe - What the shell probe answered.
 * @returns The `provisioning-required` answer, or the probe unchanged.
 */
const withRepairOffered = (probe: ShellProbe): ShellProbe =>
  probe.status === 'unavailable' && probe.code === 'sandbox-unavailable' && probe.message.includes(windowsSetupRepairs)
    ? windowsSetupNeeded(
        'needs-repair',
        probe.diagnostic === undefined ? probe.message : `${probe.message}\n${probe.diagnostic}`,
      )
    : probe;

/**
 * The one provider for this platform, chosen once (D3). macOS ships its Terminal with the PTY rows unverified (operator
 * ruling 2026-10-24T20:45Z). Windows composes the restricted-token provider with `TAU_WINDOWS_SHELL_SANDBOX=1` (on by
 * default) and the helper present (Q15); otherwise it has none.
 *
 * @param options - The platform, bubblewrap, home and, on Windows, the environment that enables the sandbox.
 * @returns The provider, or `undefined` when this platform has none.
 */
export const desktopShellProvider = (
  options: Pick<DesktopShellOptions, 'bwrapPath' | 'home' | 'standInJournal' | 'storeGuardPath' | 'environment'> &
    Partial<Pick<DesktopShellOptions, 'appDataRoots'>> &
    Readonly<{ platform: NodeJS.Platform }>,
): ShellProvider | undefined => {
  const supervisor = bundledShellSupervisor();
  const custody = desktopShellCustody(options.appDataRoots ?? []);
  const shared = {
    ...(supervisor === undefined ? {} : { supervisor }),
    ...(options.home === undefined ? {} : { home: options.home }),
    ...(custody === undefined ? {} : { custody }),
  };
  switch (options.platform) {
    case 'linux': {
      return createSandboxShellProvider({
        ...shared,
        ...(options.bwrapPath === undefined ? {} : { bwrapPath: options.bwrapPath }),
        ...(options.standInJournal === undefined ? {} : { standInJournal: options.standInJournal }),
        ...(options.storeGuardPath === undefined ? {} : { storeGuardPath: options.storeGuardPath }),
      });
    }
    case 'darwin': {
      // eslint-disable-next-line @typescript-eslint/naming-convention -- the provider's own option name.
      return createSandboxShellProvider({ ...shared, macOSTerminal: true });
    }
    case 'win32': {
      const helperPath = enabledWindowsSandboxHelper(options.environment ?? process.env);
      return helperPath === undefined
        ? undefined
        : createWindowsShellProvider({
            helperPath,
            ...(options.home === undefined ? {} : { home: options.home }),
            ...(custody === undefined ? {} : { custody }),
          });
    }
    default: {
      return undefined;
    }
  }
};

/**
 * Where the sandbox provider keeps its execution receipts (I7): in Tau's own app data, which every launch denies whole
 * and which survives a restart. Private roots stay in the system temporary directory, the shell service's default,
 * because a launch must be able to write them.
 *
 * @param appDataRoots - Tau's app data roots, Electron `userData` first.
 * @returns The custody namespace, or `undefined` for the provider's default when there is no app data.
 */
export const desktopShellCustody = (
  appDataRoots: readonly string[],
): Readonly<{ directory: string; sessionDirectory: string }> | undefined => {
  const [appData] = appDataRoots;
  return appData === undefined ? undefined : { directory: join(appData, 'shell-custody'), sessionDirectory: tmpdir() };
};

/** Why a platform with no provider has no shell: on Windows, the sandbox was turned off (`=0`) or its helper is missing. */
const noProvider = (platform: NodeJS.Platform): ShellUnavailable =>
  platform === 'win32'
    ? {
        status: 'unavailable',
        code: 'sandbox-unavailable',
        message: 'The Windows shell sandbox is off or missing in this Tau installation.',
        recovery:
          'Reinstall Tau, and start it without TAU_WINDOWS_SHELL_SANDBOX=0, for the shell and Terminal; Tau never starts an uncontained shell.',
      }
    : {
        status: 'unavailable',
        code: 'platform-unsupported',
        message: `${platform} has no supported shell sandbox.`,
        recovery: 'Use Tau on macOS or Linux for the shell and Terminal.',
      };

/**
 * Every project's runs as one read-only map: a run id is unique to the project host that admitted it.
 */
class ProjectCheckouts implements ReadonlyMap<string, ShellCheckout> {
  public readonly projects = new Map<string, DesktopShellCheckouts>();

  public get size(): number {
    return this.merged().size;
  }

  public get(runId: string): ShellCheckout | undefined {
    for (const checkouts of this.projects.values()) {
      const checkout = checkouts.get(runId);
      if (checkout !== undefined) {
        return checkout;
      }
    }
    return undefined;
  }

  public has(runId: string): boolean {
    return this.get(runId) !== undefined;
  }

  public forEach(
    callback: (value: ShellCheckout, key: string, map: ReadonlyMap<string, ShellCheckout>) => void,
    thisArgument?: unknown,
  ): void {
    for (const [key, value] of this.merged()) {
      callback.call(thisArgument, value, key, this);
    }
  }

  public entries(): MapIterator<[string, ShellCheckout]> {
    return this.merged().entries();
  }

  public keys(): MapIterator<string> {
    return this.merged().keys();
  }

  public values(): MapIterator<ShellCheckout> {
    return this.merged().values();
  }

  public [Symbol.iterator](): MapIterator<[string, ShellCheckout]> {
    return this.entries();
  }

  private merged(): Map<string, ShellCheckout> {
    return new Map([...this.projects.values()].flatMap((checkouts) => [...checkouts]));
  }
}

/**
 * Compose the desktop's shell.
 *
 * @param options - App data, admitted roots and the platform's prerequisites.
 * @returns The memoized probe and the per-project shell getter.
 */
export const createDesktopShell = (options: DesktopShellOptions): DesktopShell => {
  const platform = options.platform ?? process.platform;
  const checkouts = new ProjectCheckouts();
  const hooks = new Map<string, DesktopShellProjectHooks>();
  /* A run belongs to the one project whose host admitted it; a run no project knows reads Ask. */
  const hooksOfRun = (runId: string): DesktopShellProjectHooks | undefined => {
    for (const [projectRoot, projectCheckouts] of checkouts.projects) {
      if (projectCheckouts.has(runId)) {
        return hooks.get(projectRoot);
      }
    }
    return undefined;
  };
  const permissionModeOf = async (runId: ShellRunRequest['runId']): Promise<PermissionMode> =>
    (await hooksOfRun(runId)?.permissionModeOf?.(runId)) ?? 'ask';
  let probing: Promise<ShellProbe> | undefined;
  let recording: HostShell | undefined;
  const environment = options.environment ?? process.env;
  /* Read at each probe, as the provider is: a helper staged after start counts at the next one. */
  const windowsHelper = (): string | undefined =>
    platform === 'win32' ? enabledWindowsSandboxHelper(environment) : undefined;

  const probe = async (): Promise<ShellProbe> => {
    probing ??= (async (): Promise<ShellProbe> => {
      const provider =
        options.provider ??
        desktopShellProvider({
          platform,
          bwrapPath: options.bwrapPath,
          home: options.home,
          appDataRoots: options.appDataRoots,
          standInJournal: options.standInJournal,
          storeGuardPath: options.storeGuardPath,
          environment,
        });
      /* An enabled Windows sandbox runs nothing until its state, read from the launcher's `status --quick` (which never
         elevates), is `ready`. The status reads no journal, so none is named. */
      const helper = provider === undefined ? undefined : windowsHelper();
      const windowsAnswer =
        helper === undefined
          ? undefined
          : windowsStateAnswer(await readWindowsNativeSandboxState({ helperPath: helper, journalDirectory: tmpdir() }));
      const probed =
        provider === undefined
          ? noProvider(platform)
          : (windowsAnswer ??
            (await probeHostShell({
              /* One sandbox account serves every Windows launch: one Terminal, and agent calls one at a time (A23). */
              ...(platform === 'win32' ? { maxTerminals: 1, maxExecutions: 1 } : {}),
              provider,
              checkouts,
              appDataRoots: options.appDataRoots,
              projectRoots: () => [...new Set([...checkouts.projects.keys(), ...(options.projectRoots?.() ?? [])])],
              platform,
              ...(options.home === undefined ? {} : { home: options.home }),
              ...(options.toolchain === undefined ? {} : { toolchain: options.toolchain }),
              permissionModeOf,
              /* I7: an earlier host's agent receipts wait for the project whose run records still name them. */
              projectExecutions: () =>
                [...checkouts.projects.values()].flatMap((projectCheckouts) =>
                  projectCheckouts.executions === undefined ? [] : [projectCheckouts.executions],
                ),
            }).catch(
              (error: unknown): ShellUnavailable => ({
                status: 'unavailable',
                code: 'sandbox-unavailable',
                message: `The shell sandbox could not be checked: ${error instanceof Error ? error.message : String(error)}`,
                recovery: 'Restart Tau. If it happens again, reinstall Tau to restore its sandbox components.',
              }),
            )));
      /* A refusal the launcher's own setup repairs (a removed account) offers Set up as well. */
      const outcome = helper === undefined ? probed : withRepairOffered(probed);
      /* A probe that leaves no shell drops its provider (a later probe makes a new one), so the custody it still holds,
         such as the probe's own recovered execution, is released now: from Node 26 a lock file left to garbage
         collection is an uncaught `ERR_INVALID_STATE`. An available provider serves for the process's life. */
      if (outcome.status !== 'available' && provider !== undefined) {
        await provider.close?.().catch((error: unknown) => {
          options.log?.('shell.close-failed', error instanceof Error ? error.message : String(error), 'warn');
        });
      }
      recording =
        outcome.status === 'available'
          ? {
              ...outcome.shell,
              run: async (request) => {
                const recordCall = hooksOfRun(request.runId)?.recordCall;
                const output = await outcome.shell.run(request);
                await recordCall?.({ request, output }).catch((error: unknown) => {
                  options.log?.('shell.record-failed', error instanceof Error ? error.message : String(error), 'warn');
                });
                return output;
              },
            }
          : undefined;
      options.log?.(
        'shell.probe',
        outcome.status === 'available'
          ? { status: 'available', identity: outcome.shell.identity }
          : {
              status: 'unavailable',
              code: outcome.code,
              message: outcome.message,
              ...(outcome.diagnostic === undefined ? {} : { diagnostic: outcome.diagnostic }),
            },
        outcome.status === 'available' ? undefined : 'warn',
      );
      /* A Windows sandbox that is not ready is read again at the next probe, never kept: main's Set up action, or an
         administrator, may set it up while Tau runs, and a status run that failed at app start must not stand for the
         app's life (I8). */
      if (helper !== undefined && outcome.status !== 'available') {
        probing = undefined;
      }
      return outcome;
    })();
    return probing;
  };

  return {
    probe,
    forProject: (projectRoot, projectCheckouts, projectHooks) => {
      checkouts.projects.set(projectRoot, projectCheckouts);
      if (projectHooks === undefined) {
        hooks.delete(projectRoot);
      } else {
        hooks.set(projectRoot, projectHooks);
      }
      /* A project that can answer for its runs lets startup recovery finish (I7). One at a time per project. */
      let starting: Promise<void> | undefined;
      const start = async (): Promise<void> => {
        try {
          const outcome = await probe();
          if (outcome.status === 'available') {
            await outcome.shell.reconcile?.();
          }
        } finally {
          starting = undefined;
        }
      };
      starting = start();
      /* While there is no shell, each agent read probes again, so a sandbox set up while the project is open (main's
         Set up action, or an administrator) serves the agent without a restart. A sandbox that is not ready is never
         kept by the probe, so this reads its state again; anything else answers from the probe's memo. */
      return () => {
        if (recording === undefined) {
          starting ??= start();
        }
        return recording;
      };
    },
    release: (projectRoot) => {
      checkouts.projects.delete(projectRoot);
      hooks.delete(projectRoot);
    },
  };
};
