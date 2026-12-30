import { draw, drawCircle, makeCylinder, makeSphere } from 'replicad';
import type { Shape3D, ShapeConfig } from 'replicad';
import { screw, screwHole, tappedHole } from './workshop/hardware';
import { anodized, chrome, glass, rubber, silicone, stainless } from './workshop/materials';

export const defaultParams = {
  // Length of the battery tube
  tube: 78, // [60:1:110]
  // How wide the head is
  head: 62, // [58:1:72]
  // Colour of the body
  colour: 'black', // [black:Black, orange:Orange, blue:Blue]
  // With its handle
  handle: true,
  // How far it is taken apart
  apart: 0, // [0:1:40]
};

const colours: Record<string, string> = { black: '#26282b', orange: '#d9601a', blue: '#1f4f86' };
const round = <T>(count: number, make: (degrees: number) => T): T[] =>
  Array.from({ length: count }, (_, i) => make((360 / count) * i));
const at = (radius: number, degrees: number): [number, number] => {
  const turn = (degrees * Math.PI) / 180;
  return [radius * Math.cos(turn), radius * Math.sin(turn)];
};
const turned = (points: Array<[number, number]>): Shape3D => {
  const pen = points.slice(1).reduce((line, to) => line.lineTo(to), draw(points[0]));
  return pen.close().sketchOnPlane('XZ').revolve() as Shape3D;
};

