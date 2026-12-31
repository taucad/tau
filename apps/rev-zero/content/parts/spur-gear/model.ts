import { draw } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  m: mm(1),
  teeth: 20,
  width: mm(10),
  bore: mm(5),
};

export const facts = (p = defaultParams) => ({
  'A module of metal is left between the bore and the root of the teeth': p.bore + 2 * p.m <= p.m * (p.teeth - 2.5),
});

const slope = (20 * Math.PI) / 180;
const polar = (r, angle) => [r * Math.cos(angle), r * Math.sin(angle)];

export default function main({ m, teeth, width, bore } = defaultParams) {
  const [base, root, tip, round] = [
    (m * teeth * Math.cos(slope)) / 2,
    m * (teeth / 2 - 1.25),
    m * (teeth / 2 + 1),
    0.38 * m,
  ];
  // Half the angle of a tooth where its flank leaves the base circle, and on the flank after `roll` of the involute.
  const half = Math.PI / (2 * teeth) + Math.tan(slope) - slope;
  const flank = (roll) => polar(Math.hypot(base, base * roll), Math.atan(roll) - roll + half);

  // The middle of the root radius. It lies on the involute that is moved out by the radius, or beside the radial line under the base circle.
  const middle = root + round;
  const reach = Math.sqrt(Math.max(middle ** 2 - base ** 2, 0));
  const onFlank = reach > round;
  const turn = onFlank
    ? half + round / base + Math.atan(reach / base) - reach / base
    : half + Math.asin(round / middle);
  const start = onFlank ? (reach - round) / base : 0;
  const join = onFlank ? flank(start) : polar(Math.sqrt(middle ** 2 - round ** 2), half);
  const centre = polar(middle, turn);
  const foot = polar(root, turn);
  const [dx, dy] = [join[0] + foot[0] - 2 * centre[0], join[1] + foot[1] - 2 * centre[1]];
  const bend = [centre[0] + (round * dx) / Math.hypot(dx, dy), centre[1] + (round * dy) / Math.hypot(dx, dy)];

  // One side of a tooth from its tip down to the root: [end, a point between], or a line where there is none.
  const end = Math.sqrt((tip / base) ** 2 - 1);
  const at = (share) => flank(end + (start - end) * share);
  // A flank is two arcs. From 42 teeth up it is one, within 0.006 of a module of the involute, and tip and root are straight, within 0.07.
  const few = teeth < 42;
  const flanks = few
    ? [
        [at(0.5), at(0.25)],
        [at(1), at(0.75)],
      ]
    : [[at(1), at(0.5)]];
  const down = [...flanks, ...(onFlank ? [] : [[join]]), [foot, few && bend]];
  const mirrored = ([x, y]) => [x, -y];
  const stops = [at(0), ...down.map(([to]) => to)];
  const up = down.map(([, by], i) => [mirrored(stops[i]), by && mirrored(by)]).reverse();
  const tooth = [
    ...up,
    [at(0), few && [tip, 0]],
    ...down,
    [mirrored(polar(root, turn - (2 * Math.PI) / teeth)), few && polar(root, Math.PI / teeth)],
  ];

  const spun = ([x, y], angle) => [
    x * Math.cos(angle) - y * Math.sin(angle),
    x * Math.sin(angle) + y * Math.cos(angle),
  ];
  const pen = draw(mirrored(foot));
  for (let i = 0; i < teeth; i++) {
    const angle = (2 * Math.PI * i) / teeth;
    for (const [to, by] of tooth)
      by ? pen.threePointsArcTo(spun(to, angle), spun(by, angle)) : pen.lineTo(spun(to, angle));
  }

  const [r, h, c] = [bore / 2, width / 2, Math.min(0.5, m / 4)];
  const hole = draw([0, -h])
    .lineTo([r + c, -h])
    .lineTo([r, c - h])
    .lineTo([r, h - c])
    .lineTo([r + c, h])
    .lineTo([0, h])
    .close();
  return pen.close().sketchOnPlane('XY', -h).extrude(width).cut(hole.sketchOnPlane('XZ').revolve());
}
