// A duct from a rectangle to a round pipe. One smooth surface, then hollowed to an even wall.
import { drawCircle, drawRoundedRectangle } from 'replicad';

export const defaultParams = {
  // Width of the rectangular end (mm)
  width: 110, // [70:1:160]
  // Depth of the rectangular end (mm)
  depth: 60, // [40:1:100]
  // Diameter of the round end (mm)
  pipe: 50, // [30:1:80]
  // Distance between the ends (mm)
  height: 80, // [40:1:140]
  // How far the round end sits to the side (mm)
  offset: 20, // [0:1:50]
  // Wall thickness (mm)
  wall: 2.4, // [1.2:0.2:5]
};

export default function main(p = defaultParams) {
  const collar = 16;
  const body = (inset: number) => {
    const bottom = () => drawRoundedRectangle(p.width - 2 * inset, p.depth - 2 * inset, 12 - inset);
    const top = () => drawCircle(p.pipe / 2 - inset).translate(p.offset, 0);
    return bottom()
      .sketchOnPlane('XY', collar)
      .loftWith(top().sketchOnPlane('XY', collar + p.height), { ruled: false })
      .fuse(bottom().sketchOnPlane('XY').extrude(collar))
      .fuse(
        top()
          .sketchOnPlane('XY', collar + p.height)
          .extrude(collar),
      );
  };
  const flange = drawRoundedRectangle(p.width + 24, p.depth + 24, 16)
    .sketchOnPlane('XY')
    .extrude(5)
    .fillet(1.5, (e) => e.inPlane('XY', 5));
  let duct = body(0).fuse(flange).cut(body(p.wall));
  for (const x of [-1, 1]) {
    for (const y of [-1, 1]) {
      duct = duct.cut(
        drawCircle(2.2)
          .translate(x * (p.width / 2 + 4), y * (p.depth / 2 + 4))
          .sketchOnPlane('XY', -1)
          .extrude(8),
      );
    }
  }
  return { shape: duct, name: 'Duct', color: '#c9ced6', material: 'abs' };
}
