import { draw, drawCircle, drawRoundedRectangle, makeBaseBox, makeCompound, makeCylinder } from 'replicad';
import { mm, oneOf } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  mount: oneOf('plate', ['plate', 'stem']),
  diameter: mm(50),
  width: mm(19),
  height: mm(71),
  offset: mm(23),
  head: mm(43),
  long: mm(60),
  wide: mm(60),
  holeX: mm(43),
  holeY: mm(43),
  hole: mm(6.2),
  slot: mm(5),
  // One of its pieces alone, by the name that the datasheet has for it. With nothing said it is the whole part.
  piece: '',
};

export default function main({
  mount,
  diameter,
  width,
  height,
  offset,
  head,
  long,
  wide,
  holeX,
  holeY,
  hole,
  slot,
  piece,
} = defaultParams) {
  const r = diameter / 2;
  const large = diameter >= 50;
  const [sheet, axle, eye] = large ? [2.5, 4, 8] : [1.5, 2, 5];
  const [bridge, swivel] = [diameter + 1.5, diameter + 1.5 + sheet];
  const upper = mount === 'plate' ? height - sheet : height;
  const lying = (radius, long) => makeCylinder(radius, long, [-offset, long / 2, r], [0, -1, 0]);

  // Everything hangs from the swivel, whose axis is Z; the wheel trails behind it. The fork's top stays under the round head.
  const gap = width + 2;
  const top = Math.sqrt((head / 2) ** 2 - (gap / 2 + sheet) ** 2);
  const fork = draw([top, swivel])
    .lineTo([eye - offset, r])
    .threePointsArcTo([-eye - offset, r], [-offset, r - eye])
    .lineTo([-top, swivel])
    .close()
    .sketchOnPlane('XZ', -gap / 2 - sheet)
    .extrude(gap + 2 * sheet)
    .cut(makeBaseBox(4 * diameter, gap, bridge))
    .cut(lying(axle, 2 * gap));
  const wheel = lying(r, width)
    .chamfer(width * 0.15)
    .cut(lying(axle, width));
  const race = draw([0, swivel])
    .lineTo([head / 2, swivel])
    .lineTo([head / 2, (swivel + upper) / 2])
    .lineTo([head * 0.38, upper])
    .lineTo([0, upper])
    .close()
    .sketchOnPlane('XZ')
    .revolve();

  // A hole is a slot where the plate takes two spacings.
  const opening = (x, y) => {
    const round = slot
      ? drawRoundedRectangle(slot * Math.SQRT2 + hole, hole, hole / 2 - 0.001).rotate(x * y > 0 ? 45 : -45)
      : drawCircle(hole / 2);
    return round
      .translate((x * holeX) / 2, (y * holeY) / 2)
      .sketchOnPlane('XY', upper)
      .extrude(sheet);
  };
  const fixing =
    mount === 'plate'
      ? {
          name: 'Plate',
          shape: drawRoundedRectangle(long, wide, 3)
            .sketchOnPlane('XY', upper)
            .extrude(sheet)
            .cut(makeCompound([opening(1, 1), opening(-1, 1), opening(-1, -1), opening(1, -1)])),
        }
      : {
          name: 'Stem',
          shape: makeCylinder(5, 30, [0, 0, height]).chamfer(1, (edge) => edge.inPlane('XY', height + 30)),
        };

  const all = [
    { ...fixing, color: '#c4c7c9' },
    { shape: race, name: 'Swivel head', color: '#b0b4b8' },
    { shape: fork, name: 'Fork', color: '#c4c7c9' },
    { shape: wheel, name: 'Wheel', color: '#5a5e62' },
    { shape: lying(axle, width + 12), name: 'Axle', color: '#8c9196' },
  ];
  const pieceOf = (name: string): string =>
    name === 'Wheel' ? 'Wheel' : name === 'Fork' || name === 'Axle' ? 'Fork' : 'Mount';
  return all.filter((one) => !piece || piece === pieceOf(one.name));
}
