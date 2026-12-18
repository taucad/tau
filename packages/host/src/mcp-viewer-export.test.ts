import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createMcpViewerExport, listKernelExportFormats } from '#mcp-viewer-export.js';
import type { ViewerExportRoute, ViewerExportRuntime } from '#mcp-viewer-export.js';
import type { RuntimeClient } from '@taucad/runtime';

/** The project's runtime client is what the server passes as `runtimeFor`'s result. */
export const runtimeClientIsViewerExportRuntime = (client: RuntimeClient): ViewerExportRuntime => client;

/**
 * A runtime that takes the last matching route, unlike the real ranking, so a test shows the listing follows the
 * runtime's choice rather than ranking routes itself.
 */
const choosing = (
  routes: readonly ViewerExportRoute[],
): Pick<ViewerExportRuntime, 'capabilities' | 'bestRouteFor'> => ({
  capabilities: { routes },
  bestRouteFor: (format, options) =>
    routes.findLast(
      (route) => route.targetFormat === format && route.kernelId === (options?.kernelId ?? route.kernelId),
    ),
});

const stlOptions = {
  schema: { type: 'object', properties: { binary: { type: 'boolean' } } },
  defaults: { binary: true },
};
const none = { schema: {}, defaults: {} };

const routes: ViewerExportRoute[] = [
  {
    targetFormat: 'stl',
    kernelId: 'replicad',
    fidelity: 'mesh',
    exportOptions: stlOptions,
  },
  {
    targetFormat: 'step',
    kernelId: 'replicad',
    fidelity: 'brep',
    exportOptions: none,
  },
  {
    targetFormat: 'glb',
    kernelId: 'replicad',
    transcoderId: 'converter',
    fidelity: 'mesh',
    exportOptions: none,
  },
  {
    targetFormat: 'glb',
    kernelId: 'replicad',
    fidelity: 'mesh',
    exportOptions: none,
  },
  {
    targetFormat: 'obj',
    kernelId: 'replicad',
    transcoderId: 'converter',
    fidelity: 'mesh',
    exportOptions: none,
  },
  {
    targetFormat: 'stl',
    kernelId: 'openrscad',
    fidelity: 'mesh',
    exportOptions: none,
  },
];

