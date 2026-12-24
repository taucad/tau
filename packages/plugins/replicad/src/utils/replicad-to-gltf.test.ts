import { createHash } from 'node:crypto';
import { describe, it, expect, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type * as RuntimeKernelModule from '@taucad/runtime/kernel';
import { NodeIO } from '@gltf-transform/core';
import { KHRMaterialsUnlit } from '@gltf-transform/extensions';
import { tauCadTopologyExtension } from '@taucad/runtime/types';
import type { KernelIssue } from '@taucad/runtime/types';
import { convertReplicadGeometriesToGltf, createReplicadPackFacts } from '#utils/replicad-to-gltf.js';
import type { GeometryReplicad } from '#replicad.types.js';
import type { RuntimeLogger } from '@taucad/runtime/kernel';

// The cooperative abort poll: the stand-in throws once `abortAfter` polls have passed (unbounded by default).
const { abort } = vi.hoisted(() => ({ abort: { polls: 0, abortAfter: Number.POSITIVE_INFINITY } }));

vi.mock('@taucad/runtime/kernel', async (importOriginal) => ({
  ...(await importOriginal<typeof RuntimeKernelModule>()),
  checkAbort(): void {
    abort.polls += 1;
    if (abort.polls > abort.abortAfter) {
      throw new Error('Render aborted by a superseding document operation');
    }
  },
}));

// =============================================================================
// Fixtures
// =============================================================================

function createSimpleGeometry(overrides: Partial<GeometryReplicad> = {}): GeometryReplicad {
  return {
    format: 'replicad',
    name: 'TestShape',
    faces: {
      vertices: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      triangles: new Uint32Array([0, 1, 2]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      faceGroups: [],
    },
    edges: { lines: new Float32Array([]), edgeGroups: [] },
    ...overrides,
  };
}

function alignTo4(value: number): number {
  const remainder = value % 4;
  return remainder === 0 ? value : value + (4 - remainder);
}

function readGlbJsonAndBin(glb: Uint8Array<ArrayBuffer>) {
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  const jsonChunkLength = view.getUint32(12, true);
  const jsonStart = 20;
  const jsonEnd = jsonStart + jsonChunkLength;
  const binHeaderStart = jsonStart + alignTo4(jsonChunkLength);
  const binChunkLength = view.getUint32(binHeaderStart, true);
  const binStart = binHeaderStart + 8;
  const json = JSON.parse(new TextDecoder().decode(glb.slice(jsonStart, jsonEnd)).trim()) as {
    nodes: Array<{ extras?: Record<string, unknown> }>;
    meshes: Array<{ primitives: Array<{ extras?: Record<string, unknown> }> }>;
    bufferViews: Array<{ byteOffset: number; byteLength: number }>;
    extensions?: Record<string, { topologyBufferView?: number }>;
    extensionsUsed?: string[];
    extensionsRequired?: string[];
  };
  return {
    json,
    bin: glb.slice(binStart, binStart + binChunkLength),
  };
}

type TopologyPayload = {
  schemaVersion: number;
  components: Array<{
    id: string;
    name: string;
    selector: string;
    nodeIndex: number;
    faceGroups?: Array<{ faceId: number }>;
    edgeGroups?: Array<{ edgeId: number }>;
    sourceRefs?: { kernelId: string; faceGroupUnit: string; edgeGroupUnit: string };
    capabilities?: { hasPreciseTopology: boolean };
  }>;
  mechanism?: {
    units: { length: string; angle: string };
    links: Record<string, { components: string[] }>;
    joints: Record<string, { origin: number[]; axis?: number[] }>;
  };
};

function readTopologyPayload(glb: Uint8Array<ArrayBuffer>) {
  const { json, bin } = readGlbJsonAndBin(glb);
  const extension = json.extensions?.[tauCadTopologyExtension];
  if (extension?.topologyBufferView === undefined) {
    throw new Error('Missing Tau topology extension.');
  }

  const bufferView = json.bufferViews[extension.topologyBufferView]!;
  const payloadBytes = bin.slice(bufferView.byteOffset, bufferView.byteOffset + bufferView.byteLength);
  return {
    json,
    payload: JSON.parse(new TextDecoder().decode(payloadBytes)) as TopologyPayload,
  };
}

// =============================================================================
// Tests
// =============================================================================

describe('convertReplicadGeometriesToGltf', () => {
  it('should assign stable per-component occurrence topology identifiers', () => {
    const first = createSimpleGeometry({
      faces: {
        triangles: new Uint32Array([0, 1, 2, 0, 2, 3]),
        vertices: new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
        faceGroups: [
          { start: 0, count: 3, faceId: 123_456 },
          { start: 3, count: 3, faceId: 654_321 },
        ],
      },
      edges: {
        lines: new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1, 0]),
        edgeGroups: [
          { start: 0, count: 2, edgeId: 111_111 },
          { start: 2, count: 2, edgeId: 222_222 },
        ],
      },
    });
    const second = createSimpleGeometry({
      ...first,
      faces: {
        ...first.faces,
        faceGroups: first.faces.faceGroups.map((group) => ({ ...group, faceId: group.faceId + 7 })),
      },
      edges: {
        ...first.edges,
        edgeGroups: first.edges.edgeGroups.map((group) => ({ ...group, edgeId: group.edgeId + 9 })),
      },
    });

    const firstGlb = convertReplicadGeometriesToGltf({ geometries: [first], includeTauTopology: true });
    const secondGlb = convertReplicadGeometriesToGltf({ geometries: [second], includeTauTopology: true });

    expect(secondGlb).toEqual(firstGlb);
    const component = readTopologyPayload(firstGlb).payload.components[0]!;
    expect(component.faceGroups?.map(({ faceId }) => faceId)).toEqual([0, 1]);
    expect(component.edgeGroups).toEqual([
      { start: 0, count: 6, edgeId: 0 },
      { start: 6, count: 6, edgeId: 1 },
    ]);
  });

  it('should convert empty geometries array to valid GLB', async () => {
    const result = convertReplicadGeometriesToGltf({ geometries: [], format: 'glb' });

    expect(result).toBeInstanceOf(Uint8Array);
    const document = await new NodeIO().readBinary(result);
    expect(document.getRoot().listMeshes()).toHaveLength(0);
  });

  it('should produce a mesh with correct triangle count', async () => {
    const geometry = createSimpleGeometry({
      faces: {
        vertices: new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]),
        triangles: new Uint32Array([0, 1, 2, 0, 2, 3]),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
        faceGroups: [],
      },
    });

    const glb = convertReplicadGeometriesToGltf({ geometries: [geometry], format: 'glb' });
    const document = await new NodeIO().readBinary(glb);
    const primitive = document.getRoot().listMeshes()[0]!.listPrimitives()[0]!;

    expect(primitive.getIndices()!.getCount()).toBe(6);
    expect(primitive.getAttribute('POSITION')!.getCount()).toBe(4);
    expect(primitive.getAttribute('NORMAL')!.getCount()).toBe(4);
  });

  it('should omit zero-area triangles and preserve the remaining face group', async () => {
    const geometry = createSimpleGeometry({
      faces: {
        vertices: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 2, 0, 0]),
        triangles: new Uint32Array([0, 1, 3, 0, 1, 2]),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
        faceGroups: [
          { start: 0, count: 3, faceId: 1 },
          { start: 3, count: 3, faceId: 2 },
        ],
      },
    });

    const glb = convertReplicadGeometriesToGltf({ geometries: [geometry], format: 'glb' });
    const document = await new NodeIO().readBinary(glb);
    expect(document.getRoot().listMeshes()[0]!.listPrimitives()[0]!.getIndices()!.getCount()).toBe(3);
    expect(readTopologyPayload(glb).payload.components[0]!.faceGroups).toEqual([{ start: 0, count: 3, faceId: 1 }]);
  });

  it('should set node name from geometry name', async () => {
    const geometry = createSimpleGeometry({ name: 'MyCube' });
    const glb = convertReplicadGeometriesToGltf({ geometries: [geometry], format: 'glb' });
    const document = await new NodeIO().readBinary(glb);

    expect(document.getRoot().listNodes()[0]!.getName()).toBe('MyCube');
  });

  it('should resolve unnamed and legacy generated geometry names to canonical shape names', async () => {
    const first = createSimpleGeometry({ name: '' });
    const second = createSimpleGeometry({ name: 'Shape_1' });
    const glb = convertReplicadGeometriesToGltf({ geometries: [first, second], format: 'glb' });
    const document = await new NodeIO().readBinary(glb);

    expect(
      document
        .getRoot()
        .listNodes()
        .map((node) => node.getName()),
    ).toEqual(['Shape 1', 'Shape 2']);
    expect(
      document
        .getRoot()
        .listMeshes()
        .map((mesh) => mesh.getName()),
    ).toEqual(['Shape 1', 'Shape 2']);

    const { json, bin } = readGlbJsonAndBin(glb);
    const extension = json.extensions?.[tauCadTopologyExtension];
    const bufferView = json.bufferViews[extension!.topologyBufferView!]!;
    const payloadBytes = bin.slice(bufferView.byteOffset, bufferView.byteOffset + bufferView.byteLength);
    const payload = JSON.parse(new TextDecoder().decode(payloadBytes)) as {
      components: Array<{ id: string; name: string }>;
    };

    expect(payload.components).toEqual([
      expect.objectContaining({ id: 'component:node-0', name: 'Shape 1' }),
      expect.objectContaining({ id: 'component:node-1', name: 'Shape 2' }),
    ]);
  });

  it('should apply red color to material baseColorFactor', async () => {
    const geometry = createSimpleGeometry({ color: '#ff0000', opacity: 1 });
    const glb = convertReplicadGeometriesToGltf({ geometries: [geometry], format: 'glb' });
    const document = await new NodeIO().readBinary(glb);
    const material = document.getRoot().listMaterials()[0]!;

    const color = material.getBaseColorFactor();
    expect(color[0]).toBeCloseTo(1, 2);
    expect(color[1]).toBeCloseTo(0, 2);
    expect(color[2]).toBeCloseTo(0, 2);
    expect(color[3]).toBeCloseTo(1, 2);
    expect(material.getAlphaMode()).toBe('OPAQUE');
    expect(material.getName()).toBe('');
  });

  // Discriminating test: pure primaries pass for both correct and incorrect
  // implementations because sRGB endpoints (0 and 1) map to themselves under
  // the gamma curve. Mid-gray exposes the bug — sRGB-as-linear would yield
  // ~0.502, the correct linear value is ~0.216.
  // See docs/policy/color-space-policy.md.
  it('should encode mid-gray #808080 to linear ~0.216 (not sRGB 0.502)', async () => {
    const geometry = createSimpleGeometry({ color: '#808080', opacity: 1 });
    const glb = convertReplicadGeometriesToGltf({ geometries: [geometry], format: 'glb' });
    const document = await new NodeIO().readBinary(glb);
    const material = document.getRoot().listMaterials()[0]!;

    const color = material.getBaseColorFactor();
    expect(color[0]).toBeCloseTo(0.215861, 3);
    expect(color[1]).toBeCloseTo(0.215861, 3);
    expect(color[2]).toBeCloseTo(0.215861, 3);
    expect(color[3]).toBeCloseTo(1, 2);
    expect(material.getName()).toBe('');
  });

  it('should set BLEND alphaMode for semi-transparent geometry', async () => {
    const geometry = createSimpleGeometry({ color: '#ff0000', opacity: 0.5 });
    const glb = convertReplicadGeometriesToGltf({ geometries: [geometry], format: 'glb' });
    const document = await new NodeIO().readBinary(glb);
    const material = document.getRoot().listMaterials()[0]!;

    expect(material.getAlphaMode()).toBe('BLEND');
    expect(material.getBaseColorFactor()[3]).toBeCloseTo(0.5);
    expect(material.getName()).toBe('');
  });

  it('should produce separate nodes for multiple geometries', async () => {
    const red = createSimpleGeometry({ name: 'Red', color: '#ff0000' });
    const blue = createSimpleGeometry({ name: 'Blue', color: '#0000ff' });

    const glb = convertReplicadGeometriesToGltf({ geometries: [red, blue], format: 'glb' });
    const document = await new NodeIO().readBinary(glb);

    expect(document.getRoot().listNodes()).toHaveLength(2);
    expect(document.getRoot().listMaterials()).toHaveLength(2);
    expect(document.getRoot().listNodes()[0]!.getName()).toBe('Red');
    expect(document.getRoot().listNodes()[1]!.getName()).toBe('Blue');
  });

  it('should emit semantic Tau component ids for named geometries', () => {
    const carrier = createSimpleGeometry({ name: 'Carrier' });
    const cover = createSimpleGeometry({ name: 'Cover' });

    const glb = convertReplicadGeometriesToGltf({ geometries: [carrier, cover], format: 'glb' });
    const { json, payload } = readTopologyPayload(glb);

    expect(
      payload.components.map(({ id, name, selector }) => ({
        id,
        name,
        selector,
      })),
    ).toEqual([
      { id: 'component:carrier', name: 'Carrier', selector: 'node/0' },
      { id: 'component:cover', name: 'Cover', selector: 'node/1' },
    ]);
    expect(json.nodes.map((node) => node.extras?.['tauComponentId'])).toEqual(['component:carrier', 'component:cover']);
    expect(json.meshes.map((mesh) => mesh.primitives[0]!.extras?.['tauComponentId'])).toEqual([
      'component:carrier',
      'component:cover',
    ]);
    expect(json.meshes.map((mesh) => mesh.primitives[0]!.extras?.['tauComponentSelector'])).toEqual([
      'node/0/surface',
      'node/1/surface',
    ]);
  });

  it('should keep named component ids stable when a geometry is inserted earlier', () => {
    const first = readTopologyPayload(
      convertReplicadGeometriesToGltf({
        geometries: [createSimpleGeometry({ name: 'Carrier' }), createSimpleGeometry({ name: 'Cover' })],
        format: 'glb',
      }),
    ).payload;
    const second = readTopologyPayload(
      convertReplicadGeometriesToGltf({
        geometries: [
          createSimpleGeometry({ name: 'Planet Gear 4' }),
          createSimpleGeometry({ name: 'Carrier' }),
          createSimpleGeometry({ name: 'Cover' }),
        ],
        format: 'glb',
      }),
    ).payload;

    expect(first.components.map(({ name, id }) => [name, id])).toEqual([
      ['Carrier', 'component:carrier'],
      ['Cover', 'component:cover'],
    ]);
    expect(second.components.map(({ name, id }) => [name, id])).toEqual([
      ['Planet Gear 4', 'component:planet-gear-4'],
      ['Carrier', 'component:carrier'],
      ['Cover', 'component:cover'],
    ]);
  });

  it('should de-duplicate semantic component ids when geometry names repeat', () => {
    const glb = convertReplicadGeometriesToGltf({
      geometries: [createSimpleGeometry({ name: 'Cover' }), createSimpleGeometry({ name: 'Cover' })],
      format: 'glb',
    });
    const { payload } = readTopologyPayload(glb);

    expect(
      payload.components.map(({ id, name, selector }) => ({
        id,
        name,
        selector,
      })),
    ).toEqual([
      { id: 'component:cover', name: 'Cover', selector: 'node/0' },
      { id: 'component:cover-2', name: 'Cover 2', selector: 'node/1' },
    ]);
  });

  it('should include edge line primitives when edges are provided', async () => {
    const geometry = createSimpleGeometry({
      edges: {
        lines: new Float32Array([0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 1, 0]),
        edgeGroups: [
          { start: 0, count: 2, edgeId: 1 },
          { start: 2, count: 2, edgeId: 2 },
        ],
      },
    });

    const glb = convertReplicadGeometriesToGltf({ geometries: [geometry], format: 'glb' });
    const document = await new NodeIO().registerExtensions([KHRMaterialsUnlit]).readBinary(glb);
    const primitives = document.getRoot().listMeshes()[0]!.listPrimitives();
    const materialNames = document
      .getRoot()
      .listMaterials()
      .map((material) => material.getName());

    expect(primitives).toHaveLength(2);
    expect(primitives[0]!.getMode()).toBe(4);
    expect(primitives[1]!.getMode()).toBe(1);
    expect(materialNames).toEqual(['', '']);

    const lineMaterial = primitives[1]!.getMaterial()!;
    expect(lineMaterial.getBaseColorFactor()).toEqual([0, 0, 0, 1]);
    expect(lineMaterial.getMetallicFactor()).toBe(0);
    expect(lineMaterial.getRoughnessFactor()).toBe(1);
    expect(lineMaterial.getDoubleSided()).toBe(true);
    expect(lineMaterial.getAlphaMode()).toBe('OPAQUE');
    expect(lineMaterial.getExtension('KHR_materials_unlit')).not.toBeNull();

    const { json } = readGlbJsonAndBin(glb);
    expect(json.extensionsUsed).toEqual([tauCadTopologyExtension, 'KHR_materials_unlit']);
    expect(json.extensionsRequired).toBeUndefined();
  });

  it('should annotate nodes and primitives with stable Tau component metadata', () => {
    const geometry = createSimpleGeometry({
      name: 'planet gear',
      faces: {
        vertices: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
        triangles: new Uint32Array([0, 1, 2]),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
        faceGroups: [{ start: 0, count: 3, faceId: 7 }],
      },
      edges: {
        lines: new Float32Array([0, 0, 0, 1, 0, 0]),
        edgeGroups: [{ start: 0, count: 2, edgeId: 11 }],
      },
    });

    const glb = convertReplicadGeometriesToGltf({ geometries: [geometry], format: 'glb' });
    const { json } = readGlbJsonAndBin(glb);

    expect(json.nodes[0]!.extras).toEqual({
      tauComponentId: 'component:planet-gear',
      tauComponentKind: 'part',
      tauComponentSelector: 'node/0',
    });
    expect(json.meshes[0]!.primitives[0]!.extras).toMatchObject({
      tauComponentId: 'component:planet-gear',
      tauComponentKind: 'body',
      tauComponentSelector: 'node/0/surface',
      faceGroups: [{ start: 0, count: 3, faceId: 0 }],
      tauFaceGroupUnit: 'indices-v1',
    });
    expect(json.meshes[0]!.primitives[1]!.extras).toMatchObject({
      tauComponentId: 'component:planet-gear',
      tauComponentKind: 'line',
      tauComponentSelector: 'node/0/edges',
      edgeGroups: [{ start: 0, count: 6, edgeId: 0 }],
      tauEdgeGroupUnit: 'xyz-scalars-v1',
    });
  });

  it('should write Tau topology extension payload with face and edge groups', () => {
    const geometry = createSimpleGeometry({
      name: 'Housing',
      faces: {
        vertices: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
        triangles: new Uint32Array([0, 1, 2]),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
        faceGroups: [{ start: 0, count: 3, faceId: 123 }],
      },
      edges: {
        lines: new Float32Array([0, 0, 0, 1, 0, 0]),
        edgeGroups: [{ start: 0, count: 2, edgeId: 456 }],
      },
    });

    const glb = convertReplicadGeometriesToGltf({ geometries: [geometry], format: 'glb' });
    const { json, payload } = readTopologyPayload(glb);
    const extension = json.extensions?.[tauCadTopologyExtension];
    expect(json.extensionsUsed).toEqual([tauCadTopologyExtension, 'KHR_materials_unlit']);
    expect(json.extensionsRequired).toBeUndefined();
    expect(extension?.topologyBufferView).toBeDefined();

    expect(payload.schemaVersion).toBe(1);
    expect(payload.components).toHaveLength(1);
    expect(payload.components[0]).toMatchObject({
      id: 'component:housing',
      name: 'Housing',
      selector: 'node/0',
      nodeIndex: 0,
      faceGroups: [{ faceId: 0 }],
      edgeGroups: [{ edgeId: 0 }],
      sourceRefs: { kernelId: 'replicad', faceGroupUnit: 'indices-v1', edgeGroupUnit: 'xyz-scalars-v1' },
      capabilities: { hasPreciseTopology: true },
    });
  });

  it('should omit Tau interaction metadata when topology is disabled for production exports', () => {
    const geometry = createSimpleGeometry({
      name: 'ExportShape',
      faces: {
        vertices: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
        triangles: new Uint32Array([0, 1, 2]),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
        faceGroups: [{ start: 0, count: 3, faceId: 123 }],
      },
      edges: {
        lines: new Float32Array([0, 0, 0, 1, 0, 0]),
        edgeGroups: [{ start: 0, count: 2, edgeId: 456 }],
      },
    });

    const glb = convertReplicadGeometriesToGltf({
      geometries: [geometry],
      format: 'glb',
      includeTauTopology: false,
    });
    const { json } = readGlbJsonAndBin(glb);

    expect(json.extensionsUsed).toEqual(['KHR_materials_unlit']);
    expect(json.extensionsRequired).toBeUndefined();
    expect(json.extensions?.[tauCadTopologyExtension]).toBeUndefined();
    expect(json.nodes[0]!.extras).toBeUndefined();
    expect(json.meshes[0]!.primitives[0]!.extras).toBeUndefined();
    expect(json.meshes[0]!.primitives[1]!.extras).toBeUndefined();
  });

  it('should produce valid glTF JSON output with base64 buffer', () => {
    const geometry = createSimpleGeometry();
    const gltfBytes = convertReplicadGeometriesToGltf({ geometries: [geometry], format: 'gltf' });

    const json = JSON.parse(new TextDecoder().decode(gltfBytes)) as {
      asset: { version: string; generator: string };
      meshes: unknown[];
      buffers: Array<{ uri: string }>;
    };

    expect(json.asset.version).toBe('2.0');
    expect(json.asset.generator).toMatch(/^@taucad\/geometry-core@\d+\.\d+\.\d+/);
    expect(json.meshes).toHaveLength(1);
    expect(json.buffers[0]!.uri).toMatch(/^data:application\/octet-stream;base64,/);
  });

  it('should transform coordinates from z-up to y-up and mm to meters', async () => {
    const geometry = createSimpleGeometry({
      faces: {
        vertices: new Float32Array([1000, 2000, 3000, 0, 0, 0, 1000, 0, 0]),
        triangles: new Uint32Array([0, 1, 2]),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
        faceGroups: [],
      },
    });

    const glb = convertReplicadGeometriesToGltf({ geometries: [geometry], format: 'glb' });
    const document = await new NodeIO().readBinary(glb);
    const positions = document.getRoot().listMeshes()[0]!.listPrimitives()[0]!.getAttribute('POSITION')!;

    const vertex0 = positions.getElement(0, [0, 0, 0]);
    expect(vertex0[0]).toBeCloseTo(1, 4);
    expect(vertex0[1]).toBeCloseTo(3, 4);
    expect(vertex0[2]).toBeCloseTo(-2, 4);
  });

  it('should export z-up millimeter coordinates when requested', async () => {
    const geometry = createSimpleGeometry({
      faces: {
        vertices: new Float32Array([50, 25, 10, 0, 0, 0, 50, 0, 0]),
        triangles: new Uint32Array([0, 1, 2]),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
        faceGroups: [],
      },
    });

    const glb = convertReplicadGeometriesToGltf({
      geometries: [geometry],
      format: 'glb',
      coordinateSystem: 'z-up',
      unit: { length: 'millimeter' },
    });
    const document = await new NodeIO().readBinary(glb);
    const positions = document.getRoot().listMeshes()[0]!.listPrimitives()[0]!.getAttribute('POSITION')!;

    expect(positions.getElement(0, [0, 0, 0])).toEqual([50, 25, 10]);
  });

  it('should apply default gray color when no color is specified', async () => {
    const geometry = createSimpleGeometry();
    const glb = convertReplicadGeometriesToGltf({ geometries: [geometry], format: 'glb' });
    const document = await new NodeIO().readBinary(glb);
    const material = document.getRoot().listMaterials()[0]!;

    const color = material.getBaseColorFactor();
    expect(color[0]).toBeCloseTo(0.7);
    expect(color[1]).toBeCloseTo(0.7);
    expect(color[2]).toBeCloseTo(0.7);
    expect(color[3]).toBeCloseTo(1);
  });

  it('should use provided metalness/roughness values when set', async () => {
    const geometry = createSimpleGeometry({ metalness: 0.9, roughness: 0.2 });
    const glb = convertReplicadGeometriesToGltf({ geometries: [geometry], format: 'glb' });
    const document = await new NodeIO().readBinary(glb);
    const material = document.getRoot().listMaterials()[0]!;

    expect(material.getMetallicFactor()).toBeCloseTo(0.9, 2);
    expect(material.getRoughnessFactor()).toBeCloseTo(0.2, 2);
  });

  it('should fall back to cadMaterialDefaults when metalness/roughness are not set', async () => {
    const geometry = createSimpleGeometry();
    const glb = convertReplicadGeometriesToGltf({ geometries: [geometry], format: 'glb' });
    const document = await new NodeIO().readBinary(glb);
    const material = document.getRoot().listMaterials()[0]!;

    expect(material.getMetallicFactor()).toBeCloseTo(0, 2);
    expect(material.getRoughnessFactor()).toBeCloseTo(0.35, 2);
  });

  describe('mechanism', () => {
    const hingedGeometries = [
      createSimpleGeometry({
        name: 'Base',
        faces: {
          vertices: new Float32Array([12, -34, 56, 0, 0, 0, 12, 0, 0]),
          triangles: new Uint32Array([0, 1, 2]),
          normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
          faceGroups: [],
        },
      }),
      createSimpleGeometry({ name: 'Lid' }),
    ];
    const hinge = {
      schemaVersion: 1,
      units: { length: 'mm', angle: 'deg' },
      root: 'base',
      links: { base: { shapes: ['Base'] }, lid: { shapes: ['Lid'] } },
      joints: { hinge: { type: 'revolute', parent: 'base', child: 'lid', origin: [12, -34, 56], axis: [0, 1, 0] } },
    };

    it.each([
      { transform: {}, length: 'm' },
      { transform: { coordinateSystem: 'z-up', unit: { length: 'millimeter' } }, length: 'mm' },
    ] as const)(
      'should place joint origins exactly where the vertices land for $length',
      async ({ transform, length }) => {
        const glb = convertReplicadGeometriesToGltf({ geometries: hingedGeometries, mechanism: hinge, ...transform });
        const document = await new NodeIO().readBinary(glb);
        const vertex = document
          .getRoot()
          .listMeshes()[0]!
          .listPrimitives()[0]!
          .getAttribute('POSITION')!
          .getElement(0, []);
        const { mechanism } = readTopologyPayload(glb).payload;

        expect(mechanism?.units).toEqual({ length, angle: 'deg' });
        expect(mechanism?.links).toEqual({
          base: { components: ['component:base'] },
          lid: { components: ['component:lid'] },
        });
        const origin = mechanism?.joints['hinge']?.origin ?? [];
        expect(origin).toHaveLength(3);
        for (const [axis, value] of origin.entries()) {
          expect(value).toBeCloseTo(vertex[axis]!, 6);
        }
      },
    );

    it('should report omitted units rather than assume millimetres and degrees', () => {
      const onMechanismIssues = vi.fn<(issues: KernelIssue[]) => void>();
      const { units: _units, ...unitless } = hinge;

      const glb = convertReplicadGeometriesToGltf({
        geometries: hingedGeometries,
        mechanism: unitless,
        onMechanismIssues,
      });

      expect(readTopologyPayload(glb).payload.mechanism).toBeUndefined();
      expect(onMechanismIssues.mock.calls[0]?.[0]).toMatchObject([
        {
          code: 'INVALID_ANNOTATION',
          severity: 'warning',
          details: { mechanism: { code: 'INVALID_UNIT', path: '/units' } },
        },
      ]);
    });

    it('should give names that slug alike distinct ids and move only the listed shape', () => {
      const geometries = ['Base', 'Arm', 'Bolt +X', 'Bolt -X'].map((name) => createSimpleGeometry({ name }));
      const onMechanismIssues = vi.fn<(issues: KernelIssue[]) => void>();
      const arm = {
        ...hinge,
        links: { base: { shapes: ['Base'] }, arm: { shapes: ['Arm', 'Bolt +X'] } },
        joints: { hinge: { ...hinge.joints.hinge, child: 'arm' } },
      };

      const glb = convertReplicadGeometriesToGltf({ geometries, mechanism: arm, onMechanismIssues });

      const { json, payload } = readTopologyPayload(glb);
      const ids = ['component:base', 'component:arm', 'component:bolt-x', 'component:bolt-x-2'];
      expect(payload.components.map((component) => component.name)).toEqual(['Base', 'Arm', 'Bolt +X', 'Bolt -X']);
      expect(payload.components.map((component) => component.id)).toEqual(ids);
      // The viewer poses GLB nodes by this extra, so the static bolt must not share the moving bolt's id.
      expect(json.nodes.map((node) => node.extras?.['tauComponentId'])).toEqual(ids);
      expect(payload.mechanism?.links).toEqual({
        base: { components: ['component:base'] },
        arm: { components: ['component:arm', 'component:bolt-x'] },
      });
      expect(onMechanismIssues).not.toHaveBeenCalled();
    });

    it('should report a mechanism that is not an object and still write the geometry', () => {
      const onMechanismIssues = vi.fn<(issues: KernelIssue[]) => void>();

      const glb = convertReplicadGeometriesToGltf({ geometries: hingedGeometries, mechanism: 42, onMechanismIssues });

      const { payload } = readTopologyPayload(glb);
      expect(payload.components.map((component) => component.id)).toEqual(['component:base', 'component:lid']);
      expect(payload.mechanism).toBeUndefined();
      expect(onMechanismIssues).toHaveBeenCalledOnce();
      expect(onMechanismIssues.mock.calls[0]?.[0]).toMatchObject([
        { code: 'INVALID_ANNOTATION', severity: 'warning', details: { mechanism: { code: 'INVALID_SHAPE' } } },
      ]);
    });
  });

  describe('logger instrumentation', () => {
    it('should log a debug line with format/nodeCount/byteLength when a logger is supplied', () => {
      const debug = vi.fn();
      const logger = mock<RuntimeLogger>({ debug });
      const geometry = createSimpleGeometry({ name: 'Logged' });

      const glb = convertReplicadGeometriesToGltf({ geometries: [geometry], format: 'glb', logger });

      expect(debug).toHaveBeenCalledTimes(1);
      const message = debug.mock.calls[0]![0] as string;
      expect(message).toContain('format=glb');
      expect(message).toContain('nodeCount=1');
      expect(message).toContain(`byteLength=${glb.byteLength}`);
    });

    it('should report nodeCount=0 when given an empty geometries array', () => {
      const debug = vi.fn();
      const logger = mock<RuntimeLogger>({ debug });

      convertReplicadGeometriesToGltf({ geometries: [], format: 'glb', logger });

      expect(debug).toHaveBeenCalledTimes(1);
      expect(debug.mock.calls[0]![0] as string).toContain('nodeCount=0');
    });

    it('should not invoke any logger method when no logger is supplied', () => {
      // No throw / no crash means the optional path is exercised; assertion
      // is implicit (no logger to spy on). This locks in the optional contract.
      expect(() =>
        convertReplicadGeometriesToGltf({ geometries: [createSimpleGeometry()], format: 'glb' }),
      ).not.toThrow();
    });
  });
});

