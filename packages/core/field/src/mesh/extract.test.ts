import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { FieldMesh, FieldSampler } from '#mesh/index.js';
import { FieldMeshError, extractFieldMesh, fieldMeshLimits, planFieldGrid } from '#mesh/index.js';

// Analytic fields stand in for the GPU sampler. They are evaluated here only: the mesher reads values, gradients
// and materials from the sampler and computes no field value itself.

type Vector = readonly [number, number, number];
type Sdf = (x: number, y: number, z: number) => number;
type Bounds = Readonly<{ min: Vector; max: Vector }>;

const length3 = (x: number, y: number, z: number): number => Math.hypot(x, y, z);

const sphere =
  (radius: number, centre: Vector = [0, 0, 0]): Sdf =>
  (x, y, z) =>
    length3(x - centre[0], y - centre[1], z - centre[2]) - radius;

const box =
  (half: Vector): Sdf =>
  (x, y, z) => {
    const qx = Math.abs(x) - half[0];
    const qy = Math.abs(y) - half[1];
    const qz = Math.abs(z) - half[2];
    return length3(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qy, qz), 0);
  };

const roundBox = (half: Vector, radius: number): Sdf => {
  const inner = box([half[0] - radius, half[1] - radius, half[2] - radius]);
  return (x, y, z) => inner(x, y, z) - radius;
};

const cappedCylinderZ =
  (radius: number, z0: number, z1: number): Sdf =>
  (x, y, z) => {
    const dx = Math.hypot(x, y) - radius;
    const dz = Math.abs(z - 0.5 * (z0 + z1)) - 0.5 * (z1 - z0);
    return Math.min(Math.max(dx, dz), 0) + Math.hypot(Math.max(dx, 0), Math.max(dz, 0));
  };

/** The contract bracket at width 60, boss height 12, hole diameter 10 and a sharp union (blend 0). */
const bracket: Sdf = (() => {
  const plate = roundBox([30, 20, 8], 3);
  const boss = cappedCylinderZ(14, 0, 20);
  return (x, y, z) => Math.max(Math.min(plate(x, y, z), boss(x, y, z)), 5 - Math.hypot(x, y));
})();
const bracketBounds: Bounds = { min: [-46, -21, -9], max: [46, 21, 39] };
/** Rounded plate (Steiner formula) plus the boss above the plate minus the bore: 42,729.893 mm3. */
const bracketVolume = (() => {
  const r = 3;
  const [a, b, c] = [60 - 2 * r, 40 - 2 * r, 16 - 2 * r];
  const plate =
    a * b * c + 2 * r * (a * b + b * c + c * a) + Math.PI * r * r * (a + b + c) + (4 / 3) * Math.PI * r ** 3;
  return plate + Math.PI * 14 * 14 * 12 - Math.PI * 5 * 5 * 28;
})();

/** Rotates a field by angles about x then y, so its faces meet the grid at no special angle. */
const rotated = (sdf: Sdf, aboutX: number, aboutY: number): Sdf => {
  const [cx, sx, cy, sy] = [Math.cos(aboutX), Math.sin(aboutX), Math.cos(aboutY), Math.sin(aboutY)];
  return (x, y, z) => {
    const x1 = cy * x - sy * z;
    const z1 = sy * x + cy * z;
    return sdf(x1, cx * y + sx * z1, -sx * y + cx * z1);
  };
};

/** A gyroid sheet `wall` thick (in field units of about one period / 2 pi) inside a box: the S-06 lattice. */
const gyroidShell =
  (cellPeriod: number, wall: number, half: number): Sdf =>
  (x, y, z) => {
    const s = (2 * Math.PI) / cellPeriod;
    const g = Math.sin(s * x) * Math.cos(s * y) + Math.sin(s * y) * Math.cos(s * z) + Math.sin(s * z) * Math.cos(s * x);
    return Math.max(Math.abs(g) / s - wall / 2, box([half, half, half])(x, y, z));
  };

