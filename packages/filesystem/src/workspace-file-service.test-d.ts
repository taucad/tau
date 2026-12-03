/**
 * Compile-time type tests for {@link WorkspaceFileService}.
 *
 * These assertions guard the explicit-workspace-boundaries contract
 * (`docs/research/filesystem-explicit-workspace-boundaries.md`) and the
 * collapsed `*Scoped` surface (`{ scope }` options-bag) at the type
 * level so a regression that loosens `mount` / `readShallowDirectory`
 * back to positional / ambient arguments — or re-introduces the
 * deleted `*Scoped` methods — fails CI before runtime tests even
 * start.
 */

import { describe, expectTypeOf, it } from 'vitest';
import type { WorkspaceFileService } from '#workspace-file-service.js';
import type { RootedFileSystem } from '#rooted-views.js';
import type { ProjectLocator, WorkspaceScope } from '#mount-table.js';
import type { FileStatEntry, ProjectId } from '@taucad/types';

describe('WorkspaceFileService explicit-workspace contract', () => {
  it('mount accepts a discriminated MountConfig requiring directoryHandle + workspaceId for webaccess', () => {
    type MountConfigArgument = Parameters<WorkspaceFileService['mount']>[1];
    type WebaccessMount = Extract<MountConfigArgument, { backend: 'webaccess' }>;
    expectTypeOf<WebaccessMount>().toExtend<{
      directoryHandle: FileSystemDirectoryHandle;
      workspaceId: string;
    }>();

    type NonWebaccessMount = Exclude<MountConfigArgument, { backend: 'webaccess' }>;
    expectTypeOf<NonWebaccessMount>().toExtend<{ backend: 'indexeddb' | 'opfs' | 'memory' | 'node' }>();
    type NodeMount = Extract<MountConfigArgument, { backend: 'node' }>;
    expectTypeOf<NodeMount>().toExtend<{ path: string }>();
  });

  it('readShallowDirectory accepts WorkspaceScope inside an options bag', () => {
    type OptionsArgument = Parameters<WorkspaceFileService['readShallowDirectory']>[1];
    expectTypeOf<{ scope: WorkspaceScope }>().toExtend<NonNullable<OptionsArgument>>();
    expectTypeOf<undefined>().toExtend<OptionsArgument>();
  });

  it('keeps scoped reads while mutations remain mount-routed', () => {
    type ReadFileOptions = Parameters<WorkspaceFileService['readFile']>[1];
    type RmdirOptions = Parameters<WorkspaceFileService['rmdir']>[1];
    type GetZippedDirectoryOptions = Parameters<WorkspaceFileService['getZippedDirectory']>[1];

    expectTypeOf<{ scope: WorkspaceScope }>().toExtend<NonNullable<ReadFileOptions>>();
    expectTypeOf<RmdirOptions>().toEqualTypeOf<{ recursive?: boolean } | undefined>();
    expectTypeOf<{ scope: WorkspaceScope }>().toExtend<NonNullable<GetZippedDirectoryOptions>>();

    expectTypeOf<undefined>().toExtend<ReadFileOptions>();
    expectTypeOf<undefined>().toExtend<RmdirOptions>();
    /* The authority archive is scope-only: a routed path has a view to serve it. */
    expectTypeOf<undefined>().not.toExtend<GetZippedDirectoryOptions>();
  });

  it('does not expose the deleted *Scoped suffix surface', () => {
    expectTypeOf<WorkspaceFileService>().not.toHaveProperty('readFileScoped');
    expectTypeOf<WorkspaceFileService>().not.toHaveProperty('deleteFileScoped');
    expectTypeOf<WorkspaceFileService>().not.toHaveProperty('deleteDirectoryScoped');
    expectTypeOf<WorkspaceFileService>().not.toHaveProperty('getZippedDirectoryScoped');
  });

  it('does not expose the legacy ambient setDirectoryHandle hook', () => {
    expectTypeOf<WorkspaceFileService>().not.toHaveProperty('setDirectoryHandle');
  });

  it('exposes root-keyed teardown', () => {
    expectTypeOf<WorkspaceFileService['disposeStorageRoot']>().parameters.toExtend<[storageRootKey: string]>();
  });

  /**
   * O1.2 at the authority (charter D3, D4, W12d).
   *
   * Every one of these walked, indexed or copied a project tree with no view
   * above it. The surface a consumer reaches is the rooted one — `search`,
   * `statTree`, `duplicate`, `copyTree` — where the composed view applies the
   * reserved layout before any provider I/O (authority Rule 16).
   */
  it('carries no unmasked search, recursive stat, file copy or tree copy', () => {
    expectTypeOf<WorkspaceFileService>().not.toHaveProperty('searchFiles');
    expectTypeOf<WorkspaceFileService>().not.toHaveProperty('getDirectoryStat');
    expectTypeOf<WorkspaceFileService>().not.toHaveProperty('duplicateFile');
    expectTypeOf<WorkspaceFileService>().not.toHaveProperty('copyDirectory');
  });

  it('serves the same index rooted, and answers asynchronously', () => {
    type Search = NonNullable<RootedFileSystem['search']>;
    expectTypeOf<Search>().parameters.toExtend<
      [query: string, options?: { maxResults?: number; includeDirectories?: boolean }]
    >();
    expectTypeOf<ReturnType<Search>>().toEqualTypeOf<Promise<FileStatEntry[]>>();
  });

  it('exposes the exact identity-safe permanent-delete result union', () => {
    type InputScope = Parameters<WorkspaceFileService['permanentlyDeleteProjectDirectory']>[0]['scope'];
    type Result = Awaited<ReturnType<WorkspaceFileService['permanentlyDeleteProjectDirectory']>>;

    expectTypeOf<Extract<InputScope, { backend: 'memory' }>>().toEqualTypeOf<never>();
    expectTypeOf<Result>().toEqualTypeOf<
      | ({ readonly status: 'deleted' | 'absent' } & {
          readonly remaining?: readonly ProjectLocator[];
          readonly absence?: 'absent' | 'unknown';
        })
      | { readonly status: 'identity-mismatch'; readonly actualProjectId: ProjectId }
      | { readonly status: 'unidentifiable' }
      | {
          readonly status: 'copy-unproven';
          readonly reason: 'absent' | 'unknown';
          readonly unavailable?: readonly ProjectLocator[];
        }
    >();
  });

  it('keeps rooted filesystems to transported provider primitives plus watch', () => {
    expectTypeOf<NonNullable<RootedFileSystem['appendFile']>>().parameters.toEqualTypeOf<
      [path: string, data: Uint8Array<ArrayBuffer> | string]
    >();
    expectTypeOf<RootedFileSystem>().not.toHaveProperty('readFiles');
    expectTypeOf<RootedFileSystem>().not.toHaveProperty('readdirContents');
    expectTypeOf<RootedFileSystem>().not.toHaveProperty('readdirStat');
    expectTypeOf<RootedFileSystem>().not.toHaveProperty('ensureDir');
  });
});
