import type { MechanismSource } from '@taucad/kinematics';
import {
  draw,
  drawPolysides,
  drawRoundedRectangle,
  genericSweep,
  makeBox,
  makeCylinder,
  makeHelix,
  type Shape3D,
  type ShapeConfig,
  type Sketch,
} from 'replicad';

export const defaultParams = {
  // How far the jaws are open (mm)
  opening: 55, // [0:1:100]
  // Width of the jaws (mm)
  jawWidth: 125, // [100:1:150]
  // Slide the handle (mm)
  handleOffset: 0, // [-60:1:60]
  // Play between the guides and their bushes (mm)
  guideClearance: 0.1, // [0.05:0.01:0.25]
  // What to show
  component: 'Assembly', // [Assembly:Whole vise, Frame, Carriage, Spindle, Drive nut]
};

// BV-125, mm. X is travel, Y is jaw width, Z is up. See vice.sysml.
const xCylinder = (r: number, x: number, length: number, y = 0, z = 50) =>
  makeCylinder(r, length, [x, y, z], [1, 0, 0]);
const box = (x: number, y: number, z: number, dx: number, dy: number, dz: number) =>
  makeBox([x, y, z], [x + dx, y + dy, z + dz]);
const ring = (ro: number, ri: number, x: number, length: number, y = 0) =>
  xCylinder(ro, x, length, y).cut(xCylinder(ri, x - 1, length + 2, y));

function roundedBlock(x: number, y: number, z: number, dx: number, dy: number, dz: number, r: number) {
  return drawRoundedRectangle(dx, dy, r)
    .sketchOnPlane('XY')
    .extrude(dz)
    .translate([x + dx / 2, y + dy / 2, z]);
}

// Actual helical trapezoid, clipped at both ends; the nut uses the same
// profile with explicit radial and axial running allowance. `runout` stops the
// ridge short of the shank so its crest never meets the equal-radius neck. A
// `shank` joins the plain root first, so the ridge is cut into the bar once.
function thread(length: number, clearance = 0, runout = 0, shank: Shape3D[] = []): Shape3D {
  const root = 8 + clearance;
  const crest = 10 + clearance;
  // The flanks run from the root diameter to the crest. The profile continues
  // them 2.5 mm inside the root cylinder it is fused with: a shallow overlap
  // leaves the helical flank meeting the cylinder at a grazing angle, and OCCT
  // fits that intersection only to 0.05 mm. Inside the root the extension adds
  // no material, so the thread above the root is unchanged.
  const flank = (r: number, z0: number, z1: number) => z0 + ((r - (root - 0.15)) * (z1 - z0)) / (crest - (root - 0.15));
  const inner = root - 2.5;
  const profile = draw([inner, flank(inner, -3.2 - clearance, -2.6 - clearance)])
    .lineTo([crest, -2.6 - clearance])
    .lineTo([crest, -1.4 + clearance])
    .lineTo([inner, flank(inner, -0.8 + clearance, -1.4 + clearance)])
    .close()
    .sketchOnPlane('XZ') as Sketch;
  const ridge = genericSweep(profile.wire, makeHelix(4, length + 4, root, [0, 0, -2]), { frenet: true });
  return makeCylinder(root, length)
    .fuseAll(shank)
    .fuse(ridge.intersect(box(-11, -11, 0, 22, 22, length - runout)));
}

// From the origin along X. Each repeated part is modelled in one place and moved to where it is needed, so that its
// copies are one shape.
function socketScrew(shaftLength: number, headLength: number) {
  const shaft = xCylinder(3, 0, shaftLength, 0, 0);
  const head = xCylinder(5, shaftLength, headLength, 0, 0);
  const socket = drawPolysides(2.5 / Math.cos(Math.PI / 6), 6)
    .sketchOnPlane('YZ')
    .extrude(2.5)
    .translateX(shaftLength + headLength - 2.2);
  return shaft.fuse(head).cut(socket);
}

function resolveParams(input: Partial<typeof defaultParams>) {
  const p = { ...defaultParams, ...input };
  for (const [key, lo, hi] of [
    ['opening', 0, 100],
    ['jawWidth', 100, 150],
    ['guideClearance', 0.05, 0.25],
    ['handleOffset', -60, 60],
  ] as const) {
    if (!Number.isFinite(p[key]) || p[key] < lo || p[key] > hi) {
      throw new Error(`${key} must be finite and in [${lo}, ${hi}] mm`);
    }
  }
  return p;
}

