/* eslint-disable @typescript-eslint/naming-convention -- environment variables keep their wire names. */
import { storedRunIdSchema, toolCallIdSchema } from '@taucad/agent-host/wire';
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile, readdir, readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createFakeShellProvider } from '@taucad/native-process-core/shell';
import { windowsSandboxAdministratorMessage } from '@taucad/types/desktop-sandbox';

import {
  bundledGitToolchain,
  bundledWindowsSandboxHelper,
  createDesktopShell,
  desktopShellCustody,
  desktopShellProvider,
} from '#services-host-shell.js';

let base = '';
let project = '';
let other = '';
let appData = '';

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'tau-desktop-shell-')));
  project = join(base, 'projects', 'bracket');
  other = join(base, 'projects', 'other');
  appData = join(base, 'user-data');
  for (const directory of [project, other, appData]) {
    // oxlint-disable-next-line no-await-in-loop -- fixture setup.
    await mkdir(directory, { recursive: true });
  }
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

const versionThenOk = () =>
  createFakeShellProvider((launch) =>
    launch.arguments.at(-1)?.includes('BASH_VERSION') === true
      ? { status: 'started', stdout: '5.2.21(1)-release\n', exit: { exitCode: 0 } }
      : { status: 'started', stdout: 'ok\n', exit: { exitCode: 0 } },
  );

describe('bundledGitToolchain', () => {
  it('names the payload readable and puts its bin folder and the exec path holding git-lfs on PATH', async () => {
    const payload = join(base, 'resources', 'git', 'linux-x64');
    await mkdir(join(payload, 'bin'), { recursive: true });
    await mkdir(join(payload, 'libexec', 'git-core'), { recursive: true });
    await writeFile(join(payload, 'bin', 'git'), '');
    const git = join(payload, 'bin', 'git');

    expect(bundledGitToolchain(git)).toStrictEqual({ roots: [payload], bins: [join(payload, 'bin')] });
    await writeFile(join(payload, 'libexec', 'git-core', 'git-lfs'), '');
    expect(bundledGitToolchain(git)).toStrictEqual({
      roots: [payload],
      bins: [join(payload, 'bin'), join(payload, 'libexec', 'git-core')],
    });
    expect(bundledGitToolchain(undefined)).toBeUndefined();
    expect(bundledGitToolchain('')).toBeUndefined();
  });

  it('finds git-lfs.exe in the MinGit exec path of the Windows payload', async () => {
    const payload = join(base, 'resources', 'git', 'win32-x64');
    await mkdir(join(payload, 'bin'), { recursive: true });
    await mkdir(join(payload, 'mingw64', 'libexec', 'git-core'), { recursive: true });
    await writeFile(join(payload, 'mingw64', 'libexec', 'git-core', 'git-lfs.exe'), '');

    expect(bundledGitToolchain(join(payload, 'bin', 'git.exe'))).toStrictEqual({
      roots: [payload],
      bins: [join(payload, 'bin'), join(payload, 'mingw64', 'libexec', 'git-core')],
    });
  });
});

