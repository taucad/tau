// Tier-2 scenarios of the preparation host (W2 oracle, T1): a real store on disk, in-test archives and a hermetic
// registry `fetch`. The global `fetch` is replaced by a tripwire, so no scenario can reach the network.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { lstat, mkdir, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import type * as FsPromises from 'node:fs/promises';
import { createServer, get } from 'node:http';
import type { AddressInfo } from 'node:net';
import { basename, dirname, join, relative, sep } from 'node:path';

import { measureCapacityDomain } from '@taucad/filesystem';
import type * as Filesystem from '@taucad/filesystem';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { computeClosureIntegrity, computeTreeIntegrity } from '#preparation/closure-receipt.js';
import { PreparationError } from '#preparation/preparation-error.js';
import { createPreparationHost } from '#preparation/preparation-host.js';
import { readStoreGeneration, sha256Key } from '#preparation/preparation-store.js';
import type {
  CreatePreparationHostOptions,
  PluginPreparation,
  PreparationHost,
  PreparationPlugin,
  PrepareOutcome,
  SealClosureRefusal,
} from '#preparation/preparation-host.types.js';
import type { DependencyFile, DependencyVariant, HostIndicators } from '#preparation/preparation.types.js';

import {
  createFakeRegistry,
  forbidGlobalFetch,
  linuxHost,
  linuxTarget,
  originOf,
  dependencyFileOf,
  pluginOf,
  pythonFileBytes,
  pythonFiles,
  serveDependencyFiles,
  sha256Hex,
  tarGz,
  temporaryDirectory,
  utf8,
} from '#preparation/preparation.fixture.js';
import type { FakeRegistry } from '#preparation/preparation.fixture.js';

// `rm` passes through; a staging-cleanup scenario makes it fail the way Windows does while another process holds a
// handle in the folder.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>();
  return { ...actual, rm: vi.fn(actual.rm) };
});

vi.mock('@taucad/filesystem', async (importOriginal) => {
  const actual = await importOriginal<typeof Filesystem>();
  return { ...actual, measureCapacityDomain: vi.fn(actual.measureCapacityDomain) };
});

const packageName = '@taucad/demo';
const prepareTimeout = 30_000;

type Scenario = {
  readonly store: string;
  readonly hostPath: string;
  readonly registry: FakeRegistry;
  readonly bytes: ReturnType<typeof pythonFileBytes>;
  readonly dependencyFiles: readonly [DependencyFile, ...DependencyFile[]];
  readonly host: PreparationHost;
  readonly events: PluginPreparation[];
  /** Another host over the same store, as a second process or a restarted one sees it. */
  readonly reopen: (options?: Partial<CreatePreparationHostOptions>) => PreparationHost;
};

let cleanups: Array<() => Promise<void> | void> = [];

beforeEach(() => {
  vi.stubGlobal('fetch', forbidGlobalFetch());
});

afterEach(async () => {
  vi.unstubAllGlobals();
  for (const cleanup of cleanups.toReversed()) {
    // oxlint-disable-next-line no-await-in-loop -- cleanups run in reverse order
    await cleanup();
  }
  cleanups = [];
});

const scenario = async (
  options: {
    readonly variants?: (
      dependencyFiles: readonly [DependencyFile, ...DependencyFile[]],
    ) => readonly DependencyVariant[];
    readonly serve?: boolean;
    readonly host?: Partial<CreatePreparationHostOptions>;
    readonly seal?: PreparationPlugin['seal'];
    readonly launchSet?: PreparationPlugin['launchSet'];
  } = {},
): Promise<Scenario> => {
  const directory = await temporaryDirectory('tau-preparation-');
  cleanups.push(directory.remove);
  const store = join(directory.path, 'store');
  const hostPath = join(directory.path, 'tau-host.mjs');
  await writeFile(hostPath, '// host installation\n');
  const bytes = pythonFileBytes();
  const dependencyFiles = pythonFiles(bytes);
  const plugin = {
    ...pluginOf(packageName, {
      engine: options.variants?.(dependencyFiles) ?? [{ target: linuxTarget, files: dependencyFiles }],
    }),
    ...(options.seal === undefined ? {} : { seal: options.seal }),
    ...(options.launchSet === undefined ? {} : { launchSet: options.launchSet }),
  };
  const registry = createFakeRegistry();
  if (options.serve !== false) {
    serveDependencyFiles(
      registry,
      dependencyFiles.map(
        (dependencyFile) => [dependencyFile, bytes[dependencyFile.name as keyof typeof bytes]] as const,
      ),
    );
  }
  const reopen = (overrides: Partial<CreatePreparationHostOptions> = {}): PreparationHost => {
    const created = createPreparationHost({
      plugins: [plugin],
      store,
      hostPath,
      indicators: linuxHost,
      fetch: registry.fetch,
      tauVersion: '1.0.0',
      ...options.host,
      ...overrides,
    });
    cleanups.push(() => {
      created.dispose();
    });
    return created;
  };
  const host = reopen();
  const events: PluginPreparation[] = [];
  host.on('preparation', (event) => {
    events.push(event);
  });
  return { store, hostPath, registry, bytes, dependencyFiles, host, events, reopen };
};

const prepare = async (
  host: PreparationHost,
  input: { readonly offline?: boolean; readonly signal?: AbortSignal } = {},
): Promise<PrepareOutcome> =>
  host.prepare({
    package: packageName,
    signal: input.signal ?? AbortSignal.timeout(prepareTimeout),
    ...(input.offline === undefined ? {} : { offline: input.offline }),
  });

const readyReceipt = (outcome: PrepareOutcome) => {
  if (outcome.status !== 'ready') {
    throw new Error(`Expected ready, got ${JSON.stringify(outcome)}`);
  }
  const receipt = outcome.receipts['engine'];
  if (receipt === undefined) {
    throw new Error('No engine receipt');
  }
  return receipt;
};

const listFiles = async (root: string): Promise<string[]> => {
  try {
    const entries = await readdir(root, { recursive: true, withFileTypes: true });
    return entries
      .filter((entry) => !entry.isDirectory())
      .map((entry) => relative(root, join(entry.parentPath, entry.name)).split(sep).join('/'))
      .toSorted();
  } catch {
    return [];
  }
};

const entriesOf = async (path: string): Promise<string[]> => {
  try {
    const names = await readdir(path);
    return names.toSorted();
  } catch {
    return [];
  }
};

const exists = async (path: string): Promise<boolean> => {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
};

const blobPath = (store: string, bytes: Uint8Array<ArrayBuffer>): string =>
  join(store, 'blobs', 'sha256', sha256Hex(bytes));

const expectPreparationError = async (
  promise: Promise<unknown>,
  code: PreparationError['code'],
): Promise<PreparationError> => {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(PreparationError);
    expect((error as PreparationError).code).toBe(code);
    return error as PreparationError;
  }
  return expect.fail(`should have thrown ${code}`);
};

