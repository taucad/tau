/* eslint-disable @typescript-eslint/naming-convention -- Fixture names mirror TLA+ modules and environment variables. */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { checkProject, nightlyProject } from '#check.js';
import type { Expectation } from '#expected.js';

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

it.each([
  { mode: 'local', ci: false, status: 0 },
  { mode: 'CI', ci: true, status: 1 },
])('should discard stale simulated behaviours when tooling is unavailable in $mode', async ({ ci, status }) => {
  const root = mkdtempSync(path.join(tmpdir(), 'formal-nightly-'));
  roots.push(root);
  const projectRoot = path.join(root, 'packages/example');
  const specs = path.join(projectRoot, 'specs');
  const output = path.join(root, 'out/test-results/formal/packages/example/simulated');
  const stale = path.join(output, 'ExampleGraph.ndjson');
  const removedGraph = path.join(output, 'OtherGraph.ndjson');
  const sibling = path.join(path.dirname(output), 'keep.txt');
  mkdirSync(specs, { recursive: true });
  mkdirSync(output, { recursive: true });
  writeFileSync(
    path.join(specs, 'expected.json'),
    JSON.stringify({ graphs: { ExampleGraph: { config: 'Example.export.cfg', phase: 'phase' } } }),
  );
  writeFileSync(stale, '[{"act":"Init"}]\n');
  writeFileSync(removedGraph, '[{"act":"Init"}]\n');
  writeFileSync(sibling, 'keep me');
  const lines: string[] = [];

  const env = { PATH: '', JAVA_HOME: '/missing/java', ...(ci ? { CI: 'true' } : {}) };
  expect(await nightlyProject({ root, env }, projectRoot, { log: (line) => lines.push(line) })).toBe(status);
  expect(lines).toContain('SKIPPED packages/example simulation: java, tlc not found; run pnpm nx run formal:setup');
  expect(existsSync(stale)).toBe(false);
  expect(existsSync(removedGraph)).toBe(false);
  expect(existsSync(path.join(output, '.skipped'))).toBe(!ci);
  expect(readFileSync(sibling, 'utf8')).toBe('keep me');
});

it('should remove a trace whose graph is no longer declared', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'formal-nightly-'));
  roots.push(root);
  const projectRoot = path.join(root, 'packages/example');
  const specs = path.join(projectRoot, 'specs');
  const output = path.join(root, 'out/test-results/formal/packages/example/simulated');
  const removedGraph = path.join(output, 'RemovedGraph.ndjson');
  mkdirSync(specs, { recursive: true });
  mkdirSync(output, { recursive: true });
  writeFileSync(path.join(specs, 'expected.json'), '{}');
  writeFileSync(removedGraph, '[{"act":"Init"}]\n');

  expect(
    await nightlyProject({ root, env: { PATH: '', JAVA_HOME: '/missing/java' } }, projectRoot, {
      log: () => undefined,
    }),
  ).toBe(0);
  expect(existsSync(removedGraph)).toBe(false);
  expect(existsSync(path.join(output, '.skipped'))).toBe(false);
});

it('should reject an unsafe graph key before deleting simulation output', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'formal-nightly-'));
  roots.push(root);
  const projectRoot = path.join(root, 'packages/example');
  const specs = path.join(projectRoot, 'specs');
  const output = path.join(root, 'out/test-results/formal/packages/example/simulated');
  const victim = path.join(path.dirname(output), 'outside-victim.ndjson');
  mkdirSync(specs, { recursive: true });
  mkdirSync(output, { recursive: true });
  writeFileSync(
    path.join(specs, 'expected.json'),
    JSON.stringify({ graphs: { '../outside-victim': { config: 'Example.export.cfg', phase: 'phase' } } }),
  );
  writeFileSync(victim, 'keep me');

  expect(
    await nightlyProject({ root, env: { PATH: '', JAVA_HOME: '/missing/java' } }, projectRoot, {
      log: () => undefined,
    }),
  ).toBe(1);
  expect(readFileSync(victim, 'utf8')).toBe('keep me');
});

