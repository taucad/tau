import { describe, expect, it } from 'vitest';
import { BoxGeometry, Group, Mesh, MeshBasicMaterial, MeshPhysicalMaterial } from 'three';
import { sceneTag } from '#graphics/three/utils/scene-tags.js';
import {
  blocksLight,
  collectFieldGroundCasters,
  collectGroundCasters,
  createHeightfieldCaster,
  groundCasterBounds,
  groundCasterTriangleBudget,
  joinGroundCasters,
  nameGroundCasters,
  setFieldGroundCaster,
  simplifyGroundCaster,
} from '#graphics/three/ground/ground-caster.js';
import type { FieldGroundCaster, GroundCaster } from '#graphics/three/ground/ground-caster.js';
import { groundBasis } from '#graphics/three/ground/ground-frame.js';
import type { GroundUpAxis } from '#graphics/three/ground/ground-frame.js';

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

describe('blocksLight', () => {
  it('should leave out surfaces that let light through, however tinted', () => {
    const geometry = new BoxGeometry();
    expect(blocksLight(new Mesh(geometry, new MeshPhysicalMaterial()))).toBe(true);
    expect(blocksLight(new Mesh(geometry, new MeshPhysicalMaterial({ transparent: true, opacity: 0.8 })))).toBe(false);
    expect(blocksLight(new Mesh(geometry, new MeshPhysicalMaterial({ transmission: 0.9 })))).toBe(false);
  });
});

describe('collectGroundCasters', () => {
  it('should cast no mesh shadow from the proxy box of a field presenter, and cast the field through its own caster', () => {
    const root = new Group();
    const solid = new Mesh(new BoxGeometry(), new MeshBasicMaterial());
    const fieldBox = new Mesh(new BoxGeometry(), new MeshBasicMaterial());
    fieldBox.userData[sceneTag.fieldPresentation] = true;
    const hiddenBox = new Mesh(new BoxGeometry(), new MeshBasicMaterial());
    hiddenBox.userData[sceneTag.fieldPresentation] = true;
    hiddenBox.visible = false;
    root.add(solid, fieldBox, hiddenBox);
    const createCaster = (): FieldGroundCaster => ({
      revision: () => 0,
      trace: async () => undefined,
      bounds: () => ({ min: [0, 0, 0], max: [1, 1, 1] }),
      drawKeyTile: () => undefined,
    });
    const caster = createCaster();
    setFieldGroundCaster(fieldBox, caster);
    setFieldGroundCaster(hiddenBox, createCaster());

    expect(collectGroundCasters(root)).toEqual([solid]);
    expect(collectFieldGroundCasters(root)).toEqual([caster]);

    setFieldGroundCaster(fieldBox, undefined);
    expect(collectFieldGroundCasters(root)).toEqual([]);
  });
});

/** Twice the signed volume a closed caster holds, times three (the divergence theorem over its triangles). */
const signedVolume = (caster: GroundCaster): number => {
  const { positions, indices } = caster;
  let sum = 0;
  for (let corner = 0; corner < indices.length; corner += 3) {
    const [a, b, c] = [0, 1, 2].map((offset) => {
      const vertex = indices[corner + offset]! * 3;
      return [positions[vertex]!, positions[vertex + 1]!, positions[vertex + 2]!];
    }) as [number[], number[], number[]];
    sum +=
      a[0]! * (b[1]! * c[2]! - b[2]! * c[1]!) -
      a[1]! * (b[0]! * c[2]! - b[2]! * c[0]!) +
      a[2]! * (b[0]! * c[1]! - b[1]! * c[0]!);
  }
  return sum / 6;
};

