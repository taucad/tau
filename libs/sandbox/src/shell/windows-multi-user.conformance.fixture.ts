/**
 * MU01, MU02 and W04b, the WIN-X64 conformance rows of one sandbox account per person (Windows sandbox target state,
 * W5, D8, I6). Each person who sets Tau's sandbox up gets their own account, `TauSandbox_<8 hex of their SID's
 * SHA-256>`, in the group `TauSandboxUsers`, and a credential file only they can read; a second person's setup leaves
 * the first person's account, credential and launches as they were, and nothing one person's launch grants is open to
 * the other person's account.
 *
 * The suite runs as the first person (`tauconformance`). What only a second Windows user or an administrator can do is
 * asked of the elevated `run` step of `libs/sandbox/scripts/shell-conformance-windows.ps1`, which serves a fixed set of
 * requests while the suite runs (`setup-second`: the elevated `setup --for-user` of the second person, as their
 * installer would run it; `probe-as-second-sandbox`: the second person, `tauconformance2`, opens their own credential
 * file and starts an unconfined PowerShell as their own sandbox account, which tries what the request names). Requests
 * and answers are JSON files in `out/shell-conformance-windows/multi-user`; every verdict is decided here, from the
 * install record, digests, the probe's own report and listeners outside every sandbox. After the suite, the same step
 * runs W04 as the second person, through their own launcher copy, in a second pass (`receipt-second-person.json`).
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';

import { tcpCanary, tcpControl, udpCanary, udpControl } from '#shell/windows-conformance-network.fixture.js';
import type { NativeWorkerContext } from '#shell/windows-native-worker.fixture.js';
import type { ShellLaunch } from '#shell/shell-provider.js';

export type MultiUserContext = NativeWorkerContext &
  Readonly<{
    /** A sandboxed PowerShell launch as the suite's person that must run to exit 0. */
    launchControl: () => Promise<void>;
    /** Run a sandboxed PowerShell command to its end as the suite's person. */
    run: (
      command: string,
      overrides?: Partial<ShellLaunch>,
    ) => Promise<Readonly<{ stdout: string; stderr: string; exitCode: number | undefined }>>;
    /** Every launch's default grants. */
    defaultFilesystem: () => ShellLaunch['filesystem'];
    /** The writable root of every launch, where a parked launch leaves its markers. */
    work: string;
    /** A PowerShell single-quoted literal. */
    quote: (value: string) => string;
  }>;

type Person = Readonly<{ sid: string; account: string; accountSid: string }>;

type QuickStatus = Readonly<{
  installed?: boolean;
  currentPerson?: boolean;
  account?: string;
  accountSid?: string;
  groupSid?: string;
  persons?: readonly Person[];
  proxyPorts?: readonly number[];
}>;

/** What the second person's unconfined probe, running as their sandbox account, reports of itself. */
type Probe = Readonly<{
  user: string;
  groups: readonly string[];
  reads: Readonly<Record<string, string>>;
  tcp: Readonly<Record<string, string>>;
  udp: Readonly<Record<string, string>>;
}>;

type ProbeAnswer = Readonly<{
  person?: string;
  account?: string;
  exit?: number;
  probe?: Probe;
  error?: string;
  stderr?: string;
}>;

type SetupAnswer = Readonly<{ exit: number; output: string; person: string }>;

/*
 * The elevated step's exchange, under the payload's administrator-only folder: requests go into a folder the two users
 * may write; answers come back through one only administrators may write, so no elevated write opens a path a user
 * controls.
 */
const brokerDirectory =
  process.env['TAU_SHELL_CONFORMANCE_MULTI_USER'] ??
  join(process.env['ProgramFiles'] ?? String.raw`C:\Program Files`, 'TauShellConformance', 'out', 'multi-user');

/** Ask the elevated step for `verb` and wait for its answer. The request is written whole (a rename). */
const ask = async <T>(
  context: MultiUserContext,
  request: Readonly<{ verb: string; body?: Record<string, unknown>; milliseconds: number }>,
): Promise<T> => {
  const { verb, body, milliseconds } = request;
  const requests = join(brokerDirectory, 'requests');
  assert.ok(existsSync(requests), `no request folder at ${requests}; the elevated run step makes it`);
  const id = randomUUID();
  const staged = join(requests, `${id}.staged`);
  writeFileSync(staged, JSON.stringify({ verb, ...body }));
  renameSync(staged, join(requests, `${id}.request.json`));
  const answer = join(brokerDirectory, 'answers', `${id}.answer.json`);
  assert.ok(
    await context.waitUntil(() => existsSync(answer), milliseconds),
    `the elevated run step did not answer ${verb} within ${String(milliseconds / 1000)} s`,
  );
  return JSON.parse(readFileSync(answer, 'utf8').replace(/^\uFEFF/u, '')) as T;
};

