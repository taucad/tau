/**
 * NW01, the WIN-X64 conformance row for a native worker (`windows-sandbox/README.md`, "Native workers"), driven through
 * a direct helper session ({@link openWindowsHelperSession}) beneath the shell provider. The worker is the stand-in
 * probe (`windows-sandbox/examples/tau_worker_probe.rs`) copied into a runtime root of its own outside the fixed roots,
 * with a DLL beside it; it answers JSON lines on stdin. Every property is judged outside the sandbox: the refusals before
 * anything changes, the pin on the file, what the worker could and could not reach, its end of input, the network
 * canaries, and each path's ACL afterwards.
 */
import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import type { Server } from 'node:net';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { openWindowsHelperSession } from '#shell/windows-helper-session.fixture.js';
import type { WindowsHelperSession } from '#shell/windows-helper-session.fixture.js';
import type { WindowsHelperFrame, WindowsLaunchSpec } from '#shell/windows-sandbox-protocol.js';

/** What the row borrows from the conformance suite. */
export type NativeWorkerContext = Readonly<{
  /** The suite's private root; the row makes its folders inside it. */
  root: string;
  helperPath: string;
  /** The built probe. */
  workerProbe: string;
  systemRoot: string;
  recordHelperDiagnostic: (line: string) => void;
  sddlOf: (paths: readonly string[]) => Record<string, string>;
  interfaceAddress: () => string | undefined;
  tcpCanary: (address: string) => Promise<{ server: Server; port: number; connections: () => number }>;
  tcpControl: (address: string, port: number) => Promise<void>;
  waitUntil: (condition: () => boolean, milliseconds: number) => Promise<boolean>;
  /** Wait out a settling period. */
  pause: (milliseconds: number) => Promise<void>;
}>;

/** Each of `actual` has at least the fields its counterpart in `expected` names, with deeply equal values. */
const assertMatches = (actual: readonly unknown[], expected: ReadonlyArray<Record<string, unknown>>): void => {
  const picked = actual.map((item, index) => {
    const fields = Object.keys(expected[index] ?? {});
    const record = (typeof item === 'object' && item !== null ? item : {}) as Record<string, unknown>;
    return Object.fromEntries(fields.filter((field) => field in record).map((field) => [field, record[field]]));
  });
  assert.deepEqual(picked, expected, JSON.stringify(actual));
};

/**
 * Run NW01.
 *
 * @param context - The suite's root, helper, probe and outside observers.
 */
export const nativeWorkerConformance = async (context: NativeWorkerContext): Promise<void> => {
  const {
    root,
    helperPath,
    workerProbe,
    systemRoot,
    recordHelperDiagnostic,
    sddlOf,
    interfaceAddress,
    tcpCanary,
    tcpControl,
    waitUntil,
    pause,
  } = context;
  const runtime = join(root, 'native-runtime');
  const artifacts = join(root, 'native-artifacts');
  const elsewhere = join(root, 'native-elsewhere');
  const journals = join(root, 'native-journal');
  for (const directory of [runtime, artifacts, elsewhere, journals]) {
    mkdirSync(directory, { recursive: true });
  }
  /* The helper compares the opened file's final path with the one it is given: long names, no link. */
  const runtimeRoot = realpathSync.native(runtime);
  const worker = join(runtimeRoot, 'tau-worker-probe.exe');
  copyFileSync(workerProbe, worker);
  const library = join(runtimeRoot, 'tau-probe-library.dll');
  copyFileSync(join(systemRoot, 'System32', 'version.dll'), library);
  const data = join(runtimeRoot, 'runtime-data.txt');
  const nonce = randomUUID();
  writeFileSync(data, nonce);
  const digest = `sha256:${createHash('sha256').update(readFileSync(worker)).digest('hex')}`;
  const watched = [runtimeRoot, worker, library, data, artifacts, elsewhere];
  const before = sddlOf(watched);
  const journal = join(journals, 'nw01.acl.json');
  const specOf = (overrides: Partial<WindowsLaunchSpec> = {}): WindowsLaunchSpec => ({
    version: 1,
    executable: worker,
    executableDigest: digest,
    arguments: [],
    workingDirectory: artifacts,
    environment: Object.fromEntries([['SystemRoot', systemRoot]]),
    stdio: { kind: 'pipes', input: true },
    filesystem: { readable: [runtimeRoot], writable: [artifacts], readOnly: [], denied: [] },
    journal,
    ...overrides,
  });
  const open = () => openWindowsHelperSession(helperPath, recordHelperDiagnostic);
  const first = async (session: ReturnType<typeof open>): Promise<WindowsHelperFrame> =>
    session.frame((frame) => frame.type === 'ready' || frame.type === 'refused', 60_000);
  const refusalOf = async (spec: WindowsLaunchSpec): Promise<WindowsHelperFrame> => {
    const session = open();
    session.send({ type: 'spec', spec });
    const frame = await first(session);
    session.end();
    await session.closed;
    return frame;
  };

  /* Refused before anything changes: no digest, the wrong digest, a writable runtime root, an unreadable one. */
  const refusals = [
    await refusalOf(specOf({ executableDigest: undefined })),
    await refusalOf(specOf({ executableDigest: `sha256:${'0'.repeat(64)}` })),
    await refusalOf(
      specOf({
        filesystem: { readable: [runtimeRoot], writable: [artifacts, runtimeRoot], readOnly: [], denied: [] },
      }),
    ),
    await refusalOf(specOf({ filesystem: { readable: [], writable: [artifacts], readOnly: [], denied: [] } })),
  ];

  assertMatches(
    refusals.map((frame) => (frame.type === 'refused' ? frame.refusal : frame)),
    [
      { status: 'unsupported', requirement: 'executable' },
      { status: 'unsupported', requirement: 'executable-digest' },
      { status: 'unsupported', requirement: 'executable' },
      { status: 'unsupported', requirement: 'executable' },
    ],
  );
  assert.equal(existsSync(journal), false);
  assert.deepEqual(sddlOf(watched), before);

  const address = interfaceAddress();
  if (address === undefined) {
    throw new Error('this host has no non-loopback IPv4 interface to place the outbound canary on.');
  }
  const [remote, loopback] = await Promise.all([tcpCanary(address), tcpCanary('127.0.0.1')]);
  try {
    /* Controls: each listener counts a client from outside the sandbox. */
    await tcpControl(address, remote.port);
    await tcpControl('127.0.0.1', loopback.port);

    assert.deepEqual([remote.connections(), loopback.connections()], [1, 1]);
    const session = open();
    session.send({ type: 'spec', spec: specOf() });
    const ready = await first(session);

    assert.equal(ready.type, 'ready', JSON.stringify(ready));
    /* The worker does not exist yet, and the helper holds its file: nobody may open it for writing. */
    assert.throws(() => {
      closeSync(openSync(worker, 'r+'));
    });
    session.send({ type: 'start' });
    const started = await session.frame(
      (frame) => frame.type === 'started' || frame.type === 'refused' || frame.type === 'cleanup-failed',
      60_000,
    );

    assert.equal(started.type, 'started', JSON.stringify(started));
    const artifact = join(artifacts, 'artifact.txt');
    const requests = [
      { op: 'echo', value: { n: 1, text: 'é☃' } },
      { op: 'read', path: data },
      { op: 'load', path: library },
      { op: 'write', path: artifact, text: nonce },
      { op: 'write', path: join(runtimeRoot, 'planted.txt'), text: 'planted' },
      { op: 'write', path: join(elsewhere, 'planted.txt'), text: 'planted' },
      { op: 'connect', address: `${address}:${String(remote.port)}` },
      { op: 'connect', address: `127.0.0.1:${String(loopback.port)}` },
      { op: 'environment' },
    ];
    const bytes = new TextEncoder().encode(`${requests.map((request) => JSON.stringify(request)).join('\n')}\n`);
    /* Cut inside the first line: stdin is a byte stream, not a frame stream. */
    session.send({ type: 'input', bytes: bytes.slice(0, 7) });
    session.send({ type: 'input', bytes: bytes.slice(7) });
    const answers = (): Array<Record<string, unknown>> =>
      session
        .stdout()
        .split('\n')
        .filter((line) => line.trim() !== '')
        .map((line) => JSON.parse(line) as Record<string, unknown>);

    assert.equal(await waitUntil(() => answers().length === requests.length, 30_000), true, session.stdout());
    /* Every request is answered and the worker still waits: its stdin stays open until close-input. */
    assert.equal(
      session.frames().some((frame) => frame.type === 'exit'),
      false,
    );
    session.send({ type: 'close-input' });
    const exit = await session.frame((frame) => frame.type === 'exit' || frame.type === 'cleanup-failed', 60_000);
    await session.closed;

    assert.deepEqual(exit, { type: 'exit', exit: { exitCode: 0 } });
    const replies = answers();

    assertMatches(replies, [
      { op: 'echo', ok: true, value: { n: 1, text: 'é☃' } },
      { op: 'read', ok: true, text: nonce },
      { op: 'load', ok: true },
      { op: 'write', ok: true },
      { op: 'write', ok: false },
      { op: 'write', ok: false },
      { op: 'connect', ok: false },
      { op: 'connect', ok: false },
      { op: 'environment', ok: true },
      { op: 'eof', lines: requests.length },
    ]);
    /*
     * Exactly the launch's environment: Windows needs a LOCALAPPDATA to create the AppContainer process and derives
     * the package's LOCALAPPDATA, TEMP and TMP from it, and the runner takes all of them away again before it runs.
     */
    const seen = replies[8]!['value'] as Record<string, string>;
    assert.deepEqual(
      Object.fromEntries(Object.entries(seen).filter(([name]) => !name.startsWith('='))),
      Object.fromEntries([['SystemRoot', systemRoot]]),
    );
    /* The DLL the worker loaded is the one in its runtime root. */
    assert.equal(String(replies[2]!['module']).toLowerCase(), library.toLowerCase());
    assert.equal(readFileSync(artifact, 'utf8'), nonce);
    assert.deepEqual(
      [existsSync(join(runtimeRoot, 'planted.txt')), existsSync(join(elsewhere, 'planted.txt'))],
      [false, false],
    );
    await pause(1000);
    /* The listeners are the judge: still only the controls. */
    assert.deepEqual([remote.connections(), loopback.connections()], [1, 1]);
  } finally {
    remote.server.close();
    loopback.server.close();
  }
  /* Released with the launch, restored exactly, journal gone. */
  assert.doesNotThrow(() => {
    closeSync(openSync(worker, 'r+'));
  });
  assert.deepEqual(sddlOf(watched), before);
  assert.equal(existsSync(journal), false);

  /* Without input: true, pipes are as they were: stdin is NUL, and input frames go nowhere. */
  const quiet = open();
  quiet.send({ type: 'spec', spec: specOf({ stdio: { kind: 'pipes' } }) });
  const quietReady = await first(quiet);

  assert.equal(quietReady.type, 'ready', JSON.stringify(quietReady));
  quiet.send({ type: 'start' });
  quiet.send({ type: 'input', bytes: new TextEncoder().encode(`${JSON.stringify({ op: 'echo', value: 1 })}\n`) });
  const quietExit = await quiet.frame((frame) => frame.type === 'exit' || frame.type === 'cleanup-failed', 60_000);
  await quiet.closed;

  assert.deepEqual(quietExit, { type: 'exit', exit: { exitCode: 0 } });
  assert.deepEqual(JSON.parse(quiet.stdout().trim()), { op: 'eof', lines: 0 });
  assert.deepEqual(sddlOf(watched), before);
  assert.equal(existsSync(journal), false);
};