describe.runIf(process.platform === 'linux' || process.platform === 'darwin')('createDesktopShell', () => {
  it('runs both shells with the bundled git first on PATH and its payload readable', async () => {
    const provider = versionThenOk();
    const toolchain = { roots: [join(base, 'git')], bins: [join(base, 'git', 'bin'), join(base, 'git', 'libexec')] };
    const shell = createDesktopShell({ appDataRoots: [appData], provider, home: base, toolchain });
    shell.forProject(project, new Map([['run-bracket', { cwd: project }]]));
    const probe = await shell.probe();
    if (probe.status !== 'available') {
      throw new Error(probe.message);
    }
    await probe.shell.run({
      runId: storedRunIdSchema.parse('run-bracket'),
      toolCallId: toolCallIdSchema.parse('call-git'),
      signal: new AbortController().signal,
      input: { command: 'git --version' },
    });
    const launch = provider.launches.at(-1)!;

    expect(launch.environment['PATH']?.split(':').slice(0, 2)).toStrictEqual(toolchain.bins);
    expect(launch.filesystem.readable).toContain(join(base, 'git'));
  });

  it('offers nothing until the probe is ready, then the same memoised shell to every project', async () => {
    const provider = versionThenOk();
    const shell = createDesktopShell({ appDataRoots: [appData], provider, home: base });
    const current = shell.forProject(project, new Map());

    expect(current()).toBeUndefined();
    const probe = await shell.probe();
    expect(probe.status).toBe('available');
    expect(current()?.identity).toEqual(probe.status === 'available' ? probe.shell.identity : undefined);
    expect(await shell.probe()).toBe(probe);
    expect(shell.forProject(other, new Map())()).toBe(current());
    expect(provider.launches).toHaveLength(1);
  });

  it("reads a run's checkout from the project that admitted it and refuses an unknown run", async () => {
    const provider = versionThenOk();
    const shell = createDesktopShell({ appDataRoots: [appData], provider, home: base });
    shell.forProject(project, new Map([['run-bracket', { cwd: project }]]));
    shell.forProject(other, new Map([['run-other', { cwd: other }]]));
    const probe = await shell.probe();
    if (probe.status !== 'available') {
      throw new Error(probe.message);
    }
    const run = async (runId: string) =>
      probe.shell.run({
        runId: storedRunIdSchema.parse(runId),
        toolCallId: toolCallIdSchema.parse(`call-${runId}`),
        signal: new AbortController().signal,
        input: { command: 'pwd' },
      });

    await expect(run('run-bracket')).resolves.toMatchObject({ status: 'completed', exitCode: 0 });
    const launch = provider.launches.at(-1)!;
    expect(launch.workingDirectory).toBe(project);
    /* The other registered project and the app data are denied whole. */
    expect(launch.filesystem.denied).toEqual(expect.arrayContaining([other, appData]));
    await expect(run('run-unknown')).resolves.toMatchObject({ status: 'not-started', code: 'checkout-unavailable' });

    shell.release(other);
    await expect(run('run-other')).resolves.toMatchObject({ status: 'not-started', code: 'checkout-unavailable' });
  });

  it("answers each run's mode from the project that admitted it and records every finished call there (W9)", async () => {
    const provider = versionThenOk();
    const shell = createDesktopShell({ appDataRoots: [appData], provider, home: base });
    const recorded: Array<[string, string, string]> = [];
    const hooksFor = (name: string, mode: 'ask' | 'bypass') => ({
      permissionModeOf: async () => mode,
      recordCall: async ({ request, output }: { request: { runId: string }; output: { status: string } }) => {
        recorded.push([name, request.runId, output.status]);
      },
    });
    const current = shell.forProject(
      project,
      new Map([['run-bracket', { cwd: project }]]),
      hooksFor('bracket', 'bypass'),
    );
    shell.forProject(other, new Map([['run-other', { cwd: other }]]), hooksFor('other', 'ask'));
    await shell.probe();
    const run = async (runId: string) =>
      current()!.run({
        runId: storedRunIdSchema.parse(runId),
        toolCallId: toolCallIdSchema.parse(`call-${runId}`),
        signal: new AbortController().signal,
        input: { command: 'npm ping', access: { reason: 'Reach the registry', domains: ['registry.npmjs.org'] } },
      });

    /* Bypass in one project approves the widening; Ask in the other, with no approval channel, refuses it. */
    await expect(run('run-bracket')).resolves.toMatchObject({
      status: 'completed',
      approval: { approvedBy: 'bypass', mode: 'bypass' },
    });
    await expect(run('run-other')).resolves.toMatchObject({ status: 'not-started', code: 'approval-unavailable' });
    /* A run no project admitted reads Ask and is refused before any hook runs. */
    await expect(run('run-unknown')).resolves.toMatchObject({ status: 'not-started' });
    expect(recorded).toEqual([
      ['bracket', 'run-bracket', 'completed'],
      ['other', 'run-other', 'not-started'],
    ]);
  });

  it('reports a broken sandbox as unavailable and never offers the shell', async () => {
    const shell = createDesktopShell({
      appDataRoots: [appData],
      provider: createFakeShellProvider(() => ({ status: 'sandbox-unavailable', message: 'bwrap is missing' })),
      home: base,
    });
    const current = shell.forProject(project, new Map());

    await expect(shell.probe()).resolves.toMatchObject({ status: 'unavailable', code: 'sandbox-unavailable' });
    expect(current()).toBeUndefined();
  });
});

