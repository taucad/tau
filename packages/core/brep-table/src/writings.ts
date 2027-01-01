/**
 * The two ways to write one plane: from either side. The outside of a face is its plane's normal, the other way where the
 * face is `reversed`, so a plane seen from behind is the same face where that flag is turned as well, and another one
 * where either is turned alone. Proved in `specs/lean/Writings.lean`.
 */

/**
 * Whether two normals of one plane are the same or opposite.
 * @param cosine - Their product.
 * @returns 1, or -1 for opposite ones.
 */
export const senseOf = (cosine: number): 1 | -1 => (cosine < 0 ? -1 : 1);

/**
 * Whether two writings of a face have one outside.
 * @param sense - What {@link senseOf} says of their normals; 1 for a surface that is no plane.
 * @param reversed - The `reversed` flag of the one.
 * @param twin - That of the other.
 * @returns Whether the normal and the flag are both turned, or neither.
 */
export const isSameSide = (sense: number, reversed: boolean, twin: boolean): boolean =>
  (reversed !== twin) === sense < 0;
