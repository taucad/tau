/**
 * Wren 85 shared dimensions, in millimetres.
 *
 * This module is plain data and arithmetic with no kernel import, so the
 * Replicad parts and the tscircuit board read the same numbers: the board
 * outline, its mounting holes and the fuselage rails cannot drift apart.
 *
 * Frame: +X is the nose, +Y is the left side, +Z is up. Z = 0 is the seam
 * between the lower shell and the canopy. It is also the top face of the
 * board, the inlet plane of the four ducts and the build plate for both
 * printed shells.
 */

/**
 * Process the two shells are designed for: fused-filament printing with a 0.4 mm nozzle.
 * Each shell prints with its seam face on the build plate, so the lower shell is printed
 * upside down. Every dimension below that is a wall is a whole number of `lineWidth`.
 */
export const print = {
  nozzle: 0.4,
  lineWidth: 0.4,
  layerHeight: 0.2,
  /** Steepest unsupported surface, measured from the build plate. */
  overhangLimitDegrees: 45,
  /** Longest unsupported bridge in either shell: the electronics deck, wall to wall. */
  bridgeLimit: 22,
  /** Gap between a sacrificial post and the motor sleeve it carries: one layer. */
  supportGap: 0.2,
} as const;

/** Motor axes sit at (±x, ±y): a 47.4 × 70.6 mm wide-X layout with an 85.0 mm diagonal. */
export const motorCentre = { x: 23.7, y: 35.3 } as const;

/** Betaflight motor order with props-in rotation, seen from above. */
export const motors = [
  { id: 1, name: 'rear-right', sx: -1, sy: -1, rotation: 'CW' },
  { id: 2, name: 'front-right', sx: 1, sy: -1, rotation: 'CCW' },
  { id: 3, name: 'rear-left', sx: -1, sy: 1, rotation: 'CCW' },
  { id: 4, name: 'front-left', sx: 1, sy: 1, rotation: 'CW' },
] as const;

/** 45 mm three-blade propeller pressed on a 1.0 mm shaft (Gemfan 45mm-3 class). */
export const propeller = {
  radius: 22.5,
  blades: 3,
  hubRadius: 2.7,
  hubBottomZ: -8.6,
  hubTopZ: -3,
  planeZ: -5.8,
  bore: 1,
  /** Geometric pitch, mm per revolution: 1.5 in. */
  pitch: 38.1,
} as const;

/** 8.5 × 20 mm coreless brushed motor ("8520"). */
export const motor = {
  canRadius: 4.25,
  canLength: 20,
  canTopZ: -9.8,
  shaftRadius: 0.5,
  shaftTipZ: -4,
} as const;

/**
 * Duct around each propeller, fused to the lower shell. Its wall is one constant-thickness
 * skin revolved about the motor axis: a 45 degree inlet cone that leaves the build plate,
 * an arc into a parallel throat across the blade tips, and a short diffuser.
 */
export const duct = {
  /** Throat radius at the propeller plane: 0.6 mm of tip clearance. */
  innerRadius: 23.1,
  /** Inner radius at the exit, a 3 degree half-angle diffuser. */
  exitInnerRadius: 23.4,
  /** Two extrusion lines. */
  wall: 0.8,
  /** Radial depth of the inlet cone and blend above the throat. */
  flare: 2,
  /** Radius of the arc that turns the inlet cone into the throat. */
  blendRadius: 3,
  topZ: 0,
  bottomZ: -13.4,
  /** The parallel throat ends here, below the blade tips. */
  throatBottomZ: -8,
  /** Half-thickness of the web the fore and aft ducts of one side share. */
  webHalfThickness: 0.5,
  /** How far along the fuselage, either side of the motor axis, the duct is fused to it. */
  rootHalfSpan: 8.5,
} as const;

/**
 * Motor sleeve and the three struts that hang it in the duct. The sleeve grips the top of the
 * can; a lip over the can's shoulder takes the propeller's pull. The motor goes in from below.
 */
export const sleeve = {
  wall: 1.2,
  /** The lip's top face, clear of the propeller hub. */
  topZ: -9,
  bottomZ: -18.8,
  /** Inner radius of the lip, clear of the motor's bearing boss. */
  lipInnerRadius: 2.8,
  /** Slot down one side, so the sleeve clamps the can instead of needing an exact bore. */
  slot: 0.8,
  strut: {
    count: 3,
    /** Three extrusion lines. */
    thickness: 1.2,
    /** The flat the strut's first bridged layer is laid on. */
    landWidth: 0.4,
    bottomZ: -13,
  },
} as const;

