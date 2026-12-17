import {
  draw,
  drawRoundedRectangle,
  makeBox,
  makeCylinder,
  type Shape3D,
  type Sketch,
} from 'replicad';
import { aboveSheer, fuselageSolid } from '../lib/fuselage.js';
import {
  battery,
  board,
  bodyHalfWidth,
  boardHalfWidth,
  body,
  cellWindow,
  clip,
  deck,
  duct,
  leadHole,
  motor,
  motorCentre,
  motors,
  pylon,
  standoff,
  tailWindow,
  tunnel,
  vane,
} from '../lib/params.js';

const span = 200;
const floorZ = -(body.depth - body.wall);
const boardTopZ = board.bottomZ + board.thickness;

/**
 * Duct wall: an aerofoil section revolved about the motor axis. Reading up the inside, a
 * diffuser, a parallel throat across the blade tips and a quarter-ellipse bellmouth; then over
 * the lip crest and down a convex outer skin to a 0.6 mm trailing edge.
 */
const ductRing = (): Shape3D => {
  const {
    innerRadius,
    exitInnerRadius,
    lipRadius,
    crestRadius,
    exitRadius,
    topZ,
    bottomZ,
    throatTopZ,
    throatBottomZ,
  } = duct;
  return draw([exitInnerRadius, bottomZ])
    .cubicBezierCurveTo(
      [innerRadius, throatBottomZ],
      [exitInnerRadius - 0.1, bottomZ + 3.4],
      [innerRadius, throatBottomZ - 3],
    )
    .vLineTo(throatTopZ)
    .cubicBezierCurveTo(
      [crestRadius, topZ],
      [innerRadius, throatTopZ + 2],
      [crestRadius - 0.8, topZ],
    )
    .cubicBezierCurveTo(
      [lipRadius, topZ - 2.6],
      [crestRadius + 0.75, topZ],
      [lipRadius, topZ - 1.3],
    )
    .cubicBezierCurveTo(
      [exitRadius, bottomZ],
      [lipRadius, topZ - 7.6],
      [exitRadius + 0.3, bottomZ + 4.6],
    )
    .close()
    .sketchOnPlane('XZ')
    .revolve() as Shape3D;
};

/** The duct's outer skin as a solid of revolution: the envelope the vane tips are trimmed to. */
const ductEnvelope = (): Shape3D => {
  const { lipRadius, exitRadius, topZ, bottomZ } = duct;
  const inset = 0.25;
  return draw([0, bottomZ - 6])
    .hLineTo(exitRadius - inset)
    .vLineTo(bottomZ)
    .cubicBezierCurveTo(
      [lipRadius - inset, topZ - 2.6],
      [exitRadius + 0.3 - inset, bottomZ + 4.6],
      [lipRadius - inset, topZ - 7.6],
    )
    .vLineTo(topZ)
    .hLineTo(0)
    .close()
    .sketchOnPlane('XZ')
    .revolve() as Shape3D;
};

/** Motor cup: a socket the can presses into, with a rounded rim and a rounded foot that carries a lead hole. */
const motorCup = (): Shape3D => {
  const outer = motor.canRadius + duct.cupWall;
  const seatZ = motor.canTopZ - motor.canLength;
  return draw([motor.canRadius, duct.cupTopZ - 0.3])
    .lineTo([motor.canRadius + 0.3, duct.cupTopZ])
    .hLineTo(outer - 0.55)
    .cubicBezierCurveTo(
      [outer, duct.cupTopZ - 0.55],
      [outer - 0.25, duct.cupTopZ],
      [outer, duct.cupTopZ - 0.25],
    )
    .vLineTo(duct.cupBottomZ + 3.4)
    .cubicBezierCurveTo(
      [2.4, duct.cupBottomZ],
      [outer, duct.cupBottomZ + 1.2],
      [4.1, duct.cupBottomZ],
    )
    .hLineTo(1.2)
    .vLineTo(seatZ)
    .hLineTo(motor.canRadius)
    .close()
    .sketchOnPlane('XZ')
    .revolve() as Shape3D;
};

/**
 * One vane section in the YZ plane at `radius` along +X: a symmetric aerofoil with its rounded
 * leading edge up, facing the propeller, its greatest thickness at 30 % of the chord and a
 * 0.4 mm trailing edge. Every station has the same five edges, so the loft pairs them directly.
 */
