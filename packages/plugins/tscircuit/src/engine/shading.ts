/**
 * Shading constants shared by the presentation board's slabs (`board-geometry.ts`), relief surfaces
 * (`engine/board-relief.ts`) and part markings (`engine/markings.ts`).
 */

/**
 * Faces meeting at less than this angle (40°) shade as one smooth surface: a round pad's or opening's wall, a stroke's
 * end. A rectangle's corner and a wall's edge against a top stay crisp.
 */
export const creaseCosine = Math.cos((40 * Math.PI) / 180);
