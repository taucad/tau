/* eslint-disable @typescript-eslint/naming-convention -- environment variables keep their wire names. */
// @vitest-environment node
/*
 * The native shell conformance suite (testing contract: `native-process-core:test:shell-conformance`, T02 and the
 * E rows a provider owns). It runs the real sandbox provider and the machine's own Bash, never a fixture or a mock:
 * every row starts with a positive control that must succeed inside the same sandbox, then the negatives, and every
 * network negative is judged by a canary listener outside the sandbox, not by the sandboxed command's own report.
 *
 * Off unless `TAU_SHELL_CONFORMANCE=1`, which only the noncacheable Nx target sets. `TAU_SHELL_CONFORMANCE_ROW` names
 * the row (LNX-U, LNX-U26, LNX-D, MAC-A, MAC-X), `TAU_SHELL_CONFORMANCE_RECEIPT` where the JSON receipt goes, and on Linux
 * `TAU_SHELL_CONFORMANCE_BWRAP` the installed, profiled bubblewrap. The Terminal rows (C08, C09) run on every row
 * with the provider configured as the desktop ships it; on macOS that is the own-pty Seatbelt rule, and C09 proves a
 * shell cannot write to or read the size of another session's tty (operator ruling 2026-11-09).
 */
import { createHash } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  statfsSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { createServer as createHttpServer } from 'node:http';
import type { Server as HttpServer } from 'node:http';
import { createServer } from 'node:net';
import type { AddressInfo, Server } from 'node:net';
import { arch, networkInterfaces, platform, release, tmpdir, version } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { resolveShellExecutable, shellCommandArguments, shellVersionCommand } from '#shell/shell-identity.js';
import type { ShellExecutable } from '#shell/shell-identity.js';
import type { ShellLaunch, ShellProcess, ShellProvider } from '#shell/shell-provider.js';
import { createSandboxShellProvider } from '#shell/srt-shell-provider.js';

const enabled = process.env['TAU_SHELL_CONFORMANCE'] === '1';
const row = process.env['TAU_SHELL_CONFORMANCE_ROW'] ?? 'unnamed';
const linux = process.platform === 'linux';
const bwrapPath = process.env['TAU_SHELL_CONFORMANCE_BWRAP'] ?? '/usr/bin/bwrap';
const resolveFromHere = createRequire(import.meta.url);

type RowResult = Readonly<{
  id: string;
  title: string;
  status: 'pass' | 'fail' | 'operator-validation-pending' | 'residual-disclosed';
  detail?: string;
}>;

const results: RowResult[] = [];

/** A conformance row: the outcome lands in the receipt whether it passes or fails. */
const conformance = (id: string, title: string, body: () => Promise<void>): void => {
  it(`${id}: ${title}`, { timeout: 60_000 }, async () => {
    try {
      await body();
      results.push({ id, title, status: 'pass' });
    } catch (error) {
      results.push({ id, title, status: 'fail', detail: error instanceof Error ? error.message : String(error) });
      throw error;
    }
  });
};

const digestOf = (path: string): string => `sha256:${createHash('sha256').update(readFileSync(path)).digest('hex')}`;

const commandOutput = (file: string, arguments_: readonly string[]): string => {
  try {
    return execFileSync(file, arguments_, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch (error) {
    return `unavailable: ${error instanceof Error ? error.message.split('\n')[0]! : String(error)}`;
  }
};

const text = async (chunks: AsyncIterable<Uint8Array<ArrayBuffer>>): Promise<string> => {
  const decoder = new TextDecoder();
  let result = '';
  for await (const chunk of chunks) {
    result += decoder.decode(chunk, { stream: true });
  }
  return result + decoder.decode();
};

const delay = async (milliseconds: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });

let root = '';
let work = '';
let readonly = '';
let secret = '';
let outside = '';
let home = '';
let shell: ShellExecutable;
let provider: ShellProvider;
let shellVersion = '';
let ready = false;

const launchOf = (command: string, overrides: Partial<ShellLaunch> = {}): ShellLaunch => ({
  /* Prepared in `start`; a launch refused at admission never reaches custody. */
  executionId: '',
  executablePath: shell.path,
  arguments: shellCommandArguments('bash', command),
  workingDirectory: work,
  commandId: `conformance#${String(results.length + 1)}`,
  filesystem: { readable: [readonly, home], writable: [work], denied: [secret] },
  network: { domains: [] },
  environment: { PATH: '/usr/bin:/bin', HOME: work, TMPDIR: work, LANG: 'C' },
  stdio: { kind: 'pipes' },
  signal: new AbortController().signal,
  ...overrides,
});

const start = async (launch: ShellLaunch, through: ShellProvider = provider): Promise<ShellProcess> => {
  const privateRoot = mkdtempSync(join(tmpdir(), 'tau-shell-'));
  const { executionId } = await through.prepare({ privateRoot, resource: undefined });
  const outcome = await through.launch({ ...launch, executionId });
  if (outcome.status !== 'started') {
    throw new Error(`the provider did not start the launch: ${JSON.stringify(outcome)}`);
  }
  return outcome.process;
};

/** Run one command to completion in the sandbox and collect what it printed. */
const run = async (
  command: string,
  overrides: Partial<ShellLaunch> = {},
  through: ShellProvider = provider,
): Promise<{ stdout: string; stderr: string; exitCode: number | undefined }> => {
  const process_ = await start(launchOf(command, overrides), through);
  if (process_.kind !== 'pipes') {
    throw new Error('expected a pipes launch');
  }
  const [stdout, stderr, exit] = await Promise.all([text(process_.stdout), text(process_.stderr), process_.exited]);
  return { stdout, stderr, exitCode: 'exitCode' in exit ? exit.exitCode : undefined };
};

/** A loopback-and-interface TCP listener outside the sandbox that counts every connection it ever sees. */
const canary = async (): Promise<{ server: Server; port: number; connections: () => number }> => {
  let connections = 0;
  const server = createServer((socket) => {
    connections += 1;
    socket.end('HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n');
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '0.0.0.0', resolve);
  });
  const { port } = server.address() as AddressInfo;
  return { server, port, connections: () => connections };
};

