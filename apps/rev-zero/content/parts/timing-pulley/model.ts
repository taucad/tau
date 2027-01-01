import { draw, drawCircle, makeCylinder } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  pitch: mm(2),
  less: mm(0.508),
  depth: mm(0.75),
  room: mm(1),
  plate: mm(1),
  rim: mm(3.8),
  hub: mm(7),
  teeth: 20,
  width: mm(6),
  bore: mm(5),
};

// A small pulley has a hub as wide as its flanges, a large one a hub of three quarters of its teeth.
const sizes = ({ pitch, less, depth, rim, teeth }) => {
  const over = (teeth * pitch) / Math.PI - less;
  return { over, flange: over + rim, core: over - 2 * depth - 0.4, boss: over < 14 ? over + rim : 0.75 * over };
};

export const facts = (p = defaultParams) => ({
  'A millimetre of metal is left between the bore and the grooves of the teeth':
    p.bore + 2 <= (p.teeth * p.pitch) / Math.PI - p.less - 2 * p.depth - 0.4,
});

// The outline of the teeth: one groove, turned about the axis. A groove is a half round with straight sides,
// and a chamfer at its mouth up to 40 teeth. Beyond, the chamfer costs more than it shows.
const toothed = (teeth, pitch, outside, depth) => {
  const [r, c] = [0.285 * pitch, teeth > 40 ? 0 : 0.06 * pitch];
  const at = (x) => Math.sqrt(outside * outside - x * x);
  const foot = outside - depth;
  const mouth = (side) => [[[side * (r + c), at(r + c)]], ...(c ? [[[side * r, at(r) - c]]] : [])];
  const groove = [
    ...mouth(1),
    [[r, foot + r]],
    [
      [-r, foot + r],
      [0, foot],
    ],
    ...mouth(-1).reverse(),
  ];
  const turn = ([x, y], angle) => [
    x * Math.cos(angle) - y * Math.sin(angle),
    x * Math.sin(angle) + y * Math.cos(angle),
  ];
  const pen = draw([-r - c, at(r + c)]);
  for (let i = 1; i <= teeth; i++) {
    const angle = (2 * Math.PI * i) / teeth;
    for (const [to, by] of groove)
      by ? pen.threePointsArcTo(turn(to, angle), turn(by, angle)) : pen.lineTo(turn(to, angle));
  }
  return pen.close();
};

export default function main(p = defaultParams) {
  const { pitch, depth, room, plate, hub, teeth, width, bore } = p;
  const { over, flange, core, boss } = sizes(p);
  const face = (width + room) / 2;
  const top = face + plate + hub;
  const spindle = draw([0, -face - plate])
    .hLineTo(core / 2)
    .vLineTo(face + plate)
    .hLineTo(boss / 2)
    .vLineTo(top)
    .customCorner(0.5, 'chamfer')
    .hLineTo(0)
    .close()
    .sketchOnPlane('XZ')
    .revolve();
  const screws = [
    [1, 0, 0],
    [0, 1, 0],
  ].map((way) => makeCylinder(1.5, boss, [0, 0, top - hub / 2], way));
  const wheel = toothed(teeth, pitch, over / 2, depth)
    .sketchOnPlane('XY', -face)
    .extrude(2 * face)
    .fuse(spindle)
    .cutAll([makeCylinder(bore / 2, 2 * top, [0, 0, -top]), ...screws]);
  const disc = drawCircle(flange / 2)
    .cut(drawCircle(core / 2))
    .sketchOnPlane('XY', -face - plate)
    .extrude(plate);
  return [
    { shape: wheel, name: 'Pulley' },
    { shape: disc.clone().translate(0, 0, 2 * face + plate), name: 'Upper flange' },
    { shape: disc, name: 'Lower flange' },
  ];
}
