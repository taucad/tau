import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { unzipSync } from 'fflate';
import { linearToSrgb, writeGlb } from '@taucad/geometry-core';
import type { GlbPrimitive } from '@taucad/geometry-core';
import type { ExportFile } from '@taucad/runtime/types';
import type { TranscoderServices } from '@taucad/runtime/transcoder';
import { resolveRuntimePluginDefinition } from '@taucad/runtime/plugin';
import { createAssimp } from 'libassimp';
import type { Assimp, ExportFormat } from 'libassimp';

import { readPlyVertices } from '#assimp-vertex-colors.js';
import { assimpTranscoder } from '#assimp.transcoder.js';

const warnings: string[] = [];
const runtime: TranscoderServices = {
  logger: {
    log: () => undefined,
    debug: () => undefined,
    trace: () => undefined,
    warn: (message: string) => warnings.push(message),
    error: () => undefined,
    custom: () => undefined,
  },
  tracer: { startSpan: () => ({ end: () => undefined }) },
  signal: new AbortController().signal,
};

const definition = await resolveRuntimePluginDefinition('transcoder', assimpTranscoder());
let context!: Awaited<ReturnType<typeof definition.initialize>>;
let direct!: Assimp;

/** A closed tetrahedron with a distinct linear colour at each corner; 0.214 linear is sRGB 0.5. */
const tetrahedron = (offset: number, first: readonly number[], coloured = true): GlbPrimitive => ({
  mode: 4,
  positions: new Float32Array(
    [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1].map((value, index) => value + (index % 3 === 0 ? offset : 0)),
  ),
  indices: new Uint32Array([0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3]),
  ...(coloured
    ? {
        colors: new Float32Array([...first, 0, 1, 0, 0, 0, 1, 0.214, 0.214, 0.214]),
        roughnessMetallic: new Float32Array([0.2, 0, 0.4, 1, 0.6, 0, 0.8, 1]),
      }
    : {}),
  material: { pbrMetallicRoughness: { baseColorFactor: [0.5, 0.5, 0.5, 1], metallicFactor: 0, roughnessFactor: 0.5 } },
});

const coloured = [tetrahedron(0, [1, 0, 0]), tetrahedron(3, [1, 1, 0])];

const glbOf = (primitives: GlbPrimitive[]): ExportFile[] => [
  {
    name: 'field.glb',
    bytes: writeGlb({
      nodes: primitives.map((primitive, index) => ({ name: `Part ${index}`, primitives: [primitive] })),
    }),
    mimeType: 'model/gltf-binary',
  },
];

/** The expected sRGB byte colour of the source vertex at a glTF (y-up, metre) position. */
const expectedColours = (primitives: readonly GlbPrimitive[]): Map<string, number[]> => {
  const colours = new Map<string, number[]>();
  for (const { positions, colors } of primitives) {
    for (let vertex = 0; vertex < positions.length / 3; vertex++) {
      const key = [...positions.subarray(vertex * 3, vertex * 3 + 3)].map((value) => value.toFixed(3)).join(',');
      colours.set(
        key,
        [...colors!.subarray(vertex * 3, vertex * 3 + 3)].map((value) => linearToSrgb(value) * 255),
      );
    }
  }
  return colours;
};

/**
 * Within one 8-bit step: libassimp 0.5 truncates vertex colours to bytes where it rounds material colours, so linear
 * 0.214 (sRGB 127.6) is written 127.
 */
const withinOneStep = (wants: readonly number[]): unknown[] =>
  wants.map((want) => expect.toSatisfy((value: number) => Math.abs(value - want) <= 1) as unknown);

const keyOf = (x: number, y: number, z: number): string => [x, y, z].map((value) => value.toFixed(3)).join(',');

const transcode = async (to: ExportFormat, files: ExportFile[], options: Record<string, unknown> = {}) => {
  const result = await definition.transcode({ from: 'glb', to, files, options }, runtime, context);
  if (!result.success) {
    throw new Error(result.issues.map(({ message }) => message).join('\n'));
  }
  return result.data;
};

beforeAll(async () => {
  [context, direct] = await Promise.all([definition.initialize({ backend: 'auto' }, runtime), createAssimp()]);
}, 120_000);

afterAll(async () => {
  await definition.onDispose?.(context);
  await direct.dispose();
});