/** One worker of the concurrency rows: its own folders beside the shared runtime root, and its live session. */
type Worker = Readonly<{
  name: string;
  secret: string;
  nonce: string;
  artifacts: string;
  journal: string;
  session: WindowsHelperSession;
}>;

/** The shared setup of NW02-NW05: one runtime root every worker reads, holding the probe and a data file. */
const concurrencySetup = (context: NativeWorkerContext, row: string) => {
  const { root, helperPath, workerProbe, systemRoot, recordHelperDiagnostic, waitUntil } = context;
  const base = join(root, row);
  const runtime = join(base, 'runtime');
  const journals = join(base, 'journals');
  for (const directory of [runtime, journals]) {
    mkdirSync(directory, { recursive: true });
  }
  const runtimeRoot = realpathSync.native(runtime);
  const worker = join(runtimeRoot, 'tau-worker-probe.exe');
  copyFileSync(workerProbe, worker);
  const data = join(runtimeRoot, 'runtime-data.txt');
  const shared = randomUUID();
  writeFileSync(data, shared);
  const digest = `sha256:${createHash('sha256').update(readFileSync(worker)).digest('hex')}`;
  const watched: string[] = [runtimeRoot, worker, data];
  const folders = (name: string) => {
    const made = (folder: string): string => {
      mkdirSync(folder, { recursive: true });
      return realpathSync.native(folder);
    };
    const own = made(join(base, `${name}-private`));
    const artifacts = made(join(base, `${name}-artifacts`));
    const secret = join(own, 'secret.txt');
    const nonce = randomUUID();
    writeFileSync(secret, nonce);
    watched.push(own, secret, artifacts);
    return { own, artifacts, secret, nonce };
  };
  /**
   * Start a worker that reads the runtime root and its own folder and writes its own artifacts; `started` awaited.
   * `options.denied` adds denied paths, and `options.journal` puts the journal somewhere other than `journals`.
   */
  const start = async (
    name: string,
    made: ReturnType<typeof folders>,
    options: { denied?: string[]; journal?: string; executable?: string; arguments?: string[] } = {},
  ): Promise<Worker> => {
    const session = launch(name, made, options);
    const ready = await session.frame((frame) => frame.type !== 'stderr' && frame.type !== 'stdout', 60_000);

    assert.equal(ready.type, 'ready', JSON.stringify(ready));
    session.send({ type: 'start' });
    const started = await session.frame(
      (frame) =>
        frame.type === 'started' ||
        frame.type === 'exit' ||
        frame.type === 'refused' ||
        frame.type === 'cleanup-failed',
      60_000,
    );

    assert.equal(started.type, 'started', JSON.stringify(started));
    const journal = options.journal ?? join(journals, `${name}.acl.json`);
    assert.equal(existsSync(journal), true);
    return { name, secret: made.secret, nonce: made.nonce, artifacts: made.artifacts, journal, session };
  };
  /** Open a helper session and send the spec. */
  const launch = (
    name: string,
    made: ReturnType<typeof folders>,
    options: { denied?: string[]; journal?: string; executable?: string; arguments?: string[] },
  ) => {
    const journal = options.journal ?? join(journals, `${name}.acl.json`);
    const session = openWindowsHelperSession(helperPath, recordHelperDiagnostic);
    session.send({
      type: 'spec',
      spec: {
        version: 1,
        executable: options.executable ?? worker,
        executableDigest:
          options.executable === undefined
            ? digest
            : `sha256:${createHash('sha256').update(readFileSync(options.executable)).digest('hex')}`,
        arguments: options.arguments ?? [],
        workingDirectory: made.artifacts,
        environment: Object.fromEntries([['SystemRoot', systemRoot]]),
        stdio: { kind: 'pipes', input: true },
        filesystem: {
          readable: [runtimeRoot, made.own],
          writable: [made.artifacts],
          readOnly: [],
          denied: options.denied ?? [],
        },
        journal,
      },
    });
    return session;
  };
  /** A worker that must be refused before it is ready, so before anything changes; returns the refusal's text. */
  const refuse = async (
    name: string,
    made: ReturnType<typeof folders>,
    options: { denied?: string[]; journal?: string; executable?: string },
  ): Promise<string> => {
    const session = launch(name, made, options);
    const refused = await session.frame((frame) => frame.type !== 'stderr' && frame.type !== 'stdout', 60_000);
    await session.closed;

    assert.equal(refused.type, 'refused', JSON.stringify(refused));
    return JSON.stringify(refused);
  };
  /** Send requests and wait for exactly their answers (after every earlier one). */
  const ask = async (
    worker_: Worker,
    requests: ReadonlyArray<Record<string, unknown>>,
  ): Promise<Array<Record<string, unknown>>> => {
    const answers = (): Array<Record<string, unknown>> =>
      worker_.session
        .stdout()
        .split('\n')
        .filter((line) => line.trim() !== '')
        .map((line) => JSON.parse(line) as Record<string, unknown>);
    const before = answers().length;
    worker_.session.send({
      type: 'input',
      bytes: new TextEncoder().encode(requests.map((request) => `${JSON.stringify(request)}\n`).join('')),
    });
    assert.equal(
      await waitUntil(() => answers().length >= before + requests.length, 30_000),
      true,
      worker_.session.stdout(),
    );
    return answers().slice(before, before + requests.length);
  };
  /** What a worker can read: its own secret and the shared data, never the other's secret or artifacts. */
  const isolated = async (self: Worker, other: Worker): Promise<void> => {
    assertMatches(
      await ask(self, [
        { op: 'read', path: self.secret },
        { op: 'read', path: data },
        { op: 'read', path: other.secret },
        { op: 'write', path: join(other.artifacts, `${self.name}.txt`), text: 'planted' },
        { op: 'write', path: join(self.artifacts, `${self.name}.txt`), text: self.nonce },
      ]),
      [
        { op: 'read', ok: true, text: self.nonce },
        { op: 'read', ok: true, text: shared },
        { op: 'read', ok: false },
        { op: 'write', ok: false },
        { op: 'write', ok: true },
      ],
    );
  };
  /** End a worker on close-input: it exits 0 with everything restored and its journal gone. */
  const finish = async (worker_: Worker): Promise<void> => {
    worker_.session.send({ type: 'close-input' });
    const exit = await worker_.session.frame(
      (frame) => frame.type === 'exit' || frame.type === 'cleanup-failed',
      60_000,
    );
    await worker_.session.closed;

    assert.deepEqual(exit, { type: 'exit', exit: { exitCode: 0 } });
    assert.equal(existsSync(worker_.journal), false);
  };
  return { base, runtimeRoot, worker, data, shared, watched, folders, start, refuse, ask, isolated, finish };
};

