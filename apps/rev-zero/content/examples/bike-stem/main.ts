import { draw, drawCircle, drawRoundedRectangle, makeBaseBox, makeCylinder } from 'replicad';
import type { Shape3D, ShapeConfig } from 'replicad';
import { screw, screwHole, tappedHole } from './workshop/hardware';
import { anodized, blackOxide } from './workshop/materials';

export const defaultParams = {
  // From the fork to the handlebar
  reach: 60, // [50:1:90]
  // Diameter of the handlebar
  bar: 31.8, // [31.8:31.8 mm, 35:35 mm]
  // Colour
  colour: 'blue', // [black:Black, silver:Silver, blue:Blue, orange:Orange]
  // How far it is taken apart
  apart: 0, // [0:1:40]
};

const colours: Record<string, string> = {
  black: '#26282b',
  silver: '#c9ccd0',
  blue: '#1f4f9a',
  orange: '#d9601a',
};

export default function main(p = defaultParams) {
  // The fork's tube runs along Z through the origin, and the handlebar along Y at X = reach.
  const [tube, high, wide] = [28.6 / 2, 40, 48];
  const [bar, ring] = [p.bar / 2, p.bar / 2 + 4.5];
  const [bolt, ear] = [ring + 1.5, ring + 7.5];
  const face = p.reach - 0.75;

  // One block, cut twice: its outline from above, and its side.
  const outline = draw([-27, 11])
    .lineTo([-13, 14])
    .threePointsArcTo([10, 16.5], [0, 19])
    .lineTo([p.reach * 0.5, 14])
    .lineTo([p.reach - 13, wide / 2])
    .lineTo([face, wide / 2])
    .lineTo([face, -wide / 2])
    .lineTo([p.reach - 13, -wide / 2])
    .lineTo([p.reach * 0.5, -14])
    .lineTo([10, -16.5])
    .threePointsArcTo([-13, -14], [0, -19])
    .lineTo([-27, -11])
    .close();
  const side = draw([-40, -high / 2])
    .lineTo([19, -high / 2])
    .lineTo([p.reach - 14, -ear])
    .lineTo([p.reach + 9, -ear])
    .lineTo([p.reach + 9, ear])
    .lineTo([p.reach - 14, ear])
    .lineTo([19, high / 2])
    .lineTo([-40, high / 2])
    .close();
  let body = (outline.sketchOnPlane('XY', -50).extrude(100) as Shape3D)
    .fillet(6, (edge) => edge.inDirection('Z').not((e) => e.inPlane('YZ', face)))
    .intersect(side.sketchOnPlane('XZ', 50).extrude(-100) as Shape3D) as Shape3D;
  body = body.chamfer(0.8, (edge) => edge.inPlane('YZ', face));

  // One window from the side takes weight out of the middle. Its corners have the radius of the cutter.
  const from = tube + 4.5;
  const long = p.reach - bar - 5 - from;
  const through = (shape: Shape3D) => {
    body = body.cut(shape) as Shape3D;
  };
  if (long > 9) {
    const window = drawRoundedRectangle(long, 20, 4).translate(from + long / 2, 0);
    through(window.sketchOnPlane('XZ', 50).extrude(-100) as Shape3D);
  }
  through(makeCylinder(tube, 100, [0, 0, -50], [0, 0, 1]));
  through(makeCylinder(bar, 100, [p.reach, -50, 0], [0, 1, 0]));
  // It closes around the fork's tube over a slit, with two screws from opposite sides.
  through(makeBaseBox(30, 2.5, 100).translate(-25, 0, -50) as Shape3D);

  const parts: ShapeConfig[] = [];
  const add = (shape: Shape3D, name: string, look: object) => parts.push({ shape, name, ...look });
  for (const [z, turn] of [
    [10, 1],
    [-10, -1],
  ]) {
    const lie = (shape: Shape3D) =>
      shape.rotate(-90 * turn, [0, 0, 0], [1, 0, 0]).translate(-21, turn * 12.3, z) as Shape3D;
    // The half away from the head has the thread.
    through(lie(screwHole('M5', 11, 'socket')));
    through(lie(makeCylinder(4.65, 9)));
    through(lie(tappedHole('M5', 40)));
    const out = lie(screw('M5', 18).translate(0, 0, -5 + p.apart) as Shape3D);
    add(out, 'Clamp screw', blackOxide);
  }

  // The cover that holds the handlebar: half a ring with four ears, from a block of its own.
  const cover = drawCircle(ring)
    .fuse(drawRoundedRectangle(12, 2 * ear, 2))
    .cut(drawCircle(bar))
    .cut(draw([0.75, 60]).lineTo([0.75, -60]).lineTo([-60, -60]).lineTo([-60, 60]).close());
  let plate = cover.sketchOnPlane('XZ', -wide / 2).extrude(wide) as Shape3D;
  plate = plate.chamfer(0.8, (edge) =>
    edge.either([(e) => e.inPlane('XZ', wide / 2), (e) => e.inPlane('XZ', -wide / 2)]),
  ) as Shape3D;
  const opening = drawRoundedRectangle(14, 22, 4);
  plate = plate.cut(opening.sketchOnPlane('YZ', 0).extrude(60) as Shape3D) as Shape3D;
  for (const y of [-16, 16]) {
    for (const z of [-bolt, bolt]) {
      const stand = (shape: Shape3D, x: number) => shape.rotate(90, [0, 0, 0], [0, 1, 0]).translate(x, y, z) as Shape3D;
      plate = plate.cut(stand(screwHole('M5', 12), 6)) as Shape3D;
      through(stand(tappedHole('M5', 13).rotate(180, [0, 0, 0], [1, 0, 0]) as Shape3D, face));
      add(stand(screw('M5', 18), p.reach + 6 + 2 * p.apart), 'Cover screw', blackOxide);
    }
  }
  const colour = anodized(colours[p.colour] ?? colours.blue);
  add(body, 'Stem', colour);
  add(plate.translate(p.reach + p.apart, 0, 0), 'Handlebar cover', colour);
  return parts;
}
