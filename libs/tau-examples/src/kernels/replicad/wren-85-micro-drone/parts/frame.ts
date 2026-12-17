import { draw, drawEllipse, drawRoundedRectangle, makeBox, makeCylinder, type Shape3D, type Sketch } from 'replicad';
import { fuselageSolid } from '../lib/fuselage.js';
import {
  battery,
  board,
  bodyHalfWidth,
  boardHalfWidth,
  body,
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
} from '../lib/params.js';

const span = 200;
const floorZ = -(body.depth - body.wall);
const boardTopZ = board.bottomZ + board.thickness;

/** Everything above `z`, as a tool for trimming a solid to its lower part. */
const above = (z: number): Shape3D => makeBox([-span, -span, z], [span, span, span]);

/** Duct ring: one revolved section with a bellmouth lip that thins to the exit. */
const ductRing = (): Shape3D => {
  const { innerRadius, lipRadius, exitRadius, topZ, bottomZ } = duct;
  const apex = (innerRadius + lipRadius) / 2;
  return draw([innerRadius, bottomZ])
    .vLineTo(topZ - 3.2)
    .cubicBezierCurveTo([apex, topZ], [innerRadius, topZ - 1.4], [innerRadius + 0.2, topZ])
    .cubicBezierCurveTo([lipRadius, topZ - 1.8], [lipRadius - 0.3, topZ], [lipRadius, topZ - 0.8])
    .cubicBezierCurveTo([exitRadius, bottomZ], [lipRadius, topZ - 6], [exitRadius, bottomZ + 5])
    .close()
    .sketchOnPlane('XZ')
    .revolve() as Shape3D;
};

/** Motor cup: a socket the can presses into, closed by a rounded foot with a lead hole. */
const motorCup = (): Shape3D => {
  const outer = motor.canRadius + duct.cupWall;
  const seatZ = motor.canTopZ - motor.canLength;
  return draw([motor.canRadius, duct.cupTopZ])
    .hLineTo(outer)
    .vLineTo(duct.cupBottomZ + 2.8)
    .cubicBezierCurveTo([2.4, duct.cupBottomZ], [outer, duct.cupBottomZ + 1], [3.9, duct.cupBottomZ])
    .hLineTo(1.2)
    .vLineTo(seatZ)
    .hLineTo(motor.canRadius)
    .close()
    .sketchOnPlane('XZ')
    .revolve() as Shape3D;
};

/** One streamlined strut from the cup to the duct wall, along +X. */
const strut = (): Shape3D => {
  const from = motor.canRadius + 0.4;
  const to = duct.innerRadius + 0.4;
  return (drawEllipse(duct.strutHalfHeight, duct.strutHalfThickness).rotate(90).sketchOnPlane('YZ', from) as Sketch)
    .extrude(to - from)
    .translateZ(duct.strutZ);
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
  const ringRadius = duct.innerRadius + 0.55;
  const wallPoint = (x: number): Point => [x, bodyHalfWidth(x) - pylon.embed];
  const ringPoint = (x: number): Point => [x, cy - Math.sqrt(ringRadius ** 2 - (x - cx) ** 2)];
  const aft = Math.max(cx - pylon.halfSpan, body.tailX + 3);
  const fore = Math.min(cx + pylon.halfSpan, body.noseStartX + 8);
  const inside: Point = [(aft + fore) / 2, body.halfWidth];
  // Middle point of a concave blend: the chord's midpoint pushed toward the inside of the web.
  const blendThrough = (from: Point, to: Point): Point => {
    const middle: Point = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2];
    const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
    let normal: Point = [-(to[1] - from[1]) / length, (to[0] - from[0]) / length];
    if (normal[0] * (inside[0] - middle[0]) + normal[1] * (inside[1] - middle[1]) < 0) {
      normal = [-normal[0], -normal[1]];
    }
    return [middle[0] + normal[0] * pylon.blend, middle[1] + normal[1] * pylon.blend];
  };

  const samples = 8;
  let pen = draw(wallPoint(aft));
  for (let index = 1; index <= samples; index += 1) {
    pen = pen.lineTo(wallPoint(aft + ((fore - aft) * index) / samples));
  }
  const foreRing = ringPoint(fore - pylon.setback);
  const aftRing = ringPoint(aft + pylon.setback);
  return (
    pen
      .threePointsArcTo(foreRing, blendThrough(wallPoint(fore), foreRing))
      .threePointsArcTo(aftRing, ringPoint((aft + fore) / 2))
      .threePointsArcTo(wallPoint(aft), blendThrough(aftRing, wallPoint(aft)))
      .close()
      .sketchOnPlane('XY', pylon.bottomZ) as Sketch
  ).extrude(pylon.topZ - pylon.bottomZ);
};