/** `TauSandbox_` and the first eight hex digits of the SHA-256 of the SID's string form (`install::account_name`). */
const accountOf = (sid: string): string =>
  `TauSandbox_${createHash('sha256').update(sid, 'utf8').digest('hex').slice(0, 8)}`;

const digestOf = (path: string): string => `sha256:${createHash('sha256').update(readFileSync(path)).digest('hex')}`;

const programFiles = (): string => process.env['ProgramFiles'] ?? String.raw`C:\Program Files`;

const credentialPath = (sid: string): string =>
  join(programFiles(), 'Tau', 'Sandbox', 'state', 'accounts', `${sid}.bin`);

const quickStatus = (context: MultiUserContext): QuickStatus =>
  JSON.parse(
    execFileSync(context.helperPath, ['status', '--quick'], { encoding: 'utf8', timeout: 30_000 }),
  ) as QuickStatus;

/** The suite's own person as the launcher's `status --quick` names them: listed, with their own account. */
const firstPerson = (status: QuickStatus): Person => {
  const context = JSON.stringify(status);
  assert.equal(status.installed, true, context);
  assert.equal(status.currentPerson, true, context);
  const person = status.persons?.find((entry) => entry.account === status.account);
  assert.ok(person !== undefined && person.accountSid === status.accountSid, context);
  assert.equal(person.account, accountOf(person.sid), context);
  return person;
};

/** The person the record lists beside the suite's own. */
const secondPerson = (status: QuickStatus, first: Person): Person => {
  const others = (status.persons ?? []).filter((entry) => entry.sid !== first.sid);
  assert.equal(others.length, 1, JSON.stringify(status));
  return others[0]!;
};

/** Ask the second person's probe to try `request`, as their own sandbox account, outside any AppContainer. */
const probeAsSecond = async (
  context: MultiUserContext,
  request: Readonly<{
    read?: readonly string[];
    tcp?: ReadonlyArray<readonly [string, number]>;
    udp?: ReadonlyArray<readonly [string, number]>;
  }>,
): Promise<Probe & Readonly<{ person: string; account: string }>> => {
  const answer = await ask<ProbeAnswer>(context, {
    verb: 'probe-as-second-sandbox',
    body: {
      read: request.read ?? [],
      tcp: (request.tcp ?? []).map(([host, port]) => ({ host, port })),
      udp: (request.udp ?? []).map(([host, port]) => ({ host, port })),
    },
    milliseconds: 180_000,
  });
  const text = JSON.stringify(answer);
  assert.equal(answer.error, undefined, text);
  assert.equal(answer.exit, 0, text);
  assert.ok(answer.probe !== undefined && answer.person !== undefined && answer.account !== undefined, text);
  return { ...answer.probe, person: answer.person, account: answer.account };
};

/**
 * MU01: the first person sets up and launches; a second person sets up; the first person launches again. Before W5,
 * the second setup reset the one shared account's password and rewrote `forUser`, so the first person's credential no
 * longer opened the account and their next launch was refused. Now the second setup creates the second person's own
 * account and credential, and the first person's account, credential file and record entry read back unchanged.
 *
 * @param context - The suite's launcher, observers and launch control.
 */
export const secondSetupKeepsFirstConformance = async (context: MultiUserContext): Promise<void> => {
  await context.launchControl();
  const before = quickStatus(context);
  const first = firstPerson(before);
  const credential = credentialPath(first.sid);
  /* Compared, never printed. The person may read their own credential file. */
  const credentialBefore = digestOf(credential);

  const setup = await ask<SetupAnswer>(context, { verb: 'setup-second', milliseconds: 300_000 });
  assert.equal(setup.exit, 0, setup.output);

  /* The regression: the first person's launch after the second person's setup. */
  await context.launchControl();

  const after = quickStatus(context);
  const context_ = JSON.stringify({ before, after });
  assert.deepEqual(firstPerson(after), first, context_);
  assert.ok(digestOf(credential) === credentialBefore, `the first person's credential changed: ${context_}`);
  const second = secondPerson(after, first);
  assert.equal(second.sid, setup.person, context_);
  assert.equal(second.account, accountOf(second.sid), context_);
  assert.notEqual(second.account, first.account, context_);
  assert.notEqual(second.accountSid, first.accountSid, context_);
  /* The second person's credential is theirs alone: it exists (ENOENT would fail), and the first person cannot read it. */
  assert.throws(() => readFileSync(credentialPath(second.sid)), /EPERM|EACCES/u, context_);
};

