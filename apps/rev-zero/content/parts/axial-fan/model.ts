import { CompoundSketch, draw, drawCircle, drawRectangle, drawRoundedRectangle } from 'replicad';
import type { Drawing, Point2D, Sketch } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  side: mm(40),
  deep: mm(10),
  pitch: mm(32),
  hole: mm(3.5),
  corner: mm(2),
  // One of its pieces alone, by the name that the datasheet has for it. With nothing said it is the whole part.
  piece: '',
};

/** The outline of a disc with straight arms round it, the first of them turned by `start`. */
function star(arms: number, disc: number, tip: number, half: number, start: number): Drawing {
  const step = (2 * Math.PI) / arms;
  const root = Math.asin(half / disc);
  const end = Math.asin(half / tip);
  const at = (radius: number, angle: number): Point2D => [
    radius * Math.cos(start + angle),
    radius * Math.sin(start + angle),
  ];
  const pen = draw(at(disc, -root));
  for (let turn = 0, i = 1; i <= arms; turn = step * i, i++) {
    pen
      .lineTo(at(tip, turn - end))
      .threePointsArcTo(at(tip, turn + end), at(tip, turn))
      .lineTo(at(disc, turn + root));
    pen.threePointsArcTo(at(disc, (i % arms) * step - root), at(disc, turn + step / 2));
  }
  return pen.close();
}

export default function main({ side, deep, pitch, hole, corner, piece } = defaultParams) {
  // Only the frame and its holes are the makers' sizes. What is inside is generic and grows with the side.
  const duct = side * 0.475;
  const hub = 5 + side * 0.115;
  const mount = 1 + deep * 0.06;
  const flange = 4;

  const holes = [
    [1, 1],
    [-1, 1],
    [-1, -1],
    [1, -1],
  ].map(([x, y]) => drawCircle(hole / 2).translate((x * pitch) / 2, (y * pitch) / 2));
  const outlines = [drawRoundedRectangle(side, side, corner), drawCircle(duct), ...holes];
  const struts = star(4, hub, duct + 0.5, 0.75 + side * 0.0075, Math.PI / 4);
  let frame = new CompoundSketch(outlines.map((outline) => outline.sketchOnPlane('XY') as Sketch))
    .extrude(deep)
    .fuse(struts.sketchOnPlane('XY', deep - mount).extrude(mount));
  if (deep >= 20) {
    // A deep frame has a flange at each end and only the duct between them.
    const corners = drawRectangle(side + 2, side + 2).cut(drawCircle(side / 2 + 0.5));
    frame = frame.cut(corners.sketchOnPlane('XY', flange).extrude(deep - 2 * flange));
  }
  // The blades get their pitch by a twist as the rotor is extruded.
  const rotor = star(7, hub, duct - side * 0.01, 0.6 + side * 0.004, 0)
    .sketchOnPlane('XY', 0.5)
    .extrude(deep - mount - 1, { twistAngle: 30 });

  const all = [
    { shape: frame, name: 'Frame', color: '#2b2d30' },
    { shape: rotor, name: 'Rotor', color: '#3c3f44' },
  ];
  return all.filter((one) => !piece || (piece === 'Rotor') === (one.name === 'Rotor'));
}
