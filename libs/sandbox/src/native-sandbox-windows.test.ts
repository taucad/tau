/* eslint-disable @typescript-eslint/naming-convention -- environment variables keep their wire names. */
/**
 * Orchestration tests for the Windows native adapter: a stand-in helper speaks the launch protocol but contains
 * nothing, so these prove ordering, settlement and recovery. Containment is proven by the helper's own Windows
 * conformance rows and by the packaged Windows Build123d suite.
 */
import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  autoInheritWindowsFolder,
  configureWindowsNativeSandbox,
  ensureWindowsNativeSandbox,
  isWindowsSandboxedChild,
  nativeSandboxRefusal,
  recoverWindowsNativeJournals,
  readWindowsNativeSandboxState,
  spawnWindowsNative,
  windowsNativeLaunchVector,
  windowsSandboxRecordPrefix,
} from '#native-sandbox-windows.js';
import type { WindowsNativeSandboxOptions, WindowsSandboxState } from '#native-sandbox-windows.js';

const fixture = fileURLToPath(new URL('native-sandbox-windows.fixture.ts', import.meta.url));
const digest = 'ab'.repeat(32);

let root: string;
let journalDirectory: string;
let logPath: string;
let controlPath: string;
let records: Array<Record<string, unknown>>;

/* What the stand-in helper answers from now on: its `status --quick` output, and a refusal for every launch. */
const control = (value: Readonly<{ status?: unknown; refusal?: Record<string, unknown> }>): void => {
  writeFileSync(controlPath, JSON.stringify(value));
};

/*
 * The launcher's `status --quick` once a component serving it is installed (`windows-sandbox/README.md`): the install
 * record, `installed`, `currentPerson` with the person's own `account` and `accountSid`, `profilePresent`, and the
 * launcher's own `launcherProtocol`.
 */
const readyStatus = {
  version: 2,
  group: 'TauSandboxUsers',
  groupSid: 'S-1-5-21-1-2-3-1002',
  persons: [{ sid: 'S-1-5-21-1-2-3-1000', account: 'TauSandbox_0a1b2c3d', accountSid: 'S-1-5-21-1-2-3-1001' }],
  componentVersion: 1,
  protocol: 1,
  oldestSupportedLauncher: 1,
  installed: true,
  currentPerson: true,
  account: 'TauSandbox_0a1b2c3d',
  accountSid: 'S-1-5-21-1-2-3-1001',
  profilePresent: true,
  launcherProtocol: 1,
};

/* The launcher's `status --quick` before setup: no record, only its own protocol. */
const notInstalledStatus = { installed: false, launcherProtocol: 1 };

const helper =
  (scenario: string) =>
  (arguments_: readonly string[]): ChildProcessWithoutNullStreams =>
    spawn(process.execPath, [fixture, ...arguments_], {
      env: {
        ...process.env,
        TAU_FIXTURE_SCENARIO: scenario,
        TAU_FIXTURE_LOG: logPath,
        TAU_FIXTURE_CONTROL: controlPath,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

const options = (scenario = 'echo', extra: Partial<WindowsNativeSandboxOptions> = {}): WindowsNativeSandboxOptions => ({
  helperPath: join(root, 'tau-sandbox-launcher.exe'),
  journalDirectory,
  spawnHelper: helper(scenario),
  ...extra,
});

const events = (): Array<Record<string, unknown>> =>
  existsSync(logPath)
    ? readFileSync(logPath, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as Record<string, unknown>)
    : [];

/* Real folders: the adapter passes every path as its long, resolved one. */
const request = {
  get executablePath(): string {
    return join(root, 'closure', 'python', 'python.exe');
  },
  executableSha256: digest,
  arguments: ['-I', '-B', '-u', 'worker.py'],
  get readablePaths(): string[] {
    return [join(root, 'closure'), join(root, 'mirror')];
  },
  get writablePath(): string {
    return join(root, 'artifacts');
  },
  get workingDirectory(): string {
    return join(root, 'mirror');
  },
};

const settled = async (
  child: ChildProcessWithoutNullStreams,
): Promise<{
  readonly code?: number;
  readonly error?: Error;
  readonly stdout: string;
  readonly stderr: string;
}> => {
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    stdout += chunk;
  });
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    stderr += chunk;
  });
  return new Promise((resolve) => {
    child.once('error', (error) => {
      resolve({ error, stdout, stderr });
    });
    child.once('close', (code) => {
      resolve({ code: code ?? undefined, stdout, stderr });
    });
  });
};