const material = (x: number, y: number, z: number): number[] => [
  x > 0 ? 0.8 : 0.1,
  0.5 + 0.01 * y,
  0.2,
  z > 0 ? 0.3 : 0.6,
  x > 0 ? 1 : 0,
];

type FakeSampler = FieldSampler & {
  calls: { gradients: number; materials: number };
};

const fakeSampler = (sdf: Sdf, bounds: Bounds, cells: number): FakeSampler => {
  const grid = planFieldGrid(bounds, { cells });
  const [nx, ny, nz] = grid.nodes;
  const values = new Float32Array(nx * ny * nz);
  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        values[i + nx * (j + ny * k)] = sdf(
          grid.origin[0] + grid.cell * i,
          grid.origin[1] + grid.cell * j,
          grid.origin[2] + grid.cell * k,
        );
      }
    }
  }
  const h = grid.cell * 1e-3;
  const calls = { gradients: 0, materials: 0 };
  return {
    grid,
    values,
    calls,
    async gradients(points) {
      calls.gradients++;
      const out = new Float32Array(points.length);
      for (let p = 0; p < points.length; p += 3) {
        const [x, y, z] = [points[p]!, points[p + 1]!, points[p + 2]!];
        out[p] = sdf(x + h, y, z) - sdf(x - h, y, z);
        out[p + 1] = sdf(x, y + h, z) - sdf(x, y - h, z);
        out[p + 2] = sdf(x, y, z + h) - sdf(x, y, z - h);
      }
      return out;
    },
    async materials(points) {
      calls.materials++;
      const out = new Float32Array((points.length / 3) * 5);
      for (let p = 0; p < points.length / 3; p++) {
        out.set(material(points[3 * p]!, points[3 * p + 1]!, points[3 * p + 2]!), 5 * p);
      }
      return out;
    },
  };
};

/** Directed-edge census: a closed oriented 2-manifold has each directed edge once and its reverse once. */
const census = (
  mesh: FieldMesh,
): Readonly<{
  boundary: number;
  nonManifold: number;
  volume: number;
  unique: number;
}> => {
  const { positions, indices } = mesh;
  // Split vertices share a position; topology is counted on positions.
  const ids = new Map<string, number>();
  const welded = new Uint32Array(positions.length / 3);
  for (let vertex = 0; vertex < welded.length; vertex++) {
    const key = `${positions[3 * vertex]},${positions[3 * vertex + 1]},${positions[3 * vertex + 2]}`;
    if (!ids.has(key)) {
      ids.set(key, ids.size);
    }
    welded[vertex] = ids.get(key)!;
  }
  const directed = new Map<number, number>();
  const count = ids.size;
  for (let corner = 0; corner < indices.length; corner++) {
    const a = welded[indices[corner]!]!;
    const b = welded[indices[corner - (corner % 3) + ((corner + 1) % 3)]!]!;
    directed.set(a * count + b, (directed.get(a * count + b) ?? 0) + 1);
  }
  let boundary = 0;
  let nonManifold = 0;
  for (const [key, uses] of directed) {
    const reverse = directed.get((key % count) * count + Math.floor(key / count)) ?? 0;
    if (reverse === 0) {
      boundary++;
    } else if (uses > 1 || reverse > 1) {
      nonManifold++;
    }
  }
  let volume = 0;
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, c] = [3 * indices[t]!, 3 * indices[t + 1]!, 3 * indices[t + 2]!];
    const [ax, ay, az] = [positions[a]!, positions[a + 1]!, positions[a + 2]!];
    const [bx, by, bz] = [positions[b]!, positions[b + 1]!, positions[b + 2]!];
    const [cx, cy, cz] = [positions[c]!, positions[c + 1]!, positions[c + 2]!];
    volume += (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6;
  }
  return { boundary, nonManifold: nonManifold / 2, volume, unique: count };
};

