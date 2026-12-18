import {
  draw,
  drawRoundedRectangle,
  makeBox,
  makeCylinder,
  type Shape3D,
  type Sketch,
} from 'replicad';
import { aboveSeam, fuselageSolid } from '../lib/fuselage.js';
import {
  battery,
  board,
  bodyHalfWidth,
  body,
  deck,
  duct,
  leadHole,
  leadSlot,
  motor,
  motorCentre,
  motors,
  print,
  rail,
  sleeve,
  tunnel,
} from '../lib/params.js';

/**
 * `printAids` turns the frame into its print file: it adds the four sacrificial posts the motor
 * sleeves are printed on, which twist off after printing, and lays the frame upside down with
 * its seam face on the build plate at Z = 0.
 */
export const defaultParams = { printAids: false };

type Point = [number, number];

const span = 200;
const floorZ = -(body.depth - body.wall);
const deckBottomZ = deck.topZ - deck.thickness;
const sleeveRadius = motor.canRadius + sleeve.wall;

/** How far the duct profiles run above the seam before the seam cut trims them flat. */
const overrun = 1;

/**
 * The duct's inner line in the (radius, Z) half-plane, from above the seam down to the throat:
 * a 45 degree cone and the arc that turns it into the throat. `offset` moves the line outward,
 * which gives the outer line of a wall of that thickness.
 */
const inlet = (
  offset: number,
): { top: Point; cone: Point; arc: Point; throat: Point } => {
  const half = Math.SQRT1_2;
  const radius = duct.blendRadius - offset;
  const centre: Point = [
    duct.innerRadius + duct.blendRadius,
    duct.blendRadius * (1 - Math.SQRT2) - duct.flare,
  ];
  const cone: Point = [centre[0] - radius * half, centre[1] + radius * half];
  const eighth = Math.PI / 8;
  return {
    top: [cone[0] + (overrun - cone[1]), overrun],
    cone,
    arc: [
      centre[0] - radius * Math.cos(eighth),
      centre[1] + radius * Math.sin(eighth),
    ],
    throat: [centre[0] - radius, centre[1]],
  };
};

/**
 * The diffuser from the throat to the exit as one cubic Bezier: its end point and two handles,
 * drawn down the duct. It leaves the throat tangent to it.
 * A curve, not a cone, also keeps the tessellator honest: it meshes a cone from its boundary
 * alone, and the struts that pierce this face would be joined by chords across the bore.
 */
const diffuser = (offset: number): [Point, Point, Point] => {
  const throatRadius = duct.innerRadius + offset;
  const exit: Point = [duct.exitInnerRadius + offset, duct.bottomZ];
  const third = (duct.throatBottomZ - duct.bottomZ) / 3;
  const leave: Point = [throatRadius, duct.throatBottomZ - third];
  const arrive: Point = [exit[0] - 0.12, exit[1] + third];
  return [exit, leave, arrive];
};

/**
 * One duct as a solid of revolution out to its outer skin, bore and all. The wall is one skin
 * of constant thickness: printed from the seam, it leaves the plate as a 45 degree cone, turns
 * into the throat across the blade tips and opens a little to the exit. `ductBore` then clears
 * the inside, so the wall's inner face is cut once and never laid over a face already there.
 */
const ductBody = (): Shape3D => {
  const outer = inlet(duct.wall);
  return draw([0, overrun])
    .lineTo(outer.top)
    .lineTo(outer.cone)
    .threePointsArcTo(outer.throat, outer.arc)
    .vLineTo(duct.throatBottomZ)
    .cubicBezierCurveTo(...diffuser(duct.wall))
    .hLineTo(0)
    .close()
    .sketchOnPlane('XZ')
    .revolve();
};

