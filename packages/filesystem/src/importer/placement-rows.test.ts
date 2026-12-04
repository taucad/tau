// oxlint-disable-next-line import/no-unassigned-import -- Side-effect import to polyfill IndexedDB for the trust table.
import 'fake-indexeddb/auto';
import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { projectIdSchema, projectToManifest, serializeProjectManifest } from '@taucad/types';
import { applyBatchWithPrimitives } from '#backend/batch.js';
import { resetEpoch } from '#backend/canary.js';
import { exactPathKey } from '#backend/trust-table.js';
import type { TrustTable } from '#backend/trust-table.js';
import { ChangeEventBus } from '#change-event-bus.js';
import { MountTable } from '#mount-table.js';
import type { StorageRootConfig } from '#mount-table.js';
import { tauPathPolicy } from '#path-registry.js';
import { ProviderRegistry } from '#provider-registry.js';
import { ResourceQueue } from '#resource-queue.js';
import { bindSeeded, newSeededTable } from '#testing/trust-rows.js';
import type { FileSystemProvider } from '#types.js';
import { WorkspaceFileService } from '#workspace-file-service.js';
import { createInlineImportDecoder, createInlineImportMeasurer } from '#importer/decode.js';
import { importFactsPath } from '#importer/facts.js';
import { planImport, zipImportSource } from '#importer/sources.js';
import { stageImport } from '#importer/staging.js';

/*
 * STO-25 E1b-5: a placement records its rows with the staging's ids through the writer protocol, and the import facts
 * record stays the path an import's facts are read from (ruling R-3).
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
  const services: WorkspaceFileService[] = [];

  /** A service over `provider` mounted at `/`. */
  const serviceWith = (): WorkspaceFileService => {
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

  beforeEach(async () => {
    events = [];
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
    vi.restoreAllMocks();
  });

  it('should keep the import facts record and read no mark of the table', async () => {
    const service = serviceWith();
    await stage();
    await expect(commit(service)).resolves.toEqual({ status: 'committed' });
    const marks = vi.spyOn(table, 'marks');

    const rooted = service.createRootedFileSystem(`/${directory}`);
    await rooted.facts?.(Object.keys(imported), { digests: ['blobOid'] });

    expect(marks).not.toHaveBeenCalled();
    /* The record stays for its reader (rulings 15 and R-3). */
    expect(await provider.exists(`${directory}/${importFactsPath}`)).toBe(true);
    /* The writer protocol still records the placement's rows, with the staging's ids. */
    const root = await rootIdOf(provider);
    const row = await table.row(root, `${directory}/src/a.ts`);
    expect(row?.ids).toEqual(idsOf(imported['src/a.ts']!));
  });
});