describe('convertReplicadGeometriesToGltf with kept pack facts (N6)', () => {
  /** A closed, outward-wound tetrahedron: drawn one-sided. */
  const tetrahedron = (): GeometryReplicad =>
    createSimpleGeometry({
      faces: {
        vertices: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]),
        triangles: new Uint32Array([0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3]),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
        faceGroups: [
          { start: 0, count: 6, faceId: 7 },
          { start: 6, count: 6, faceId: 9 },
        ],
      },
    });
  const doubleSided = (glb: Uint8Array<ArrayBuffer>): unknown =>
    (readGlbJsonAndBin(glb).json as unknown as { materials: Array<{ doubleSided?: boolean }> }).materials[0]!
      .doubleSided;

  it('should pack the same bytes with kept facts as without, in every output frame', () => {
    const geometry = tetrahedron();
    const packFacts = createReplicadPackFacts();
    const frames = [{}, { coordinateSystem: 'z-up', unit: { length: 'millimeter' } }] as const;

    for (const frame of frames) {
      const reference = convertReplicadGeometriesToGltf({ geometries: [geometry], ...frame });
      expect(convertReplicadGeometriesToGltf({ geometries: [geometry], packFacts, ...frame })).toEqual(reference);
      expect(convertReplicadGeometriesToGltf({ geometries: [geometry], packFacts, ...frame })).toEqual(reference);
    }
    expect(doubleSided(convertReplicadGeometriesToGltf({ geometries: [geometry], packFacts }))).toBe(false);
    expect(packFacts.get(geometry.faces)?.closed.size).toBe(frames.length);
  });

  it('should read the kept facts of a mesh instead of deriving them again', () => {
    const geometry = tetrahedron();
    const packFacts = createReplicadPackFacts();
    convertReplicadGeometriesToGltf({ geometries: [geometry], packFacts });
    const facts = packFacts.get(geometry.faces)!;
    // A planted closedness shows the pack reads the kept fact: the closed solid is now drawn double sided.
    for (const frame of facts.closed.keys()) {
      facts.closed.set(frame, false);
    }

    expect(doubleSided(convertReplicadGeometriesToGltf({ geometries: [geometry], packFacts }))).toBe(true);
    expect(doubleSided(convertReplicadGeometriesToGltf({ geometries: [geometry] }))).toBe(false);
  });

  it('should key facts by the mesh, so a copy of its arrays derives its own', () => {
    const geometry = tetrahedron();
    const packFacts = createReplicadPackFacts();
    convertReplicadGeometriesToGltf({ geometries: [geometry], packFacts });
    const copy = { ...geometry, faces: { ...geometry.faces } };

    convertReplicadGeometriesToGltf({ geometries: [copy], packFacts });
    expect(packFacts.get(copy.faces)).not.toBe(packFacts.get(geometry.faces));
  });
});

