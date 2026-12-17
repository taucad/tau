import { describe, expect, it } from 'vitest';
import { NodeIO } from '@gltf-transform/core';
import type { Document, GLTF } from '@gltf-transform/core';
import { writeGlb, writeGltfJson } from '#utils/glb-writer.js';
import type { GlbInput, GlbMaterial, GlbPrimitive } from '#utils/glb-writer.js';

const material: GlbMaterial = {
  doubleSided: true,
  alphaMode: 'BLEND',
  pbrMetallicRoughness: {
    baseColorFactor: [0.8, 0.2, 0.2, 0.5],
    metallicFactor: 0,
    roughnessFactor: 0.35,
  },
};

/** A triangle whose three vertices carry red, green and blue, and roughness and metallic ramps. */
const coloured = (overrides: Partial<GlbPrimitive> = {}): GlbPrimitive => ({
  mode: 4,
  positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
  normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
  indices: new Uint32Array([0, 1, 2]),
  colors: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 0.5]),
  roughnessMetallic: new Float32Array([0.25, 0, 0.5, 0.5, 0.75, 1]),
  material,
  ...overrides,
});

const sceneOf = (primitives: GlbPrimitive[], trustedGeometry?: boolean): GlbInput => ({
  nodes: [{ name: 'Field', primitives }],
  ...(trustedGeometry === undefined ? {} : { trustedGeometry }),
});

const read = async (bytes: Uint8Array<ArrayBuffer>, format: 'GLB' | 'glTF'): Promise<Document> => {
  const io = new NodeIO();
  if (format === 'GLB') {
    return io.readBinary(bytes);
  }
  const json = JSON.parse(new TextDecoder().decode(bytes)) as GLTF.IGLTF;
  const [buffer] = json.buffers!;
  const bin = Uint8Array.from(Buffer.from(buffer!.uri!.split(',')[1]!, 'base64'));
  return io.readJSON({ json: { ...json, buffers: [{ ...buffer!, uri: 'bin' }] }, resources: { bin } });
};

type MeshesJson = Array<{
  primitives: Array<{ attributes: Record<string, number> }>;
}>;

const primitivesOf = (json: Record<string, unknown>): MeshesJson[number]['primitives'] =>
  (json['meshes'] as MeshesJson)[0]!.primitives;

const glbJson = (glb: Uint8Array<ArrayBuffer>): Record<string, unknown> => {
  const length = new DataView(glb.buffer).getUint32(12, true);
  return JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + length))) as Record<string, unknown>;
};

describe.each([
  ['GLB', writeGlb],
  ['glTF', writeGltfJson],
] as const)('%s per-vertex colour and material', (format, write) => {
  it('should write COLOR_0 as linear VEC3 float and _TAU_ROUGHNESS_METALLIC as VEC2 float', async () => {
    const primitive = coloured();
    const document = await read(write(sceneOf([primitive])), format);
    const [written] = document.getRoot().listMeshes()[0]!.listPrimitives();

    const color = written!.getAttribute('COLOR_0')!;
    expect(color.getType()).toBe('VEC3');
    expect(color.getComponentType()).toBe(5126);
    expect(color.getNormalized()).toBe(false);
    expect(color.getCount()).toBe(3);
    expect([...color.getArray()!]).toEqual([...primitive.colors!]);

    const roughnessMetallic = written!.getAttribute('_TAU_ROUGHNESS_METALLIC')!;
    expect(roughnessMetallic.getType()).toBe('VEC2');
    expect(roughnessMetallic.getComponentType()).toBe(5126);
    expect(roughnessMetallic.getCount()).toBe(3);
    expect([...roughnessMetallic.getArray()!]).toEqual([...primitive.roughnessMetallic!]);
  });

  it('should write a white base colour that keeps alpha, and the mean roughness and metallic', async () => {
    const document = await read(write(sceneOf([coloured()])), format);
    const written = document.getRoot().listMeshes()[0]!.listPrimitives()[0]!.getMaterial()!;

    expect(written.getBaseColorFactor()).toEqual([1, 1, 1, 0.5]);
    expect(written.getRoughnessFactor()).toBeCloseTo(0.5, 7);
    expect(written.getMetallicFactor()).toBeCloseTo(0.5, 7);
    expect(written.getAlphaMode()).toBe('BLEND');
    expect(written.getDoubleSided()).toBe(true);
  });
});