const hashMesh = (mesh: FieldMesh): string => {
  const hash = createHash('sha256');
  for (const array of [mesh.positions, mesh.normals, mesh.colors, mesh.roughnessMetallic, mesh.indices]) {
    hash.update(new Uint8Array(array.buffer, array.byteOffset, array.byteLength));
  }
  return hash.digest('hex');
};

const expectClosedManifold = (mesh: FieldMesh): ReturnType<typeof census> => {
  const result = census(mesh);
  expect(mesh.indices.length).toBeGreaterThan(0);
  expect(result.boundary).toBe(0);
  expect(result.nonManifold).toBe(0);
  return result;
};

describe('planFieldGrid', () => {
  it('uses cubic cells over the longest side with two cells of padding', () => {
    const grid = planFieldGrid(bracketBounds);
    expect(grid.cell).toBeCloseTo(92 / 128, 12);
    expect(grid.nodes).toStrictEqual([133, 64, 72]);
    expect(grid.origin[0]).toBeCloseTo(-46 - 2 * grid.cell, 12);
  });

  it('honours cells and padding', () => {
    const grid = planFieldGrid({ min: [0, 0, 0], max: [10, 5, 1] }, { cells: 10, padding: 0 });
    expect(grid).toStrictEqual({
      origin: [0, 0, 0],
      cell: 1,
      nodes: [11, 6, 2],
    });
  });

  it('refuses a grid above the node ceiling with RESOURCE_LIMIT', () => {
    const plan = (): unknown => planFieldGrid({ min: [0, 0, 0], max: [1, 1, 1] }, { cells: 300 });
    expect(plan).toThrow(FieldMeshError);
    try {
      plan();
    } catch (error) {
      expect((error as FieldMeshError).code).toBe('RESOURCE_LIMIT');
      expect((error as FieldMeshError).issues[0]?.path).toBe('/nodes');
    }
    expect(fieldMeshLimits).toStrictEqual({
      nodes: 20_000_000,
      triangles: 2_500_000,
    });
  });

  it('refuses an empty box and bad options', () => {
    expect(() => planFieldGrid({ min: [0, 0, 0], max: [0, 0, 0] })).toThrow(RangeError);
    expect(() => planFieldGrid({ min: [0, 0, 0], max: [1, 1, 1] }, { cells: 0 })).toThrow(RangeError);
    expect(() => planFieldGrid({ min: [0, 0, 0], max: [1, 1, 1] }, { padding: -1 })).toThrow(RangeError);
  });
});

