import { draw, drawRoundedRectangle } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  leg: mm(18),
  width: mm(18),
  wall: mm(3),
  side: mm(1.6),
  slot: mm(4.5),
  near: mm(7.7),
  far: mm(14.7),
};

export default function main({ leg, width, wall, side, slot, near, far } = defaultParams) {
  // Seen from the side: two legs and the wall that slopes from the tip of one to the tip of the other.
  const outline = draw().hLine(leg).vLine(wall).lineTo([wall, leg]).hLine(-wall).close();
  const between = draw([wall, wall])
    .hLine(leg - wall)
    .lineTo([wall, leg])
    .close();
  const body = outline.sketchOnPlane('XZ', width / 2).extrude(-width);
  const room = between.sketchOnPlane('XZ', width / 2 - side).extrude(2 * side - width);
  const hole = drawRoundedRectangle(far - near, slot, slot / 2).translate((near + far) / 2, 0);
  return body
    .cut(room.fillet(slot / 6, (edge) => edge.inDirection('Y').containsPoint([wall, 0, wall])))
    .cut(hole.sketchOnPlane('XY').extrude(wall))
    .cut(hole.rotate(90).sketchOnPlane('YZ').extrude(wall));
}
