/**
 * C00 and C01, the WIN-X64 conformance rows of the launcher protocol (Windows sandbox target state, W1, D4, I7): the
 * launcher in the person's profile and the component's runner where `setup` installed it are joined by a numbered
 * protocol, not by bytes. Each row drives the installed sandbox through a direct helper session
 * ({@link openWindowsHelperSession}) with copies of the launcher under test, kept in the suite's private root inside the
 * person's profile, and a native worker launch (the stand-in probe, as NW01 runs it) as the positive control.
 *
 * A launcher "rebuilt from the same source, with other bytes" is the built launcher with bytes appended after its image
 * (what an Authenticode signature does to it): the same code, other bytes. A launcher one protocol ahead of or behind
 * the component is the built launcher with the ten digits of its protocol stamp rewritten (`src/launcher/stamp.rs`),
 * read back through its `version`.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { openWindowsHelperSession } from '#shell/windows-helper-session.fixture.js';
import type { NativeWorkerContext } from '#shell/windows-native-worker.fixture.js';
import { windowsAppOutdatedRequirement, windowsComponentOutdatedRequirement } from '#shell/windows-sandbox-protocol.js';
import type { WindowsHelperFrame, WindowsLaunchSpec } from '#shell/windows-sandbox-protocol.js';

const stampPrefix = 'tau-sandbox-launcher-protocol=';
const stampPattern = /tau-sandbox-launcher-protocol=\d{10}/gu;

const digestOf = (bytes: Uint8Array<ArrayBuffer>): string =>
  `sha256:${createHash('sha256').update(bytes).digest('hex')}`;

const integer = (value: unknown, name: string): number => {
  assert.ok(typeof value === 'number' && Number.isInteger(value) && value >= 0, `${name} is ${JSON.stringify(value)}`);
  return value;
};

/** What `<launcher> version` says. */
const launcherProtocolOf = (launcher: string): number =>
  integer(
    (JSON.parse(execFileSync(launcher, ['version'], { encoding: 'utf8', timeout: 30_000 })) as Record<string, unknown>)[
      'launcherProtocol'
    ],
    'launcherProtocol',
  );

/** A copy of the launcher, in a folder of its own under `root`, with its bytes changed by `change`. */
const launcherCopy = (
  context: NativeWorkerContext,
  name: string,
  change: (image: Uint8Array<ArrayBuffer>) => Uint8Array<ArrayBuffer>,
): string => {
  const folder = join(context.root, 'launchers', name);
  mkdirSync(folder, { recursive: true });
  const copy = join(folder, 'tau-sandbox-launcher.exe');
  writeFileSync(copy, change(readFileSync(context.helperPath)));
  return copy;
};

/** The launcher with its protocol stamp rewritten to `protocol`; the stamp must occur exactly once. */
const stampedLauncher = (context: NativeWorkerContext, protocol: number): string => {
  const copy = launcherCopy(context, `protocol-${String(protocol)}`, (image) => {
    const text = Buffer.from(image).toString('latin1');
    const found = [...text.matchAll(stampPattern)];
    assert.equal(found.length, 1, `the launcher carries ${String(found.length)} protocol stamps, not one`);
    const patched = Buffer.from(image);
    patched.write(String(protocol).padStart(10, '0'), found[0]!.index + stampPrefix.length, 'latin1');
    return patched;
  });
  assert.equal(launcherProtocolOf(copy), protocol);
  return copy;
};

/** One native worker launch through `launcher`: its first answer, and for a launch that ran, the echo and the exit. */
const workerLaunch = async (
  context: NativeWorkerContext,
  launcher: string,
  name: string,
): Promise<
  Readonly<{ first: WindowsHelperFrame; journal: string; echoed?: string; exit?: WindowsHelperFrame | undefined }>
