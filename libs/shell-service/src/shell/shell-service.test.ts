/* eslint-disable @typescript-eslint/naming-convention -- environment variables keep their platform names. */
/**
 * The shell service's admission, approval, bounds and outcomes, driven through the deterministic fake provider
 * (testing contract, layering rule 2). Nothing here proves containment: the conformance rows run the real provider.
 */
import { interruptIdSchema, storedRunIdSchema, toolCallIdSchema } from '@taucad/agent-host/wire';
import { writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { HostToolApproval, HostToolApprovalRecord, InterruptResolution } from '@taucad/agent-host';
import { createFakeShellProvider } from '@taucad/sandbox/shell';
import type { FakeShellScript, ShellExecutable, ShellExit, ShellLaunch } from '@taucad/sandbox/shell';

import { isShellError, shellLimits } from '#shell/shell-contract.js';
import { createShellGitView } from '#shell/shell-git-view.js';
import type { PermissionMode, ShellApprovalPayload, ShellInput, ShellOutput } from '#shell/shell-contract.js';
import { createPowerShellModuleCacheSchedule } from '#shell/shell-module-cache.js';
import type { PowerShellModuleCache } from '#shell/shell-module-cache.js';
import {
  buildPowerShellModuleCache,
  createShellService,
  powerShellModuleCacheSchedule,
  probeHostShell,
  shellApprovalKey,
} from '#shell/shell-service.js';
import type { ShellCheckout, ShellServiceOptions } from '#shell/shell-service.js';

/* The real git view, wrapped so one case can make writing it fail. */
vi.mock(import('#shell/shell-git-view.js'), async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, createShellGitView: vi.fn(actual.createShellGitView) };
});

const executable: ShellExecutable = { kind: 'bash', path: '/bin/bash', realPath: '/bin/bash', digest: 'sha256:00' };
const identity = {
  platform: 'linux',
  kind: 'bash',
  shellVersion: '5.2.21(1)-release',
  shellDigest: 'sha256:00',
  provider: 'fake',
} as const;

