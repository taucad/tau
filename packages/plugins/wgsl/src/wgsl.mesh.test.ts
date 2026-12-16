// @vitest-environment node
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

import { assimp } from '@taucad/assimp';
import { createTestRuntimeClient } from '@taucad/runtime-testing';
import { asKnownArtifact } from '@taucad/runtime/types';
import { defineRuntime } from '@taucad/runtime/worker';
import { unzipSync } from 'fflate';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { wgsl } from '#index.js';

// These rows mesh a field on a real WebGPU device: Dawn in Node through the `webgpu` package, installed as
// `navigator.gpu` the way a browser worker has it. CI selects lavapipe (Mesa's Vulkan CPU driver) with
// VK_ICD_FILENAMES; a host with no adapter fails here rather than skipping.
const dawn = createRequire(import.meta.url)('webgpu') as { create: (flags: string[]) => unknown };
// Held for the whole file: Dawn aborts the process when V8 collects its instance during a later call.
const gpu = dawn.create([]);
const installGpu = (value: unknown): void => {
  Object.defineProperty(globalThis.navigator, 'gpu', { value, configurable: true, writable: true });
};

beforeAll(() => {
  installGpu(gpu);
});

afterAll(() => {
  installGpu(undefined);
});

const bracket = readFileSync(new URL('fixtures/bracket.wgsl', import.meta.url), 'utf8');
/** The bracket without its material entry: Tau's default grey applies. */
const plainBracket = bracket.slice(0, bracket.indexOf('fn material('));

const runtime = defineRuntime({ plugins: [wgsl(), assimp({ preset: 'export' })] });
const clients = new Set<ReturnType<typeof createTestRuntimeClient<typeof runtime>>>();

afterEach(async () => {
  await Promise.all([...clients].map(async (client) => client.shutdown()));
  clients.clear();
});

const open = (source: string, parameters: Record<string, unknown> = {}) => {
  const client = createTestRuntimeClient({ runtime, files: { 'model.wgsl': source } });
  clients.add(client);
  return client.open({ source: { path: 'model.wgsl' }, parameters, watch: false });
};

type Gltf = {
  accessors: Array<{ bufferView: number; count: number; componentType: number; type: string }>;
  bufferViews: Array<{ byteOffset?: number; byteLength: number }>;
  meshes: Array<{ primitives: Array<{ attributes: Record<string, number>; indices: number; material?: number }> }>;
  materials: Array<{ pbrMetallicRoughness: { baseColorFactor?: number[]; roughnessFactor?: number } }>;
  nodes: Array<{ extras?: Record<string, unknown> }>;
};

/** The JSON and binary chunks of a GLB. */
const readGlb = (bytes: Uint8Array<ArrayBuffer>): { json: Gltf; bin: Uint8Array<ArrayBuffer> } => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  expect(view.getUint32(0, true)).toBe(0x46_54_6c_67);
  const jsonLength = view.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength))) as Gltf;
  const binStart = 20 + jsonLength + 8;
  return { json, bin: bytes.subarray(binStart, binStart + view.getUint32(20 + jsonLength, true)) };
};

const accessorData = ({ json, bin }: ReturnType<typeof readGlb>, index: number): Float32Array | Uint32Array => {
  const accessor = json.accessors[index]!;
  const bufferView = json.bufferViews[accessor.bufferView]!;
  const slice = bin.slice(bufferView.byteOffset ?? 0, (bufferView.byteOffset ?? 0) + bufferView.byteLength);
  return accessor.componentType === 5126 ? new Float32Array(slice.buffer) : new Uint32Array(slice.buffer);
};

/** Edges used by other than exactly two triangles, and edges used twice in one direction. */
const manifoldDefects = (indices: Uint32Array): { open: number; misoriented: number } => {
  const directed = new Map<string, number>();
  for (let triangle = 0; triangle < indices.length; triangle += 3) {
    for (let corner = 0; corner < 3; corner++) {
      const key = `${String(indices[triangle + corner])},${String(indices[triangle + ((corner + 1) % 3)])}`;
      directed.set(key, (directed.get(key) ?? 0) + 1);
    }
  }
  let open = 0;
  let misoriented = 0;
  for (const [key, count] of directed) {
    const [from, to] = key.split(',');
    if (count > 1) {
      misoriented++;
    }
    if (!directed.has(`${to!},${from!}`)) {
      open++;
    }
  }
  return { open, misoriented };
};