/* I7: the desktop keeps shell receipts in app data and releases an earlier agent receipt once its project answers. */
describe.runIf(process.platform === 'linux' || process.platform === 'darwin')('createDesktopShell custody', () => {
  it('keeps the sandbox provider’s receipts in Tau’s app data', () => {
    expect(desktopShellCustody([appData])).toEqual({
      directory: join(appData, 'shell-custody'),
      sessionDirectory: tmpdir(),
    });
    expect(desktopShellCustody([])).toBeUndefined();
  });

  it('releases an earlier agent receipt once the project that owns its checkout registers', async () => {
    const privateRoot = await mkdtemp(join(tmpdir(), 'tau-shell-'));
    const provider = createFakeShellProvider(
      (launch) =>
        launch.arguments.at(-1)?.includes('BASH_VERSION') === true
          ? { status: 'started', stdout: '5.2.21(1)-release\n', exit: { exitCode: 0 } }
          : { status: 'started', stdout: 'ok\n', exit: { exitCode: 0 } },
      {
        prior: [
          {
            executionId: 'earlier',
            privateRoot,
            resource: { key: 'agent:run-0', root: project },
            phase: 'exited',
          },
        ],
      },
    );
    const shell = createDesktopShell({ appDataRoots: [appData], provider, home: base });
    const probe = await shell.probe();
    if (probe.status !== 'available') {
      throw new Error(probe.message);
    }
    const released: string[] = [];
    const checkouts = Object.assign(new Map([['run-1', { cwd: project }]]), {
      executions: {
        owns: async (root: string) => root === project,
        held: async () =>
          new Map([
            [
              'earlier',
              async () => {
                released.push('earlier');
                return { status: 'applied' } as const;
              },
            ],
          ]),
      },
    });
    shell.forProject(project, checkouts);

    await expect.poll(() => provider.released).toContain('earlier');
    expect(released).toEqual(['earlier']);
    await expect(
      probe.shell.run({
        runId: storedRunIdSchema.parse('run-1'),
        toolCallId: toolCallIdSchema.parse('call-1'),
        signal: new AbortController().signal,
        input: { command: 'pwd' },
      }),
    ).resolves.toMatchObject({ status: 'completed' });
  });
});