/**
 * SHA-256 of a GLB without its `asset.generator`, which names the writing package's version and so changes on every
 * release (as in `apps/runtime-e2e/src/bundler-parity.test.ts`): the JSON chunk re-serialized without it, then the
 * BIN chunk as is.
 */
function digestGlbWithoutGenerator(glb: Uint8Array<ArrayBuffer>): string {
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  const jsonLength = view.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonLength))) as {
    asset: { generator?: string };
  };
  delete json.asset.generator;
  const binStart = 20 + jsonLength;
  const binLength = binStart < glb.byteLength ? view.getUint32(binStart, true) : 0;
  const bin = glb.subarray(binStart + 8, binStart + 8 + binLength);
  return createHash('sha256').update(JSON.stringify(json)).update(bin).digest('hex');
}

describe('convertReplicadGeometriesToGltf under a superseding operation (P9c)', () => {
  const parts = (count: number): GeometryReplicad[] =>
    Array.from({ length: count }, (_, index) => createSimpleGeometry({ name: `Part ${index}` }));

  it('should poll the abort word before each part, before writing, and in the writer', () => {
    abort.polls = 0;
    abort.abortAfter = Number.POSITIVE_INFINITY;

    convertReplicadGeometriesToGltf({ geometries: parts(3) });

    // Three parts and the write, then the writer's poll before each of the three nodes and before serializing.
    expect(abort.polls).toBe(8);
  });

  it('should stop inside the writer once a supersede lands after the last pack poll', () => {
    abort.polls = 0;
    abort.abortAfter = 4;

    expect(() => convertReplicadGeometriesToGltf({ geometries: parts(3) })).toThrow(/superseding/u);
    // The pack's four polls passed; the writer's first poll stopped the write.
    expect(abort.polls).toBe(5);
    abort.abortAfter = Number.POSITIVE_INFINITY;
  });

  it('should stop between parts once a later operation supersedes the render', () => {
    abort.polls = 0;
    abort.abortAfter = 1;

    expect(() => convertReplicadGeometriesToGltf({ geometries: parts(3) })).toThrow(/superseding/u);
    // The first part was packed; the poll before the second stopped the pack instead of writing a stale GLB.
    expect(abort.polls).toBe(2);
    abort.abortAfter = Number.POSITIVE_INFINITY;
  });

  it('should pack the same bytes while nothing aborts', () => {
    abort.abortAfter = Number.POSITIVE_INFINITY;
    const geometries = parts(2);
    const glb = convertReplicadGeometriesToGltf({ geometries });

    // The digest of these two parts' GLB as packed on main at 63b2560f81, before any change to the pack: a change
    // to the packed bytes fails here instead of changing both sides of a comparison.
    expect(digestGlbWithoutGenerator(glb)).toBe('f65646d5bd832a51d3fe79c9c772bcf7326e088cad407cbd910a14b50f159a0d');
    // And packing is deterministic: a second pack of the same parts gives the same bytes.
    expect(convertReplicadGeometriesToGltf({ geometries })).toEqual(glb);
  });
});