const srgbToLinear = (c: number): number => (c <= 4.045e-2 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
/** The bracket's anodised plate colour, linear. */
const anodised = [0.16, 0.36, 0.78].map((channel) => srgbToLinear(channel));

/** Positions in one welded index space: vertices split at creases share a position, so key them by it. */
const weldedIndices = (positions: Float32Array, indices: Uint32Array): Uint32Array => {
  const ids = new Map<string, number>();
  const remap = new Uint32Array(positions.length / 3);
  for (let vertex = 0; vertex < remap.length; vertex++) {
    const key = [...positions.subarray(vertex * 3, vertex * 3 + 3)].join(',');
    if (!ids.has(key)) {
      ids.set(key, ids.size);
    }
    remap[vertex] = ids.get(key)!;
  }
  return indices.map((index) => remap[index]!);
};

const exportFile = async (document: ReturnType<typeof open>, format: 'glb' | 'gltf' | 'stl' | '3mf') => {
  const result = await document.export(format);
  if (!result.success) {
    throw new Error(result.issues.map(({ code, message }) => `${code}: ${message}`).join('\n'));
  }
  expect(result.files).toHaveLength(1);
  return result.files[0];
};

// Meshing at 256 cells on a software adapter, with the first shader compile, takes seconds on a CI runner.
describe('wgslKernel meshed outputs', { timeout: 60_000 }, () => {
  it('should offer the field first and the meshed model second', async () => {
    const outcome = await open(bracket).evaluation();
    expect(outcome.superseded).toBe(false);
    if (outcome.superseded || !outcome.evaluation.success) {
      throw new Error('Expected an evaluation');
    }
    expect(outcome.evaluation.views.map(({ id, mimeType }) => [id, mimeType])).toEqual([
      ['field', 'model/vnd.tau.field+json'],
      ['model', 'model/gltf-binary'],
    ]);
  });

  it('should draw the model view as a closed, coloured GLB at 128 cells', async () => {
    const outcome = await open(bracket).view('model').rendering();
    if (outcome.superseded || !outcome.rendering.success) {
      throw new Error(outcome.superseded ? 'superseded' : outcome.rendering.issues.map((i) => i.message).join('\n'));
    }
    const artifact = asKnownArtifact(outcome.rendering.artifact);
    expect(artifact?.mimeType).toBe('model/gltf-binary');
    const glb = readGlb(artifact!.content as Uint8Array<ArrayBuffer>);
    expect(glb.json.nodes[0]!.extras).toEqual({
      tauFieldMesh: expect.objectContaining({ cells: 128, time: 0, api: 'webgpu' }) as unknown,
    });
    const [primitive] = glb.json.meshes[0]!.primitives;
    expect(Object.keys(primitive!.attributes).toSorted()).toEqual([
      'COLOR_0',
      'NORMAL',
      'POSITION',
      '_TAU_ROUGHNESS_METALLIC',
    ]);
  });

  it('should export the bracket as GLB with COLOR_0 from its material, closed and 2-manifold', async () => {
    const file = await exportFile(open(bracket, { blend: 0 }), 'glb');
    expect(file.name).toBe('model.glb');
    const glb = readGlb(file.bytes);
    expect(glb.json.nodes[0]!.extras).toEqual({
      tauFieldMesh: expect.objectContaining({ cells: 256 }) as unknown,
    });
    const [primitive] = glb.json.meshes[0]!.primitives;
    const positions = accessorData(glb, primitive!.attributes['POSITION']!) as Float32Array;
    const colours = accessorData(glb, primitive!.attributes['COLOR_0']!) as Float32Array;
    const indices = accessorData(glb, primitive!.indices) as Uint32Array;
    expect(colours).toHaveLength(positions.length);
    expect(manifoldDefects(weldedIndices(positions, indices))).toEqual({ open: 0, misoriented: 0 });
    // The plate's top face (z = 8 mm, glTF y = 0.008 m) away from the boss is anodised blue.
    const plateTop = [...Array.from({ length: positions.length / 3 }).keys()].filter(
      (vertex) => Math.abs(positions[vertex * 3 + 1]! - 0.008) < 1e-5 && Math.abs(positions[vertex * 3]!) > 0.02,
    );
    expect(plateTop.length).toBeGreaterThan(10);
    for (const vertex of plateTop) {
      expect([...colours.subarray(vertex * 3, vertex * 3 + 3)]).toEqual(
        anodised.map((channel) => expect.closeTo(channel, 4) as unknown),
      );
    }
    // The material is white under COLOR_0; the factors are the per-vertex means.
    expect(glb.json.materials[0]!.pbrMetallicRoughness.baseColorFactor).toEqual([1, 1, 1, 1]);
  });

  it('should colour a field with no material entry in Tau default grey', async () => {
    const plain = await exportFile(open(plainBracket), 'glb');
    const glb = readGlb(plain.bytes);
    const [primitive] = glb.json.meshes[0]!.primitives;
    const colours = accessorData(glb, primitive!.attributes['COLOR_0']!) as Float32Array;
    expect(new Set(colours)).toEqual(new Set([Math.fround(0.8)]));
  });

  it('should export glTF JSON with the colour embedded', async () => {
    const file = await exportFile(open(bracket), 'gltf');
    const json = JSON.parse(new TextDecoder().decode(file.bytes)) as Gltf;
    expect(json.meshes[0]!.primitives[0]!.attributes).toHaveProperty('COLOR_0');
  });

  it('should export STL with as many triangles as the GLB', async () => {
    const document = open(bracket);
    const exported = await exportFile(document, 'glb');
    const glb = readGlb(exported.bytes);
    const triangles = glb.json.accessors[glb.json.meshes[0]!.primitives[0]!.indices]!.count / 3;
    const stl = await exportFile(document, 'stl');
    expect(stl.name.endsWith('.stl')).toBe(true);
    const view = new DataView(stl.bytes.buffer, stl.bytes.byteOffset, stl.bytes.byteLength);
    expect(view.getUint32(80, true)).toBe(triangles);
    expect(stl.bytes.byteLength).toBe(84 + 50 * triangles);
  });

  it('should export 3MF with a colorgroup that every triangle references', async () => {
    const file = await exportFile(open(bracket), '3mf');
    const model = new TextDecoder().decode(unzipSync(file.bytes)['3D/3dmodel.model']);
    const [group] = [...model.matchAll(/<m:colorgroup id="(\d+)">([\s\S]*?)<\/m:colorgroup>/gu)];
    expect(group).toBeDefined();
    const blue = anodised.map((channel) =>
      Math.round(255 * (channel <= 0.0031308 ? 12.92 * channel : 1.055 * channel ** (1 / 2.4) - 0.055)),
    );
    const palette = [...group![2]!.matchAll(/color="#([0-9A-F]{6})"/gu)].map(([, hex]) =>
      [0, 2, 4].map((start) => Number.parseInt(hex!.slice(start, start + 2), 16)),
    );
    // The plate is anodised blue; libassimp truncates colour bytes, one 8-bit step at most.
    expect(palette.some((colour) => colour.every((byte, channel) => Math.abs(byte - blue[channel]!) <= 1))).toBe(true);
    const triangles = [...model.matchAll(/<triangle\b[^>]*>/gu)].map(([tag]) => tag);
    expect(triangles.length).toBeGreaterThan(1000);
    expect(triangles.every((tag) => tag.includes(`pid="${group![1]!}"`))).toBe(true);
  });

  it('should refuse the model view and exports with GPU_UNAVAILABLE where the host has no WebGPU', async () => {
    installGpu(undefined);
    try {
      const document = open(bracket);
      const result = await document.export('glb');
      expect(result.success).toBe(false);
      expect(result.issues).toEqual([
        expect.objectContaining({
          code: 'GPU_UNAVAILABLE',
          message: expect.stringContaining('A field is meshed on the GPU') as unknown,
        }),
      ]);
      const outcome = await document.view('model').rendering();
      if (outcome.superseded) {
        throw new Error('superseded');
      }
      expect(outcome.rendering.success).toBe(false);
      expect(outcome.rendering.issues.map(({ code }) => code)).toEqual(['GPU_UNAVAILABLE']);
      // The field itself needs no GPU in the kernel.
      const field = await document.view('field').rendering();
      expect(!field.superseded && field.rendering.success).toBe(true);
    } finally {
      installGpu(gpu);
    }
  });

  it('should refuse a mesh over the triangle ceiling with RESOURCE_LIMIT', async () => {
    // A gyroid with a 2 mm period in a 100 mm box: a surface through nearly every one of 256^3 cells.
    const dense = `
const bounds_min = vec3f(-50.0, -50.0, -50.0);
const bounds_max = vec3f(50.0, 50.0, 50.0);
fn field(p: vec3f) -> f32 {
  let q = p * 3.14159;
  return dot(sin(q), cos(q.yzx)) * 0.2;
}
`;
    const result = await open(dense).export('glb');
    expect(result.success).toBe(false);
    expect(result.issues).toEqual([
      expect.objectContaining({
        code: 'RESOURCE_LIMIT',
        message: expect.stringContaining('/triangles') as unknown,
      }),
    ]);
  });
});