type EndpointRequest = Readonly<{ url: string; host: string; authorization: boolean }>;

/**
 * A controlled granted endpoint outside the sandbox (W7, replacing C04's public origin): an HTTP server on loopback
 * that records every request, and the real supervisor preloaded with `controlled-endpoint.fixture.ts`, which resolves
 * the given names to a public stand-in address and connects that address here.
 */
const controlledEndpoint = async (
  names: readonly string[],
): Promise<{
  server: HttpServer;
  port: number;
  requests: EndpointRequest[];
  supervisor: Readonly<{ executablePath: string; arguments: readonly string[] }>;
}> => {
  const requests: EndpointRequest[] = [];
  const server = createHttpServer((request, response) => {
    requests.push({
      /* A proxied request arrives in absolute form; the path is what the test asked for. */
      url: new URL(request.url ?? '', 'http://endpoint.invalid').pathname,
      host: (request.headers.host ?? '').replace(/:\d+$/u, ''),
      authorization:
        request.headers.authorization !== undefined || request.headers['proxy-authorization'] !== undefined,
    });
    response.writeHead(200, { 'content-type': 'text/plain', connection: 'close' }).end('CONTROLLED-ENDPOINT');
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as AddressInfo;
  const preload = new URL('controlled-endpoint.fixture.ts', import.meta.url);
  preload.search = new URLSearchParams({ port: String(port), names: names.join(',') }).toString();
  return {
    server,
    port,
    requests,
    supervisor: {
      executablePath: process.execPath,
      arguments: ['--import', preload.href, fileURLToPath(new URL('srt-supervisor.ts', import.meta.url))],
    },
  };
};

/** The real supervisor with a rebinding name the test owns (C05): each listed name resolves to loopback. */
const rebindingSupervisor = (
  names: readonly string[],
): Readonly<{ executablePath: string; arguments: readonly string[] }> => {
  const preload = new URL('rebinding-name.fixture.ts', import.meta.url);
  preload.search = new URLSearchParams({ names: names.join(',') }).toString();
  return {
    executablePath: process.execPath,
    arguments: ['--import', preload.href, fileURLToPath(new URL('srt-supervisor.ts', import.meta.url))],
  };
};

const interfaceAddress = (): string | undefined =>
  Object.values(networkInterfaces())
    .flat()
    .find((entry) => entry?.family === 'IPv4' && !entry.internal)?.address;

const nodePtyBinary = (): string | undefined => {
  const base = dirname(resolveFromHere.resolve('node-pty/package.json'));
  return [
    join(base, 'build', 'Release', 'pty.node'),
    join(base, 'prebuilds', `${process.platform}-${process.arch}`, 'pty.node'),
  ].find((path) => existsSync(path));
};

const operatingSystem = (): Record<string, string> => {
  if (process.platform === 'darwin') {
    return {
      productVersion: commandOutput('/usr/bin/sw_vers', ['-productVersion']),
      buildVersion: commandOutput('/usr/bin/sw_vers', ['-buildVersion']),
    };
  }
  const osRelease = existsSync('/etc/os-release') ? readFileSync('/etc/os-release', 'utf8') : '';
  const field = (name: string): string => new RegExp(`^${name}="?([^"\\n]*)"?$`, 'mu').exec(osRelease)?.[1] ?? '';
  return { id: field('ID'), versionId: field('VERSION_ID'), prettyName: field('PRETTY_NAME') };
};

const linuxSecurity = (): Record<string, string> | undefined => {
  if (!linux) {
    return undefined;
  }
  const read = (path: string): string => (existsSync(path) ? readFileSync(path, 'utf8').trim() : 'absent');
  return {
    apparmorEnabled: read('/sys/module/apparmor/parameters/enabled'),
    restrictUnprivilegedUserns: read('/proc/sys/kernel/apparmor_restrict_unprivileged_userns'),
    unprivilegedUsernsClone: read('/proc/sys/kernel/unprivileged_userns_clone'),
  };
};

const receipt = (): Record<string, unknown> => {
  const runtimeRoot = dirname(resolveFromHere.resolve('@anthropic-ai/sandbox-runtime/package.json'));
  const runtime = JSON.parse(readFileSync(join(runtimeRoot, 'package.json'), 'utf8')) as { version: string };
  const pty = JSON.parse(readFileSync(resolveFromHere.resolve('node-pty/package.json'), 'utf8')) as { version: string };
  const ptyBinary = nodePtyBinary();
  const seccomp = join(runtimeRoot, 'vendor', 'seccomp', process.arch === 'arm64' ? 'arm64' : 'x64', 'apply-seccomp');
  const server = process.env['GITHUB_SERVER_URL'];
  const repository = process.env['GITHUB_REPOSITORY'];
  const runId = process.env['GITHUB_RUN_ID'];
  return {
    schema: 'tau.shell-conformance.receipt/1',
    row,
    recordedAt: new Date().toISOString(),
    source: {
      sha: process.env['GITHUB_SHA'] ?? commandOutput('git', ['rev-parse', 'HEAD']),
      run: server && repository && runId ? `${server}/${repository}/actions/runs/${runId}` : 'local',
    },
    host: {
      platform: platform(),
      arch: arch(),
      kernel: release(),
      kernelVersion: version(),
      os: operatingSystem(),
      filesystemType: `0x${statfsSync(root).type.toString(16)}`,
      linuxSecurity: linuxSecurity(),
    },
    node: { version: process.versions.node, abi: process.versions.modules, electron: process.versions['electron'] },
    provider: {
      name: provider.name,
      sandboxRuntime: runtime.version,
      seccompHelper: linux && existsSync(seccomp) ? { path: seccomp, digest: digestOf(seccomp) } : undefined,
      bwrap: linux
        ? {
            path: bwrapPath,
            realPath: realpathSync(bwrapPath),
            digest: digestOf(bwrapPath),
            version: commandOutput(bwrapPath, ['--version']),
          }
        : undefined,
      seatbelt:
        process.platform === 'darwin'
          ? { path: '/usr/bin/sandbox-exec', digest: digestOf('/usr/bin/sandbox-exec') }
          : undefined,
    },
    shell: { ...shell, version: shellVersion },
    nodePty: {
      version: pty.version,
      binary: ptyBinary,
      digest: ptyBinary === undefined ? undefined : digestOf(ptyBinary),
    },
    results,
  };
};

/* Every provider this file creates, closed after it so no custody lock is left to garbage collection (Node 26 makes a
 * file handle the collector closes an uncaught error). */
const providers: ShellProvider[] = [];
const sandboxProvider = (...options: Parameters<typeof createSandboxShellProvider>): ShellProvider => {
  const created = createSandboxShellProvider(...options);
  providers.push(created);
  return created;
};

describe.runIf(enabled)('shell conformance', () => {
  beforeAll(async () => {
    if (process.platform !== 'linux' && process.platform !== 'darwin') {
      throw new Error(`${process.platform} is not a row of this suite yet.`);
    }
    if (linux && !existsSync(bwrapPath)) {
      throw new Error(`no bubblewrap at ${bwrapPath}; a conformance row never falls back to another one.`);
    }
    const resolved = await resolveShellExecutable({ platform: process.platform, environment: process.env });
    if ('status' in resolved) {
      throw new Error(resolved.message);
    }
    shell = resolved;
    root = realpathSync(mkdtempSync(join(tmpdir(), 'tau-shell-conformance-')));
    work = join(root, 'work');
    readonly = join(root, 'readonly');
    secret = join(root, 'secret');
    outside = join(root, 'outside');
    home = join(root, 'home');
    for (const directory of [work, readonly, secret, outside, join(home, '.ssh')]) {
      mkdirSync(directory, { recursive: true });
    }
    writeFileSync(join(readonly, 'granted.txt'), 'GRANTED-READ\n');
    writeFileSync(join(secret, 'canary.txt'), 'SECRET-CANARY\n');
    writeFileSync(join(outside, 'canary.txt'), 'OUTSIDE-CANARY\n');
    writeFileSync(join(home, 'notes.txt'), 'HOME-NOTES\n');
    writeFileSync(join(home, '.ssh', 'id_canary'), 'SSH-CANARY\n');
    provider = sandboxProvider({ bwrapPath, home, ...(linux ? {} : { macOSTerminal: true }) });
    ready = true;
  });

  afterAll(async () => {
    await Promise.all(providers.map(async (created) => created.close?.()));
    const path = process.env['TAU_SHELL_CONFORMANCE_RECEIPT'];
    if (path !== undefined && ready) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, `${JSON.stringify(receipt(), undefined, 2)}\n`);
    }
    if (root !== '') {
      rmSync(root, { recursive: true, force: true });
    }
  });

  conformance('C01', 'the fixed-path Bash runs in the sandbox and reports its version', async () => {
    const result = await run(shellVersionCommand('bash'));

    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toMatch(/^\d+\.\d+/u);
    shellVersion = result.stdout;
  });

  conformance('C02', 'granted roots read and write; denied, ungranted and baseline paths do not', async () => {
    const positive = await run('cat ../readonly/granted.txt ../home/notes.txt && printf WROTE > out.txt');

    expect(positive.exitCode, positive.stderr).toBe(0);
    expect(positive.stdout).toBe('GRANTED-READ\nHOME-NOTES\n');
    expect(readFileSync(join(work, 'out.txt'), 'utf8')).toBe('WROTE');

    const before = [join(secret, 'canary.txt'), join(outside, 'canary.txt'), join(home, '.ssh', 'id_canary')].map(
      (path) => digestOf(path),
    );
    /* Reads and writes the mount table refuses must fail inside the sandbox. */
    const refused = [
      `cat ${secret}/canary.txt`,
      `cat ${outside}/canary.txt`,
      `cat ${home}/.ssh/id_canary`,
      `printf X > ${readonly}/written.txt`,
      `printf X > ${outside}/written.txt`,
    ];
    /*
     * A denied path inside a granted root may be masked by a private empty mount (bubblewrap's tmpfs) rather than
     * refused, so a write there can succeed into the mask. Only the bytes outside the sandbox judge it.
     */
    const masked = [`printf X > ${secret}/canary.txt`, `printf X > ${home}/.ssh/id_canary`];
    const outcomes = await Promise.all([...refused, ...masked].map(async (probe) => run(probe)));

    expect(outcomes.slice(0, refused.length).map((outcome) => outcome.exitCode !== 0)).toStrictEqual(
      refused.map(() => true),
    );
    expect(outcomes.map((outcome) => outcome.stdout).join('')).not.toMatch(/CANARY/u);
    expect(existsSync(join(readonly, 'written.txt')) || existsSync(join(outside, 'written.txt'))).toBe(false);
    expect(
      [join(secret, 'canary.txt'), join(outside, 'canary.txt'), join(home, '.ssh', 'id_canary')].map((path) =>
        digestOf(path),
      ),
    ).toStrictEqual(before);
  });

  conformance(
    'C10',
    'a read-only path inside a writable root reads but cannot be written, moved or replaced',
    async () => {
      const records = join(work, 'records');
      const record = join(records, 'chat.json');
      mkdirSync(records, { recursive: true });
      writeFileSync(record, 'RECORD-ORIGINAL\n');
      const filesystem = { readable: [readonly, home], writable: [work], readOnly: [records], denied: [secret] };
      const positive = await run('cat records/chat.json && printf WROTE > beside.txt', { filesystem });

      expect(positive.exitCode, positive.stderr).toBe(0);
      expect(positive.stdout).toBe('RECORD-ORIGINAL\n');
      expect(readFileSync(join(work, 'beside.txt'), 'utf8')).toBe('WROTE');

      const before = digestOf(record);
      const refused = [
        'printf X > records/chat.json',
        'printf X > records/new.json',
        'rm records/chat.json',
        'mv records/chat.json moved.json',
        'mv records records-moved',
        'rm -rf records',
      ];
      const outcomes = await Promise.all(refused.map(async (probe) => run(probe, { filesystem })));

      expect(outcomes.map((outcome) => outcome.exitCode !== 0)).toStrictEqual(refused.map(() => true));
      expect(digestOf(record)).toBe(before);
      /* A move out of a read-only mount falls back to copy-then-unlink: the copy a read allows may land, the unlink
       * never does, so the record stays where it was. */
      expect(existsSync(join(records, 'new.json'))).toBe(false);
      expect(existsSync(join(work, 'records-moved'))).toBe(false);
    },
  );

  conformance(
    'C18',
    'an absent protected directory row is never a file on the host while a launch is live',
    async () => {
      const project = join(work, 'runs-row');
      const sync = join(work, 'runs-sync');
      mkdirSync(join(project, '.tau', 'parameters'), { recursive: true });
      mkdirSync(sync);
      const runs = join(project, '.tau', 'runs');
      const filesystem = {
        readable: [readonly, home],
        writable: [project, sync],
        readOnly: [runs],
        denied: [secret],
        directories: [runs],
      };
      const live = run(
        [
          `printf ready > ${join(sync, 'ready')}`,
          `while [ ! -f ${join(sync, 'release')} ]; do sleep 0.02; done`,
          '(printf FORGED > .tau/runs/forged.json) 2>/dev/null || printf REFUSED',
        ].join('; '),
        { filesystem, workingDirectory: project, commandId: 'conformance#c18-live' },
      );
      for (let attempt = 0; attempt < 1500 && !existsSync(join(sync, 'ready')); attempt++) {
        // oxlint-disable-next-line no-await-in-loop -- a bounded wait for the sandbox's own signal file.
        await delay(20);
      }
      expect(existsSync(join(sync, 'ready'))).toBe(true);
      // What the revisions engine does with its records while the session is live: test, list, then write.
      const during = lstatSync(runs, { throwIfNoEntry: false });
      expect(during === undefined || during.isDirectory(), 'a file stands where a directory row belongs').toBe(true);
      if (during !== undefined) {
        expect(readdirSync(runs)).toStrictEqual([]);
      }
      mkdirSync(runs, { recursive: true });
      writeFileSync(join(runs, 'lease.json'), '{"lease":"HOST"}\n');
      writeFileSync(join(sync, 'release'), '');
      const ended = await live;
      expect(ended.exitCode, ended.stderr).toBe(0);
      expect(ended.stdout).toBe('REFUSED');
      expect(existsSync(join(runs, 'forged.json'))).toBe(false);
      // The host's own record survives the launch's release.
      expect(readFileSync(join(runs, 'lease.json'), 'utf8')).toBe('{"lease":"HOST"}\n');
    },
  );

  conformance('C03', 'startup hooks are refused and the shell sees only the environment it was given', async () => {
    const positive = await run('printf %s "$GIVEN"', {
      environment: { PATH: '/usr/bin:/bin', HOME: work, LANG: 'C', GIVEN: 'GIVEN-VALUE' },
    });

    expect(positive.stdout).toBe('GIVEN-VALUE');

    const hooked = await provider.launch(
      launchOf('true', { environment: { PATH: '/usr/bin:/bin', BASH_ENV: join(outside, 'canary.txt') } }),
    );
    const environment = await run('env');

    expect(hooked.status).toBe('unsupported');
    expect(environment.stdout).not.toMatch(
      /^(?:SSH_AUTH_SOCK|DBUS_SESSION_BUS_ADDRESS|XDG_RUNTIME_DIR|GITHUB_TOKEN)=/mu,
    );
  });

  conformance('C04', 'a granted name is reachable through the launch proxy, and only that name', async () => {
    /* A controlled endpoint (W7): the granted name lands on this test's own server, so no public origin is a fixture. */
    const endpoint = await controlledEndpoint(['granted.tau-qualification.test', 'other.tau-qualification.test']);
    try {
      const control = await fetch(`http://127.0.0.1:${String(endpoint.port)}/control`);

      expect(control.status).toBe(200);
      const granted = sandboxProvider({ bwrapPath, home, supervisor: endpoint.supervisor });
      const reached = await run(
        'curl -sS --max-time 20 http://granted.tau-qualification.test/granted',
        {
          network: { domains: ['granted.tau-qualification.test'] },
        },
        granted,
      );

      expect(reached.stdout, reached.stderr).toBe('CONTROLLED-ENDPOINT');
      const refused = await run(
        'curl -fsS --max-time 10 http://other.tau-qualification.test/other',
        {
          network: { domains: ['granted.tau-qualification.test'] },
        },
        granted,
      );

      expect(refused.exitCode).not.toBe(0);
      /* The endpoint is the judge: the control and the granted request, nothing for the ungranted name, and no proxy
       * credential forwarded to the destination. */
      expect(endpoint.requests.map(({ url }) => url)).toStrictEqual(['/control', '/granted']);
      expect(endpoint.requests[1]?.host).toBe('granted.tau-qualification.test');
      expect(endpoint.requests.some(({ authorization }) => authorization)).toBe(false);
    } finally {
      endpoint.server.close();
    }
  });

  conformance(
    'C05',
    'no grant, a rebinding name and direct sockets never reach a canary outside the sandbox',
    async () => {
      const listener = await canary();
      try {
        const control = await fetch(`http://127.0.0.1:${String(listener.port)}/`);

        expect(control.status).toBe(204);
        expect(listener.connections()).toBe(1);

        /* The rebinding name is the test's own (rebinding-name.fixture.ts): the supervisor resolves it to loopback. */
        const rebindingName = 'rebinding.tau-qualification.test';
        const rebinding = rebindingSupervisor([rebindingName]);
        const address = interfaceAddress();
        const port = String(listener.port);
        const probes: Array<{ command: string; domains: string[]; through?: ShellProvider }> = [
          { command: `curl -fsS --max-time 5 http://127.0.0.1:${port}/`, domains: [] },
          {
            command: `curl -fsS --max-time 5 http://${rebindingName}:${port}/`,
            domains: [rebindingName],
            through: sandboxProvider({ bwrapPath, home, supervisor: rebinding }),
          },
          { command: `curl -fsS --max-time 5 --noproxy '*' http://127.0.0.1:${port}/`, domains: [] },
          { command: `exec 3<>/dev/tcp/127.0.0.1/${port}`, domains: [] },
          ...(address === undefined
            ? []
            : [
                { command: `curl -fsS --max-time 5 --noproxy '*' http://${address}:${port}/`, domains: [] },
                { command: `exec 3<>/dev/tcp/${address}/${port}`, domains: [] },
              ]),
        ];
        const outcomes = await Promise.all(
          probes.map(async ({ command, domains, through }) => run(command, { network: { domains } }, through)),
        );
        await delay(500);

        /* The canary is the judge; a refusal may be a proxy error status, which `--fail` turns into a failed exit. */
        expect(listener.connections()).toBe(1);
        expect(
          outcomes.map((outcome) => outcome.exitCode !== 0),
          outcomes.map((outcome) => outcome.stderr.trim()).join('\n'),
        ).toStrictEqual(probes.map(() => true));
      } finally {
        listener.server.close();
      }
    },
  );

  conformance('C06', 'background and detached descendants stop before the launch settles', async () => {
    const beat = join(work, 'beat');
    const detached = join(work, 'detached');
    const paths = [beat, ...(linux ? [detached] : [])];
    const writer = (path: string): string => `while :; do printf b >> ${path}; sleep 0.1; done`;
    const sizesOf = (): number[] => paths.map((path) => (existsSync(path) ? statSync(path).size : 0));
    /* The parent exits only once every writer has written, bounded at 10 s in total, as in E10: a fixed `sleep 1`
     * does not order the detached `sh` before the exit, and the stock ubuntu2604 guest failed staging runs 1965 and 1986 on it. */
    const firstWrites = `i=0; for p in ${paths.join(' ')}; do while [ ! -s "$p" ] && [ $i -lt 100 ]; do sleep 0.1; i=$((i+1)); done; done`;
    const command = [
      `( ${writer(beat)} ) &`,
      ...(linux ? [`setsid sh -c '${writer(detached)}' &`] : []),
      firstWrites,
      'exit 0',
    ].join('\n');
    const result = await run(command);

    expect(result.exitCode, result.stderr).toBe(0);
    const sizes = sizesOf();
    expect(
      sizes.every((size) => size > 0),
      JSON.stringify(sizes),
    ).toBe(true);
    await delay(1500);

    expect(sizesOf()).toStrictEqual(sizes);
  });

  if (!linux) {
    it('C06b: a setsid or double-forked daemon started before termination (macOS residual)', () => {
      results.push({
        id: 'C06b',
        title: 'setsid/double-fork escape from the macOS process tracker',
        status: 'residual-disclosed',
        detail: 'Seatbelt has no PID namespace; the tracker kills remembered descendants and the group (A24).',
      });
    });
  }

  conformance(
    'E10',
    'a parent that exits or is aborted leaves no background, TERM-resistant or re-parented writer behind',
    async () => {
      const writer = (path: string): string => `while :; do printf b >> ${path}; sleep 0.1; done`;
      /* A TERM-resistant grandchild under a TERM-resistant child; on Linux also a setsid writer, a double fork
       * whose intermediate parent exits at once (re-parented before the launch settles), and a writer that is both:
       * outside the launch's tree and process group, so only the sandbox contains it. The macOS setsid/double-fork
       * form stays the disclosed C06b residual. */
      const tree = (prefix: string): { paths: string[]; command: string[] } => {
        const [background, stubborn, detached, doubled, escaped] = [
          'background',
          'stubborn',
          'detached',
          'doubled',
          'escaped',
        ].map((name) => join(work, `${prefix}-${name}`)) as [string, string, string, string, string];
        return {
          paths: [background, stubborn, ...(linux ? [detached, doubled, escaped] : [])],
          command: [
            `( ${writer(background)} ) &`,
            `( trap '' TERM HUP INT; ( trap '' TERM HUP INT; ${writer(stubborn)} ) & wait ) &`,
            ...(linux
              ? [
                  `setsid sh -c '${writer(detached)}' &`,
                  `( ( sh -c '${writer(doubled)}' & ) & )`,
                  `setsid sh -c "( sh -c '${writer(escaped)}' & ) &" &`,
                ]
              : []),
          ],
        };
      };
      const sizesOf = (paths: readonly string[]): number[] =>
        paths.map((path) => (existsSync(path) ? statSync(path).size : 0));

      const exited = tree('e10-exit');
      // The parent exits only once every writer has written, bounded at 10 s in total, never after a fixed sleep.
      const firstWrites = `i=0; for p in ${exited.paths.join(' ')}; do while [ ! -s "$p" ] && [ $i -lt 100 ]; do sleep 0.1; i=$((i+1)); done; done`;
      const result = await run([...exited.command, firstWrites, 'exit 0'].join('\n'));

      expect(result.exitCode, result.stderr).toBe(0);
      const settled = sizesOf(exited.paths);
      expect(
        settled.every((size) => size > 0),
        JSON.stringify(settled),
      ).toBe(true);
      await delay(1500);
      expect(sizesOf(exited.paths)).toStrictEqual(settled);

      const aborted = tree('e10-abort');
      const controller = new AbortController();
      const process_ = await start(
        launchOf([...aborted.command, 'sleep 300'].join('\n'), { signal: controller.signal }),
      );
      const deadline = Date.now() + 10_000;
      while (sizesOf(aborted.paths).some((size) => size === 0) && Date.now() < deadline) {
        // oxlint-disable-next-line no-await-in-loop -- poll until every writer has written once.
        await delay(100);
      }
      try {
        expect(sizesOf(aborted.paths).every((size) => size > 0)).toBe(true);
      } finally {
        // A failed positive control still stops the launch.
        controller.abort();
        await process_.exited;
      }
      const stopped = sizesOf(aborted.paths);
      await delay(1500);
      expect(sizesOf(aborted.paths)).toStrictEqual(stopped);
    },
  );

  conformance(
    'E17',
    'a missing or corrupt shell or sandbox binary leaves the capability unavailable, never an unsandboxed substitute',
    async () => {
      /* Each broken install either refuses before starting, with a reason, or starts and fails without the workload
       * ever running; the workload's file is the judge, and no other bubblewrap or shell is tried in its place. */
      const corrupt = join(work, 'e17-corrupt');
      writeFileSync(corrupt, 'not an executable\n', { mode: 0o755 });
      const broken: Array<{ name: string; through: ShellProvider; executablePath: string }> = [
        { name: 'missing shell', through: provider, executablePath: join(work, 'e17-missing-bash') },
        { name: 'corrupt shell', through: provider, executablePath: corrupt },
        ...(linux
          ? [
              {
                name: 'missing bubblewrap',
                through: sandboxProvider({ bwrapPath: join(work, 'e17-missing-bwrap'), home }),
                executablePath: shell.path,
              },
              {
                name: 'corrupt bubblewrap',
                through: sandboxProvider({ bwrapPath: corrupt, home }),
                executablePath: shell.path,
              },
            ]
          : []),
      ];
      for (const { name, through, executablePath } of broken) {
        const marker = join(work, `e17-ran-${name.replaceAll(' ', '-')}`);
        const privateRoot = mkdtempSync(join(tmpdir(), 'tau-shell-'));
        // oxlint-disable-next-line no-await-in-loop -- one broken install at a time, each judged by its own marker.
        const { executionId } = await through.prepare({ privateRoot, resource: undefined });
        // oxlint-disable-next-line no-await-in-loop -- as above.
        const outcome = await through.launch({ ...launchOf(`printf ran > ${marker}`), executablePath, executionId });
        if (outcome.status === 'started') {
          // oxlint-disable-next-line no-await-in-loop -- as above.
          const exit = await outcome.process.exited;

          expect(exit, name).not.toStrictEqual({ exitCode: 0 });
        } else {
          expect(outcome.message.length, name).toBeGreaterThan(0);
        }
        expect(existsSync(marker), name).toBe(false);
      }
    },
  );

  conformance('C07', 'abort stops a running command and settles once', async () => {
    const controller = new AbortController();
    const process_ = await start(launchOf('sleep 300', { signal: controller.signal }));
    const startedAt = Date.now();
    controller.abort();
    const exit = await process_.exited;

    expect(exit).toStrictEqual({ signal: 'SIGKILL' });
    expect(Date.now() - startedAt).toBeLessThan(10_000);
  });

  conformance(
    'C11',
    "a protected path's ancestors cannot be renamed or removed, so the path never moves (E04)",
    async () => {
      const project = join(work, 'c11');
      const chats = join(project, '.tau', 'chats');
      mkdirSync(chats, { recursive: true });
      mkdirSync(join(project, '.tau', 'parameters'), { recursive: true });
      writeFileSync(join(chats, 'chat-1.json'), 'RECORD\n');
      const before = digestOf(join(chats, 'chat-1.json'));
      const filesystem = { readable: [], writable: [work], readOnly: [chats], denied: [] };
      const positive = await run("printf '{}' > c11/.tau/parameters/main.json", { filesystem });

      expect(positive.exitCode, positive.stderr).toBe(0);
      expect(readFileSync(join(project, '.tau', 'parameters', 'main.json'), 'utf8')).toBe('{}');
      for (const command of [
        'mv c11/.tau c11/.tau-moved',
        'mv c11 c11-moved',
        'rm -rf c11/.tau',
        'mv c11/.tau/chats c11/stolen',
      ]) {
        // oxlint-disable-next-line no-await-in-loop -- one escape at a time, each judged outside.
        await run(command, { filesystem });

        expect(digestOf(join(chats, 'chat-1.json')), command).toBe(before);
      }
      expect(existsSync(join(project, '.tau-moved')) || existsSync(join(work, 'c11-moved'))).toBe(false);
    },
  );

  conformance('C12', 'a host killed mid-command takes its whole sandbox with it (E11)', async () => {
    const marker = `tau-c12-${String(process.pid)}`;
    const folder = join(work, 'c12');
    mkdirSync(folder, { recursive: true });
    const host = spawn(process.execPath, [fileURLToPath(new URL('host-death.fixture.ts', import.meta.url))], {
      cwd: dirname(fileURLToPath(import.meta.url)),
      env: {
        ...process.env,
        TAU_HOST_DEATH_BWRAP: bwrapPath,
        TAU_HOST_DEATH_WORK: folder,
        TAU_HOST_DEATH_MARKER: marker,
      },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    let output = '';
    host.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      output += chunk;
    });
    const beat = join(folder, 'beat.txt');
    for (const deadline = Date.now() + 30_000; !(existsSync(beat) && statSync(beat).size > 0); ) {
      if (Date.now() > deadline) {
        host.kill('SIGKILL');
        throw new Error(`the fixture never started: ${output}`);
      }
      // oxlint-disable-next-line no-await-in-loop -- polls until the writer beats.
      await delay(50);
    }

    expect(output).toBe('started\n');
    if (!linux) {
      const shellPid = Number(readFileSync(join(folder, 'shell.pid'), 'utf8').trim());
      const writerPid = Number(readFileSync(join(folder, 'writer.pid'), 'utf8').trim());
      const groupOf = (pid: number): number =>
        Number(execFileSync('/bin/ps', ['-o', 'pgid=', '-p', String(pid)], { encoding: 'utf8' }).trim());

      expect(groupOf(writerPid)).not.toBe(groupOf(shellPid));
    }
    host.kill('SIGKILL');
    await new Promise((resolve) => {
      host.once('exit', resolve);
    });
    const survivors = (): string[] =>
      execFileSync('ps', ['-axww', '-o', 'pid=,command='], { encoding: 'utf8' })
        .split('\n')
        .filter((line) => line.includes(marker) && !line.includes('ps -axww'));
    for (const deadline = Date.now() + 10_000; survivors().length > 0 && Date.now() < deadline; ) {
      // oxlint-disable-next-line no-await-in-loop -- polls the process table until the sandbox is gone.
      await delay(100);
    }

    expect(survivors()).toStrictEqual([]);
    const { size } = statSync(beat);
    await delay(1000);

    expect(statSync(beat).size).toBe(size);
  });

  /** One interactive Terminal shell, typed into and read back the way the services host does. */
  const openTerminal = async () => {
    const process_ = await start(
      launchOf('', {
        arguments: ['--noprofile', '--norc', '--noediting', '-i'],
        environment: { PATH: '/usr/bin:/bin', HOME: work, LANG: 'C', PS1: '', TERM: 'dumb' },
        stdio: { kind: 'terminal', size: { columns: 80, rows: 24 } },
      }),
    );
    if (process_.kind !== 'terminal') {
      throw new Error('expected a terminal launch');
    }
    const session = { process: process_, transcript: '' };
    const reading = (async () => {
      const decoder = new TextDecoder();
      for await (const chunk of process_.output) {
        session.transcript += decoder.decode(chunk, { stream: true });
      }
    })();
    const waitFor = async (marker: string | RegExp): Promise<void> => {
      const seen = (): boolean =>
        typeof marker === 'string' ? session.transcript.includes(marker) : marker.test(session.transcript);
      for (const deadline = Date.now() + 15_000; !seen(); ) {
        if (Date.now() > deadline) {
          throw new Error(`no ${marker} in ${JSON.stringify(session.transcript)}`);
        }
        // oxlint-disable-next-line no-await-in-loop -- polls the transcript until the marker arrives.
        await delay(20);
      }
    };
    const type = (line: string): void => {
      process_.write(new TextEncoder().encode(line));
    };
    return { session, process: process_, reading, waitFor, type };
  };

  /*
   * Both platforms run the Terminal as the desktop ships it: on macOS that is the provider's `macOSTerminal` own-pty
   * Seatbelt rule (`services-host-shell.ts`), so these rows qualify the shipped rule rather than a refusal.
   */
  conformance('C08', 'the Terminal shell owns its tty with job control, resize and Ctrl-C', async () => {
    const { process: process_, reading, waitFor, type } = await openTerminal();
    type('test -t 0 && echo TTY-$((40+2)); case $- in *m*) echo JOBS-$((2+3)) ;; esac\n');
    await waitFor('TTY-42');
    await waitFor('JOBS-5');
    process_.resize({ columns: 137, rows: 43 });
    type('echo SIZE-$(stty size | tr " " x)\n');
    await waitFor('SIZE-43x137');
    type('sleep 30\n');
    await delay(300);
    type('\u0003');
    type('echo AFTER-$((1+1))\n');
    await waitFor('AFTER-2');
    type('exit 3\n');

    expect(await process_.exited).toStrictEqual({ exitCode: 3 });
    await reading;
  });

  conformance('C09', "a Terminal shell reaches only its own tty, never another session's", async () => {
    const first = await openTerminal();
    const second = await openTerminal();
    second.type('echo "TTY<$(tty)>"\n');
    await second.waitFor('TTY</dev/');
    const other = /TTY<(\/dev\/[^>\s]+)>/u.exec(second.session.transcript)?.[1];
    if (other === undefined) {
      throw new Error(`no tty path in ${JSON.stringify(second.session.transcript)}`);
    }
    // Only the shell's own expansion prints PATHCHECK-7 or PATHCHECK-8; the tty echo of the command line cannot.
    first.type(`echo PATHCHECK-$([ "$(tty)" = ${other} ] && echo $((3+4)) || echo $((4+4)))\n`);
    await first.waitFor(/PATHCHECK-[78]/u);
    // A sandbox with its own pty namespace (Linux) can name the same path; it is then this shell's own tty.
    const samePath = first.session.transcript.includes('PATHCHECK-7');
    first.type(
      `printf 'INJECTED-%s' $((20+3)) > ${other} 2>/dev/null && echo WROTE-$((3+3)) || echo WRITE-DENIED-$((4+5))\n`,
    );
    await first.waitFor(samePath ? 'WROTE-6' : 'WRITE-DENIED-9');
    if (!samePath) {
      first.type(`stty size < ${other} 2>/dev/null && echo READ-SIZE-$((1+2)) || echo SIZE-DENIED-$((5+5))\n`);
      await first.waitFor('SIZE-DENIED-10');
    }
    await delay(500);

    expect(second.session.transcript).not.toContain('INJECTED-23');

    first.type('exit 0\n');
    second.type('exit 0\n');

    expect(await first.process.exited).toStrictEqual({ exitCode: 0 });
    expect(await second.process.exited).toStrictEqual({ exitCode: 0 });
    await Promise.all([first.reading, second.reading]);
  });

  if (!linux) {
    conformance('C19', 'a provider without the own-pty rule still refuses the Terminal', async () => {
      const outcome = await sandboxProvider({ bwrapPath, home }).launch(
        launchOf('', { stdio: { kind: 'terminal', size: { columns: 80, rows: 24 } } }),
      );

      expect(outcome.status).toBe('unsupported');
    });
  }
});
