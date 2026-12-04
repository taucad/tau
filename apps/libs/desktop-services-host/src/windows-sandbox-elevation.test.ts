/* eslint-disable @typescript-eslint/naming-convention -- environment variables keep their wire names. */
/**
 * Windows sandbox target state, I2: the app never raises an elevation prompt the person did not ask for (W3, rows UX01,
 * UX02 app half, UX03 host half). Every process this host and main's composition start is recorded, and a start counts
 * as an elevation when it is the fixed PowerShell with `-Verb RunAs` or any executable's `setup`. The launcher here is a
 * stand-in that answers `status --quick` only, so the rows run on every host; the installer half of UX02 is
 * `apps/desktop/src/shared/windows-installer-include.test.ts`.
 */
import type * as childProcess from 'node:child_process';
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { launchInNativeSandbox } from '@taucad/native-process-core';
import { windowsSandboxAdministratorMessage } from '@taucad/types/desktop-sandbox';

import { createDesktopShell } from '#services-host-shell.js';
import { installDesktopWindowsNativeSandbox } from '#windows-native-sandbox.js';
import { createWindowsSandboxSetUpAction, resolveDesktopWindowsNativeSandbox } from '#windows-native-sandbox-main.js';

/* Every program started through `node:child_process`, and the ones that would raise an elevation prompt. */
const started = vi.hoisted(() => ({ all: [] as Array<readonly string[]>, elevations: [] as Array<readonly string[]> }));

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof childProcess>();
  const note = (file: unknown, arguments_: unknown): void => {
    const command = [String(file), ...(Array.isArray(arguments_) ? arguments_.map(String) : [])];
    started.all.push(command);
    if (command.some((part) => /-Verb RunAs/iu.test(part)) || command[1] === 'setup') {
      started.elevations.push(command);
    }
  };
  return {
    ...actual,
    spawn: ((file: string, arguments_: readonly string[], ...rest: unknown[]) => {
      note(file, arguments_);
      return Reflect.apply(actual.spawn, undefined, [file, arguments_, ...rest]) as ReturnType<typeof actual.spawn>;
    }) as typeof actual.spawn,
    /* Answered here: neither `whoami.exe` nor Windows PowerShell exists on every host. */
    execFile: ((file: string, arguments_: readonly string[], ...rest: unknown[]) => {
      note(file, arguments_);
      const callback = rest.findLast((value) => typeof value === 'function') as
        | ((...answer: unknown[]) => void)
        | undefined;
      const stdout = file.endsWith('whoami.exe') ? '"desktop-1\\person","S-1-5-21-1-2-3-1001"\r\n' : '';
      queueMicrotask(() => {
        /* Node answers success with a null error. */
        callback?.(JSON.parse('null'), stdout, '');
      });
      return undefined as unknown as ReturnType<typeof actual.execFile>;
    }) as typeof actual.execFile,
  };
});

const readyStatus = {
  installed: true,
  componentVersion: 2,
  protocol: 1,
  oldestSupportedLauncher: 1,
  persons: [{ sid: 'S-1-5-21-1-2-3-1001' }],
  profilePresent: true,
  launcherProtocol: 1,
};
/* What the launcher answers after an install whose prompt was declined, cancelled or never approved. */
const notProvisionedStatus = { installed: false, launcherProtocol: 1 };

let root = '';
let record = '';
let environment: Record<string, string> = {};

beforeEach(async () => {
  started.all.length = 0;
  started.elevations.length = 0;
  root = await realpath(await mkdtemp(join(tmpdir(), 'tau-windows-elevation-')));
  record = join(root, 'status.json');
  /* A stand-in launcher: `status --quick` prints what the test wrote; anything else fails, and nothing elevates. */
  const launcher = join(root, 'tau-sandbox-launcher.exe');
  await writeFile(launcher, `#!/bin/sh\nif [ "$1" = status ]; then cat '${record}'; exit 0; fi\nexit 9\n`);
  await chmod(launcher, 0o755);
  await writeFile(join(root, 'tau-sandbox-component.exe'), '');
  for (const folder of ['closure', 'mirror', 'artifacts']) {
    // oxlint-disable-next-line no-await-in-loop -- fixture setup.
    await mkdir(join(root, folder));
  }
  await writeFile(join(root, 'closure', 'python.exe'), '');
  environment = { TAU_WINDOWS_SHELL_SANDBOX: '1', TAU_WINDOWS_SANDBOX_HELPER: launcher };
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(root, { recursive: true, force: true });
});

const writeStatus = async (status: Readonly<Record<string, unknown>>): Promise<void> => {
  await writeFile(record, JSON.stringify(status));
};

