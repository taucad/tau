/**
 * Wren 85 shared dimensions, in millimetres.
 *
 * This module is plain data and arithmetic with no kernel import, so the
 * Replicad parts and the tscircuit board read the same numbers: the board
 * outline, its mounting holes and the fuselage standoffs cannot drift apart.
 *
 * Frame: +X is the nose, +Y is the left side, +Z is up. Z = 0 is the seam
 * between the lower shell and the canopy.
 */

/** Motor axes sit at (±x, ±y): a 51 × 68 mm wide-X layout with an 85.0 mm diagonal. */
export const motorCentre = { x: 25.5, y: 34 } as const;

/** Betaflight motor order with props-in rotation, seen from above. */
export const motors = [
  { id: 1, name: 'rear-right', sx: -1, sy: -1, rotation: 'CW' },
  { id: 2, name: 'front-right', sx: 1, sy: -1, rotation: 'CCW' },
  { id: 3, name: 'rear-left', sx: -1, sy: 1, rotation: 'CCW' },
  { id: 4, name: 'front-left', sx: 1, sy: 1, rotation: 'CW' },
] as const;

/** 40 mm three-blade propeller pressed on a 1.0 mm shaft. */
export const propeller = {
  radius: 20,
  blades: 3,
  hubRadius: 2.7,
  hubBottomZ: -8,
  hubTopZ: -2.4,
  planeZ: -5.2,
  bore: 1,
  /** Geometric pitch, mm per revolution: 1.0 in, the "1610" class of 40 mm whoop propellers. */
  pitch: 25.4,
} as const;

/** 8.5 × 20 mm coreless brushed motor ("8520"). */
export const motor = {
  canRadius: 4.25,
  canLength: 20,
  canTopZ: -9,
  shaftRadius: 0.5,
  shaftTipZ: -3.2,
} as const;

/**
 * Duct around each propeller, fused to the lower shell. Its wall is an aerofoil section revolved
 * about the motor axis: a bellmouth lip, a short parallel throat at the propeller plane and a
 * diffuser that opens to a thin trailing edge.
 */
export const duct = {
  /** Throat radius at the propeller plane: 0.8 mm of tip clearance. */
  innerRadius: 20.8,
  /** Inner radius at the exit, a 3.5 degree half-angle diffuser. */
  exitInnerRadius: 21.3,
  /** Largest outer radius, at the back of the lip. */
  lipRadius: 23.5,
  /** Radius of the lip's crest, where the inlet turns over. */
  crestRadius: 22.2,
  /** Outer radius at the trailing edge, which is 0.6 mm thick. */
  exitRadius: 21.9,
  topZ: -0.4,
  bottomZ: -15,
  /** The parallel throat spans the blade tips. */
  throatTopZ: -4,
  throatBottomZ: -6.6,
  cupWall: 1.05,
  cupTopZ: -10.4,
  cupBottomZ: -30.4,
} as const;

/**
 * Stator vanes that hang the motor cup in the duct: three aerofoil sections lofted from a deep
 * root on the cup to the duct wall. Each row is one loft station: radius from the motor axis,
 * leading edge (top) and trailing edge (bottom) heights, thickness, and the tangential lean that
 * sweeps the vane back so a blade never passes the whole of its span at once.
 */
export const vane = {
  count: 3,
  stations: [
    { radius: 4.5, topZ: -10.8, bottomZ: -18.4, thickness: 2.5, lean: 0 },
    { radius: 7.2, topZ: -11, bottomZ: -15.4, thickness: 1.5, lean: 0.2 },
    { radius: 13, topZ: -11.1, bottomZ: -14.5, thickness: 1.3, lean: 1.1 },
    { radius: 18.6, topZ: -10.8, bottomZ: -14.5, thickness: 1.5, lean: 2.5 },
    { radius: 21.7, topZ: -10.1, bottomZ: -14.7, thickness: 2.4, lean: 3.5 },
  ],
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
  halfWidth: 12.4,
  tailHalfWidth: 11.5,
  /** Depth of the lower shell below the seam. */
  depth: 17.6,
  /** Canopy crown height above the seam, at its highest station. */
  crown: 8.6,
  /** Canopy height above the seam at the tail. */
  tailCrown: 5.2,
  wall: 1.2,
  /** The two bilges of the cross-section are quarter-ellipses: `bilgeRun` wide and `bilgeRise` tall. */
  bilgeRun: 5.2,
  bilgeRise: 8,
  /** Bezier handle length of the canopy arch, as a fraction of its half-width and height: 0.552 is an ellipse. */
  canopyFullness: 0.66,
} as const;

/**
 * Sheer line: the seam between the lower shell and the canopy. It is level from the tail to
 * `riseX`, then sweeps up over the nose, so the lower shell carries the whole bow and the canopy
 * lifts off behind it. The board's nose stops short of the closed part of the bow and drops straight in.
 */
export const sheer = { riseX: 23, endX: 40, endZ: 9.6 } as const;

/** Window through each side wall beside the cell, between the front and rear pylons. */
export const cellWindow = { x: 0, length: 19, height: 4.2, z: -12.7 } as const;

/** Electronics deck: battery tunnel below, board above. */
export const deck = { topZ: -8, thickness: 1 } as const;