const vaneSection = (
  { radius, topZ, bottomZ, thickness, lean }: (typeof vane.stations)[number],
  hand: number,
): Sketch => {
  const chord = topZ - bottomZ;
  const half = thickness / 2;
  const edge = 0.2;
  const crest = topZ - 0.3 * chord;
  return draw([edge, bottomZ])
    .cubicBezierCurveTo(
      [half, crest],
      [edge + 0.1, bottomZ + 0.3 * chord],
      [half, crest - 0.22 * chord],
    )
    .cubicBezierCurveTo(
      [0, topZ],
      [half, crest + 0.2 * chord],
      [0.62 * half, topZ],
    )
    .cubicBezierCurveTo(
      [-half, crest],
      [-0.62 * half, topZ],
      [-half, crest + 0.2 * chord],
    )
    .cubicBezierCurveTo(
      [-edge, bottomZ],
      [-half, crest - 0.22 * chord],
      [-edge - 0.1, bottomZ + 0.3 * chord],
    )
    .close()
    .translate(hand * lean, 0)
    .sketchOnPlane('YZ', radius) as Sketch;
};

/**
 * One stator vane along +X, lofted through its stations: a deep root that runs down the cup like
 * a gusset, a slender mid-span and a tip that thickens into the duct wall, so both ends blend in
 * without a fillet pass. `hand` (+1 or -1) is the side the tip leans to.
 */
const statorVane = (hand: number): Shape3D => {
  const [first, ...rest] = vane.stations.map((station) =>
    vaneSection(station, hand),
  ) as [Sketch, ...Sketch[]];
  return first.loftWith(rest, { ruled: false });
};

/** Where motor `id`'s leads cross the side wall: at the station of its solder pads on the board. */
const leadStation = (id: number): number => {
  const pads = board.motorPads.find((entry) => entry.id === id);
  if (!pads) {
    throw new Error(`No motor pads for motor ${id}.`);
  }
  return pads.x;
};

/**
 * Pylon web between a duct and the fuselage, drawn in plan for the +Y side: it follows the
 * fuselage mould line on one side and the duct ring on the other, and its two ends sweep in
 * with concave arcs so the duct grows out of the body instead of touching it along a line.
 */
const pylonWeb = (sx: number): Shape3D => {
  type Point = [number, number];
  const cx = sx * motorCentre.x;
  const cy = motorCentre.y;
  const ringRadius = duct.exitInnerRadius + 0.3;
  const wallPoint = (x: number): Point => [x, bodyHalfWidth(x) - pylon.embed];
  const ringPoint = (x: number): Point => [
    x,
    cy - Math.sqrt(ringRadius ** 2 - (x - cx) ** 2),
  ];
  const aft = Math.max(cx - pylon.halfSpan, body.tailX + 3);
  const fore = Math.min(cx + pylon.halfSpan, body.noseStartX + 8);
  const inside: Point = [(aft + fore) / 2, body.halfWidth];
  // Middle point of a concave blend from the wall at `wall` to the ring at `ring`: the chord's
  // midpoint pushed toward the inside of the web. The push is capped so the arc leaves the wall
  // inside the corner between the chord and the wall line; a deeper arc would cross the wall
  // edge of this profile and the web's two flat faces would not be valid.
  const blendThrough = (wall: Point, ring: Point, along: Point): Point => {
    const chord: Point = [ring[0] - wall[0], ring[1] - wall[1]];
    const length = Math.hypot(chord[0], chord[1]);
    const middle: Point = [(wall[0] + ring[0]) / 2, (wall[1] + ring[1]) / 2];
    let normal: Point = [-chord[1] / length, chord[0] / length];
    if (
      normal[0] * (inside[0] - middle[0]) +
        normal[1] * (inside[1] - middle[1]) <
      0
    ) {
      normal = [-normal[0], -normal[1]];
    }
    const wallLine: Point = [along[0] - wall[0], along[1] - wall[1]];
    const corner = Math.acos(
      (chord[0] * wallLine[0] + chord[1] * wallLine[1]) /
        (length * Math.hypot(wallLine[0], wallLine[1])),
    );
    const sagitta = Math.min(
      pylon.blend,
      0.7 * (length / 2) * Math.tan(corner / 2),
    );
    return [middle[0] + normal[0] * sagitta, middle[1] + normal[1] * sagitta];
  };

  const samples = 8;
  const step = (fore - aft) / samples;
  let pen = draw(wallPoint(aft));
  for (let index = 1; index <= samples; index += 1) {
    pen = pen.lineTo(wallPoint(aft + step * index));
  }
  const foreRing = ringPoint(fore - pylon.setback);
  const aftRing = ringPoint(aft + pylon.setback);
  return (
    pen
      .threePointsArcTo(
        foreRing,
        blendThrough(wallPoint(fore), foreRing, wallPoint(fore - step)),
      )
      .threePointsArcTo(aftRing, ringPoint((aft + fore) / 2))
      .threePointsArcTo(
        wallPoint(aft),
        blendThrough(wallPoint(aft), aftRing, wallPoint(aft + step)),
      )
      .close()
      .sketchOnPlane('XY', pylon.bottomZ) as Sketch
  ).extrude(pylon.topZ - pylon.bottomZ);
};

