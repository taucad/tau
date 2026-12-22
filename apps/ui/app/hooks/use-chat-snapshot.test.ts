import { describe, expect, it } from 'vitest';
import { workbenchRecords } from '@taucad/workbench';
import { maxSnapshotFileTreeEntries, maxSnapshotManifestBytes, snapshotSchema } from '@taucad/chat';
import type { FileEntry, FileProvenance, GeometryComponentManifest } from '@taucad/types';
import { projectKernelOwner } from '#hooks/use-project-kernel-owner.js';
import {
  projectSnapshotKernel,
  boundedProjectFileTree,
  projectFileTree,
  projectViewerSelection,
  projectWorkbenchSnapshot,
  snapshotManifestOf,
} from '#hooks/use-chat-snapshot.js';
import type { WorkbenchLayoutSnapshot } from '#routes/w.$workspace.$project/workbench-layout-controller.js';

describe('projectWorkbenchSnapshot', () => {
  it('omits an absent layout and caps arrays while using each group’s default active tab', () => {
    const view = workbenchRecords.view.schema.parse({ version: 1, entryPath: 'model/main.ts' });
    const viewRecords = new Map(Array.from({ length: 20 }, (_, index): [string, typeof view] => [`v-${index}`, view]));
    const entriesRecord = workbenchRecords.entries.schema.parse({
      version: 1,
      entries: Object.fromEntries(Array.from({ length: 20 }, (_, index) => [`models/${index}.ts`, {}])),
    });
    expect(
      projectWorkbenchSnapshot({ current: undefined, viewRecords, entriesRecord, isTauDebugEnabled: false }),
    ).toBeUndefined();
    const layout = workbenchRecords.layout.schema.parse({
      version: 1,
      lanes: { chat: false, workbench: false },
      viewer: {
        kind: 'group',
        tabs: [
          { kind: 'view', view: 'first' },
          { kind: 'view', view: 'last' },
        ],
      },
      workbench: { kind: 'group', tabs: [{ kind: 'pane', pane: 'kernel' }] },
    });
    const refused = Array.from({ length: 20 }, (): WorkbenchLayoutSnapshot['refused'][number] => ({
      tab: { kind: 'pane', pane: 'kernel' },
      reason: 'debug-only',
    }));
    const snapshot = projectWorkbenchSnapshot({
      current: { layout, layoutDigest: 'missing', refused },
      viewRecords,
      entriesRecord,
      isTauDebugEnabled: false,
    });
    expect(snapshot?.visible).toEqual([{ kind: 'view', view: 'last' }]);
    expect(snapshot?.views).toHaveLength(16);
    expect(snapshot?.entries).toHaveLength(16);
    expect(snapshot?.refused).toHaveLength(16);
  });

  it('leaves out a view whose file name is no view id, and keeps the ones beside it', () => {
    const view = workbenchRecords.view.schema.parse({ version: 1, entryPath: 'model/main.ts' });
    const layout = workbenchRecords.layout.schema.parse({
      version: 1,
      lanes: { chat: true, workbench: true },
      viewer: { kind: 'group', tabs: [] },
      workbench: { kind: 'group', tabs: [] },
    });
    const snapshot = projectWorkbenchSnapshot({
      current: { layout, layoutDigest: 'present', refused: [] },
      viewRecords: new Map([
        ['My View', view],
        ['front', view],
      ]),
      entriesRecord: undefined,
      isTauDebugEnabled: false,
    });
    expect(snapshot?.views.map(({ id }) => id)).toEqual(['front']);
  });

  it('projects active tabs and bounded portable records with non-debug refusals', () => {
    const view = workbenchRecords.view.schema.parse({
      version: 1,
      name: 'Front review',
      entryPath: 'model/main.ts',
      camera: { kind: 'preset', preset: 'front' },
    });
    const entries = workbenchRecords.entries.schema.parse({
      version: 1,
      entries: { 'model/main.ts': { renderTimeout: 15_000, components: { hidden: ['a', 'b'] } } },
    });
    const layout = workbenchRecords.layout.schema.parse({
      version: 1,
      lanes: { chat: true, workbench: true },
      viewer: { kind: 'group', tabs: [{ kind: 'view', view: 'front' }] },
      workbench: {
        kind: 'group',
        tabs: [
          { kind: 'pane', pane: 'details' },
          { kind: 'pane', pane: 'kernel' },
        ],
        active: 1,
      },
    });
    const refused = [{ tab: { kind: 'pane', pane: 'kernel' }, reason: 'debug-only' }] as const;
    expect(
      projectWorkbenchSnapshot({
        current: { layout, layoutDigest: 'missing', refused },
        viewRecords: new Map([['front', view]]),
        entriesRecord: entries,
        isTauDebugEnabled: false,
      }),
    ).toEqual({
      layoutDigest: 'missing',
      lanes: { chat: true, workbench: true },
      visible: [
        { kind: 'view', view: 'front' },
        { kind: 'pane', pane: 'kernel' },
      ],
      views: [{ id: 'front', name: 'Front review', entryPath: 'model/main.ts', camera: 'front' }],
      entries: [{ path: 'model/main.ts', renderTimeout: 15_000, hidden: 2 }],
      unavailable: ['kernel', 'console'],
      refused,
    });
    expect(
      projectWorkbenchSnapshot({
        current: { layout, layoutDigest: 'missing', refused: [] },
        viewRecords: new Map([['front', view]]),
        entriesRecord: entries,
        isTauDebugEnabled: true,
      })?.unavailable,
    ).toEqual([]);
  });
});

