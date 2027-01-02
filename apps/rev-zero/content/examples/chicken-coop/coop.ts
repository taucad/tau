// A coop for four hens with a run under one roof, from timber as it is sold in New Zealand and Australia. Every board is cut
// once from a length out of the shop. What opens is in house-door.ts and gate.ts, and the hinges and bolts are in chicken-coop.usda.
import { draw, drawRectangle, makeCylinder } from 'replicad';
import type { Drawing, Shape3D } from 'replicad';
import { netted, netting, ply, spread, stained, timber, treated } from './workshop/timber';

export const defaultParams = {
  // How long it is
  long: 2200, // [1900:50:2250]
  // How deep it is
  deep: 1000, // [850:50:1050]
  // How high it is at the front
  high: 1700, // [1500:50:1900]
  // How high the house stands above the ground
  floor: 520, // [450:10:600]
};

const wood = timber('australasia');
const frame = '70 x 45';
const { thick, wide } = wood.size(frame);
const joist = wood.size('90 x 45');
const wall = wood.thick(12);
const board = wood.thick(17);
const overhang = 75;
const house = 1000;
/** The roof falls by this much over its depth. */
const fall = 0.2;
/** How deep a rafter is notched where it sits on a rail. */
const seat = 12;

const cladding = stained('#7d9a8c', ply);
const trim = stained('#f1eee4');
const roofing = stained('#4a5257', ply);

type Part = { shape: Shape3D; name: string; color: string };

/** Everything but what opens. */
export default function main(sizes = defaultParams): Part[] {
  return coop(sizes).filter(({ name }) => name !== 'House door' && !/^Gate /.test(name));
}