const launched = async (scenario = 'echo'): Promise<ChildProcessWithoutNullStreams> => {
  configureWindowsNativeSandbox(options(scenario));
  return spawnWindowsNative(await windowsNativeLaunchVector(request), {
    cwd: request.workingDirectory,
    env: { SystemRoot: String.raw`C:\Windows`, TEMP: request.writablePath, EMPTY: undefined },
  });
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'tau-native-windows-'));
  journalDirectory = join(root, 'journals');
  logPath = join(root, 'helper.log');
  controlPath = join(root, 'control.json');
  records = [];
  /* The adapter's diagnostics records, kept here; anything else written to standard error goes through. */
  const write = process.stderr.write.bind(process.stderr) as (...arguments_: unknown[]) => boolean;
  vi.spyOn(process.stderr, 'write').mockImplementation((...arguments_: unknown[]) => {
    const text = String(arguments_[0]);
    if (text.startsWith(windowsSandboxRecordPrefix)) {
      records.push(JSON.parse(text.slice(windowsSandboxRecordPrefix.length)) as Record<string, unknown>);
      return true;
    }
    return write(...arguments_);
  });
  mkdirSync(join(root, 'closure', 'python'), { recursive: true });
  mkdirSync(join(root, 'mirror'));
  mkdirSync(join(root, 'artifacts'));
  writeFileSync(request.executablePath, '');
});

afterEach(() => {
  vi.restoreAllMocks();
  configureWindowsNativeSandbox(undefined);
  rmSync(root, { recursive: true, force: true });
});

describe('the Windows native sandbox adapter', () => {
  it('should hand the helper a spec with the resolved executable, its verified digest, the grants and no network, then relay the worker', async () => {
    const child = await launched();
    expect(isWindowsSandboxedChild(child)).toBe(true);
    child.stdin.write('hello ');
    child.stdin.end('worker\n');

    const result = await settled(child);

    expect(result).toEqual({ code: 0, stdout: 'hello worker\n', stderr: 'stdin closed\n' });
    const spec = events().find((event) => event['event'] === 'spec')!['spec'] as Record<string, unknown>;
    expect(spec).toEqual({
      version: 1,
      executable: realpathSync(request.executablePath),
      executableDigest: `sha256:${digest}`,
      arguments: request.arguments,
      workingDirectory: realpathSync(request.workingDirectory),
      environment: { SystemRoot: String.raw`C:\Windows`, TEMP: request.writablePath },
      stdio: { kind: 'pipes', input: true },
      filesystem: {
        readable: request.readablePaths.map((path) => realpathSync(path)),
        writable: [realpathSync(request.writablePath)],
        readOnly: [],
        denied: [],
      },
      journal: expect.stringMatching(/[\da-f-]{36}\.acl\.json$/u) as unknown,
    });
    // Input waits for `started`; the frames go spec, start, input…, close-input.
    const frames = events()
      .filter((event) => event['event'] === 'frame')
      .map((event) => event['type']);
    expect(frames[0]).toBe(0x01);
    expect(frames[1]).toBe(0x02);
    expect(frames.at(-1)).toBe(0x06);
    expect(readdirSync(journalDirectory)).toEqual([]);
  });

  it('should end the worker through the helper’s terminate, so the helper still restores', async () => {
    const child = await launched();
    child.stdout.once('data', () => {
      child.kill();
    });
    child.stdin.write('first\n');

    const result = await settled(child);

    expect(result.code).toBe(1);
    expect(events().some((event) => event['event'] === 'frame' && event['type'] === 0x05)).toBe(true);
    expect(readdirSync(journalDirectory)).toEqual([]);
  });

  it('should report a refusal before anything ran as an error and leave no receipt', async () => {
    const result = await settled(await launched('refuse'));

    expect(result.error?.message).toBe(
      'The Windows sandbox refused the native launch: the executable digest does not match',
    );
    expect(readdirSync(journalDirectory)).toEqual([]);
  });

  it('should restore the journal itself when the helper dies before reporting the worker’s exit', async () => {
    const result = await settled(await launched('crash'));

    expect(result.error?.message).toMatch(/^The Windows sandbox helper ended before the native worker did/u);
    expect(events().filter((event) => event['event'] === 'restore')).toEqual([
      { event: 'restore', flag: '--journal', journal: expect.stringMatching(/\.acl\.json$/u) as unknown },
    ]);
    expect(readdirSync(journalDirectory)).toEqual([]);
  });

  it('should end the launch through the helper on a frame it does not understand, and report why', async () => {
    const result = await settled(await launched('garbage'));

    expect(result.error?.message).toBe(
      'The Windows sandbox launch failed: The helper sent an unknown frame type 0x7f.',
    );
    expect(events().some((event) => event['event'] === 'frame' && event['type'] === 0x05)).toBe(true);
    expect(readdirSync(journalDirectory)).toEqual([]);
  });

  it('should restore through the helper when it reports that its cleanup failed', async () => {
    const child = await launched('cleanup-failed');
    const result = await settled(child);

    expect(result.error?.message).toBe(
      "The Windows sandbox could not confirm the native worker's cleanup: the job still has a process",
    );
    expect(events().some((event) => event['event'] === 'restore')).toBe(true);
    expect(readdirSync(journalDirectory)).toEqual([]);
  });
});