describe('projectViewerSelection', () => {
  const capabilities = {
    canHide: true,
    canIsolate: true,
    canFocus: true,
    canAdjustOpacity: true,
    hasDrawings: false,
    hasPreciseTopology: false,
    exports: [],
  };
  const node = ({ id, name, kind, index }: { id: string; name: string; kind: 'model' | 'part'; index: number }) => ({
    id,
    name,
    kind,
    selector: `node/${index}`,
    childIds: [],
    depth: index,
    path: [id],
    meshNodeIndices: [],
    primitiveIndices: [],
    materialIndices: [],
    capabilities,
  });
  const manifest = (sourceFile: string | undefined): GeometryComponentManifest => ({
    schemaVersion: 1,
    ...(sourceFile === undefined ? {} : { sourceFile }),
    geometryHash: 'hash-1',
    rootId: 'root',
    nodeOrder: ['root', 'component:sun_gear'],
    nodesById: {
      root: node({ id: 'root', name: 'Model', kind: 'model', index: 0 }),
      'component:sun_gear': node({ id: 'component:sun_gear', name: 'Sun gear', kind: 'part', index: 1 }),
    },
    capabilities,
  });
  const unit = (sourceFile: string | undefined, selectedComponentIds: string[]) => ({
    manifest: manifest(sourceFile),
    selectedComponentIds,
    hiddenComponentIds: [],
    isolatedComponentIds: [],
    opacityByComponentId: {},
  });

  it('carries the selected components as structured references, preferring the active entry', () => {
    const context = {
      unitOrder: ['file:a.ts', 'geometry:hash-9', 'file:gears/main.ts'],
      unitsById: {
        'file:a.ts': unit('a.ts', ['component:sun_gear']),
        'geometry:hash-9': unit(undefined, ['component:sun_gear']),
        'file:gears/main.ts': unit('gears/main.ts', ['component:sun_gear', 'component:gone']),
      },
    };
    expect(projectViewerSelection(context, 'gears/main.ts')).toEqual({
      entryPath: 'gears/main.ts',
      selected: [
        {
          resource: { kind: 'workspace-file', path: 'gears/main.ts', revision: 'hash-1' },
          target: {
            kind: 'component',
            componentId: 'component:sun_gear',
            selector: 'node/1',
            label: 'Sun gear',
            componentKind: 'part',
          },
        },
      ],
    });
    expect(projectViewerSelection(context, undefined)?.entryPath).toBe('a.ts');
  });

  it('reports nothing when no source file has a selection', () => {
    expect(
      projectViewerSelection(
        {
          unitOrder: ['file:a.ts', 'geometry:h'],
          unitsById: { 'file:a.ts': unit('a.ts', []), 'geometry:h': unit(undefined, ['component:sun_gear']) },
        },
        'a.ts',
      ),
    ).toBeUndefined();
  });
});

