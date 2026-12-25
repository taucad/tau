import type { Mesh, Object3D, Vector3 } from 'three';

/**
 * A part of a BRep table as the section caps draw it: its meshes are the proxies its surface is traced on, and it is capped
 * from the crossings of that surface (`ModelOwnMaterials.section`).
 *
 * @public
 */
export type SectionTablePart = Readonly<{
  componentId: string;
  /** What the part is called in the model tree. */
  name: string;
  meshes: readonly Mesh[];
  /** The colour of its material, as an sRGB hex. */
  tintHex: number;
  /** A part whose surface is not closed has no inside, so it is cut but not capped, and the viewer says so by name. */
  isClosed: boolean;
  /** Whether the part's solid holds a point of the world: its caps ask where the eye is. */
  holds: (point: Vector3) => boolean;
}>;

/**
 * The parts of a table on screen.
 *
 * @public
 */
export type SectionTableCapSource = Readonly<{ unitId: string; parts: readonly SectionTablePart[] }>;

const tableCaps = new WeakMap<Object3D, SectionTableCapSource>();

/**
 * Registers a table's parts with the section caps pass, or removes them.
 *
 * @param object - The table presenter's mesh.
 * @param source - The parts on screen, or `undefined`.
 * @public
 */
export const setSectionTableCaps = (object: Object3D, source: SectionTableCapSource | undefined): void => {
  if (source === undefined) {
    tableCaps.delete(object);
    return;
  }
  tableCaps.set(object, source);
};

/**
 * The parts of a table presenter's mesh.
 *
 * @param object - A scene object.
 * @returns Its parts, or `undefined` for anything but a registered table.
 * @public
 */
export const getSectionTableCaps = (object: Object3D): SectionTableCapSource | undefined => tableCaps.get(object);