/* Main's composition at app start (`apps/desktop/src/main/main.ts`): resolve, install, and hold the action. */
const composeMain = () => {
  const sandbox = resolveDesktopWindowsNativeSandbox({
    platform: 'win32',
    sandboxEnvironment: environment,
    userDataPath: join(root, 'user-data'),
  });
  if (sandbox === undefined) {
    throw new Error('the stand-in launcher was not composed');
  }
  installDesktopWindowsNativeSandbox(sandbox);
  return { sandbox };
};

/* A native kernel's first render: one contained worker launch, as the kernel utility asks for it. */
const nativeRender = async (): Promise<unknown> => {
  const { platform } = process;
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
  try {
    return await launchInNativeSandbox({
      executablePath: join(root, 'closure', 'python.exe'),
      executableSha256: 'a'.repeat(64),
      arguments: ['-I', 'worker.py'],
      readablePaths: [join(root, 'closure'), join(root, 'mirror')],
      writablePath: join(root, 'artifacts'),
      workingDirectory: join(root, 'mirror'),
      commandId: 'render-1',
    }).catch((error: unknown) => error);
  } finally {
    Object.defineProperty(process, 'platform', { value: platform, configurable: true });
  }
};

/* The first Terminal and the agent's first shell: the probe both read, and the shell the registry lists. */
const terminalAndAgent = async () => {
  const shell = createDesktopShell({ appDataRoots: [join(root, 'user-data')], platform: 'win32', environment });
  const listed = shell.forProject(join(root, 'mirror'), new Map());
  return { probe: await shell.probe(), listed: listed(), shell };
};

describe('UX01: the first native render and the first Terminal after install start no elevated process', () => {
  it.skipIf(process.platform === 'win32')('when the installer provisioned the sandbox', async () => {
    await writeStatus(readyStatus);
    composeMain();

    const vector = await nativeRender();
    await terminalAndAgent();

    expect(vector).toStrictEqual([
      join(root, 'tau-sandbox-launcher.exe'),
      'launch',
      expect.stringMatching(/^--tau-native-launch=/u) as unknown,
    ]);
    expect(started.all.length).toBeGreaterThan(0);
    expect(started.elevations).toStrictEqual([]);
  });

  it.skipIf(process.platform === 'win32')('when the install prompt was not approved', async () => {
    await writeStatus(notProvisionedStatus);
    composeMain();

    const refused = await nativeRender();
    const { probe } = await terminalAndAgent();

    expect(refused).toMatchObject({ code: 'NATIVE_RUNTIME_UNAVAILABLE' });
    expect(probe).toMatchObject({ code: 'provisioning-required' });
    expect(started.elevations).toStrictEqual([]);
  });
});

describe('UX02 (app half): a declined install prompt yields a working app in not-provisioned', () => {
  it.skipIf(process.platform === 'win32')(
    'reads not-provisioned, refuses only what needs the sandbox, and says so with the administrator message',
    async () => {
      await writeStatus(notProvisionedStatus);
      composeMain();

      const refused = await nativeRender();
      const { probe, listed } = await terminalAndAgent();

      expect(String(refused)).toMatch(/\(not-provisioned: /u);
      expect(probe).toStrictEqual({
        status: 'unavailable',
        code: 'provisioning-required',
        message: windowsSandboxAdministratorMessage,
        recovery: "The shell and the Terminal are off on this PC until Tau's sandbox is set up.",
        diagnostic: 'the sandbox has not been set up on this computer',
      });
      /* The agent is offered no shell rather than one whose call would start setup. */
      expect(listed).toBeUndefined();
      expect(started.elevations).toStrictEqual([]);
    },
  );
});

describe('UX03 (host half): in not-provisioned, use raises nothing, and a cancelled click raises nothing more', () => {
  it.skipIf(process.platform === 'win32')(
    'raises exactly one prompt, for the one click, across repeated Terminal and native use',
    async () => {
      await writeStatus(notProvisionedStatus);
      const { sandbox } = composeMain();
      let prompts = 0;
      const action = createWindowsSandboxSetUpAction(sandbox, {
        runSetup: async () => {
          prompts += 1;
          return { status: 'cancelled', message: 'The operation was canceled by the user.' };
        },
      });

      await nativeRender();
      const first = await terminalAndAgent();
      await expect(action.setUp()).resolves.toMatchObject({ status: 'not-set-up', reason: 'cancelled' });
      await nativeRender();
      await nativeRender();
      const again = await terminalAndAgent();
      await again.shell.probe();

      expect(prompts).toBe(1);
      expect(again.probe).toStrictEqual(first.probe);
      expect(started.elevations).toStrictEqual([]);
    },
  );
});