describe('listKernelExportFormats', () => {
  it("should list each of the kernel's formats on the route the runtime takes, sorted", () => {
    expect(listKernelExportFormats(choosing(routes), 'replicad')).toEqual([
      { format: 'glb', fidelity: 'mesh', direct: true, provider: 'replicad' },
      {
        format: 'obj',
        fidelity: 'mesh',
        direct: false,
        provider: 'replicad+converter',
      },
      { format: 'step', fidelity: 'brep', direct: true, provider: 'replicad' },
      {
        format: 'stl',
        fidelity: 'mesh',
        direct: true,
        provider: 'replicad',
        exportOptions: stlOptions,
      },
    ]);
  });

  it("should carry the route's content form", () => {
    const content = {
      schema: {
        type: 'object',
        properties: { includeEdges: { type: 'boolean' } },
      },
    } as const;
    const formats = listKernelExportFormats(
      choosing([
        {
          targetFormat: 'glb',
          kernelId: 'k',
          fidelity: 'mesh',
          exportOptions: none,
          content,
        },
      ]),
      'k',
    );
    expect(formats).toEqual([
      {
        format: 'glb',
        fidelity: 'mesh',
        direct: true,
        provider: 'k',
        content: { ...content, defaults: {} },
      },
    ]);
  });

  it("should list an extension several of the evaluation's exports write once per export, by ID", () => {
    const csv = {
      targetFormat: 'csv',
      kernelId: 'tscircuit',
      fidelity: 'mesh',
      exportOptions: none,
    } as const;
    const zip = { ...csv, targetFormat: 'zip' } as const;
    const glb = { ...csv, targetFormat: 'glb' } as const;
    const stl = {
      ...csv,
      targetFormat: 'stl',
      transcoderId: 'converter',
      sourceFormat: 'glb',
    } as const;
    const pnpOptions = {
      schema: { type: 'object', properties: { units: { type: 'string' } } },
      defaults: {},
    } as const;
    const board = [
      { id: 'bom', title: 'Bill of materials', extension: 'csv' },
      {
        id: 'pnp',
        title: 'Pick-and-place',
        extension: 'csv',
        options: pnpOptions,
      },
      { id: 'board', title: '3D board', extension: 'glb' },
      { id: 'gerber', title: 'Gerber', extension: 'zip' },
    ];
    const runtime = choosing([csv, zip, glb, stl]);

    expect(listKernelExportFormats(runtime, 'tscircuit', board)).toEqual([
      {
        format: 'csv',
        exportId: 'bom',
        title: 'Bill of materials',
        fidelity: 'mesh',
        direct: true,
        provider: 'tscircuit',
      },
      {
        format: 'csv',
        exportId: 'pnp',
        title: 'Pick-and-place',
        fidelity: 'mesh',
        direct: true,
        provider: 'tscircuit',
        exportOptions: { schema: pnpOptions.schema, defaults: {} },
      },
      { format: 'glb', fidelity: 'mesh', direct: true, provider: 'tscircuit' },
      {
        format: 'stl',
        fidelity: 'mesh',
        direct: false,
        provider: 'tscircuit+converter',
      },
      { format: 'zip', fidelity: 'mesh', direct: true, provider: 'tscircuit' },
    ]);
    // Without a board: one CSV, no zip, and the transcoded STL still reaches its GLB source.
    expect(
      listKernelExportFormats(runtime, 'tscircuit', [board[0]!, board[2]!]).map(({ format, exportId }) => [
        format,
        exportId,
      ]),
    ).toEqual([
      ['csv', undefined],
      ['glb', undefined],
      ['stl', undefined],
    ]);
  });

  it('should reach a declared format through a transcoder when the evaluation writes only its source', () => {
    const glb: ViewerExportRoute = { targetFormat: 'glb', kernelId: 'k', fidelity: 'mesh', exportOptions: none };
    const stl: ViewerExportRoute = {
      ...glb,
      targetFormat: 'stl',
      exportOptions: { schema: { type: 'object', properties: { binary: { type: 'boolean' } } }, defaults: {} },
    };
    const glbToStl: ViewerExportRoute = { ...glb, targetFormat: 'stl', transcoderId: 'converter', sourceFormat: 'glb' };
    // The kernel declares STL natively, and the runtime prefers that route, but this build wrote only a GLB.
    const runtime = choosing([glbToStl, glb, stl]);
    const exports = [{ id: 'model', title: 'Model', extension: 'glb' }];

    expect(listKernelExportFormats(runtime, 'k', exports)).toEqual([
      { format: 'glb', fidelity: 'mesh', direct: true, provider: 'k' },
      { format: 'stl', fidelity: 'mesh', direct: false, provider: 'k+converter' },
    ]);
    // A format no offered export reaches, directly or through a transcoder, is still left out.
    expect(
      listKernelExportFormats(runtime, 'k', [{ id: 'part', title: 'Part', extension: 'step' }]).map(
        ({ format }) => format,
      ),
    ).toEqual([]);
  });

  it('should give each export of a shared extension its own content form', () => {
    const edges = {
      schema: { type: 'object', properties: { includeEdges: { type: 'boolean' } } },
      defaults: { includeEdges: false },
    } as const;
    const glb = {
      targetFormat: 'glb',
      kernelId: 'k',
      fidelity: 'mesh',
      exportOptions: none,
      content: { schema: edges.schema },
    } as const;
    const formats = listKernelExportFormats(choosing([glb]), 'k', [
      { id: 'a', title: 'With edges', extension: 'glb', content: edges },
      { id: 'b', title: 'Plain', extension: 'glb' },
    ]);

    expect(formats.map(({ exportId, content }) => [exportId, content])).toEqual([
      ['a', { schema: edges.schema, defaults: edges.defaults }],
      ['b', undefined],
    ]);
  });

  it('should give every entry a distinct target when an export ID is another export’s extension', () => {
    const route = (targetFormat: string) =>
      ({
        targetFormat,
        kernelId: 'k',
        fidelity: 'mesh',
        exportOptions: none,
      }) as const;
    const formats = listKernelExportFormats(choosing([route('csv'), route('json')]), 'k', [
      { id: 'json', title: 'Table', extension: 'csv' },
      { id: 'circuit', title: 'Circuit JSON', extension: 'json' },
    ]);

    expect(formats.map(({ format, exportId }) => exportId ?? format)).toEqual(['csv', 'circuit']);
  });
});