export default function main(input: Partial<typeof defaultParams> = defaultParams): ShapeConfig[] {
  const p = resolveParams(input);
  const g = p.opening,
    w = p.jawWidth,
    bodyWidth = Math.max(125, w);
  // What travels is modelled with the jaws closed, and what turns before it is turned, so that opening them only moves
  // shapes.
  const slide = (shape: Shape3D) => shape.translateX(g);
  const turn = (shape: Shape3D, angle: number) => shape.rotate(angle, [0, 0, 50], [1, 0, 0]);
  const clock = (shape: Shape3D) => slide(turn(shape, 90 * (g - 55)));
  const parts: ShapeConfig[] = [];
  const add = (name: string, [color, material]: string[], build: () => Shape3D, metalness = 0.75) => {
    if (p.component === 'Assembly' || p.component === name) {
      parts.push({
        name,
        shape: build(),
        color,
        metalness,
        roughness: metalness < 0.5 ? 0.32 : 0.27,
        material,
      } as ShapeConfig);
    }
  };
  // A colour, and what is under it.
  const blue = ['#245B79', 'cast-iron-gjl-250'],
    steel = ['#B7C4CE', 'steel-s235'],
    dark = ['#424C56', 'steel-s235'],
    bronze = ['#BA8746', 'bronze-c932'];

  add(
    'Frame',
    blue,
    () => {
      const base = roundedBlock(-90, -88, 0, 145, 176, 16, 12);
      const tower = roundedBlock(-65, -bodyWidth / 2, 12, 59, bodyWidth, 100, 4);
      const holes: Shape3D[] = [];
      for (const x of [-72, 35]) {
        for (const y of [-70, 70]) {
          holes.push(makeCylinder(5.5, 18, [x, y, -1]));
          holes.push(makeCylinder(10, 12, [x, y, 5]));
        }
      }
      for (const y of [-43, 43]) {
        holes.push(xCylinder(13.05, -66, 61, y));
      }
      for (const y of [-35, 35]) {
        holes.push(xCylinder(3.1, -20, 15, y, 97));
      }
      for (const z of [29, 71]) {
        holes.push(xCylinder(3.1, -66, 15, 0, z));
      }
      holes.push(xCylinder(15.1, -66, 61));
      return base.fuse(tower).cutAll(holes);
    },
    0.25,
  );

  add(
    'Carriage',
    blue,
    () => {
      const body = roundedBlock(6, -bodyWidth / 2, 20, 36, bodyWidth, 92, 4);
      const holes = [xCylinder(10.25, 5, 38)];
      for (const y of [-43, 43]) {
        holes.push(xCylinder(9.98, 5, 31, y));
      }
      for (const y of [-35, 35]) {
        holes.push(xCylinder(3.1, 5, 15, y, 97));
      }
      return slide(body.cutAll(holes));
    },
    0.25,
  );

  const jaw = () => {
    const plate = box(-6, -w / 2, 82, 6, w, 30);
    const cuts: Shape3D[] = [];
    for (const y of [-35, 35]) {
      cuts.push(xCylinder(3.2, -7, 8, y, 97));
      cuts.push(xCylinder(5.5, -3.5, 4.5, y, 97));
    }
    // Shallow square-bottom gripping grooves; uncut lands define the jaw plane.
    for (let y = -w / 2 + 2.5; y < w / 2; y += 5) {
      cuts.push(box(-0.6, y - 0.5, 81, 1, 1, 32));
    }
    return plate.cutAll(cuts);
  };
  add('Fixed jaw', steel, jaw);
  add('Moving jaw', steel, () => slide(jaw().mirror('YZ')));

  for (const [side, y] of [
    ['left', -43],
    ['right', 43],
  ] as const) {
    add(`Guide ${side}`, steel, () =>
      slide(
        xCylinder(10, -167, 203, 0)
          .fuse(xCylinder(13, -177, 10, 0))
          .translateY(y),
      ),
    );
    add(`Bush ${side}`, bronze, () =>
      xCylinder(13, -65, 59)
        .fuse(xCylinder(15, -67, 2))
        .cut(xCylinder(10 + p.guideClearance, -68, 63))
        .translateY(y),
    );
  }

  add('Spindle', steel, () => {
    const shank = [makeCylinder(10, 62, [0, 0, 171]), makeCylinder(17, 3, [0, 0, 171])];
    const threaded = thread(171, 0, 0.5, shank).rotate(90, [0, 0, 0], [0, 1, 0]).translate([-171, 0, 50]);
    const pinHole = turn(makeCylinder(2.1, 24, [58, -12, 50], [0, 1, 0]), -90 * 55);
    const spindle = threaded.cut(pinHole);
    return slide(turn(spindle, 90 * g));
  });
  add('Drive nut', bronze, () => {
    const blank = xCylinder(15, -65, 47).fuse(xCylinder(26, -71, 6));
    const cutter = thread(60, 0.2).rotate(90, [0, 0, 0], [0, 1, 0]).translate([-75, 0, 50]);
    // -75 and the nominal screw start -171 differ by exactly 24 leads.
    return blank.cutAll([cutter, ...[29, 71].map((z) => xCylinder(3.2, -72, 8, 0, z))]);
  });

  add('Rear thrust washer', dark, () => ring(17, 10.3, 0, 3).translateX(g + 3));
  add('Front thrust washer', dark, () => ring(17, 10.3, 0, 3).translateX(g + 42));
  add('Handle hub', dark, () =>
    clock(
      xCylinder(16, 45, 34).cutAll([
        xCylinder(10.1, 44, 18.5),
        makeCylinder(2, 34, [58, -17, 50], [0, 1, 0]),
        makeCylinder(6.15, 34, [69, -17, 50], [0, 1, 0]),
      ]),
    ),
  );
  add('Hub pin', steel, () => clock(makeCylinder(2.01, 32, [58, -16, 50], [0, 1, 0])));
  add('Tommy bar', steel, () =>
    clock(
      draw([0, -106])
        .lineTo([6, -106])
        .threePointsArcTo([10, -102], [8.828427124746, -104.828427124746])
        .lineTo([10, -94])
        .threePointsArcTo([6, -90], [8.828427124746, -91.171572875254])
        .lineTo([6, 90])
        .threePointsArcTo([10, 94], [8.828427124746, 91.171572875254])
        .lineTo([10, 102])
        .threePointsArcTo([6, 106], [8.828427124746, 104.828427124746])
        .lineTo([0, 106])
        .close()
        .sketchOnPlane('XZ')
        .revolve([0, 0, 1])
        .rotate(90, [0, 0, 0], [1, 0, 0])
        .translate([69, p.handleOffset, 50]),
    ),
  );

  for (const [side, y] of [
    ['left', -35],
    ['right', 35],
  ] as const) {
    add(`Fixed jaw screw ${side}`, dark, () => socketScrew(14.5, 3.3).translate([-18, y, 97]));
    add(`Moving jaw screw ${side}`, dark, () => slide(socketScrew(14.5, 3.3).translate([-18, y, 97]).mirror('YZ')));
  }
  for (const [side, z] of [
    ['lower', 29],
    ['upper', 71],
  ] as const) {
    add(`Nut screw ${side}`, dark, () => socketScrew(18, 6).translate([53, 0, z]).mirror('YZ'));
  }

  if (parts.length === 0) {
    throw new Error(`Unknown component: ${p.component}`);
  }
  return parts;
}

