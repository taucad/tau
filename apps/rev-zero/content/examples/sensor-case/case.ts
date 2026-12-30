// The case and its lid, drawn from the same sizes, so that the lid fits whatever they are set to.
// With upright corners rounder than 9 mm, the posts would stand out of them. The rounding along the bottom has to be
// larger than the wall is thick, or the hollow has no shape there.
import { drawRoundedRectangle, makeBox, makeCylinder } from 'replicad';

export const defaultParams = {
  // What is drawn: the case, or the lid with its underside at the origin
  part: 'case', // [case, lid]
  // Rounding of the upright corners (mm)
  rounding: 6, // [4:0.5:9]
  // Rounding along the bottom (mm)
  softness: 2.5, // [2.5:0.25:3.5]
  // Wall thickness (mm)
  wall: 2, // [1.6:0.1:2.4]
  // Slots for air in the lid
  vents: true,
};

const [width, depth, height] = [54, 38, 20];
const corners = [-1, 1].flatMap((x) => [-1, 1].map((y) => [x * 22.2, y * 14.2]));

function box(p: typeof defaultParams) {
  let shell = drawRoundedRectangle(width, depth, p.rounding)
    .sketchOnPlane('XY')
    .extrude(height)
    .fillet(p.softness, (e) => e.inPlane('XY', 0))
    .shell(p.wall, (f) => f.inPlane('XY', height));
  for (const x of [-1, 1]) {
    for (const y of [-1, 1]) {
      shell = shell.fuse(makeCylinder(2, 7 - 1, [x * 17.5, y * 9.5, 1], [0, 0, 1]));
    }
  }
  for (const [x, y] of corners) {
    shell = shell.fuse(makeCylinder(3, height - 1, [x, y, 1], [0, 0, 1]));
    shell = shell.cut(makeCylinder(1.2, 12, [x, y, height - 10], [0, 0, 1]));
  }
  const slot = makeBox([width / 2 - 6, -5, 9], [width / 2 + 2, 5, 14]).fillet(1.5, (e) => e.inDirection('X'));
  return shell.cut(slot);
}

// A plate with a lip that locates it, 0.3 mm from the wall all round, and a screw in each corner.
function lid(p: typeof defaultParams) {
  const inside = (gap: number) =>
    drawRoundedRectangle(
      width - 2 * (p.wall + gap),
      depth - 2 * (p.wall + gap),
      Math.max(p.rounding - p.wall - gap, 0.1),
    );
  let plate = drawRoundedRectangle(width, depth, p.rounding).sketchOnPlane('XY').extrude(2.4);
  let lip = inside(0.3).cut(inside(1.8)).sketchOnPlane('XY', -1.6).extrude(1.7);
  for (const [x, y] of corners) {
    lip = lip.cut(makeCylinder(3.5, 4, [x, y, -3], [0, 0, 1]));
  }
  plate = plate.fuse(lip);
  for (const [x, y] of corners) {
    plate = plate.cut(makeCylinder(1.4, 5, [x, y, -1], [0, 0, 1])).cut(makeCylinder(2.6, 3, [x, y, 1], [0, 0, 1]));
  }
  if (p.vents) {
    for (let x = -12; x <= 12; x += 4) {
      plate = plate.cut(
        drawRoundedRectangle(15.8, 1.8, 0.9).rotate(90).translate(x, 0).sketchOnPlane('XY', -1).extrude(5),
      );
    }
  }
  return plate;
}

export default function main(p = defaultParams) {
  return p.part === 'lid' ? { shape: lid(p), name: 'Lid' } : { shape: box(p), name: 'Case' };
}
