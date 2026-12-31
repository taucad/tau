import { drawCircle, drawRoundedRectangle, makeBaseBox, makeCompound } from 'replicad';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  across: 4,
  deep: 4,
  magnets: false,
};

const pitch = 42;

export default function main({ across, deep, magnets } = defaultParams) {
  const floor = magnets ? 6.4 : 0;
  const cells = (shapes) =>
    Array.from({ length: across * deep }, (_, at) =>
      shapes.map((shape) => shape.clone().translate(pitch * (at % across), pitch * Math.floor(at / across), 0)),
    ).flat();

  // What a foot stands in: made once, and taken out of the plate at every cell in one cut.
  // The ridge between two cells is 0.02 wide on top and not a knife's edge, so that no two of them touch.
  const block = (side, corner, from, to, slope) =>
    drawRoundedRectangle(side, side, corner)
      .sketchOnPlane('XY', floor + from)
      .extrude(to - from)
      .chamfer(slope, (edge) => edge.inPlane('XY', floor + from));
  const tools = [block(37.7, 1.85, 0, 2.51, 0.7).fuse(block(41.98, 3.99, 2.51, 6, 2.14))];
  if (magnets) {
    const holes = [-13, 13].flatMap((x) =>
      [-13, 13].map((y) =>
        drawCircle(3.25)
          .translate(x, y)
          .sketchOnPlane('XY', floor - 2.4)
          .extrude(2.4),
      ),
    );
    tools[0] = tools[0].fuse(makeCompound(holes));
    tools.push(makeBaseBox(21.4, 21.4, 4));
  }
  const plate = drawRoundedRectangle(pitch * across, pitch * deep, 4)
    .sketchOnPlane('XY')
    .extrude(floor + 4.65);
  return plate.translate((pitch / 2) * (across - 1), (pitch / 2) * (deep - 1), 0).cut(makeCompound(cells(tools)));
}
