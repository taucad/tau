// A bearing block, as it would be milled: every edge is a true arc or a true bevel.
import { drawRectangle, makeCylinder } from 'replicad';

export const defaultParams = {
  // Across the shaft (mm)
  width: 100, // [80:1:160]
  // Along the shaft (mm)
  depth: 36, // [26:1:60]
  // Height of the shaft's middle (mm)
  axis: 40, // [32:1:70]
  // Diameter of the bearing's seat (mm)
  seat: 42, // [22:1:47]
  // Rounding of the upright edges (mm)
  rounding: 6, // [1:0.5:10]
  // Bevel around the seat (mm)
  bevel: 1.5, // [0.5:0.1:3]
  // Fillet between the foot and the housing (mm)
  fillet: 5, // [1:0.5:8]
};

export default function main(p = defaultParams) {
  const foot = 14;
  const outer = p.seat / 2 + 9;
  // Always room for the bolts beside the housing.
  const width = Math.max(p.width, 2 * outer + 32);
  const along = (radius: number, length: number, y: number) => makeCylinder(radius, length, [0, y, p.axis], [0, 1, 0]);

  const base = drawRectangle(width, p.depth).sketchOnPlane('XY').extrude(foot);
  const cheeks = drawRectangle(2 * outer, p.depth)
    .sketchOnPlane('XY')
    .extrude(p.axis);
  let block = base
    .fuse(cheeks)
    .fuse(along(outer, p.depth, -p.depth / 2))
    .fillet(p.fillet, (e) =>
      e
        .inPlane('XY', foot)
        .inDirection('Y')
        .not((f) => f.inPlane('YZ', width / 2))
        .not((f) => f.inPlane('YZ', -width / 2)),
    )
    .fillet(p.rounding, (e) =>
      e.inDirection('Z').either([(f) => f.inPlane('YZ', width / 2), (f) => f.inPlane('YZ', -width / 2)]),
    );

  // The seat stops at a shoulder, and the shaft goes on through it.
  block = block.cut(along(p.seat / 2, p.depth, -p.depth / 2 + 6)).cut(along(p.seat / 2 - 4, 2 * p.depth, -p.depth));
  block = block.chamfer(p.bevel, (e) =>
    e.inPlane('XZ', -p.depth / 2).containsPoint([0, p.depth / 2, p.axis + p.seat / 2]),
  );

  const reach = (width / 2 + outer) / 2 + 1;
  for (const x of [-reach, reach]) {
    block = block
      .cut(makeCylinder(3.3, 40, [x, 0, -1], [0, 0, 1]))
      .cut(makeCylinder(5.6, 40, [x, 0, foot - 6], [0, 0, 1]));
  }
  return { shape: block, name: 'Block', color: '#8a97a6', material: 'aluminium-6061-t6' };
}
