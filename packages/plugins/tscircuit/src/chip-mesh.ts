/**
 * Meshes for rounded chip parts: a surface swept through rounded-rectangle rings, with exact normals.
 *
 * Shared by the pack build's chip bodies (`chip-bodies.ts`) and the lens the presentation pass puts on a chip LED.
 * Consecutive rings and arc steps turn by 22.5°, under the 30° at which the kernel draws a feature edge.
 */

/** A triangle mesh: flat `[x, y, z, ...]` positions and normals, and triangle indices wound counter-clockwise. */
export type ChipMesh = { readonly positions: number[]; readonly normals: number[]; readonly indices: number[] };

/** Arc steps per quarter turn. */
export const arcSteps = 4;

type Vec2 = readonly [number, number];
type Vec3 = readonly [number, number, number];

/** A point of a rounded-rectangle outline and its outward direction, counter-clockwise. */
export type OutlinePoint = { readonly at: Vec2; readonly out: Vec2 };

/**
 * A rounded rectangle about the origin.
 *
 * @param halves - Half its two sides.
 * @param radius - The corner radius, clamped to the half sides.
 * @param sideSteps - Segments each straight side is cut into, so a sweep can vary along it.
 * @returns The outline, counter-clockwise.
 */
export const roundedRectangle = ([halfU, halfV]: Vec2, radius: number, sideSteps = 1): OutlinePoint[] => {
  const r = Math.max(0, Math.min(radius, halfU, halfV));
  const corners: readonly Vec2[] = [
    [1, 1],
    [-1, 1],
    [-1, -1],
    [1, -1],
  ];
  const arcs = corners.map(([signU, signV], quarter) =>
    Array.from({ length: arcSteps + 1 }, (_, step): OutlinePoint => {
      const angle = (Math.PI / 2) * (quarter + step / arcSteps);
      const out: Vec2 = [Math.cos(angle), Math.sin(angle)];
      return { at: [signU * (halfU - r) + r * out[0], signV * (halfV - r) + r * out[1]], out };
    }),
  );
  return arcs.flatMap((arc, index) => {
    const last = arc.at(-1)!;
    const next = arcs[(index + 1) % arcs.length]![0]!;
    const side = Array.from({ length: sideSteps - 1 }, (_, step): OutlinePoint => {
      const t = (step + 1) / sideSteps;
      return {
        at: [last.at[0] + (next.at[0] - last.at[0]) * t, last.at[1] + (next.at[1] - last.at[1]) * t],
        out: last.out,
      };
    });
    return [...arc, ...side];
  });
};

/** A closed loop of vertices with their normals. */
export type Ring = ReadonlyArray<{ readonly at: Vec3; readonly normal: Vec3 }>;

/**
 * The closed surface through rings of equal length, its first and last rings closed by flat fans.
 *
 * Triangles are wound to face the way their vertex normals point, so the order of the rings does not matter.
 *
 * @param rings - The rings, in order along the sweep.
 * @param ends - The outward normals of the fans over the first and last rings; no fan where absent.
 * @returns The mesh.
 */
export const sweepRings = (rings: readonly Ring[], ends: { readonly first?: Vec3; readonly last?: Vec3 }): ChipMesh => {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const push = (at: Vec3, normal: Vec3): number => {
    positions.push(...at);
    normals.push(...normal);
    return positions.length / 3 - 1;
  };
  const read = (array: readonly number[], index: number): Vec3 => [
    array[index * 3]!,
    array[index * 3 + 1]!,
    array[index * 3 + 2]!,
  ];
  const triangle = (a: number, b: number, c: number): void => {
    const [pa, pb, pc] = [read(positions, a), read(positions, b), read(positions, c)];
    const u = [pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]] as const;
    const v = [pc[0] - pa[0], pc[1] - pa[1], pc[2] - pa[2]] as const;
    const face = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]] as const;
    if (Math.hypot(...face) < 1e-12) {
      return;
    }
    const [na, nb, nc] = [read(normals, a), read(normals, b), read(normals, c)];
    const facing =
      face[0] * (na[0] + nb[0] + nc[0]) + face[1] * (na[1] + nb[1] + nc[1]) + face[2] * (na[2] + nb[2] + nc[2]);
    indices.push(a, ...(facing >= 0 ? [b, c] : [c, b]));
  };
  const starts = rings.map((ring) => {
    const start = positions.length / 3;
    for (const { at, normal } of ring) {
      push(at, normal);
    }
    return start;
  });
  const count = rings[0]?.length ?? 0;
  for (let ring = 0; ring + 1 < rings.length; ring++) {
    const [low, high] = [starts[ring]!, starts[ring + 1]!];
    for (let index = 0; index < count; index++) {
      const next = (index + 1) % count;
      triangle(low + index, low + next, high + index);
      triangle(low + next, high + next, high + index);
    }
  }
  for (const [ring, normal] of [
    [rings[0], ends.first],
    [rings.at(-1), ends.last],
  ] as const) {
    if (!ring || !normal) {
      continue;
    }
    const rim = ring.map(({ at }) => push(at, normal));
    for (let index = 1; index + 1 < rim.length; index++) {
      triangle(rim[0]!, rim[index]!, rim[index + 1]!);
    }
  }
  return { positions, normals, indices };
};

/** A slab standing on a base: sharp where it meets the base, its sides rolling over into a flat top. */
export type RoundedSlab = {
  readonly length: number;
  readonly width: number;
  readonly base: number;
  readonly top: number;
  /** The corner radius in plan. */
  readonly corner: number;
  /** How far in from the sides the flat top starts, and how far below the top the sides start to roll. */
  readonly roll: { readonly inset: number; readonly drop: number };
};

/**
 * A rounded slab about the z axis (z up): a printed film, a moulded lens.
 *
 * @param slab - Its size and rounding.
 * @returns The closed mesh.
 */
export const roundedSlab = ({ length, width, base, top, corner, roll }: RoundedSlab): ChipMesh => {
  const ringAt = (z: number, inset: number, tilt: Vec2): Ring =>
    roundedRectangle([length / 2 - inset, width / 2 - inset], Math.max(0, corner - inset)).map(({ at, out }) => ({
      at: [at[0], at[1], z],
      normal: [out[0] * tilt[0], out[1] * tilt[0], tilt[1]],
    }));
  const rings = Array.from({ length: arcSteps + 1 }, (_, step) => {
    const angle = (Math.PI / 2) * (step / arcSteps);
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    // The roll is a quarter ellipse; its normal leans with the ratio of its axes.
    const [n, m] = [cos * roll.drop, sin * roll.inset];
    const size = Math.hypot(n, m);
    return ringAt(top - roll.drop * (1 - sin), roll.inset * (1 - cos), [n / size, m / size]);
  });
  const wall = top - roll.drop > base + 1e-9 ? [ringAt(base, 0, [1, 0])] : [];
  return sweepRings([...wall, ...rings], { first: [0, 0, -1], last: [0, 0, 1] });
};