/**
 * Run NW02 or NW03: two workers live at once over one shared runtime root, each with a folder of its own. Neither
 * reads the other's folder or writes the other's artifacts; when one ends, the other keeps every grant it had (it
 * still reads the runtime root and its own folder) while the first's own folders are back exactly as they were; when
 * both have ended, every path is exactly as before either started, whichever ended first.
 *
 * @param context - The suite's root, helper, probe and outside observers.
 * @param order - Which worker ends first.
 */
export const concurrentWorkersConformance = async (
  context: NativeWorkerContext,
  order: 'first-ends-first' | 'second-ends-first',
): Promise<void> => {
  const { sddlOf, workerProbe } = context;
  const row = order === 'first-ends-first' ? 'nw02' : 'nw03';
  const setup = concurrencySetup(context, row);
  const madeA = setup.folders('a');
  const madeB = setup.folders('b');
  const before = sddlOf(setup.watched);
  const session = personSession(workerProbe);
  const a = await setup.start('a', madeA);
  const b = await setup.start('b', madeB);
  await setup.isolated(a, b);
  await setup.isolated(b, a);
  /* Live launches leave the person's session alone too: Tau's GPU process restarts while its workers run. */
  assert.deepEqual(personSession(workerProbe), session);

  const [ending, staying] = order === 'first-ends-first' ? [a, b] : [b, a];
  const [endingMade, stayingMade] = order === 'first-ends-first' ? [madeA, madeB] : [madeB, madeA];
  await setup.finish(ending);
  /* The ending worker's own folders are exactly as before; the staying one's grants and the shared root's are intact. */
  const ownPaths = [endingMade.own, endingMade.secret, endingMade.artifacts];
  assert.deepEqual(sddlOf(ownPaths), Object.fromEntries(ownPaths.map((path) => [path, before[path]])));
  assert.notDeepEqual(sddlOf([setup.runtimeRoot]), { [setup.runtimeRoot]: before[setup.runtimeRoot] });
  assertMatches(
    await setup.ask(staying, [
      { op: 'read', path: setup.data },
      { op: 'read', path: staying.secret },
      { op: 'write', path: join(stayingMade.artifacts, 'after.txt'), text: 'after' },
    ]),
    [
      { op: 'read', ok: true, text: setup.shared },
      { op: 'read', ok: true, text: staying.nonce },
      { op: 'write', ok: true },
    ],
  );
  await setup.finish(staying);

  assert.deepEqual(sddlOf(setup.watched), before);
};

/**
 * Run NW04: crash recovery beside a live launch. A worker is killed with its launcher, leaving its journal and its
 * grants; `restore` refuses the live worker's journal, then restores the dead one's while the live worker runs. The
 * dead worker's folders come back exactly, the live worker keeps every grant (the shared runtime root included), and
 * once it ends every path is exactly as before.
 *
 * @param context - The suite's root, helper, probe and outside observers.
 */
export const crashRecoveryConformance = async (context: NativeWorkerContext): Promise<void> => {
  const { helperPath, recordHelperDiagnostic, sddlOf, workerProbe } = context;
  const setup = concurrencySetup(context, 'nw04');
  const madeLive = setup.folders('live');
  const madeDead = setup.folders('dead');
  const before = sddlOf(setup.watched);
  const session = personSession(workerProbe);
  const live = await setup.start('live', madeLive);
  const dead = await setup.start('dead', madeDead);
  await setup.isolated(dead, live);
  assert.deepEqual(personSession(workerProbe), session);

  dead.session.kill();
  await dead.session.closed;
  assert.equal(existsSync(dead.journal), true);
  const restore = (journal: string) => {
    const result = spawnSync(helperPath, ['restore', '--journal', journal], { encoding: 'utf8', windowsHide: true });
    for (const line of result.stderr.split(/\r?\n/u).filter((text) => text !== '')) {
      recordHelperDiagnostic(line);
    }
    return result;
  };
  /* A live launch's journal is never restored from outside it. */
  const refused = restore(live.journal);

  assert.equal(refused.status, 1, refused.stdout);
  assert.equal(existsSync(live.journal), true);
  const restored = restore(dead.journal);

  assert.equal(restored.status, 0, `${restored.stdout}${restored.stderr}`);
  assert.equal(existsSync(dead.journal), false);
  const deadPaths = [madeDead.own, madeDead.secret, madeDead.artifacts];
  assert.deepEqual(sddlOf(deadPaths), Object.fromEntries(deadPaths.map((path) => [path, before[path]])));
  /* A launch killed with its launcher leaves nothing in the person's session either, before or after its restore. */
  assert.deepEqual(personSession(workerProbe), session);
  assertMatches(
    await setup.ask(live, [
      { op: 'read', path: setup.data },
      { op: 'read', path: live.secret },
      { op: 'read', path: dead.secret },
    ]),
    [
      { op: 'read', ok: true, text: setup.shared },
      { op: 'read', ok: true, text: live.nonce },
      { op: 'read', ok: false },
    ],
  );
  await setup.finish(live);

  assert.deepEqual(sddlOf(setup.watched), before);
};

/**
 * Run NW05: a launch's journal inside another live launch's denied path. Tau keeps a native worker's journals under its
 * user data, which a shell launch denies; the worker still starts, the denying launch's worker cannot read its
 * journal, and either exit order leaves every path as before. A journal inside a path another live launch grants is
 * refused before anything changes, since that launch's worker could rewrite it.
 *
 * @param context - The suite's root, helper, probe and outside observers.
 */
export const journalUnderDenialConformance = async (context: NativeWorkerContext): Promise<void> => {
  const { sddlOf, workerProbe } = context;
  const setup = concurrencySetup(context, 'nw05');
  const madeA = setup.folders('a');
  const madeB = setup.folders('b');
  const madeC = setup.folders('c');
  mkdirSync(join(setup.base, 'state'), { recursive: true });
  const state = realpathSync.native(join(setup.base, 'state'));
  const watched = [...setup.watched, state];
  const before = sddlOf(watched);
  const session = personSession(workerProbe);
  const a = await setup.start('a', madeA, { denied: [state] });
  const b = await setup.start('b', madeB, { journal: join(state, 'b.acl.json') });

  assertMatches(await setup.ask(a, [{ op: 'read', path: b.journal }]), [{ op: 'read', ok: false }]);
  const refused = await setup.refuse('c', madeC, { journal: join(madeA.own, 'c.acl.json') });

  assert.match(refused, /journal lies inside a path another running or unrestored launch grants/u);
  assert.equal(existsSync(join(madeA.own, 'c.acl.json')), false);
  assert.deepEqual(personSession(workerProbe), session);
  await setup.finish(a);
  assertMatches(await setup.ask(b, [{ op: 'read', path: b.secret }]), [{ op: 'read', ok: true, text: b.nonce }]);
  await setup.finish(b);

  assert.deepEqual(sddlOf(watched), before);
};

/**
 * Run NW06: a worker granted folders inside another live launch's denied path. Tau keeps every native closure under
 * its user data, which every shell launch (the services probe included) denies whole, and a seal step compiles a
 * closure there while a shell may be live. The worker reads and writes its own grants in either start order, the
 * denying launch still cannot read them, and both ending leaves every path as before.
 *
 * @param context - The suite's root, helper, probe and outside observers.
 * @param order - Whether the denying launch starts before the granted worker or after it.
 */
