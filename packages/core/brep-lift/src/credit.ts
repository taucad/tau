/**
 * What the faces of a build say of its shells: which walls each has a side of. A shell answers for its own sides alone,
 * and a face for the solid it is of alone; proved in `specs/lean/Room.lean` (`credit_own`, `owner_among`, `said_own`).
 */

/**
 * The solids that some faces of one solid may be of.
 * @param faces - The surfaces by rule on each face.
 * @param solids - The surfaces of each solid.
 * @returns Those with a surface on every face.
 */
export const ownersOf = <Surface>(
  faces: ReadonlyArray<readonly Surface[]>,
  solids: ReadonlyArray<ReadonlySet<Surface>>,
): Array<ReadonlySet<Surface>> =>
  solids.filter((solid) => faces.every((surfaces) => surfaces.some((surface) => solid.has(surface))));

/**
 * The surfaces a face is on for certain, where it is of one of some solids.
 * @param surfaces - The surfaces by rule on the face.
 * @param owners - Those solids.
 * @param isSame - Whether two surfaces come out of the same operation on the same solid.
 * @returns The surfaces that each of them has, or the same one; none where no solid is known.
 */
export const saidBy = <Surface>(
  surfaces: readonly Surface[],
  owners: ReadonlyArray<ReadonlySet<Surface>>,
  isSame: (a: Surface, b: Surface) => boolean,
): Surface[] =>
  surfaces.filter(
    (surface) =>
      owners.length > 0 &&
      owners.every((solid) => surfaces.some((other) => solid.has(other) && isSame(other, surface))),
  );

/** A face that a side of one or more shells may have made; `says` is false where it does not tell which. */
export type ShelledFace<Shell, Wall> = Readonly<{
  says: boolean;
  sides: ReadonlyArray<Readonly<{ shell: Shell; wall: Wall }>>;
}>;

/**
 * The walls that each shell has a side of among some faces.
 * @param faces - The faces.
 * @returns The walls by shell; none for a shell that made no side.
 */
export function creditShells<Shell, Wall>(
  faces: ReadonlyArray<ShelledFace<Shell, Wall>>,
): ReadonlyMap<Shell, ReadonlySet<Wall>> {
  const credits = new Map<Shell, Set<Wall>>();
  for (const { sides } of faces.filter(({ says }) => says)) {
    for (const { shell, wall } of sides) {
      credits.set(shell, (credits.get(shell) ?? new Set()).add(wall));
    }
  }
  return credits;
}
