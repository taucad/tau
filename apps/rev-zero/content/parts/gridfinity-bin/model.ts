import { drawCircle, drawRoundedRectangle, makeBaseBox, makeCompound } from 'replicad';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  across: 2,
  deep: 1,
  high: 3,
  lip: true,
  magnets: false,
};

const pitch = 42;

// A rounded rectangle at each height, joined by straight walls: [height, how far inside the outline, corner].
const walls = (w, d, rings) => {
  const [first, ...others] = rings.map(([z, inside, corner]) =>
    drawRoundedRectangle(w - 2 * inside, d - 2 * inside, corner).sketchOnPlane('XY', z),
  );
  return first.loftWith(others, { ruled: true });
};

export default function main({ across, deep, high, lip, magnets } = defaultParams) {
  const [w, d, top] = [pitch * across - 0.5, pitch * deep - 0.5, 7 * high];

  // One foot, made once with its holes and placed under every cell.
  const block = (side, corner, from, to, slope) =>
    drawRoundedRectangle(side, side, corner)
      .sketchOnPlane('XY', from)
      .extrude(to - from)
      .chamfer(slope, (edge) => edge.inPlane('XY', from));
  let foot = block(37.2, 1.6, 0, 2.6, 0.8)
    .fuse(block(41.5, 3.75, 2.6, 6, 2.15))
    .cut(makeBaseBox(50, 50, 5).translate(0, 0, 4.75));
  if (magnets) {
    const holes = [-13, 13].flatMap((x) => [-13, 13].map((y) => drawCircle(3.25).translate(x, y)));
    foot = foot.cut(makeCompound(holes.map((hole) => hole.sketchOnPlane('XY').extrude(2.4))));
  }
  const feet = Array.from({ length: across * deep }, (_, at) =>
    foot.clone().translate(pitch * (at % across), pitch * Math.floor(at / across), 0),
  );

  const inside = lip
    ? [
        [7, 1, 2.75],
        [top - 2.8, 1, 2.75],
        [top - 1.2, 2.6, 1.15],
        [top, 2.6, 1.15],
        [top + 0.7, 1.9, 1.85],
        [top + 2.5, 1.9, 1.85],
        [top + 4.4, 0, 3.75],
      ]
    : [
        [7, 1, 2.75],
        [top, 1, 2.75],
      ];
  const body = drawRoundedRectangle(w, d, 3.75)
    .sketchOnPlane('XY', 4.75)
    .extrude(top + (lip ? 4.4 : 0) - 4.75)
    .cut(walls(w, d, inside));
  return body.translate((pitch / 2) * (across - 1), (pitch / 2) * (deep - 1), 0).fuse(makeCompound(feet));
}
