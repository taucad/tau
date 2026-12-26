/**
 * PBR looks for SolidCraft's metals. The engine's material library gives a body a colour but no metallic response, so
 * a metal part would render as plastic. Colours are the library's own.
 */

type MetalLook = Readonly<{ name: string; color: readonly [number, number, number]; roughness: number }>;

const steel: MetalLook = { name: 'Steel', color: [158, 164, 172], roughness: 0.4 };
const stainlessSteel: MetalLook = { name: 'Stainless Steel', color: [186, 191, 198], roughness: 0.3 };
const aluminum: MetalLook = { name: 'Aluminum', color: [204, 208, 214], roughness: 0.3 };

/** Metals by the names upstream's client takes, in lower case. Steel, aluminum and copper use upstream's PBR finishes. */
const metals: ReadonlyMap<string, MetalLook> = new Map([
  ['steel', steel],
  ['stainless steel', stainlessSteel],
  ['stainless', stainlessSteel],
  ['aluminum', aluminum],
  ['aluminium', aluminum],
  ['brass', { name: 'Brass', color: [208, 172, 88], roughness: 0.3 }],
  ['copper', { name: 'Copper', color: [204, 122, 80], roughness: 0.25 }],
  ['titanium', { name: 'Titanium', color: [150, 148, 158], roughness: 0.4 }],
  ['cast iron', { name: 'Cast Iron', color: [104, 104, 110], roughness: 0.65 }],
]);

/**
 * The engine command that gives a metal body its PBR look.
 * @param body - The body's name.
 * @param material - The material name the part was written with.
 * @returns Parameters of `appearance.assign`, or `undefined` when the material is not a metal.
 */
export function metalLook(body: string, material: string | undefined): Record<string, unknown> | undefined {
  const look = metals.get(material?.toLowerCase() ?? '');
  return (
    look && {
      bodies: [body],
      name: look.name,
      color: [...look.color],
      // eslint-disable-next-line @typescript-eslint/naming-convention -- the engine's parameter name.
      pbr: { metallic: 1, roughness: look.roughness, dielectric_ior: 1.5 },
    }
  );
}