describe('createPreparationHost', () => {
  describe('happy path', () => {
    it('should seal a receipt that lists every file and prepare again with zero fetch calls', async () => {
      const { store, registry, dependencyFiles, host, events, reopen } = await scenario();

      const receipt = readyReceipt(await prepare(host));

      const files = await listFiles(receipt.root);
      const onDisk = files.filter((path) => path !== 'receipt.json');
      expect(receipt.files.map((row) => row.path)).toEqual(onDisk);
      expect(onDisk).toEqual(
        expect.arrayContaining([
          'python/bin/python3',
          'python/bin/python3.13',
          'python/lib/python3.13/os.py',
          'python/lib/python3.13/site-packages/demo/__init__.py',
          'python/share/man/man1/demo.1',
          'worker/worker.py',
        ]),
      );
      expect(receipt.files.find((row) => row.path === 'python/bin/python3')?.symlinkTarget).toBe('python3.13');
      expect(receipt.closureIntegrity).toBe(await computeClosureIntegrity(dependencyFiles));
      expect(receipt.treeIntegrity).toBe(await computeTreeIntegrity(receipt.files));
      expect(receipt.root).toBe(join(store, 'closures', 'sha256', sha256Key(receipt.closureIntegrity)));
      expect(receipt.dependencyFiles.map(({ name, acquiredFrom }) => [name, acquiredFrom])).toEqual(
        dependencyFiles.map((dependencyFile) => [
          dependencyFile.name,
          { kind: 'origin', location: originOf(dependencyFile.name) },
        ]),
      );
      expect(registry.calls.toSorted()).toEqual(
        dependencyFiles.map((dependencyFile) => originOf(dependencyFile.name)).toSorted(),
      );
      expect(await entriesOf(join(store, 'tmp'))).toEqual([]);
      expect(events.at(-1)?.state.status).toBe('ready');
      expect(await readStoreGeneration(store)).not.toBe('0');

      const again = reopen();
      await expect(again.inspect({ package: packageName })).resolves.toMatchObject({ state: { status: 'ready' } });
      expect(readyReceipt(await prepare(again)).treeIntegrity).toBe(receipt.treeIntegrity);
      expect(registry.calls).toHaveLength(dependencyFiles.length);
    });

    it('should report progress through downloading, verifying and extracting with bounded byte counts', async () => {
      const { host, events, dependencyFiles } = await scenario();

      await prepare(host);

      const preparing = events.flatMap(({ state }) => (state.status === 'preparing' ? [state] : []));
      expect(new Set(preparing.map((state) => state.phase))).toEqual(
        new Set(['downloading', 'verifying', 'extracting']),
      );
      const totalBytes = dependencyFiles.reduce((sum, dependencyFile) => sum + dependencyFile.byteLength, 0);
      for (const state of preparing) {
        expect(state.totalDependencyFiles).toBe(dependencyFiles.length);
        expect(state.totalBytes).toBe(totalBytes);
        expect(state.completedBytes).toBeLessThanOrEqual(totalBytes);
      }
      expect(new Set(preparing.map((state) => state.attemptId)).size).toBe(1);
    });
  });

  describe('seal step', () => {
    const bytecode = 'python/lib/python3.13/__pycache__/os.cpython-313.pyc';

    it('should receipt the files the seal step adds with normalised modes and cover them in treeIntegrity', async () => {
      const seen: Array<{ readonly root: string; readonly files: readonly string[] }> = [];
      const { store, host, events } = await scenario({
        seal: async ({ root, files }) => {
          seen.push({ root, files: files.map(({ path }) => path) });
          await mkdir(join(root, 'python', 'lib', 'python3.13', '__pycache__'), { recursive: true });
          await writeFile(join(root, ...bytecode.split('/')), 'compiled', { mode: 0o600 });
          return undefined;
        },
      });

      const receipt = readyReceipt(await prepare(host));

      const row = receipt.files.find(({ path }) => path === bytecode);
      expect(row).toEqual({ path: bytecode, byteLength: 8, sha256: sha256Hex(utf8('compiled')), mode: 0o644 });
      const written = await stat(join(receipt.root, ...bytecode.split('/')));
      expect(written.mode % 0o1000).toBe(0o644);
      expect(receipt.treeIntegrity).toBe(await computeTreeIntegrity(receipt.files));
      expect(seen).toHaveLength(1);
      expect(seen[0]?.root.startsWith(join(store, 'tmp'))).toBe(true);
      expect(seen[0]?.files).toEqual(receipt.files.filter(({ path }) => path !== bytecode).map(({ path }) => path));
      expect(events.some(({ state }) => state.status === 'preparing' && state.phase === 'sealing')).toBe(true);
    });

    it("should hand the seal step an empty scratch directory in the store's staging area, outside the closure, and remove it", async () => {
      const seen: Array<{ readonly root: string; readonly scratch: string; readonly empty: boolean }> = [];
      const { store, host } = await scenario({
        seal: async ({ root, scratch }) => {
          const entries = await readdir(scratch);
          seen.push({ root, scratch, empty: entries.length === 0 });
          await writeFile(join(scratch, 'work.txt'), 'temporary');
          return undefined;
        },
      });

      const receipt = readyReceipt(await prepare(host));

      expect(seen).toHaveLength(1);
      const [{ root, scratch, empty }] = seen as [(typeof seen)[number]];
      expect(empty).toBe(true);
      expect(scratch.startsWith(join(store, 'tmp'))).toBe(true);
      expect(relative(root, scratch).startsWith('..')).toBe(true);
      expect(existsSync(scratch)).toBe(false);
      expect(receipt.files.some(({ path }) => path.endsWith('work.txt'))).toBe(false);
    });

    it("should end blocked with the seal step's refusal, seal nothing and keep the verified blobs", async () => {
      const { store, bytes, host } = await scenario({
        seal: async () => ({
          reason: 'missing-system-library',
          message: 'needs libGL.so.1',
          detail: { library: 'libGL.so.1' },
        }),
      });

      const outcome = await prepare(host);

      expect(outcome).toMatchObject({
        status: 'blocked',
        reason: 'missing-system-library',
        message: 'needs libGL.so.1',
        detail: { library: 'libGL.so.1' },
      });
      expect(await entriesOf(join(store, 'closures', 'sha256'))).toEqual([]);
      expect(await entriesOf(join(store, 'tmp'))).toEqual([]);
      expect(await exists(blobPath(store, bytes.python))).toBe(true);
    });

    it('should remove and regenerate every sealed file when a repair finds one damaged', async () => {
      let runs = 0;
      const { host } = await scenario({
        // Like bytecode compilation, the step leaves a file it finds present untouched.
        seal: async ({ root }) => {
          runs += 1;
          await mkdir(join(root, 'python', 'lib', 'python3.13', '__pycache__'), { recursive: true });
          if (!(await exists(join(root, ...bytecode.split('/'))))) {
            await writeFile(join(root, ...bytecode.split('/')), 'compiled');
          }
          return undefined;
        },
      });
      const receipt = readyReceipt(await prepare(host));
      await writeFile(join(receipt.root, ...bytecode.split('/')), 'tampered');

      const [stale] = await host.verify({ package: packageName, signal: AbortSignal.timeout(prepareTimeout) });
      const [repaired] = await host.verify({
        package: packageName,
        repair: true,
        offline: true,
        signal: AbortSignal.timeout(prepareTimeout),
      });
      const [intact] = await host.verify({ package: packageName, signal: AbortSignal.timeout(prepareTimeout) });

      expect(stale).toMatchObject({ status: 'stale', dependencyFiles: [], files: [bytecode] });
      expect(repaired).toMatchObject({ status: 'repaired', dependencyFiles: [] });
      expect(intact).toMatchObject({ status: 'intact' });
      expect(runs).toBe(2);
    });

    it("should end blocked with the seal step's refusal when a newer Tau repairs a closure on a host that lost a library", async () => {
      let libraryPresent = true;
      const refusal: SealClosureRefusal = {
        reason: 'missing-system-library',
        message: 'needs libGL.so.1',
        detail: { library: 'libGL.so.1' },
      };
      const { host, reopen } = await scenario({
        seal: async ({ root }) => {
          if (!libraryPresent) {
            return refusal;
          }
          await mkdir(join(root, 'python', 'lib', 'python3.13', '__pycache__'), { recursive: true });
          await writeFile(join(root, ...bytecode.split('/')), 'compiled');
          return undefined;
        },
      });
      const receipt = readyReceipt(await prepare(host));
      await writeFile(join(receipt.root, ...bytecode.split('/')), 'tampered');
      libraryPresent = false;
      const upgraded = reopen({ tauVersion: '2.0.0' });

      await expect(prepare(upgraded, { offline: true })).resolves.toMatchObject({ status: 'blocked', ...refusal });
      // The refused repair leaves the closure unsealed: no reader reports it intact, and no launch uses it.
      await expect(
        upgraded.verify({
          package: packageName,
          repair: true,
          offline: true,
          signal: AbortSignal.timeout(prepareTimeout),
        }),
      ).resolves.toMatchObject([{ status: 'absent', files: [] }]);
      await expect(upgraded.inspect({ package: packageName })).resolves.toMatchObject({ state: { status: 'idle' } });
      await expect(upgraded.inspectLaunch({ package: packageName })).resolves.toEqual({ status: 'idle' });
      libraryPresent = true;
      const rebuilt = readyReceipt(await prepare(upgraded, { offline: true }));
      expect(rebuilt).toMatchObject({ tauVersion: '2.0.0', treeIntegrity: receipt.treeIntegrity });
    });

    it('should repair through a seal step that refuses any file it did not expect, as Build123d does (S4)', async () => {
      const roots: string[][] = [];
      const { store, bytes, host } = await scenario({
        // Like Build123d's compileall check: only the dependency files' files and bytecode may be under the root.
        seal: async ({ root, files }) => {
          const present = await listFiles(root);
          roots.push(present);
          const known = new Set(files.map(({ path }) => path));
          const unexpected = present.filter((path) => !known.has(path) && path !== bytecode);
          if (unexpected.length > 0) {
            throw new PreparationError(
              'EXTRACTION_REFUSED',
              `left files that are not bytecode: ${unexpected.join(', ')}`,
            );
          }
          await mkdir(join(root, 'python', 'lib', 'python3.13', '__pycache__'), { recursive: true });
          await writeFile(join(root, ...bytecode.split('/')), 'compiled');
          return undefined;
        },
        launchSet: () => ['python/bin/python3', 'worker/worker.py'],
      });
      const receipt = readyReceipt(await prepare(host));
      await rm(join(receipt.root, ...bytecode.split('/')));
      await rm(blobPath(store, bytes.demo));

      const [repaired] = await host.verify({
        package: packageName,
        repair: true,
        offline: true,
        signal: AbortSignal.timeout(prepareTimeout),
      });
      const [intact] = await host.verify({ package: packageName, signal: AbortSignal.timeout(prepareTimeout) });

      expect(repaired).toMatchObject({ status: 'repaired', dependencyFiles: [], files: [bytecode] });
      expect(intact).toMatchObject({ status: 'intact' });
      expect(roots).toHaveLength(2);
      expect(roots.flat().filter((path) => path === 'receipt.json' || path === 'launch.json')).toEqual([]);
    });

    it('should leave a closure whose repair fails unsealed, so nothing reports it intact, and rebuild it on prepare', async () => {
      let failRepair = false;
      const { host } = await scenario({
        seal: async ({ root }) => {
          await mkdir(join(root, 'python', 'lib', 'python3.13', '__pycache__'), { recursive: true });
          // Like compileall, the step restores the file before it fails: the tree then matches the receipt again.
          await writeFile(join(root, ...bytecode.split('/')), 'compiled');
          if (failRepair) {
            throw new PreparationError('EXTRACTION_REFUSED', 'the seal step failed after it wrote its files');
          }
          return undefined;
        },
      });
      const receipt = readyReceipt(await prepare(host));
      await writeFile(join(receipt.root, ...bytecode.split('/')), 'tampered');
      failRepair = true;

      await expectPreparationError(
        host.verify({ package: packageName, repair: true, offline: true, signal: AbortSignal.timeout(prepareTimeout) }),
        'EXTRACTION_REFUSED',
      );
      const [after] = await host.verify({ package: packageName, signal: AbortSignal.timeout(prepareTimeout) });

      expect(after).toMatchObject({ status: 'absent' });
      expect(await exists(join(receipt.root, 'receipt.json'))).toBe(false);
      await expect(host.inspect({ package: packageName })).resolves.toMatchObject({ state: { status: 'idle' } });
      failRepair = false;
      expect(readyReceipt(await prepare(host, { offline: true })).treeIntegrity).toBe(receipt.treeIntegrity);
      await expect(
        host.verify({ package: packageName, signal: AbortSignal.timeout(prepareTimeout) }),
      ).resolves.toMatchObject([{ status: 'intact' }]);
    });
  });

  describe('launch index', () => {
    const launchSet = (): readonly string[] => ['python/bin/python3', 'worker/worker.py'];

    it('should seal a launch index of the launch set rows that treeIntegrity covers', async () => {
      const { host } = await scenario({ launchSet });

      const receipt = readyReceipt(await prepare(host));
      const index = JSON.parse(await readFile(join(receipt.root, 'launch.json'), 'utf8')) as {
        readonly files: ReadonlyArray<{ readonly path: string }>;
      };

      expect(index).toEqual({
        schemaVersion: 1,
        package: packageName,
        dependency: 'engine',
        closureIntegrity: receipt.closureIntegrity,
        files: receipt.files.filter(({ path }) => launchSet().includes(path)),
      });
      const row = receipt.files.find(({ path }) => path === 'launch.json');
      const indexBytes = new Uint8Array(await readFile(join(receipt.root, 'launch.json')));
      expect(row).toMatchObject({ mode: 0o644, sha256: sha256Hex(indexBytes) });
      expect(row?.dependencyFile).toBeUndefined();
      expect(receipt.treeIntegrity).toBe(await computeTreeIntegrity(receipt.files));
      // The version stamp leads the receipt, so a launch reads it from the head.
      const written = await readFile(join(receipt.root, 'receipt.json'), 'utf8');
      expect(written.startsWith('{\n  "tauVersion": "1.0.0",')).toBe(true);
    });

    it('should answer a launch from the index and the receipt head alone, as inspect answers it', async () => {
      const { host, reopen } = await scenario({ launchSet });
      await expect(host.inspectLaunch({ package: packageName })).resolves.toEqual({ status: 'idle' });
      const receipt = readyReceipt(await prepare(host));

      const launch = await host.inspectLaunch({ package: packageName });

      expect(launch).toEqual({
        status: 'ready',
        closures: {
          engine: {
            package: packageName,
            dependency: 'engine',
            root: receipt.root,
            closureIntegrity: receipt.closureIntegrity,
            files: receipt.files.filter(({ path }) => launchSet().includes(path)),
          },
        },
      });
      // Only the head of the receipt is read: a body no parser accepts does not change the launch's answer.
      const text = await readFile(join(receipt.root, 'receipt.json'), 'utf8');
      await writeFile(join(receipt.root, 'receipt.json'), `${text.slice(0, 200)} not json`);
      await expect(host.inspect({ package: packageName })).resolves.toMatchObject({ state: { status: 'idle' } });
      await expect(host.inspectLaunch({ package: packageName })).resolves.toEqual(launch);
      await writeFile(join(receipt.root, 'receipt.json'), text);
      // A receipt from another Tau version is stale for a launch too, and an unsealed closure is absent.
      await expect(reopen({ tauVersion: '2.0.0' }).inspectLaunch({ package: packageName })).resolves.toEqual({
        status: 'idle',
      });
      await rm(join(receipt.root, 'receipt.json'));
      await expect(host.inspectLaunch({ package: packageName })).resolves.toEqual({ status: 'idle' });
    });

    it('should read the full receipt for a closure sealed without a launch index', async () => {
      const { host } = await scenario();
      const receipt = readyReceipt(await prepare(host));

      expect(await exists(join(receipt.root, 'launch.json'))).toBe(false);
      await expect(host.inspectLaunch({ package: packageName })).resolves.toMatchObject({
        status: 'ready',
        closures: { engine: { root: receipt.root, files: receipt.files } },
      });
    });

    it('should catch a changed launch index on verify and rewrite it without running the seal step', async () => {
      let runs = 0;
      const { host } = await scenario({
        launchSet,
        seal: async () => {
          runs += 1;
          return undefined;
        },
      });
      const receipt = readyReceipt(await prepare(host));
      const path = join(receipt.root, 'launch.json');
      const original = await readFile(path, 'utf8');
      const worker = receipt.files.find((row) => row.path === 'worker/worker.py')!;
      await writeFile(path, original.replace(worker.sha256, '0'.repeat(64)));

      const [stale] = await host.verify({ package: packageName, signal: AbortSignal.timeout(prepareTimeout) });
      const [repaired] = await host.verify({
        package: packageName,
        repair: true,
        offline: true,
        signal: AbortSignal.timeout(prepareTimeout),
      });

      expect(stale).toMatchObject({ status: 'stale', dependencyFiles: [], files: ['launch.json'] });
      expect(repaired).toMatchObject({ status: 'repaired', dependencyFiles: [] });
      expect(await readFile(path, 'utf8')).toBe(original);
      expect(runs).toBe(1);
    });
  });

  describe('failures', () => {
    it('should propagate sanitized nested transport codes without sealing a closure', async () => {
      const { store, registry, reopen } = await scenario();
      const host = reopen({
        fetch: async (input, init) => {
          if ((input instanceof Request ? input.url : String(input)) === originOf('demo')) {
            throw new TypeError('private transport details', {
              cause: Object.assign(new Error('private address'), { code: 'ETIMEDOUT' }),
            });
          }
          return registry.fetch(input, init);
        },
      });
      const error = await expectPreparationError(prepare(host), 'DOWNLOAD_FAILED');
      expect(error.message).toContain('Transport attempt 3/3; codes: ETIMEDOUT');
      expect(error.message).not.toContain('private transport details');
      expect(error.message).not.toContain('private address');
      expect(error.cause).toMatchObject({
        reason: 'transport',
        cause: { message: 'Transport attempt 3/3; codes: ETIMEDOUT' },
      });
      expect(await entriesOf(join(store, 'closures', 'sha256'))).toEqual([]);
    });

    it('should name the URL and size on DOWNLOAD_FAILED, keep verified blobs and fetch only the missing dependency file on retry', async () => {
      const { store, registry, bytes, host, events } = await scenario();
      let release = (): void => undefined;
      registry.route(originOf('demo'), {
        status: 404,
        hold: new Promise((resolve) => {
          release = resolve;
        }),
      });

      const pending = expectPreparationError(prepare(host), 'DOWNLOAD_FAILED');
      await vi.waitFor(
        async () => {
          expect(await exists(blobPath(store, bytes.python))).toBe(true);
          expect(await exists(blobPath(store, bytes['worker.py']))).toBe(true);
        },
        { timeout: prepareTimeout },
      );
      release();
      const error = await pending;

      expect(error.message).toContain(originOf('demo'));
      expect(error.message).toContain(`(${(bytes.demo.byteLength / 1e6).toFixed(1)} MB)`);
      expect(events.at(-1)?.state).toMatchObject({ status: 'failed', code: 'DOWNLOAD_FAILED' });
      expect(await entriesOf(join(store, 'closures', 'sha256'))).toEqual([]);
      expect(await entriesOf(join(store, 'tmp'))).toEqual([]);

      registry.route(originOf('demo'), { bytes: bytes.demo });
      await expect(prepare(host)).resolves.toMatchObject({ status: 'ready' });
      expect(registry.count(originOf('demo'))).toBe(2);
      expect(registry.count(originOf('python'))).toBe(1);
      expect(registry.count(originOf('worker.py'))).toBe(1);
    });

    it('should refuse tampered bytes with INTEGRITY_MISMATCH and write nothing under closures', async () => {
      const { store, registry, bytes, host } = await scenario();
      const tampered = new Uint8Array(bytes.demo);
      const flipped = tampered.length - 30;
      tampered[flipped] = ((tampered[flipped] ?? 0) + 1) % 256;
      registry.route(originOf('demo'), { bytes: tampered });

      const error = await expectPreparationError(prepare(host), 'INTEGRITY_MISMATCH');

      expect(error.message).toContain(originOf('demo'));
      expect(await entriesOf(join(store, 'closures', 'sha256'))).toEqual([]);
      expect(await exists(blobPath(store, tampered))).toBe(false);
      expect(await exists(blobPath(store, bytes.demo))).toBe(false);
    });

    it('should refuse an archive that escapes its destination and leave no staging behind', async () => {
      const hostile = tarGz(
        { name: 'python/bin/python3', data: 'ok' },
        { name: '../../escape.sh', data: 'echo pwned' },
      );
      const { store, registry, host, events } = await scenario({
        variants: (dependencyFiles) => [
          {
            target: linuxTarget,
            files: [
              dependencyFileOf({
                name: 'python',
                bytes: hostile,
                format: 'tar.gz',
                destination: 'python',
                stripComponents: 1,
              }),
              ...dependencyFiles.slice(1),
            ],
          },
        ],
      });
      registry.route(originOf('python'), { bytes: hostile });

      const error = await expectPreparationError(prepare(host), 'EXTRACTION_REFUSED');

      expect(error.message).toContain('Dependency file python (tar.gz) was refused while unpacking');
      expect(events.at(-1)?.state).toMatchObject({ status: 'failed', code: 'EXTRACTION_REFUSED' });
      expect(await entriesOf(join(store, 'closures', 'sha256'))).toEqual([]);
      expect(await entriesOf(join(store, 'tmp'))).toEqual([]);
      expect(await exists(join(store, 'escape.sh'))).toBe(false);
    });

    it('should refuse with STORE_EXHAUSTED before any download when the volume cannot hold the closure', async () => {
      const { registry, host } = await scenario();
      vi.mocked(measureCapacityDomain).mockResolvedValueOnce({
        outcome: 'measured',
        freeBytes: 4096,
        totalBytes: 64 * 1024 ** 3,
      });

      const error = await expectPreparationError(prepare(host), 'STORE_EXHAUSTED');

      expect(error.message).toContain('tau prepare --gc');
      expect(registry.calls).toEqual([]);
    });
  });

  describe('staging cleanup', () => {
    // Windows refuses to delete a folder while another process (Defender, Search indexing, a backup agent) holds a
    // handle in it. 2088 probe run 47018853890 job 1: one EBUSY on the attempt's staging failed the first render.
    const holdStaging = (store: string, held: (path: string) => boolean): void => {
      const passThrough = vi.mocked(rm).getMockImplementation()!;
      vi.mocked(rm).mockImplementation(async (path, options) => {
        if (dirname(String(path)) === join(store, 'tmp') && held(String(path))) {
          throw Object.assign(new Error(`EBUSY: resource busy or locked, rmdir '${String(path)}'`), { code: 'EBUSY' });
        }
        return passThrough(path, options);
      });
      cleanups.push(() => {
        vi.mocked(rm).mockImplementation(passThrough);
      });
    };

    it('should stay ready when the sealed attempt staging cannot be removed', async () => {
      const { store, registry, host, reopen } = await scenario();
      holdStaging(store, () => true);

      const receipt = readyReceipt(await prepare(host));

      expect(await listFiles(receipt.root)).toContain('python/bin/python3');
      expect(await entriesOf(join(store, 'tmp'))).toHaveLength(1);
      const calls = registry.calls.length;
      readyReceipt(await prepare(reopen()));
      expect(registry.calls).toHaveLength(calls);
    });

    it('should prepare when abandoned staging cannot be swept', async () => {
      const { store, host } = await scenario();
      await mkdir(join(store, 'tmp', 'gc-held'), { recursive: true });
      holdStaging(store, (path) => basename(path) === 'gc-held');

      readyReceipt(await prepare(host));

      expect(await entriesOf(join(store, 'tmp'))).toEqual(['gc-held']);
    });
  });

  describe('cancellation', () => {
    it.each(['downloading', 'verifying', 'extracting'] as const)(
      'should resolve cancelled at %s, keep only verified blobs and delete staging',
      async (phase) => {
        const { store, bytes, host } = await scenario();
        const controller = new AbortController();
        let cancelledAt: string | undefined;
        host.on('preparation', ({ state }) => {
          if (state.status === 'preparing' && state.phase === phase && !controller.signal.aborted) {
            cancelledAt = state.dependencyFile;
            controller.abort(new Error('cancelled by the test'));
          }
        });

        const outcome = await prepare(host, { signal: controller.signal });

        expect(outcome.status).toBe('cancelled');
        await vi.waitFor(async () => {
          expect(await entriesOf(join(store, 'tmp'))).toEqual([]);
        });
        expect(await entriesOf(join(store, 'closures', 'sha256'))).toEqual([]);
        const blobs = await entriesOf(join(store, 'blobs', 'sha256'));
        for (const name of blobs) {
          // oxlint-disable-next-line no-await-in-loop -- a handful of blobs
          expect(sha256Hex(new Uint8Array(await readFile(join(store, 'blobs', 'sha256', name))))).toBe(name);
        }
        if (phase !== 'downloading') {
          expect(blobs).toContain(sha256Hex(bytes[cancelledAt as keyof typeof bytes]));
        }
      },
    );
  });

  describe('joining', () => {
    it('should join one attempt per selection with one fetch per dependency file and strictly increasing revisions', async () => {
      const { registry, dependencyFiles, host, events } = await scenario();

      const [first, second] = await Promise.all([
        prepare(host),
        host.prepare({ package: packageName, dependencies: ['engine'], signal: AbortSignal.timeout(prepareTimeout) }),
      ]);

      expect(first.status).toBe('ready');
      expect(second.status).toBe('ready');
      expect(first.status === 'ready' && second.status === 'ready' && first.attemptId === second.attemptId).toBe(true);
      for (const dependencyFile of dependencyFiles) {
        expect(registry.count(originOf(dependencyFile.name))).toBe(1);
      }
      const revisions = events.map(({ revision }) => revision);
      expect(revisions).toEqual(revisions.toSorted((left, right) => left - right));
      expect(new Set(revisions).size).toBe(revisions.length);
    });

    it('should keep the attempt running for the remaining caller when one joined caller aborts', async () => {
      const { registry, host } = await scenario();
      let release = (): void => undefined;
      registry.route(originOf('demo'), {
        bytes: pythonFileBytes().demo,
        holdBody: new Promise((resolve) => {
          release = resolve;
        }),
      });
      const leaving = new AbortController();

      const left = prepare(host, { signal: leaving.signal });
      const stays = prepare(host);
      leaving.abort();
      const leftOutcome = await left;
      release();

      expect(leftOutcome.status).toBe('cancelled');
      await expect(stays).resolves.toMatchObject({ status: 'ready' });
    });

    it('should start a fresh attempt for a call made right after every caller cancelled, while those callers see the cancellation', async () => {
      const { store, registry, reopen } = await scenario();
      /* The first download of the wheel ignores its abort until released, so the cancelled attempt is still winding
       * down when the retry arrives. */
      const stuck = Promise.withResolvers<void>();
      let held = false;
      const host = reopen({
        fetch: async (input, init) => {
          const url = input instanceof Request ? input.url : String(input);
          if (!held && url === originOf('demo')) {
            held = true;
            await stuck.promise;
          }
          return registry.fetch(input, init);
        },
      });
      const events: PluginPreparation[] = [];
      host.on('preparation', (event) => {
        events.push(event);
      });
      const cancel = new AbortController();
      const joined = [prepare(host, { signal: cancel.signal }), prepare(host, { signal: cancel.signal })];
      await vi.waitFor(() => {
        expect(held).toBe(true);
      });

      cancel.abort(new Error('cancelled by the test'));
      const cancelled = await Promise.all(joined);
      const retried = await Promise.race([
        prepare(host),
        new Promise<'joined the cancelled attempt'>((resolve) => {
          setTimeout(resolve, 5000, 'joined the cancelled attempt');
        }),
      ]);
      stuck.resolve();
      await vi.waitFor(async () => {
        expect(await entriesOf(join(store, 'tmp'))).toEqual([]);
      });

      const [cancelledId] = cancelled.map((outcome) => outcome.attemptId);
      expect(cancelled).toEqual([
        { status: 'cancelled', attemptId: cancelledId },
        { status: 'cancelled', attemptId: cancelledId },
      ]);
      expect(retried).toMatchObject({ status: 'ready' });
      expect(typeof retried === 'object' && retried.attemptId !== cancelledId).toBe(true);
      /* The cancelled attempt ends without reporting over the newer one: the last state is the retry's ready. */
      expect(events.at(-1)?.state).toMatchObject({ status: 'ready' });
      expect(
        events.filter(
          ({ state }) => 'attemptId' in state && state.attemptId === cancelledId && state.status !== 'preparing',
        ),
      ).toEqual([]);
    });
  });

  describe('offline', () => {
    it('should answer blocked offline-miss on a cold store with zero fetch calls', async () => {
      const { store, registry, host } = await scenario();

      const outcome = await prepare(host, { offline: true });

      expect(outcome).toMatchObject({ status: 'blocked', reason: 'offline-miss' });
      expect(outcome.status === 'blocked' && outcome.message).toContain('python, demo, worker.py');
      expect(registry.calls).toEqual([]);
      expect(await entriesOf(join(store, 'tmp'))).toEqual([]);
    });

    it('should prepare offline from a seed matched by name and digest', async () => {
      const seed = await temporaryDirectory('tau-seed-');
      cleanups.push(seed.remove);
      const { registry, bytes, host } = await scenario({ host: { seed: seed.path } });
      await mkdir(join(seed.path, 'blobs', 'sha256'), { recursive: true });
      for (const fileBytes of Object.values(bytes)) {
        // oxlint-disable-next-line no-await-in-loop -- three seed files
        await writeFile(join(seed.path, 'blobs', 'sha256', sha256Hex(fileBytes)), fileBytes);
      }

      const receipt = readyReceipt(await prepare(host, { offline: true }));

      expect(registry.calls).toEqual([]);
      expect(receipt.dependencyFiles.every(({ acquiredFrom }) => acquiredFrom.kind === 'seed')).toBe(true);
    });

    it('should skip a seed file whose bytes do not hash to its name', async () => {
      const seed = await temporaryDirectory('tau-seed-');
      cleanups.push(seed.remove);
      const { registry, bytes, host } = await scenario({ host: { seed: seed.path } });
      await mkdir(join(seed.path, 'blobs', 'sha256'), { recursive: true });
      await writeFile(join(seed.path, 'blobs', 'sha256', sha256Hex(bytes.python)), bytes.python);
      await writeFile(join(seed.path, 'blobs', 'sha256', sha256Hex(bytes.demo)), utf8('not the wheel'));

      const receipt = readyReceipt(await prepare(host));

      expect(receipt.dependencyFiles.map(({ name, acquiredFrom }) => [name, acquiredFrom.kind])).toEqual([
        ['python', 'seed'],
        ['demo', 'origin'],
        ['worker.py', 'origin'],
      ]);
      expect(registry.calls.toSorted()).toEqual([originOf('demo'), originOf('worker.py')]);
    });
  });

  describe('mirror', () => {
    const mirror = 'http://127.0.0.1:8123/tau/';

    it('should try the mirror before every manifest URL', async () => {
      const { registry, bytes, host } = await scenario({ serve: false, host: { mirror: { baseUrl: mirror } } });
      for (const fileBytes of Object.values(bytes)) {
        registry.route(`${mirror}blobs/sha256/${sha256Hex(fileBytes)}`, { bytes: fileBytes });
      }

      const receipt = readyReceipt(await prepare(host));

      expect(registry.calls.every((url) => url.startsWith(mirror))).toBe(true);
      expect(receipt.dependencyFiles.every(({ acquiredFrom }) => acquiredFrom.kind === 'mirror')).toBe(true);
    });

    it('should fall back to the manifest URL after a mirror miss unless no-fallback is set', async () => {
      const open = await scenario({ host: { mirror: { baseUrl: mirror } } });
      const missing = `${mirror}blobs/sha256/${sha256Hex(open.bytes.demo)}`;

      await expect(prepare(open.host)).resolves.toMatchObject({ status: 'ready' });
      expect(open.registry.calls.filter((url) => url === missing || url === originOf('demo'))).toEqual([
        missing,
        originOf('demo'),
      ]);

      const locked = await scenario({ host: { mirror: { baseUrl: mirror, noFallback: true } } });
      const error = await expectPreparationError(prepare(locked.host), 'DOWNLOAD_FAILED');

      expect(error.message).toContain(`${mirror}blobs/sha256/`);
      expect(locked.registry.calls.filter((url) => url.startsWith('https://registry.example/'))).toEqual([]);
    });

    it(
      'should never ask a no-fallback mirror for a dependency file its package ships (X51, I10)',
      { timeout: prepareTimeout },
      async () => {
        const directory = await temporaryDirectory('tau-preparation-in-package-');
        cleanups.push(directory.remove);
        const packageRoot = join(directory.path, 'package');
        await mkdir(join(packageRoot, 'python'), { recursive: true });
        const bytes = pythonFileBytes();
        await writeFile(join(packageRoot, 'python', 'worker.py'), bytes['worker.py']);
        const [python, demo, worker] = pythonFiles(bytes);
        const inPackage: DependencyFile = { ...worker!, origin: { kind: 'packagePath', path: 'python/worker.py' } };
        const external = { [sha256Hex(bytes.python)]: bytes.python, [sha256Hex(bytes.demo)]: bytes.demo };

        // A recording mirror over node:http: every request is logged; it holds only the external dependency files.
        const requests: string[] = [];
        const server = createServer((request, response) => {
          requests.push(`${request.method ?? ''} ${request.url ?? ''}`);
          const blob =
            external[/^\/tau\/blobs\/sha256\/(?<hex>[\da-f]{64})$/u.exec(request.url ?? '')?.groups?.['hex'] ?? ''];
          if (blob === undefined) {
            response.writeHead(404).end();
            return;
          }
          response.writeHead(200, { 'content-length': String(blob.byteLength) }).end(blob);
        });
        await new Promise<void>((resolve) => {
          server.listen(0, '127.0.0.1', resolve);
        });
        cleanups.push(
          async () =>
            new Promise<void>((resolve) => {
              server.close(() => {
                resolve();
              });
            }),
        );
        const { port } = server.address() as AddressInfo;
        const baseUrl = `http://127.0.0.1:${String(port)}/tau/`;
        // A `fetch` over node:http that reaches only the mirror (the global one is a test stub): a fallback to a
        // manifest origin would fail the scenario rather than reach the network.
        const loopbackFetch: typeof fetch = async (input) => {
          const url = input instanceof Request ? input.url : String(input);
          if (!url.startsWith(baseUrl)) {
            throw new Error(`Unexpected request outside the mirror: ${url}`);
          }
          return new Promise<Response>((resolve, reject) => {
            get(url, (response) => {
              const chunks: Array<Uint8Array<ArrayBuffer>> = [];
              response.on('data', (chunk: Uint8Array<ArrayBuffer>) => chunks.push(chunk));
              response.on('end', () => {
                resolve(new Response(Buffer.concat(chunks), { status: response.statusCode ?? 500 }));
              });
            }).on('error', reject);
          });
        };
        const host = createPreparationHost({
          plugins: [
            {
              ...pluginOf(packageName, { engine: [{ target: linuxTarget, files: [python, demo!, inPackage] }] }),
              directory: packageRoot,
            },
          ],
          store: join(directory.path, 'store'),
          hostPath: join(directory.path, 'tau-host.mjs'),
          indicators: linuxHost,
          fetch: loopbackFetch,
          tauVersion: '1.0.0',
          mirror: { baseUrl, noFallback: true },
        });
        cleanups.push(() => {
          host.dispose();
        });

        const receipt = readyReceipt(await prepare(host));

        expect(requests.toSorted()).toEqual(
          [
            `GET /tau/blobs/sha256/${sha256Hex(bytes.python)}`,
            `GET /tau/blobs/sha256/${sha256Hex(bytes.demo)}`,
          ].toSorted(),
        );
        expect(receipt.dependencyFiles.map(({ name, acquiredFrom }) => [name, acquiredFrom.kind])).toEqual([
          ['python', 'mirror'],
          ['demo', 'mirror'],
          ['worker.py', 'origin'],
        ]);

        // Warm: preparing again asks the mirror nothing at all.
        requests.length = 0;
        readyReceipt(await prepare(host));
        expect(requests).toEqual([]);
      },
    );
  });

  describe('verify and repair', () => {
    it('should report stale files and repair only the dependency file that wrote them, from the store', async () => {
      const { store, registry, bytes, host } = await scenario();
      const receipt = readyReceipt(await prepare(host));
      await writeFile(join(receipt.root, 'worker', 'worker.py'), 'print("tampered")\n');
      await writeFile(join(receipt.root, 'stray.txt'), 'not in the receipt');
      // Only worker.py may be re-unpacked: the other blobs are gone, and the repair runs offline.
      await rm(blobPath(store, bytes.python));
      await rm(blobPath(store, bytes.demo));
      const calls = registry.calls.length;

      const [stale] = await host.verify({ package: packageName, signal: AbortSignal.timeout(prepareTimeout) });
      const [repaired] = await host.verify({
        package: packageName,
        repair: true,
        offline: true,
        signal: AbortSignal.timeout(prepareTimeout),
      });
      const [intact] = await host.verify({ package: packageName, signal: AbortSignal.timeout(prepareTimeout) });

      expect(stale).toMatchObject({
        status: 'stale',
        dependencyFiles: ['worker.py'],
        files: ['stray.txt', 'worker/worker.py'],
      });
      expect(repaired).toMatchObject({ status: 'repaired', dependencyFiles: ['worker.py'] });
      expect(intact).toMatchObject({ status: 'intact', dependencyFiles: [], files: [] });
      expect(await readFile(join(receipt.root, 'worker', 'worker.py'), 'utf8')).toBe('print("ready")\n');
      expect(registry.calls).toHaveLength(calls);
    });

    it('should record a dependency file the store already held as acquired from the store, offline or not', async () => {
      const { store, registry, host } = await scenario();
      const first = readyReceipt(await prepare(host));
      await rm(join(store, 'closures'), { recursive: true });
      const calls = registry.calls.length;

      const again = readyReceipt(await prepare(host, { offline: true }));

      expect(registry.calls).toHaveLength(calls);
      expect(again.dependencyFiles.map(({ name, acquiredFrom }) => [name, acquiredFrom])).toEqual(
        first.dependencyFiles.map(({ name, sha256 }) => [name, { kind: 'store', location: `blobs/sha256/${sha256}` }]),
      );
    });

    it('should verify intact after a tar of the sealed closures is extracted under the usual umask (S30)', async () => {
      const { store, host, reopen } = await scenario({ launchSet: () => ['python/bin/python3'] });
      const receipt = readyReceipt(await prepare(host));
      const seeded = await temporaryDirectory('tau-tar-seed-');
      cleanups.push(seeded.remove);
      const archive = join(seeded.path, 'closures.tar');
      const copy = join(seeded.path, 'store');
      await mkdir(copy);
      execFileSync('tar', ['-cf', archive, '-C', store, 'closures']);
      // What a user who is not root gets: tar applies the umask instead of the archived modes.
      execFileSync('sh', ['-c', 'umask 022 && tar --no-same-permissions -xf "$0" -C "$1"', archive, copy]);

      const [verified] = await reopen({ store: copy }).verify({
        package: packageName,
        offline: true,
        signal: AbortSignal.timeout(prepareTimeout),
      });

      expect(verified).toMatchObject({ status: 'intact', files: [] });
      expect(receipt.files.find(({ path }) => path === 'python/lib/python3.13/os.py')?.mode).toBe(0o644);
      expect(new Set(receipt.files.map(({ mode }) => mode))).toEqual(new Set([0o644, 0o755]));
    });

    it('should treat a receipt from another Tau version as idle, then re-verify it locally on prepare', async () => {
      const { registry, dependencyFiles, host, reopen } = await scenario();
      readyReceipt(await prepare(host));
      const upgraded = reopen({ tauVersion: '2.0.0' });

      await expect(upgraded.inspect({ package: packageName })).resolves.toMatchObject({ state: { status: 'idle' } });
      await expect(upgraded.describe()).resolves.toMatchObject([{ state: 'stale' }]);
      const receipt = readyReceipt(await prepare(upgraded));

      expect(receipt.tauVersion).toBe('2.0.0');
      expect(registry.calls).toHaveLength(dependencyFiles.length);
      await expect(upgraded.inspect({ package: packageName })).resolves.toMatchObject({ state: { status: 'ready' } });
    });
  });

  describe('selection', () => {
    const glibcHost = (libcVersion: string): HostIndicators => ({ ...linuxHost, libcVersion });

    it('should launch the recorded closure and report a better variant after the floor is crossed', async () => {
      const { host, reopen } = await scenario({
        variants: (dependencyFiles) => [
          { target: { ...linuxTarget, minimumLibcVersion: '2.17' }, files: dependencyFiles },
          { target: { ...linuxTarget, minimumLibcVersion: '2.31' }, files: [dependencyFiles[0], dependencyFiles[2]!] },
        ],
        host: { indicators: glibcHost('2.28') },
      });
      const recorded = readyReceipt(await prepare(host));

      const upgraded = reopen({ indicators: glibcHost('2.39') });
      const inspected = await upgraded.inspect({ package: packageName });

      expect(inspected.state.status === 'ready' && inspected.state.receipts['engine']?.closureIntegrity).toBe(
        recorded.closureIntegrity,
      );
      expect(inspected.state.status === 'ready' && inspected.state.betterVariantAvailable).toEqual({
        engine: { ...linuxTarget, minimumLibcVersion: '2.31' },
      });
      expect(readyReceipt(await prepare(upgraded)).closureIntegrity).not.toBe(recorded.closureIntegrity);
    });

    it('should block on the failing axis when no variant fits and on Windows', async () => {
      const darwin = await scenario({
        host: {
          indicators: { os: 'darwin', arch: 'arm64', osVersion: '15.0', translated: false, wasm: { threads: false } },
        },
      });
      const windows = await scenario({
        host: {
          indicators: {
            os: 'win32',
            arch: 'x64',
            osVersion: '10.0.26100',
            translated: false,
            wasm: { threads: false },
          },
        },
      });

      const blocked = await prepare(darwin.host);
      const refused = await prepare(windows.host);

      expect(blocked).toMatchObject({
        status: 'blocked',
        reason: 'unsupported-target',
        detail: { axis: 'os', nearest: linuxTarget },
      });
      expect(refused).toMatchObject({ status: 'blocked', reason: 'unsupported-target', detail: { axis: 'os' } });
      expect(refused.status === 'blocked' && refused.message).toContain(
        'Native kernels do not run on Windows in this Tau: it has no Windows sandbox',
      );
      expect(darwin.registry.calls).toEqual([]);
      await expect(darwin.host.describe()).resolves.toMatchObject([{ state: 'unsupported' }]);
    });

    it('should ask the host whether it contains native workers, and refuse with its answer before downloading', async () => {
      const windows = {
        os: 'win32',
        arch: 'x64',
        osVersion: '10.0.26100',
        translated: false,
        wasm: { threads: false },
      } as const;
      const asked: Array<readonly [string, string]> = [];
      const contained = await scenario({
        host: {
          indicators: windows,
          nativeContainment: (indicators, name) => {
            asked.push([indicators.os, name]);
            return undefined;
          },
        },
      });
      const uncontained = await scenario({
        host: { indicators: windows, nativeContainment: () => 'The Windows sandbox is not set up.' },
      });

      const passed = await prepare(contained.host);
      const refused = await prepare(uncontained.host);

      /* A Windows host that contains native workers reaches variant selection; this fixture declares Linux only. */
      expect(passed).toMatchObject({ status: 'blocked', reason: 'unsupported-target', detail: { axis: 'os' } });
      expect(passed.status === 'blocked' && passed.message).toContain('declares no');
      expect(asked).toEqual([['win32', packageName]]);
      expect(refused).toMatchObject({ status: 'blocked', message: 'The Windows sandbox is not set up.' });
      expect(uncontained.registry.calls).toEqual([]);
    });

    it("should refuse on Windows a closure whose sealed paths pass Windows' library-loading limit, and seal nothing", async () => {
      const windows = {
        os: 'win32',
        arch: 'x64',
        osVersion: '10.0.26100',
        translated: false,
        wasm: { threads: false },
      } as const;
      const windowsTarget = { runtime: 'native', os: 'win32', arch: 'x64' } as const;
      const deep = ['python', 'Lib', 'site-packages', 'x'.repeat(120), `${'y'.repeat(120)}.dll`];
      const writeDeep =
        (parts: readonly string[]): NonNullable<PreparationPlugin['seal']> =>
        async ({ root }) => {
          await mkdir(join(root, ...parts.slice(0, -1)), { recursive: true });
          await writeFile(join(root, ...parts), 'library');
          return undefined;
        };
      const tooDeep = await scenario({
        variants: (dependencyFiles) => [{ target: windowsTarget, files: dependencyFiles }],
        host: { indicators: windows, nativeContainment: () => undefined },
        seal: writeDeep(deep),
      });
      const fits = await scenario({
        variants: (dependencyFiles) => [{ target: windowsTarget, files: dependencyFiles }],
        host: { indicators: windows, nativeContainment: () => undefined },
        seal: writeDeep(['python', 'Lib', 'site-packages', 'short.dll']),
      });

      const refused = await prepare(tooDeep.host);
      const ready = await prepare(fits.host);

      expect(refused).toMatchObject({ status: 'blocked', reason: 'unsupported-target' });
      expect(refused.status === 'blocked' && refused.message).toContain("past Windows' 259-character limit");
      expect(refused.status === 'blocked' && refused.message).toContain('y'.repeat(120));
      await expect(readdir(join(tooDeep.store, 'c'))).rejects.toThrow();
      /* A Windows store is compact: the closure is published under 16 hex of its key, and GC still knows it. */
      const receipt = readyReceipt(ready);
      expect(dirname(receipt.root)).toBe(join(fits.store, 'c'));
      expect(basename(receipt.root)).toMatch(/^[\da-f]{16}$/u);
      await expect(fits.host.collectGarbage({ dryRun: true })).resolves.toMatchObject({ closures: [] });
      // A compact closure with no readable receipt is damage: GC names it by its directory and removes it.
      await mkdir(join(fits.store, 'c', '0123456789abcdef'), { recursive: true });
      await expect(fits.host.collectGarbage()).resolves.toMatchObject({ closures: ['0123456789abcdef'] });
      await expect(readdir(join(fits.store, 'c'))).resolves.toEqual([basename(receipt.root)]);
      await expect(fits.reopen().describe()).resolves.toMatchObject([{ state: 'ready' }]);
    });

    it('should record the host snapshot, the candidates and the emulation flag in every receipt', async () => {
      const { host } = await scenario({
        variants: (dependencyFiles) => [
          { target: { ...linuxTarget, minimumLibcVersion: '2.31' }, files: dependencyFiles },
        ],
      });

      const receipt = readyReceipt(await prepare(host));

      expect(receipt.selection).toEqual({
        host: linuxHost,
        candidates: [{ ...linuxTarget, minimumLibcVersion: '2.31' }],
        emulated: false,
      });
    });

    // Charter W14 and spike S17: a glibc 2.28 host, a musl host and Windows on arm64 refuse with the failing axis
    // before a single request, never with a late resolver error or an import crash.
    it.each<[string, HostIndicators, Record<string, unknown>]>([
      ['glibc 2.28', glibcHost('2.28'), { axis: 'minimumLibcVersion', nearest: { minimumLibcVersion: '2.31' } }],
      ['musl', { ...linuxHost, libc: 'musl', libcVersion: undefined }, { axis: 'libc', nearest: linuxTarget }],
      [
        'win32-arm64',
        { os: 'win32', arch: 'arm64', osVersion: '10.0.26100', translated: false, wasm: { threads: false } },
        { axis: 'os' },
      ],
    ])('should refuse a %s host on its axis before any request', async (_name, indicators, detail) => {
      const { host, registry } = await scenario({
        variants: (dependencyFiles) => [
          { target: { ...linuxTarget, minimumLibcVersion: '2.31' }, files: dependencyFiles },
        ],
        host: { indicators },
      });

      const outcome = await prepare(host);

      expect(outcome).toMatchObject({ status: 'blocked', reason: 'unsupported-target', detail });
      expect(registry.calls).toEqual([]);
    });
  });

  describe('garbage collection', () => {
    it('should keep linked closures, collect them once their host is gone and keep young orphan blobs', async () => {
      const { store, hostPath, host } = await scenario();
      const receipt = readyReceipt(await prepare(host));

      const live = await host.collectGarbage();
      expect(live).toMatchObject({ closures: [], blobs: [], links: [] });

      await rm(hostPath);
      const dryRun = await host.collectGarbage({ dryRun: true });
      expect(dryRun.closures).toHaveLength(1);
      expect(dryRun.links).toHaveLength(1);
      expect(await exists(receipt.root)).toBe(true);

      const collected = await host.collectGarbage();
      expect(collected.closures).toEqual(dryRun.closures);
      expect(collected.blobs).toEqual([]);
      expect(await exists(receipt.root)).toBe(false);

      const old = new Date(Date.now() - 48 * 60 * 60 * 1000);
      const blobs = await entriesOf(join(store, 'blobs', 'sha256'));
      await Promise.all(blobs.map(async (name) => utimes(join(store, 'blobs', 'sha256', name), old, old)));
      const aged = await host.collectGarbage();
      expect(aged.blobs.toSorted()).toEqual(blobs);
      expect(await entriesOf(join(store, 'blobs', 'sha256'))).toEqual([]);
    });
  });
});
