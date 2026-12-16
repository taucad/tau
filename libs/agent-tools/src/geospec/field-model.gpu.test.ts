// @vitest-environment node
/**
 * A WGSL field through the consumers that read its mesh: GeoSpec measures the `glb` export through
 * `tauClientExporter`, and the slicer turns the same export into a Bambu `.gcode.3mf`. The fixture is a sharp
 * 60 x 40 x 6 mm plate with a 10 mm through hole, so its volume, area and centre of mass are exact.
 *
 * The field meshes on a real WebGPU device: Dawn in Node through the `webgpu` package, installed as
 * `navigator.gpu` the way a browser worker has it. CI selects lavapipe (Mesa's Vulkan CPU driver) with
 * `VK_ICD_FILENAMES`; a host with no adapter fails here rather than skipping.
 */
import { createRequire } from 'node:module';

import { createRuntimeClient } from '@taucad/runtime/client';
import type { RuntimeClient } from '@taucad/runtime/client';
import { fromMemoryFs } from '@taucad/runtime/filesystem';
import { inProcessTransport } from '@taucad/runtime/transport/in-process';
import { defineRuntime } from '@taucad/runtime/worker';
import type { RuntimeDefinition } from '@taucad/runtime';
import { slicer } from '@taucad/slicer';
import { readBambuContainer } from '@taucad/slicer/container';
import { wgsl } from '@taucad/wgsl';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { tauClientExporter } from '#geospec/tau-client-exporter.js';
import { runTauGeoSpecTests } from '#geospec/tau-geospec-harness.js';

const dawn = createRequire(import.meta.url)('webgpu') as {
  create: (flags: string[]) => unknown;
};
// Held for the whole file: Dawn aborts the process when V8 collects its instance during a later call.
const gpu = dawn.create([]);
const installGpu = (value: unknown): void => {
  Object.defineProperty(globalThis.navigator, 'gpu', {
    value,
    configurable: true,
    writable: true,
  });
};

beforeAll(() => {
  installGpu(gpu);
});

afterAll(() => {
  installGpu(undefined);
});

const width = 60;
const depth = 40;
const thickness = 6;
const holeRadius = 5;
const holeArea = Math.PI * holeRadius ** 2;
const volume = width * depth * thickness - holeArea * thickness;
const area =
  2 * (width * depth + width * thickness + depth * thickness) - 2 * holeArea + 2 * Math.PI * holeRadius * thickness;

/** The plate on the XY plane from z = 0 to its thickness, coloured green: an exact box minus a cylinder. */
const plate = `
import tau::material::{Material, pbr};

const bounds_min = vec3f(-32.0, -22.0, -1.0);
const bounds_max = vec3f(32.0, 22.0, 7.0);

fn field(p: vec3f) -> f32 {
  let q = abs(p - vec3f(0.0, 0.0, ${(thickness / 2).toFixed(1)})) - vec3f(${(width / 2).toFixed(1)}, ${(depth / 2).toFixed(1)}, ${(thickness / 2).toFixed(1)});
  let slab = length(max(q, vec3f(0.0))) + min(max(q.x, max(q.y, q.z)), 0.0);
  return max(slab, ${holeRadius.toFixed(1)} - length(p.xy));
}

fn material(p: vec3f) -> Material {
  return pbr(vec3f(0.0, 1.0, 0.0), 0.5, 0.0);
}
`;

const clients: RuntimeClient[] = [];

afterEach(async () => {
  await Promise.all(clients.splice(0).map(async (client) => client.shutdown()));
});

// Widened, as a host holds a client over every kernel and as the exporter accepts it.
const runtime: RuntimeDefinition = defineRuntime({
  plugins: [wgsl(), slicer()],
});

const createClient = (): RuntimeClient => {
  const client = createRuntimeClient({
    transport: inProcessTransport({
      runtime,
      fileSystem: fromMemoryFs({ 'plate.wgsl': plate }),
      compute: { mode: 'off' },
    }),
  });
  clients.push(client);
  return client;
};

