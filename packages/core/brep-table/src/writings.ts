/**
 * The ways to write one surface: a plane from either side, and a surface about an axis with that axis either way. Each
 * has its own parameters, and a face that is read in those of the other is the same face only while its outside is the
 * same. Proved in `specs/lean/Writings.lean`.
 */

/** A map of a face's parameters into another frame of its surface: `u' = m0·u + m1·v + m2`, `v' = m3·u + m4·v + m5`. */
export type ParameterMap = readonly [number, number, number, number, number, number];

/**
 * How the parameters of a cylinder, a cone, a sphere or a torus read in another writing of it.
 * @param writing - `sense` is -1 where the axis points the other way, `turn` the angle from the other `x` to the own one,
 *   `along` what the other `v` is at the own zero, and `scale` the size of the own `v`.
 * @returns The map.
 */
export const roundMap = ({
  sense,
  turn,
  along,
  scale,
}: Readonly<{ sense: number; turn: number; along: number; scale: number }>): ParameterMap => [
  sense,
  0,
  turn,
  0,
  sense * scale,
  along,
];

/**
 * Whether a map keeps a turn from `u` to `v` one.
 * @param map - The map.
 * @returns 1, or -1 where it turns it over: a plane looked at from behind.
 */
export const senseOf = ([xu, yu, , xv, yv]: ParameterMap): 1 | -1 => (xu * yv < xv * yu ? -1 : 1);

/**
 * Whether two writings of a face have one outside: `dU × dV`, the other way where the face is reversed.
 * @param map - The parameters of the one in those of the other.
 * @param reversed - The `reversed` flag of the one.
 * @param twin - That of the other.
 * @returns Whether the flags differ just where the map turns over.
 */
export const isSameOutside = (map: ParameterMap, reversed: number, twin: number): boolean => {
  const isOver = senseOf(map) < 0;
  return (reversed !== twin) === isOver;
};
