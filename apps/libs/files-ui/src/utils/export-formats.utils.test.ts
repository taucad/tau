import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { CapabilitiesManifest, ExportRoute, RuntimeClient } from '@taucad/runtime';
import type { FileExtension } from '@taucad/types';
import {
  bestRouteForActiveKernel,
  deriveAvailableFormats,
  exportTargetLabel,
  exportTargetOf,
  routeForEvaluation,
} from '#utils/export-formats.utils.js';

const fidelityRank = (fidelity: ExportRoute['fidelity']): number => (fidelity === 'brep' ? 0 : 1);

const directnessRank = (route: ExportRoute): number => (route.transcoderId === undefined ? 0 : 1);

function createRoute(format: FileExtension, overrides: Partial<ExportRoute> = {}): ExportRoute {
  return {
    targetFormat: format,
    kernelId: 'replicad',
    sourceFormat: format,
    fidelity: 'mesh',
    exportOptions: { schema: {}, defaults: {} },
    ...overrides,
  };
}

function createClient(routes: ExportRoute[]): RuntimeClient {
  const capabilities: CapabilitiesManifest = { routes, renderCapabilities: {}, registrations: [] };
  const client = mock<RuntimeClient>();
  Object.defineProperty(client, 'capabilities', { value: capabilities, configurable: true });
  vi.mocked(client.bestRouteFor).mockImplementation((format: string, options?: { kernelId?: string }) => {
    const candidates = routes
      .filter((route) => route.targetFormat === format)
      .filter((route) => (options?.kernelId ? route.kernelId === options.kernelId : true))
      .map((route, index) => ({ route, index }));

    candidates.sort((a, b) => {
      const fidelityDelta = fidelityRank(a.route.fidelity) - fidelityRank(b.route.fidelity);
      if (fidelityDelta !== 0) {
        return fidelityDelta;
      }
      const directnessDelta = directnessRank(a.route) - directnessRank(b.route);
      if (directnessDelta !== 0) {
        return directnessDelta;
      }
      return a.index - b.index;
    });

    return candidates[0]?.route;
  });
  return client;
}