> => {
  const base = join(context.root, 'launcher-protocol', name);
  const runtime = join(base, 'runtime');
  const artifacts = join(base, 'artifacts');
  const journals = join(base, 'journal');
  for (const directory of [runtime, artifacts, journals]) {
    mkdirSync(directory, { recursive: true });
  }
  const runtimeRoot = realpathSync.native(runtime);
  const worker = join(runtimeRoot, 'tau-worker-probe.exe');
  copyFileSync(context.workerProbe, worker);
  const journal = join(journals, `${name}.acl.json`);
  const spec: WindowsLaunchSpec = {
    version: 1,
    executable: worker,
    executableDigest: digestOf(readFileSync(worker)),
    arguments: [],
    workingDirectory: artifacts,
    // eslint-disable-next-line @typescript-eslint/naming-convention -- an environment name
    environment: { SystemRoot: context.systemRoot },
    stdio: { kind: 'pipes', input: true },
    filesystem: { readable: [runtimeRoot], writable: [artifacts], readOnly: [], denied: [] },
    journal,
  };
  const session = openWindowsHelperSession(launcher, context.recordHelperDiagnostic);
  session.send({ type: 'spec', spec });
  const first = await session.frame((frame) => frame.type === 'ready' || frame.type === 'refused', 60_000);
  if (first.type !== 'ready') {
    session.end();
    await session.closed;
    return { first, journal };
  }
  session.send({ type: 'start' });
  const started = await session.frame(
    (frame) => frame.type === 'started' || frame.type === 'refused' || frame.type === 'cleanup-failed',
    60_000,
  );
  assert.equal(started.type, 'started', JSON.stringify(started));
  session.send({ type: 'input', bytes: new TextEncoder().encode(`${JSON.stringify({ op: 'echo', value: name })}\n`) });
  assert.equal(
    await context.waitUntil(() => session.stdout().includes('\n'), 30_000),
    true,
    `the worker did not answer: ${session.stdout()}`,
  );
  session.send({ type: 'close-input' });
  const exit = await session.frame((frame) => frame.type === 'exit' || frame.type === 'cleanup-failed', 60_000);
  await session.closed;
  const echoed = (JSON.parse(session.stdout().split('\n')[0]!) as Record<string, unknown>)['value'];
  return { first, journal, echoed: String(echoed), exit };
};

/** A launch that ran to its end: ready, the worker's echo, exit 0, and the journal restored and gone. */
const assertRan = (outcome: Awaited<ReturnType<typeof workerLaunch>>, name: string): void => {
  assert.equal(outcome.first.type, 'ready', JSON.stringify(outcome.first));
  assert.equal(outcome.echoed, name);
  assert.deepEqual(outcome.exit, { type: 'exit', exit: { exitCode: 0 } });
  assert.equal(existsSync(outcome.journal), false);
};

/** A launch refused before anything changed, `sandbox-unavailable` with `requirement`, and no journal written. */
const assertRefused = (outcome: Awaited<ReturnType<typeof workerLaunch>>, requirement: string): void => {
  assert.equal(outcome.first.type, 'refused', JSON.stringify(outcome.first));
  assert.equal(outcome.first.refusal.status, 'sandbox-unavailable', JSON.stringify(outcome.first));
  assert.equal(outcome.first.refusal.requirement, requirement, JSON.stringify(outcome.first));
  assert.equal(existsSync(outcome.journal), false);
};

/** The installed component as the launcher's `status --quick` reports it (the shared contract of charter W1). */
const installedComponent = (
  launcher: string,
): Readonly<{
  componentVersion: number;
  protocol: number;
  oldestSupportedLauncher: number;
  launcherProtocol: number;
}> => {
  const status = JSON.parse(
    execFileSync(launcher, ['status', '--quick'], { encoding: 'utf8', timeout: 30_000 }),
  ) as Record<string, unknown>;
  assert.equal(status['installed'], true, JSON.stringify(status));
  const { persons } = status;
  assert.ok(
    Array.isArray(persons) &&
      persons.length > 0 &&
      persons.every((person: unknown) => typeof (person as { sid?: unknown }).sid === 'string'),
    JSON.stringify(status),
  );
  const protocol = integer(status['protocol'], 'protocol');
  const oldestSupportedLauncher = integer(status['oldestSupportedLauncher'], 'oldestSupportedLauncher');
  assert.ok(oldestSupportedLauncher <= protocol, JSON.stringify(status));
  return {
    componentVersion: integer(status['componentVersion'], 'componentVersion'),
    protocol,
    oldestSupportedLauncher,
    launcherProtocol: integer(status['launcherProtocol'], 'launcherProtocol'),
  };
};

