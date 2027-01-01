import { Sketcher, drawRectangle, makeBaseBox, makeCompound } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  pins: 4,
  rows: 1,
  angled: false,
  grid: mm(2.54),
  pin: mm(0.64),
  one: mm(2.54),
  two: mm(5.08),
  height: mm(2.54),
  above: mm(6),
  below: mm(3),
  setback: mm(1.5),
};

// A strip is one place of it, set side by side: a block that can be broken off at its notches, and a pin for each row.
export default function main({
  pins,
  rows,
  angled,
  grid,
  pin,
  one,
  two,
  height,
  above,
  below,
  setback,
} = defaultParams) {
  const width = rows === 1 ? one : two;
  const edge = (width - (rows - 1) * grid) / 2;
  const half = pin / 2;
  const tip = pin / 4;
  const outline = drawRectangle(grid, width).chamfer(grid / 8);
  const block = angled
    ? outline
        .translate(0, width / 2)
        .sketchOnPlane('XZ', setback)
        .extrude(height)
    : outline
        .translate(0, width / 2 - edge)
        .sketchOnPlane('XY')
        .extrude(height);

  const straight = (row) =>
    makeBaseBox(pin, pin, below + height + above)
      .translate(0, row * grid, -below)
      .chamfer(tip, (edges) => edges.either([(e) => e.inPlane('XY', -below), (e) => e.inPlane('XY', height + above)]));
  const bent = (row) => {
    const [back, up, end] = [row * grid, edge + row * grid, -(setback + height + above)];
    return new Sketcher('YZ', -half)
      .movePointerTo([back + tip, -below])
      .lineTo([back + half, tip - below])
      .lineTo([back + half, up - pin])
      .tangentArcTo([back - pin, up + half])
      .lineTo([end + tip, up + half])
      .lineTo([end, up + tip])
      .lineTo([end, up - tip])
      .lineTo([end + tip, up - half])
      .lineTo([back - pin, up - half])
      .tangentArcTo([back - half, up - pin])
      .lineTo([back - half, tip - below])
      .lineTo([back - tip, -below])
      .close()
      .extrude(pin);
  };
  const row = Array.from({ length: rows }, (_, at) => (angled ? bent(at) : straight(at)));

  const along = (shapes) =>
    makeCompound(
      Array.from({ length: pins }, (_, at) => shapes.map((shape) => shape.clone().translate(at * grid, 0, 0))).flat(),
    );
  return [
    { shape: along([block]), name: 'Body', color: '#1d1d1f' },
    { shape: along(row), name: 'Pins', color: '#d4af37' },
  ];
}