describe('writeGlb per-vertex material resolution', () => {
  it('should write an opaque white base colour when the material has none', () => {
    const json = glbJson(writeGlb(sceneOf([coloured({ roughnessMetallic: undefined, material: {} })])));
    expect(json['materials']).toEqual([{ pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1] } }]);
  });

  it('should keep the material base colour when only roughness and metallic vary per vertex', () => {
    const json = glbJson(writeGlb(sceneOf([coloured({ colors: undefined })])));
    expect(json['materials']).toEqual([
      {
        ...material,
        pbrMetallicRoughness: {
          baseColorFactor: [0.8, 0.2, 0.2, 0.5],
          metallicFactor: 0.5,
          roughnessFactor: 0.5,
        },
      },
    ]);
    const { attributes } = primitivesOf(json)[0]!;
    expect(Object.keys(attributes)).toEqual(['POSITION', 'NORMAL', '_TAU_ROUGHNESS_METALLIC']);
  });

  it('should share one material between primitives whose vertex means agree', () => {
    const json = glbJson(writeGlb(sceneOf([coloured(), coloured()])));
    expect(json['materials']).toHaveLength(1);
  });

  it('should resolve a repeated primitive to the same material', () => {
    const primitive = coloured();
    const json = glbJson(writeGlb(sceneOf([primitive, primitive])));
    expect(json['materials']).toHaveLength(1);
  });

  it('should write separate materials for primitives with different vertex means', () => {
    const json = glbJson(
      writeGlb(sceneOf([coloured(), coloured({ roughnessMetallic: new Float32Array([1, 1, 1, 1, 1, 1]) })])),
    );
    expect(json['materials']).toHaveLength(2);
  });

  it('should leave the caller material untouched', () => {
    const before = structuredClone(material);
    writeGlb(sceneOf([coloured()]));
    expect(material).toEqual(before);
  });

  it('should carry vertex colour and material on manifold surfaces', async () => {
    const positions = new Float32Array([
      -1, -1, -1, 1, -1, -1, 1, 1, -1, -1, 1, -1, -1, -1, 1, 1, -1, 1, 1, 1, 1, -1, 1, 1,
    ]);
    const indices = new Uint32Array([
      0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5,
    ]);
    const colors = new Float32Array(24).fill(0.5);
    const roughnessMetallic = new Float32Array(16).fill(0.25);
    const half = (part: number): Uint32Array =>
      indices.filter((_, index) => Math.floor(index / 3) % 2 === part) as Uint32Array;
    const input: GlbInput = {
      nodes: [
        {
          name: 'Field',
          primitives: [
            {
              mode: 4,
              positions,
              indices: half(0),
              colors,
              roughnessMetallic,
              material,
            },
            {
              mode: 4,
              positions,
              indices: half(1),
              colors,
              roughnessMetallic,
              material,
            },
          ],
          manifoldTopology: {
            indices: new Uint32Array([...half(0), ...half(1)]),
          },
        },
      ],
    };
    const document = await new NodeIO().readBinary(writeGlb(input));
    const primitives = document.getRoot().listMeshes()[0]!.listPrimitives();
    expect(primitives.map((primitive) => primitive.getAttribute('COLOR_0')?.getCount())).toEqual([8, 8]);
    expect(primitives[0]!.getAttribute('_TAU_ROUGHNESS_METALLIC')).toBe(
      primitives[1]!.getAttribute('_TAU_ROUGHNESS_METALLIC'),
    );
    expect(primitives[0]!.getMaterial()!.getRoughnessFactor()).toBe(0.25);

    const mismatched = structuredClone(input);
    mismatched.nodes[0]!.primitives[1]!.colors = new Float32Array(24).fill(1);
    expect(() => writeGlb(mismatched)).toThrow(/must share identical .*COLOR_0/);
  });
});

describe('writeGlb per-vertex admission', () => {
  it.each([
    ['a colour above 1', { colors: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1.5]) }, /COLOR_0 components/],
    ['a negative colour', { colors: new Float32Array([1, 0, 0, 0, -1, 0, 0, 0, 1]) }, /COLOR_0 components/],
    ['a NaN colour', { colors: new Float32Array([1, 0, 0, 0, Number.NaN, 0, 0, 0, 1]) }, /COLOR_0 components/],
    ['a colour count unlike POSITION', { colors: new Float32Array([1, 0, 0]) }, /COLOR_0 count/],
    [
      'roughness out of range',
      { roughnessMetallic: new Float32Array([2, 0, 0, 0, 0, 0]) },
      /_TAU_ROUGHNESS_METALLIC components/,
    ],
    [
      'a NaN metallic',
      { roughnessMetallic: new Float32Array([0, Number.NaN, 0, 0, 0, 0]) },
      /_TAU_ROUGHNESS_METALLIC components/,
    ],
    ['empty roughness and metallic', { roughnessMetallic: new Float32Array(0) }, /complete nonempty FLOAT/],
    [
      'untyped roughness and metallic',
      { roughnessMetallic: [0, 0] as unknown as Float32Array },
      /complete nonempty FLOAT/,
    ],
    [
      'a roughness and metallic count unlike POSITION',
      { roughnessMetallic: new Float32Array([0, 0]) },
      /_TAU_ROUGHNESS_METALLIC count/,
    ],
  ] as const)('should refuse %s', (_name, overrides, message) => {
    expect(() => writeGlb(sceneOf([coloured(overrides)]))).toThrow(message);
  });

  it('should skip the colour range scan for trusted geometry', () => {
    const colors = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1.5]);
    expect(() => writeGlb(sceneOf([coloured({ colors })], true))).not.toThrow();
  });

  it('should scan a shared colour array once and reuse its accessor', () => {
    const colors = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    const json = glbJson(writeGlb(sceneOf([coloured({ colors }), coloured({ colors })])));
    const primitives = primitivesOf(json);
    expect(primitives[0]!.attributes['COLOR_0']).toBe(primitives[1]!.attributes['COLOR_0']);
  });
});
