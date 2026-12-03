// oxlint-disable-next-line import/no-unassigned-import -- Side-effect import to polyfill IndexedDB for the trust table.
import 'fake-indexeddb/auto';
import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { projectIdSchema, projectToManifest, serializeProjectManifest } from '@taucad/types';
import { applyBatchWithPrimitives } from '#backend/batch.js';
import { resetEpoch } from '#backend/canary.js';
import type { TrustMode } from '#backend/trust-switch.js';
import { exactPathKey } from '#backend/trust-table.js';
import type { TrustTable } from '#backend/trust-table.js';
import { ChangeEventBus } from '#change-event-bus.js';
import { MountTable } from '#mount-table.js';
import type { StorageRootConfig } from '#mount-table.js';
import { tauPathPolicy } from '#path-registry.js';
import { ProviderRegistry } from '#provider-registry.js';
import { ResourceQueue } from '#resource-queue.js';
import { bindSeeded, newSeededTable, seedTrustReader } from '#testing/trust-rows.js';
import type { FileSystemProvider } from '#types.js';
import { WorkspaceFileService } from '#workspace-file-service.js';
import { withWriteScope } from '#write-seam.js';
import { createInlineImportDecoder, createInlineImportMeasurer } from '#importer/decode.js';
import { importFactsPath } from '#importer/facts.js';
import { planImport, zipImportSource } from '#importer/sources.js';
import { stageImport } from '#importer/staging.js';

/*
 * STO-25 E1b-5: a placement records its rows with the staging's ids, so a trusted root takes an import's ids from its
 * rows, unread and with no clock, and never reads `.tau/import.json` (rulings 9 and 15).
 */

const projectId = projectIdSchema.parse('proj_iiiiiiiiiiiiiiiiiiiii');
const operationId = 'req_import';
const directory = 'imported-project';
const scope: StorageRootConfig = { backend: 'indexeddb' };
const manifest = serializeProjectManifest(
  projectToManifest({ name: 'Imported', description: '', tags: [], assets: { main: { entryPath: 'src/a.ts' } } }),
);
const imported: Readonly<Record<string, string>> = {
  'src/a.ts': 'export const a = 1;',
  'src/b.ts': 'export const b = 2;',
  'README.md': '# Imported',
};
const encoder = new TextEncoder();

/** The root id the placement's rows are keyed by. */
const rootIdOf = async (provider: FileSystemProvider): Promise<string> => {
  const id = await provider.readFile(`${directory}/.tau/index/root-id`, 'utf8');
  return id.trim();
};

