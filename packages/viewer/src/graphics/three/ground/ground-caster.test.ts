import { describe, expect, it } from 'vitest';
import { BoxGeometry, Group, Mesh, MeshBasicMaterial } from 'three';
import { sceneTag } from '#graphics/three/utils/scene-tags.js';
import {
  collectGroundCasters,
  groundCasterBounds,
  groundCasterTriangleBudget,
  simplifyGroundCaster,
} from '#graphics/three/ground/ground-caster.js';
import type { GroundCaster } from '#graphics/three/ground/ground-caster.js';

/** A wavy sheet over `size × size` quads, its first row on the floor at z = 0 and the rest rising to z = 10. */
const createSheet = (size: number): GroundCaster => {
  const positions: number[] = [];
  for (let row = 0; row <= size; row++) {
    for (let column = 0; column <= size; column++) {
      const z = row === 0 ? 0 : 1 + (9 * row) / size + Math.sin(column / 7);
      positions.push((100 * column) / size, (100 * row) / size, z);
    }
  }
  const indices: number[] = [];
  for (let row = 0; row < size; row++) {
    for (let column = 0; column < size; column++) {
      const corner = row * (size + 1) + column;
      indices.push(corner, corner + 1, corner + size + 1, corner + 1, corner + size + 2, corner + size + 1);
    }
  }
  return { positions: new Float32Array(positions), indices: new Uint32Array(indices), triangles: indices.length / 3 };
};

describe('simplifyGroundCaster', () => {
  it('should keep a caster within the budget as it is', () => {
    const sheet = createSheet(20);
    expect(simplifyGroundCaster(sheet, { up: [0, 0, 1], floor: 0, lockBand: 0.1 })).toBe(sheet);
  });

  it('should cluster a dense caster within the budget, keeping its bounds and its floor vertices exact', () => {
    const sheet = createSheet(200);
    expect(sheet.triangles).toBeGreaterThan(groundCasterTriangleBudget);

    const simplified = simplifyGroundCaster(sheet, { up: [0, 0, 1], floor: 0, lockBand: 0.1 });

    expect(simplified.triangles).toBeLessThanOrEqual(groundCasterTriangleBudget);
    expect(simplified.triangles).toBeGreaterThan(groundCasterTriangleBudget / 4);
    const before = groundCasterBounds(sheet);
    const after = groundCasterBounds(simplified);
    for (let axis = 0; axis < 3; axis++) {
      expect(Math.abs(after.min[axis]! - before.min[axis]!)).toBeLessThan(1.5);
      expect(Math.abs(after.max[axis]! - before.max[axis]!)).toBeLessThan(1.5);
    }
    const floorVertices = Array.from({ length: simplified.positions.length / 3 }, (_, vertex) => vertex).filter(
      (vertex) => simplified.positions[vertex * 3 + 2] === 0,
    );
    expect(floorVertices).toHaveLength(201);
  });
});

describe('collectGroundCasters', () => {
  it('should cast no shadow from the proxy box of a field presenter', () => {
    const root = new Group();
    const solid = new Mesh(new BoxGeometry(), new MeshBasicMaterial());
    const fieldBox = new Mesh(new BoxGeometry(), new MeshBasicMaterial());
    fieldBox.userData[sceneTag.fieldPresentation] = true;
    root.add(solid, fieldBox);

    expect(collectGroundCasters(root)).toEqual([solid]);
  });
});
