/**
 * What may place a vertex that its faces leave free along a line: a shape of its own, and nothing that is there by
 * chance. Proved in `specs/lean/VertexOwner.lean`: a parameter that moves none of a vertex's own shapes does not move
 * the vertex, or is marked. "Own" is of an extrusion or a revolution that made one of the vertex's faces.
 */

/** What goes through a vertex at the base. */
export type VertexFacts = Readonly<{
  /** How many places its faces, tangencies and seams leave it, as far as is known: one, one of several, or a line. */
  faces: 'one' | 'several' | 'line';
  /** The points where outlines turn or join, carried along their sweep. */
  points: ReadonlyArray<
    Readonly<{
      isOwn: boolean;
      /** Whether every equation of the vertex holds there for every slot value. */
      holds: boolean;
    }>
  >;
  /** The planes of construction and of profiles through it. */
  planes: ReadonlyArray<
    Readonly<{
      isOwn: boolean;
      /** Whether it holds the axis of a round face of the vertex for every slot value. */
      isDiameter: boolean;
      /** Whether it is a wall that a blend at the vertex was made from: what the blend left is no face there. */
      isReplaced: boolean;
    }>
  >;
}>;

/** What places a vertex; `marks` are the points or the planes that must not part from it. */
export type Placement =
  | Readonly<{ by: 'faces' | 'nothing' }>
  | Readonly<{ by: 'point'; at: number; marks: readonly number[] }>
  | Readonly<{ by: 'diameter' | 'wall'; planes: readonly number[] }>
  | Readonly<{ by: 'marked'; planes: readonly number[]; marks: readonly number[] }>;

const indicesOf = <T>(list: readonly T[], isIn: (item: T) => boolean): number[] =>
  list.flatMap((item, index) => (isIn(item) ? [index] : []));

/**
 * Choose what places a vertex: its faces, a point of its own outline, the diameter of its own circle, a wall of its own
 * that a blend there replaced, or, with a mark on every parameter that moves one, the planes that go through it at the
 * base. The caller marks what parts two walls.
 * @param facts - What goes through the vertex at the base.
 * @returns What places it.
 */
export function placeVertex({ faces, points, planes }: VertexFacts): Placement {
  if (faces === 'one') {
    return { by: 'faces' };
  }
  const [at, ...marks] = indicesOf(points, ({ isOwn, holds }) => isOwn && holds);
  if (at !== undefined) {
    return { by: 'point', at, marks };
  }
  if (faces === 'several') {
    return { by: 'faces' };
  }
  const own = indicesOf(planes, ({ isOwn, isDiameter }) => isOwn && isDiameter);
  if (own.length > 0) {
    return { by: 'diameter', planes: own };
  }
  const walls = indicesOf(planes, ({ isOwn, isReplaced }) => isOwn && isReplaced);
  if (walls.length > 0) {
    return { by: 'wall', planes: walls };
  }
  const all = [...planes.keys()];
  return all.length > 0 ? { by: 'marked', planes: all, marks: all } : { by: 'nothing' };
}
