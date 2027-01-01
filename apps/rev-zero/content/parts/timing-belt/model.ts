import { drawCircle } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  pitch: mm(2),
  height: mm(1.38),
  tooth: mm(0.75),
  cord: mm(0.254),
  teeth: 200,
  width: mm(6),
};

// A ring from the tips of the teeth to the back. The cords lie on the pitch line and keep the belt's length.
export default function main({ pitch, height, tooth, cord, teeth, width } = defaultParams) {
  const inside = (teeth * pitch) / (2 * Math.PI) - cord - tooth;
  return drawCircle(inside + height)
    .cut(drawCircle(inside))
    .sketchOnPlane('XY', -width / 2)
    .extrude(width);
}
