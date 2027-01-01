/**
 * How a surface passes through one cube of a grid.
 *
 * The usual way is a table of 256 cases copied from a paper, and a famous one had holes in it. Here every case follows
 * from one rule for a face: going round it, the surface joins the edge where the solid is entered to the next edge where
 * it is left. Two cubes that share a face go round it in opposite directions, so they draw the same lines the opposite
 * way, and no hole can open between them. `specs/lean/CubeRings.lean` proves it for every case, and the tests hold this file to that
 * model.
 *
 * Corners are numbered by their place: 1 for x, 2 for y, 4 for z. Edges are numbered along x, then y, then z.
 */

/** An edge joins `corner` to the next corner along `axis`. */
export type CubeEdge = Readonly<{ axis: number; corner: number }>;

/**
 * The edge with a number.
 *
 * @param index - From 0 to 11.
 * @returns Its axis and its lower corner.
 */
export const edgeAt = (index: number): CubeEdge => {
  const axis = Math.trunc(index / 4);
  const [low, high] = [index % 2, Math.trunc(index / 2) % 2];
  return { axis, corner: [low * 2 + high * 4, low + high * 4, low + high * 2][axis] ?? 0 };
};

const bit = (value: number, place: number): number => Math.trunc(value / 2 ** place) % 2;

/** The number of the edge between two corners that differ along one axis. */
const edgeBetween = (one: number, other: number): number => {
  const axis = [0, 1, 2].find((place) => bit(one, place) !== bit(other, place)) ?? 0;
  const [low, high] = [0, 1, 2].filter((place) => place !== axis).map((place) => bit(one, place));
  return axis * 4 + (low ?? 0) + (high ?? 0) * 2;
};

/**
 * The corners of a face.
 *
 * @param axis - The axis that the face stands across.
 * @param side - 0 for the lower face, 1 for the upper.
 * @returns Its corners, against the clock when looked at from outside the cube.
 */
export const faceCorners = (axis: number, side: number): readonly [number, number, number, number] => {
  const [u, v] = [2 ** ((axis + 1) % 3), 2 ** ((axis + 2) % 3)];
  const base = side * 2 ** axis;
  return side === 1 ? [base, base + u, base + u + v, base + v] : [base, base + v, base + u + v, base + u];
};

/**
 * The lines that the surface draws on one face.
 *
 * @param inside - Bit `c` says that corner `c` is in the solid.
 * @param axis - The axis that the face stands across.
 * @param side - 0 for the lower face, 1 for the upper.
 * @returns Pairs of edges, from where the solid is entered to where it is left.
 */
export const faceLines = (inside: number, axis: number, side: number): ReadonlyArray<readonly [number, number]> => {
  const corners = faceCorners(axis, side);
  const cornerAt = (place: number): number => corners[place % 4]!;
  const isSolid = (place: number): boolean => bit(inside, cornerAt(place)) === 1;
  return [0, 1, 2, 3].flatMap((from) => {
    if (isSolid(from) || !isSolid(from + 1)) {
      return [];
    }
    const last = [1, 2, 3].find((step) => !isSolid(from + step + 1)) ?? 3;
    return [
      [
        edgeBetween(cornerAt(from), cornerAt(from + 1)),
        edgeBetween(cornerAt(from + last), cornerAt(from + last + 1)),
      ] as const,
    ];
  });
};

/** Whether two edges lie on one face. A line between them would lie on it too, where the neighbour may have one. */
const shareFace = (one: number, other: number): boolean => {
  const [a, b] = [edgeAt(one), edgeAt(other)];
  return [0, 1, 2].some((axis) => axis !== a.axis && axis !== b.axis && bit(a.corner, axis) === bit(b.corner, axis));
};

/** One ring of surface in a cube: its edges in order, and whether a fan from the first would draw on a face. */
export type CubeRing = Readonly<{ edges: readonly number[]; isCentred: boolean }>;

/**
 * The rings of surface in a cube.
 *
 * @param inside - Bit `c` says that corner `c` is in the solid.
 * @returns Every edge that the surface crosses, in exactly one ring.
 */
export const cubeRings = (inside: number): readonly CubeRing[] => {
  const next = new Map<number, number>();
  for (const axis of [0, 1, 2]) {
    for (const side of [0, 1]) {
      for (const [from, to] of faceLines(inside, axis, side)) {
        next.set(from, to);
      }
    }
  }
  const rings: CubeRing[] = [];
  for (let start = 0; start < 12; start++) {
    const edges: number[] = [];
    for (let at = start, after = next.get(at); after !== undefined; at = after, after = next.get(at)) {
      next.delete(at);
      edges.push(at);
    }
    if (edges.length === 0) {
      continue;
    }
    // A ring may start anywhere: take the first start whose fan stays off the cube's faces.
    const turned = edges.map((_, turn) => [...edges.slice(turn), ...edges.slice(0, turn)]);
    const clear = turned.find((ring) => !ring.slice(2, -1).some((other) => shareFace(ring[0]!, other)));
    rings.push({ edges: clear ?? edges, isCentred: clear === undefined });
  }
  return rings;
};