let base = '';
let home = '';
let project = '';
let other = '';
let appData = '';
let outside = '';
let sessions = '';

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'tau-shell-service-')));
  home = join(base, 'home');
  project = join(base, 'projects', 'bracket');
  other = join(base, 'projects', 'other');
  appData = join(base, 'app-data');
  outside = join(base, 'supplier');
  sessions = join(base, 'sessions');
  for (const directory of [
    join(home, '.ssh'),
    join(project, 'models'),
    join(project, '.git'),
    join(project, '.tau', 'chats'),
    join(project, '.tau', 'parameters'),
    join(project, 'vendor', 'lib', '.git'),
    join(other, '.tau'),
    appData,
    join(outside, '.git'),
    sessions,
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- fixture setup.
    await mkdir(directory, { recursive: true });
  }
  await writeFile(join(project, 'main.ts'), 'export {}');
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

const resolved = (outcome: InterruptResolution['outcome'], interruptId = 'interrupt-1'): InterruptResolution => ({
  interruptId: interruptIdSchema.parse(interruptId),
  outcome,
});

type Harness = Readonly<{
  service: ReturnType<typeof createShellService>;
  provider: ReturnType<typeof createFakeShellProvider>;
  checkouts: Map<string, ShellCheckout>;
}>;

const harness = (
  script: (launch: ShellLaunch) => FakeShellScript = () => ({
    status: 'started',
    stdout: 'ok\n',
    exit: { exitCode: 0 },
  }),
  overrides: Partial<ShellServiceOptions> = {},
): Harness => {
  const provider = createFakeShellProvider(script);
  const checkouts = new Map<string, ShellCheckout>([['run-1', { cwd: project, admission: 'admission-1' }]]);
  const service = createShellService({
    provider,
    executable,
    identity,
    checkouts,
    appDataRoots: [appData],
    projectRoots: () => [project, other],
    platform: 'linux',
    home,
    environment: {
      PATH: '/home/me/.local/bin:/usr/bin',
      LANG: 'en_US.UTF-8',
      USER: 'me',
      ANTHROPIC_API_KEY: 'secret',
      SSH_AUTH_SOCK: '/run/user/1000/ssh',
      TAU_AUTH_TOKEN: 'secret',
    },
    sessionDirectory: sessions,
    ...overrides,
  });
  return { service, provider, checkouts };
};

const call = (
  input: ShellInput,
  extra: Readonly<{ approve?: HostToolApproval; signal?: AbortSignal; runId?: string }> = {},
) => ({
  toolCallId: toolCallIdSchema.parse('call-1'),
  runId: storedRunIdSchema.parse(extra.runId ?? 'run-1'),
  signal: extra.signal ?? new AbortController().signal,
  approve: extra.approve,
  input,
});

/** An approval port that answers each ask with `outcome` and records the order of every step. */
const approval = (
  steps: string[],
  answers: Readonly<{ recalled?: HostToolApprovalRecord; asked?: InterruptResolution['outcome'] }>,
): HostToolApproval =>
  Object.assign(
    vi.fn(async () => {
      steps.push('ask');
      return resolved(answers.asked ?? 'approved');
    }),
    {
      recall: vi.fn(async () => {
        steps.push('recall');
        return answers.recalled;
      }),
    },
  );

describe('admission (A03, F5)', () => {
  it('refuses a run with no admitted checkout and never falls back to another root', async () => {
    const { service, provider } = harness();
    await expect(service.run(call({ command: 'pwd' }, { runId: 'run-unknown' }))).resolves.toMatchObject({
      status: 'not-started',
      code: 'checkout-unavailable',
    });
    expect(provider.launches).toEqual([]);
  });

  it.each([
    ['../x'],
    ['/etc'],
    ['models/../..'],
    ['./models'],
    [String.raw`a\b`],
    ['missing'],
    ['.git'],
    ['.tau/chats'],
  ])('refuses the working directory %s', async (cwd) => {
    const { service, provider } = harness();
    await expect(service.run(call({ command: 'pwd', cwd }))).resolves.toMatchObject({
      status: 'not-started',
      code: 'invalid-cwd',
    });
    expect(provider.launches).toEqual([]);
  });

  it('refuses a working directory that is a link out of the checkout', async () => {
    await symlink(outside, join(project, 'escape'));
    const { service } = harness();
    await expect(service.run(call({ command: 'pwd', cwd: 'escape' }))).resolves.toMatchObject({
      code: 'invalid-cwd',
    });
  });

  it('refuses a checkout replaced between approval and launch (root-changed)', async () => {
    const { service, provider, checkouts } = harness();
    const approve = Object.assign(
      async () => {
        checkouts.set('run-1', { cwd: project, admission: 'admission-2' });
        return resolved('approved');
      },
      { recall: async () => undefined },
    );
    await expect(
      service.run(call({ command: 'ls', access: { reason: 'Read the supplier', read: [outside] } }, { approve })),
    ).resolves.toMatchObject({ status: 'not-started', code: 'root-changed' });
    expect(provider.launches).toEqual([]);
  });
});

describe('the launch Tau compiles (D4, D20, D26, A05)', () => {
  it('should open the whole checkout and keep records read-only and control rows denied', async () => {
    await writeFile(join(project, '.tau', 'AGENTS.md'), 'instructions');
    const { service, provider } = harness();
    await service.run(call({ command: 'true' }));
    const { filesystem } = provider.launches[0]!;
    expect(filesystem).not.toHaveProperty('masked');
    expect(filesystem.writable).toContain(project);
    expect(filesystem.writable).not.toContain(join(project, '.tau'));
    expect(filesystem.readOnly).toContain(join(project, '.tau', 'chats'));
    expect(filesystem.denied).toEqual(
      expect.arrayContaining([join(project, '.tau', 'binding.json'), join(project, '.tau', 'project.json')]),
    );
    expect([...(filesystem.readOnly ?? []), ...filesystem.denied]).not.toContain(join(project, '.tau', 'AGENTS.md'));
  });

  it("should hand the provider the same agent launch, byte for byte, whether or not the provider's store guard starts", async () => {
    /* Everything but the per-launch ids, the abort signal and the per-launch session folders' names. */
    const launchOf = async (storeGuard: boolean): Promise<string> => {
      const { service, provider } = harness();
      Object.assign(provider, { storeGuard: vi.fn(async () => storeGuard) });
      await service.run(call({ command: 'git status' }));
      const { executionId, commandId, signal: _signal, ...launch } = provider.launches[0]!;
      const sessionNames = new Set(
        JSON.stringify(launch).match(new RegExp(`${sessions.replaceAll('/', String.raw`\/`)}/[^/"]+`, 'gu')) ?? [],
      );
      let text = JSON.stringify(launch).replaceAll(executionId, '<execution>').replaceAll(commandId, '<command>');
      for (const [index, name] of [...sessionNames].entries()) {
        text = text.replaceAll(name, `<session ${String(index)}>`);
      }
      return text;
    };
    const guarded = await launchOf(true);
    expect(guarded).not.toContain('guardedStores');
    expect(guarded).toContain('<session 0>');
    expect(guarded).toBe(await launchOf(false));
  });

  it('should run without git when the host cannot write the git view', async () => {
    vi.mocked(createShellGitView).mockRejectedValueOnce(
      Object.assign(new Error('no space left on device'), { code: 'ENOSPC' }),
    );
    const { service, provider } = harness();
    const output = await service.run(call({ command: 'true' }));

    expect(createShellGitView).toHaveBeenCalledWith(project, expect.any(String), expect.any(String));
    expect(output).toMatchObject({ status: 'completed', exitCode: 0 });
    expect(provider.launches[0]!.environment).not.toHaveProperty('GIT_DIR');
  });

  it('should protect the records of an existing reserved case alias', async () => {
    const alias = join(project, '.TAU');
    await mkdir(join(alias, 'chats'), { recursive: true });
    await mkdir(join(alias, 'future'), { recursive: true });
    const { service, provider } = harness();
    await service.run(call({ command: 'true' }));
    const { filesystem } = provider.launches[0]!;
    expect(filesystem.readOnly).toContain(join(await realpath(alias), 'chats'));
    expect([...(filesystem.readOnly ?? []), ...filesystem.denied]).not.toContain(join(await realpath(alias), 'future'));
  });

  it('runs one fresh contained process in the checkout with closed stdin and an allowlisted environment', async () => {
    const { service, provider } = harness();
    const output = await service.run(call({ command: 'printf \'%s\' "$HOME"', cwd: 'models' }));

    expect(output).toMatchObject({ status: 'completed', exitCode: 0, stdout: { text: 'ok\n', bytes: 3 } });
    expect(isShellError(output)).toBe(false);
    const [launch] = provider.launches;
    expect(launch).toMatchObject({
      executablePath: '/bin/bash',
      arguments: ['--noprofile', '--norc', '-c', 'printf \'%s\' "$HOME"'],
      workingDirectory: join(project, 'models'),
      stdio: { kind: 'pipes' },
      network: { domains: [] },
    });
    expect(launch!.filesystem.writable).toContain(project);
    expect(launch!.filesystem.denied).toEqual(
      expect.arrayContaining([
        join(project, '.git'),
        join(project, '.tau', 'project.json'),
        join(project, 'vendor', 'lib', '.git'),
        other,
        join(other, '.tau'),
        appData,
      ]),
    );
    expect(launch!.filesystem.readOnly).toEqual(
      expect.arrayContaining([
        join(project, '.tau', 'chats'),
        join(project, '.tau', 'offloaded-tool-results'),
        join(project, 'exports'),
      ]),
    );
    expect(launch!.filesystem.denied).not.toContain(join(project, '.tau', 'chats'));
    expect(launch!.filesystem.denied).not.toContain(join(project, '.tau', 'parameters'));
    expect(launch!.filesystem.readOnly).not.toContain(join(project, '.tau', 'parameters'));
    expect(Object.keys(launch!.environment).toSorted()).toEqual([
      'HOME',
      'LANG',
      'PATH',
      'SHELL',
      'TERM',
      'TMPDIR',
      'USER',
    ]);
    expect(launch!.environment['PATH']).toBe('/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin');
    expect(launch!.environment['HOME']!.startsWith(sessions)).toBe(true);
    expect(launch!.filesystem.writable).toContain(launch!.environment['HOME']);
  });

  it('removes the private HOME and temporary roots once the call settles', async () => {
    const { service, provider } = harness();
    await service.run(call({ command: 'true' }));
    const homeRoot = provider.launches[0]!.environment['HOME']!;
    await expect(stat(join(homeRoot, '..'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('reports a nonzero exit as a completed error, never a success', async () => {
    const { service } = harness(() => ({ status: 'started', stderr: 'nope\n', exit: { exitCode: 3 } }));
    const output = await service.run(call({ command: 'false' }));
    expect(output).toMatchObject({ status: 'completed', exitCode: 3, stderr: { text: 'nope\n' } });
    expect(isShellError(output)).toBe(true);
  });

  it('reports a signal Tau did not send as signalled', async () => {
    const { service } = harness(() => ({ status: 'started', exit: { signal: 'SIGSEGV' } }));
    await expect(service.run(call({ command: 'crash' }))).resolves.toMatchObject({
      status: 'signalled',
      signal: 'SIGSEGV',
    });
  });

  it('stops a command at its timeout and says so', async () => {
    const { service } = harness(() => ({ status: 'started', stdout: 'tick\n' }));
    // oxlint-disable-next-line tau-lint/no-time-unit-suffix -- the Bash tool's model-facing wire field (API index).
    const output = await service.run(call({ command: 'sleep 300', timeoutMs: shellLimits.minTimeout }));
    // oxlint-disable-next-line tau-lint/no-time-unit-suffix -- the same wire field, echoed in the output.
    expect(output).toMatchObject({ status: 'timed-out', timeoutMs: 1000, stdout: { text: 'tick\n' } });
  });

  it('stops a command when the call is cancelled', async () => {
    const { service } = harness(() => ({ status: 'started' }));
    const controller = new AbortController();
    const running = service.run(call({ command: 'sleep 300' }, { signal: controller.signal }));
    setTimeout(() => {
      controller.abort();
    }, 20);
    await expect(running).resolves.toMatchObject({ status: 'cancelled' });
  });

  it('reports a cancellation that lands inside the launch as cancelled, not as a refusal', async () => {
    const controller = new AbortController();
    const { service } = harness(() => {
      /* The caller aborts while the provider is staging: the sandbox never came up, so the provider refuses. The
       * caller's cancellation outranks that refusal, because from the caller's side the command was cancelled. */
      controller.abort();
      return { status: 'sandbox-unavailable', message: 'the start barrier closed' };
    });
    await expect(service.run(call({ command: 'sleep 300' }, { signal: controller.signal }))).resolves.toMatchObject({
      status: 'cancelled',
    });
  });

  it('maps a provider refusal to shell-unavailable and a thrown launch to launch-failed', async () => {
    const refused = harness(() => ({ status: 'sandbox-unavailable', message: 'socat is missing' }));
    await expect(refused.service.run(call({ command: 'ls' }))).resolves.toMatchObject({
      status: 'not-started',
      code: 'shell-unavailable',
      message: expect.stringContaining('socat is missing') as unknown as string,
    });
    const thrown = harness(() => {
      throw new Error('spawn EACCES');
    });
    await expect(thrown.service.run(call({ command: 'ls' }))).resolves.toMatchObject({
      status: 'not-started',
      code: 'launch-failed',
    });
  });

  it('runs a command once more, from a fresh launch, after a sandbox setup failure that ran nothing', async () => {
    let attempts = 0;
    const { service, provider } = harness(() => {
      attempts += 1;
      return attempts === 1
        ? { status: 'sandbox-unavailable', message: "bwrap: Can't find source path", retryable: true }
        : { status: 'started', stdout: 'ok\n', exit: { exitCode: 0 } };
    });

    await expect(service.run(call({ command: 'ls' }))).resolves.toMatchObject({
      status: 'completed',
      exitCode: 0,
      stdout: { text: 'ok\n' },
    });
    const [first, second] = provider.launches;
    expect(provider.launches).toHaveLength(2);
    expect(second!.executionId).not.toBe(first!.executionId);
    // The refused attempt was recovered and released before the retry was prepared.
    expect(provider.released).toEqual([first!.executionId, second!.executionId]);
  });

  it('retries a sandbox setup failure at most once, and never one that was not proven harmless', async () => {
    const twice = harness(() => ({
      status: 'sandbox-unavailable',
      message: 'the sandbox could not be set up, so nothing ran.',
      diagnostic: "bwrap: Can't find source path /srv/project/thumbnail.webp",
      retryable: true,
    }));
    const refused = await twice.service.run(call({ command: 'ls' }));
    expect(refused).toMatchObject({
      status: 'not-started',
      code: 'shell-unavailable',
      message: expect.stringContaining('could not be set up') as unknown as string,
    });
    /* The sandbox's own output names paths: it reaches the host log, never the person or the model. */
    expect(JSON.stringify(refused)).not.toContain('thumbnail.webp');
    expect(twice.provider.launches).toHaveLength(2);

    const plain = harness(() => ({ status: 'sandbox-unavailable', message: 'socat is missing' }));
    await expect(plain.service.run(call({ command: 'ls' }))).resolves.toMatchObject({ status: 'not-started' });
    expect(plain.provider.launches).toHaveLength(1);

    const exited = harness(() => ({
      status: 'started',
      stderr: "bwrap: Can't find source path\n",
      exit: { exitCode: 1 },
    }));
    await expect(exited.service.run(call({ command: 'ls' }))).resolves.toMatchObject({
      status: 'completed',
      exitCode: 1,
    });
    expect(exited.provider.launches).toHaveLength(1);
  });

  it('never retries a sandbox setup failure once the call is cancelled', async () => {
    const controller = new AbortController();
    const { service, provider } = harness(() => {
      controller.abort();
      return { status: 'sandbox-unavailable', message: 'bwrap: setup failed', retryable: true };
    });
    await expect(service.run(call({ command: 'ls' }, { signal: controller.signal }))).resolves.toMatchObject({
      status: 'cancelled',
    });
    expect(provider.launches).toHaveLength(1);
  });

  it('keeps output bounded and saves the full log in the records row only once it is written (A08)', async () => {
    const big = `${'a'.repeat(100_000)}END`;
    const { service } = harness(() => ({ status: 'started', stdout: big, stderr: 'warn\n', exit: { exitCode: 0 } }));
    const output = await service.run(call({ command: 'yes' }));
    if (output.status !== 'completed') {
      throw new Error(`expected completed, got ${output.status}`);
    }
    expect(output.stdout).toMatchObject({ bytes: 100_003, truncated: true });
    expect(output.stdout.text.endsWith('END')).toBe(true);
    expect(output.stderr).toMatchObject({ text: 'warn\n', truncated: false });
    expect(Buffer.byteLength(output.stdout.text) + Buffer.byteLength(output.stderr.text)).toBe(
      shellLimits.inlineOutputBytes,
    );
    expect(output.log).toMatchObject({ status: 'saved', bytes: 100_008, discardedBytes: 0 });
    const path = output.log?.status === 'saved' ? output.log.path : '';
    expect(path.startsWith('.tau/offloaded-tool-results/shell/')).toBe(true);
    const saved = await readFile(join(project, ...path.split('/')), 'utf8');
    expect(saved).toBe(`${big}warn\n`);
  });

  it('runs at most the admission limit at once; a queued call that is cancelled never launches', async () => {
    const { service, provider } = harness(() => ({ status: 'started' }), { maxExecutions: 2 });
    const controllers = Array.from({ length: 4 }, () => new AbortController());
    const runs = controllers.map(async (controller, index) =>
      service.run({
        ...call({ command: 'sleep 300' }, { signal: controller.signal }),
        toolCallId: toolCallIdSchema.parse(`call-${String(index)}`),
      }),
    );
    await vi.waitFor(() => {
      expect(provider.launches).toHaveLength(2);
    });
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 20);
    });
    expect(provider.launches).toHaveLength(2);
    for (const controller of controllers.toReversed()) {
      controller.abort();
    }
    const outputs = await Promise.all(runs);
    expect(outputs.map((output) => output.status)).toEqual(['cancelled', 'cancelled', 'cancelled', 'cancelled']);
    expect(provider.launches).toHaveLength(2);
  });
  it('a call whose signal aborted before it reached a full admission limit leaves at once and is never staged (E09)', async () => {
    const { service, provider } = harness(() => ({ status: 'started' }), { maxExecutions: 1 });
    const prepare = provider.prepare.bind(provider);
    let prepared = 0;
    vi.spyOn(provider, 'prepare').mockImplementation(async (request) => {
      prepared += 1;
      return prepare(request);
    });
    const holding = new AbortController();
    const holder = service.run({
      ...call({ command: 'sleep 300' }, { signal: holding.signal }),
      toolCallId: toolCallIdSchema.parse('call-holder'),
    });
    await vi.waitFor(() => {
      expect(provider.launches).toHaveLength(1);
    });
    const late = new AbortController();
    late.abort();
    const queued = service.run({
      ...call({ command: 'echo queued' }, { signal: late.signal }),
      toolCallId: toolCallIdSchema.parse('call-late'),
    });
    /* It settles while the holder still has the slot: it never waits for a slot it would refuse to use. */
    const settled = await Promise.race([
      queued,
      new Promise<'still waiting'>((resolve) => {
        setTimeout(() => {
          resolve('still waiting');
        }, 1000);
      }),
    ]);
    expect(settled).toMatchObject({ status: 'cancelled' });
    holding.abort();
    await expect(holder).resolves.toMatchObject({ status: 'cancelled' });
    expect(prepared).toBe(1);
    expect(provider.launches).toHaveLength(1);
  });
  it('a call already withdrawn when a slot is free is never staged (E09)', async () => {
    const { service, provider } = harness(() => ({ status: 'started' }), { maxExecutions: 1 });
    const prepare = vi.spyOn(provider, 'prepare');
    const withdrawn = new AbortController();
    withdrawn.abort();
    await expect(service.run(call({ command: 'echo late' }, { signal: withdrawn.signal }))).resolves.toMatchObject({
      status: 'cancelled',
    });
    expect(prepare).not.toHaveBeenCalled();
    expect(provider.launches).toHaveLength(0);
  });

  it('a call withdrawn while its custody is recorded is never launched, and its hold is released (E09)', async () => {
    const { service, provider, checkouts } = harness(() => ({ status: 'started' }));
    const controller = new AbortController();
    const log: string[] = [];
    checkouts.set('run-1', {
      cwd: project,
      admission: 'admission-1',
      executions: {
        hold: async (executionId) => {
          log.push(`hold:${executionId}`);
          controller.abort();
          return { status: 'applied' };
        },
        release: async (executionId) => {
          log.push(`release:${executionId}`);
          return { status: 'applied' };
        },
      },
    });
    const launch = vi.spyOn(provider, 'launch');
    await expect(service.run(call({ command: 'echo late' }, { signal: controller.signal }))).resolves.toMatchObject({
      status: 'cancelled',
    });
    expect(launch).not.toHaveBeenCalled();
    expect(provider.launches).toHaveLength(0);
    expect(log.map((entry) => entry.split(':')[0])).toEqual(['hold', 'release']);
  });
});

describe('access requests (D5, D20, A26)', () => {
  it.each([
    ['a credential store', () => join(home, '.ssh')],
    ['the whole home folder', () => home],
    ['a system root', () => '/'],
    ["another project's .tau", () => join(other, '.tau')],
    ["Tau's app data", () => appData],
    ['a version-control directory', () => join(outside, '.git')],
    ["the checkout's own control data", () => join(project, '.git')],
    ['a folder that does not exist', () => join(base, 'missing')],
    ['a relative folder', () => 'supplier'],
  ])('refuses %s as access-unsupported before asking or launching', async (_label, folder) => {
    const steps: string[] = [];
    const { service, provider } = harness();
    const output = await service.run(
      call(
        { command: 'cat x', access: { reason: 'Read it', read: [folder()] } },
        { approve: approval(steps, { asked: 'approved' }) },
      ),
    );
    expect(output).toMatchObject({ status: 'not-started', code: 'access-unsupported' });
    expect(steps).toEqual([]);
    expect(provider.launches).toEqual([]);
  });

  it.each([['*.npmjs.org'], ['localhost'], ['127.0.0.1'], ['printer.local'], ['metadata.google.internal']])(
    'refuses the host name %s',
    async (domain) => {
      const { service } = harness();
      await expect(
        service.run(call({ command: 'curl x', access: { reason: 'Fetch it', domains: [domain] } })),
      ).resolves.toMatchObject({ code: 'access-unsupported' });
    },
  );

  it('grants an approved exact folder and host name, and denies version control inside a writable grant', async () => {
    const steps: string[] = [];
    const { service, provider } = harness();
    const output = await service.run(
      call(
        {
          command: 'npm install',
          access: { reason: 'Install packages', write: [outside], domains: ['Registry.NPMjs.org'] },
        },
        { approve: approval(steps, { asked: 'approved' }) },
      ),
    );
    expect(output).toMatchObject({ status: 'completed', approval: { approvedBy: 'person', mode: 'ask' } });
    const [launch] = provider.launches;
    expect(launch!.filesystem.writable).toContain(outside);
    expect(launch!.filesystem.denied).toContain(join(outside, '.git'));
    expect(launch!.network.domains).toEqual(['registry.npmjs.org']);
  });

  it('carves an exact grant out of another project and keeps that project denied around it', async () => {
    await mkdir(join(other, 'parts'), { recursive: true });
    await mkdir(join(other, 'secret'), { recursive: true });
    const { service, provider } = harness(undefined, { permissionModeOf: async () => 'bypass' });
    await service.run(call({ command: 'ls', access: { reason: 'Read parts', read: [join(other, 'parts')] } }));
    const [launch] = provider.launches;
    expect(launch!.filesystem.readable).toContain(join(other, 'parts'));
    expect(launch!.filesystem.denied).not.toContain(other);
    expect(launch!.filesystem.denied).toEqual(expect.arrayContaining([join(other, 'secret'), join(other, '.tau')]));
  });
});

describe('approval lifecycle (D19, D23, D25, A12, A25)', () => {
  const widening: ShellInput = {
    command: 'npm install',
    access: { reason: 'It is safe', domains: ['registry.npmjs.org'] },
  };

  it('recalls a waiting answer before it reads the mode, in both modes', async () => {
    for (const mode of ['ask', 'bypass'] as const) {
      const steps: string[] = [];
      const permissionModeOf = vi.fn(async (): Promise<PermissionMode> => {
        steps.push('mode');
        return mode;
      });
      const { service } = harness(undefined, { permissionModeOf });
      // oxlint-disable-next-line no-await-in-loop -- one mode at a time.
      const output = await service.run(
        call(widening, {
          approve: approval(steps, { recalled: { payload: {}, resolution: resolved('approved') } }),
        }),
      );
      expect(steps).toEqual(['recall', 'mode']);
      expect(output).toMatchObject({ status: 'completed', approval: { approvedBy: 'person', mode } });
    }
  });

  it('grants without asking under Bypass and records it, still exact and contained', async () => {
    const steps: string[] = [];
    const { service, provider } = harness(undefined, { permissionModeOf: async () => 'bypass' });
    const output = await service.run(call(widening, { approve: approval(steps, {}) }));
    expect(steps).toEqual(['recall']);
    expect(output).toMatchObject({ approval: { approvedBy: 'bypass', mode: 'bypass' } });
    expect(provider.launches[0]!.network.domains).toEqual(['registry.npmjs.org']);
  });

  it('asks under Ask, and a host without a mode reader reads Ask', async () => {
    const steps: string[] = [];
    const approve = approval(steps, { asked: 'approved' });
    const { service } = harness();
    await service.run(call(widening, { approve }));
    expect(steps).toEqual(['recall', 'ask']);
    const [request] = vi.mocked(approve).mock.calls[0]!;
    expect(request.key).toMatch(/^shell:[0-9a-f]{64}$/u);
    expect(request.prompt).toContain('Run Bash in the project folder:\nnpm install');
    expect(request.prompt).toContain('Network: registry.npmjs.org');
    expect(request.prompt).toContain('The agent says: It is safe');
    expect(request.payload).toMatchObject({
      kind: 'shell',
      shell: 'bash',
      command: 'npm install',
      checkout: { runId: 'run-1', admission: 'admission-1' },
      access: { domains: ['registry.npmjs.org'], read: [], write: [] },
      lifetime: 'invocation',
    });
  });

  it('runs nothing when the person denies or cancels, or when no one can be asked', async () => {
    for (const [answer, expected] of [
      ['denied', { status: 'not-started', code: 'access-denied' }],
      ['cancelled', { status: 'cancelled' }],
    ] as const) {
      const { service, provider } = harness();
      // oxlint-disable-next-line no-await-in-loop -- one answer at a time.
      await expect(service.run(call(widening, { approve: approval([], { asked: answer }) }))).resolves.toMatchObject(
        expected,
      );
      expect(provider.launches).toEqual([]);
    }
    const { service, provider } = harness();
    await expect(service.run(call(widening))).resolves.toMatchObject({ code: 'approval-unavailable' });
    const unavailable = Object.assign(
      async () => {
        throw Object.assign(new Error('No client could ask.'), { code: 'APPROVAL_UNAVAILABLE' });
      },
      { recall: async () => undefined },
    );
    await expect(service.run(call(widening, { approve: unavailable }))).resolves.toMatchObject({
      code: 'approval-unavailable',
    });
    expect(provider.launches).toEqual([]);
  });

  it('lets a pausing ask end the call, as the Tau host does when it records the interrupt', async () => {
    const pausing = Object.assign(
      async () => {
        throw new Error("The run paused for the person's approval.");
      },
      { recall: async () => undefined },
    );
    const { service, provider } = harness();
    await expect(service.run(call(widening, { approve: pausing }))).rejects.toThrow('paused');
    expect(provider.launches).toEqual([]);
  });

  it('does not ask for a baseline call, in either mode', async () => {
    const steps: string[] = [];
    const { service } = harness();
    const output: ShellOutput = await service.run(call({ command: 'ls' }, { approve: approval(steps, {}) }));
    expect(steps).toEqual([]);
    expect(output).not.toHaveProperty('approval');
  });

  it('keys an approval by the request, not by the call id', () => {
    const payload: ShellApprovalPayload = {
      kind: 'shell',
      shell: 'bash',
      toolCallId: toolCallIdSchema.parse('call-1'),
      command: 'npm install',
      commandDigest: 'sha256:1',
      cwd: '',
      checkout: { runId: storedRunIdSchema.parse('run-1'), admission: 'a', fingerprint: 'f' },
      access: { reason: 'r', read: [], write: [], domains: ['registry.npmjs.org'] },
      lifetime: 'invocation',
    };
    expect(shellApprovalKey({ ...payload, toolCallId: toolCallIdSchema.parse('call-2') })).toBe(
      shellApprovalKey(payload),
    );
    expect(shellApprovalKey({ ...payload, command: 'npm ci' })).not.toBe(shellApprovalKey(payload));
    expect(shellApprovalKey({ ...payload, checkout: { ...payload.checkout, admission: 'b' } })).not.toBe(
      shellApprovalKey(payload),
    );
  });
});

describe('human Terminal sessions (D6, D21)', () => {
  const size = { columns: 80, rows: 24 };

  it('refuses a project that is not admitted and a session past the limit', async () => {
    const { service } = harness(() => ({ status: 'started' }), { maxTerminals: 1 });
    await expect(
      service.openTerminal({ projectRoot: outside, size, signal: new AbortController().signal }),
    ).resolves.toMatchObject({ status: 'refused', code: 'project-not-admitted' });
    const first = await service.openTerminal({ projectRoot: project, size, signal: new AbortController().signal });
    expect(first.status).toBe('opened');
    await expect(
      service.openTerminal({ projectRoot: project, size, signal: new AbortController().signal }),
    ).resolves.toMatchObject({ status: 'refused', code: 'session-limit' });
    if (first.status === 'opened') {
      await first.session[Symbol.asyncDispose]();
    }
    await expect(
      service.openTerminal({ projectRoot: project, size, signal: new AbortController().signal }),
    ).resolves.toMatchObject({ status: 'opened' });
  });

  it('opens a PTY on the project with its own immutable grant, and disposal ends it', async () => {
    const { service, provider } = harness(() => ({ status: 'started', stdout: '$ ' }));
    const opened = await service.openTerminal({
      projectRoot: project,
      size,
      access: { read: [outside], write: [], domains: [] },
      signal: new AbortController().signal,
    });
    if (opened.status !== 'opened') {
      throw new Error(`expected opened, got ${opened.code}`);
    }
    expect(provider.launches[0]).toMatchObject({
      arguments: ['--noprofile', '--norc', '-i'],
      workingDirectory: project,
      stdio: { kind: 'terminal', size },
      environment: { TERM: 'xterm-256color' },
    });
    expect(provider.launches[0]!.filesystem.readable).toContain(outside);
    opened.session.write(new TextEncoder().encode('ls\r'));
    opened.session.resize({ columns: 120, rows: 40 });
    expect(provider.written[0]).toHaveLength(1);
    expect(provider.resized[0]).toEqual([{ columns: 120, rows: 40 }]);
    await opened.session[Symbol.asyncDispose]();
    await expect(opened.session.exited).resolves.toEqual({ signal: 'SIGKILL' });
  });

  it("reads the project's real git store read-only in the Terminal, while the agent's launch still denies it", async () => {
    const { service, provider } = harness((launch) =>
      launch.stdio.kind === 'terminal'
        ? { status: 'started', stdout: '$ ' }
        : { status: 'started', stdout: 'ok\n', exit: { exitCode: 0 } },
    );
    const opened = await service.openTerminal({ projectRoot: project, size, signal: new AbortController().signal });
    if (opened.status !== 'opened') {
      throw new Error(`expected opened, got ${opened.code}`);
    }
    const [terminal] = provider.launches;
    const store = join(project, '.git');
    const nested = join(project, 'vendor', 'lib', '.git');

    expect(terminal!.filesystem.denied).not.toContain(store);
    expect(terminal!.filesystem.denied).not.toContain(nested);
    expect(terminal!.filesystem.readOnly).toStrictEqual(expect.arrayContaining([store, nested]));
    expect(terminal!.filesystem.denied).toStrictEqual(
      expect.arrayContaining([join(project, '.tau', 'binding.json'), other, appData]),
    );
    expect(terminal!.environment).toMatchObject({ GIT_OPTIONAL_LOCKS: '0', GIT_CONFIG_NOSYSTEM: '1' });
    expect(terminal!.environment).not.toHaveProperty('GIT_DIR');
    expect(terminal!.environment).not.toHaveProperty('GIT_WORK_TREE');
    /* Git-lfs keeps its working copies in the session's own temporary folder, never the read-only store. */
    expect(await readFile(join(terminal!.environment['HOME']!, '.gitconfig'), 'utf8')).toBe(
      `[lfs]\n\tstorage = "${join(terminal!.environment['TMPDIR']!, 'git-lfs')}"\n`,
    );

    await service.run(call({ command: 'true' }));
    const agent = provider.launches[1]!;
    expect(agent.filesystem.denied).toStrictEqual(expect.arrayContaining([store, nested]));
    expect(agent.filesystem.readOnly).not.toContain(store);
    expect(agent.filesystem.readOnly).not.toContain(nested);
    await opened.session[Symbol.asyncDispose]();
  });

  const openedTerminal = async (
    overrides: Partial<ShellServiceOptions>,
    account?: Readonly<{ id: string; name?: string }>,
  ): Promise<
    Readonly<{
      launch: ShellLaunch;
      gitConfig: string | undefined;
      agent: () => Promise<ShellLaunch>;
      close: () => Promise<void>;
    }>
  > => {
    const { service, provider } = harness(
      (launch) =>
        launch.stdio.kind === 'terminal'
          ? { status: 'started', stdout: '$ ' }
          : { status: 'started', stdout: 'ok\n', exit: { exitCode: 0 } },
      overrides,
    );
    const opened = await service.openTerminal({
      projectRoot: project,
      size,
      ...(account === undefined ? {} : { account }),
      signal: new AbortController().signal,
    });
    if (opened.status !== 'opened') {
      throw new Error(`expected opened, got ${opened.code}`);
    }
    const launch = provider.launches[0]!;
    const gitConfig = await readFile(join(launch.environment['HOME']!, '.gitconfig'), 'utf8').catch(() => undefined);
    const agent = async (): Promise<ShellLaunch> => {
      await service.run(call({ command: 'true' }));
      return provider.launches.at(-1)!;
    };
    return { launch, gitConfig, agent, close: async () => opened.session[Symbol.asyncDispose]() };
  };

  it('opens the store for writing in a macOS Terminal, all but the names that run a program, and commits as the person', async () => {
    const { launch, gitConfig, agent, close } = await openedTerminal(
      { platform: 'darwin' },
      { id: 'user_1', name: 'Ada Lovelace' },
    );
    const store = join(project, '.git');

    expect(launch.filesystem.denied.filter((path) => path.startsWith(`${store}/`) || path === store)).toStrictEqual([]);
    expect(launch.filesystem.readOnly).not.toContain(store);
    expect(launch.filesystem.readOnly).toStrictEqual(
      expect.arrayContaining(
        ['config', 'hooks', 'commondir', 'config.worktree', 'worktrees', 'modules'].map((name) => join(store, name)),
      ),
    );
    expect(launch.filesystem.readOnly).toContain(join(store, '[cC][oO][mM][mM][oO][nN][dD][iI][rR]'));
    expect(launch.filesystem.writable).toContain(project);
    /* Optional locks are back, since `git status` may refresh the index; the system config stays out. */
    expect(launch.environment).toMatchObject({ GIT_CONFIG_NOSYSTEM: '1' });
    expect(launch.environment).not.toHaveProperty('GIT_OPTIONAL_LOCKS');
    /* The store keeps its own LFS objects: no scratch folder, so a committed large file keeps its bytes. */
    expect(gitConfig).toBe('[user]\n\tname = "Ada Lovelace"\n\temail = "user_1@users.noreply.tau.new"\n');
    /* The agent's launch on the same Mac is unchanged: the real store stays denied, with no identity of the person. */
    const agentLaunch = await agent();
    expect(agentLaunch.filesystem.denied).toContain(store);
    expect(agentLaunch.filesystem.readOnly).not.toContain(join(store, 'config'));
    expect(agentLaunch.environment).not.toHaveProperty('GIT_CONFIG_NOSYSTEM');
    await close();
  });

  it('writes no identity while signed out, so git asks who the person is', async () => {
    const writable = await openedTerminal({ platform: 'darwin' });
    expect(writable.gitConfig).toBeUndefined();
    await writable.close();

    const readOnly = await openedTerminal({});
    expect(readOnly.gitConfig).not.toContain('[user]');
    expect(readOnly.gitConfig).toContain('[lfs]');
    await readOnly.close();
  });

  it('keeps a Linux Terminal store read-only, with the LFS scratch folder and the identity beside it', async () => {
    const { launch, gitConfig, close } = await openedTerminal({}, { id: 'user_1', name: '' });

    expect(launch.filesystem.readOnly).toContain(join(project, '.git'));
    expect(launch.filesystem.readOnly).not.toContain(join(project, '.git', 'commondir'));
    expect(launch.environment).toMatchObject({ GIT_OPTIONAL_LOCKS: '0', GIT_CONFIG_NOSYSTEM: '1' });
    /* An empty name falls back to the account id, which git accepts. */
    expect(gitConfig).toBe(
      `[user]\n\tname = "user_1"\n\temail = "user_1@users.noreply.tau.new"\n[lfs]\n\tstorage = "${join(launch.environment['TMPDIR']!, 'git-lfs')}"\n`,
    );
    await close();
  });

  it('writes no identity a config line cannot carry, and quotes the one it writes', async () => {
    const forged = await openedTerminal(
      { platform: 'darwin' },
      { id: 'user_1', name: 'Ada\n[core]\n\thooksPath = /tmp' },
    );
    expect(forged.gitConfig).toBeUndefined();
    await forged.close();
    const unaddressable = await openedTerminal({ platform: 'darwin' }, { id: 'user 1@x', name: 'Ada' });
    expect(unaddressable.gitConfig).toBeUndefined();
    await unaddressable.close();
    const quoted = await openedTerminal(
      { platform: 'darwin' },
      { id: 'user_1', name: String.raw`Ada "the" \ Countess` },
    );
    expect(quoted.gitConfig).toContain(String.raw`name = "Ada \"the\" \\ Countess"`);
    await quoted.close();
  });

  it("still refuses a Terminal grant that names a version-control directory, the checkout's own included", async () => {
    const { service, provider } = harness(() => ({ status: 'started', stdout: '$ ' }));
    for (const folder of [join(project, '.git'), join(outside, '.git')]) {
      // oxlint-disable-next-line no-await-in-loop -- one refusal per folder.
      const outcome = await service.openTerminal({
        projectRoot: project,
        size,
        access: { read: [], write: [folder], domains: [] },
        signal: new AbortController().signal,
      });
      expect(outcome, folder).toMatchObject({ status: 'refused', code: 'access-unsupported' });
    }
    expect(provider.launches).toStrictEqual([]);
  });

  it('runs the verified macOS Zsh with the startup files for the Terminal only, never for an agent', async () => {
    const terminalZsh = { path: '/bin/zsh', realPath: '/bin/zsh', digest: `sha256:${'b'.repeat(64)}` } as const;
    const { service, provider } = harness(
      (launch) =>
        launch.stdio.kind === 'terminal'
          ? { status: 'started', stdout: '$ ' }
          : { status: 'started', stdout: 'hi\n', exit: { exitCode: 0 } },
      { terminalZsh, toolchain: { roots: [], bins: ['/opt/tau/git/bin'] } },
    );
    const opened = await service.openTerminal({ projectRoot: project, size, signal: new AbortController().signal });
    if (opened.status !== 'opened') {
      throw new Error(`expected opened, got ${opened.code}`);
    }
    await service.run(call({ command: 'echo hi' }));

    expect(provider.launches[0]).toMatchObject({
      executablePath: '/bin/zsh',
      arguments: ['-l', '-i'],
      startupFiles: 'zsh',
      toolchainBins: ['/opt/tau/git/bin'],
      environment: { SHELL: '/bin/zsh' },
    });
    expect(provider.launches[0]!.environment).not.toHaveProperty('ZDOTDIR');
    expect(provider.launches[1]).toMatchObject({ executablePath: executable.path });
    expect(provider.launches[1]).not.toHaveProperty('startupFiles');
    expect(provider.launches[1]).not.toHaveProperty('toolchainBins');
    expect(provider.launches[1]!.arguments.slice(0, 2)).toStrictEqual(['--noprofile', '--norc']);
    await opened.session[Symbol.asyncDispose]();
  });

  it('opens the Terminal once more after a sandbox setup failure that ran nothing, and only once', async () => {
    let attempts = 0;
    const { service, provider } = harness(() => {
      attempts += 1;
      return attempts === 1
        ? { status: 'sandbox-unavailable', message: "bwrap: Can't find source path", retryable: true }
        : { status: 'started', stdout: '$ ' };
    });
    const opened = await service.openTerminal({ projectRoot: project, size, signal: new AbortController().signal });
    if (opened.status !== 'opened') {
      throw new Error(`expected opened, got ${opened.code}`);
    }
    expect(provider.launches).toHaveLength(2);
    expect(provider.released).toEqual([provider.launches[0]!.executionId]);
    await opened.session[Symbol.asyncDispose]();

    const twice = harness(() => ({ status: 'sandbox-unavailable', message: 'bwrap: setup failed', retryable: true }));
    await expect(
      twice.service.openTerminal({ projectRoot: project, size, signal: new AbortController().signal }),
    ).resolves.toMatchObject({ status: 'refused', code: 'sandbox-unavailable' });
    expect(twice.provider.launches).toHaveLength(2);
    expect(twice.provider.released).toHaveLength(2);
  });

  it('opens the stores read-only when a guarded Terminal could not be set up and the guard no longer starts (OD2)', async () => {
    const { service, provider } = harness((launch) =>
      launch.filesystem.guardedStores === undefined
        ? { status: 'started', stdout: '$ ' }
        : {
            status: 'sandbox-unavailable',
            message: 'the sandbox could not be set up, so nothing ran.',
            retryable: true,
          },
    );
    const checks = [true, false];
    Object.assign(provider, { storeGuard: vi.fn(async () => checks.shift() ?? false) });
    const opened = await service.openTerminal({ projectRoot: project, size, signal: new AbortController().signal });
    if (opened.status !== 'opened') {
      throw new Error(`expected opened, got ${opened.code}`);
    }
    expect(provider.launches).toHaveLength(2);
    expect(provider.launches[0]!.filesystem.guardedStores?.stores).toContain(join(project, '.git'));
    expect(provider.launches[1]!.filesystem.guardedStores).toBeUndefined();
    expect(provider.launches[1]!.filesystem.readOnly).toContain(join(project, '.git'));
    await opened.session[Symbol.asyncDispose]();
  });

  it('maps a provider that cannot give a terminal to pty-unavailable', async () => {
    const { service } = harness(() => ({ status: 'unsupported', requirement: 'terminal', message: 'own-pty pending' }));
    await expect(
      service.openTerminal({ projectRoot: project, size, signal: new AbortController().signal }),
    ).resolves.toMatchObject({ status: 'refused', code: 'pty-unavailable' });
  });
});

describe('probeHostShell (D1, I2)', () => {
  const probeOptions = (script: (launch: ShellLaunch) => FakeShellScript, platform: NodeJS.Platform) => ({
    provider: createFakeShellProvider(script),
    checkouts: new Map<string, ShellCheckout>(),
    appDataRoots: [appData],
    projectRoots: () => [],
    platform,
    sessionDirectory: sessions,
  });

  it('answers shell-missing on Windows without a fixed-path PowerShell, starting nothing', async () => {
    const options = {
      ...probeOptions(() => ({ status: 'started', exit: { exitCode: 0 } }), 'win32'),
      environment: {},
    };
    await expect(probeHostShell(options)).resolves.toMatchObject({ status: 'unavailable', code: 'shell-missing' });
    expect(options.provider.launches).toEqual([]);
  });

  it('answers platform-unsupported on a platform with no sandbox, starting nothing', async () => {
    const options = probeOptions(() => ({ status: 'started', exit: { exitCode: 0 } }), 'freebsd');
    await expect(probeHostShell(options)).resolves.toMatchObject({
      status: 'unavailable',
      code: 'platform-unsupported',
    });
    expect(options.provider.launches).toEqual([]);
  });

  it.runIf(process.platform === 'linux' || process.platform === 'darwin')(
    'reads the shell version inside the sandbox and offers the service',
    async () => {
      const options = probeOptions(
        () => ({ status: 'started', stdout: '5.2.21(1)-release', exit: { exitCode: 0 } }),
        process.platform,
      );
      const probe = await probeHostShell(options);
      expect(probe).toMatchObject({
        status: 'available',
        shell: { identity: { kind: 'bash', shellVersion: '5.2.21(1)-release', provider: 'fake' } },
      });
      expect(options.provider.launches[0]).toMatchObject({ network: { domains: [] }, stdio: { kind: 'pipes' } });
    },
  );

  it.runIf(process.platform === 'linux' || process.platform === 'darwin')(
    'reports a broken sandbox as unavailable rather than offering the shell',
    async () => {
      const options = probeOptions(
        () => ({ status: 'sandbox-unavailable', message: 'bwrap failed' }),
        process.platform,
      );
      await expect(probeHostShell(options)).resolves.toMatchObject({
        status: 'unavailable',
        code: 'sandbox-unavailable',
      });
    },
  );
});

describe('the PowerShell module analysis cache (Windows)', () => {
  const powershell: ShellExecutable = {
    kind: 'powershell',
    path: String.raw`C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe`,
    realPath: String.raw`C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe`,
    digest: 'sha256:ab12',
  };
  /** A build that writes the cache where its environment points, as PowerShell does. */
  const writes =
    (bytes: string, exit?: ShellExit) =>
    (launch: ShellLaunch): FakeShellScript => {
      const target = launch.environment['PSModuleAnalysisCachePath'];
      if (target !== undefined && bytes !== '') {
        writeFileSync(target, bytes);
      }
      return { status: 'started', exit: exit ?? { exitCode: 0 } };
    };
  type BuildOptions = Parameters<typeof buildPowerShellModuleCache>[0];
  const buildOptions = (
    script: (launch: ShellLaunch) => FakeShellScript,
    platform: NodeJS.Platform = 'win32',
  ): BuildOptions & Readonly<{ provider: ReturnType<typeof createFakeShellProvider> }> => ({
    provider: createFakeShellProvider(script),
    executable: powershell,
    platform,
    environment: { SystemRoot: String.raw`C:\Windows` },
    appDataRoots: [appData],
    sessionBase: sessions,
  });
  const running = (): AbortSignal => new AbortController().signal;

  it('builds it once, in a launch that reaches only its own private roots, and finds it after', async () => {
    const options = buildOptions(writes('analysis'));
    const cache = await buildPowerShellModuleCache(options, running());

    expect(cache).toStrictEqual({
      directory: join(sessions, 'tau-powershell-cache', 'v2-ab12'),
      file: join(sessions, 'tau-powershell-cache', 'v2-ab12', 'ModuleAnalysisCache'),
    });
    await expect(readFile(cache!.file, 'utf8')).resolves.toBe('analysis');
    const [build] = options.provider.launches;
    expect(build).toMatchObject({
      executablePath: powershell.path,
      commandId: 'shell:module-cache',
      network: { domains: [] },
      stdio: { kind: 'pipes' },
      filesystem: { readable: [], denied: [appData] },
    });
    const { writable } = build!.filesystem;
    expect(writable).toHaveLength(2);
    expect(build!.environment['PSModuleAnalysisCachePath']).toBe(join(writable[1]!, 'ModuleAnalysisCache'));
    /* The build's private roots are gone and its receipt released; only the store remains. */
    await expect(readdir(sessions)).resolves.toStrictEqual(['tau-powershell-cache']);
    expect(options.provider.executions.size).toBe(0);

    const again = buildOptions(writes('other'));
    await expect(buildPowerShellModuleCache(again, running())).resolves.toStrictEqual(cache);
    expect(again.provider.launches).toHaveLength(0);
  });

  it('keeps no cache from a build that failed, wrote nothing or was stopped', async () => {
    for (const script of [
      writes('analysis', { exitCode: 1 }),
      writes('analysis', { signal: 'SIGKILL' }),
      writes(''),
      (): FakeShellScript => ({ status: 'sandbox-unavailable', message: 'busy' }),
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one build at a time, as on Windows.
      await expect(buildPowerShellModuleCache(buildOptions(script), running())).resolves.toBeUndefined();
    }
    await expect(readdir(sessions)).resolves.toStrictEqual([]);
  });

  it('stops a build when a launch claims the sandbox or its deadline passes, keeping nothing', async () => {
    /* A build that never exits by itself: it ends only when its launch is stopped. */
    const endless = (launch: ShellLaunch): FakeShellScript => {
      writes('partial')(launch);
      return { status: 'started' };
    };
    const claimed = new AbortController();
    const stopped = buildPowerShellModuleCache(buildOptions(endless), claimed.signal);
    claimed.abort();
    await expect(stopped).resolves.toBeUndefined();
    await expect(buildPowerShellModuleCache(buildOptions(endless), running(), 10)).resolves.toBeUndefined();
    await expect(readdir(sessions)).resolves.toStrictEqual([]);
  });

  it('schedules nothing for Bash or off Windows, and grants a cache already in the store from the first launch', async () => {
    await expect(
      powerShellModuleCacheSchedule({ ...buildOptions(writes('analysis')), executable }),
    ).resolves.toBeUndefined();
    await expect(powerShellModuleCacheSchedule(buildOptions(writes('analysis'), 'linux'))).resolves.toBeUndefined();
    const unbuilt = await powerShellModuleCacheSchedule(buildOptions(writes('a')));
    expect(unbuilt?.current()).toBeUndefined();

    await buildPowerShellModuleCache(buildOptions(writes('analysis')), running());
    const options = buildOptions(writes('other'));
    const schedule = await powerShellModuleCacheSchedule(options);
    expect(schedule?.current()?.directory).toBe(join(sessions, 'tau-powershell-cache', 'v2-ab12'));
    schedule?.start();
    await schedule?.settled();
    expect(options.provider.launches).toHaveLength(0);
  });

  it('grants the built cache to every later agent and Terminal launch read-only', async () => {
    const cache = {
      directory: join(base, 'cache', 'v2-ab12'),
      file: join(base, 'cache', 'v2-ab12', 'ModuleAnalysisCache'),
    };
    const { service, provider } = harness(() => ({ status: 'started', exit: { exitCode: 0 } }), {
      powerShellModuleCache: createPowerShellModuleCacheSchedule({ initial: cache, build: async () => undefined }),
    });
    await service.run(call({ command: 'true' }));
    const opened = await service.openTerminal({
      projectRoot: project,
      size: { columns: 80, rows: 24 },
      signal: new AbortController().signal,
    });
    if (opened.status === 'opened') {
      await opened.session.exited;
    }
    expect(provider.launches).toHaveLength(2);
    for (const { filesystem } of provider.launches) {
      expect(filesystem.readable).toContain(cache.directory);
      expect(filesystem.readOnly).toContain(cache.directory);
      expect(filesystem.writable).not.toContain(cache.directory);
    }
    const plain = harness();
    await plain.service.run(call({ command: 'true' }));
    expect(plain.provider.launches[0]!.filesystem.readable).not.toContain(cache.directory);
  });

  it('builds after startup recovery, stops the build for a launch that then runs uncached, and grants it once built', async () => {
    const cache: PowerShellModuleCache = {
      directory: join(base, 'cache', 'v2-ab12'),
      file: join(base, 'cache', 'v2-ab12', 'ModuleAnalysisCache'),
    };
    const steps: string[] = [];
    let builds = 0;
    const build = vi.fn(
      async (signal: AbortSignal): Promise<PowerShellModuleCache | undefined> =>
        new Promise((resolve) => {
          builds += 1;
          steps.push(`build ${String(builds)}`);
          if (builds > 1) {
            resolve(cache);
            return;
          }
          signal.addEventListener('abort', () => {
            steps.push('build stopped');
            resolve(undefined);
          });
        }),
    );
    const schedule = createPowerShellModuleCacheSchedule({ build, idleDelay: 0 });
    const { service, provider } = harness(
      () => {
        steps.push('launch');
        return { status: 'started', exit: { exitCode: 0 } };
      },
      { powerShellModuleCache: schedule },
    );
    await vi.waitFor(() => {
      expect(build).toHaveBeenCalledOnce();
    });
    await service.run(call({ command: 'true' }));
    expect(steps.slice(0, 3)).toStrictEqual(['build 1', 'build stopped', 'launch']);
    expect(provider.launches[0]!.filesystem.readable).not.toContain(cache.directory);
    await vi.waitFor(() => {
      expect(schedule.current()).toStrictEqual(cache);
    });
    await service.run(call({ command: 'true' }));
    expect(provider.launches[1]!.filesystem.readable).toContain(cache.directory);
    expect(build).toHaveBeenCalledTimes(2);
  });
});
