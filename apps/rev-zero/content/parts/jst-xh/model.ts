import { draw, drawRoundedRectangle, makeBaseBox, makeCompound } from 'replicad';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  pins: 4,
  angled: false,
};

const [pitch, post, reach] = [2.5, 0.64, 6.8];

export default function main({ pins, angled } = defaultParams) {
  const run = (pins - 1) * pitch;
  const along = (shape) => Array.from({ length: pins }, (_, at) => shape.clone().translate(at * pitch, 0, 0));
  const box = (x, y, z, [wide, deep, high]) => makeBaseBox(wide, deep, high).translate(x, y, z);

  // The body of the upright header: a box, open at the top, with slots for the plug's catches in front and at both ends.
  const slots =
    pins === 2 ? [box(pitch / 2, -1.9, 4.3, [3.7, 1, 2.7])] : [0, run].map((x) => box(x, -1.9, 3.8, [1.3, 1, 3.2]));
  const ends = [-2.05, run + 2.05].map((x) => box(x, -1.1, 4.7, [0.9, 1, 2.3]));
  const feet = along(box(0, -1.4, 0, [1.3, 2, 0.6]));
  const body = drawRoundedRectangle(run + 4.9, 5.75, 0.3)
    .translate(run / 2, 0.525)
    .sketchOnPlane('XY')
    .extrude(7)
    .cut(makeBaseBox(run + 3.3, 4.2, 4.95).translate(run / 2, 0.5, 2.05))
    .cut(makeCompound([...slots, ...ends, ...feet]));

  const tip = post / 4;
  const pinned = (shape) => makeCompound(along(shape));
  const half = post / 2;
  if (!angled) {
    const straight = draw([half - tip, -3.4])
      .lineTo([half, tip - 3.4])
      .lineTo([half, reach - tip])
      .lineTo([half - tip, reach])
      .lineTo([tip - half, reach])
      .lineTo([-half, reach - tip])
      .lineTo([-half, tip - 3.4])
      .lineTo([tip - half, -3.4])
      .close()
      .sketchOnPlane('YZ', -half)
      .extrude(post);
    return pieces(body, pinned(straight));
  }

  // On its back: what was in front looks up, and a leg at each end carries it on the board.
  const up = 3.75;
  const leg = (x) =>
    draw([-2.2, 0]).lineTo([2.3, 0]).lineTo([2.3, 4.6]).lineTo([-2.2, 6.1]).close().sketchOnPlane('YZ', x).extrude(0.8);
  const bent = draw([half - tip, -3.4])
    .lineTo([half, tip - 3.4])
    .lineTo([half, up - post])
    .tangentArcTo([half - 1.5 * post, up + half])
    .lineTo([tip - 2.2 - reach, up + half])
    .lineTo([-2.2 - reach, up + half - tip])
    .lineTo([-2.2 - reach, up - half + tip])
    .lineTo([tip - 2.2 - reach, up - half])
    .lineTo([half - 1.5 * post, up - half])
    .lineTo([-half, up - post])
    .lineTo([-half, tip - 3.4])
    .lineTo([tip - half, -3.4])
    .close()
    .sketchOnPlane('YZ', -half)
    .extrude(post);
  const lying = body.rotate(180, [0, 0, 0], [0, 1, -1]).translate(run, -2.2, up);
  const legs = makeCompound([leg(-2.45), leg(run + 1.65)]);
  return pieces(lying.fuse(legs), pinned(bent));
}

const pieces = (body, posts) => [
  { shape: body, name: 'Body', color: '#f1eee4' },
  { shape: posts, name: 'Posts', color: '#c9ccd1' },
];