/** The air inside one duct, as a solid of revolution: the tool that keeps its bore clear. */
const ductBore = (): Shape3D => {
  const inner = inlet(0);
  return draw([0, overrun])
    .lineTo(inner.top)
    .lineTo(inner.cone)
    .threePointsArcTo(inner.throat, inner.arc)
    .vLineTo(duct.throatBottomZ)
    .cubicBezierCurveTo(...diffuser(0))
    .vLineTo(duct.bottomZ - overrun)
    .hLineTo(0)
    .close()
    .sketchOnPlane('XZ')
    .revolve();
};

/**
 * Motor sleeve about the motor axis: a tube that grips the top of the can under a lip that
 * covers the can's shoulder. The propeller pulls the motor up against the lip. Both ends are
 * chamfered, the top so it leaves its post cleanly and the bottom as a lead-in for the can.
 */
const motorSleeve = (): Shape3D => {
  const edge = 0.3;
  const tube = draw([sleeve.lipInnerRadius, sleeve.topZ])
    .hLineTo(sleeveRadius - edge)
    .lineTo([sleeveRadius, sleeve.topZ - edge])
    .vLineTo(sleeve.bottomZ + edge)
    .lineTo([sleeveRadius - edge, sleeve.bottomZ])
    .hLineTo(motor.canRadius + edge)
    .lineTo([motor.canRadius, sleeve.bottomZ + edge])
    .vLineTo(motor.canTopZ)
    .hLineTo(sleeve.lipInnerRadius)
    .close()
    .sketchOnPlane('XZ')
    .revolve();
  // The slot stops short of the lip, which stays a closed ring.
  const slot = makeBox(
    [0, -sleeve.slot / 2, sleeve.bottomZ - 1],
    [sleeveRadius + 1, sleeve.slot / 2, motor.canTopZ - 1.2],
  );
  return tube.cut(slot);
};

/**
 * One strut along +X from the sleeve to the duct wall. It is printed as a bridge: its first
 * layer is one extrusion line laid from the wall to the sleeve's lip, and the section widens
 * at 45 degrees from that land to its full thickness, then tapers to the trailing edge.
 */
const strut = (): Shape3D => {
  const { thickness, landWidth, bottomZ } = sleeve.strut;
  const half = thickness / 2;
  const land = landWidth / 2;
  const topZ = motor.canTopZ;
  const shoulder = topZ - (half - land);
  const from = motor.canRadius + 0.4;
  const to = duct.innerRadius + 0.6;
  return (
    draw([-land, topZ])
      .hLineTo(land)
      .lineTo([half, shoulder])
      .vLineTo(bottomZ + 1.2)
      .lineTo([land, bottomZ])
      .hLineTo(-land)
      .lineTo([-half, bottomZ + 1.2])
      .vLineTo(shoulder)
      .close()
      .sketchOnPlane('YZ', from) as Sketch
  ).extrude(to - from);
};

/**
 * Sacrificial post under one sleeve. It stands on the build plate inside the duct and stops one
 * layer short of the sleeve's lip, so the lip is laid on it and the post twists off afterwards.
 */
const sleevePost = (): Shape3D => {
  const topZ = sleeve.topZ + print.supportGap;
  const inner = sleeveRadius - 0.8;
  return draw([sleeveRadius, 0])
    .vLineTo(topZ)
    .hLineTo(sleeve.lipInnerRadius)
    .lineTo([inner, topZ + (inner - sleeve.lipInnerRadius)])
    .vLineTo(0)
    .close()
    .sketchOnPlane('XZ')
    .revolve();
};

/**
 * Sleeve and struts for a rotor on the +Y side, about the motor axis. One strut points at the
 * fuselage, so the motor's leads run along it to the lead hole; the sleeve's slot faces outboard.
 */
const rotorHub = (): Shape3D => {
  const inboard = -90;
  const struts = Array.from({ length: sleeve.strut.count }, (_, index) =>
    strut().rotate(
      inboard + (360 / sleeve.strut.count) * index,
      [0, 0, 0],
      [0, 0, 1],
    ),
  );
  return motorSleeve()
    .rotate(inboard + 180, [0, 0, 0], [0, 0, 1])
    .fuseAll(struts);
};

