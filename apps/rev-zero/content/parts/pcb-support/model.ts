import { draw, makeCylinder } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  bore: mm(3.18),
  below: mm(3.18),
  D: mm(4.4),
  top: mm(8.7),
  t: mm(2),
  wing: mm(9.5),
  deep: mm(4),
  drop: mm(2.5),
  snap: mm(4),
  height: mm(9.5),
};

const across = (profile, width) => profile.sketchOnPlane('XZ', -width / 2).extrude(width);

export default function main({ bore, below, D, top, t, wing, deep, drop, snap, height } = defaultParams) {
  const [r, w, thick, tip] = [D / 2, wing / 2, D / 5, -drop - snap];
  // The post stands on the wings: a neck, and a collar at both ends of a slimmer waist.
  const [foot, collar] = [thick * 1.5, thick * 0.7];
  const post = draw([0, thick / 2])
    .lineTo([r * 0.6, thick / 2])
    .lineTo([r * 0.6, foot])
    .lineTo([r, foot])
    .lineTo([r, foot + collar])
    .lineTo([r * 0.88, foot + collar])
    .lineTo([r * 0.88, height - collar])
    .lineTo([r, height - collar])
    .lineTo([r, height])
    .lineTo([0, height])
    .close()
    .sketchOnPlane('XZ')
    .revolve();
  const wings = draw([-w, -drop])
    .threePointsArcTo([w, -drop], [0, thick])
    .lineTo([w - thick, -drop])
    .threePointsArcTo([thick - w, -drop], [0, 0])
    .close();
  // The upper snap is wider than its hole at a third of its length, and a slot lets it give.
  const [neck, belly, nose] = [bore * 0.4, bore * 0.54, bore * 0.25];
  const upper = draw([-neck, height - 0.1])
    .lineTo([neck, height - 0.1])
    .lineTo([belly, height + top / 3])
    .lineTo([nose, height + top - nose])
    .threePointsArcTo([-nose, height + top - nose], [0, height + top])
    .lineTo([-belly, height + top / 3])
    .close()
    .cut(
      draw([-nose, height + top * 0.2])
        .threePointsArcTo([nose, height + top * 0.2], [0, height + top * 0.2 - nose])
        .lineTo([nose / 2, height + top * 0.75])
        .lineTo([-nose / 2, height + top * 0.75])
        .close(),
    );
  // The lower snap is an arrow: a stem, and a barb on each side that stands off it.
  const [stem, barb] = [below * 0.2, below * 0.57];
  const lower = draw([-stem, thick / 2])
    .lineTo([stem, thick / 2])
    .lineTo([stem, tip + snap * 0.4])
    .lineTo([barb * 0.7, -drop])
    .lineTo([barb, -drop])
    .lineTo([stem * 1.6, tip])
    .lineTo([-stem * 1.6, tip])
    .lineTo([-barb, -drop])
    .lineTo([-barb * 0.7, -drop])
    .lineTo([-stem, tip + snap * 0.4])
    .close();
  return post.fuse(across(wings, deep)).fuse(across(upper, t)).fuse(across(lower, t));
}
