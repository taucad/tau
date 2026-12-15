import { Color, LinearSRGBColorSpace } from 'three';
import type { Object3D } from 'three';
import type { FieldSectionCap } from '#graphics/three/materials/field-presenter.node.js';

/**
 * A field the section caps pass caps: its presenter's cap nodes and the part that owns it, whose hover and selection
 * tint its cap as they tint a mesh part's.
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

/**
 * The tint of a field's cap before emphasis: the presenter's default surface colour (linear 0.6 grey). A field's
 * `material` entry is evaluated on the GPU only, so its colour is not known to the caps pass.
 *
 * @public
 */
export const sectionFieldCapTintHex = new Color().setRGB(0.6, 0.6, 0.6, LinearSRGBColorSpace).getHex();