/** 1S 450 mAh LiHV cell (BETAFPV BT2.0 450 mAh: 62 × 15.5 × 6.7 mm, 12.7 g). */
export const battery = {
  length: 62,
  width: 15.5,
  height: 6.7,
  /** Clearance all round inside the tunnel. */
  clearance: 0.3,
  /** The cell stands 1.5 mm proud of the tail so it can be gripped. */
  tailX: -37.5,
} as const;

/** Flight-controller board. */
export const board = {
  thickness: 1,
  /** Bottom face, resting on the standoffs. */
  bottomZ: -5,
  tailX: -33.6,
  noseX: 34,
  /** Station where the board's elliptical nose begins. */
  noseStartX: 13,
  /** Gap between the board edge and the inner wall. */
  edgeClearance: 0.5,
  /** M2 clearance holes. */
  holeDiameter: 2.2,
  /** A 40 x 16 mm pattern, clear of the tail connectors. */
  holes: [
    { x: -22, y: 8 },
    { x: -22, y: -8 },
    { x: 18, y: 8 },
    { x: 18, y: -8 },
  ],
  /** Edge notches that the two snap clips drop through. */
  clipNotch: { x: -4.5, length: 6, depth: 1.4 },
  /** Tail-edge connectors, by the centre of their footprint. Both face aft through the tail window. */
  usb: { x: -30.2, y: 4.4 },
  batteryConnector: { x: -30.6, y: -5.4 },
  /**
   * Motor solder pads on the underside, by motor id. Each sits beside the lead hole the shell
   * opens for that motor, so the two leads drop straight from the hole onto their pads.
   */
  motorPads: [
    { id: 1, x: -17.1, y: -8.6 },
    { id: 2, x: 24.1, y: -6.4 },
    { id: 3, x: -17.1, y: 8.6 },
    { id: 4, x: 24.1, y: 6.4 },
  ],
} as const;

/** Body envelopes of the two tail connectors, as their datasheets size them. */
export const connectors = {
  usb: { length: 7.35, width: 8.94, height: 3.26 },
  battery: { length: 7.6, width: 5.9, height: 4.8 },
} as const;

/**
 * PH 2.0 plug on the cell's leads: a grip body, and a nose that seats in the shroud of the
 * board's battery connector with `socketClearance` all round.
 */
export const batteryPlug = {
  length: 6.2,
  width: 5.6,
  height: 4.4,
  noseLength: 2.2,
  noseWidth: 4.6,
  noseHeight: 3.4,
  /** Height of the plug's axis above the board's top face. */
  axisHeight: 2.7,
  socketClearance: 0.05,
} as const;

/** Lead hole through the side wall and duct beside each motor's pads, between the deck and the board. */
export const leadHole = { radius: 1.1, z: -6.5 } as const;

/**
 * Pylon web that ties each duct to the fuselage. In plan it spans `halfSpan` either side of the
 * motor axis; each end meets the ring `setback` short of that and blends in with an arc of
 * sagitta `blend`. `embed` is how far the web sinks into the wall so the fuse is never tangent.
 */
export const pylon = {
  halfSpan: 12.5,
  setback: 2.4,
  blend: 0.7,
  embed: 0.45,
  topZ: -1.6,
  bottomZ: -13.2,
} as const;

/**
 * Standoff boss under each board hole. An M2 thread-forming screw cuts its own thread in the
 * pilot, which is blind so a screw can never reach the cell in the tunnel below.
 */
export const standoff = {
  radius: 2.1,
  pilotDiameter: 1.6,
  pilotDepth: 3.5,
} as const;

/** M2 x 4 pan-head thread-forming screw. */
export const screw = {
  diameter: 2,
  /** Thread root. The shank is modelled at this diameter; the crests bite 0.2 mm into the pilot wall. */
  rootDiameter: 1.5,
  length: 4,
  headRadius: 1.9,
  headHeight: 1.3,
} as const;

/** Snap clip that latches over the board at each edge notch. */
export const clip = {
  width: 4.4,
  thickness: 0.8,
  gap: 0.15,
  hook: 0.6,
  rise: 1.3,
} as const;

/** Guide rails on the tunnel floor, and the tail latch that keeps the cell in. */
export const tunnel = {
  railThickness: 0.8,
  railHeight: 3,
  /** Thickness of the stop across the rails that the cell's nose slides up to. */
  stopThickness: 0.8,
  latchWidth: 8,
  latchLength: 11,
  latchBarb: 1.1,
  fingerWindow: { x: -6, length: 26, width: 9 },
} as const;

/** Opening in the tail above the deck for the USB-C and battery connectors. */
export const tailWindow = {
  halfWidth: 9.6,
  bottomZ: -4.4,
  topZ: 1.6,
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
  const { tailX, noseX, noseStartX, clipNotch } = board;
  const round = (value: number): number => Math.round(value * 1000) / 1000;
  const right: Array<{ x: number; y: number }> = [];
  for (let index = 0; index <= tailSegments; index += 1) {
    const x = tailX + ((body.tailBlendX - tailX) * index) / tailSegments;
    right.push({ x, y: -boardHalfWidth(x) });
  }
  const notchStart = clipNotch.x - clipNotch.length / 2;
  const notchEnd = clipNotch.x + clipNotch.length / 2;
  const edge = boardHalfWidth(clipNotch.x);
  right.push(
    { x: notchStart, y: -edge },
    { x: notchStart, y: -(edge - clipNotch.depth) },
    { x: notchEnd, y: -(edge - clipNotch.depth) },
    { x: notchEnd, y: -edge },
  );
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