/** Each directed edge once, and its reverse once: a closed surface wound one way. */
const isClosed = (caster: GroundCaster): boolean => {
  const edges = new Map<string, number>();
  const { indices } = caster;
  for (let corner = 0; corner < indices.length; corner += 3) {
    for (let side = 0; side < 3; side++) {
      const key = `${String(indices[corner + side])}>${String(indices[corner + ((side + 1) % 3)])}`;
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
  }
  return [...edges.entries()].every(([key, count]) => {
    const [from, to] = key.split('>');
    return count === 1 && edges.get(`${to!}>${from!}`) === 1;
  });
};

describe('createHeightfieldCaster', () => {
  const columns = 6;
  const rows = 5;
  /** A slab from 1 to 3 over the inner 4 × 3 cells of a 6 × 5 grid with 2-unit cells, a notch at one corner. */
  const createField = (up: GroundUpAxis) => {
    const top = new Float32Array(columns * rows).fill(Number.NaN);
    const bottom = new Float32Array(columns * rows).fill(Number.NaN);
    for (let row = 1; row <= 3; row++) {
      for (let column = 1; column <= 4; column++) {
        top[row * columns + column] = 3;
        bottom[row * columns + column] = 1;
      }
    }
    return { basis: groundBasis(up), origin: [10, 20] as const, step: [2, 2] as const, columns, rows, top, bottom };
  };

  it.each(['x', 'y', 'z'] as const)('should close the spans into an outward solid with up along %s', (up) => {
    const field = createField(up);
    const caster = createHeightfieldCaster(field);

    // 3 × 2 squares between solid cell centres, top and bottom, and the outline's 10 edges as walls.
    expect(caster.triangles).toBe(3 * 2 * 4 + 10 * 2);
    expect(isClosed(caster)).toBe(true);
    // Squares of 2 × 2 units, 2 units high: the volume is positive, so every face is wound outward.
    expect(signedVolume(caster)).toBeCloseTo(6 * 4 * 2, 4);
    const { min, max } = groundCasterBounds(caster);
    const axis = { x: 0, y: 1, z: 2 }[up];
    expect(min[axis]).toBe(1);
    expect(max[axis]).toBe(3);
    const across = field.basis.across.indexOf(1);
    expect(min[across]).toBe(12);
    expect(max[across]).toBe(18);
  });

  it('should leave out cells with no solid, and build nothing from a lone row', () => {
    const field = createField('z');
    field.top.fill(Number.NaN);
    field.top[2 * columns + 1] = 3;
    field.top[2 * columns + 2] = 3;
    expect(createHeightfieldCaster(field).triangles).toBe(0);
  });
});

describe('joinGroundCasters', () => {
  it('should offset the second caster into the first one vertices', () => {
    const a = createSheet(2);
    const b = createSheet(3);
    const joined = joinGroundCasters([a, b]);

    expect(joined.triangles).toBe(a.triangles + b.triangles);
    expect(joined.positions).toHaveLength(a.positions.length + b.positions.length);
    expect(joined.indices[a.indices.length]).toBe(b.indices[0]! + a.positions.length / 3);
    expect(joinGroundCasters([a])).toBe(a);
  });
});

describe('nameGroundCasters', () => {
  const createCaster = (geometry: BoxGeometry): Mesh => {
    const mesh = new Mesh(geometry, new MeshBasicMaterial({ color: 0xff_00_00 }));
    mesh.updateMatrixWorld();
    return mesh;
  };

  it('should give another scene of the same solids the same name, whatever their colour', () => {
    const geometry = new BoxGeometry();
    const other = createCaster(geometry);
    other.material = new MeshBasicMaterial({ color: 0x00_ff_00 });
    expect(nameGroundCasters([other])).toBe(nameGroundCasters([createCaster(geometry)]));
  });

  it.each<[string, (mesh: Mesh) => void]>([
    [
      'a move',
      (mesh) => {
        mesh.position.x = 1;
        mesh.updateMatrixWorld();
      },
    ],
    [
      'new vertices',
      (mesh) => {
        mesh.geometry.getAttribute('position').needsUpdate = true;
      },
    ],
    [
      'another shape',
      (mesh) => {
        mesh.geometry = new BoxGeometry();
      },
    ],
    [
      'a material that lets light through',
      (mesh) => {
        mesh.material = new MeshPhysicalMaterial({ transmission: 1 });
      },
    ],
  ])('should give %s another name', (_change, apply) => {
    const mesh = createCaster(new BoxGeometry());
    const before = nameGroundCasters([mesh]);
    apply(mesh);
    expect(nameGroundCasters([mesh])).not.toBe(before);
  });
});