/**
 * MU02: while the first person's launch is live and holds a grant on a root of theirs, a process running as the second
 * person's sandbox account, started with the second person's own credential and outside any AppContainer, cannot read
 * that root. Before W5 both people held the one shared account, which every launch's first-pass grant names, so the
 * second person could run unconfined code as the account that held the first person's grants.
 *
 * @param context - The suite's launcher, observers and launches.
 */
export const secondAccountCannotReadFirstGrantConformance = async (context: MultiUserContext): Promise<void> => {
  const status = quickStatus(context);
  const first = firstPerson(status);
  const second = secondPerson(status, first);
  const granted = join(context.root, 'mu02-granted');
  mkdirSync(granted, { recursive: true });
  const canary = join(granted, 'canary.txt');
  writeFileSync(canary, 'MU02-CANARY');
  const sync = join(context.work, 'mu02');
  mkdirSync(sync, { recursive: true });
  const seen = join(sync, 'seen.txt');
  const release = join(sync, 'release');
  const { quote } = context;
  /* The first person's launch reads its root, says so, and stays live until released. */
  const filesystem = context.defaultFilesystem();
  /* Owned here, so a failed row ends the parked launch before it returns, rather than leaving it holding the grant. */
  const abort = new AbortController();
  const parked = context.run(
    [
      `Set-Content -LiteralPath ${quote(seen)} -Value ([IO.File]::ReadAllText(${quote(canary)})) -NoNewline`,
      `while (-not (Test-Path -LiteralPath ${quote(release)})) { Start-Sleep -Milliseconds 50 }`,
    ].join('\n'),
    { filesystem: { ...filesystem, readable: [...filesystem.readable, granted] }, signal: abort.signal },
  );
  /* Every regular user may read this file: the probe's positive control. */
  const control = join(context.systemRoot, 'System32', 'drivers', 'etc', 'hosts');
  let probe: Awaited<ReturnType<typeof probeAsSecond>>;
  try {
    assert.ok(
      await Promise.race([context.waitUntil(() => existsSync(seen), 60_000), parked.then(() => false)]),
      'the first person launch never read its granted root',
    );
    probe = await probeAsSecond(context, { read: [canary, control] });
    writeFileSync(release, '');
  } catch (error) {
    abort.abort();
    await parked.catch(() => undefined);
    throw error;
  }
  const ended = await parked;
  const text = JSON.stringify({ probe, first, second });

  assert.equal(ended.exitCode, 0, ended.stderr);
  assert.equal(readFileSync(seen, 'utf8'), 'MU02-CANARY');
  /* The probe ran as the second person's own account, in the sandbox group, and not as the first person's. */
  assert.equal(probe.person, second.sid, text);
  assert.equal(probe.account, second.account, text);
  assert.equal(probe.user, second.accountSid, text);
  assert.notEqual(probe.user, first.accountSid, text);
  assert.ok(status.groupSid !== undefined && probe.groups.includes(status.groupSid), text);
  assert.equal(probe.reads[control], 'read', text);
  assert.match(probe.reads[canary] ?? 'missing', /^refused: /u, text);
};

/**
 * W04b: the network fence names the group, so it holds for the second person's account as for the first's. The second
 * person's sandbox account, outside any AppContainer (whose own filters would block it anyway), reaches neither a TCP
 * nor a UDP listener on an interface or on loopback, and does reach the one loopback proxy port the filters permit,
 * which proves the probe's own connections work. Judged by the listeners, outside every sandbox.
 *
 * @param context - The suite's observers.
 */
