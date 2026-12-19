import type { AnyShape } from 'replicad';

/** A glTF metallic-roughness material, as Replicad's model output takes it. @public */
export type SolidcraftMaterial = Readonly<{
  [key: string]: unknown;
  name?: string;
  pbrMetallicRoughness?: Readonly<{
    baseColorFactor?: readonly [number, number, number, number];
    metallicFactor?: number;
    roughnessFactor?: number;
  }>;
  alphaMode?: 'OPAQUE' | 'MASK' | 'BLEND';
  doubleSided?: boolean;
}>;

/** One lowered part: a Replicad shape with its name and material. @public */
export type SolidcraftShape = { shape: AnyShape; name?: string; material?: SolidcraftMaterial };

/** A lowered model, the value a Replicad `main` returns. @public */
export type SolidcraftModel = { shapes: SolidcraftShape[] };