const idsOf = (content: string): Readonly<{ blobOid: string; sha256: string }> => {
  const bytes = encoder.encode(content);
  return {
    blobOid: createHash('sha1')
      .update(`blob ${String(bytes.byteLength)}\0`)
      .update(bytes)
      .digest('hex'),
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
};

let sequence = 0;

describe('an import placement on a root bound to the trust table', () => {
  let provider: FileSystemProvider;
  let table: TrustTable;
  let restore: () => void;
  const services: WorkspaceFileService[] = [];

  /** A service over `provider` mounted at `/`, with its trust option as given. */
  const serviceWith = (trust: TrustMode): WorkspaceFileService => {
    const mountTable = new MountTable();
    const eventBus = new ChangeEventBus();
    eventBus.subscribe((event) => {
      events.push(JSON.stringify(event));
    });
    const storageRootKey = registry.resolveStorageRootKey(scope);
    mountTable.mount('/', provider, { class: 'authored', backend: 'indexeddb', storageRootKey });
    /* The project as a revision checkout sees it: its own mount, so its index keeps a snapshot. */
    mountTable.mount(`/${directory}`, provider, {
      class: 'authored',
      backend: 'indexeddb',
      storageRootKey,
      providerBasePath: directory,
    });
    const service = new WorkspaceFileService({
      providerRegistry: registry,
      resourceQueue: new ResourceQueue(),
      eventBus,
      mountTable,
      policy: tauPathPolicy,
      trust,
    });
    services.push(service);
    return service;
  };
  let registry: ProviderRegistry;
  /** Every change event the services published, serialised. */
  let events: string[] = [];

  const stage = async (): Promise<void> => {
    const zip = new JSZip();
    for (const [name, content] of Object.entries(imported)) {
      zip.file(`repo/${name}`, content);
    }
    const blob = new Blob([(await zip.generateAsync({ type: 'uint8array' })) as Uint8Array<ArrayBuffer>]);
    const plan = await planImport(zipImportSource(blob), { policy: tauPathPolicy });
    await stageImport({
      port: { provider, apply: async (entries) => applyBatchWithPrimitives(provider, entries) },
      operationId,
      plan,
      decode: createInlineImportDecoder(),
      measure: createInlineImportMeasurer(),
      target: directory,
    });
  };

  const commit = async (service: WorkspaceFileService) =>
    service.commitPendingProjectDirectory({
      projectId,
      providerBasePath: directory,
      scope,
      files: {},
      manifest,
      staging: { operationId },
    });

  /** Reads of the imported files' bytes, by provider path. */
  const contentReads = (): string[] => {
    const reads: string[] = [];
    const readFile = provider.readFile.bind(provider);
    vi.spyOn(provider, 'readFile').mockImplementation((async (path: string, encoding?: 'utf8') => {
      if (Object.keys(imported).some((name) => path === `${directory}/${name}`)) {
        reads.push(path);
      }
      return encoding === undefined ? readFile(path) : readFile(path, encoding);
    }) as FileSystemProvider['readFile']);
    return reads;
  };

  beforeEach(async () => {
    events = [];
    restore = seedTrustReader();
    registry = new ProviderRegistry({ databasePrefix: `tau-placement-rows-${String(sequence++)}` });
    provider = await registry.getProvider(scope);
    /* As OPFS declares: a rename is a metadata operation, so the import stages under `tree/` and moves in. */
    Object.defineProperty(provider, 'capabilities', { value: { ...provider.capabilities, movesInPlace: true } });
    ({ table } = await newSeededTable());
    await resetEpoch({ table, store: provider });
    bindSeeded(provider, {
      table,
      realm: 'realm-live',
      key: exactPathKey,
      layout: 'project-directories',
      policy: tauPathPolicy,
      storageRootKey: registry.resolveStorageRootKey(scope),
    });
  });

  afterEach(() => {
    for (const service of services.splice(0)) {
      service.dispose();
    }
    restore();
    vi.restoreAllMocks();
  });

  it('should answer the first open after an import from its rows, with no content read and no clock', async () => {
    const service = serviceWith('on');
    await stage();
    await expect(commit(service)).resolves.toEqual({ status: 'committed' });
    /* Long past the import facts' ten-minute window: no clock decides an import's trust on a trusted root. */
    const later = Date.now() + 11 * 60 * 1000;
    vi.spyOn(Date, 'now').mockReturnValue(later);
    const reads = contentReads();
    const readRecord = vi.spyOn(provider, 'readFile');

    const rooted = service.createRootedFileSystem(`/${directory}`);
    const answer = await rooted.trustedEntries!();
    /* The capture's ids come from `trustedEntries`. The record is never read on a trusted root, so it answers nothing
     * here, and a plain digest request on a freshly imported root still reads (ruling 29). */
    const recorded = await rooted.facts?.(Object.keys(imported), {
      digests: ['blobOid'],
      measure: false,
      recorded: 'import',
    });

    expect(recorded).toEqual(new Map());
    expect(reads).toEqual([]);
    expect(readRecord.mock.calls.filter(([path]) => path === `${directory}/${importFactsPath}`)).toEqual([]);
    expect(
      Object.fromEntries(
        answer.trusted.filter(({ path }) => path in imported).map(({ path, ids }) => [path, ids] as const),
      ),
    ).toEqual(Object.fromEntries(Object.entries(imported).map(([path, content]) => [path, idsOf(content)])));
    /* Opening the trusted project root removes the record, unread, through the authority's route (ruling 9). */
    await vi.waitFor(async () => {
      expect(await provider.exists(`${directory}/${importFactsPath}`)).toBe(false);
    });
    await vi.waitFor(() => {
      expect(events.some((event) => event.includes(`/${directory}/${importFactsPath}`))).toBe(true);
    });
  });

  it('should measure a placed path an open mark names', async () => {
    const service = serviceWith('on');
    await stage();
    /* Once the placement is recorded (the commit's facts record is written after it), another realm marks a file. */
    const writeFile = provider.writeFile.bind(provider);
    let marked = false;
    vi.spyOn(provider, 'writeFile').mockImplementation(async (path, data) => {
      if (!marked && path === `${directory}/${importFactsPath}`) {
        marked = true;
        const root = await rootIdOf(provider);
        await table.register('realm-other');
        await table.mark({
          realm: 'realm-other',
          requests: [{ root, paths: [`${directory}/src/a.ts`], prefixes: [] }],
          origin: 'edit',
        });
      }
      await writeFile(path, data);
    });

    await expect(commit(service)).resolves.toEqual({ status: 'committed' });
    const answer = await service.createRootedFileSystem(`/${directory}`).trustedEntries!();

    expect(marked).toBe(true);
    expect(answer.untrusted).toContainEqual({ path: 'src/a.ts', reason: 'marked' });
    expect(answer.trusted.map(({ path }) => path)).toContain('src/b.ts');
    expect(answer.trusted.map(({ path }) => path)).not.toContain('src/a.ts');
  });

  it('should leave no trusted row for a placement that failed part way', async () => {
    const service = serviceWith('on');
    await stage();
    const rename = provider.rename.bind(provider);
    vi.spyOn(provider, 'rename').mockImplementation(async (from, to) => {
      if (to === `${directory}/src/b.ts`) {
        throw new Error('quota');
      }
      await rename(from, to);
    });

    await expect(commit(service)).rejects.toThrow();
    vi.mocked(provider.rename).mockRestore();
    const answer = await service.createRootedFileSystem(`/${directory}`).trustedEntries!();

    expect(answer.trusted.filter(({ path }) => path in imported)).toEqual([]);
  });

  it('should measure a file an earlier attempt placed, since this placement did not write it', async () => {
    const service = serviceWith('on');
    await stage();
    const rename = provider.rename.bind(provider);
    const failing = vi.spyOn(provider, 'rename').mockImplementation(async (from, to) => {
      if (to === `${directory}/src/b.ts`) {
        throw new Error('tab closed');
      }
      await rename(from, to);
    });
    await expect(commit(service)).rejects.toThrow();
    failing.mockRestore();
    /* Between the attempts a writer changes a file the first attempt placed, at its size: the staging's ids no longer
     * describe it. */
    const changed = '# Changed!';
    expect(changed.length).toBe(imported['README.md']!.length);
    await withWriteScope(provider, { paths: [`${directory}/README.md`] }, async () =>
      provider.writeFile(`${directory}/README.md`, changed),
    );

    await expect(commit(service)).resolves.toEqual({ status: 'committed' });
    const answer = await service.createRootedFileSystem(`/${directory}`).trustedEntries!();

    expect(answer.untrusted).toContainEqual({ path: 'README.md', reason: 'no-ids' });
    /* Whatever the rows trust, their ids are those of the bytes on disk. */
    for (const { path, ids } of answer.trusted.filter((entry) => entry.path in imported)) {
      // oxlint-disable-next-line no-await-in-loop -- one file's bytes at a time.
      const bytes = await provider.readFile(`${directory}/${path}`);
      expect(ids).toEqual(idsOf(new TextDecoder().decode(bytes)));
    }
  });

  it('should keep the import facts record and never ask the rule while trust is off', async () => {
    const service = serviceWith('off');
    await stage();
    await expect(commit(service)).resolves.toEqual({ status: 'committed' });
    const snapshot = vi.spyOn(table, 'snapshot');
    const measured = table.recordMeasured === undefined ? undefined : vi.spyOn(table, 'recordMeasured');
    const marks = vi.spyOn(table, 'marks');

    const rooted = service.createRootedFileSystem(`/${directory}`);
    await rooted.facts?.(Object.keys(imported), { digests: ['blobOid'] });

    expect(rooted.trustedEntries).toBeUndefined();
    expect(snapshot).not.toHaveBeenCalled();
    expect(marks).not.toHaveBeenCalled();
    expect(measured?.mock.calls ?? []).toEqual([]);
    /* The switch-off path is unchanged: the record stays for its reader (ruling 15). */
    expect(await provider.exists(`${directory}/${importFactsPath}`)).toBe(true);
    /* The writer protocol still records the placement's rows, with the staging's ids. */
    const root = await rootIdOf(provider);
    const row = await table.row(root, `${directory}/src/a.ts`);
    expect(row?.ids).toEqual(idsOf(imported['src/a.ts']!));
  });
});