/** The 4mm lead spindle drives jaw travel; the captive handle slides in its clocked hub. */
export function mechanism(parameters: Partial<typeof defaultParams> = {}): MechanismSource | undefined {
  const p = resolveParams(parameters);
  if (p.component !== 'Assembly') {
    return undefined;
  }
  const angle = (90 * (p.opening - 55) * Math.PI) / 180;
  return {
    schemaVersion: 1,
    units: { length: 'mm', angle: 'deg' },
    root: 'frame',
    links: {
      frame: {
        shapes: [
          'Frame',
          'Fixed jaw',
          'Bush left',
          'Bush right',
          'Drive nut',
          'Fixed jaw screw left',
          'Fixed jaw screw right',
          'Nut screw lower',
          'Nut screw upper',
        ],
      },
      carriage: {
        shapes: [
          'Carriage',
          'Moving jaw',
          'Guide left',
          'Guide right',
          'Rear thrust washer',
          'Front thrust washer',
          'Moving jaw screw left',
          'Moving jaw screw right',
        ],
      },
      spindle: { shapes: ['Spindle', 'Handle hub', 'Hub pin'] },
      handle: { shapes: ['Tommy bar'] },
    },
    joints: {
      travel: {
        type: 'prismatic',
        name: 'Jaw opening',
        parent: 'frame',
        child: 'carriage',
        origin: [p.opening, 0, 50],
        axis: [1, 0, 0],
        limits: { lower: -p.opening, upper: 100 - p.opening },
      },
      spindle: {
        type: 'revolute',
        name: 'Spindle (4mm lead)',
        parent: 'carriage',
        child: 'spindle',
        origin: [p.opening, 0, 50],
        axis: [1, 0, 0],
        limits: { lower: -90 * p.opening, upper: 90 * (100 - p.opening) },
      },
      handle: {
        type: 'prismatic',
        name: 'Sliding handle',
        parent: 'spindle',
        child: 'handle',
        origin: [p.opening + 69, p.handleOffset * Math.cos(angle), 50 + p.handleOffset * Math.sin(angle)],
        axis: [0, Math.cos(angle), Math.sin(angle)],
        limits: { lower: -60 - p.handleOffset, upper: 60 - p.handleOffset },
      },
    },
    couplings: [{ driver: 'spindle', follower: 'travel', ratio: 1 / 90 }],
    animations: [
      {
        id: 'open-close',
        name: 'Open and close jaws',
        duration: 8,
        loop: 'pingPong',
        keyframes: [
          { time: 0, coordinates: { spindle: -90 * p.opening } },
          { time: 8, coordinates: { spindle: 90 * (100 - p.opening) } },
        ],
      },
      {
        id: 'handle-slide',
        name: 'Slide captive handle',
        duration: 3,
        loop: 'pingPong',
        keyframes: [
          { time: 0, coordinates: { handle: -60 - p.handleOffset } },
          { time: 3, coordinates: { handle: 60 - p.handleOffset } },
        ],
      },
    ],
  };
}