it('should reject a symlinked simulation parent without deleting outside files', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'formal-nightly-'));
  const outside = mkdtempSync(path.join(tmpdir(), 'formal-outside-'));
  roots.push(root, outside);
  const projectRoot = path.join(root, 'packages/example');
  const specs = path.join(projectRoot, 'specs');
  const simulationParent = path.join(root, 'out/test-results/formal/packages/example');
  const victim = path.join(outside, 'simulated/victim.txt');
  mkdirSync(specs, { recursive: true });
  mkdirSync(path.dirname(simulationParent), { recursive: true });
  mkdirSync(path.dirname(victim), { recursive: true });
  symlinkSync(outside, simulationParent, 'dir');
  writeFileSync(
    path.join(specs, 'expected.json'),
    JSON.stringify({ graphs: { ExampleGraph: { config: 'Example.export.cfg', phase: 'phase' } } }),
  );
  writeFileSync(victim, 'keep me');
  const lines: string[] = [];

  expect(
    await nightlyProject({ root, env: { PATH: '', JAVA_HOME: '/missing/java' } }, projectRoot, {
      log: (line) => lines.push(line),
    }),
  ).toBe(1);
  expect(readFileSync(victim, 'utf8')).toBe('keep me');
  expect(existsSync(path.join(outside, 'simulated/.skipped'))).toBe(false);
  expect(lines.some((line) => line.includes('symlink'))).toBe(true);
});

const familyProject = (): { readonly root: string; readonly projectRoot: string } => {
  const root = mkdtempSync(path.join(tmpdir(), 'formal-family-'));
  roots.push(root);
  const projectRoot = path.join(root, 'packages/example');
  for (const family of ['alpha', 'beta']) {
    mkdirSync(path.join(projectRoot, 'specs', family), { recursive: true });
    writeFileSync(path.join(projectRoot, 'specs', family, 'expected.json'), JSON.stringify({ configs: {} }));
  }
  return { root, projectRoot };
};

it('should check one family under its own target name when --family names it', async () => {
  const { root, projectRoot } = familyProject();
  const lines: string[] = [];

  const status = await checkProject(
    { root, env: { PATH: '', JAVA_HOME: '/missing/java' } },
    { tier: 'pr', projectRoot, family: 'alpha', log: (line) => lines.push(line) },
  );

  expect(status).toBe(0);
  expect(lines).toEqual([
    'SKIPPED packages/example:formal:tla:alpha: java, tlc not found; run pnpm nx run formal:setup',
  ]);
});

it('should fail a family that names no spec directory', async () => {
  const { root, projectRoot } = familyProject();
  const lines: string[] = [];

  const status = await checkProject(
    { root, env: { PATH: '' } },
    { tier: 'pr', projectRoot, family: 'gamma', log: (line) => lines.push(line) },
  );

  expect(status).toBe(1);
  expect(lines).toEqual(['packages/example:formal:tla:gamma: no specs/gamma/expected.json']);
});

it('should refuse a family at the lean tier', async () => {
  const { root, projectRoot } = familyProject();
  const lines: string[] = [];

  const status = await checkProject(
    { root, env: { PATH: '' } },
    { tier: 'lean', projectRoot, family: 'alpha', log: (line) => lines.push(line) },
  );

  expect(status).toBe(2);
  expect(lines).toEqual(['packages/example:formal:lean:alpha: --family selects a TLA+ family; the lean tier has none']);
});

/*
 * FORMAL_CHECKER=tlx: tlx repeats a recorded verdict, and TLC judges whatever tlx does not repeat. The stand-in
 * checkers print one line per configuration and append their name to `calls`, so a test sees who checked what.
 */
