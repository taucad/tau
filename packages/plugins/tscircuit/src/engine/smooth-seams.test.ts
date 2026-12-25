import { Document, NodeIO } from '@gltf-transform/core';
import type { Primitive } from '@gltf-transform/core';
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';

import { loadKicadPack } from '#kicad-pack.js';
import { smoothSeamAngle, weldSmoothSeams } from '#engine/smooth-seams.js';

const angle = (a: readonly number[], b: readonly number[]) =>
  (Math.acos(Math.min(1, Math.max(-1, a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!))) * 180) / Math.PI;

/** Coincident vertices whose normals differ by less than a real edge: the seams the pass must leave none of. */
const softSeams = (primitive: Primitive) => {
  const position = primitive.getAttribute('POSITION')!;
  const normal = primitive.getAttribute('NORMAL')!;
  const indices = primitive.getIndices()?.getArray();
  const count = position.getCount();
  // Vertices on curved faces: in a triangle whose corners' normals differ.
  const curved = new Set<number>();
  const corners = indices ? indices.length : count;
  for (let start = 0; start + 2 < corners; start += 3) {
    const triangle = [0, 1, 2].map((offset) => (indices ? indices[start + offset]! : start + offset));
    const normals = triangle.map((vertex) => normal.getElement(vertex, [0, 0, 0]));
    if (normals.some((value) => angle(value, normals[0]!) > 0.5)) {
      for (const vertex of triangle) {
        curved.add(vertex);
      }
    }
  }
  const groups = new Map<string, number[]>();
  for (let vertex = 0; vertex < count; vertex++) {
    const key = position
      .getElement(vertex, [0, 0, 0])
      .map((value) => Math.round(value * 1e4))
      .join(',');
    groups.set(key, [...(groups.get(key) ?? []), vertex]);
  }
  let seams = 0;
  for (const group of groups.values()) {
    // A corner where flat faces at different angles meet keeps their crease (no one normal suits both).
    const flatNormals = group
      .filter((vertex) => !curved.has(vertex))
      .map((vertex) => normal.getElement(vertex, [0, 0, 0]));
    if (flatNormals.some((value) => angle(value, flatNormals[0]!) > 0.5)) {
      continue;
    }
    for (const [index, a] of group.entries()) {
      for (const b of group.slice(index + 1)) {
        const between = angle(normal.getElement(a, [0, 0, 0]), normal.getElement(b, [0, 0, 0]));
        if (between > 0.5 && between < smoothSeamAngle && (curved.has(a) || curved.has(b))) {
          seams++;
        }
      }
    }
  }
  return seams;
};

describe('weldSmoothSeams', () => {
  // Two faces meeting along x = 0: a quad on each side, the edge stored once per face.
  const twoFaces = (left: readonly number[], right: readonly number[], leftFar = left) => {
    const document = new Document();
    const positions = [-1, 0, 0, 0, 0, 0, 0, 0, 1, -1, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1];
    const normals = [...leftFar, ...left, ...left, ...leftFar, ...right, ...right, ...right, ...right];
    const indices = [0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7];
    return document
      .createPrimitive()
      .setAttribute('POSITION', document.createAccessor().setType('VEC3').setArray(new Float32Array(positions)))
      .setAttribute('NORMAL', document.createAccessor().setType('VEC3').setArray(new Float32Array(normals)))
      .setIndices(document.createAccessor().setType('SCALAR').setArray(new Uint16Array(indices)));
  };
  const tilt = (degrees: number) => [Math.sin((degrees * Math.PI) / 180), Math.cos((degrees * Math.PI) / 180), 0];

  it('gives a curved face the flat face normal where they meet smoothly', () => {
    // The left face curves (its far edge tilts 20°); its edge normal is 10° off the flat right face's.
    const primitive = twoFaces(tilt(10), tilt(0), tilt(20));
    expect(weldSmoothSeams(primitive)).toBe(2);
    const normal = primitive.getAttribute('NORMAL')!;
    expect(angle(normal.getElement(1, [0, 0, 0]), tilt(0))).toBeCloseTo(0, 4);
    expect(angle(normal.getElement(4, [0, 0, 0]), tilt(0))).toBeCloseTo(0, 4);
    expect(softSeams(primitive)).toBe(0);
  });

  it('welds a part far from the origin, whose place counts more grid cells than 32 bits hold', () => {
    const primitive = twoFaces(tilt(10), tilt(0), tilt(20));
    const position = primitive.getAttribute('POSITION')!;
    // The right face's edge lies just across a cell's side from the left face's.
    for (let vertex = 0; vertex < position.getCount(); vertex++) {
      const [x = 0, , z = 0] = position.getElement(vertex, []);
      position.setElement(vertex, [x + 100_000, vertex < 4 ? 0 : -1e-6, z]);
    }
    expect(weldSmoothSeams(primitive)).toBe(2);
  });

  it('keeps the crease between two flat faces and across a real edge', () => {
    expect(weldSmoothSeams(twoFaces(tilt(12), tilt(0)))).toBe(0);
    expect(weldSmoothSeams(twoFaces(tilt(50), tilt(0), tilt(60)))).toBe(0);
  });
});

