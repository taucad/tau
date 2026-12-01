// oxlint-disable-next-line import/no-unassigned-import -- Side-effect import to polyfill IndexedDB for the project-directory rows.
import 'fake-indexeddb/auto';
import JSZip from 'jszip';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { sha256Bytes } from '@taucad/utils/hash';
import { projectIdentityPath, serializeProjectIdentity } from '@taucad/project-core/identity';
import { projectToManifest, serializeProjectManifest, projectIdSchema } from '@taucad/types';
import { applyBatchWithPrimitives } from '#backend/batch.js';
import { MemoryProvider } from '#backend/memory-provider.js';
import { createInlineImportDecoder, createInlineImportMeasurer } from '#importer/decode.js';
import { planImport, zipImportSource } from '#importer/sources.js';
import { stageImport } from '#importer/staging.js';
import { applyChangesetToProvider } from '#changeset-provider.js';
import { MutationPipeline } from '#mutation-pipeline.js';
import type { StorageRootConfig } from '#mount-table.js';
import { tauPathPolicy } from '#path-registry.js';
import { instrumentWrites } from '#testing/instrumented-provider.js';
import type { InstrumentedWrites } from '#testing/instrumented-writes.js';
import { createWorkspaceFileService, encoder } from '#testing/workspace-service-harness.js';
import type { WorkspaceHarness } from '#testing/workspace-service-harness.js';
import type { CheckedFileWriteResult } from '@taucad/types';
import type { FileSystemProvider } from '#types.js';
import { exactPathKey, liveRows, openTrustTable } from '#backend/trust-table.js';
import type { TrustTable } from '#backend/trust-table.js';
import { batchWriteScope, bindTrust, isVersionedPath, isVersionedRootPath, withWriteScope } from '#write-seam.js';
import { migratedRouteKeys } from '#testing/route-keys.js';

let databaseSequence = 0;

/**
 * Bind a provider to a fresh trust table, so the gate asks for an open mark, not only an open scope.
 *
 * @returns The table.
 */
const bound = (provider: FileSystemProvider, layout: 'project' | 'project-directories'): TrustTable => {
  const table = openTrustTable(`tau-fs-trust-routes-${databaseSequence++}`)!;
  /* Its `origin` record, as registration makes it; opened first on the connection, so it commits before any record. */
  void table.chooseKey(exactPathKey);
  bindTrust(provider, {
    table,
    realm: 'realm-routes',
    key: exactPathKey,
    layout,
    policy: tauPathPolicy,
    storageRootKey: 'routes',
  });
  return table;
};

/** A root that is one project. */
const versioned = (path: string): boolean => isVersionedPath(tauPathPolicy, path);
/** A root of project directories. */
const versionedInRoot = (path: string): boolean => isVersionedRootPath(tauPathPolicy, path);

/**
 * Every writer route in `packages/filesystem` reaches its provider through the write seam (STO-25 E1a, sub-lanes 1 and
 * 2). Each route is driven through the authority over an instrumented provider bound to the trust table; the gate is
 * 0 writes to a versioned path that no open mark names. Revisions writes reach these same routes through rooted views.
 */