/** A VM filesystem holding one GeoSpec file. */
const specFiles = (path: string, content: string) => ({
  exists: async (file: string) => file === path,
  readFile: (async (file: string, encoding?: 'utf8') => {
    if (file !== path) {
      throw new Error(`ENOENT: ${file}`);
    }
    return encoding === 'utf8' ? content : new TextEncoder().encode(content);
  }) as {
    (file: string): Promise<Uint8Array<ArrayBuffer>>;
    (file: string, encoding: 'utf8'): Promise<string>;
  },
  writeFile: async () => undefined,
  ensureDir: async () => undefined,
});

// Meshing at 256 cells on a software adapter, with the first shader compile, takes seconds on a CI runner.
describe('a WGSL field through GeoSpec and the slicer', { timeout: 120_000 }, () => {
  it('should measure the meshed plate within 0.1% of its exact volume, area and centre of mass', async () => {
    const exporter = await tauClientExporter({
      client: createClient(),
      extensions: ['wgsl'],
    });
    const spec = [
      "import { expectGeo, it } from 'geospec';",
      "import { loadModel } from 'geospec/model';",
      "it('plate', async () => {",
      "  const model = await loadModel({ file: 'plate.wgsl' });",
      `  expectGeo(model).toHaveVolume({ value: ${String(volume)}, relativeTolerance: 1e-3 });`,
      `  expectGeo(model).toHaveSurfaceArea({ value: ${String(area)}, relativeTolerance: 1e-3 });`,
      `  expectGeo(model).toHaveMass({ value: ${String(volume * 1.24e-3)}, density: 1.24e-3, relativeTolerance: 1e-3 });`,
      `  expectGeo(model).toHaveCenterOfMass({ point: [0, 0, ${String(thickness / 2)}], tolerance: 0.01 });`,
      `  expectGeo(model).toHaveBoundingBox({ min: [${String(-width / 2)}, ${String(-depth / 2)}, 0], max: [${String(width / 2)}, ${String(depth / 2)}, ${String(thickness)}], tolerance: 0.05 });`,
      '  expectGeo(model).toBeWatertight();',
      '});',
    ].join('\n');
    const result = await runTauGeoSpecTests({
      filesystem: specFiles('plate.geospec.ts', spec),
      entryPaths: ['plate.geospec.ts'],
      renderer: async ({ file, format }) => {
        const artifact = await exporter.export({
          file,
          format: format === 'step' ? 'step' : 'glb',
        });
        return {
          source: artifact.bytes,
          format: artifact.format,
          name: file,
          ...(artifact.sourceUnit === undefined ? {} : { sourceUnit: artifact.sourceUnit }),
        };
      },
    });
    expect(result.failures).toEqual([]);
    expect(result).toMatchObject({ passed: 1, total: 1 });
  });

  it('should slice the plate into a Bambu container of 30 layers in its own colour', async () => {
    const document = createClient().open({
      source: { path: 'plate.wgsl' },
      watch: false,
    });
    try {
      const result = await document.export('gcode.3mf', {
        options: { engine: 'reference', preset: 'standard' },
      });
      if (!result.success) {
        throw new Error(result.issues.map(({ code, message }) => `${code}: ${message}`).join('\n'));
      }
      expect(result.issues).toEqual([]);
      const container = readBambuContainer(result.files[0].bytes);
      const gcode = new TextDecoder().decode(container.gcode);
      // 6 mm at the standard preset's 0.2 mm layers.
      expect(gcode).toContain(`; tau:layer-count ${String(thickness / 0.2)}`);
      expect(gcode.match(/^;LAYER_CHANGE$/gmu)).toHaveLength(thickness / 0.2);
      // The module's material wins: green, not the GLB's white base colour.
      expect(container.filamentColors).toEqual(['#00FF00']);
    } finally {
      document.close();
    }
  });
});