const checkerProject = (
  tlxSays: Readonly<Record<string, string>>,
  tlcSays: string,
  configs: Readonly<Record<string, Expectation>>,
): {
  /** The stand-in tlx's path. */
  readonly tlx: string;
  readonly run: (env: NodeJS.ProcessEnv) => Promise<number>;
  readonly calls: () => string[];
  readonly runs: () => unknown;
} => {
  const root = mkdtempSync(path.join(tmpdir(), 'formal-checker-'));
  roots.push(root);
  const projectRoot = path.join(root, 'packages/example');
  const specs = path.join(projectRoot, 'specs');
  const calls = path.join(root, 'calls');
  mkdirSync(specs, { recursive: true });
  writeFileSync(calls, '');
  writeFileSync(path.join(specs, 'expected.json'), JSON.stringify({ configs }));
  for (const config of Object.keys(configs)) {
    writeFileSync(path.join(specs, config), tlxSays[config] ?? 'Error: not supported');
  }
  const standIn = (name: string, script: string): string => {
    const bin = path.join(root, name);
    writeFileSync(bin, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    return bin;
  };
  const tools = {
    java: { bin: standIn('java', `echo tlc >> '${calls}'; echo '${tlcSays}'`), major: 25 },
    tlc: { jar: 'tla2tools.jar', community: 'CommunityModules-deps.jar' },
    // The arguments are `check -tlc <module> -config <config> …`; each configuration holds what tlx answers.
    tlx: { bin: standIn('tlx', `echo tlx >> '${calls}'; cat "$5"`) },
  };
  return {
    tlx: tools.tlx.bin,
    run: async (env) =>
      checkProject(
        { root, env: { PATH: process.env['PATH'], ...env } },
        { tier: 'nightly', projectRoot, tools, log: () => undefined },
      ),
    calls: () => readFileSync(calls, 'utf8').split('\n').filter(Boolean),
    runs: () =>
      (
        JSON.parse(
          readFileSync(path.join(root, 'out/reports/formal/packages/example/nightly/summary.json'), 'utf8'),
        ) as {
          readonly runs: unknown;
        }
      ).runs,
  };
};
const noError = 'Model checking completed. No error has been found.';
const nightlyPass: Expectation = { tier: 'nightly', expect: 'pass' };

it('should take a recorded verdict from tlx without starting TLC when FORMAL_CHECKER selects tlx', async () => {
  const project = checkerProject({ 'A.cfg': noError }, noError, { 'A.cfg': nightlyPass });

  expect(await project.run({ FORMAL_CHECKER: 'tlx' })).toBe(0);
  expect(project.calls()).toEqual(['tlx']);
  expect(project.runs()).toMatchObject([{ actual: 'pass', ok: true, checker: 'tlx' }]);
});

it('should check with TLC alone when FORMAL_CHECKER is unset, though tlx is installed', async () => {
  const project = checkerProject({ 'A.cfg': noError }, noError, { 'A.cfg': nightlyPass });

  expect(await project.run({})).toBe(0);
  expect(project.calls()).toEqual(['tlc']);
  expect(project.runs()).toMatchObject([{ checker: 'tlc' }]);
});

it.each([
  { tlx: 'Error: exceeds the maximum supported size', note: 'tlx: error (Error: exceeds the maximum supported size)' },
  { tlx: 'nothing it can read', note: 'tlx: error (no verdict in TLC output)' },
  { tlx: 'Error: Invariant Safe is violated.', note: 'tlx: violated Safe' },
])('should let TLC judge when tlx answers "$tlx"', async ({ tlx, note }) => {
  const agreeing = checkerProject({ 'A.cfg': tlx }, noError, { 'A.cfg': nightlyPass });
  expect(await agreeing.run({ FORMAL_CHECKER: 'tlx' })).toBe(0);
  expect(agreeing.calls()).toEqual(['tlx', 'tlc']);
  expect(agreeing.runs()).toMatchObject([{ actual: 'pass', ok: true, checker: 'tlc', note }]);

  const failing = checkerProject({ 'A.cfg': tlx }, 'Error: Invariant Safe is violated.', { 'A.cfg': nightlyPass });
  expect(await failing.run({ FORMAL_CHECKER: 'tlx' })).toBe(1);
  expect(failing.runs()).toMatchObject([{ actual: 'violated Safe', ok: false, checker: 'tlc', note }]);
});

it('should never accept a pass from tlx where a violation is recorded unless TLC passes it too', async () => {
  const witness: Expectation = { tier: 'nightly', expect: { violated: 'Safe' }, kind: 'witness' };
  const project = checkerProject({ 'A.cfg': noError }, 'Error: Invariant Safe is violated.', { 'A.cfg': witness });

  expect(await project.run({ FORMAL_CHECKER: 'tlx' })).toBe(0);
  expect(project.calls()).toEqual(['tlx', 'tlc']);
});

it('should give a configuration recorded for TLC to TLC at once', async () => {
  const project = checkerProject({ 'A.cfg': noError }, noError, { 'A.cfg': { ...nightlyPass, checker: 'tlc' } });

  expect(await project.run({ FORMAL_CHECKER: 'tlx' })).toBe(0);
  expect(project.calls()).toEqual(['tlc']);
});

it('should let TLC judge when tlx cannot start', async () => {
  const project = checkerProject({ 'A.cfg': noError }, noError, { 'A.cfg': nightlyPass });
  chmodSync(project.tlx, 0o644);

  expect(await project.run({ FORMAL_CHECKER: 'tlx' })).toBe(0);
  expect(project.calls()).toEqual(['tlc']);
  expect(project.runs()).toMatchObject([
    { ok: true, checker: 'tlc', note: expect.stringContaining('EACCES') as string },
  ]);
});