describe('KiCad pack seams', async () => {
  const pack = await loadKicadPack();
  const io = new NodeIO();

  it('leaves no smooth seam in any pack model', async () => {
    const remaining: string[] = [];
    let before = 0;
    const documents = await Promise.all(
      pack.entries.map(async (entry) => ({
        entry,
        document: await io.readBinary(new Uint8Array(await readFile(entry.model))),
      })),
    );
    for (const { entry, document } of documents) {
      for (const primitive of document
        .getRoot()
        .listMeshes()
        .flatMap((mesh) => mesh.listPrimitives())) {
        before += softSeams(primitive);
        weldSmoothSeams(primitive);
        const seams = softSeams(primitive);
        if (seams > 0) {
          remaining.push(`${entry.name}: ${seams}`);
        }
      }
    }
    // The pack has thousands before the pass (straight leads meeting their bends, bodies meeting their fillets).
    expect(before).toBeGreaterThan(1000);
    expect(remaining).toEqual([]);
    // Welds and audits every primitive of all 105 models (about 270k triangles), about 3.5 s on CI.
  }, 30_000);
});

describe('coincident vertices', () => {
  it('should find the copies of a point on either side of a grid cell, near and exact, wherever the part stands', () => {
    // A round wall as loose triangles: each corner is stored once per triangle, a few up to 1e-5 of the size apart.
    const [segments, rows] = [48, 24];
    const positions: number[] = [];
    const normals: number[] = [];
    const points: string[] = [];
    let copy = 0;
    const corner = (segment: number, row: number) => {
      const angle = (segment / segments) * 2 * Math.PI;
      const nudge = copy % 3 === 0 ? 1e-5 : 0;
      // Each copy's normal leans up to 4 degrees, as a tessellator's do.
      const lean = angle + ((copy++ % 5) - 2) * 0.035;
      positions.push(Math.cos(angle) - 0.4 + nudge, row / rows - 0.5, Math.sin(angle) + 0.3);
      normals.push(Math.cos(lean), 0, Math.sin(lean));
      points.push(`${segment % segments} ${row}`);
    };
    for (let segment = 0; segment < segments; segment++) {
      for (let row = 0; row < rows; row++) {
        for (const [ds, dr] of [
          [0, 0],
          [1, 0],
          [1, 1],
          [0, 0],
          [1, 1],
          [0, 1],
        ] as const) {
          corner(segment + ds, row + dr);
        }
      }
    }
    const document = new Document();
    const vectors = (values: number[]) => document.createAccessor().setType('VEC3').setArray(new Float32Array(values));
    const primitive = document
      .createPrimitive()
      .setAttribute('POSITION', vectors(positions))
      .setAttribute('NORMAL', vectors(normals));

    expect(weldSmoothSeams(primitive)).toBeGreaterThan(0);

    const normal = primitive.getAttribute('NORMAL')!;
    const seen = new Map<string, number[]>();
    for (const [vertex, point] of points.entries()) {
      const value = normal.getElement(vertex, []);
      expect(angle(value, seen.get(point) ?? value)).toBeLessThan(0.1);
      seen.set(point, value);
    }
  });
});