describe('writer routes through the write seam', () => {
  let context: WorkspaceHarness;
  let writes: InstrumentedWrites;
  let table: TrustTable;

  beforeEach(async () => {
    context = await createWorkspaceFileService();
    table = bound(context.provider, 'project');
    writes = instrumentWrites(context.provider, versioned);
  });

  afterEach(() => {
    writes.restore();
    context.service.dispose();
  });

  it('should scope every changeset: writes, appends, directories, removals and moves', async () => {
    const { service } = context;
    await service.writeFile('/main.ts', 'export {};');
    await service.writeFiles({ '/src/a.ts': { content: 'a' }, '/src/b.ts': { content: 'b' } });
    await service.appendFile('/log.txt', 'one\n');
    await service.mkdir('/empty/nested', { recursive: true });
    await service.move('/src/a.ts', '/src/c.ts');
    await service.move('/src', '/moved');
    await service.unlink('/main.ts');
    await service.rmdir('/moved', { recursive: true });
    await service.rmdir('/empty', { recursive: true });

    expect(writes.unmarked()).toEqual([]);
    /* Every mark was recorded: none is left open, and the one file left has its row; each removal left a tombstone. */
    const root = await context.provider.readFile('.tau/index/root-id', 'utf8');
    const rows = await table.rows(root.trim());
    expect(await table.marks(root.trim())).toEqual([]);
    expect(liveRows(rows).map(({ path }) => path)).toEqual(['log.txt']);
  });

  it('should leave an entry the provider batch did not apply out of the record (fix round 4)', async () => {
    const { service, provider } = context;
    const applyBatch = provider.applyBatch!.bind(provider);
    vi.spyOn(provider, 'applyBatch').mockImplementation(async (entries, options) => {
      const receipts = await applyBatch(entries, options);
      /* The provider's own route reports its last entry uncertain, as a native write that failed to commit does. */
      return receipts.map((receipt, index) =>
        index === entries.length - 1 ? { outcome: 'uncertain', error: new Error('not committed') } : receipt,
      );
    });
    vi.spyOn(table, 'recover').mockRejectedValue(new Error('The table refused the recovery.'));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await service.writeFiles({ '/src/a.ts': { content: 'a' }, '/src/b.ts': { content: 'b' } }).catch(() => undefined);

    const root = await context.provider.readFile('.tau/index/root-id', 'utf8');
    const rows = await table.rows(root.trim());
    expect(rows.map(({ path }) => path)).toContain('src/a.ts');
    expect(rows.map(({ path }) => path)).not.toContain('src/b.ts');
    const debts = await table.marks(root.trim());
    expect(debts.flatMap(({ paths }) => paths)).toEqual(['src/b.ts']);
  });

  it('should scope a checked write and delete, with and without the provider check', async () => {
    const { service, provider } = context;
    await service.writeFile('/part.ts', 'one');
    await service.writeFileChecked({
      path: '/part.ts',
      data: encoder.encode('two'),
      preconditions: [{ path: '/part.ts', expected: encoder.encode('one') }],
    });
    await service.deleteFileChecked({
      path: '/part.ts',
      preconditions: [{ path: '/part.ts', expected: encoder.encode('two') }],
    });
    /* A provider that owns its check, as the node host's does: the same routes take its branch. */
    const checked = provider as FileSystemProvider & {
      writeFileChecked: NonNullable<FileSystemProvider['writeFileChecked']>;
      deleteFileChecked: NonNullable<FileSystemProvider['deleteFileChecked']>;
    };
    writes.restore();
    checked.writeFileChecked = async ({ path, data }): Promise<CheckedFileWriteResult> => {
      const bytes = typeof data === 'string' ? encoder.encode(data) : data;
      await provider.writeFile(path, bytes);
      return { status: 'applied', content: bytes };
    };
    checked.deleteFileChecked = async ({ path }): Promise<CheckedFileWriteResult> => {
      await provider.unlink(path);
      return { status: 'applied', content: new Uint8Array() };
    };
    writes = instrumentWrites(provider, versioned);
    await service.writeFileChecked({
      path: '/part.ts',
      data: encoder.encode('three'),
      preconditions: [{ path: '/part.ts', expected: null }],
    });
    await service.deleteFileChecked({
      path: '/part.ts',
      preconditions: [{ path: '/part.ts', expected: encoder.encode('three') }],
    });

    expect(writes.unmarked()).toEqual([]);
  });

  it('should put a checked save’s digest, and only that, in its row; a byte precondition puts none (E1b-1)', async () => {
    const { service, provider } = context;
    await service.writeFile('/part.ts', 'one');
    const root = await provider.readFile('.tau/index/root-id', 'utf8').then((id) => id.trim());

    const saved = await service.writeFileChecked({
      path: '/part.ts',
      data: encoder.encode('two'),
      preconditions: [{ path: '/part.ts', expectedSha256: await sha256Bytes(encoder.encode('one')) }],
    });

    expect(saved).toMatchObject({ status: 'applied', sha256: await sha256Bytes(encoder.encode('two')) });
    expect(await table.row(root, 'part.ts')).toMatchObject({
      ids: { sha256: await sha256Bytes(encoder.encode('two')) },
    });
    expect(await table.row(root, 'part.ts')).not.toHaveProperty('ids.blobOid');

    const unverified = await service.writeFileChecked({
      path: '/part.ts',
      data: encoder.encode('three'),
      preconditions: [{ path: '/part.ts', expected: encoder.encode('two') }],
    });

    expect(unverified).toMatchObject({ status: 'applied' });
    expect(await table.row(root, 'part.ts')).not.toHaveProperty('ids');
  });

  it('should record no removal of a later phase’s prefix that a halted changeset skipped (E1b-1 review)', async () => {
    const { service, provider } = context;
    const rooted = service.createRootedFileSystem('/');
    await rooted.writeFile('taken.txt', 'mine');
    await rooted.writeFile('d/x.ts', 'x');
    const root = await provider.readFile('.tau/index/root-id', 'utf8').then((id) => id.trim());

    const receipt = await rooted.apply!({
      entries: [
        { op: 'write', path: 'taken.txt', data: 'theirs', create: true },
        { op: 'delete', path: 'd', recursive: true, phase: 1 },
      ],
    });

    expect(receipt.entries.map(({ outcome }) => outcome)).toEqual(['failed', 'skipped']);
    expect(await table.row(root, 'd')).toBeUndefined();
    expect(await table.row(root, 'd/x.ts')).toMatchObject({ size: 1 });
    expect(await table.marks(root)).toEqual([]);
  });

  it('should scope a rooted view: apply, conveniences, copy and file mode', async () => {
    const { service, provider } = context;
    writes.restore();
    Object.assign(provider, { setFileMode: async (): Promise<void> => undefined });
    writes = instrumentWrites(provider, versioned);
    const rooted = service.createRootedFileSystem('/');
    await rooted.apply!({ entries: [{ op: 'write', path: 'tool/run.sh', data: '#!/bin/sh\n' }] });
    await rooted.writeFile('tool/other.sh', '#!/bin/sh\n');
    await rooted.copyTree!('tool', 'copy');
    await rooted.setFileMode!('tool/run.sh', '100755');

    expect(writes.unmarked()).toEqual([]);
    /* It takes the path's token itself now (fix round 1), so it is scoped, not unscoped. */
    expect(writes.unscoped()).toEqual([]);
  });

  it("should take the path's token for a rooted view's file mode before it marks and records it", async () => {
    const { service, provider } = context;
    const setFileMode = vi.fn(async (): Promise<void> => undefined);
    Object.assign(provider, { setFileMode });
    const rooted = service.createRootedFileSystem('/');
    await rooted.writeFile('tool/run.sh', '#!/bin/sh\n');
    let release: (() => void) | undefined;
    let held: (() => void) | undefined;
    const holding = new Promise<void>((resolve) => {
      held = resolve;
    });
    const holder = navigator.locks.request('tau-fs-write:memory:0:tool/run.sh', async () => {
      held?.();
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    });
    await holding;

    const setting = rooted.setFileMode!('tool/run.sh', '100755');
    await new Promise((resolve) => {
      setTimeout(resolve, 10);
    });
    expect(setFileMode).not.toHaveBeenCalled();
    release?.();
    await Promise.all([holder, setting]);

    expect(setFileMode).toHaveBeenCalledWith('tool/run.sh', '100755');
    expect(writes.unmarked()).toEqual([]);
  });

  it('should scope a move between two providers on both providers, and a copy on the second', async () => {
    const { service, mountTable } = context;
    const other = new MemoryProvider();
    bound(other, 'project');
    mountTable.mount('/other', other, { class: 'authored', backend: 'memory', storageRootKey: 'memory:other' });
    const otherWrites = instrumentWrites(other, versioned);
    await service.writeFiles({
      '/folder/a.ts': { content: 'a' },
      '/folder/deep/b.ts': { content: 'b' },
      '/single.ts': { content: 's' },
    });
    await service.move('/single.ts', '/other/single.ts');
    await service.move('/folder', '/other/folder');
    await service.createRootedFileSystem('/other').copyTree!('folder', 'copy');

    expect(writes.unmarked()).toEqual([]);
    expect(otherWrites.unmarked()).toEqual([]);
    otherWrites.restore();
  });

  it('should leave both ends of a move between two providers that did not apply out of each record', async () => {
    const { service, mountTable, provider } = context;
    const other = new MemoryProvider();
    const otherTable = bound(other, 'project');
    mountTable.mount('/other', other, { class: 'authored', backend: 'memory', storageRootKey: 'memory:other' });
    await service.writeFile('/single.ts', 's');
    /* The copy lands; the source's removal fails, so the move is uncertain on both providers. */
    vi.spyOn(provider, 'unlink').mockRejectedValue(new Error('The removal was cut off.'));
    for (const each of [table, otherTable]) {
      vi.spyOn(each, 'recover').mockRejectedValue(new Error('The table refused the recovery.'));
    }
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    onTestFinished(() => {
      vi.restoreAllMocks();
    });

    await service.move('/single.ts', '/other/single.ts').catch(() => undefined);

    await expect(other.exists('single.ts')).resolves.toBe(true);
    for (const [each, holder] of [
      [table, provider],
      [otherTable, other],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one provider's table, then the other's.
      const root = await holder.readFile('.tau/index/root-id', 'utf8');
      // oxlint-disable-next-line no-await-in-loop -- as above.
      const debts = await each.marks(root.trim());
      expect(debts.flatMap(({ prefixes }) => prefixes)).toEqual(['single.ts']);
    }
  });

  it('should scope a changeset applied straight to a bare provider', async () => {
    const bare = new MemoryProvider();
    bound(bare, 'project');
    const bareWrites = instrumentWrites(bare, versioned);
    await applyChangesetToProvider(bare, {
      entries: [
        { op: 'write', path: 'src/a.ts', data: 'a' },
        { op: 'move', from: 'src', to: 'lib', phase: 1 },
      ],
    });

    expect(bareWrites.unmarked()).toEqual([]);
    bareWrites.restore();
  });

  describe('project directories', () => {
    const scope: StorageRootConfig = { backend: 'indexeddb' };
    const projectId = projectIdSchema.parse('proj_sssssssssssssssssssss');
    const manifest = serializeProjectManifest(
      projectToManifest({ name: 'Seam', description: '', tags: [], assets: { main: { entryPath: 'main.ts' } } }),
    );
    let provider: FileSystemProvider;
    let rootWrites: InstrumentedWrites;
    let rootTable: TrustTable;

    /**
     * What the table holds for one project directory once its writes settled: its open marks, and the origin of each
     * live row by provider path (the writer table: the manifest and identity are edits).
     */
    const recorded = async (directory: string): Promise<{ marks: unknown[]; origins: Record<string, string> }> => {
      const rootId = await provider.readFile(`${directory}/.tau/index/root-id`, 'utf8');
      const root = rootId.trim();
      const rows = await rootTable.rows(root);
      return {
        marks: await rootTable.marks(root),
        origins: Object.fromEntries(liveRows(rows).map(({ path, origin }) => [path, origin])),
      };
    };

    beforeEach(async () => {
      provider = await context.providerRegistry.getProvider(scope);
      rootTable = bound(provider, 'project-directories');
      rootWrites = instrumentWrites(provider, versionedInRoot);
    });

    afterEach(() => {
      rootWrites.restore();
    });

    it('should scope a pending project commit and its permanent removal', async () => {
      await expect(
        context.service.commitPendingProjectDirectory({
          projectId,
          providerBasePath: 'pending',
          scope,
          files: { 'main.ts': { content: encoder.encode('export {};') } },
          manifest,
        }),
      ).resolves.toEqual({ status: 'committed' });
      await expect(recorded('pending')).resolves.toMatchObject({
        marks: [],
        origins: { 'pending/main.ts': 'edit', 'pending/tau.json': 'edit' },
      });
      await expect(
        context.service.permanentlyDeleteProjectDirectory({
          ...migratedRouteKeys(projectId),
          providerBasePath: 'pending',
          scope,
        }),
      ).resolves.toMatchObject({ status: 'deleted' });

      expect(rootWrites.unmarked()).toEqual([]);
      /* The commit's payload and manifest are written under the scope of its own lock set (the writer table). */
      expect(rootWrites.unscoped()).toEqual([]);
    });

    it("should scope a pending commit that clears an earlier attempt's residue", async () => {
      await provider.writeFile(`residue/${projectIdentityPath}`, serializeProjectIdentity({ version: 1, projectId }));
      await provider.writeFile('residue/stale.ts', 'export {};');
      await provider.writeFile('residue/old/deep.ts', 'export {};');
      rootWrites.reset();

      await expect(
        context.service.commitPendingProjectDirectory({
          projectId,
          providerBasePath: 'residue',
          scope,
          files: { 'main.ts': { content: encoder.encode('export {};') } },
          manifest,
        }),
      ).resolves.toEqual({ status: 'committed' });

      expect(await provider.exists('residue/stale.ts')).toBe(false);
      expect(rootWrites.unmarked()).toEqual([]);
      expect(rootWrites.unscoped()).toEqual([]);
    });

    it('should scope the identity record and the manifest a legacy conversion writes', async () => {
      const legacy = {
        name: 'Legacy',
        description: '',
        tags: [],
        assets: { main: { entryPath: 'main.ts' } },
        id: projectId,
        $schema: 'https://tau.new/schemas/tau-schema-v1.json',
      };
      await provider.writeFile('legacy/tau.json', encoder.encode(JSON.stringify(legacy)));
      rootWrites.reset();
      await context.service.configureProjectRoots({ projects: [], roots: [scope] });

      await expect(context.service.listProjectManifests()).resolves.toMatchObject({
        entries: [{ status: 'valid', projectId }],
      });
      expect(new TextDecoder().decode(await provider.readFile('legacy/tau.json'))).not.toContain('"id"');
      expect(rootWrites.unmarked()).toEqual([]);
      expect(rootWrites.unscoped()).toEqual([]);
      await expect(recorded('legacy')).resolves.toMatchObject({ marks: [], origins: { 'legacy/tau.json': 'edit' } });
    });

    it('should scope an adoption and its manifest write', async () => {
      await provider.writeFile(`lost/${projectIdentityPath}`, serializeProjectIdentity({ version: 1, projectId }));
      await provider.writeFile('lost/main.ts', 'export {};');
      rootWrites.reset();
      await context.service.configureProjectRoots({ projects: [], roots: [scope] });
      const discovery = await context.service.listProjectManifests();
      await context.service.adoptProjectDirectory(discovery.entries[0]!.locator);

      expect(rootWrites.unmarked()).toEqual([]);
      expect(rootWrites.unscoped()).toEqual([]);
      await expect(recorded('lost')).resolves.toMatchObject({ marks: [], origins: { 'lost/tau.json': 'edit' } });
    });

    it('should scope the removal of a husk a permanent delete finds', async () => {
      await provider.mkdir('husk/.tau', { recursive: true });
      rootWrites.reset();

      await expect(
        context.service.permanentlyDeleteProjectDirectory({
          ...migratedRouteKeys(projectId),
          providerBasePath: 'husk',
          scope,
        }),
      ).resolves.toMatchObject({ status: 'absent' });

      expect(await provider.exists('husk')).toBe(false);
      expect(rootWrites.unmarked()).toEqual([]);
    });

    it('should place a staged import, its folders, moves and file modes, under one scope', async () => {
      rootWrites.restore();
      Object.assign(provider, { setFileMode: async (): Promise<void> => undefined });
      const zip = new JSZip();
      zip.file('repo/main.ts', 'export {};');
      zip.file('repo/run.sh', '#!/bin/sh\n', { unixPermissions: 0o10_0755 });
      const blob = new Blob([
        (await zip.generateAsync({ type: 'uint8array', platform: 'UNIX' })) as Uint8Array<ArrayBuffer>,
      ]);
      const plan = await planImport(zipImportSource(blob), { policy: tauPathPolicy });
      await stageImport({
        port: { provider, apply: async (entries) => applyBatchWithPrimitives(provider, entries) },
        operationId: 'req_seam',
        plan,
        decode: createInlineImportDecoder(),
        measure: createInlineImportMeasurer(),
      });
      rootWrites = instrumentWrites(provider, versionedInRoot);
      const setFileMode = vi.spyOn(provider, 'setFileMode');

      await expect(
        context.service.commitPendingProjectDirectory({
          projectId,
          providerBasePath: 'imported',
          scope,
          files: {},
          manifest,
          staging: { operationId: 'req_seam' },
        }),
      ).resolves.toEqual({ status: 'committed' });

      expect(setFileMode).toHaveBeenCalledWith('imported/run.sh', '100755');
      expect(rootWrites.unmarked()).toEqual([]);
      expect(rootWrites.unscoped()).toEqual([]);
    });

    /**
     * Stage a small import through the service's staging port, and report each batch it applied: the paths it named
     * and whether the seam was told it is unscoped.
     */
    const stageThroughService = async (
      operationId: string,
      target: string,
    ): Promise<{ inPlace?: string; batches: Array<{ paths: string[]; unscoped: boolean }> }> => {
      const zip = new JSZip();
      zip.file('repo/main.ts', 'export {};');
      zip.file('repo/src/part.ts', 'export const part = 1;');
      const blob = new Blob([(await zip.generateAsync({ type: 'uint8array' })) as Uint8Array<ArrayBuffer>]);
      const plan = await planImport(zipImportSource(blob), { policy: tauPathPolicy });
      /* Read at the call: the staging empties a batch's array once it is written. */
      const batches: Array<{ paths: string[]; unscoped: boolean }> = [];
      const original = MutationPipeline.prototype.applyUnlocked;
      const applyUnlocked = vi
        .spyOn(MutationPipeline.prototype, 'applyUnlocked')
        .mockImplementation(async function recorded(this: MutationPipeline, ...arguments_) {
          const [, entries, options] = arguments_;
          batches.push({
            paths: entries.flatMap((entry) => (entry.op === 'move' ? [entry.from, entry.to] : [entry.path])),
            unscoped: options?.unscoped === true,
          });
          return Reflect.apply(original, this, arguments_);
        });
      try {
        const staged = await stageImport({
          port: await context.service.importStaging(scope),
          operationId,
          plan,
          decode: createInlineImportDecoder(),
          measure: createInlineImportMeasurer(),
          target,
        });
        return { ...(staged.inPlace === undefined ? {} : { inPlace: staged.inPlace }), batches };
      } finally {
        applyUnlocked.mockRestore();
      }
    };

    it("should label an import's staging unscoped where it stages under `.tau/staging`", async () => {
      Object.defineProperty(provider, 'capabilities', { value: { ...provider.capabilities, movesInPlace: true } });

      const { inPlace, batches } = await stageThroughService('req_moves', 'moved');

      expect(inPlace).toBeUndefined();
      expect(batches.length).toBeGreaterThan(0);
      for (const batch of batches) {
        expect(batch.paths.every((path) => path.startsWith('.tau/staging/import-req_moves'))).toBe(true);
        expect(batch.unscoped).toBe(true);
      }
      expect(rootWrites.unmarked()).toEqual([]);
      expect(rootWrites.unscoped()).toEqual([]);
    });

    it('should scope an in-place import, which writes its project directory under that directory lock', async () => {
      expect(provider.capabilities.movesInPlace).not.toBe(true);

      const { inPlace, batches } = await stageThroughService('req_in_place', 'gear');

      expect(inPlace).toBe('gear');
      const project = batches.filter(({ paths }) => paths.some((path) => path.startsWith('gear/')));
      const staging = batches.filter(({ paths }) => paths.every((path) => path.startsWith('.tau/staging/')));
      expect(project.length).toBeGreaterThan(0);
      expect(staging.length).toBeGreaterThan(0);
      expect(project.map(({ unscoped }) => unscoped)).not.toContain(true);
      expect(staging.map(({ unscoped }) => unscoped)).not.toContain(false);
      expect(await provider.exists('gear/main.ts')).toBe(true);
      expect(rootWrites.unmarked()).toEqual([]);
      expect(rootWrites.unscoped()).toEqual([]);
    });

    /**
     * The pipeline behind the service's unlocked batch apply, caught at an empty call through the import staging
     * port; and the provider's own batch made to report its last entry uncertain, as a native write that failed to
     * commit does, with the table's recovery refused so its debt stays as it is.
     */
    const uncertainLastEntry = async (): Promise<MutationPipeline> => {
      const caught = vi.spyOn(MutationPipeline.prototype, 'applyUnlocked');
      const port = await context.service.importStaging(scope);
      await port.apply([]);
      const [pipeline] = caught.mock.contexts;
      caught.mockRestore();
      const applyBatch = provider.applyBatch!.bind(provider);
      vi.spyOn(provider, 'applyBatch').mockImplementation(async (entries, options) => {
        const receipts = await applyBatch(entries, options);
        return receipts.map((receipt, index) =>
          index === entries.length - 1 ? { outcome: 'uncertain', error: new Error('not committed') } : receipt,
        );
      });
      vi.spyOn(rootTable, 'recover').mockRejectedValue(new Error('The table refused the recovery.'));
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      onTestFinished(() => {
        vi.restoreAllMocks();
      });
      return pipeline as MutationPipeline;
    };

    /** Two files of one project directory, as one unlocked batch. */
    const twoFiles = [
      { op: 'write', path: 'chunked/a.ts', data: encoder.encode('a') },
      { op: 'write', path: 'chunked/b.ts', data: encoder.encode('b') },
    ] as const;

    it("should leave an unlocked chunk's entry that did not apply out of its own scope's record", async () => {
      const pipeline = await uncertainLastEntry();

      const receipts = await pipeline.applyUnlocked(provider, twoFiles);

      expect(receipts.map(({ outcome }) => outcome)).toEqual(['applied', 'uncertain']);
      const { marks, origins } = await recorded('chunked');
      expect(Object.keys(origins)).toEqual(['chunked/a.ts']);
      expect((marks as Array<{ paths: string[] }>).flatMap(({ paths }) => paths)).toEqual(['chunked/b.ts']);
    });

    it("should leave a scoped unlocked chunk's entry that did not apply out of its caller's scope's record", async () => {
      const pipeline = await uncertainLastEntry();

      /* `scoped`: the chunk opens no scope of its own; its note reaches the caller's scope, open around it. */
      const receipts = await withWriteScope(provider, batchWriteScope(twoFiles), async () =>
        pipeline.applyUnlocked(provider, twoFiles, { scoped: true }),
      );

      expect(receipts.map(({ outcome }) => outcome)).toEqual(['applied', 'uncertain']);
      const { marks, origins } = await recorded('chunked');
      expect(Object.keys(origins)).toEqual(['chunked/a.ts']);
      expect((marks as Array<{ paths: string[] }>).flatMap(({ paths }) => paths)).toEqual(['chunked/b.ts']);
    });
  });
});