describe('extractFieldMesh', () => {
  it('meshes a sphere closed, 2-manifold and within 0.5% of its volume', async () => {
    const sdf = sphere(10, [0.31, -0.17, 0.05]);
    const mesh = await extractFieldMesh(fakeSampler(sdf, { min: [-11, -11, -11], max: [11, 11, 11] }, 48));
    const { volume } = expectClosedManifold(mesh);
    const analytic = (4 / 3) * Math.PI * 1000;
    expect(Math.abs(volume - analytic) / analytic).toBeLessThan(0.005);
    for (let vertex = 0; vertex < mesh.positions.length / 3; vertex++) {
      const [x, y, z] = [mesh.positions[3 * vertex]!, mesh.positions[3 * vertex + 1]!, mesh.positions[3 * vertex + 2]!];
      // Vertices on the surface, outward unit normals.
      expect(Math.abs(sdf(x, y, z))).toBeLessThan(0.05);
      const radial = [x - 0.31, y + 0.17, z - 0.05].map((component) => component / 10);
      const n = [mesh.normals[3 * vertex]!, mesh.normals[3 * vertex + 1]!, mesh.normals[3 * vertex + 2]!];
      expect(n[0]! * radial[0]! + n[1]! * radial[1]! + n[2]! * radial[2]!).toBeGreaterThan(0.99);
    }
  });

  it.each([
    [64, 0.001],
    [128, 0.0005],
  ])('meshes the sharp bracket at %i cells within %d of its analytic volume', async (cells, tolerance) => {
    const mesh = await extractFieldMesh(fakeSampler(bracket, bracketBounds, cells));
    const { volume } = expectClosedManifold(mesh);
    expect(Math.abs(volume - bracketVolume) / bracketVolume).toBeLessThan(tolerance);
  });

  it.each([1, 1.5, 2])('closes a tilted thin wall %d cells thick as a 2-manifold', async (cellsThick) => {
    const cell = 0.5;
    const thickness = cellsThick * cell;
    const sdf = rotated(box([10, 7, thickness / 2]), 0.37, 0.61);
    const mesh = await extractFieldMesh(fakeSampler(sdf, { min: [-12, -12, -12], max: [12, 12, 12] }, 48));
    const { volume } = expectClosedManifold(mesh);
    const analytic = 20 * 14 * thickness;
    // A wall one cell thick loses or gains up to a fifth of a cell on each face.
    expect(Math.abs(volume - analytic) / analytic).toBeLessThan(0.2 / cellsThick);
  });

  it('closes a gyroid lattice with walls one to two cells thick as a 2-manifold', async () => {
    const sampler = fakeSampler(gyroidShell(8, 0.9, 10), { min: [-11, -11, -11], max: [11, 11, 11] }, 40);
    expect(sampler.grid.cell).toBeCloseTo(0.55, 12);
    expectClosedManifold(await extractFieldMesh(sampler));
  });

  it('closes the same lattice at a coarser cell than its wall', async () => {
    const sampler = fakeSampler(gyroidShell(8, 0.9, 10), { min: [-11, -11, -11], max: [11, 11, 11] }, 24);
    expectClosedManifold(await extractFieldMesh(sampler));
  });

  it('splits normals at a sharp crease and keeps them flat on each face', async () => {
    const sdf = rotated(box([8, 7, 6]), 0.11, 0.07);
    const sampler = fakeSampler(sdf, { min: [-10, -10, -10], max: [10, 10, 10] }, 40);
    const creased = await extractFieldMesh(sampler);
    const smooth = await extractFieldMesh(sampler, { creaseAngle: 180 });
    const creasedCensus = expectClosedManifold(creased);
    expectClosedManifold(smooth);
    expect(smooth.positions.length / 3).toBe(creasedCensus.unique);
    expect(creased.positions.length / 3).toBeGreaterThan(creasedCensus.unique);
    // Share of surface area shaded more than 30 degrees away from its own face: slivers along the edges only.
    const deviating = (mesh: FieldMesh): number => {
      const { positions, normals, indices } = mesh;
      let total = 0;
      let off = 0;
      for (let t = 0; t < indices.length; t += 3) {
        const [a, b, c] = [indices[t]!, indices[t + 1]!, indices[t + 2]!];
        const u = [0, 1, 2].map((axis) => positions[3 * b + axis]! - positions[3 * a + axis]!);
        const v = [0, 1, 2].map((axis) => positions[3 * c + axis]! - positions[3 * a + axis]!);
        const f = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
        const size = length3(f[0]!, f[1]!, f[2]!);
        for (const vertex of [a, b, c]) {
          const dot =
            normals[3 * vertex]! * f[0]! + normals[3 * vertex + 1]! * f[1]! + normals[3 * vertex + 2]! * f[2]!;
          total += size;
          off += dot < Math.cos((30 * Math.PI) / 180) * size ? size : 0;
        }
      }
      return off / total;
    };
    expect(deviating(creased)).toBeLessThan(0.0005);
    expect(deviating(smooth)).toBeGreaterThan(0.01);
    // Box volume through the crease-preserving vertex placement.
    expect(Math.abs(creasedCensus.volume - 16 * 14 * 12) / (16 * 14 * 12)).toBeLessThan(0.002);
  });

  it('bakes the sampler materials into colours, roughness and metallic', async () => {
    const mesh = await extractFieldMesh(fakeSampler(sphere(5), { min: [-6, -6, -6], max: [6, 6, 6] }, 24));
    for (let vertex = 0; vertex < mesh.positions.length / 3; vertex++) {
      const expected = Float32Array.from(
        material(mesh.positions[3 * vertex]!, mesh.positions[3 * vertex + 1]!, mesh.positions[3 * vertex + 2]!),
      );
      expect([...mesh.colors.subarray(3 * vertex, 3 * vertex + 3)]).toStrictEqual([...expected.subarray(0, 3)]);
      expect([...mesh.roughnessMetallic.subarray(2 * vertex, 2 * vertex + 2)]).toStrictEqual([
        ...expected.subarray(3, 5),
      ]);
    }
  });

  it('gives byte-identical arrays on repeat runs', async () => {
    const first = hashMesh(await extractFieldMesh(fakeSampler(bracket, bracketBounds, 64)));
    const second = hashMesh(await extractFieldMesh(fakeSampler(bracket, bracketBounds, 64)));
    const lattice = fakeSampler(gyroidShell(8, 0.9, 10), { min: [-11, -11, -11], max: [11, 11, 11] }, 24);
    expect(second).toBe(first);
    expect(hashMesh(await extractFieldMesh(lattice))).toBe(hashMesh(await extractFieldMesh(lattice)));
  });

  it('closes a field that is still inside at the edge of its box', async () => {
    const mesh = await extractFieldMesh(fakeSampler(sphere(10), { min: [-6, -6, -6], max: [6, 6, 6] }, 16));
    expectClosedManifold(mesh);
  });

  it('refuses a job above the triangle ceiling before any point pass', async () => {
    const grid = planFieldGrid({ min: [0, 0, 0], max: [1, 1, 1] }, { cells: 126 });
    const [nx, ny, nz] = grid.nodes;
    const values = new Float32Array(nx * ny * nz);
    for (let k = 0; k < nz; k++) {
      for (let j = 0; j < ny; j++) {
        for (let i = 0; i < nx; i++) {
          values[i + nx * (j + ny * k)] = (i + j + k) % 2 === 0 ? -1 : 1;
        }
      }
    }
    const gradients = vi.fn(async (points: Float32Array) => new Float32Array(points.length));
    const materials = vi.fn(async (points: Float32Array) => new Float32Array((points.length / 3) * 5));
    const job = extractFieldMesh({ grid, values, gradients, materials });
    await expect(job).rejects.toThrow(FieldMeshError);
    await expect(job).rejects.toMatchObject({
      code: 'RESOURCE_LIMIT',
      issues: [{ path: '/triangles' }],
    });
    expect(gradients).not.toHaveBeenCalled();
  });

  it('returns an empty mesh for a field with no surface in its box', async () => {
    const sampler = fakeSampler(sphere(1, [50, 0, 0]), { min: [-2, -2, -2], max: [2, 2, 2] }, 8);
    const mesh = await extractFieldMesh(sampler);
    expect(mesh.indices.length).toBe(0);
    expect(sampler.calls.gradients).toBe(0);
  });

  it('stops when its signal aborts and refuses malformed input', async () => {
    const sampler = fakeSampler(sphere(5), { min: [-6, -6, -6], max: [6, 6, 6] }, 8);
    await expect(extractFieldMesh(sampler, { signal: AbortSignal.abort() })).rejects.toThrow();
    await expect(extractFieldMesh(sampler, { creaseAngle: -1 })).rejects.toThrow(RangeError);
    await expect(extractFieldMesh({ ...sampler, values: new Float32Array(3) })).rejects.toThrow(TypeError);
    await expect(
      extractFieldMesh({
        ...sampler,
        gradients: async () => new Float32Array(1),
      }),
    ).rejects.toThrow(TypeError);
  });
});
