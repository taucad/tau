import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/*
 * I20/AC22: a revision machine is host-neutral. It may import XState, its
 * sibling machines, and types from this package's own contracts — nothing else.
 * A filesystem, git, React or DOM import here would put lifecycle logic on one
 * host's side of the seam.
 */

/* A path, not a URL's pathname: on Windows that is `/D:/…`, which `join` makes `D:\D:\…`. */
const sourceDirectory = fileURLToPath(new URL('.', import.meta.url));

const machineFiles = (): readonly string[] =>
  readdirSync(sourceDirectory)
    .filter((entry) => entry.endsWith('.machine.ts'))
    .map((entry) => join(sourceDirectory, entry));

type Import = Readonly<{ file: string; specifier: string; typeOnly: boolean }>;

const importsOf = (file: string): readonly Import[] =>
  [...readFileSync(file, 'utf8').matchAll(/^import\s+(type\s+)?[^;]*?from\s+'([^']+)';$/gmu)].map((match) => ({
    file,
    specifier: match[2] ?? '',
    typeOnly: match[1] !== undefined,
  }));

const importsXstate = (specifier: string): boolean => specifier === 'xstate';
const importsSiblingMachine = (specifier: string): boolean => /^#[a-z-]+\.machine\.js$/u.test(specifier);
/* `#github-repository-id.js` and `#revision-request-id.js` hold id kinds the machines' records and events carry; machines
 * take their types. */
const importsPackageContract = (specifier: string): boolean =>
  specifier === '#revision-port.js' ||
  specifier === '#revision-authority.js' ||
  specifier === '#remotes.js' ||
  specifier === '#github-repository-id.js' ||
  specifier === '#revision-request-id.js';

/*
 * The leaf modules a machine may call at runtime. I20/AC22 is about host
 * coupling — a filesystem, git, React or DOM import on one host's side of the
 * seam — and `refusal-markers.ts` imports nothing at all: it is a string the
 * server prints and a predicate over it, so both the transport classifier and
 * the scheduler can file the same refusal the same way without either
 * importing the other. `programming-fault.ts` is the same kind of leaf: a
 * predicate over the engine's own error classes, shared by the machine that
 * words a failure and the effects that log it. The row below pins the premise.
 */
const importsRuntimeLeaf = (specifier: string): boolean =>
  specifier === '#refusal-markers.js' || specifier === '#programming-fault.js';

/*
 * The machines' shared `schemas` helpers. `machine-schemas.ts` imports nothing
 * but XState's types: `eventSchemas()` returns an empty, type-only map, so a
 * machine that calls it is no more coupled to a host than one that calls
 * `types()` from XState itself. The row below pins the premise.
 */
const importsMachineSchemas = (specifier: string): boolean => specifier === '#machine-schemas.js';

/**
 * A machine's plain data types live beside it in `<name>.types.ts`, which imports
 * no XState, so the package root can re-export them while `xstate` stays an
 * optional peer. Machines take them type-only.
 */
const importsMachineTypes = (specifier: string): boolean => /^#[a-z-]+\.types\.js$/u.test(specifier);

