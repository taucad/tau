/**
 * How engineering materials look, by the id that a model names them with. Colours are linear, as glTF and USD have them.
 * Kernels whose models can say what they are made of share this table, so that a part looks the same from any of them.
 */

/** A picture that a surface can have. @public */
export type MaterialPicture = 'oak' | 'carbon' | 'terrazzo';

/** The surface of a material. @public */
export type MaterialLook = Readonly<{
  /** Linear red, green and blue. */
  color: readonly [number, number, number];
  opacity: number;
  metalness: number;
  roughness: number;
  /** A picture that covers 100 mm of the surface, multiplied by its tint. */
  picture?: Readonly<{ name: MaterialPicture; tint: readonly [number, number, number] }>;
}>;

/** One material. @public */
export type EngineeringMaterial = Readonly<{ id: string; name: string; look: MaterialLook }>;

/** The materials, metals first. @public */
export const engineeringMaterials: readonly EngineeringMaterial[] = [
  {
    id: 'aluminium-6061-t6',
    name: 'Aluminium 6061',
    look: { color: [0.8, 0.82, 0.84], opacity: 1, metalness: 1, roughness: 0.35 },
  },
  { id: 'steel-s235', name: 'Steel', look: { color: [0.55, 0.55, 0.56], opacity: 1, metalness: 1, roughness: 0.35 } },
  {
    id: 'stainless-304',
    name: 'Stainless steel',
    look: { color: [0.65, 0.64, 0.62], opacity: 1, metalness: 1, roughness: 0.25 },
  },
  { id: 'brass-c360', name: 'Brass', look: { color: [0.8, 0.55, 0.18], opacity: 1, metalness: 1, roughness: 0.3 } },
  { id: 'copper-c110', name: 'Copper', look: { color: [0.85, 0.42, 0.25], opacity: 1, metalness: 1, roughness: 0.35 } },
  {
    id: 'aluminium-7075-t6',
    name: 'Aluminium 7075',
    look: { color: [0.78, 0.8, 0.82], opacity: 1, metalness: 1, roughness: 0.35 },
  },
  {
    id: 'aluminium-5052-h32',
    name: 'Aluminium sheet 5052',
    look: { color: [0.78, 0.8, 0.82], opacity: 1, metalness: 1, roughness: 0.35 },
  },
  {
    id: 'aluminium-3004-h19',
    name: 'Drinks can aluminium',
    look: { color: [0.78, 0.8, 0.82], opacity: 1, metalness: 1, roughness: 0.35 },
  },
  {
    id: 'aluminium-a380',
    name: 'Die-cast aluminium',
    look: { color: [0.58, 0.6, 0.62], opacity: 1, metalness: 1, roughness: 0.6 },
  },
  {
    id: 'zinc-zamak-3',
    name: 'Die-cast zinc',
    look: { color: [0.6, 0.62, 0.65], opacity: 1, metalness: 1, roughness: 0.45 },
  },
  {
    id: 'titanium-6al-4v',
    name: 'Titanium',
    look: { color: [0.5, 0.48, 0.45], opacity: 1, metalness: 1, roughness: 0.4 },
  },
  {
    id: 'cast-iron-gjl-250',
    name: 'Cast iron',
    look: { color: [0.07, 0.07, 0.075], opacity: 1, metalness: 0.6, roughness: 0.75 },
  },
  {
    id: 'steel-12-9',
    name: 'Screw steel 12.9',
    look: { color: [0.4, 0.4, 0.41], opacity: 1, metalness: 1, roughness: 0.4 },
  },
  {
    id: 'steel-chrome-vanadium',
    name: 'Chrome vanadium steel',
    look: { color: [0.6, 0.6, 0.62], opacity: 1, metalness: 1, roughness: 0.25 },
  },
  { id: 'bronze-c932', name: 'Bronze', look: { color: [0.6, 0.35, 0.14], opacity: 1, metalness: 1, roughness: 0.4 } },
  {
    id: 'phosphor-bronze-c510',
    name: 'Phosphor bronze',
    look: { color: [0.68, 0.38, 0.18], opacity: 1, metalness: 1, roughness: 0.35 },
  },
  {
    id: 'nickel-silver-c752',
    name: 'Nickel silver',
    look: { color: [0.62, 0.6, 0.54], opacity: 1, metalness: 1, roughness: 0.3 },
  },
  {
    id: 'cupronickel',
    name: 'Cupronickel',
    look: { color: [0.62, 0.59, 0.55], opacity: 1, metalness: 1, roughness: 0.3 },
  },
  { id: 'gold', name: 'Gold', look: { color: [0.91, 0.62, 0.2], opacity: 1, metalness: 1, roughness: 0.2 } },
  { id: 'silver', name: 'Silver', look: { color: [0.9, 0.89, 0.86], opacity: 1, metalness: 1, roughness: 0.2 } },
  { id: 'lead', name: 'Lead', look: { color: [0.25, 0.26, 0.28], opacity: 1, metalness: 1, roughness: 0.6 } },
  {
    id: 'magnet-n42',
    name: 'Neodymium magnet',
    look: { color: [0.7, 0.7, 0.71], opacity: 1, metalness: 1, roughness: 0.25 },
  },
  {
    id: 'magnet-ferrite-y30',
    name: 'Ferrite magnet',
    look: { color: [0.06, 0.06, 0.065], opacity: 1, metalness: 0, roughness: 0.7 },
  },
  { id: 'pla', name: 'PLA', look: { color: [0.8, 0.8, 0.78], opacity: 1, metalness: 0, roughness: 0.5 } },
  { id: 'petg', name: 'PETG', look: { color: [0.75, 0.78, 0.8], opacity: 1, metalness: 0, roughness: 0.35 } },
  { id: 'abs', name: 'ABS', look: { color: [0.7, 0.7, 0.68], opacity: 1, metalness: 0, roughness: 0.5 } },
  { id: 'pvc', name: 'PVC', look: { color: [0.8, 0.8, 0.8], opacity: 1, metalness: 0, roughness: 0.4 } },
  { id: 'nylon-6', name: 'Nylon', look: { color: [0.78, 0.76, 0.68], opacity: 1, metalness: 0, roughness: 0.5 } },
  { id: 'nylon-12', name: 'Printed nylon', look: { color: [0.3, 0.3, 0.3], opacity: 1, metalness: 0, roughness: 0.8 } },
  {
    id: 'polycarbonate',
    name: 'Polycarbonate',
    look: { color: [0.78, 0.84, 0.86], opacity: 0.35, metalness: 0, roughness: 0.1 },
  },
  { id: 'acrylic', name: 'Acrylic', look: { color: [0.78, 0.84, 0.86], opacity: 0.35, metalness: 0, roughness: 0.05 } },
  { id: 'acetal', name: 'Acetal', look: { color: [0.8, 0.8, 0.78], opacity: 1, metalness: 0, roughness: 0.4 } },
  {
    id: 'polypropylene',
    name: 'Polypropylene',
    look: { color: [0.75, 0.75, 0.74], opacity: 1, metalness: 0, roughness: 0.5 },
  },
  { id: 'hdpe', name: 'HDPE', look: { color: [0.78, 0.78, 0.77], opacity: 1, metalness: 0, roughness: 0.55 } },
  { id: 'resin', name: 'Printed resin', look: { color: [0.22, 0.23, 0.24], opacity: 1, metalness: 0, roughness: 0.4 } },
  {
    id: 'carbon-fibre',
    name: 'Carbon fibre',
    look: {
      color: [0.06, 0.06, 0.065],
      opacity: 1,
      metalness: 0,
      roughness: 0.25,
      picture: { name: 'carbon', tint: [1, 1, 1] },
    },
  },
  { id: 'fr4', name: 'FR-4', look: { color: [0.03, 0.16, 0.06], opacity: 1, metalness: 0, roughness: 0.4 } },
  { id: 'silicone', name: 'Silicone', look: { color: [0.6, 0.6, 0.58], opacity: 1, metalness: 0, roughness: 0.75 } },
  {
    id: 'tpu-95a',
    name: 'Flexible TPU',
    look: { color: [0.05, 0.05, 0.055], opacity: 1, metalness: 0, roughness: 0.6 },
  },
  { id: 'rubber', name: 'Rubber', look: { color: [0.02, 0.02, 0.022], opacity: 1, metalness: 0, roughness: 0.85 } },
  {
    id: 'oak',
    name: 'Oak',
    look: {
      color: [0.48, 0.27, 0.1],
      opacity: 1,
      metalness: 0,
      roughness: 0.6,
      picture: { name: 'oak', tint: [1, 1, 1] },
    },
  },
  {
    id: 'walnut',
    name: 'Walnut',
    look: {
      color: [0.15, 0.07, 0.03],
      opacity: 1,
      metalness: 0,
      roughness: 0.5,
      picture: { name: 'oak', tint: [0.36, 0.22, 0.15] },
    },
  },
  { id: 'beech', name: 'Beech', look: { color: [0.56, 0.36, 0.2], opacity: 1, metalness: 0, roughness: 0.6 } },
  { id: 'maple', name: 'Maple', look: { color: [0.66, 0.48, 0.3], opacity: 1, metalness: 0, roughness: 0.6 } },
  { id: 'cherry', name: 'Cherry', look: { color: [0.4, 0.18, 0.08], opacity: 1, metalness: 0, roughness: 0.6 } },
  { id: 'birch', name: 'Birch', look: { color: [0.65, 0.48, 0.3], opacity: 1, metalness: 0, roughness: 0.6 } },
  { id: 'ash', name: 'Ash', look: { color: [0.62, 0.46, 0.3], opacity: 1, metalness: 0, roughness: 0.6 } },
  { id: 'basswood', name: 'Basswood', look: { color: [0.68, 0.53, 0.36], opacity: 1, metalness: 0, roughness: 0.6 } },
  { id: 'pine', name: 'Pine', look: { color: [0.66, 0.44, 0.22], opacity: 1, metalness: 0, roughness: 0.6 } },
  { id: 'cedar', name: 'Cedar', look: { color: [0.45, 0.22, 0.11], opacity: 1, metalness: 0, roughness: 0.6 } },
  { id: 'spruce', name: 'Spruce', look: { color: [0.68, 0.5, 0.31], opacity: 1, metalness: 0, roughness: 0.6 } },
  { id: 'cork', name: 'Cork', look: { color: [0.45, 0.28, 0.15], opacity: 1, metalness: 0, roughness: 0.9 } },
  { id: 'cardboard', name: 'Cardboard', look: { color: [0.42, 0.27, 0.14], opacity: 1, metalness: 0, roughness: 0.9 } },
  { id: 'glass', name: 'Glass', look: { color: [0.74, 0.82, 0.84], opacity: 0.25, metalness: 0, roughness: 0.05 } },
  {
    id: 'glass-aluminosilicate',
    name: 'Phone glass',
    look: { color: [0.74, 0.82, 0.84], opacity: 0.25, metalness: 0, roughness: 0.05 },
  },
  {
    id: 'glass-borosilicate',
    name: 'Heatproof glass',
    look: { color: [0.78, 0.84, 0.85], opacity: 0.25, metalness: 0, roughness: 0.05 },
  },
  { id: 'stoneware', name: 'Stoneware', look: { color: [0.6, 0.55, 0.47], opacity: 1, metalness: 0, roughness: 0.25 } },
  {
    id: 'porcelain',
    name: 'Porcelain',
    look: { color: [0.85, 0.85, 0.83], opacity: 1, metalness: 0, roughness: 0.15 },
  },
  { id: 'concrete', name: 'Concrete', look: { color: [0.4, 0.39, 0.37], opacity: 1, metalness: 0, roughness: 0.9 } },
  { id: 'granite', name: 'Granite', look: { color: [0.3, 0.29, 0.28], opacity: 1, metalness: 0, roughness: 0.4 } },
  { id: 'marble', name: 'Marble', look: { color: [0.8, 0.79, 0.77], opacity: 1, metalness: 0, roughness: 0.2 } },
  {
    id: 'terrazzo',
    name: 'Terrazzo',
    look: {
      color: [0.6, 0.57, 0.52],
      opacity: 1,
      metalness: 0,
      roughness: 0.35,
      picture: { name: 'terrazzo', tint: [1, 1, 1] },
    },
  },
  { id: 'eva-foam', name: 'EVA foam', look: { color: [0.05, 0.05, 0.055], opacity: 1, metalness: 0, roughness: 0.95 } },
  {
    id: 'polyurethane-foam',
    name: 'Soft foam',
    look: { color: [0.86, 0.72, 0.3], opacity: 1, metalness: 0, roughness: 0.95 },
  },
  { id: 'leather', name: 'Leather', look: { color: [0.25, 0.11, 0.05], opacity: 1, metalness: 0, roughness: 0.7 } },
  { id: 'bone', name: 'Bone', look: { color: [0.76, 0.68, 0.54], opacity: 1, metalness: 0, roughness: 0.6 } },
  { id: 'tendon', name: 'Tendon', look: { color: [0.78, 0.68, 0.6], opacity: 1, metalness: 0, roughness: 0.4 } },
  {
    id: 'chocolate',
    name: 'Milk chocolate',
    look: { color: [0.1, 0.035, 0.013], opacity: 1, metalness: 0, roughness: 0.45 },
  },
];

const byId = new Map(engineeringMaterials.map((material) => [material.id, material]));

/**
 * Find a material.
 *
 * @param id - Its id, such as `aluminium-6061-t6`.
 * @returns The material, or `undefined` when there is none of that id.
 * @public
 */
export const engineeringMaterial = (id: string): EngineeringMaterial | undefined => byId.get(id);