describe('desktopShellProvider', () => {
  it('has no Windows provider in this build, and answers sandbox-unavailable without one', async () => {
    expect(desktopShellProvider({ platform: 'win32' })).toBeUndefined();
    await expect(createDesktopShell({ appDataRoots: [], platform: 'win32' }).probe()).resolves.toMatchObject({
      status: 'unavailable',
      code: 'sandbox-unavailable',
    });
  });

  it('builds the sandbox provider on Linux and macOS', () => {
    expect(desktopShellProvider({ platform: 'linux', bwrapPath: '/opt/tau/sandbox/bwrap' })?.name).toMatch(/^srt-/u);
    expect(desktopShellProvider({ platform: 'darwin' })?.name).toMatch(/^srt-/u);
  });

  describe('Windows shell sandbox flag', () => {
    /* The launcher's `status --quick` once a component serving it is installed for this person: `ready`. */
    const readyStatus = {
      installed: true,
      componentVersion: 2,
      protocol: 1,
      oldestSupportedLauncher: 1,
      persons: [{ sid: 'S-1-5-21-1-2-3-1001' }],
      profilePresent: true,
      launcherProtocol: 1,
    };
    const installedRecord = JSON.stringify(readyStatus);
    const absentRecord = JSON.stringify({ installed: false, launcherProtocol: 1 });
    /* A stand-in launcher that answers `status` only; it never launches anything. */
    const statusHelper = async (installed: boolean | string): Promise<string> => {
      const helper = join(base, 'tau-windows-sandbox');
      const record = typeof installed === 'string' ? installed : installed ? installedRecord : absentRecord;
      await writeFile(helper, `#!/bin/sh\nprintf '%s' '${record}'\n`);
      await chmod(helper, 0o755);
      return helper;
    };

    it('has no Windows shell when main turned the sandbox off (TAU_WINDOWS_SHELL_SANDBOX=0), even with a helper present', async () => {
      const environment = { TAU_WINDOWS_SANDBOX_HELPER: await statusHelper(true) };

      expect(desktopShellProvider({ platform: 'win32', environment })).toBeUndefined();
      await expect(
        createDesktopShell({ appDataRoots: [], platform: 'win32', environment }).probe(),
      ).resolves.toStrictEqual({
        status: 'unavailable',
        code: 'sandbox-unavailable',
        message: 'The Windows shell sandbox is off or missing in this Tau installation.',
        recovery:
          'Reinstall Tau, and start it without TAU_WINDOWS_SHELL_SANDBOX=0, for the shell and Terminal; Tau never starts an uncontained shell.',
      });
    });

    it('composes the restricted-token provider when the flag is on and the helper exists', async () => {
      const environment = { TAU_WINDOWS_SHELL_SANDBOX: '1', TAU_WINDOWS_SANDBOX_HELPER: await statusHelper(true) };

      expect(desktopShellProvider({ platform: 'win32', environment, appDataRoots: [appData] })?.name).toBe(
        'tau-windows-restricted-token-1',
      );
    });

    it('has no provider when the flag is on but the helper is missing', () => {
      const environment = { TAU_WINDOWS_SHELL_SANDBOX: '1', TAU_WINDOWS_SANDBOX_HELPER: join(base, 'absent.exe') };

      expect(desktopShellProvider({ platform: 'win32', environment })).toBeUndefined();
    });

    it.skipIf(process.platform === 'win32')(
      'shows the administrator message while the sandbox is not set up, and starts no setup (W3, D3)',
      async () => {
        const environment = { TAU_WINDOWS_SHELL_SANDBOX: '1', TAU_WINDOWS_SANDBOX_HELPER: await statusHelper(false) };

        await expect(
          createDesktopShell({ appDataRoots: [appData], platform: 'win32', environment }).probe(),
        ).resolves.toStrictEqual({
          status: 'unavailable',
          code: 'provisioning-required',
          message: windowsSandboxAdministratorMessage,
          recovery: "The shell and the Terminal are off on this PC until Tau's sandbox is set up.",
          diagnostic: 'the sandbox has not been set up on this computer',
        });
      },
    );

    it.skipIf(process.platform === 'win32')(
      'offers Set up for an outdated component and asks for an app update for an outdated app',
      async () => {
        const probe = async (status: Record<string, unknown>) =>
          createDesktopShell({
            appDataRoots: [appData],
            platform: 'win32',
            environment: {
              TAU_WINDOWS_SHELL_SANDBOX: '1',
              TAU_WINDOWS_SANDBOX_HELPER: await statusHelper(JSON.stringify(status)),
            },
          }).probe();

        await expect(probe({ ...readyStatus, launcherProtocol: 2 })).resolves.toMatchObject({
          code: 'provisioning-required',
          message: expect.stringContaining('older than this version of Tau needs') as unknown,
        });
        await expect(probe({ ...readyStatus, protocol: 4, oldestSupportedLauncher: 3 })).resolves.toMatchObject({
          code: 'sandbox-unavailable',
          recovery: 'Update Tau, then start the Terminal again.',
        });
      },
    );

    it.skipIf(process.platform === 'win32')(
      'says why a status run failed, and reads the state again at the next probe with nothing set up in between',
      async () => {
        const helper = join(base, 'tau-windows-sandbox');
        const record = join(base, 'install.json');
        await writeFile(
          helper,
          `#!/bin/sh\nif [ -f '${record}' ]; then cat '${record}'; exit 0; fi\necho 'tau-windows-sandbox status: Access is denied. (os error 5)' >&2\nexit 3\n`,
        );
        await chmod(helper, 0o755);
        const environment = { TAU_WINDOWS_SHELL_SANDBOX: '1', TAU_WINDOWS_SANDBOX_HELPER: helper };
        const shell = createDesktopShell({ appDataRoots: [appData], platform: 'win32', environment });

        await expect(shell.probe()).resolves.toMatchObject({
          code: 'sandbox-unavailable',
          diagnostic:
            "the sandbox helper's status did not answer: exit 3; stderr: tau-windows-sandbox status: Access is denied. (os error 5)",
        });

        /* The record was there all along; the next probe reads it. */
        await writeFile(record, installedRecord);

        await expect(shell.probe()).resolves.toMatchObject({ status: 'unavailable', code: 'shell-missing' });
      },
    );

    it.skipIf(process.platform === 'win32')(
      'lists no shell for the agent while the sandbox is not set up, and lists none that would set it up',
      async () => {
        const environment = { TAU_WINDOWS_SHELL_SANDBOX: '1', TAU_WINDOWS_SANDBOX_HELPER: await statusHelper(false) };
        const shell = createDesktopShell({ appDataRoots: [appData], platform: 'win32', environment });
        const current = shell.forProject(project, new Map([['run-1', { cwd: project }]]));

        await shell.probe();

        expect(current()).toBeUndefined();
        expect(Object.keys(shell)).toStrictEqual(['probe', 'forProject', 'release']);
      },
    );

    it.skipIf(process.platform === 'win32')(
      "reads the sandbox's state again when the agent asks for the shell of a project opened before setup",
      async () => {
        const helper = join(base, 'tau-windows-sandbox');
        const record = join(base, 'install.json');
        const reads = join(base, 'reads.log');
        await writeFile(
          helper,
          `#!/bin/sh\necho read >> '${reads}'\nif [ -f '${record}' ]; then cat '${record}'; else printf '%s' '${absentRecord}'; fi\n`,
        );
        await chmod(helper, 0o755);
        const environment = { TAU_WINDOWS_SHELL_SANDBOX: '1', TAU_WINDOWS_SANDBOX_HELPER: helper };
        const shell = createDesktopShell({ appDataRoots: [appData], platform: 'win32', environment });
        const current = shell.forProject(project, new Map([['run-1', { cwd: project }]]));
        await shell.probe();
        const readCount = async (): Promise<number> => {
          const text = await readFile(reads, 'utf8');
          return text.trim().split('\n').length;
        };
        const before = await readCount();

        /* Set up while the project is open; the agent's next read probes again rather than answering the old memo. */
        await writeFile(record, installedRecord);
        expect(current()).toBeUndefined();
        await vi.waitFor(async () => {
          expect(await readCount()).toBe(before + 1);
        });
      },
    );
  });
});