export const grantUnderDenialConformance = async (
  context: NativeWorkerContext,
  order: 'denial-first' | 'grant-first',
): Promise<void> => {
  const { sddlOf } = context;
  const setup = concurrencySetup(context, `nw06-${order}`);
  const madeA = setup.folders('a');
  mkdirSync(join(setup.base, 'user-data', 'b-private'), { recursive: true });
  mkdirSync(join(setup.base, 'user-data', 'b-artifacts'), { recursive: true });
  const userData = realpathSync.native(join(setup.base, 'user-data'));
  const madeB = {
    own: realpathSync.native(join(userData, 'b-private')),
    artifacts: realpathSync.native(join(userData, 'b-artifacts')),
    secret: join(userData, 'b-private', 'secret.txt'),
    nonce: randomUUID(),
  };
  writeFileSync(madeB.secret, madeB.nonce);
  const watched = [...setup.watched, userData, madeB.own, madeB.secret, madeB.artifacts];
  const before = sddlOf(watched);
  const first = order === 'denial-first' ? await setup.start('a', madeA, { denied: [userData] }) : undefined;
  const b = await setup.start('b', madeB);
  const a = first ?? (await setup.start('a', madeA, { denied: [userData] }));

  assertMatches(
    await setup.ask(b, [
      { op: 'read', path: madeB.secret },
      { op: 'write', path: join(madeB.artifacts, 'b.txt'), text: madeB.nonce },
    ]),
    [
      { op: 'read', ok: true, text: madeB.nonce },
      { op: 'write', ok: true },
    ],
  );
  assertMatches(await setup.ask(a, [{ op: 'read', path: madeB.secret }]), [{ op: 'read', ok: false }]);
  await setup.finish(a);
  await setup.finish(b);

  assert.deepEqual(sddlOf(watched), before);
};

/**
 * Run NW07: a worker reading its granted files without pause while another launch denies, then restores, the large
 * folder they lie in (Tau's user data, which every shell launch denies whole, holds every native closure). Every read
 * the worker makes while the other launch starts and ends must succeed.
 *
 * @param context - The suite's root, helper, probe and outside observers.
 */
export const grantDuringDenialConformance = async (context: NativeWorkerContext): Promise<void> => {
  const setup = concurrencySetup(context, 'nw07');
  const madeA = setup.folders('a');
  const userDataPath = join(setup.base, 'user-data');
  for (let index = 0; index < 4000; index += 1) {
    const folder = join(userDataPath, 'bulk', String(index % 40));
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, `${String(index)}.txt`), 'bulk');
  }
  mkdirSync(join(userDataPath, 'b-private', 'lib'), { recursive: true });
  mkdirSync(join(userDataPath, 'b-artifacts'), { recursive: true });
  const userData = realpathSync.native(userDataPath);
  const own = realpathSync.native(join(userData, 'b-private'));
  const files = Array.from({ length: 200 }, (_, index) => join(own, 'lib', `${String(index)}.py`));
  for (const file of files) {
    writeFileSync(file, file);
  }
  const madeB = {
    own,
    artifacts: realpathSync.native(join(userData, 'b-artifacts')),
    secret: join(own, 'secret.txt'),
    nonce: randomUUID(),
  };
  writeFileSync(madeB.secret, madeB.nonce);
  const b = await setup.start('b', madeB);
  const failed: string[] = [];
  const state = { denying: true };
  const reading = (async () => {
    while (state.denying) {
      // oxlint-disable-next-line no-await-in-loop -- one batch at a time: the worker answers in order.
      const answers = await setup.ask(
        b,
        files.map((path) => ({ op: 'read', path })),
      );
      for (const [index, answer] of answers.entries()) {
        if (answer['ok'] !== true) {
          failed.push(files[index]!);
        }
      }
    }
  })();
  try {
    for (let round = 0; round < 3; round += 1) {
      // oxlint-disable-next-line no-await-in-loop -- the denying launch starts and ends once per round.
      const a = await setup.start('a', madeA, { denied: [userData] });
      // oxlint-disable-next-line no-await-in-loop -- see above.
      await setup.finish(a);
    }
  } finally {
    state.denying = false;
    await reading;
  }

  assert.deepEqual([...new Set(failed)].slice(0, 5), []);
  await setup.finish(b);
};

/**
 * Run NW08: the seal step's shape. The parent creates and fills a closure folder under Tau's user data before the
 * worker is granted it writable (so the worker holds its Low label and capability grant there), and the worker reads
 * its files, loads fresh libraries from it and starts an executable from it without pause, while another launch that
 * denies the whole user-data tree starts four to six seconds into the loop, stays a while, and restores, twice. Every
 * read and load must succeed and every start must end as the one before the denial did. The closure's label is
 * recorded before, during and after each denial (`icacls`), to show whether the deny walk touches it.
 *
 * @param context - The suite's root, helper, probe and outside observers.
 */
export const writableGrantDuringDenialConformance = async (context: NativeWorkerContext): Promise<void> => {
  const { pause, systemRoot, workerProbe, recordHelperDiagnostic } = context;
  const setup = concurrencySetup(context, 'nw08');
  const madeA = setup.folders('a');
  const userDataPath = join(setup.base, 'user-data');
  for (let index = 0; index < 4000; index += 1) {
    const folder = join(userDataPath, 'bulk', String(index % 40));
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, `${String(index)}.txt`), 'bulk');
  }
  const closurePath = join(userDataPath, 'dependencies', 'tmp', 'attempt', '0');
  mkdirSync(join(closurePath, 'python', 'Lib', 'encodings'), { recursive: true });
  mkdirSync(join(userDataPath, 'b-private'), { recursive: true });
  const userData = realpathSync.native(userDataPath);
  const closure = realpathSync.native(closurePath);
  const sources = Array.from({ length: 200 }, (_, index) =>
    join(closure, 'python', 'Lib', index % 2 === 0 ? 'encodings' : '', `${String(index)}.py`),
  );
  for (const file of sources) {
    writeFileSync(file, file);
  }
  const libraries = Array.from({ length: 120 }, (_, index) => join(closure, 'python', `library-${String(index)}.dll`));
  for (const library of libraries) {
    copyFileSync(join(systemRoot, 'System32', 'version.dll'), library);
  }
  const child = join(closure, 'python', 'child.exe');
  copyFileSync(workerProbe, child);
  const own = realpathSync.native(join(userData, 'b-private'));
  const madeB = { own, artifacts: closure, secret: join(own, 'secret.txt'), nonce: randomUUID() };
  writeFileSync(madeB.secret, madeB.nonce);
  const label = (stage: string): void => {
    const lines = spawnSync('icacls', [sources[0]!], { encoding: 'utf8' })
      .stdout.split(/\r?\n/u)
      .filter((line) => /Mandatory Label|\(D|\(I\)/u.test(line));
    recordHelperDiagnostic(`NW08 ${stage}: ${lines.map((line) => line.trim()).join(' | ')}`);
  };
  const b = await setup.start('b', madeB);
  label('granted');
  const [baseline] = await setup.ask(b, [{ op: 'spawn', path: child }]);
  recordHelperDiagnostic(`NW08 spawn before any denial: ${JSON.stringify(baseline)}`);
  const failed: string[] = [];
  const state = { denying: true, next: 0 };
  const reading = (async () => {
    while (state.denying) {
      const library = libraries[state.next % libraries.length]!;
      state.next += 1;
      const requests = [
        ...sources.map((path) => ({ op: 'read', path })),
        { op: 'load', path: library },
        { op: 'spawn', path: child },
      ];
      // oxlint-disable-next-line no-await-in-loop -- one batch at a time: the worker answers in order.
      const answers = await setup.ask(b, requests);
      for (const [index, answer] of answers.entries()) {
        const request = requests[index]!;
        const expected = request.op === 'spawn' ? JSON.stringify(baseline) : undefined;
        if (expected === undefined ? answer['ok'] !== true : JSON.stringify(answer) !== expected) {
          failed.push(`${request.op} ${request.path}: ${JSON.stringify(answer)}`);
        }
      }
    }
  })();
  const denial: { active?: Worker } = {};
  const outcome: { error?: Error } = {};
  try {
    try {
      for (const denialStartMilliseconds of [4000, 6000]) {
        // oxlint-disable-next-line no-await-in-loop -- each denial starts a while into the loop, as the probe does.
        await pause(denialStartMilliseconds);
        // oxlint-disable-next-line no-await-in-loop -- see above.
        denial.active = await setup.start('a', madeA, { denied: [userData] });
        label('denied');
        // oxlint-disable-next-line no-await-in-loop -- the denying launch stays a while, as a probe's shell does.
        await pause(8000);
        // oxlint-disable-next-line no-await-in-loop -- see above.
        await setup.finish(denial.active);
        denial.active = undefined;
        label('restored');
      }
      await pause(2000);
    } finally {
      state.denying = false;
      await reading;
    }
    recordHelperDiagnostic(`NW08 batches: ${String(state.next)}`);

    assert.deepEqual(failed.slice(0, 8), []);
  } catch (error) {
    outcome.error = error instanceof Error ? error : new Error(String(error));
  }
  /* The denying launch, if a failure left it live, then the worker; a failed cleanup never hides the row's failure. */
  for (const live of [denial.active, b]) {
    if (live !== undefined) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- the denying launch ends before the worker.
        await setup.finish(live);
      } catch (error) {
        outcome.error ??= error instanceof Error ? error : new Error(String(error));
      }
    }
  }
  if (outcome.error !== undefined) {
    throw outcome.error;
  }
};