describe('projectFileTree', () => {
  type FileRow = Extract<FileEntry, { type: 'file' }>;
  const text = (path: string, lineCount?: number, provenance?: FileProvenance): FileRow => ({
    path,
    name: path.split('/').pop()!,
    type: 'file',
    size: 12,
    mtimeMs: 1,
    isLoaded: false,
    contentKind: 'text',
    ...(lineCount === undefined ? {} : { lineCount }),
    ...(provenance === undefined ? {} : { provenance }),
  });
  const binary: FileRow = {
    path: 'models/a.step',
    name: 'a.step',
    type: 'file',
    size: 12,
    mtimeMs: 1,
    isLoaded: false,
    contentKind: 'binary',
  };
  const folder: FileEntry = { path: 'models', name: 'models', type: 'dir', size: 0, mtimeMs: 1, isLoaded: true };
  const skill: FileProvenance = { source: 'system-skills', versioned: false, agentAccess: 'read-only' };

  /* A head listing leaves a text row uncounted; the wire takes a text kind only with its count. */
  it('keeps each file’s kind where the wire can carry it, and only the project’s rows', () => {
    const rows = projectFileTree([
      text('main.scad', 3),
      text('notes.md'),
      binary,
      text('.agents/skills/x/SKILL.md', 2, skill),
      folder,
    ]);

    expect(rows).toStrictEqual([
      { path: 'main.scad', name: 'main.scad', type: 'file', size: 12, contentKind: 'text', lineCount: 3 },
      { path: 'notes.md', name: 'notes.md', type: 'file', size: 12 },
      { path: 'models/a.step', name: 'a.step', type: 'file', size: 12, contentKind: 'binary' },
    ]);
    expect(snapshotSchema.safeParse({ fileTree: rows }).success).toBe(true);
  });
});

describe('boundedProjectFileTree', () => {
  const file = (path: string): FileEntry => ({
    path,
    name: path.split('/').pop()!,
    type: 'file',
    size: 1,
    contentKind: 'binary',
    mtimeMs: 1,
    isLoaded: false,
  });

  it('lists every file of a small project, shallowest first, with no omission count', () => {
    const bounded = boundedProjectFileTree([file('b/z.ts'), file('main.ts'), file('a/y.ts')]);

    expect(bounded.fileTree.map(({ path }) => path)).toEqual(['main.ts', 'a/y.ts', 'b/z.ts']);
    expect(bounded.fileTreeOmitted).toBeUndefined();
  });

  const directory = (path: string, isDirectoryResolved: boolean, source?: 'project' | 'dependencies'): FileEntry => ({
    path,
    name: path.split('/').pop()!,
    type: 'dir',
    size: 0,
    mtimeMs: 1,
    isLoaded: isDirectoryResolved,
    isDirectoryResolved,
    ...(source === undefined
      ? {}
      : { provenance: { source, versioned: source === 'project', agentAccess: 'read-only' } }),
  });

  it('marks the tree complete only when the root and every project directory have been read (SN-1)', () => {
    const complete = boundedProjectFileTree([
      directory('', true),
      file('main.ts'),
      directory('a', true),
      file('a/y.ts'),
    ]);
    const unreadChild = boundedProjectFileTree([directory('', true), file('main.ts'), directory('a', false)]);
    const unreadRoot = boundedProjectFileTree([file('main.ts')]);
    const unreadDependencies = boundedProjectFileTree([
      directory('', true),
      file('main.ts'),
      directory('node_modules', false, 'dependencies'),
    ]);
    const empty = boundedProjectFileTree([directory('', true)]);

    expect(complete.fileTreeComplete).toBe(true);
    expect(unreadChild.fileTreeComplete).toBeUndefined();
    expect(unreadRoot.fileTreeComplete).toBeUndefined();
    expect(unreadDependencies.fileTreeComplete).toBe(true);
    expect(empty).toStrictEqual({ fileTree: [], fileTreeComplete: true });
    expect(snapshotSchema.safeParse(complete).success).toBe(true);
  });

  it('never marks a cut tree complete (SN-1)', () => {
    const paths = Array.from({ length: maxSnapshotFileTreeEntries + 1 }, (_, index) => `f-${String(index)}.ts`);

    const cut = boundedProjectFileTree([directory('', true), ...paths.map((path) => file(path))]);

    expect(cut.fileTreeOmitted).toBe(1);
    expect(cut.fileTreeComplete).toBeUndefined();
  });

  it('cuts a large project at the bound, the same way whatever order the tree yields (D18)', () => {
    const paths = Array.from({ length: maxSnapshotFileTreeEntries + 120 }, (_, index) => `src/f-${String(index)}.ts`);
    const forward = boundedProjectFileTree([...paths.map((path) => file(path)), file('tau.json')]);
    const backward = boundedProjectFileTree([file('tau.json'), ...paths.toReversed().map((path) => file(path))]);

    expect(forward.fileTree).toHaveLength(maxSnapshotFileTreeEntries);
    expect(forward.fileTreeOmitted).toBe(121);
    expect(forward.fileTree[0]!.path).toBe('tau.json');
    expect(backward).toStrictEqual(forward);
    expect(snapshotSchema.safeParse(forward).success).toBe(true);
  });
});