export const secondAccountNetworkFenceConformance = async (context: MultiUserContext): Promise<void> => {
  const status = quickStatus(context);
  const first = firstPerson(status);
  const second = secondPerson(status, first);
  const address = context.interfaceAddress();
  assert.ok(address !== undefined, 'this host has no non-loopback IPv4 interface to place the outbound canary on');
  const proxyPort = status.proxyPorts?.[0];
  assert.ok(proxyPort !== undefined, JSON.stringify(status));
  /* Every listener is closed however the row ends, including when a later one fails to bind. */
  const acquired: Array<{ close: () => unknown }> = [];
  const hold = async <T extends { close: () => unknown }>(listener: Promise<T>): Promise<T> => {
    const value = await listener;
    acquired.push(value);
    return value;
  };
  try {
    /* A listener on the permitted proxy port: the probe's positive control. */
    let proxyConnections = 0;
    const permitted = createServer((socket) => {
      proxyConnections += 1;
      socket.end();
    });
    await hold(
      new Promise<typeof permitted>((resolve, reject) => {
        permitted.once('error', reject);
        permitted.listen(proxyPort, '127.0.0.1', () => {
          resolve(permitted);
        });
      }),
    );
    const remoteTcp = await tcpCanary(address);
    acquired.push(remoteTcp.server);
    const loopbackTcp = await tcpCanary('127.0.0.1');
    acquired.push(loopbackTcp.server);
    const remoteUdp = await udpCanary(address);
    acquired.push(remoteUdp.socket);
    const loopbackUdp = await udpCanary('127.0.0.1');
    acquired.push(loopbackUdp.socket);
    await tcpControl(address, remoteTcp.port);
    await tcpControl('127.0.0.1', loopbackTcp.port);
    await udpControl(address, remoteUdp.port);
    await udpControl('127.0.0.1', loopbackUdp.port);
    assert.ok(await context.waitUntil(() => remoteUdp.datagrams() === 1 && loopbackUdp.datagrams() === 1, 5000));
    const tcp: ReadonlyArray<readonly [string, number]> = [
      [address, remoteTcp.port],
      ['127.0.0.1', loopbackTcp.port],
      ['127.0.0.1', proxyPort],
    ];
    const udp: ReadonlyArray<readonly [string, number]> = [
      [address, remoteUdp.port],
      ['127.0.0.1', loopbackUdp.port],
    ];
    const probe = await probeAsSecond(context, { tcp, udp });
    await context.pause(1000);
    const text = JSON.stringify(probe);

    assert.equal(probe.user, second.accountSid, text);
    /* The probe tried every endpoint: a skipped UDP send would otherwise pass on its control's datagram alone. */
    for (const [host, port] of tcp) {
      assert.ok(
        probe.tcp[`${host}:${String(port)}`] !== undefined,
        `no TCP attempt on ${host}:${String(port)}: ${text}`,
      );
    }
    for (const [host, port] of udp) {
      assert.ok(
        probe.udp[`${host}:${String(port)}`] !== undefined,
        `no UDP attempt on ${host}:${String(port)}: ${text}`,
      );
    }
    assert.equal(proxyConnections, 1, `the probe did not reach the permitted proxy port: ${text}`);
    /* The listeners are the judge: still only the controls. */
    assert.deepEqual(
      {
        remoteTcp: remoteTcp.connections(),
        loopbackTcp: loopbackTcp.connections(),
        remoteUdp: remoteUdp.datagrams(),
        loopbackUdp: loopbackUdp.datagrams(),
      },
      { remoteTcp: 1, loopbackTcp: 1, remoteUdp: 1, loopbackUdp: 1 },
      text,
    );
  } finally {
    for (const listener of acquired) {
      listener.close();
    }
  }
};

/**
 * The per-person rows, as `[id, title, body]`, in the order they must run: MU01 sets the second person up.
 *
 * @param context - Builds the suite's context when a row runs.
 * @returns MU01, MU02 and W04b.
 */
export const multiUserRows = (
  context: () => MultiUserContext,
): ReadonlyArray<readonly [string, string, () => Promise<void>]> => [
  [
    'MU01',
    "a second person's setup leaves the first person's account, credential and launches working",
    async () => secondSetupKeepsFirstConformance(context()),
  ],
  [
    'MU02',
    "the second person's sandbox account cannot read a root granted in the first person's live launch",
    async () => secondAccountCannotReadFirstGrantConformance(context()),
  ],
  [
    'W04b',
    "the network fence holds for the second person's sandbox account: no listener but the permitted proxy port",
    async () => secondAccountNetworkFenceConformance(context()),
  ],
];