describe('bundledWindowsSandboxHelper', () => {
  it('prefers TAU_WINDOWS_SANDBOX_HELPER', () => {
    expect(
      bundledWindowsSandboxHelper({
        environment: { TAU_WINDOWS_SANDBOX_HELPER: String.raw`D:\tau\helper.exe` },
        source: false,
      }),
    ).toBe(String.raw`D:\tau\helper.exe`);
  });

  it('runs the release build from the sandbox library in source execution', () => {
    const helper = bundledWindowsSandboxHelper({ environment: {}, source: true });

    expect(helper).toBe(
      fileURLToPath(
        new URL(
          '../../../../libs/sandbox/windows-sandbox/target/x86_64-pc-windows-msvc/release/tau-sandbox-launcher.exe',
          import.meta.url,
        ),
      ),
    );
  });

  it('runs the packaged helper from the resources folder', () => {
    expect(
      bundledWindowsSandboxHelper({
        environment: {},
        source: false,
        resourcesPath: String.raw`C:\Program Files\Tau\resources`,
      }),
    ).toBe(String.raw`C:\Program Files\Tau\resources\windows-sandbox\win32-x64\tau-sandbox-launcher.exe`);
    expect(bundledWindowsSandboxHelper({ environment: {}, source: false, resourcesPath: '' })).toBeUndefined();
  });
});

describe('bundled shell supervisor', () => {
  it('starts the sibling supervisor from a real split utility bundle', async () => {
    const entry = join(base, 'entry.js');
    const supervisor = join(base, 'supervisor.js');
    const output = join(base, 'dist');
    const source = fileURLToPath(new URL('services-host-shell.ts', import.meta.url));
    await writeFile(join(base, 'package.json'), JSON.stringify({ type: 'module' }));
    await writeFile(
      entry,
      `const { bundledShellSupervisor } = await import(${JSON.stringify(source)}); console.log(JSON.stringify(bundledShellSupervisor()));`,
    );
    // This executable is only a path oracle; it does not emulate or qualify a sandbox provider.
    await writeFile(supervisor, "console.log('sibling-supervisor-started');");
    await build({
      configFile: false,
      root: base,
      logLevel: 'silent',
      build: {
        target: 'node24',
        outDir: output,
        minify: false,
        rolldownOptions: {
          input: { 'services-host': entry, 'shell-supervisor': supervisor },
          external: [
            /^node:/u,
            '@taucad/host',
            '@taucad/native-process-core/shell',
            '@taucad/sandbox/shell',
            '@taucad/shell-service',
          ],
          treeshake: { moduleSideEffects: false },
          output: { entryFileNames: '[name].js', chunkFileNames: 'chunks/[name].js' },
        },
      },
    });
    expect(await readdir(join(output, 'chunks'))).toContain('services-host-shell.js');
    const execute = promisify(execFile);
    const resolved = await execute(process.execPath, [join(output, 'services-host.js')]);
    const expected = { executablePath: process.execPath, arguments: [join(output, 'shell-supervisor.js')] };
    expect(JSON.parse(resolved.stdout)).toEqual(expected);
    const started = await execute(expected.executablePath, expected.arguments);
    expect(started.stdout.trim()).toBe('sibling-supervisor-started');
  });
});
