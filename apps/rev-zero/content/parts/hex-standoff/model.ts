import { draw, drawPolysides } from 'replicad';
import { mm, oneOf } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  d: mm(3),
  pitch: mm(0.5),
  s: mm(5.5),
  stud: mm(6),
  length: mm(10),
  ends: oneOf('female-female', ['female-female', 'male-female']),
};

const turned = (profile) => profile.close().sketchOnPlane('XZ').revolve();

export default function main({ d, pitch, s, stud, length, ends } = defaultParams) {
  const [core, corner, flat] = [d / 2 - 0.54125 * pitch, s / Math.sqrt(3), s * 0.475];
  const [sunk, drop] = [(d / 2 - core) / Math.sqrt(3), (corner - flat) / Math.sqrt(3)];
  // The hexagon with its corners turned off at 30 degrees on both ends.
  const body = drawPolysides(corner, 6)
    .sketchOnPlane('XY')
    .extrude(length)
    .intersect(
      turned(
        draw([0, 0])
          .lineTo([flat, 0])
          .lineTo([corner + 1, drop + 1 / Math.sqrt(3)])
          .lineTo([corner + 1, length - drop - 1 / Math.sqrt(3)])
          .lineTo([flat, length])
          .lineTo([0, length]),
      ),
    );
  const mouth = (from, to) => {
    const way = Math.sign(to - from);
    return turned(
      draw([0, from])
        .lineTo([d / 2, from])
        .lineTo([core, from + way * sunk])
        .lineTo([core, to])
        .lineTo([0, to]),
    );
  };
  if (ends === 'male-female') {
    const edge = d / 2 - core;
    const screw = turned(
      draw([0, 1])
        .lineTo([d / 2, 1])
        .lineTo([d / 2, edge - stud])
        .lineTo([core, -stud])
        .lineTo([0, -stud]),
    );
    return body.fuse(screw).cut(mouth(length, length - Math.min(stud, length / 2)));
  }
  // A body too short for two holes has one, right through.
  return length > 2 * stud
    ? body.cut(mouth(length, length - stud)).cut(mouth(0, stud))
    : body.cut(mouth(length, length / 2)).cut(mouth(0, length / 2));
}
