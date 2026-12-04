/* eslint-disable @typescript-eslint/naming-convention -- environment variables keep their wire names. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { WindowsSandboxStateReading } from '@taucad/native-process-core';

import {
  createWindowsSandboxSetUpAction,
  resolveDesktopWindowsNativeSandbox,
  runWindowsSandboxSetup,
} from '#windows-native-sandbox-main.js';
import type { WindowsSandboxSetupRun } from '#windows-native-sandbox-main.js';

let root: string;
let helper: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'tau-windows-native-'));
  helper = join(root, 'tau-sandbox-launcher.exe');
  writeFileSync(helper, '');
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('resolveDesktopWindowsNativeSandbox', () => {
  const resolve = (
    environment: Record<string, string>,
    platform: NodeJS.Platform = 'win32',
  ): ReturnType<typeof resolveDesktopWindowsNativeSandbox> =>
    resolveDesktopWindowsNativeSandbox({
      platform,
      sandboxEnvironment: environment,
      userDataPath: join(root, 'userData'),
    });

  it('should compose the helper and a journal directory in user data when the sandbox is enabled and bundled', () => {
    expect(resolve({ TAU_WINDOWS_SHELL_SANDBOX: '1', TAU_WINDOWS_SANDBOX_HELPER: helper })).toEqual({
      helperPath: helper,
      journalDirectory: join(root, 'userData', 'native-sandbox-journals'),
    });
  });

  it('should compose nothing off Windows, without the gate, or without the helper on disk', () => {
    expect(resolve({ TAU_WINDOWS_SHELL_SANDBOX: '1', TAU_WINDOWS_SANDBOX_HELPER: helper }, 'linux')).toBeUndefined();
    expect(resolve({ TAU_WINDOWS_SANDBOX_HELPER: helper })).toBeUndefined();
    expect(
      resolve({ TAU_WINDOWS_SHELL_SANDBOX: '1', TAU_WINDOWS_SANDBOX_HELPER: join(root, 'absent.exe') }),
    ).toBeUndefined();
    expect(resolve({ TAU_WINDOWS_SHELL_SANDBOX: '1' })).toBeUndefined();
  });
});

describe('runWindowsSandboxSetup', () => {
  const environment = { SystemRoot: String.raw`C:\Windows` };
  const component = String.raw`C:\Users\person\AppData\Local\Programs\Tau's Build\resources\windows-sandbox\win32-x64\tau-sandbox-component.exe`;

  const recorder = (answers: { whoami: () => Promise<string>; powershell: () => Promise<string> }) => {
    const calls: Array<Readonly<{ file: string; arguments_: readonly string[] }>> = [];
    const run = async (file: string, arguments_: readonly string[]): Promise<string> => {
      calls.push({ file, arguments_ });
      return file.endsWith('whoami.exe') ? answers.whoami() : answers.powershell();
    };
    return { calls, run };
  };

  it("runs the component's setup for the current person, elevated through the fixed Windows PowerShell", async () => {
    const { calls, run } = recorder({
      whoami: async () => `${String.raw`"desktop-1\person","S-1-5-21-111-222-333-1001"`}\r\n`,
      powershell: async () => '',
    });

    await expect(runWindowsSandboxSetup(component, { environment, run })).resolves.toStrictEqual({
      status: 'completed',
    });

    expect(calls).toStrictEqual([
      { file: String.raw`C:\Windows\System32\whoami.exe`, arguments_: ['/user', '/fo', 'csv', '/nh'] },
      {
        file: String.raw`C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe`,
        arguments_: [
          '-NoLogo',
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          String.raw`$ErrorActionPreference = 'Stop'; $setup = Start-Process -FilePath 'C:\Users\person\AppData\Local\Programs\Tau''s Build\resources\windows-sandbox\win32-x64\tau-sandbox-component.exe' -ArgumentList @('setup', '--for-user', 'S-1-5-21-111-222-333-1001') -Verb RunAs -Wait -PassThru; exit $setup.ExitCode`,
        ],
      },
    ]);
  });

  it('passes a Microsoft Entra account SID through as it does a local one', async () => {
    const { calls, run } = recorder({
      whoami: async () => String.raw`"AzureAD\person","S-1-12-1-111-222-333-444"`,
      powershell: async () => '',
    });

    await expect(runWindowsSandboxSetup(component, { environment, run })).resolves.toStrictEqual({
      status: 'completed',
    });
    expect(calls[1]?.arguments_.at(-1)).toContain("@('setup', '--for-user', 'S-1-12-1-111-222-333-444')");
  });

  it('answers failed without elevating when the account cannot be read', async () => {
    const { calls, run } = recorder({ whoami: async () => 'unexpected', powershell: async () => '' });

    await expect(runWindowsSandboxSetup(component, { environment, run })).resolves.toStrictEqual({
      status: 'failed',
      message: 'Tau could not read your Windows account.',
    });
    expect(calls).toHaveLength(1);
  });

  it('answers cancelled when the person declines the prompt, and failed when setup fails', async () => {
    const outcome = async (error: string) =>
      runWindowsSandboxSetup(component, {
        environment,
        run: recorder({
          whoami: async () => String.raw`"desktop-1\person","S-1-5-21-111-222-333-1001"`,
          powershell: async () => {
            throw new Error(error);
          },
        }).run,
      });

    await expect(outcome('The operation was canceled by the user.')).resolves.toMatchObject({ status: 'cancelled' });
    await expect(outcome('Command failed: exit 1')).resolves.toMatchObject({ status: 'failed' });
  });
});

describe("createWindowsSandboxSetUpAction (Set up Tau's sandbox)", () => {
  const reading = (state: WindowsSandboxStateReading['state']): WindowsSandboxStateReading => ({
    state,
    reason: `reason for ${state}`,
    launcherProtocol: 1,
  });
  const sandbox = () => ({ helperPath: helper, journalDirectory: join(root, 'journals') });

  beforeEach(() => {
    writeFileSync(join(root, 'tau-sandbox-component.exe'), '');
  });

  it('raises one prompt for concurrent clicks, runs the component beside the launcher and reads ready after', async () => {
    const states = [reading('not-provisioned'), reading('ready')];
    const approved = Promise.withResolvers<WindowsSandboxSetupRun>();
    const runSetup = vi.fn(async () => approved.promise);
    const action = createWindowsSandboxSetUpAction(sandbox(), {
      readState: async () => states.shift() ?? reading('ready'),
      runSetup,
    });

    const first = action.setUp();
    const second = action.setUp();
    approved.resolve({ status: 'completed' });

    await expect(first).resolves.toStrictEqual({ status: 'set-up' });
    await expect(second).resolves.toStrictEqual({ status: 'set-up' });
    expect(runSetup.mock.calls).toStrictEqual([[join(root, 'tau-sandbox-component.exe')]]);
  });

  it('answers set up with no prompt when the full status reads ready, such as after another window set it up', async () => {
    const runSetup = vi.fn<(componentPath: string) => Promise<WindowsSandboxSetupRun>>();
    const readState = vi.fn(async () => reading('ready'));
    const action = createWindowsSandboxSetUpAction(sandbox(), { readState, runSetup });

    await expect(action.setUp()).resolves.toStrictEqual({ status: 'set-up' });
    expect(readState.mock.calls).toStrictEqual([[false], [true]]);
    expect(runSetup).not.toHaveBeenCalled();
  });

  it('raises the prompt when the quick status reads ready but the full one finds what a launch refuses', async () => {
    const runSetup = vi.fn(async (): Promise<WindowsSandboxSetupRun> => ({ status: 'completed' }));
    const states = [reading('ready'), reading('volume-not-granted'), reading('ready')];
    const readState = vi.fn(async () => states.shift() ?? reading('ready'));
    const action = createWindowsSandboxSetUpAction(sandbox(), { readState, runSetup });

    await expect(action.setUp()).resolves.toStrictEqual({ status: 'set-up' });
    expect(readState.mock.calls).toStrictEqual([[false], [true], [true]]);
    expect(runSetup).toHaveBeenCalledOnce();
  });

  it.each(['app-outdated', 'unsupported'] as const)(
    'raises no prompt in %s, a state setup does not repair',
    async (state) => {
      const runSetup = vi.fn<(componentPath: string) => Promise<WindowsSandboxSetupRun>>();
      const action = createWindowsSandboxSetUpAction(sandbox(), { readState: async () => reading(state), runSetup });

      await expect(action.setUp()).resolves.toMatchObject({ status: 'not-set-up', reason: 'not-offered' });
      expect(runSetup).not.toHaveBeenCalled();
    },
  );

  it.each(['not-provisioned', 'component-outdated', 'volume-not-granted', 'needs-repair'] as const)(
    'offers setup in %s',
    async (state) => {
      const runSetup = vi.fn(async (): Promise<WindowsSandboxSetupRun> => ({ status: 'completed' }));
      const states = [reading(state), reading('ready')];
      const action = createWindowsSandboxSetUpAction(sandbox(), {
        readState: async () => states.shift() ?? reading('ready'),
        runSetup,
      });

      await expect(action.setUp()).resolves.toStrictEqual({ status: 'set-up' });
      expect(runSetup).toHaveBeenCalledOnce();
    },
  );

  it('answers a cancelled prompt as not set up, and raises the next prompt only on the next click', async () => {
    const runSetup = vi.fn(
      async (): Promise<WindowsSandboxSetupRun> => ({
        status: 'cancelled',
        message: 'The operation was canceled by the user.',
      }),
    );
    const action = createWindowsSandboxSetUpAction(sandbox(), {
      readState: async () => reading('not-provisioned'),
      runSetup,
    });

    await expect(action.setUp()).resolves.toStrictEqual({
      status: 'not-set-up',
      reason: 'cancelled',
      message: 'The operation was canceled by the user.',
    });
    expect(runSetup).toHaveBeenCalledOnce();
    await action.setUp();
    expect(runSetup).toHaveBeenCalledTimes(2);
  });

  it('answers failed when setup completes but the sandbox does not read ready, or no component ships', async () => {
    const action = createWindowsSandboxSetUpAction(sandbox(), {
      readState: async () => reading('not-provisioned'),
      runSetup: async () => ({ status: 'completed' }),
    });
    await expect(action.setUp()).resolves.toMatchObject({ status: 'not-set-up', reason: 'failed' });

    rmSync(join(root, 'tau-sandbox-component.exe'));
    const runSetup = vi.fn<(componentPath: string) => Promise<WindowsSandboxSetupRun>>();
    const bare = createWindowsSandboxSetUpAction(sandbox(), {
      readState: async () => reading('not-provisioned'),
      runSetup,
    });
    await expect(bare.setUp()).resolves.toMatchObject({ status: 'not-set-up', reason: 'failed' });
    expect(runSetup).not.toHaveBeenCalled();
  });
});