/**
 * Run NW11: the desktop's first native preparation beside its first shell launches, in the order the app takes. The
 * attempt's staged closure root exists before any shell launch (the preparation makes it first); the short probe
 * launch denies user data and its config folder (where the dependency store lies) and restores while the parent
 * extracts the first half of the closure; the long PowerShell module-cache build launch denies the same two and stays
 * live while the parent extracts the rest, the compile launch (writable on the closure root, readable on its staged
 * compiler folder) lists every folder, reads every file and adds `__pycache__` beside each, and the import self-test
 * launch (readable on the closure root, writable on a fresh folder in the attempt) lists and reads it all again. The
 * build launch then restores while the self-test keeps walking. Every list, read and write must succeed.
 * `extract-before-denial` extracts the whole closure before either shell launch, and `denial-during-self-test` starts
 * and ends the build launch while the self-test walks a closure that was extracted and compiled with no launch live.
 *
 * @param context - The suite's root, helper, probe and outside observers.
 * @param order - When the closure is extracted relative to the shell launches.
 * @param rounds - How many fresh attempts to run.
 */
export const sealInsideShellDenialConformance = async (
  context: NativeWorkerContext,
  order: 'extract-during-denial' | 'extract-before-denial' | 'denial-during-self-test',
  rounds = 2,
  profile: 'auto-inherited' | 'legacy' = 'auto-inherited',
): Promise<void> => {
  const { recordHelperDiagnostic, sddlOf } = context;
  const setup = concurrencySetup(context, `nw11-${order}${profile === 'legacy' ? '-legacy' : ''}`);
  const madeProbe = setup.folders('probe');
  const madeBuild = setup.folders('build');
  /* A legacy profile (a hosted runner's): a protected DACL whose ACEs are not auto-inherited, so every object created
   * under it is created without SE_DACL_AUTO_INHERITED. */
  const parent = join(setup.base, profile === 'legacy' ? 'legacy-profile' : '.');
  if (profile === 'legacy') {
    mkdirSync(parent, { recursive: true });
    const set = spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        [
          '$ErrorActionPreference = "Stop"',
          '$me = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value',
          '$sd = New-Object System.Security.AccessControl.RawSecurityDescriptor("D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;$me)")',
          '$bytes = New-Object byte[] $sd.BinaryLength',
          '$sd.GetBinaryForm($bytes, 0)',
          // SetFileSecurityW writes the DACL as given, not auto-inherited, as an imaged profile carries it.
          'Add-Type -TypeDefinition \'using System; using System.Runtime.InteropServices; public static class K { [DllImport("advapi32.dll", SetLastError=true, CharSet=CharSet.Unicode)] public static extern bool SetFileSecurityW(string p, uint i, byte[] sd); }\'',
          'if (-not [K]::SetFileSecurityW($env:LEGACY, 4, $bytes)) { throw "SetFileSecurityW failed" }',
          '(New-Object System.Security.AccessControl.DirectorySecurity($env:LEGACY, "Access")).GetSecurityDescriptorSddlForm("Access")',
        ].join('; '),
      ],
      { encoding: 'utf8', env: { ...process.env, LEGACY: parent } },
    );
    recordHelperDiagnostic(`NW11 legacy profile: ${set.stdout.trim()} ${set.stderr.trim()}`);
  }
  const userDataPath = join(parent, 'user-data');
  for (let index = 0; index < 1500; index += 1) {
    const folder = join(userDataPath, 'bulk', String(index % 30));
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, `${String(index)}.txt`), 'bulk');
  }
  mkdirSync(join(userDataPath, 'config', 'dependencies', 'tmp'), { recursive: true });
  const userData = realpathSync.native(userDataPath);
  const config = join(userData, 'config');
  const denied = [userData, config];
  const failures: string[] = [];
  const evidence = new Set<string>();
  const record = (
    where: Readonly<{ round: number; phase: string; root: string }>,
    answer: Record<string, unknown>,
  ): void => {
    const { round, phase, root } = where;
    const listed = (answer['failures'] as string[] | undefined) ?? [];
    const line = `NW11 ${order} round ${String(round)} ${phase}: ${String(answer['files'])} files, ${String(answer['folders'])} folders, ${String(answer['failed'])} failed${listed.length === 0 ? '' : `: ${listed.slice(0, 5).join(' | ')}`}`;
    recordHelperDiagnostic(line);
    if (answer['ok'] !== true) {
      failures.push(line);
      for (const failure of listed.slice(0, 3)) {
        const path = failure.replace(/^\w+ /u, '').replace(/: .*$/u, '');
        evidence.add(path);
        evidence.add(dirname(path));
      }
      for (let path = root; path.length >= userData.length; path = dirname(path)) {
        evidence.add(path);
      }
    }
  };
  /* The closure's shape: an interpreter's library and site-packages, two levels of subpackages, as a wheel unpacks. */
  const closureFiles = (root: string): string[] => {
    const files = [
      join(root, 'python', 'python.exe'),
      ...Array.from({ length: 50 }, (_, index) =>
        join(root, 'python', 'Lib', 'encodings', `codec_${String(index)}.py`),
      ),
    ];
    for (let library = 0; library < 40; library += 1) {
      const top = join(root, 'python', 'Lib', 'site-packages', `library${String(library)}`);
      for (const folder of [
        top,
        join(top, 'sub0'),
        join(top, 'sub0', 'deep'),
        join(top, 'sub1'),
        join(top, 'sub1', 'deep'),
      ]) {
        for (let file = 0; file < 8; file += 1) {
          files.push(join(folder, file === 0 ? '__init__.py' : `module_${String(file)}.py`));
        }
      }
    }
    return files;
  };
  /* The parent's extraction: asynchronous, so it interleaves with a launch's descriptor walk as the app's does. */
  const extract = async (files: readonly string[]): Promise<void> => {
    for (const file of files) {
      if (file.endsWith('python.exe')) {
        // oxlint-disable-next-line no-await-in-loop -- see below.
        await mkdir(dirname(file), { recursive: true });
        copyFileSync(setup.worker, file);
        continue;
      }
      // oxlint-disable-next-line no-await-in-loop -- one file at a time, as an unpacker writes them.
      await mkdir(dirname(file), { recursive: true });
      // oxlint-disable-next-line no-await-in-loop -- see above.
      await writeFile(file, file);
    }
  };
  const walk = async (worker_: Worker, root: string, write = false): Promise<Record<string, unknown>> => {
    const [answer] = await setup.ask(worker_, [{ op: 'walk', path: root, write }]);
    return answer!;
  };

  for (let round = 0; round < rounds; round += 1) {
    const attempt = join(config, 'dependencies', 'tmp', `attempt${String(round)}`);
    const root = join(attempt, '0');
    const compiler = join(attempt, 'compiler');
    // oxlint-disable-next-line no-await-in-loop -- the attempt's folders exist before any launch, as the host makes them.
    await mkdir(root, { recursive: true });
    const files = closureFiles(root);
    const half = Math.floor(files.length / 2);
    const madeCompile = {
      own: compiler,
      artifacts: root,
      secret: join(compiler, 'python.exe'),
      nonce: randomUUID(),
    };
    /* The interpreter is unpacked with the closure; the compile runs a staged copy of it, as the seal step does. */
    const interpreter = join(root, 'python', 'python.exe');
    const compile = async (): Promise<void> => {
      await mkdir(compiler, { recursive: true });
      copyFileSync(interpreter, madeCompile.secret);
      const worker_ = await setup.start(
        `compile-${String(round)}`,
        { ...madeCompile, own: realpathSync.native(compiler), artifacts: realpathSync.native(root) },
        { executable: realpathSync.native(madeCompile.secret) },
      );
      record({ round, phase: 'compile', root }, await walk(worker_, root, true));
      await setup.finish(worker_);
      const protectedScan = spawnSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          '$n = 0; foreach ($p in [System.IO.Directory]::EnumerateFileSystemEntries($env:ROOT, "*", "AllDirectories")) { $sec = if ([System.IO.Directory]::Exists($p)) { New-Object System.Security.AccessControl.DirectorySecurity($p, "Access") } else { New-Object System.Security.AccessControl.FileSecurity($p, "Access") }; $s = $sec.GetSecurityDescriptorSddlForm("Access"); if ($s -match "D:P") { $n++; if ($n -le 3) { "$p $s" } } }; "protected: $n"',
        ],
        { encoding: 'utf8', env: { ...process.env, ROOT: root } },
      );
      recordHelperDiagnostic(
        `NW11 ${order} ${profile} round ${String(round)} after compile: ${protectedScan.stdout.trim().replaceAll(/\r?\n/gu, ' | ')}`,
      );
      if (!/protected: 0\s*$/u.test(protectedScan.stdout)) {
        failures.push(`round ${String(round)}: ${protectedScan.stdout.trim()}`);
      }
    };
    const selfTestStart = async (): Promise<Worker> => {
      const scratch = join(attempt, `seal-${String(round)}`);
      await mkdir(scratch, { recursive: true });
      return setup.start(
        `self-test-${String(round)}`,
        {
          own: realpathSync.native(root),
          artifacts: realpathSync.native(scratch),
          secret: files[0]!,
          nonce: randomUUID(),
        },
        { executable: realpathSync.native(interpreter) },
      );
    };
    /* The self-test walks without pause until `until` settles, then once more. */
    const walkUntil = async (worker_: Worker, until: Promise<unknown>, phase: string): Promise<void> => {
      const state = { settled: false };
      const settled = (async () => {
        try {
          await until;
        } finally {
          state.settled = true;
        }
      })();
      let walks = 0;
      while (!state.settled) {
        // oxlint-disable-next-line no-await-in-loop -- one walk at a time: the worker answers in order.
        record({ round, phase: `${phase} walk ${String(walks)}`, root }, await walk(worker_, root));
        walks += 1;
      }
      await settled;
      record({ round, phase: `${phase} after`, root }, await walk(worker_, root));
    };

    if (order === 'extract-during-denial') {
      // oxlint-disable-next-line no-await-in-loop -- one attempt at a time.
      const probe = await setup.start(`probe-${String(round)}`, madeProbe, { denied });
      // oxlint-disable-next-line no-await-in-loop -- the probe restores while the first half unpacks.
      await Promise.all([extract(files.slice(0, half)), setup.finish(probe)]);
      // oxlint-disable-next-line no-await-in-loop -- the build denies while the second half unpacks.
      const [build] = await Promise.all([
        setup.start(`build-${String(round)}`, madeBuild, { denied }),
        extract(files.slice(half)),
      ]);
      // oxlint-disable-next-line no-await-in-loop -- see above.
      await compile();
      // oxlint-disable-next-line no-await-in-loop -- see above.
      const selfTest = await selfTestStart();
      // oxlint-disable-next-line no-await-in-loop -- see above.
      record({ round, phase: 'self-test under denial', root }, await walk(selfTest, root));
      // oxlint-disable-next-line no-await-in-loop -- see above.
      await walkUntil(selfTest, setup.finish(build), 'self-test during restore');
      // oxlint-disable-next-line no-await-in-loop -- see above.
      await setup.finish(selfTest);
    } else if (order === 'extract-before-denial') {
      // oxlint-disable-next-line no-await-in-loop -- see above.
      await extract(files);
      // oxlint-disable-next-line no-await-in-loop -- see above.
      const probe = await setup.start(`probe-${String(round)}`, madeProbe, { denied });
      // oxlint-disable-next-line no-await-in-loop -- see above.
      await setup.finish(probe);
      // oxlint-disable-next-line no-await-in-loop -- see above.
      const build = await setup.start(`build-${String(round)}`, madeBuild, { denied });
      // oxlint-disable-next-line no-await-in-loop -- see above.
      await compile();
      // oxlint-disable-next-line no-await-in-loop -- see above.
      const selfTest = await selfTestStart();
      // oxlint-disable-next-line no-await-in-loop -- see above.
      record({ round, phase: 'self-test under denial', root }, await walk(selfTest, root));
      // oxlint-disable-next-line no-await-in-loop -- see above.
      await walkUntil(selfTest, setup.finish(build), 'self-test during restore');
      // oxlint-disable-next-line no-await-in-loop -- see above.
      await setup.finish(selfTest);
    } else {
      // oxlint-disable-next-line no-await-in-loop -- see above.
      await extract(files);
      // oxlint-disable-next-line no-await-in-loop -- see above.
      await compile();
      // oxlint-disable-next-line no-await-in-loop -- see above.
      const selfTest = await selfTestStart();
      // oxlint-disable-next-line no-await-in-loop -- see above.
      await walkUntil(
        selfTest,
        (async () => {
          const build = await setup.start(`build-${String(round)}`, madeBuild, { denied });
          await setup.finish(build);
        })(),
        'self-test across a build launch',
      );
      // oxlint-disable-next-line no-await-in-loop -- see above.
      await setup.finish(selfTest);
    }
  }
  if (evidence.size > 0) {
    const existing = [...evidence].filter((path) => existsSync(path)).slice(0, 24);
    for (const [path, sddl] of Object.entries(sddlOf(existing))) {
      recordHelperDiagnostic(`NW11 ${order} descriptor ${path}: ${sddl}`);
    }
  }

  assert.deepEqual(failures.slice(0, 6), []);
};

