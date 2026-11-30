// oxlint-disable-next-line import/no-unassigned-import -- Side-effect import to polyfill IndexedDB for the project-directory rows.
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { projectIdentityPath, serializeProjectIdentity } from '@taucad/project-core/identity';
import { projectToManifest, serializeProjectManifest } from '@taucad/types';
import { MemoryProvider } from '#backend/memory-provider.js';
import { applyChangesetToProvider } from '#changeset-provider.js';
import type { StorageRootConfig } from '#mount-table.js';
import { tauPathPolicy } from '#path-registry.js';
import { instrumentWrites, isVersionedPath } from '#testing/instrumented-provider.js';
import type { InstrumentedWrites } from '#testing/instrumented-provider.js';
import { createWorkspaceFileService, encoder } from '#testing/workspace-service-harness.js';
import type { WorkspaceHarness } from '#testing/workspace-service-harness.js';
import type { CheckedFileWriteResult } from '@taucad/types';
import type { FileSystemProvider } from '#types.js';

/** A root that is one project. */
const versioned = (path: string): boolean => isVersionedPath(tauPathPolicy, path);

/**
 * Every writer route in `packages/filesystem` reaches its provider through the write seam (STO-25 E1a, sub-lane 1).
 * Each route is driven through the authority over an instrumented provider; the gate is 0 writes to a versioned path
 * that no open scope names. Revisions writes reach these same routes through rooted views.
 */
describe('writer routes through the write seam', () => {
  let context: WorkspaceHarness;
  let writes: InstrumentedWrites;

  beforeEach(async () => {
    context = await createWorkspaceFileService();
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
  });

  it('should scope a move between two providers on both providers, and a copy on the second', async () => {
    const { service, mountTable } = context;
    const other = new MemoryProvider();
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

  it('should scope a changeset applied straight to a bare provider', async () => {
    const bare = new MemoryProvider();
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
    const projectId = 'proj_sssssssssssssssssssss';
    const manifest = serializeProjectManifest(
      projectToManifest({ name: 'Seam', description: '', tags: [], assets: { main: { entryPath: 'main.ts' } } }),
    );
    let provider: FileSystemProvider;
    let rootWrites: InstrumentedWrites;

    beforeEach(async () => {
      provider = await context.providerRegistry.getProvider(scope);
      /* A root of project directories: a provider path is the directory, then the project-relative path. */
      rootWrites = instrumentWrites(provider, (path) => versioned(path.split('/').slice(1).join('/')));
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
      await expect(
        context.service.permanentlyDeleteProjectDirectory({ projectId, providerBasePath: 'pending', scope }),
      ).resolves.toMatchObject({ status: 'deleted' });

      expect(rootWrites.unmarked()).toEqual([]);
    });

    it('should scope an adoption, its manifest write counted as unscoped', async () => {
      await provider.writeFile(`lost/${projectIdentityPath}`, serializeProjectIdentity({ version: 1, projectId }));
      await provider.writeFile('lost/main.ts', 'export {};');
      rootWrites.reset();
      await context.service.configureProjectRoots({ projects: [], roots: [scope] });
      const discovery = await context.service.listProjectManifests();
      await context.service.adoptProjectDirectory(discovery.entries[0]!.locator);

      expect(rootWrites.unmarked()).toEqual([]);
      expect(rootWrites.unscoped()).toEqual(['lost/tau.json']);
    });
  });
});
