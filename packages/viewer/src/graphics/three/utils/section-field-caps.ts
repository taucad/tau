import type { Object3D } from 'three';
import type { FieldSectionCap } from '#graphics/three/materials/field-presenter.node.js';

/**
 * A field the section caps pass caps: its presenter's cap nodes, whose colour is the module's `material(p)` at each cap
 * pixel, and the part that owns it, whose hover and selection tint its cap as they tint a mesh part's.
 *
 * @public
 */
export type SectionFieldCapSource = Readonly<{
  cap: FieldSectionCap;
  owner?: Readonly<{ unitId: string; componentId: string }>;
}>;

const fieldCaps = new WeakMap<Object3D, SectionFieldCapSource>();

/**
 * Registers a field's proxy box with the section caps pass, or removes it.
 *
 * @param object - The field's proxy box.
 * @param source - Its cap source, or `undefined`.
 * @public
 */
export const setSectionFieldCap = (object: Object3D, source: SectionFieldCapSource | undefined): void => {
  if (source === undefined) {
    fieldCaps.delete(object);
    return;
  }
  fieldCaps.set(object, source);
};

/**
 * The cap source of a field's proxy box.
 *
 * @param object - A scene object.
 * @returns Its cap source, or `undefined` for anything but a registered field.
 * @public
 */
export const getSectionFieldCap = (object: Object3D): SectionFieldCapSource | undefined => fieldCaps.get(object);