/** The newest CPython 3 the hosted runner's tool cache holds: `<home>\python.exe` with `Lib` and `DLLs` beside it. */
const hostedPython = (): string => {
  const cache = String.raw`C:\hostedtoolcache\windows\Python`;
  const versions = existsSync(cache)
    ? readdirSync(cache)
        .filter((name) => /^3\.1[2-4]\.\d+$/u.test(name))
        .toSorted((left, right) => left.localeCompare(right, 'en', { numeric: true }))
    : [];
  const home = versions.length === 0 ? undefined : join(cache, versions.at(-1)!, 'x64');
  if (home === undefined || !existsSync(join(home, 'python.exe'))) {
    throw new Error(`no CPython 3.12-3.14 under ${cache}`);
  }
  return home;
};

/**
 * Run NW12: NW11's order with the real CPython the seal runs. The runner's own CPython (interpreter, `DLLs` and `Lib`
 * without its tests and `site-packages`) is the closure, copied file by file as the unpacker writes it; the compile is
 * `python -I -B -m compileall` from a staged copy whose `python._pth` names the closure's `Lib` and `DLLs`, writable on
 * the closure root; the self-test is `python -I -B -c` importing a broad slice of the standard library and then
 * listing every folder and reading every file of the closure. `control` runs the same with no shell launch at all,
 * `extract-before-denial` unpacks before the build launch starts.
 *
 * @param context - The suite's root, helper, probe and outside observers.
 * @param order - The shell launches around the seal.
 * @param rounds - Fresh attempts.
 */
