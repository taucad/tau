/**
 * What the faces of a build say of its shells: which walls each has a side of. A shell answers for its own sides alone;
 * proved in `specs/lean/Room.lean` (`credit_own`).
 */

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