describe('assimp vertex colour export', () => {
  const expected = expectedColours(coloured);

  it('writes OBJ vertex colours as sRGB', async () => {
    const [exported] = await transcode('obj', glbOf(coloured));
    const vertices = new TextDecoder()
      .decode(exported!.bytes)
      .split('\n')
      .filter((line) => line.startsWith('v '))
      .map((line) => line.split(' ').slice(1).map(Number));
    expect(vertices).toHaveLength(8);
    for (const [x, y, z, ...rgb] of vertices) {
      const want = expected.get(keyOf(x!, y!, z!))!;
      expect(rgb.map((value) => value * 255)).toEqual(withinOneStep(want));
    }
  });

  it.each([true, false])('writes opaque sRGB uchar PLY vertex colours (binary %s)', async (binary) => {
    const [ply] = await transcode('ply', glbOf(coloured), { binary });
    const header = new TextDecoder().decode(ply!.bytes.subarray(0, 400));
    expect(header).toContain('property uchar red\nproperty uchar green\nproperty uchar blue\nproperty uchar alpha');
    const { positions, colors } = readPlyVertices(ply!.bytes)!;
    expect(positions).toHaveLength(24);
    for (let vertex = 0; vertex < 8; vertex++) {
      const want = expected.get(keyOf(positions[vertex * 3]!, positions[vertex * 3 + 1]!, positions[vertex * 3 + 2]!))!;
      expect([...colors.subarray(vertex * 3, vertex * 3 + 3)]).toEqual(withinOneStep(want));
    }
    if (binary) {
      // Float x, y, z then uchar red, green, blue, alpha: alpha is each 16-byte vertex's last byte.
      const start = new TextDecoder('latin1').decode(ply!.bytes).indexOf('end_header\n') + 11;
      expect(Array.from({ length: 8 }, (_unused, vertex) => ply!.bytes[start + vertex * 16 + 15])).toEqual(
        Array.from({ length: 8 }, () => 255),
      );
    } else {
      const rows = new TextDecoder().decode(ply!.bytes).split('end_header\n')[1]!.split('\n').slice(0, 8);
      expect(rows.every((row) => row.split(' ')[6] === '255')).toBe(true);
    }
  });

  it('writes a 3MF colorgroup per object that each triangle corner references', async () => {
    warnings.length = 0;
    const [threeMf] = await transcode('3mf', glbOf(coloured));
    const model = new TextDecoder().decode(unzipSync(threeMf!.bytes)['3D/3dmodel.model']);
    const groups = [
      ...model.matchAll(/<m:colorgroup id="(\d+)">([\s\S]*?)<\/m:colorgroup>\s*<object\b[\s\S]*?<\/object>/gu),
    ];
    expect(groups).toHaveLength(2);
    for (const [object, id, colours] of groups) {
      const palette = [...colours!.matchAll(/color="#([0-9A-F]{6})"/gu)].map(([, hex]) =>
        [0, 2, 4].map((start) => Number.parseInt(hex!.slice(start, start + 2), 16)),
      );
      const vertices = [...object.matchAll(/<vertex x="([^"]+)" y="([^"]+)" z="([^"]+)"/gu)].map((match) =>
        match.slice(1).map(Number),
      );
      expect(palette).toHaveLength(vertices.length);
      // 3MF is z-up millimetres: (x, y, z) = 1000 × (x, -z, y) of the glTF.
      for (const [vertex, [x, y, z]] of vertices.entries()) {
        const want = expected.get(keyOf(x! / 1000, z! / 1000, -y! / 1000))!;
        expect(palette[vertex]).toEqual(withinOneStep(want));
      }
      const triangles = [...object.matchAll(/<triangle\b[^>]*>/gu)].map(([tag]) => tag);
      expect(triangles).toHaveLength(4);
      for (const triangle of triangles) {
        const value = (name: string): string => new RegExp(`\\s${name}="(\\d+)"`, 'u').exec(triangle)![1]!;
        expect([value('pid'), value('p1'), value('p2'), value('p3')]).toEqual([
          id,
          value('v1'),
          value('v2'),
          value('v3'),
        ]);
      }
    }
    expect(warnings).toEqual([]);
  });

  it('keeps STL colourless', async () => {
    const files = glbOf(coloured);
    const [stl] = await transcode('stl', files, { binary: true });
    const { files: plain } = await direct.convert(files, { to: 'stl', exportOptions: { binary: true } });
    expect(stl!.bytes).toEqual(new Uint8Array(plain[0]!.bytes));
  });

  it('keeps the 3MF as libassimp wrote it when only some primitives are coloured', async () => {
    warnings.length = 0;
    const files = glbOf([tetrahedron(0, [1, 0, 0]), tetrahedron(3, [], false)]);
    const [threeMf] = await transcode('3mf', files);
    const model = new TextDecoder().decode(unzipSync(threeMf!.bytes)['3D/3dmodel.model']);
    expect(model).not.toContain('colorgroup');
    expect(warnings).toEqual([expect.stringContaining('only some of the model')]);
  });

  it.each(['3mf', 'ply', 'obj'] as const)('writes uncoloured %s exactly as libassimp does', async (to) => {
    const files = glbOf([tetrahedron(0, [], false), tetrahedron(3, [], false)]);
    const written = await transcode(to, files);
    const { files: plain } = await (to === '3mf'
      ? direct.convert(files, { to, exportOptions: { application: 'Tau' } })
      : direct.convert(files, { to }));
    expect(written.map(({ bytes }) => bytes)).toEqual(plain.map(({ bytes }) => new Uint8Array(bytes)));
  });
});