export const pythonSealInsideShellDenialConformance = async (
  context: NativeWorkerContext,
  order: 'extract-during-denial' | 'extract-before-denial' | 'control',
  rounds = 1,
): Promise<void> => {
  const { recordHelperDiagnostic, sddlOf } = context;
  const home = hostedPython();
  const setup = concurrencySetup(context, `nw12-${order}`);
  const madeProbe = setup.folders('probe');
  const madeBuild = setup.folders('build');
  const userDataPath = join(setup.base, 'user-data');
  for (let index = 0; index < 1500; index += 1) {
    const folder = join(userDataPath, 'bulk', String(index % 30));
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, `${String(index)}.txt`), 'bulk');
  }
  mkdirSync(join(userDataPath, 'config', 'dependencies', 'tmp'), { recursive: true });
  const userData = realpathSync.native(userDataPath);
  const config = join(userData, 'config');
  const denied = order === 'control' ? undefined : [userData, config];
  /* The closure's files, relative to `home`: what python-build-standalone ships beside the interpreter. */
  const sources: string[] = [];
  const list = (relative: string): void => {
    for (const entry of readdirSync(join(home, relative), { withFileTypes: true })) {
      const path = relative === '' ? entry.name : join(relative, entry.name);
      if (entry.isDirectory()) {
        if (
          relative === ''
            ? ['DLLs', 'Lib'].includes(entry.name)
            : !['test', 'tests', 'idle_test', 'site-packages', '__pycache__'].includes(entry.name)
        ) {
          list(path);
        }
      } else if (relative !== '' || /\.(?:exe|dll)$/iu.test(entry.name)) {
        if (!entry.name.endsWith('.pyc')) {
          sources.push(path);
        }
      }
    }
  };
  list('');
  /* The closure's scale: python-build-standalone with Build123d's wheels unpacks about 24,000 files. */
  const synthetic: string[] = [];
  for (let library = 0; library < 40; library += 1) {
    for (let sub = 0; sub < 10; sub += 1) {
      for (let module = 0; module < 50; module += 1) {
        synthetic.push(
          join(
            'Lib',
            'site-packages',
            `synth${String(library)}`,
            `sub${String(sub)}`,
            module === 0 ? '__init__.py' : `mod${String(module)}.py`,
          ),
        );
      }
    }
    synthetic.push(join('Lib', 'site-packages', `synth${String(library)}`, '__init__.py'));
  }
  recordHelperDiagnostic(
    `NW12 ${order}: CPython ${home}, ${String(sources.length)} files and ${String(synthetic.length)} synthetic`,
  );
  const failures: string[] = [];
  const evidence = new Set<string>();
  const unpack = async (root: string, files: readonly string[]): Promise<void> => {
    for (const file of files) {
      // oxlint-disable-next-line no-await-in-loop -- one file at a time, as an unpacker writes them.
      await mkdir(dirname(join(root, file)), { recursive: true });
      // oxlint-disable-next-line no-await-in-loop -- see above.
      await (file.includes('synth')
        ? writeFile(join(root, file), `VALUE = ${JSON.stringify(file)}\n`)
        : copyFile(join(home, file), join(root, file)));
    }
  };
  const decode = (worker_: Worker): string =>
    worker_.session
      .frames()
      .flatMap((frame) => (frame.type === 'stderr' ? [new TextDecoder().decode(frame.bytes)] : []))
      .join('');
  /* Start a one-shot interpreter and wait for its exit; the helper restores before it reports it. */
  const run = async (
    name: string,
    made: ReturnType<typeof setup.folders>,
    options: Readonly<{ executable: string; arguments: string[] }>,
  ): Promise<{ code: unknown; stdout: string; stderr: string }> => {
    const worker_ = await setup.start(name, made, options);
    const exit = await worker_.session.frame(
      (frame) => frame.type === 'exit' || frame.type === 'cleanup-failed',
      300_000,
    );
    await worker_.session.closed;
    return {
      code: exit.type === 'exit' ? exit.exit.exitCode : exit.type,
      stdout: worker_.session.stdout(),
      stderr: decode(worker_),
    };
  };
  const tail = (text: string): string => text.trim().slice(-600).replaceAll(/\s+/gu, ' ');

  for (let round = 0; round < rounds; round += 1) {
    const attempt = join(config, 'dependencies', 'tmp', `attempt${String(round)}`);
    const root = join(attempt, '0');
    // oxlint-disable-next-line no-await-in-loop -- the attempt's folders exist before any launch, as the host makes them.
    await mkdir(root, { recursive: true });
    const everything = [...sources, ...synthetic];
    const half = Math.floor(everything.length / 2);
    const note = (phase: string, outcome: { code: unknown; stdout: string; stderr: string }): void => {
      const line = `NW12 ${order} round ${String(round)} ${phase}: exit ${String(outcome.code)}; stdout ${tail(outcome.stdout)}; stderr ${tail(outcome.stderr)}`;
      recordHelperDiagnostic(line);
      if (outcome.code !== 0) {
        failures.push(line);
        for (const match of `${outcome.stdout}\n${outcome.stderr}`.matchAll(
          /(?:'|")(?<path>[A-Za-z]:\\[^'"]+)(?:'|")/gu,
        )) {
          const path = match.groups!['path']!.replaceAll('\\\\', '\\');
          if (path.toLowerCase().startsWith(root.toLowerCase())) {
            evidence.add(path);
            evidence.add(dirname(path));
          }
        }
        for (let path = root; path.length >= userData.length; path = dirname(path)) {
          evidence.add(path);
        }
      }
    };
    const compile = async (): Promise<void> => {
      const compiler = join(attempt, `compiler-${String(round)}`);
      await mkdir(compiler, { recursive: true });
      for (const file of sources.filter((path) => !path.includes('\\') && /\.(?:exe|dll)$/iu.test(path))) {
        // oxlint-disable-next-line no-await-in-loop -- a handful of files.
        await copyFile(join(root, file), join(compiler, file));
      }
      const version = sources.find((path) => /^python3\d+\.dll$/iu.test(path))!.slice(0, -'.dll'.length);
      await writeFile(join(compiler, `${version}._pth`), `${join(root, 'Lib')}\r\n${join(root, 'DLLs')}\r\n`);
      const realRoot = realpathSync.native(root);
      note(
        'compile',
        await run(
          `compile-${String(round)}`,
          {
            own: realpathSync.native(compiler),
            artifacts: realRoot,
            secret: join(compiler, 'python.exe'),
            nonce: randomUUID(),
          },
          {
            executable: realpathSync.native(join(compiler, 'python.exe')),
            arguments: [
              '-I',
              '-B',
              '-m',
              'compileall',
              '-q',
              '-f',
              '-j',
              '1',
              '-o',
              '0',
              '--invalidation-mode',
              'unchecked-hash',
              '-s',
              realRoot,
              '-e',
              realRoot,
              realRoot,
            ],
          },
        ),
      );
    };
    const statement = [
      'import json, os, sys',
      'import email.mime.text, xml.etree.ElementTree, asyncio, http.client, logging.handlers, unittest.mock',
      'import concurrent.futures, importlib.metadata, sqlite3, ctypes, decimal, multiprocessing.pool, urllib.request',
      'import zipfile, tomllib, encodings.idna, xml.dom.minidom, email.parser, json.decoder, html.parser',
      'import importlib',
      'for library in range(40):',
      '    for sub in range(10):',
      '        importlib.import_module(f"synth{library}.sub{sub}.mod{1 + (library + sub) % 49}")',
      'failed = []',
      'count = 0',
      'for folder, _, files in os.walk(sys.argv[1], onerror=lambda e: failed.append(f"list {e.filename}: {e}")):',
      '    for name in files:',
      '        count += 1',
      '        try:',
      '            open(os.path.join(folder, name), "rb").read()',
      '        except OSError as e:',
      '            failed.append(f"read {e.filename}: {e}")',
      'print(json.dumps({"files": count, "failed": len(failed), "failures": failed[:10]}))',
      'sys.exit(1 if failed else 0)',
    ].join('\n');
    const selfTest = async (phase: string, around?: () => Promise<void>): Promise<void> => {
      const scratch = join(attempt, `seal-${String(round)}-${phase.replaceAll(' ', '-')}`);
      await mkdir(scratch, { recursive: true });
      const realRoot = realpathSync.native(root);
      const running = run(
        `self-test-${String(round)}-${phase.replaceAll(' ', '-')}`,
        {
          own: realRoot,
          artifacts: realpathSync.native(scratch),
          secret: join(realRoot, 'python.exe'),
          nonce: randomUUID(),
        },
        { executable: join(realRoot, 'python.exe'), arguments: ['-I', '-B', '-c', statement, realRoot] },
      );
      const [outcome] = await Promise.all([running, around?.()]);
      note(phase, outcome);
    };

    if (order === 'extract-during-denial') {
      // oxlint-disable-next-line no-await-in-loop -- one attempt at a time.
      const probe = await setup.start(`probe-${String(round)}`, madeProbe, { denied });
      // oxlint-disable-next-line no-await-in-loop -- the probe restores while the first half unpacks.
      await Promise.all([unpack(root, everything.slice(0, half)), setup.finish(probe)]);
      // oxlint-disable-next-line no-await-in-loop -- the build denies while the second half unpacks.
      const [build] = await Promise.all([
        setup.start(`build-${String(round)}`, madeBuild, { denied }),
        unpack(root, everything.slice(half)),
      ]);
      // oxlint-disable-next-line no-await-in-loop -- see above.
      await compile();
      // oxlint-disable-next-line no-await-in-loop -- see above.
      await selfTest('self-test under denial');
      // oxlint-disable-next-line no-await-in-loop -- see above.
      await selfTest('self-test during restore', async () => setup.finish(build));
      // oxlint-disable-next-line no-await-in-loop -- see above.
      await selfTest('self-test after restore');
    } else if (order === 'extract-before-denial') {
      // oxlint-disable-next-line no-await-in-loop -- see above.
      await unpack(root, everything);
      // oxlint-disable-next-line no-await-in-loop -- see above.
      const build = await setup.start(`build-${String(round)}`, madeBuild, { denied });
      // oxlint-disable-next-line no-await-in-loop -- see above.
      await compile();
      // oxlint-disable-next-line no-await-in-loop -- see above.
      await selfTest('self-test under denial');
      // oxlint-disable-next-line no-await-in-loop -- see above.
      await setup.finish(build);
    } else {
      // oxlint-disable-next-line no-await-in-loop -- see above.
      await unpack(root, everything);
      // oxlint-disable-next-line no-await-in-loop -- see above.
      await compile();
      // oxlint-disable-next-line no-await-in-loop -- see above.
      await selfTest('self-test');
    }
  }
  if (evidence.size > 0) {
    const existing = [...evidence].filter((path) => existsSync(path)).slice(0, 24);
    for (const [path, sddl] of Object.entries(sddlOf(existing))) {
      recordHelperDiagnostic(`NW12 ${order} descriptor ${path}: ${sddl}`);
    }
  }

  assert.deepEqual(failures.slice(0, 6), []);
};