export default function main(p = defaultParams) {
  const body = anodized(colours[p.colour] ?? colours.black);
  const [r, wide] = [21, p.head / 2];
  // Heights along the light, which stands on its tail: cap, tube, neck, head, bezel.
  const cap = 26;
  const neck = cap + p.tube;
  const top = neck + 46;
  const parts: ShapeConfig[] = [];
  const add = (shape: Shape3D, name: string, look: object, away = 0) =>
    parts.push({ shape: away ? shape.translate(0, 0, away * p.apart) : shape, name, ...look });

  // The housing is turned from one bar: a bore for the battery, fins that cool the lamp, and a seat for the glass.
  const fins: Array<[number, number]> = [];
  for (let i = 0; i < 5; i++) {
    const z = neck + 9 + i * 5;
    fins.push([wide - 1, z], [wide - 1, z + 2.4], [r + 4, z + 2.4], [r + 4, z + 5]);
  }
  let housing = turned([
    [0, cap + 0.2],
    [r - 0.8, cap + 0.2],
    [r, cap + 1],
    [r, neck],
    [r + 4, neck + 6],
    [r + 4, neck + 9],
    ...fins,
    [wide - 0.8, neck + 34],
    [wide, neck + 34.8],
    [wide, top - 0.5],
    [wide - 0.5, top],
    [0, top],
  ]);
  const seat = wide - 9;
  housing = housing
    .cut(
      turned([
        [0, neck + 22],
        [16, neck + 22],
        [seat - 2, top - 5],
        [seat, top - 5],
        [seat, top + 1],
        [0, top + 1],
      ]),
    )
    .cut(makeCylinder(17, p.tube - 4, [0, 0, cap - 1], [0, 0, 1])) as Shape3D;
  // Grooves under the thumb, and the flat that the switch sits on.
  housing = housing.cut(
    makeCylinder(9.2, 6, [0, -r - 3, neck - 20], [0, 1, 0]).fuse(makeCylinder(5, 12, [0, -r, neck - 20], [0, 1, 0])),
  );
  for (const [x, y] of round(6, (degrees) => at(wide - 4.5, degrees + 30))) {
    housing = housing.cut(tappedHole('M3', 9).translate(x, y, top));
  }

  // The tail cap has a grip of flutes and an eye for a lanyard.
  let tail = turned([
    [0, 0],
    [r + 0.5, 0],
    [r + 1.5, 1],
    [r + 1.5, cap - 5],
    [r + 0.7, cap - 4],
    [r + 0.7, cap],
    [0, cap],
  ]);
  const flute = makeCylinder(1.6, cap - 11, [0, 0, 5], [0, 0, 1]);
  const flutes = round(24, (degrees) => {
    const [x, y] = at(r + 2.2, degrees);
    return flute.clone().translate(x, y, 0);
  });
  tail = flutes.reduce((rest, one) => rest.cut(one) as Shape3D, tail);
  tail = tail.cut(
    drawCircle(r - 6)
      .sketchOnPlane('XY', -1)
      .extrude(3.5) as Shape3D,
  ) as Shape3D;

  // What the light goes through: a cup, its lamps, the glass on its seal, and the bezel that clamps it.
  const cup = turned([
    [14.2, neck + 22.5],
    [15.5, neck + 22.5],
    [seat - 2.6, top - 5.1],
    [seat - 3.9, top - 5.1],
  ]);
  const board = makeCylinder(14, 1.6, [0, 0, neck + 22.1], [0, 0, 1]);
  let bezel = turned([
    [seat - 3, top + 0.2],
    [wide - 0.4, top + 0.2],
    [wide, top + 0.6],
    [wide, top + 4.4],
    [wide - 1.6, top + 6],
    [seat - 0.5, top + 6],
    [seat - 3, top + 3],
  ]);
  const holes = round(6, (degrees) => at(wide - 4.5, degrees + 30));
  for (const [x, y] of holes) {
    bezel = bezel.cut(screwHole('M3', 8, 'socket').translate(x, y, top + 6)) as Shape3D;
  }
  const seal = drawCircle(1.1)
    .translate(seat - 1.4, top - 0.7)
    .sketchOnPlane('XZ')
    .revolve() as Shape3D;

  add(tail, 'Tail cap', body, -0.5);
  add(
    drawCircle(1.2)
      .translate(r + 0.1, cap + 0.1)
      .sketchOnPlane('XZ')
      .revolve() as Shape3D,
    'Tail seal',
    silicone('#c8452c'),
    0,
  );
  add(housing, 'Housing', body);
  add(board, 'Lamp board', {
    color: '#e9ebe6',
    metalness: 0,
    roughness: 0.6,
    material: 'fr4',
  });
  const lamp = makeSphere(2.6).cut(makeCylinder(4, 4, [0, 0, -4], [0, 0, 1])) as Shape3D;
  for (const [x, y] of [[0, 0] as [number, number], ...round(6, (degrees) => at(8.6, degrees))]) {
    parts.push({ shape: lamp.clone().translate(x, y, neck + 23.7), name: 'Lamp', color: '#f3d55b', roughness: 0.2 });
  }
  add(cup, 'Reflector', { ...chrome, material: 'aluminium-6061-t6' });
  add(makeCylinder(seat - 0.3, 4.6, [0, 0, top - 4.9], [0, 0, 1]), 'Glass', glass, 0.4);
  add(seal, 'Glass seal', silicone('#c8452c'), 0.7);
  add(bezel, 'Bezel', stainless, 1);
  const bolt = screw('M3', 10);
  for (const [x, y] of holes) {
    add(bolt.clone().translate(x, y, top + 3), 'Bezel screw', stainless, 1.5);
  }

  // The switch: a steel ring with a rubber boot.
  const ring = drawCircle(9)
    .cut(drawCircle(6.2))
    .sketchOnPlane('XZ', r - 0.5)
    .extrude(2.5)
    .chamfer(0.5, (e) => e.inPlane('XZ', r + 2)) as Shape3D;
  const boot = makeCylinder(6, 5, [0, -r + 1.5, neck - 20], [0, -1, 0]).fillet(1.5, (e) =>
    e.inPlane('XZ', r + 3.5),
  ) as Shape3D;
  add(ring.translate(0, 0, neck - 20), 'Switch ring', stainless);
  add(boot, 'Switch', silicone('#e8a31c'));

  if (p.handle) {
    // Two clamps round the tube, and a grip between them.
    const [low, high] = [cap + 8, neck - 8];
    const out = r + 32;
    const clamp = drawCircle(r + 4.5)
      .fuse(
        draw([0, -7])
          .lineTo([out + 7, -7])
          .lineTo([out + 7, 7])
          .lineTo([0, 7])
          .close(),
      )
      .cut(drawCircle(r + 0.05))
      .sketchOnPlane('XY')
      .extrude(9)
      .fillet(2.5, (e) => e.inDirection('Z').containsPoint([out + 7, 7, 4.5]))
      .fillet(2.5, (e) => e.inDirection('Z').containsPoint([out + 7, -7, 4.5]))
      .cut(makeCylinder(2.25, 11, [out, 0, -1], [0, 0, 1])) as Shape3D;
    const edged = clamp.chamfer(0.6, (e) =>
      e.either([(f) => f.inPlane('XY', 0), (f) => f.inPlane('XY', 9)]),
    ) as Shape3D;
    const grip = draw([0, low + 4.5])
      .lineTo([8.5, low + 4.5])
      .lineTo([9.5, low + 5.5])
      .threePointsArcTo([9.5, high - 5.5], [12, (low + high) / 2])
      .lineTo([8.5, high - 4.5])
      .lineTo([0, high - 4.5])
      .close()
      .sketchOnPlane('XZ')
      .revolve()
      .cut(tappedHole('M4', 9).translate(0, 0, high - 4.5))
      .cut(
        tappedHole('M4', 9)
          .rotate(180, [0, 0, 0], [1, 0, 0])
          .translate(0, 0, low + 4.5),
      )
      .translate(out, 0, 0) as Shape3D;
    const long = screw('M4', 16, 'button');
    for (const z of [low, high]) {
      add(edged.clone().translate(0, 0, z - 4.5), 'Clamp', body);
    }
    add(grip, 'Grip', rubber);
    add(long.clone().translate(out, 0, high + 4.5), 'Grip screw', stainless);
    add(
      long
        .clone()
        .rotate(180, [0, 0, 0], [1, 0, 0])
        .translate(out, 0, low - 4.5),
      'Grip screw',
      stainless,
    );
  }
  return parts;
}