/** Fuselage mould line. */
export const body = {
  tailX: -36,
  noseX: 42,
  /** Station where the elliptical nose begins in plan. */
  noseStartX: 22,
  /** Station where the belly starts to rise toward the nose. */
  bellyNoseStartX: 25,
  /** Station of the canopy crown. */
  crownX: -2,
  /** Station where the boat-tail taper ends. */
  tailBlendX: -22,
  halfWidth: 12,
  tailHalfWidth: 11.3,
  /** Depth of the lower shell below the seam. */
  depth: 13.6,
  /** Canopy crown height above the seam, at its highest station. */
  crown: 8,
  /** Canopy height above the seam at the tail. */
  tailCrown: 6.4,
  /** Lower shell wall: three extrusion lines. */
  wall: 1.2,
  /** Canopy wall: two extrusion lines. */
  canopyWall: 0.8,
  /** The two bilges of the cross-section are quarter-ellipses: `bilgeRun` wide and `bilgeRise` tall. */
  bilgeRun: 5,
  bilgeRise: 6.5,
  /** The canopy's two shoulders are quarter-ellipses too, under a flat roof. */
  shoulderRun: 5,
  shoulderRise: 5.2,
  /** The cavity of each shell stops this far short of the nose, which leaves a solid bumper. */
  noseBlock: 4,
} as const;

/** Electronics deck: battery tunnel below, board above. */
export const deck = { topZ: -3.4, thickness: 1 } as const;

/**
 * 1S 450 mAh LiHV cell with a BT2.0 plug (BETAFPV: 62 × 15.5 × 6.7 mm, 12.7 g). Retailers list
 * the same cell at up to 7.5 mm thick, so the tunnel is sized for that and pinches the cell's sides.
 */
export const battery = {
  length: 62,
  width: 15.5,
  height: 6.7,
  /** Clearance under the cell and at its nose. */
  clearance: 0.3,
  /** The cell stands 1.5 mm proud of the tail so it can be gripped. */
  tailX: -37.5,
} as const;

/** Flight-controller board. Its top face is the seam plane. */
export const board = {
  thickness: 1,
  /** Bottom face, resting on the two rails. */
  bottomZ: -1,
  tailX: -33.6,
  noseX: 34,
  /** Station where the board's elliptical nose begins. */
  noseStartX: 13,
  /** Gap between the board edge and the inner wall. */
  edgeClearance: 0.35,
  /** M2 clearance holes. */
  holeDiameter: 2.2,
  /** A 35 x 14 mm pattern, clear of the tail connector and of the motor pads. */
  holes: [
    { x: -17, y: 7 },
    { x: -17, y: -7 },
    { x: 18, y: 7 },
    { x: 18, y: -7 },
  ],
  /** USB-C receptacle on the tail edge, by the centre of its footprint. */
  usb: { x: -30.2, y: 4.4 },
  /** The two solder pads for the cell pigtail, positive then negative, on the top face. */
  batteryPads: [
    { x: -24.4, y: -3.7 },
    { x: -24.4, y: -7.5 },
  ],
  /**
   * Motor solder pads on the underside, by motor id. Each pair sits beside the slot the deck
   * opens for that motor's leads.
   */
  motorPads: [
    { id: 1, x: -22.4, y: -8.2 },
    { id: 2, x: 22.4, y: -6.6 },
    { id: 3, x: -22.4, y: 8.2 },
    { id: 4, x: 22.4, y: 6.6 },
  ],
} as const;

/** Body envelope of the USB-C receptacle, as its datasheet sizes it. */
export const connectors = {
  usb: { length: 7.35, width: 8.94, height: 3.26 },
} as const;

/**
 * BT2.0 plug pair: the pigtail's plug lying on the tail of the board, mated with the cell's plug
 * behind it. No drawing is published for the BT2.0 housing; this is an envelope taken from
 * product photographs, used for clearance only.
 */
export const batteryPlug = {
  length: 18,
  width: 6.4,
  height: 4.6,
  /** Forward end of the pair, on the board. */
  frontX: -26.5,
  y: -5.6,
} as const;

/** Hole through the duct and side wall beside each motor's inboard strut, into the battery tunnel. */
export const leadHole = { radius: 1, z: -11.6, offset: 2.2 } as const;

/** Slot through the deck above each lead hole, so the leads reach the underside of the board. */
export const leadSlot = { length: 3.2, width: 2 } as const;

/**
 * Rail across the electronics bay under each pair of board holes. The board rests on the rails,
 * and a boss under each hole carries the pilot for an M2 thread-forming screw. The pilot is
 * blind, so a screw can never reach the cell in the tunnel below.
 */
export const rail = {
  /** As wide as a boss, so no boss overhangs its rail. */
  width: 4.2,
  thickness: 1.2,
  bossRadius: 2.1,
  pilotDiameter: 1.6,
  pilotDepth: 3,
} as const;

/**
 * M2 x 8 pan-head thread-forming screw. Each one clamps a canopy post and the board to a rail.
 */