describe('ensureWindowsNativeSandbox', () => {
  it('should be unavailable until configured, and on a computer where setup has not run', async () => {
    await expect(ensureWindowsNativeSandbox()).rejects.toThrow('the Windows sandbox is not enabled in this Tau build');
    control({ status: notInstalledStatus });
    configureWindowsNativeSandbox(options());
    await expect(ensureWindowsNativeSandbox()).rejects.toThrow(
      'the Windows sandbox has not been set up on this computer',
    );
  });

  it('should read the state from status --quick on every attempt', async () => {
    control({ status: readyStatus });
    configureWindowsNativeSandbox(options());

    await ensureWindowsNativeSandbox();
    await ensureWindowsNativeSandbox();
    await ensureWindowsNativeSandbox();

    expect(events().filter((event) => event['event'] === 'status')).toEqual(
      Array.from({ length: 3 }, () => ({ event: 'status', flags: ['--quick'] })),
    );
    // One state record: the state did not change.
    expect(records).toEqual([
      {
        kind: 'state',
        state: 'ready',
        reason: 'the sandbox is set up',
        launcherProtocol: 1,
        componentVersion: 1,
        protocol: 1,
        oldestSupportedLauncher: 1,
        persons: 1,
      },
    ]);
  });

  it('should refuse a state setup cannot repair with that state', async () => {
    control({ status: { ...readyStatus, protocol: 4, oldestSupportedLauncher: 3 } });
    configureWindowsNativeSandbox(options());

    await expect(ensureWindowsNativeSandbox()).rejects.toThrow(/^this Tau is older .* update Tau \(app-outdated: /u);
  });

  it('should refuse a launch without a well-formed verified digest', async () => {
    configureWindowsNativeSandbox(options());
    await expect(windowsNativeLaunchVector({ ...request, executableSha256: 'ABC' })).rejects.toThrow(
      'a native launch on Windows needs its executable’s verified sha256 digest',
    );
  });
});

describe('the full status the Set up action reads', () => {
  it.each([
    ['needs-repair', { ...readyStatus, rulesPresent: false, firewallEnabled: true }, /firewall rules or filters/u],
    ['unsupported', { ...readyStatus, rulesPresent: true, firewallEnabled: false }, /Windows Firewall is off/u],
    ['unsupported', { ...readyStatus, rulesPresent: false, firewallEnabled: false }, /Windows Firewall is off/u],
    [
      'needs-repair',
      { ...readyStatus, accountPresent: false, rulesPresent: true, firewallEnabled: true },
      /recreated/u,
    ],
    ['ready', { ...readyStatus, accountPresent: true, rulesPresent: true, firewallEnabled: true }, /set up/u],
  ] as const)('should read %s from the account and the network fence (%#)', async (state, status, reason) => {
    control({ status });

    expect(await readWindowsNativeSandboxState(options(), { full: true })).toMatchObject({
      state,
      reason: expect.stringMatching(reason) as unknown,
    });
  });
});

/* Charter row D01: each state of D9 is reachable, is written to diagnostics, and clears on the next attempt once its
   cause is gone, without restarting the app (`configureWindowsNativeSandbox` is not called again). */
describe('D01: the typed Windows sandbox states', () => {
  const causes: ReadonlyArray<readonly [WindowsSandboxState, unknown, RegExp]> = [
    ['not-provisioned', notInstalledStatus, /has not been set up/u],
    ['not-provisioned', { installed: false }, /has not been set up/u],
    ['not-provisioned', { ...readyStatus, persons: [] }, /lists no person/u],
    /* A helper from before the launcher protocol set the sandbox up (charter W6): one setup converts it. */
    ['needs-repair', { installed: false, legacyInstall: true }, /migrate: the sandbox was set up by an earlier Tau/u],
    ['needs-repair', { ...readyStatus, legacyInstall: true }, /migrate: the sandbox was set up by an earlier Tau/u],
    /* Another person set the sandbox up (charter W5): this Windows user has no sandbox account of their own. */
    [
      'not-provisioned',
      { ...readyStatus, currentPerson: false, account: undefined, accountSid: undefined, profilePresent: false },
      /set up on this computer, but not for this Windows user/u,
    ],
    [
      'component-outdated',
      { ...readyStatus, launcherProtocol: 2 },
      /speaks protocol 2, newer than the installed component's 1/u,
    ],
    [
      'component-outdated',
      { ...readyStatus, componentVersion: undefined, protocol: undefined, oldestSupportedLauncher: undefined },
      /predates the launcher protocol/u,
    ],
    [
      'app-outdated',
      { ...readyStatus, protocol: 4, oldestSupportedLauncher: 3 },
      /older than the oldest the installed component serves \(3\)/u,
    ],
    ['volume-not-granted', { ...readyStatus, volumeRootsGranted: false }, /volume capability is not granted/u],
    ['needs-repair', { ...readyStatus, profilePresent: false }, /no profile/u],
    ['unsupported', 'fail', /status did not answer: exit 1; stderr: status: the install record is unreadable/u],
  ];

  it.each(causes)(
    'should reach %s, log it, and clear on the next attempt once the cause is gone (%#)',
    async (state, status, reason) => {
      control({ status });
      configureWindowsNativeSandbox(options());

      const refused = ensureWindowsNativeSandbox();
      await expect(refused).rejects.toThrow(`(${state}: `);
      await expect(refused).rejects.toThrow(reason);
      expect(await readWindowsNativeSandboxState(options())).toMatchObject({
        state,
        reason: expect.stringMatching(reason) as unknown,
      });

      control({ status: readyStatus });
      await expect(ensureWindowsNativeSandbox()).resolves.toBeDefined();

      expect(records.map((record) => [record['kind'], record['state'], record['previous']])).toEqual([
        ['state', state, undefined],
        ['refusal', state, undefined],
        ['state', 'ready', state],
      ]);
    },
  );

  it('should reach a state a launch refusal names, and clear it on the next attempt', async () => {
    control({
      status: readyStatus,
      refusal: {
        status: 'sandbox-unavailable',
        message: "the sandbox's volume capability is not granted on the volume roots (run setup again)",
      },
    });
    configureWindowsNativeSandbox(options());
    const refused = await settled(
      spawnWindowsNative(await windowsNativeLaunchVector(request), { cwd: request.workingDirectory, env: {} }),
    );
    expect(refused.error?.message).toMatch(/volume capability is not granted/u);

    control({ status: readyStatus });
    const child = spawnWindowsNative(await windowsNativeLaunchVector(request), {
      cwd: request.workingDirectory,
      env: {},
    });
    child.stdin.end();
    const relaunched = await settled(child);
    expect(relaunched.code).toBe(0);

    expect(records.map((record) => [record['kind'], record['state']])).toEqual([
      ['state', 'ready'],
      ['state', 'volume-not-granted'],
      ['refusal', 'volume-not-granted'],
      ['state', 'ready'],
    ]);
  });

  /* The launcher's own refusals for a protocol mismatch name the state by `requirement`, and are logged with it. */
  it.each([
    ['component-outdated', "Tau's sandbox component is older than this app and needs to be set up again"],
    ['app-outdated', "Tau's sandbox component no longer serves this version of the app; update Tau"],
  ] as const)('should log a launch refused %s by the launcher under that state', async (requirement, message) => {
    control({ status: readyStatus, refusal: { status: 'sandbox-unavailable', requirement, message } });
    configureWindowsNativeSandbox(options());

    const refused = await settled(
      spawnWindowsNative(await windowsNativeLaunchVector(request), { cwd: request.workingDirectory, env: {} }),
    );

    expect(refused.error?.message).toBe(`The Windows sandbox refused the native launch: ${message}`);
    expect(records.map((record) => [record['kind'], record['state']])).toEqual([
      ['state', 'ready'],
      ['state', requirement],
      ['refusal', requirement],
    ]);
  });

  /* D01a: a refused native launch reaches diagnostics, with the component version and protocol range it ran
     against; the desktop's kernelUtilityDiagnostics reads this line out of the utility's standard error. */
  it('D01a: should write a refused native launch to diagnostics with the component version and protocol range', async () => {
    control({
      status: readyStatus,
      refusal: {
        status: 'sandbox-unavailable',
        message: 'the sandbox runner needs repair (run setup again)',
        diagnostic: 'the installed runner differs from this helper',
      },
    });
    configureWindowsNativeSandbox(options());

    const refused = await settled(
      spawnWindowsNative(await windowsNativeLaunchVector(request), { cwd: request.workingDirectory, env: {} }),
    );

    expect(refused.error?.message).toBe(
      'The Windows sandbox refused the native launch: the sandbox runner needs repair (run setup again) (the installed runner differs from this helper)',
    );
    expect(records).toContainEqual({
      kind: 'refusal',
      refusal:
        'the helper refused the native launch: the sandbox runner needs repair (run setup again) (the installed runner differs from this helper)',
      state: 'needs-repair',
      reason: 'the sandbox runner needs repair (run setup again) (the installed runner differs from this helper)',
      launcherProtocol: 1,
      componentVersion: 1,
      protocol: 1,
      oldestSupportedLauncher: 1,
      persons: 1,
    });
  });

  /* D01b: a refusal is never remembered. A kernel utility (no setup) was refused; the cause is repaired outside the
     app; the next attempt in the same process succeeds. Before W4, `repairRequired` stuck until the utility restarted. */
  it('D01b: should launch on the next attempt once the cause is repaired outside the app', async () => {
    control({
      status: readyStatus,
      refusal: { status: 'sandbox-unavailable', message: 'the sandbox runner needs repair (run setup again)' },
    });
    configureWindowsNativeSandbox(options());
    const refused = await settled(
      spawnWindowsNative(await windowsNativeLaunchVector(request), { cwd: request.workingDirectory, env: {} }),
    );
    expect(refused.error?.message).toMatch(/needs repair/u);

    control({ status: readyStatus });
    const child = spawnWindowsNative(await windowsNativeLaunchVector(request), {
      cwd: request.workingDirectory,
      env: {},
    });
    child.stdin.end('after repair\n');

    expect(await settled(child)).toEqual({ code: 0, stdout: 'after repair\n', stderr: 'stdin closed\n' });
  });
});

describe('nativeSandboxRefusal', () => {
  it('should refuse a Windows host until it configures the helper, and never another OS', () => {
    expect(nativeSandboxRefusal({ os: 'win32' }, '@taucad/build123d')).toBe(
      'Native kernels do not run on Windows in this Tau: it has no Windows sandbox, and no native worker runs unsandboxed. Use macOS or Linux (glibc) for @taucad/build123d.',
    );
    expect(nativeSandboxRefusal({ os: 'linux' }, '@taucad/build123d')).toBeUndefined();
    configureWindowsNativeSandbox(options());
    expect(nativeSandboxRefusal({ os: 'win32' }, '@taucad/build123d')).toBeUndefined();
  });
});

describe('recoverWindowsNativeJournals', () => {
  it('should restore what a dead launch left and leave a live launch alone', async () => {
    const dead = '11111111-1111-4111-8111-111111111111';
    const live = '22222222-2222-4222-8222-222222222222';
    configureWindowsNativeSandbox(undefined);
    const sandbox = options('echo', { processAlive: (pid) => pid === 4242 });
    await recoverWindowsNativeJournals(sandbox);
    writeFileSync(
      join(journalDirectory, `${dead}.native.json`),
      JSON.stringify({ version: 1, executionId: dead, owner: { pid: 4141 }, launcherPid: 4143, runnerPid: 4144 }),
    );
    writeFileSync(join(journalDirectory, `${dead}.acl.json`), '{}');
    writeFileSync(
      join(journalDirectory, `${live}.native.json`),
      JSON.stringify({ version: 1, executionId: live, owner: { pid: 4242 } }),
    );
    writeFileSync(join(journalDirectory, `${live}.acl.json`), '{}');

    await recoverWindowsNativeJournals(sandbox);

    expect(readdirSync(journalDirectory).toSorted()).toEqual([`${live}.acl.json`, `${live}.native.json`]);
    expect(events()).toEqual([
      { event: 'restore', flag: '--journal', journal: expect.stringContaining(`${dead}.acl.json`) as unknown },
    ]);
  });
});

describe('autoInheritWindowsFolder', () => {
  /* A stand-in helper: Node printing what `auto-inherit` would, or failing as it would. */
  const answering =
    (script: string) =>
    (arguments_: readonly string[]): ChildProcessWithoutNullStreams =>
      spawn(process.execPath, ['-e', script, '--', ...arguments_], {
        env: { ...process.env, FOLDER: String.raw`C:\store` },
        stdio: ['pipe', 'pipe', 'pipe'],
      });

  it('should run auto-inherit on the folder and answer the DACL it reads back', async () => {
    const script =
      'const a = process.argv.slice(1); if (JSON.stringify(a) !== JSON.stringify(["auto-inherit", "--path", process.env.FOLDER])) process.exit(3); console.log(JSON.stringify({ autoInherited: true, dacl: "D:AI(A;OICIID;FA;;;SY)" }));';

    await expect(autoInheritWindowsFolder('helper.exe', String.raw`C:\store`, answering(script))).resolves.toBe(
      'D:AI(A;OICIID;FA;;;SY)',
    );
  });

  it("should reject with the helper's own reason when it refuses", async () => {
    const script =
      'console.error("tau-windows-sandbox auto-inherit: the folder is a link or junction"); process.exit(1);';

    await expect(autoInheritWindowsFolder('helper.exe', String.raw`C:\store`, answering(script))).rejects.toThrow(
      /could not make C:\\store auto-inherited: .*is a link or junction/u,
    );
  });

  it("should reject an answer that is not the helper's", async () => {
    await expect(
      autoInheritWindowsFolder('helper.exe', String.raw`C:\store`, answering('console.log("not json")')),
    ).rejects.toThrow(/could not make/u);
  });
});