/** A shape built for the +Y side, on the side `sy` names. */
const onSide = (shape: Shape3D, sy: number): Shape3D =>
  sy > 0 ? shape : (shape.mirror('XZ') as Shape3D);

/**
 * Root that fuses one duct to the fuselage, for the +Y side: the crevice between the duct wall
 * and the side wall, filled for `rootHalfSpan` either side of the motor axis. It starts inside
 * the side wall and ends inside the duct wall, so neither fuse is tangent.
 */
const ductRoot = (sx: number): Shape3D => {
  const cx = sx * motorCentre.x;
  const aft = cx - duct.rootHalfSpan;
  const fore = cx + duct.rootHalfSpan;
  const inner = Math.min(bodyHalfWidth(aft), bodyHalfWidth(fore)) - 0.6;
  const outer =
    motorCentre.y -
    Math.sqrt((duct.innerRadius + duct.wall / 2) ** 2 - duct.rootHalfSpan ** 2);
  return makeBox([aft, inner, duct.bottomZ], [fore, outer, overrun]);
};

/** Web the fore and aft ducts of the +Y side share, between their two bores. */
const sharedWeb = (): Shape3D =>
  makeBox(
    [-2 * duct.webHalfThickness, motorCentre.y - 7, duct.bottomZ],
    [2 * duct.webHalfThickness, motorCentre.y + 7, overrun],
  );