/**
 * Ring, cup, vanes and pylon for rotor `id` at (sx, sy), built on the +Y side. One vane points
 * at the lead hole, so the motor leads run along it from the cup to the wall. The vanes lean
 * with the propeller's rotation; mirroring the mount to the -Y side reverses both together.
 */
const rotorMount = (id: number, sx: number, sy: number): Shape3D => {
  const cx = sx * motorCentre.x;
  const toward =
    (Math.atan2(-motorCentre.y + body.halfWidth, leadStation(id) - cx) * 180) /
    Math.PI;
  const envelope = ductEnvelope();
  const vanes = Array.from({ length: vane.count }, (_, index) =>
    statorVane(-sx)
      .intersect(envelope.clone())
      .rotate(toward + (360 / vane.count) * index, [0, 0, 0], [0, 0, 1]),
  );
  // The seam edge of each revolved body is turned to face the middle of the airframe.
  const seam = (Math.atan2(-motorCentre.y, -cx) * 180) / Math.PI;
  const inboard = (revolved: Shape3D): Shape3D =>
    revolved.rotate(seam, [0, 0, 0], [0, 0, 1]);
  const mount = inboard(ductRing())
    .fuseAll([inboard(motorCup()), ...vanes])
    .translate([cx, motorCentre.y, 0])
    .fuse(pylonWeb(sx));
  return sy > 0 ? mount : mount.mirror('XZ');
};

/** Standoff boss with a flared root, on the deck. */
const standoffBoss = (): Shape3D =>
  draw([0, deck.topZ - 0.2])
    .hLineTo(standoff.radius + 0.9)
    .vLineTo(deck.topZ)
    .cubicBezierCurveTo(
      [standoff.radius, deck.topZ + 0.9],
      [standoff.radius + 0.4, deck.topZ],
      [standoff.radius, deck.topZ + 0.4],
    )
    .vLineTo(board.bottomZ)
    .hLineTo(0)
    .close()
    .sketchOnPlane('XZ')
    .revolve() as Shape3D;

/** Snap clip on the +Y side: a cantilever with a lead-in ramp and a flat catch over the board. */
const snapClip = (): Shape3D => {
  const edge = boardHalfWidth(board.clipNotch.x) - board.clipNotch.depth;
  const inner = edge + clip.gap;
  const outer = inner + clip.thickness;
  const nose = edge - clip.hook;
  const catchZ = boardTopZ + 0.05;
  const topZ = catchZ + clip.rise;
  return (
    draw([inner, deck.topZ - 0.2])
      .hLineTo(outer)
      .vLineTo(topZ)
      .hLineTo(inner + 0.2)
      .lineTo([nose, catchZ + 0.45])
      .vLineTo(catchZ)
      .hLineTo(inner)
      .close()
      .sketchOnPlane('YZ', board.clipNotch.x - clip.width / 2) as Sketch
  ).extrude(clip.width);
};