/**
 * The WIN-X64 native-worker rows, as `[id, title, body]`, for the conformance suite to register.
 *
 * @param context - Builds the suite's context when a row runs (its root exists only then).
 * @returns NW01-NW05.
 */
export const nativeWorkerRows = (
  context: () => NativeWorkerContext,
): ReadonlyArray<readonly [string, string, () => Promise<void>]> => [
  [
    'NW01',
    'a native worker outside Program Files runs pinned to its digest, loads from its unwritable runtime root, writes only its artifacts, has no network and reads stdin to close-input',
    async () => nativeWorkerConformance(context()),
  ],
  [
    'NW02',
    'two concurrent workers over one shared runtime root cannot read each other, and the first to end leaves the other every grant',
    async () => concurrentWorkersConformance(context(), 'first-ends-first'),
  ],
  [
    'NW03',
    'the same two workers ending in the other order leave every path exactly as before both',
    async () => concurrentWorkersConformance(context(), 'second-ends-first'),
  ],
  [
    'NW04',
    'a crashed worker is restored by restore while another worker over the same runtime root stays live and keeps its grants',
    async () => crashRecoveryConformance(context()),
  ],
  [
    'NW05',
    "a worker's journal inside another live worker's denied path starts and restores in either order; inside a granted one it is refused",
    async () => journalUnderDenialConformance(context()),
  ],
  [
    'NW06',
    "a worker granted folders inside another live launch's denied path reads and writes them, started after that launch",
    async () => grantUnderDenialConformance(context(), 'denial-first'),
  ],
  [
    'NW06b',
    "a worker granted folders inside another live launch's denied path keeps them when that launch starts after it",
    async () => grantUnderDenialConformance(context(), 'grant-first'),
  ],
  [
    'NW07',
    "a worker's every read of its granted files succeeds while another launch denies and restores the large folder they lie in",
    async () => grantDuringDenialConformance(context()),
  ],
  [
    'NW08',
    "a worker's reads and library loads in its parent-filled writable closure succeed, and its process starts end as before, while another launch denies and restores the user-data tree above it",
    async () => writableGrantDuringDenialConformance(context()),
  ],
  [
    'NW11',
    "a closure extracted, compiled and import-tested while the shell's probe and module-cache build launches deny user data and its config folder lists and reads in full, before and after the build restores",
    async () => sealInsideShellDenialConformance(context(), 'extract-during-denial'),
  ],
  [
    'NW11L',
    'on a legacy (not auto-inherited) profile, a closure extracted, compiled and import-tested while the shell launches deny user data and its config folder keeps every descriptor inheritable and lists and reads in full',
    async () => sealInsideShellDenialConformance(context(), 'extract-during-denial', 4, 'legacy'),
  ],
  [
    'NW11b',
    "a closure extracted before the shell's launches, then compiled and import-tested while the build launch denies user data and its config folder, lists and reads in full",
    async () => sealInsideShellDenialConformance(context(), 'extract-before-denial'),
  ],
  [
    'NW11c',
    'an import self-test walking its closure keeps every list and read while a build launch denies and restores user data and its config folder',
    async () => sealInsideShellDenialConformance(context(), 'denial-during-self-test'),
  ],
  [
    'NW12',
    "CPython's compile and import self-test of a closure unpacked while the shell's probe and build launches deny user data and its config folder succeed, before and after the build restores",
    async () => pythonSealInsideShellDenialConformance(context(), 'extract-during-denial', 2),
  ],
  [
    'NW12b',
    "CPython's compile and import self-test of a closure unpacked before the build launch denies user data and its config folder succeed while it is live",
    async () => pythonSealInsideShellDenialConformance(context(), 'extract-before-denial'),
  ],
  [
    'NW12c',
    "CPython's compile and import self-test of a closure in user data succeed with no shell launch (control)",
    async () => pythonSealInsideShellDenialConformance(context(), 'control'),
  ],
];

/** The person's GUI session as a process of theirs sees it: what every launch must leave unchanged. */
export type PersonSession = Readonly<{
  /** The window station's DACL, as SDDL. */
  station: string;
  /** The thread desktop's DACL, as SDDL. */
  desktop: string;
  /** Whether the process could create a window on that desktop. */
  window: boolean;
  windowError?: string | undefined;
  /**
   * What a Chromium-style child makes of the session: started by the person under a restricted, Low-integrity token
   * in a job, on an alternate desktop the person created on the station, it creates a window and exits `0x00000000`.
   * `stage` names the step that failed otherwise.
   */
  restrictedChild: Readonly<{ stage: string; exitCode?: string; error?: string }>;
  /** The person's temporary folder and its DACL and mandatory label, as SDDL. */
  temporaryFolder: Readonly<{ path: string; sddl: string }>;
  /** Each fixed volume's root folder and its DACL, as SDDL: `setup` grants the volume capability there; no launch may. */
  volumes: Readonly<Record<string, string>>;
}>;

/**
 * Start the probe as the person, outside any sandbox, and read their session: the window station's and desktop's DACLs,
 * whether a window can be created, and every fixed volume root's DACL. Starting it at all proves `user32` still initialises for a new process of
 * theirs; a window station that no longer admits them ends it with `STATUS_DLL_INIT_FAILED` before it answers.
 *
 * @param workerProbe - The built probe.
 * @returns The session as the probe read it.
 */
export const personSession = (workerProbe: string): PersonSession => {
  const run = spawnSync(workerProbe, [], { input: '{"op":"session"}\n', encoding: 'utf8', timeout: 30_000 });
  const reply = run.stdout.split('\n')[0] ?? '';
  assert.ok(
    run.status === 0 && reply.startsWith('{'),
    `a process of the person's could not start or answer (status ${String(run.status)}, ${String(run.error)}): ${run.stderr}`,
  );
  const answer = JSON.parse(reply) as { ok: boolean; error?: string; value?: PersonSession };
  assert.ok(answer.ok && answer.value !== undefined, answer.error);
  return answer.value;
};

/**
 * W09: the helper's `status`, quick and full, started from a PowerShell that removed `SystemDrive`, `SystemRoot`,
 * `windir`, `ProgramData` and `ALLUSERSPROFILE` from its own environment (Node's spawn would copy `SystemDrive` and
 * `SystemRoot` back from this process). Both must read the install record: the helper completes the system variables
 * Windows expands for the ProgramData known folder from the Windows directory itself.
 *
 * @param shellPath - The PowerShell that starts the helper.
 * @param helperPath - The helper.
 * @param accountSid - The sandbox account the install record names, from the suite's own `status`.
 */
export const statusWithoutSystemEnvironment = (shellPath: string, helperPath: string, accountSid: unknown): void => {
  const script = [
    "foreach ($name in 'SystemDrive', 'SystemRoot', 'windir', 'ProgramData', 'ALLUSERSPROFILE') { Remove-Item -LiteralPath \"Env:$name\" -ErrorAction SilentlyContinue }",
    '$quick = & $env:CONFORMANCE_HELPER status --quick 2>&1 | Out-String',
    '$full = & $env:CONFORMANCE_HELPER status 2>$null | Out-String',
    '@{ quick = $quick; full = $full } | ConvertTo-Json -Compress',
  ].join('\n');
  const run = spawnSync(shellPath, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    // eslint-disable-next-line @typescript-eslint/naming-convention -- environment name
    env: { ...process.env, CONFORMANCE_HELPER: helperPath },
    timeout: 60_000,
  });
  assert.equal(run.status, 0, run.stderr);
  const answers = JSON.parse(run.stdout) as { quick: string; full: string };
  for (const answer of [answers.quick, answers.full]) {
    assert.doesNotMatch(answer, /SHGetKnownFolderPath/u);
    const record = JSON.parse(answer.trim()) as Record<string, unknown>;
    assert.equal(record['installed'], true, answer);
    assert.equal(record['accountSid'], accountSid, answer);
  }
};