/** Lower shell: fuselage tub with deck, board rails, battery tunnel and the four ducted rotor mounts. */
export function buildFrame(p: Partial<typeof defaultParams> = {}): Shape3D {
  const { printAids } = { ...defaultParams, ...p };
  const mould = fuselageSolid(0);
  const cavity = fuselageSolid(body.wall, true);
  const place = (shape: Shape3D, sx: number, sy: number): Shape3D =>
    onSide(shape.translate([sx * motorCentre.x, motorCentre.y, 0]), sy);

  // Primary form: the mould line with the four ducts grown out of it and parted at the seam.
  let tub = mould
    .clone()
    .fuseAll([
      ...motors.map(({ sx, sy }) => place(ductBody(), sx, sy)),
      ...motors.map(({ sx, sy }) => onSide(ductRoot(sx), sy)),
      sharedWeb(),
      sharedWeb().mirror('XZ') as Shape3D,
    ])
    .cut(aboveSeam());

  // Each bore is cleared of its neighbour's inlet and of the roots, but never of the fuselage
  // or of the web it shares, so the inlet cone stops flat against both.
  const bores = motors.map(({ sx, sy }) => {
    const { webHalfThickness } = duct;
    const ownSide = makeBox(
      [sx > 0 ? webHalfThickness : -span, -span, -span],
      [sx > 0 ? span : -webHalfThickness, span, span],
    );
    return place(ductBore(), sx, sy).intersect(ownSide).cut(mould.clone());
  });
  tub = tub.cutAll(bores).cut(cavity.clone());

  // Deck between the battery tunnel and the electronics bay, trimmed to the inner wall and
  // slotted beside each lead hole.
  const leadX = (sx: number): number => sx * (motorCentre.x - leadHole.offset);
  const leadSlots = motors.map(({ sx, sy }) =>
    makeBox(
      [
        leadX(sx) - leadSlot.length / 2,
        sy * (body.halfWidth - body.wall - leadSlot.width),
        deckBottomZ - 1,
      ],
      [leadX(sx) + leadSlot.length / 2, sy * body.halfWidth, deck.topZ + 1],
    ),
  );
  const deckSlab = cavity
    .intersect(makeBox([-span, -span, deckBottomZ], [span, span, deck.topZ]))
    .cutAll(leadSlots);

  // The board rests on a rail under each pair of holes. Printed upside down, a rail is a
  // bridge from wall to wall, and the bosses stand on it up to the deck.
  const railStations = [...new Set(board.holes.map(({ x }) => x))];
  const rails = railStations.map((x) =>
    cavity.intersect(
      makeBox(
        [x - rail.width / 2, -span, board.bottomZ - rail.thickness],
        [x + rail.width / 2, span, board.bottomZ],
      ),
    ),
  );
  const bosses = board.holes.map(({ x, y }) =>
    makeCylinder(
      rail.bossRadius,
      board.bottomZ - rail.thickness - deck.topZ + 0.4,
      [x, y, deck.topZ - 0.2],
    ),
  );

  // Fins under the deck pinch the sides of the cell. Each has a lead-in on its tail end.
  const { fin } = tunnel;
  const finInner = battery.width / 2 - fin.interference;
  const fins = fin.stations.flatMap((x) =>
    [1, -1].map((side) =>
      onSide(
        (
          draw([x, finInner + 0.5])
            .lineTo([x + 1.2, finInner])
            .lineTo([x + fin.length, finInner])
            .lineTo([x + fin.length, finInner + fin.thickness])
            .lineTo([x, finInner + fin.thickness])
            .close()
            .sketchOnPlane('XY', deckBottomZ + 0.2) as Sketch
        ).extrude(-(fin.height + 0.2)),
        side,
      ),
    ),
  );

  // The cell's nose slides up to a bulkhead under the deck.
  const stopX = battery.tailX + battery.length + battery.clearance;
  const noseStop = cavity.intersect(
    makeBox(
      [stopX, -span, -span],
      [stopX + tunnel.stopThickness, span, deckBottomZ + 0.2],
    ),
  );

  tub = tub.fuseAll([
    deckSlab,
    ...rails,
    ...bosses,
    ...fins,
    noseStop,
    ...motors.map(({ sx, sy }) => place(rotorHub(), sx, sy)),
  ]);

  const pilots = board.holes.map(({ x, y }) =>
    makeCylinder(rail.pilotDiameter / 2, rail.pilotDepth + 1, [
      x,
      y,
      board.bottomZ - rail.pilotDepth,
    ]),
  );

  // Tail: the cell slides in under the deck.
  const tunnelMouth = (
    drawRoundedRectangle(
      battery.width + 2 * battery.clearance,
      deckBottomZ - floorZ,
      2,
    ).sketchOnPlane('YZ', body.tailX - 1) as Sketch
  )
    .extrude(body.wall + 2)
    .translateZ((deckBottomZ + floorZ) / 2);

  // Belly: a window to push the cell out by, which also lets it shed heat.
  const { fingerWindow } = tunnel;
  const window = (
    drawRoundedRectangle(
      fingerWindow.length,
      fingerWindow.width,
      fingerWindow.width / 2 - 0.01,
    ).sketchOnPlane('XY', -body.depth - 1) as Sketch
  )
    .extrude(body.wall + 2)
    .translateX(fingerWindow.x);

  // Lead holes: each motor's wires run along its inboard strut, through the duct and the side
  // wall beside it, into the tunnel beside the cell, and up through the deck slot to their pads.
  const leadHoles = motors.map(({ sx, sy }) => {
    const reach = Math.sqrt(duct.innerRadius ** 2 - leadHole.offset ** 2);
    const from = body.halfWidth - body.wall - 2.6;
    const to = motorCentre.y - reach + 0.8;
    return onSide(
      makeCylinder(
        leadHole.radius,
        to - from,
        [leadX(sx), from, leadHole.z],
        [0, 1, 0],
      ),
      sy,
    );
  });

  tub = tub.cutAll([...pilots, tunnelMouth, window, ...leadHoles]);

  return printAids
    ? tub.fuseAll(motors.map(({ sx, sy }) => place(sleevePost(), sx, sy)))
    : tub;
}

export default function main(p: Partial<typeof defaultParams> = {}) {
  const frame = buildFrame(p);
  const shape = p.printAids ? frame.rotate(180, [0, 0, 0], [1, 0, 0]) : frame;
  return [{ shape, name: 'frame', color: '#eceef1', roughness: 0.55 }];
}