describe('projectKernelOwner', () => {
  it('has no owner while main is undeclared or names no file (D3)', () => {
    expect(projectKernelOwner({ entryPath: undefined, resolves: false, runtimeKernelId: undefined })).toBeUndefined();
    expect(projectKernelOwner({ entryPath: 'main.ts', resolves: false, runtimeKernelId: 'replicad' })).toBeUndefined();
  });

  it('takes the kernel the runtime bound, mapped to its catalog id', () => {
    expect(projectKernelOwner({ entryPath: 'main.scad', resolves: true, runtimeKernelId: 'openrscad' })).toEqual({
      kernel: 'openscad',
      entryPath: 'main.scad',
    });
    expect(projectKernelOwner({ entryPath: 'main.ts', resolves: true, runtimeKernelId: 'opencascade' })).toEqual({
      kernel: 'opencascadejs',
      entryPath: 'main.ts',
    });
  });

  it('names a kernel by extension before the entry is described only when one kernel has it', () => {
    expect(projectKernelOwner({ entryPath: 'part.kcl', resolves: true, runtimeKernelId: undefined })).toEqual({
      kernel: 'zoo',
      entryPath: 'part.kcl',
    });
    expect(projectKernelOwner({ entryPath: 'main.ts', resolves: true, runtimeKernelId: undefined })).toBeUndefined();
  });
});

describe('projectSnapshotKernel', () => {
  it('parses as the snapshot kernel object and names no plan', () => {
    const kernel = projectSnapshotKernel({
      preference: 'replicad',
      owner: { kernel: 'replicad', entryPath: 'main.ts' },
      profile: { available: ['openscad', 'replicad'] },
    });

    expect(snapshotSchema.safeParse({ kernel }).success).toBe(true);
    expect(kernel.guidance).toBe('This project uses Replicad; activate the cad-replicad skill.');
    expect(kernel.unavailable.some(({ kernel: id }) => id === 'zoo')).toBe(true);
  });

  /* Agent user-facing prose blueprint, C6: the kernel text is written for the person. */
  it('should render the person-facing kernel text', () => {
    const kernel = projectSnapshotKernel({
      preference: 'auto',
      owner: undefined,
      profile: { available: ['openscad', 'replicad'] },
    });

    expect(kernel.guidance).toContain('Do not announce the kernel or why you chose it.');
    expect(kernel.guidance).not.toMatch(/say (?:in one sentence )?which kernel|name the trade-off/u);
    expect(snapshotSchema.safeParse({ kernel }).success).toBe(true);
  });

  it('should tell the agent what to say when the project kernel cannot meet the request', () => {
    const kernel = projectSnapshotKernel({
      preference: 'auto',
      owner: { kernel: 'replicad', entryPath: 'main.ts' },
      profile: { available: ['openscad', 'replicad'] },
    });

    expect(kernel.guidance.endsWith('tell the person what cannot be done in this project and what can.')).toBe(true);
  });
});

describe('snapshotManifestOf', () => {
  const bytes = (text: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(text);

  it('should carry a manifest of at most the bound as its text (SN-1)', () => {
    const atBound = `{"n":"${'x'.repeat(maxSnapshotManifestBytes - 8)}"}`;

    expect(snapshotManifestOf(bytes('{ "main": "main.ts" }\n'))).toBe('{ "main": "main.ts" }\n');
    expect(bytes(atBound)).toHaveLength(maxSnapshotManifestBytes);
    expect(snapshotManifestOf(bytes(atBound))).toBe(atBound);
  });

  it('should carry nothing for a manifest over the bound, counted in bytes, or one that is not UTF-8', () => {
    // 1,025 two-byte characters: under the bound in characters, over it in bytes.
    expect(snapshotManifestOf(bytes('é'.repeat(maxSnapshotManifestBytes / 2 + 1)))).toBeUndefined();
    expect(snapshotManifestOf(new Uint8Array([0x7b, 0xff, 0x7d]))).toBeUndefined();
  });
});