export const screw = {
  diameter: 2,
  /** Thread root. The shank is modelled at this diameter; the crests bite 0.2 mm into the pilot wall. */
  rootDiameter: 1.5,
  length: 8,
  headRadius: 1.9,
  headHeight: 1.3,
} as const;

/** Post inside the canopy over each board hole. The screw head seats in a pocket on top of it. */
export const canopyPost = {
  radius: 2.6,
  holeDiameter: 2.3,
  /** Height of the screw seat above the seam. */
  seatZ: 4.2,
  pocketRadius: 2.2,
} as const;

/** Battery tunnel under the deck: 8.0 mm from the floor to the deck's underside. */
export const tunnel = {
  /** Fins under the deck that pinch the sides of the cell. Each is a short cantilever. */
  fin: {
    thickness: 0.8,
    length: 5,
    height: 4.6,
    /** How far each fin presses into the cell's side seam. */
    interference: 0.1,
    stations: [-27, -7, 13],
  },
  /** Thickness of the bulkhead the cell's nose slides up to. */
  stopThickness: 1.2,
  fingerWindow: { x: -6, length: 30, width: 9 },
} as const;

/** Notch in the canopy tail for the USB-C plug and the cell's leads. */
export const tailWindow = {
  halfWidth: 9.4,
  topZ: 5,
  radius: 1,
} as const;

const smoothstep = (u: number): number => {
  const t = Math.min(1, Math.max(0, u));
  return t * t * (3 - 2 * t);
};

/** Outer half-width of the fuselage planform at station x. */
export const bodyHalfWidth = (x: number): number => {
  if (x >= body.noseStartX) {
    const u = Math.min(
      1,
      (x - body.noseStartX) / (body.noseX - body.noseStartX),
    );
    return body.halfWidth * Math.sqrt(Math.max(0, 1 - u * u));
  }
  const taper = smoothstep(
    (body.tailBlendX - x) / (body.tailBlendX - body.tailX),
  );
  return body.halfWidth - (body.halfWidth - body.tailHalfWidth) * taper;
};

/** Canopy height above the seam at station x. */
export const bodyCrown = (x: number): number => {
  if (x <= body.crownX) {
    const rise = smoothstep((x - body.tailX) / (body.crownX - body.tailX));
    return body.tailCrown + (body.crown - body.tailCrown) * rise;
  }
  const u = Math.min(1, (x - body.crownX) / (body.noseX - body.crownX));
  return body.crown * Math.sqrt(Math.max(0, 1 - u ** 2.4));
};

/** Belly depth below the seam at station x. */
export const bodyDepth = (x: number): number => {
  if (x <= body.bellyNoseStartX) {
    return body.depth;
  }
  const u = Math.min(
    1,
    (x - body.bellyNoseStartX) / (body.noseX - body.bellyNoseStartX),
  );
  return body.depth * Math.sqrt(Math.max(0, 1 - u * u));
};

/** Half-width of the board at station x: the inner wall less the edge clearance, closed by an elliptical nose. */
export const boardHalfWidth = (x: number): number => {
  const wall = bodyHalfWidth(x) - body.wall - board.edgeClearance;
  if (x <= board.noseStartX) {
    return wall;
  }
  const straight =
    bodyHalfWidth(board.noseStartX) - body.wall - board.edgeClearance;
  const u = Math.min(
    1,
    (x - board.noseStartX) / (board.noseX - board.noseStartX),
  );
  return Math.min(wall, straight * Math.sqrt(Math.max(0, 1 - u * u)));
};

/**
 * Board outline as a closed polygon, counter-clockwise from the tail-right corner.
 * The tscircuit `<board outline>` and the Replicad board blank both use these points.
 */
export const boardOutline = (
  noseSegments = 28,
  tailSegments = 6,
): Array<{ x: number; y: number }> => {
  const { tailX, noseX, noseStartX } = board;
  const round = (value: number): number => Math.round(value * 1000) / 1000;
  const right: Array<{ x: number; y: number }> = [];
  for (let index = 0; index <= tailSegments; index += 1) {
    const x = tailX + ((body.tailBlendX - tailX) * index) / tailSegments;
    right.push({ x, y: -boardHalfWidth(x) });
  }
  for (let index = 0; index < noseSegments; index += 1) {
    // Cosine spacing packs points where the nose curves hardest.
    const u = Math.sin((Math.PI / 2) * (index / noseSegments));
    const x = noseStartX + (noseX - noseStartX) * u;
    right.push({ x, y: -boardHalfWidth(x) });
  }
  const left = right.map(({ x, y }) => ({ x, y: -y })).reverse();
  return [...right, { x: noseX, y: 0 }, ...left].map(({ x, y }) => ({
    x: round(x),
    y: round(y),
  }));
};