/**
 * Ring, cup, struts and pylon for rotor `id` at (sx, sy). One strut points at the lead hole,
 * so the motor leads run along it from the cup to the wall.
 */
const rotorMount = (id: number, sx: number, sy: number): Shape3D => {
  const cx = sx * motorCentre.x;
  const toward = (Math.atan2(-motorCentre.y + body.halfWidth, leadStation(id) - cx) * 180) / Math.PI;
  const struts = Array.from({ length: duct.strutCount }, (_, index) =>
    strut().rotate(toward + (360 / duct.strutCount) * index, [0, 0, 0], [0, 0, 1]),
  );
  // Built on the +Y side and mirrored, so left and right mounts are exact mirror images.
  const mount = ductRing()
    .fuseAll([motorCup(), ...struts])
    .translate([cx, motorCentre.y, 0])
    .fuse(pylonWeb(sx));
  return sy > 0 ? mount : mount.mirror('XZ');
};

/** Standoff boss with a flared root, on the deck. */
const standoffBoss = (): Shape3D =>
  draw([0, deck.topZ - 0.2])
    .hLineTo(standoff.radius + 0.9)
    .vLineTo(deck.topZ)
    .cubicBezierCurveTo([standoff.radius, deck.topZ + 0.9], [standoff.radius + 0.4, deck.topZ], [standoff.radius, deck.topZ + 0.4])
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
  let tub = fuselageSolid(0).cut(cavity.clone()).cut(above(0));

  // Deck between the battery tunnel and the electronics bay, trimmed to the inner wall.
  const deckSlab = cavity
    .clone()
    .intersect(makeBox([-span, -span, deck.topZ - deck.thickness], [span, span, deck.topZ]));

  // Guide rails keep the cell centred; they stop where the belly starts to rise.
  const railY = battery.width / 2 + battery.clearance;
  const rails = [1, -1].map((side) =>
    makeBox(
      [body.tailX + body.wall - 0.2, side * railY, floorZ - 0.2],
      [tunnel.railNoseX, side * (railY + tunnel.railThickness), floorZ + tunnel.railHeight],
    ),
  );
  const noseStop = makeBox(
    [tunnel.railNoseX - 0.8, -railY, floorZ - 0.2],
    [tunnel.railNoseX, railY, floorZ + tunnel.railHeight],
  );

  const bosses = board.holes.map(({ x, y }) => standoffBoss().translate([x, y, 0]));
  const clips = [snapClip(), snapClip().mirror('XZ')];

  tub = tub.fuseAll([deckSlab, ...rails, noseStop, ...bosses, ...clips]);

  // Rotor mounts fuse through the side walls; the cavity is cut back so no ring metal intrudes.
  tub = tub.fuseAll(motors.map(({ id, sx, sy }) => rotorMount(id, sx, sy)));

  const pilots = board.holes.map(({ x, y }) =>
    makeCylinder(standoff.pilotDiameter / 2, standoff.pilotDepth, [x, y, board.bottomZ - standoff.pilotDepth]),
  );

  // Tail: the cell slides in under the deck; the connectors look out above it.
  const tunnelMouth = (
    drawRoundedRectangle(2 * railY, deck.topZ - deck.thickness - floorZ, 1.2).sketchOnPlane('YZ', body.tailX - 1) as Sketch
  )
    .extrude(body.wall + 2)
    .translateZ((deck.topZ - deck.thickness + floorZ) / 2);
  const connectorWindow = (
    drawRoundedRectangle(2 * tailWindow.halfWidth, tailWindow.topZ - tailWindow.bottomZ, tailWindow.radius).sketchOnPlane(
      'YZ',
      body.tailX - 1,
    ) as Sketch
  )
    .extrude(body.wall + 2)
    .translateZ((tailWindow.topZ + tailWindow.bottomZ) / 2);

  // Belly: a finger window to push the cell out, and two slots that free the latch tongue.
  const { fingerWindow, latchWidth, latchLength } = tunnel;
  const window = (
    drawRoundedRectangle(fingerWindow.length, fingerWindow.width, fingerWindow.width / 2 - 0.01).sketchOnPlane(
      'XY',
      -body.depth - 1,
    ) as Sketch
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
    const ductInner = motorCentre.y - Math.sqrt(duct.innerRadius ** 2 - dx ** 2);
    const inner = bodyHalfWidth(x) - body.wall - 0.6;
    const outer = ductInner + 0.6;
    return makeCylinder(leadHole.radius, outer - inner, [x, sy * inner, leadHole.z], [0, sy, 0]);
  });

  tub = tub.cutAll([...pilots, tunnelMouth, connectorWindow, window, ...latchSlots, ...leadHoles]);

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
  ).extrude(-(latchWidth - 0.8));

  return tub.fuse(barb);
}

export default function main() {
  return [{ shape: buildFrame(), name: 'frame', color: '#eceef1', roughness: 0.55 }];
}
