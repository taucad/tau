/* Imports nothing, so `scripts/write-share-cards.mts` can read it outside Vite. */

/**
 * The Community showcase, in display order: the strongest builtins only. Starter and
 * toy models stay in `@taucad/tau-examples` and remain reachable by their `/s/builtin~` link.
 */
export const communityLocators = [
  'replicad.wren-85-micro-drone',
  'replicad.kestrel-240-quadcopter',
  'replicad.v8-engine',
  'replicad.bench-vise',
  'replicad.turbofan',
  'openscad.arq5-racing-quadcopter',
  'replicad.six-axis-arm',
  'replicad.heat-exchanger',
  'replicad.worm-gear-system',
  'replicad.standing-fan',
  'replicad.spur-gearbox',
  'replicad.planetary-gear-system',
  'replicad.wheelbarrow',
  'replicad.copper-lampshade',
  'openscad.cyber-chess-set',
  'jscad.planetary-gear-system',
  'openscad.dollhouse',
  'replicad.gridfinity-box',
  'openscad.fluted-vase',
  'replicad.cycloidal-gear',
  'replicad.wavy-vase',
] as const;

/** The Community example that leads the unfiltered first page, spanning two columns and rows. */
export const featuredCommunityLocator: (typeof communityLocators)[number] = 'replicad.wren-85-micro-drone';

/**
 * The eight showcase models on the Community page's link preview, in tray order. Picked for variety: the first eight in
 * display order hold three quadcopters.
 */
export const communityCardLocators = [
  'replicad.wren-85-micro-drone',
  'replicad.v8-engine',
  'replicad.bench-vise',
  'replicad.turbofan',
  'replicad.six-axis-arm',
  'replicad.heat-exchanger',
  'replicad.planetary-gear-system',
  'openscad.cyber-chess-set',
] as const satisfies ReadonlyArray<(typeof communityLocators)[number]>;