/** All of it, closed. */
export function coop({ long, deep, high, floor } = defaultParams): Part[] {
  const parts: Part[] = [];
  const add = (name: string, shape: Shape3D, look: Omit<Part, 'shape' | 'name'>): void => {
    parts.push({ shape: shape.translate(-long / 2, -deep / 2, 0) as Shape3D, name, ...look });
  };
  /** The underside of the rafters above a place. */
  const under = (y: number): number => high - seat - fall * y;
  const back = high - fall * (deep - thick);
  const low = floor - joist.wide;
  const slope = Math.atan(fall);
  const lift = wide / Math.cos(slope);

  // Four coach screws, 8 mm thick and 70 mm long, hold the bearers to the posts from inside.
  const screwed = [57, 942].flatMap((x) => [
    makeCylinder(4, 70, [x, 2 * thick, low + joist.wide / 2], [0, -1, 0]),
    makeCylinder(4, 70, [x, deep - 2 * thick, low + joist.wide / 2], [0, 1, 0]),
  ]);
  const drilled = (board: Shape3D): Shape3D => screwed.reduce((rest, hole) => rest.cut(hole.clone()) as Shape3D, board);

  // The frame: three pairs of posts, a rail on each row, and rails on the ground.
  const uprights = [0, house - wide, long - wide];
  uprights.forEach((x, i) => {
    add(`Front post ${i + 1}`, drilled(wood.along('z', frame, high - wide, [x, 0, 0])), treated);
    add(`Back post ${i + 1}`, drilled(wood.along('z', frame, back - wide, [x, deep - thick, 0])), treated);
  });
  const rails = {
    front: wood.along('x', frame, long, [0, 0, high - wide]),
    back: wood.along('x', frame, long, [0, deep - thick, back - wide]),
  };
  add('Front top rail', rails.front.clone(), treated);
  add('Back top rail', rails.back.clone(), treated);
  for (const [side, y] of [['Front', 0] as const, ['Back', deep - thick] as const]) {
    add(`${side} ground rail 1`, wood.along('x', frame, house - 2 * wide, [wide, y, 0]), treated);
    add(`${side} ground rail 2`, wood.along('x', frame, long - house - wide, [house, y, 0]), treated);
  }
  add('End ground rail 1', wood.along('y', frame, deep - 2 * thick, [0, thick, 0]), treated);
  add('End ground rail 2', wood.along('y', frame, deep - 2 * thick, [long - thick, thick, 0]), treated);

  // Rafters, notched to sit flat on both rails, and the roof.
  const middle = (y: number): number => under(y) + lift / 2;
  const count = Math.ceil((long - thick) / 600) + 1;
  const rafters = Array.from({ length: count }, (_, i) => thick / 2 + ((long - thick) * i) / (count - 1));
  rafters.forEach((x, i) => {
    const rafter = wood.between(
      frame,
      [x, -overhang, middle(-overhang)],
      [x, deep + overhang, middle(deep + overhang)],
      {
        ends: 'plumb',
      },
    );
    add(`Rafter ${i + 1}`, rafter.cut(rails.front.clone()).cut(rails.back.clone()) as Shape3D, treated);
  });
  const roof = wood
    .sheet(17, long + 2 * overhang, (deep + 2 * overhang) / Math.cos(slope), [0, 0, 0])
    .rotate((-slope * 180) / Math.PI, [0, 0, 0], [1, 0, 0])
    .translate(-overhang, -overhang, under(-overhang) + lift) as Shape3D;
  add('Roof', roof, roofing);

  // The floor of the house, on joists between two bearers.
  add('Front bearer', drilled(wood.along('x', '90 x 45', house, [0, thick, low])), treated);
  add('Back bearer', drilled(wood.along('x', '90 x 45', house, [0, deep - 2 * thick, low])), treated);
  [0, (house - thick) / 2, house - thick].forEach((x, i) => {
    add(`Joist ${i + 1}`, wood.along('y', '90 x 45', deep - 4 * thick, [x, 2 * thick, low]), treated);
  });
  let base = drawRectangle(house, deep).translate(house / 2, deep / 2);
  for (const x of [wide / 2, house - wide / 2]) {
    for (const y of [thick / 2, deep - thick / 2]) base = base.cut(drawRectangle(wide, thick).translate(x, y));
  }
  add('House floor', wood.panel(17, base, 'xy', floor), ply);
  const inside = floor + board;

  // Its walls. That at the front has the door for cleaning, that at the back the nest boxes, and the inner one the way out.
  const hole = (x: number, z: number, w: number, h: number): Drawing =>
    drawRectangle(w, h).translate(x + w / 2, z + h / 2);
  const door = { x: 210, z: inside + 60, wide: 580, high: 600 };
  const front = hole(0, low, house, high - low).cut(hole(door.x, door.z, door.wide, door.high));
  add('Front wall', wood.panel(12, front, 'xz', -wall), cladding);
  const gap = 3;
  const leaf = hole(door.x + gap, door.z + gap, door.wide - 2 * gap, door.high - 2 * gap);
  add('House door', wood.panel(12, leaf, 'xz', -wall), stained('#f1eee4', ply));

  const nest = { x: 180, z: inside + 60, wide: 640, deep: 320, high: 300 };
  const rear = hole(0, low, house, back - low).cut(
    hole(nest.x + wall, nest.z + wall, nest.wide - 2 * wall, nest.high - 2 * wall),
  );
  add('Back wall', wood.panel(12, rear, 'xz', deep), cladding);
  const side = draw([-wall, low])
    .lineTo([deep + wall, low])
    .lineTo([deep + wall, under(deep + wall) + lift])
    .lineTo([-wall, under(-wall) + lift])
    .close();
  add('End wall', wood.panel(12, side, 'yz', -wall), cladding);
  const way = { y: deep / 2 - 150, z: inside, wide: 300, high: 350 };
  const inner = draw([0, low])
    .lineTo([deep, low])
    .lineTo([deep, back - wide])
    .lineTo([deep - thick, back - wide])
    .lineTo([deep - thick, under(deep - thick)])
    .lineTo([thick, under(thick)])
    .lineTo([thick, high - wide])
    .lineTo([0, high - wide])
    .close()
    .cut(hole(way.y, way.z, way.wide, way.high));
  add('Inner wall', wood.panel(12, inner, 'yz', house), cladding);

  // A pair of nest boxes that is reached from outside.
  const outer = deep + wall;
  const cheek = draw([outer, nest.z])
    .hLine(nest.deep)
    .vLine(nest.high - 60)
    .lineTo([outer, nest.z + nest.high])
    .close();
  [nest.x, nest.x + nest.wide / 2 - wall / 2, nest.x + nest.wide - wall].forEach((x, i) => {
    const isMiddle = i === 1;
    // The one between the two boxes stands on their floor.
    const shape = isMiddle
      ? cheek.cut(hole(outer, nest.z, nest.deep, wall)).cut(hole(outer + nest.deep - wall, nest.z, wall, nest.high))
      : cheek;
    add(
      isMiddle ? 'Nest divider' : `Nest side ${i ? 2 : 1}`,
      wood.panel(12, shape, 'yz', x),
      isMiddle ? ply : cladding,
    );
  });
  const between = nest.wide - 2 * wall;
  add('Nest floor', wood.sheet(12, between, nest.deep, [nest.x + wall, outer, nest.z]), ply);
  const lidSlope = Math.atan(60 / nest.deep);
  const edge = nest.high - 60 - wall;
  add(
    'Nest front',
    wood.sheet(12, between, edge, [nest.x + wall, outer + nest.deep - wall, nest.z + wall], 'xz'),
    cladding,
  );
  const lid = wood
    .sheet(12, nest.wide + 40, 360, [0, 0, 0])
    .rotate((-lidSlope * 180) / Math.PI, [0, 0, 0], [1, 0, 0])
    .translate(nest.x - 20, outer + 4, nest.z + nest.high) as Shape3D;
  add('Nest lid', lid, roofing);

  // The perch, higher than the nests, with its edges rounded for their feet.
  const perch = { y: 330, z: inside + 480 };
  add(
    'Perch',
    wood.along('x', frame, house, [0, perch.y, perch.z], 'y').fillet(8, (e) => e.inDirection('X')) as Shape3D,
    treated,
  );
  add('Perch holder 1', wood.along('y', frame, 150, [0, perch.y - 40, perch.z - wide]), treated);
  add('Perch holder 2', wood.along('y', frame, 150, [house - thick, perch.y - 40, perch.z - wide]), treated);

  // The ramp into the run, with a strip across it for every other step.
  const tilt = (33 * Math.PI) / 180;
  const length = Math.round((inside - 20) / Math.sin(tilt));
  const lay = (shape: Shape3D): Shape3D =>
    shape.rotate((tilt * 180) / Math.PI, [0, 0, 0], [0, 1, 0]).translate(house + wall + 8, 0, inside) as Shape3D;
  add('Ramp', lay(wood.sheet(12, length, 280, [0, way.y + 10, -wall])), ply);
  const { count: cleats, step } = spread(length - 160, 30, 90);
  for (let i = 0; i < cleats; i++)
    add(`Ramp cleat ${i + 1}`, lay(wood.sheet(17, 30, 280, [80 + i * step, way.y + 10, 0])), ply);

  // The end of the run: a gable, and a door the height of the frame.
  const head = back - wide - 90;
  add('Run head', wood.along('y', frame, deep - 2 * thick, [long - thick, thick, head]), treated);
  const gable = draw([0, head])
    .lineTo([deep, head])
    .lineTo([deep, under(deep) + lift])
    .lineTo([0, under(0) + lift])
    .close();
  add('Run gable', wood.panel(12, gable, 'yz', long), cladding);
  const flat = wood.size('70 x 35');
  const gate = { y: thick + gap, z: wide + gap, wide: deep - 2 * thick - 2 * gap, high: head - wide - 2 * gap };
  const at = long - flat.thick;
  add('Gate stile 1', wood.along('z', '70 x 35', gate.high, [at, gate.y, gate.z], 'y'), trim);
  add('Gate stile 2', wood.along('z', '70 x 35', gate.high, [at, gate.y + gate.wide - flat.wide, gate.z], 'y'), trim);
  [0, (gate.high - flat.wide) / 2, gate.high - flat.wide].forEach((z, i) => {
    add(
      `Gate rail ${i + 1}`,
      wood.along('y', '70 x 35', gate.wide - 2 * flat.wide, [at, gate.y + flat.wide, gate.z + z]),
      trim,
    );
  });

  // Netting all round, on the outside of the frame. That of the gate is on its inside.
  const wire = 2;
  add('Front netting 1', netting(long, low, [0, -wire, 0], 'xz'), netted);
  add('Back netting 1', netting(long, low, [0, deep, 0], 'xz'), netted);
  add('Front netting 2', netting(long - house, high - low - 10, [house, -wire, low + 1], 'xz'), netted);
  add('Back netting 2', netting(long - house, back - low - 10, [house, deep, low + 1], 'xz'), netted);
  add('End netting', netting(deep, low, [-wire, 0, 0], 'yz'), netted);
  add('Gate netting', netting(gate.wide, gate.high, [at - wire, gate.y, gate.z], 'yz'), netted);
  return parts;
}
