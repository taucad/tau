/* eslint-disable @typescript-eslint/naming-convention -- glTF attribute semantics (`POSITION`, `_TAU_ROUGHNESS_METALLIC`) are upper case. */
/**
 * A two-triangle glTF quad in the xy plane, facing +z, from x = -1 to 1: a material with metallic 0 and roughness 1,
 * and, when `roughnessMetallic` is given, the mesher's `_TAU_ROUGHNESS_METALLIC` per vertex (left edge, then right).
 *
 * @param roughnessMetallic - `(roughness, metallic)` at the left and right edges, or `undefined` for no attribute.
 * @returns The GLB bytes.
 */
export function createRoughnessMetallicQuadGlb(
  roughnessMetallic?: Readonly<{ left: readonly [number, number]; right: readonly [number, number] }>,
): ArrayBuffer {
  const positions = [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0];
  const normals = [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1];
  const indices = [0, 1, 2, 0, 2, 3];
  const vertexValues = roughnessMetallic
    ? [roughnessMetallic.left, roughnessMetallic.right, roughnessMetallic.right, roughnessMetallic.left].flat()
    : [];
  const floats = new Float32Array([...positions, ...normals, ...vertexValues]);
  const indexBytes = new Uint16Array(indices);
  const floatBytes = floats.byteLength;
  const binLength = floatBytes + indexBytes.byteLength;
  const paddedBin = Math.ceil(binLength / 4) * 4;
  const views = [
    { buffer: 0, byteOffset: 0, byteLength: 48, target: 34_962 },
    { buffer: 0, byteOffset: 48, byteLength: 48, target: 34_962 },
    { buffer: 0, byteOffset: floatBytes, byteLength: indexBytes.byteLength, target: 34_963 },
    ...(roughnessMetallic ? [{ buffer: 0, byteOffset: 96, byteLength: 32, target: 34_962 }] : []),
  ];
  const accessors = [
    { bufferView: 0, componentType: 5126, count: 4, type: 'VEC3', min: [-1, -1, 0], max: [1, 1, 0] },
    { bufferView: 1, componentType: 5126, count: 4, type: 'VEC3' },
    { bufferView: 2, componentType: 5123, count: 6, type: 'SCALAR' },
    ...(roughnessMetallic ? [{ bufferView: 3, componentType: 5126, count: 4, type: 'VEC2' }] : []),
  ];
  const json = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0, roughnessFactor: 1 } }],
    meshes: [
      {
        primitives: [
          {
            attributes: {
              POSITION: 0,
              NORMAL: 1,
              ...(roughnessMetallic ? { _TAU_ROUGHNESS_METALLIC: 3 } : {}),
            },
            indices: 2,
            material: 0,
          },
        ],
      },
    ],
    buffers: [{ byteLength: paddedBin }],
    bufferViews: views,
    accessors,
  };
  const jsonText = new TextEncoder().encode(JSON.stringify(json));
  const paddedJson = Math.ceil(jsonText.byteLength / 4) * 4;
  const total = 12 + 8 + paddedJson + 8 + paddedBin;
  const bytes = new Uint8Array(total);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x46_54_6c_67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, paddedJson, true);
  view.setUint32(16, 0x4e_4f_53_4a, true);
  bytes.fill(0x20, 20, 20 + paddedJson);
  bytes.set(jsonText, 20);
  const binStart = 20 + paddedJson;
  view.setUint32(binStart, paddedBin, true);
  view.setUint32(binStart + 4, 0x00_4e_49_42, true);
  bytes.set(new Uint8Array(floats.buffer), binStart + 8);
  bytes.set(new Uint8Array(indexBytes.buffer), binStart + 8 + floatBytes);
  return bytes.buffer;
}