describe('deriveAvailableFormats', () => {
  it('should return no formats without a client or active kernel', () => {
    const client = createClient([createRoute('glb')]);

    expect(deriveAvailableFormats(undefined, 'replicad')).toEqual([]);
    expect(deriveAvailableFormats(client, undefined)).toEqual([]);
  });

  it('should only include routes for the active kernel', () => {
    const client = createClient([
      createRoute('glb', { kernelId: 'replicad' }),
      createRoute('stl', { kernelId: 'openrscad' }),
    ]);

    expect(deriveAvailableFormats(client, 'replicad')).toEqual([{ format: 'glb', fidelity: 'mesh', direct: true }]);
  });

  it('should derive directness and fidelity from the best route', () => {
    const client = createClient([
      createRoute('step', { fidelity: 'mesh' }),
      createRoute('step', { fidelity: 'brep', transcoderId: 'step-transcoder' }),
      createRoute('usdz', { transcoderId: 'usdz-transcoder' }),
      createRoute('usdz'),
    ]);

    expect(deriveAvailableFormats(client, 'replicad')).toEqual([
      { format: 'step', fidelity: 'brep', direct: false },
      { format: 'usdz', fidelity: 'mesh', direct: true },
    ]);
  });

  it('should sort formats by extension', () => {
    const client = createClient([createRoute('stl'), createRoute('glb'), createRoute('step')]);

    expect(deriveAvailableFormats(client, 'replicad').map((entry) => entry.format)).toEqual(['glb', 'step', 'stl']);
  });

  it('should list each export of an extension several exports write, by ID and title, and keep unique extensions', () => {
    const client = createClient([createRoute('csv'), createRoute('glb'), createRoute('zip')]);
    const offer = (id: string, title: string, extension: string) => ({ id, title, extension, mimeType: 'text/csv' });

    expect(
      deriveAvailableFormats(client, 'replicad', [
        offer('pnp', 'Pick-and-place', 'csv'),
        offer('bom', 'Bill of materials', 'csv'),
        offer('board', '3D board', 'glb'),
        offer('gerber', 'Gerber', 'zip'),
      ]),
    ).toEqual([
      { format: 'csv', fidelity: 'mesh', direct: true, exportId: 'bom', title: 'Bill of materials' },
      { format: 'csv', fidelity: 'mesh', direct: true, exportId: 'pnp', title: 'Pick-and-place' },
      { format: 'glb', fidelity: 'mesh', direct: true },
      { format: 'zip', fidelity: 'mesh', direct: true },
    ]);
  });

  it('should leave out a format no offered export writes, directly or as its transcoder source', () => {
    const client = createClient([
      createRoute('csv'),
      createRoute('zip'),
      createRoute('glb'),
      createRoute('stl', {
        sourceFormat: 'glb',
        transcoderId: 'stl-transcoder',
      }),
      createRoute('3mf', {
        sourceFormat: 'step',
        transcoderId: '3mf-transcoder',
      }),
    ]);
    const offers = [
      {
        id: 'bom',
        title: 'Bill of materials',
        extension: 'csv',
        mimeType: 'text/csv',
      },
      {
        id: 'board',
        title: '3D board',
        extension: 'glb',
        mimeType: 'model/gltf-binary',
      },
    ];

    expect(deriveAvailableFormats(client, 'replicad', offers)).toEqual([
      { format: 'csv', fidelity: 'mesh', direct: true },
      { format: 'glb', fidelity: 'mesh', direct: true },
      { format: 'stl', fidelity: 'mesh', direct: false },
    ]);
    // Before an evaluation offers its exports, every route is listed.
    expect(deriveAvailableFormats(client, 'replicad').map((entry) => entry.format)).toEqual([
      '3mf',
      'csv',
      'glb',
      'stl',
      'zip',
    ]);
  });

  it('should reach a declared format through a transcoder when the evaluation writes only its source', () => {
    // The kernel declares STL natively, and the best route is that direct one, but this build wrote only a GLB.
    const client = createClient([
      createRoute('glb'),
      createRoute('stl', { exportOptions: { schema: { properties: { binary: { type: 'boolean' } } }, defaults: {} } }),
      createRoute('stl', { sourceFormat: 'glb', transcoderId: 'stl-transcoder' }),
    ]);
    const offers = [{ id: 'model', title: 'Model', extension: 'glb', mimeType: 'model/gltf-binary' }];

    expect(deriveAvailableFormats(client, 'replicad', offers)).toEqual([
      { format: 'glb', fidelity: 'mesh', direct: true },
      { format: 'stl', fidelity: 'mesh', direct: false },
    ]);
    const best = bestRouteForActiveKernel(client, 'stl', 'replicad');
    expect(routeForEvaluation(client, best, offers)).toMatchObject({
      transcoderId: 'stl-transcoder',
      exportOptions: { schema: {} },
    });
    expect(routeForEvaluation(client, best, undefined)?.transcoderId).toBeUndefined();
    // A format no offered export reaches, directly or through a transcoder, is still left out.
    const step = [{ id: 'part', title: 'Part', extension: 'step', mimeType: 'model/step' }];
    expect(deriveAvailableFormats(client, 'replicad', step)).toEqual([]);
    expect(routeForEvaluation(client, best, step)).toBeUndefined();
  });

  it('should give every entry a distinct target when an export ID is another export’s extension or a transcoded one', () => {
    const client = createClient([
      createRoute('csv'),
      createRoute('json'),
      createRoute('glb'),
      createRoute('stl', {
        sourceFormat: 'glb',
        transcoderId: 'stl-transcoder',
      }),
    ]);
    const offers = [
      { id: 'json', title: 'Table', extension: 'csv', mimeType: 'text/csv' },
      {
        id: 'circuit',
        title: 'Circuit JSON',
        extension: 'json',
        mimeType: 'application/json',
      },
      {
        id: 'stl',
        title: 'Board',
        extension: 'glb',
        mimeType: 'model/gltf-binary',
      },
    ];

    const formats = deriveAvailableFormats(client, 'replicad', offers);

    expect(formats).toEqual([
      { format: 'csv', fidelity: 'mesh', direct: true },
      { format: 'glb', fidelity: 'mesh', direct: true },
      {
        format: 'json',
        fidelity: 'mesh',
        direct: true,
        exportId: 'circuit',
        title: 'Circuit JSON',
      },
    ]);
    expect(new Set(formats.map((entry) => exportTargetOf(entry))).size).toBe(formats.length);
  });
});

describe('exportTargetLabel', () => {
  it('should name an export by its title and extension, and an extension alone in capitals', () => {
    expect(exportTargetLabel({ format: 'csv', exportId: 'bom', title: 'Bill of materials' })).toBe(
      'Bill of materials (.csv)',
    );
    expect(exportTargetLabel({ format: 'csv' })).toBe('CSV');
    expect(exportTargetOf({ format: 'csv', exportId: 'pnp' })).toBe('pnp');
    expect(exportTargetOf({ format: 'csv' })).toBe('csv');
  });
});