describe('revision machine import boundary', () => {
  it('finds every machine subpath module', () => {
    expect(
      machineFiles()
        .map((file) => file.slice(sourceDirectory.length))
        .sort(),
    ).toEqual([
      'branch.machine.ts',
      'checkout.machine.ts',
      'checkouts.machine.ts',
      'project-revisions.machine.ts',
      'publish.machine.ts',
      'remote.machine.ts',
      'resolution.machine.ts',
      'restore.machine.ts',
      'sync.machine.ts',
      'turn.machine.ts',
    ]);
  });

  /* S48(10) asks for the boundary of every machine *subpath*, not every machine
   * file: a machine nothing exports is unreachable to a host, and a subpath
   * that names a module which is not a machine is a boundary nobody checks. */
  it('exports exactly one subpath per machine module', () => {
    const manifest = JSON.parse(readFileSync(join(sourceDirectory, '../package.json'), 'utf8')) as Readonly<{
      exports: Readonly<Record<string, string>>;
    }>;
    const subpaths = Object.entries(manifest.exports)
      .filter(([subpath]) => subpath.endsWith('-machine'))
      .map(([subpath, target]) => `${subpath} → ${target}`)
      .toSorted();

    expect(subpaths).toEqual(
      machineFiles()
        .map((file) => file.slice(sourceDirectory.length))
        .map((name) => `./${name.replace('.machine.ts', '-machine')} → ./src/${name}`)
        .toSorted(),
    );
  });

  it('imports only xstate, sibling machines and this package own types', () => {
    const offenders = machineFiles()
      .flatMap((file) => importsOf(file))
      .filter(
        (entry) =>
          !importsXstate(entry.specifier) &&
          !importsSiblingMachine(entry.specifier) &&
          !importsRuntimeLeaf(entry.specifier) &&
          !importsMachineSchemas(entry.specifier) &&
          !(importsPackageContract(entry.specifier) && entry.typeOnly) &&
          !(importsMachineTypes(entry.specifier) && entry.typeOnly),
      );

    expect(offenders).toEqual([]);
  });

  it('keeps every machine types module free of XState and of machines', () => {
    const typesModules = readdirSync(sourceDirectory).filter((name) => name.endsWith('.types.ts'));
    const offenders = typesModules
      .flatMap((name) => importsOf(join(sourceDirectory, name)))
      .filter(
        (entry) =>
          !entry.typeOnly ||
          importsXstate(entry.specifier) ||
          entry.specifier.startsWith('xstate/') ||
          importsSiblingMachine(entry.specifier) ||
          importsMachineSchemas(entry.specifier),
      );

    expect(typesModules.length).toBeGreaterThan(0);
    expect(offenders).toEqual([]);
  });

  /* MC-R23: every machine's own suite runs under `guardActors`, so a silent drop,
   * an unanswered timer or a fault fails the suite instead of passing unseen. */
  it('should guard every machine test with the shared harness', () => {
    const unguarded = machineFiles()
      .map((file) => file.replace(/\.machine\.ts$/u, '.machine.test.ts'))
      .filter((test) => !importsOf(test).some((entry) => entry.specifier === '@taucad/xstate-testing/inspect'))
      .map((test) => test.slice(sourceDirectory.length));

    expect(unguarded).toEqual([]);
  });

  it.each(['refusal-markers.ts', 'programming-fault.ts'])(
    'keeps the runtime-importable %s import-free, which is why it is allowed',
    (name) => {
      const leaf = readFileSync(join(sourceDirectory, name), 'utf8');

      expect(leaf).not.toMatch(/^import\s/mu);
    },
  );

  it('keeps the schema helpers to type-only XState imports, which is why they are allowed', () => {
    const helpers = readFileSync(join(sourceDirectory, 'machine-schemas.ts'), 'utf8');
    const imports = [...helpers.matchAll(/^import\s+(type\s+)?[^;]*?from\s+'([^']+)';$/gmu)];

    expect(imports.map((match) => [match[1] !== undefined, match[2]])).toEqual([[true, 'xstate']]);
  });

  it('imports nothing from the filesystem, git, node builtins, React or the DOM', () => {
    const forbidden =
      /from\s+'(?:@taucad\/filesystem[^']*|@taucad\/fs-bridge[^']*|isomorphic-git[^']*|node:[^']*|react[^']*|react-dom[^']*)'/u;

    const offenders = machineFiles().filter((file) => forbidden.test(readFileSync(file, 'utf8')));

    expect(offenders).toEqual([]);
  });

  it('proves the check is not vacuous: a non-machine module does import the filesystem', () => {
    const chatRef = readFileSync(join(sourceDirectory, 'chat-ref.ts'), 'utf8');

    expect(chatRef).toContain("from '@taucad/filesystem'");
  });
});
