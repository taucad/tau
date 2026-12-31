import { draw, drawCircle, drawRoundedRectangle, makeBaseBox, makeCylinder, makeSphere } from 'replicad';
import { mm, oneOf } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  mount: oneOf('on the board', ['on the board', 'in a panel']),
  length: mm(14.4),
  width: mm(9),
  height: mm(11),
  axis: mm(6.5),
  bore: mm(6.4),
  depth: mm(9.5),
  pin: mm(2),
  front: mm(3.5),
  waist: mm(8),
  back: mm(10.5),
  crown: mm(3.9),
  first: mm(7.7),
  second: mm(13.7),
  third: mm(10.7),
  aside: mm(4.7),
  tail: mm(3.5),
};

const black = '#26262a';
const tin = '#c9ccd1';

export default function main({
  mount,
  length,
  width,
  height,
  axis,
  bore,
  depth,
  pin,
  front,
  waist,
  back,
  crown,
  first,
  second,
  third,
  aside,
  tail,
} = defaultParams) {
  // The bore, open to -X, and in it the centre pin with its round tip 1.5 behind the opening.
  const x = [1, 0, 0];
  const centre = makeCylinder(pin / 2, depth - 1.5 - pin / 2, [1.5 + pin / 2, 0, axis], x).fuse(
    makeSphere(pin / 2).translate(1.5 + pin / 2, 0, axis),
  );
  const hole = makeCylinder(bore / 2, depth, [0, 0, axis], x);

  if (mount === 'in a panel') {
    const turned = draw([0, 0])
      .vLineTo(width / 2 - 0.5)
      .lineTo([0.5, width / 2])
      .hLineTo(front)
      .vLineTo(waist / 2)
      .hLineTo(length - 2)
      .lineTo([length - 1.4, waist / 2 - 0.7])
      .hLineTo(length)
      .vLineTo(0)
      .close();
    const housing = turned.sketchOnPlane('XZ').revolve(x).cut(hole);
    // Its nut, behind a panel 2 thick.
    const nut = draw([0, back / Math.sqrt(3)])
      .polarLine(back / Math.sqrt(3), -30)
      .polarLine(back / Math.sqrt(3), -90)
      .polarLine(back / Math.sqrt(3), -150)
      .polarLine(back / Math.sqrt(3), 150)
      .polarLine(back / Math.sqrt(3), 90)
      .close()
      .cut(drawCircle(waist / 2))
      .sketchOnPlane('YZ', front + 2)
      .extrude(2);
    const lugs = [
      makeBaseBox(tail, 0.5, 3).translate(0, -4.2, 0.5),
      makeBaseBox(tail, 3, 0.5).translate(0, 1.6, -1.65),
      makeBaseBox(tail, 3, 0.5).translate(0, -1.6, -4.25),
    ];
    return [
      { shape: housing.translate(-front, 0, 0), name: 'Housing', color: black },
      { shape: centre.translate(-front, 0, 0), name: 'Centre pin', color: tin },
      { shape: nut.translate(-front, 0, 0), name: 'Nut', color: tin },
      ...lugs.map((lug, at) => ({
        shape: lug.translate(length - front + tail / 2, 0, 0),
        name: `Terminal ${at + 1}`,
        color: tin,
      })),
    ];
  }

  const face = drawRoundedRectangle(width, height, 0.3)
    .translate(0, height / 2)
    .sketchOnPlane('YZ')
    .extrude(front);
  const rear = draw([-waist / 2, 0])
    .hLineTo(waist / 2)
    .vLineTo(back - crown)
    .tangentArcTo([waist / 2 - crown, back])
    .hLineTo(crown - waist / 2)
    .threePointsArcTo(
      [-waist / 2, back - crown],
      [crown * (1 - Math.SQRT1_2) - waist / 2, back - crown * (1 - Math.SQRT1_2)],
    )
    .close();
  const housing = face.fuse(rear.sketchOnPlane('YZ', front).extrude(length - front)).cut(hole);
  // A flat terminal with a round end, and one that leaves the side of the jack and turns down.
  const terminal = draw([-0.5, 0])
    .vLineTo(0.5 - tail)
    .threePointsArcTo([0.5, 0.5 - tail], [0, -tail])
    .vLineTo(0)
    .close();
  const bent = draw([-waist / 2, 1.4])
    .hLineTo(-aside - 0.2)
    .vLineTo(-tail)
    .hLine(0.4)
    .vLineTo(1)
    .hLineTo(-waist / 2)
    .close();
  return [
    { shape: housing, name: 'Housing', color: black },
    { shape: centre, name: 'Centre pin', color: tin },
    { shape: terminal.sketchOnPlane('YZ', first - 0.2).extrude(0.4), name: 'Terminal 2', color: tin },
    { shape: terminal.sketchOnPlane('YZ', second - 0.2).extrude(0.4), name: 'Terminal 1', color: tin },
    { shape: bent.sketchOnPlane('YZ', third - 0.5).extrude(1), name: 'Terminal 3', color: tin },
  ];
}