/** Lower shell: fuselage tub with deck, standoffs, clips, battery tunnel and the four rotor mounts. */
export function buildFrame(): Shape3D {
  const cavity = fuselageSolid(body.wall);

  // Primary form: the mould line with the four rotor mounts grown out of it, opened along the
  // sheer line and hollowed. Cutting the cavity last also trims the duct lips flush with the inner wall.
  let tub = fuselageSolid(0)
    .fuseAll(motors.map(({ id, sx, sy }) => rotorMount(id, sx, sy)))
    .cut(aboveSheer())
    .cut(cavity.clone());

  // Deck between the battery tunnel and the electronics bay, trimmed to the inner wall.
  const deckSlab = cavity.intersect(
    makeBox(
      [-span, -span, deck.topZ - deck.thickness],
      [span, span, deck.topZ],
    ),
  );

  // Guide rails keep the cell centred. They end at a stop the cell's nose slides up to, placed
  // so the cell sits between it and the tail latch with the tunnel's clearance.
  const railY = battery.width / 2 + battery.clearance;
  const stopX = battery.tailX + battery.length + battery.clearance;
  const rails = [1, -1].map((side) =>
    makeBox(
      [body.tailX + body.wall - 0.2, side * railY, floorZ - 0.2],
      [
        stopX + tunnel.stopThickness,
        side * (railY + tunnel.railThickness),
        floorZ + tunnel.railHeight,
      ],
    ),
  );
  const noseStop = makeBox(
    [stopX, -railY, floorZ - 0.2],
    [stopX + tunnel.stopThickness, railY, floorZ + tunnel.railHeight],
  );

  const bosses = board.holes.map(({ x, y }) =>
    standoffBoss().translate([x, y, 0]),
  );
  const clips = [snapClip(), snapClip().mirror('XZ')];

  tub = tub.fuseAll([deckSlab, ...rails, noseStop, ...bosses, ...clips]);

  const pilots = board.holes.map(({ x, y }) =>
    makeCylinder(standoff.pilotDiameter / 2, standoff.pilotDepth, [
      x,
      y,
      board.bottomZ - standoff.pilotDepth,
    ]),
  );

  // Tail: the cell slides in under the deck; the connectors look out above it.
  const tunnelMouth = (
    drawRoundedRectangle(
      2 * railY,
      deck.topZ - deck.thickness - floorZ,
      1.2,
    ).sketchOnPlane('YZ', body.tailX - 1) as Sketch
  )
    .extrude(body.wall + 2)
    .translateZ((deck.topZ - deck.thickness + floorZ) / 2);
  const connectorWindow = (
    drawRoundedRectangle(
      2 * tailWindow.halfWidth,
      tailWindow.topZ - tailWindow.bottomZ,
      tailWindow.radius,
    ).sketchOnPlane('YZ', body.tailX - 1) as Sketch
  )
    .extrude(body.wall + 2)
    .translateZ((tailWindow.topZ + tailWindow.bottomZ) / 2);

  // Belly: a finger window to push the cell out, and two slots that free the latch tongue.
  const { fingerWindow, latchWidth, latchLength } = tunnel;
  const window = (
    drawRoundedRectangle(
      fingerWindow.length,
      fingerWindow.width,
      fingerWindow.width / 2 - 0.01,
    ).sketchOnPlane('XY', -body.depth - 1) as Sketch
  )
    .extrude(body.wall + 2)
    .translateX(fingerWindow.x);
  const latchSlots = [1, -1].map((side) =>
    makeBox(
      [body.tailX - 1, side * (latchWidth / 2), -body.depth - 1],
      [body.tailX + latchLength, side * (latchWidth / 2 + 0.8), floorZ + 0.3],
    ),
  );

  // Lead holes: each motor's wires leave its duct through the pylon and side wall, under the board beside their pads.
  const leadHoles = motors.map(({ id, sx, sy }) => {
    const x = leadStation(id);
    const dx = x - sx * motorCentre.x;
    const ductInner =
      motorCentre.y - Math.sqrt(duct.innerRadius ** 2 - dx ** 2);
    const inner = bodyHalfWidth(x) - body.wall - 0.6;
    const outer = ductInner + 0.6;
    return makeCylinder(
      leadHole.radius,
      outer - inner,
      [x, sy * inner, leadHole.z],
      [0, sy, 0],
    );
  });

  // Cell windows: a slot through each side wall between the pylons shows the cell and lets it shed heat.
  const cellWindows = [1, -1].map((side) => {
    const slot = (
      drawRoundedRectangle(
        cellWindow.length,
        cellWindow.height,
        cellWindow.height / 2 - 0.01,
      ).sketchOnPlane('XZ', -(railY + tunnel.railThickness + 0.3)) as Sketch
    )
      .extrude(-(body.halfWidth - railY))
      .translate([cellWindow.x, 0, cellWindow.z]);
    return side > 0 ? slot : slot.mirror('XZ');
  });

  tub = tub.cutAll([
    ...pilots,
    tunnelMouth,
    connectorWindow,
    window,
    ...latchSlots,
    ...leadHoles,
    ...cellWindows,
  ]);

  // Latch barb: stands proud of the tunnel floor just aft of the cell.
  const barbX = battery.tailX;
  const barb = (
    draw([barbX - 1.4, floorZ - body.wall])
      .lineTo([barbX - 1.4, floorZ + 0.4])
      .lineTo([barbX - 0.9, floorZ + tunnel.latchBarb])
      .lineTo([barbX - 0.05, floorZ + tunnel.latchBarb])
      .lineTo([barbX - 0.05, floorZ])
      .lineTo([body.tailX + 0.2, floorZ])
      .lineTo([body.tailX + 0.2, floorZ - body.wall])
      .close()
      .sketchOnPlane('XZ', -(latchWidth / 2 - 0.4)) as Sketch
  ).extrude(latchWidth - 0.8);

  return tub.fuse(barb);
}

export default function main() {
  return [
    { shape: buildFrame(), name: 'frame', color: '#eceef1', roughness: 0.55 },
  ];
}