describe('createMcpViewerExport', () => {
  let root: string;
  const close = vi.fn();
  const runtime: ViewerExportRuntime = {
    ...choosing(routes),
    connect: vi.fn(async () => undefined),
    describe: vi.fn(async () => ({ kernelId: 'replicad' })),
    open: vi.fn<ViewerExportRuntime['open']>(() => ({
      evaluation: async () => ({ superseded: false, evaluation: { success: false } }),
      close,
    })),
  };
  const handlers = createMcpViewerExport({ runtimeFor: async () => runtime });

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'tau-viewer-export-'));
    await mkdir(join(root, '.tau/artifacts/abc'), { recursive: true });
    await writeFile(join(root, '.tau/artifacts/abc/model.stl'), 'solid model');
    await writeFile(join(root, 'secret.txt'), 'no');
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("should list the formats of the entry's kernel", async () => {
    const result = await handlers.formats(root, { targetFile: 'model.ts' });
    expect(runtime.describe).toHaveBeenCalledWith({
      source: { path: 'model.ts' },
    });
    expect(result).toEqual({
      kernelId: 'replicad',
      formats: listKernelExportFormats(runtime, 'replicad'),
    });
    // The entry was opened once for its offered exports, and closed.
    expect(runtime.open).toHaveBeenCalledWith({
      source: { path: 'model.ts' },
      watch: false,
    });
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("should list the formats the entry's evaluation offers", async () => {
    const offering = createMcpViewerExport({
      runtimeFor: async () => ({
        ...runtime,
        open: (): ReturnType<ViewerExportRuntime['open']> => ({
          evaluation: async () => ({
            superseded: false,
            evaluation: { success: true, exports: [{ id: 'part', title: 'Part', extension: 'step' }] },
          }),
          close: vi.fn(),
        }),
      }),
    });
    expect(await offering.formats(root, { targetFile: 'model.ts' })).toEqual({
      kernelId: 'replicad',
      formats: [
        {
          format: 'step',
          fidelity: 'brep',
          direct: true,
          provider: 'replicad',
        },
      ],
    });
  });

  it('should refuse an entry outside the project and report a runtime failure', async () => {
    expect(await handlers.formats(root, { targetFile: '../other.ts' })).toMatchObject({
      errorCode: 'PATH_OUTSIDE_PROJECT',
    });
    const failing = createMcpViewerExport({
      runtimeFor: async () => ({
        ...runtime,
        describe: async () => {
          throw new Error('no kernel');
        },
      }),
    });
    expect(await failing.formats(root, { targetFile: 'model.ts' })).toEqual({
      errorCode: 'FORMATS_UNAVAILABLE',
      message: 'no kernel',
    });
    const unknown = createMcpViewerExport({
      runtimeFor: async () => ({ ...runtime, describe: async () => ({}) }),
    });
    expect(await unknown.formats(root, { targetFile: 'notes.txt' })).toMatchObject({ errorCode: 'NO_KERNEL' });
  });

  it('should copy finished artifacts under exports/', async () => {
    const result = await handlers.save(root, {
      directory: 'exports/stl',
      files: [{ artifactPath: '.tau/artifacts/abc/model.stl', name: 'model.stl' }],
    });
    expect(result).toEqual({
      files: [{ path: 'exports/stl/model.stl', byteLength: 11 }],
    });
    expect(await readFile(join(root, 'exports/stl/model.stl'), 'utf8')).toBe('solid model');
    expect(
      await handlers.save(root, {
        directory: 'exports',
        files: [{ artifactPath: '.tau/artifacts/abc/model.stl', name: 'model.stl' }],
      }),
    ).toEqual({ files: [{ path: 'exports/model.stl', byteLength: 11 }] });
  });

  it('should copy only artifacts, and only into exports/', async () => {
    expect(
      await handlers.save(root, {
        directory: 'exports',
        files: [{ artifactPath: 'secret.txt', name: 'secret.txt' }],
      }),
    ).toMatchObject({ errorCode: 'NOT_AN_ARTIFACT' });
    expect(
      await handlers.save(root, {
        directory: 'src',
        files: [{ artifactPath: '.tau/artifacts/abc/model.stl', name: 'model.stl' }],
      }),
    ).toMatchObject({ errorCode: 'PATH_OUTSIDE_EXPORTS' });
    expect(
      await handlers.save(root, {
        directory: 'exports',
        files: [
          {
            artifactPath: '.tau/artifacts/abc/model.stl',
            name: '../model.stl',
          },
        ],
      }),
    ).toMatchObject({ errorCode: 'PATH_OUTSIDE_EXPORTS' });
  });

  it('should read an artifact in ranges and refuse other files', async () => {
    expect(
      await handlers.readArtifact(root, {
        artifactPath: '.tau/artifacts/abc/model.stl',
        offset: 6,
        length: 100,
      }),
    ).toEqual({
      offset: 6,
      byteLength: 5,
      totalBytes: 11,
      data: Buffer.from('model').toString('base64'),
    });
    expect(
      await handlers.readArtifact(root, {
        artifactPath: 'secret.txt',
        offset: 0,
        length: 10,
      }),
    ).toMatchObject({
      errorCode: 'NOT_AN_ARTIFACT',
    });
    expect(
      await handlers.readArtifact(root, {
        artifactPath: '.tau/artifacts/missing.stl',
        offset: 0,
        length: 10,
      }),
    ).toMatchObject({ errorCode: 'NOT_FOUND' });
  });

  it('should gzip an artifact range when the page can undo it and it gets smaller', async () => {
    await writeFile(join(root, '.tau/artifacts/abc/zeros.stl'), new Uint8Array(4096));
    const read = await handlers.readArtifact(root, {
      artifactPath: '.tau/artifacts/abc/zeros.stl',
      offset: 0,
      length: 4096,
      encodings: ['gzip'],
    });
    expect(read).toMatchObject({
      offset: 0,
      byteLength: 4096,
      totalBytes: 4096,
      encoding: 'gzip',
    });
  });
});