/**
 * C00: a launcher with other bytes and the same source launches against the installed runner. Before the protocol the
 * launcher refused it: "the installed runner differs from this helper" (spike S2b, qualification run 47072692110).
 *
 * @param context - The suite's root, launcher, probe and observers.
 */
export const rebuiltLauncherConformance = async (context: NativeWorkerContext): Promise<void> => {
  const original = readFileSync(context.helperPath);
  const rebuilt = launcherCopy(context, 'rebuilt', (image) =>
    Buffer.concat([image, Buffer.from(`\0tau-c00-${digestOf(image)}\0`.padEnd(512, '\0'), 'latin1')]),
  );
  /* Other bytes, same protocol. */
  assert.notEqual(digestOf(readFileSync(rebuilt)), digestOf(original));
  assert.equal(launcherProtocolOf(rebuilt), launcherProtocolOf(context.helperPath));
  /* The control: the launcher under test launches. */
  assertRan(await workerLaunch(context, context.helperPath, 'c00-control'), 'c00-control');
  assertRan(await workerLaunch(context, rebuilt, 'c00-rebuilt'), 'c00-rebuilt');
};

/**
 * C01: the oldest launcher the installed component serves launches; a launcher one protocol ahead of the component is
 * refused `component-outdated`, and one below the oldest it serves `app-outdated`, before anything changes.
 *
 * @param context - The suite's root, launcher, probe and observers.
 */
export const launcherProtocolRangeConformance = async (context: NativeWorkerContext): Promise<void> => {
  const installed = installedComponent(context.helperPath);
  assert.equal(installed.launcherProtocol, launcherProtocolOf(context.helperPath));
  /* The launcher under test is the newest: the component built from the same source serves it. */
  assert.equal(installed.launcherProtocol, installed.protocol);

  const oldest = stampedLauncher(context, installed.oldestSupportedLauncher);
  assertRan(await workerLaunch(context, oldest, 'c01-oldest'), 'c01-oldest');

  const ahead = stampedLauncher(context, installed.protocol + 1);
  assertRefused(await workerLaunch(context, ahead, 'c01-ahead'), windowsComponentOutdatedRequirement);
  assert.equal(installedComponent(ahead).launcherProtocol, installed.protocol + 1);

  if (installed.oldestSupportedLauncher > 0) {
    const behind = stampedLauncher(context, installed.oldestSupportedLauncher - 1);
    assertRefused(await workerLaunch(context, behind, 'c01-behind'), windowsAppOutdatedRequirement);
  }
};

/**
 * The launcher protocol rows, as `[id, title, body]`, for the conformance suite to register.
 *
 * @param context - Builds the suite's context when a row runs (its root exists only then).
 * @returns C00 and C01.
 */
export const launcherProtocolRows = (
  context: () => NativeWorkerContext,
): ReadonlyArray<readonly [string, string, () => Promise<void>]> => [
  [
    'C00',
    'a launcher with other bytes from the same source launches against the installed runner; no bytes are compared',
    async () => rebuiltLauncherConformance(context()),
  ],
  [
    'C01',
    'the oldest supported launcher launches against the newest component; a launcher one protocol ahead is refused component-outdated, one behind the oldest app-outdated',
    async () => launcherProtocolRangeConformance(context()),
  ],
];
