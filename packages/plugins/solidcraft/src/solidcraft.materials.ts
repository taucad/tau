/**
 * SolidCraft material names as glTF physically based (metallic-roughness) materials. A `<part material="PETG">`
 * renders with the matching entry; an object in its place is used as a glTF material as written.
 */

import type { SolidcraftMaterial as Material } from '#solidcraft.types.js';

type Pbr = Readonly<{ color: [number, number, number]; metallic: number; roughness: number; opacity?: number }>;

/** Linear-space base colours and surface values for SolidCraft's common materials. */
const library: Readonly<Record<string, Readonly<{ name: string } & Pbr>>> = {
  steel: { name: 'Steel', color: [0.56, 0.57, 0.58], metallic: 1, roughness: 0.35 },
  'stainless steel': { name: 'Stainless steel', color: [0.66, 0.66, 0.65], metallic: 1, roughness: 0.25 },
  aluminum: { name: 'Aluminum', color: [0.91, 0.92, 0.92], metallic: 1, roughness: 0.3 },
  aluminium: { name: 'Aluminum', color: [0.91, 0.92, 0.92], metallic: 1, roughness: 0.3 },
  brass: { name: 'Brass', color: [0.91, 0.78, 0.42], metallic: 1, roughness: 0.3 },
  copper: { name: 'Copper', color: [0.955, 0.638, 0.538], metallic: 1, roughness: 0.25 },
  bronze: { name: 'Bronze', color: [0.8, 0.5, 0.25], metallic: 1, roughness: 0.35 },
  titanium: { name: 'Titanium', color: [0.54, 0.5, 0.45], metallic: 1, roughness: 0.4 },
  iron: { name: 'Cast iron', color: [0.33, 0.33, 0.33], metallic: 1, roughness: 0.6 },
  gold: { name: 'Gold', color: [1, 0.77, 0.34], metallic: 1, roughness: 0.2 },
  pla: { name: 'PLA', color: [0.85, 0.85, 0.85], metallic: 0, roughness: 0.55 },
  petg: { name: 'PETG', color: [0.2, 0.45, 0.75], metallic: 0, roughness: 0.3 },
  abs: { name: 'ABS', color: [0.12, 0.12, 0.12], metallic: 0, roughness: 0.6 },
  asa: { name: 'ASA', color: [0.9, 0.9, 0.88], metallic: 0, roughness: 0.6 },
  nylon: { name: 'Nylon', color: [0.92, 0.9, 0.84], metallic: 0, roughness: 0.65 },
  tpu: { name: 'TPU', color: [0.1, 0.1, 0.1], metallic: 0, roughness: 0.85 },
  resin: { name: 'Resin', color: [0.75, 0.75, 0.78], metallic: 0, roughness: 0.25 },
  polycarbonate: { name: 'Polycarbonate', color: [0.9, 0.93, 0.95], metallic: 0, roughness: 0.1, opacity: 0.6 },
  acrylic: { name: 'Acrylic', color: [0.95, 0.97, 1], metallic: 0, roughness: 0.05, opacity: 0.4 },
  glass: { name: 'Glass', color: [0.95, 0.97, 1], metallic: 0, roughness: 0.05, opacity: 0.3 },
  rubber: { name: 'Rubber', color: [0.05, 0.05, 0.05], metallic: 0, roughness: 0.9 },
  wood: { name: 'Wood', color: [0.5, 0.32, 0.17], metallic: 0, roughness: 0.75 },
  carbon: { name: 'Carbon fiber', color: [0.04, 0.04, 0.045], metallic: 0, roughness: 0.35 },
};

/** The material names {@link resolveMaterial} knows, for messages and docs. */
export const solidcraftMaterialNames: readonly string[] = [...new Set(Object.values(library).map(({ name }) => name))];

const toMaterial = ({ name, color, metallic, roughness, opacity }: Readonly<{ name: string } & Pbr>): Material => ({
  name,
  pbrMetallicRoughness: {
    baseColorFactor: [color[0], color[1], color[2], opacity ?? 1],
    metallicFactor: metallic,
    roughnessFactor: roughness,
  },
  ...(opacity === undefined ? {} : { alphaMode: 'BLEND' }),
});

/**
 * A part's `material` prop as a glTF material.
 * @param material - A SolidCraft material name, a glTF material object, or nothing.
 * @returns The material, or `undefined` for none.
 * @throws When a name is not a known material.
 */
export function resolveMaterial(material: unknown): Material | undefined {
  if (material === undefined || material === null) {
    return undefined;
  }
  if (typeof material === 'object') {
    return material as Material;
  }
  if (typeof material !== 'string') {
    throw new TypeError(`material must be a name or a glTF material, not ${typeof material}.`);
  }
  const entry = library[material.trim().toLowerCase()];
  if (!entry) {
    throw new TypeError(`Unknown material "${material}". Known materials: ${solidcraftMaterialNames.join(', ')}.`);
  }
  return toMaterial(entry);
}
