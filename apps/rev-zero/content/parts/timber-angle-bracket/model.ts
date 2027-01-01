import { draw, makeCompound, makeCylinder } from 'replicad';
import type { Shape3D } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  high: mm(50),
  long: mm(50),
  width: mm(62),
  sheet: mm(2.4),
};

export default function main({ high, long, width, sheet } = defaultParams) {
  const round = 2 * sheet;
  const angle = draw([round, 0])
    .lineTo([long, 0])
    .lineTo([long, sheet])
    .lineTo([round, sheet])
    .tangentArcTo([sheet, round])
    .lineTo([sheet, high])
    .lineTo([0, high])
    .lineTo([0, round])
    .threePointsArcTo([round, 0], [round * (1 - Math.SQRT1_2), round * (1 - Math.SQRT1_2)])
    .close()
    .sketchOnPlane('XZ', width / 2)
    .extrude(-width);
  const tools: Shape3D[] = [];
  const drill = (radius: number, y: number, along: number, isUpright: boolean): void => {
    tools.push(
      isUpright
        ? makeCylinder(radius, 3 * sheet, [-sheet, y, along], [1, 0, 0])
        : makeCylinder(radius, 3 * sheet, [along, y, -sheet]),
    );
  };
  for (const [leg, isUpright] of [[high, true] as const, [long, false] as const]) {
    for (let i = 0; i < Math.floor((leg - 10) / 20); i++) {
      drill(2.5, -20, leg - 10 - 20 * i, isUpright);
      drill(2.5, 20, leg - 10 - 20 * i, isUpright);
    }
    if (leg >= 90) drill(5.5, 0, leg - 30, isUpright);
  }
  return angle.cut(makeCompound(tools) as Shape3D);
}
