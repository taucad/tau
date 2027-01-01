import { draw, drawRectangle, makeSphere } from 'replicad';
import { mm, oneOf } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  style: oneOf('ball', ['ball', 'neck', 'hammer']),
  slot: mm(8),
  b: mm(14),
  h: mm(7),
  h2: mm(1.6),
  l: mm(23),
  m: mm(7),
  d: mm(5),
  pitch: mm(0.8),
};

export default function main({ style, slot, b, h, h2, l, m, d, pitch } = defaultParams) {
  const core = d / 2 - 0.54125 * pitch;
  // The hole from `low` to `high`, opened at 120 degrees to the radius `wide` on top and `under` below.
  const hole = (low, high, wide, under) =>
    draw([0, low])
      .lineTo([under, low])
      .lineTo([core, low + (under - core) / Math.sqrt(3)])
      .lineTo([core, high - (wide - core) / Math.sqrt(3)])
      .lineTo([wide, high])
      .lineTo([0, high])
      .close()
      .sketchOnPlane('XZ')
      .revolve();
  const along = (profile) => profile.sketchOnPlane('YZ', -m).extrude(l);
  if (style === 'ball') {
    const body = along(
      draw([b / 2, 0])
        .lineTo([b / 2, -h / 10])
        .lineTo([b * 0.18, -h])
        .lineTo([-b * 0.18, -h])
        .lineTo([-b / 2, -h / 10])
        .lineTo([-b / 2, 0])
        .close(),
    );
    const ball = makeSphere(b / 6).translate(l - m - b / 4, 0, b / 6 - h - h2);
    return body.fuse(ball).cut(hole(-h - 1, 0, d / 2, core + 0.01));
  }
  const [neck, slant] = [slot / 2 - 0.2, h / 2];
  const body = draw([b / 2, 0])
    .lineTo([b / 2, slant - h])
    .lineTo([b / 2 - slant, -h])
    .lineTo([slant - b / 2, -h])
    .lineTo([-b / 2, slant - h])
    .lineTo([-b / 2, 0])
    .lineTo([-neck, 0])
    .lineTo([-neck, h2])
    .lineTo([neck, h2])
    .lineTo([neck, 0])
    .close();
  const thread = hole(-h, h2, Math.min(d / 2, neck - 0.2), d / 2);
  if (style === 'neck') return along(body).cut(thread);
  // Two corners across from each other are round, so that the nut turns a quarter in the slot and then stops.
  const plan = (width) => {
    const [x, y, r] = [l / 2, width / 2, Math.min(l, width) * 0.48];
    return draw([-x, -y])
      .lineTo([x - r, -y])
      .tangentArcTo([x, r - y])
      .lineTo([x, y])
      .lineTo([r - x, y])
      .tangentArcTo([-x, y - r])
      .close();
  };
  const seen = plan(b)
    .sketchOnPlane('XY', -h)
    .extrude(h)
    .fuse(
      plan(2 * neck)
        .sketchOnPlane('XY', -h)
        .extrude(h + h2),
    );
  return along(body).intersect(seen).cut(thread);
}
