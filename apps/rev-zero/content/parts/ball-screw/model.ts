import { draw, drawCircle, drawRectangle, makeCylinder } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  d: mm(16),
  flange: mm(48),
  flats: mm(40),
  thick: mm(10),
  long: mm(50),
  body: mm(28),
  circle: mm(38),
  hole: mm(5.5),
  end: mm(10),
  seat: mm(12),
  endLength: mm(15),
  seatLength: mm(39),
  far: mm(10),
  farLength: mm(11),
  groove: mm(9.6),
  grooveAt: mm(8),
  grooveWidth: mm(1.15),
  length: mm(300),
};

const C = 0.5;

export default function main(p = defaultParams) {
  const {
    d,
    flange,
    flats,
    thick,
    long,
    body,
    circle,
    hole,
    end,
    seat,
    endLength,
    seatLength,
    far,
    farLength,
    groove,
    grooveAt,
    grooveWidth,
    length,
  } = p;
  const from = endLength + seatLength;
  const to = length - farLength;
  const screw = draw([0, 0])
    .hLine(end / 2 - C)
    .line(C, C)
    .vLineTo(endLength)
    .hLineTo(seat / 2 - C)
    .line(C, C)
    .vLineTo(from)
    .hLineTo(d / 2 - C)
    .line(C, C)
    .vLineTo(to - C)
    .line(-C, C)
    .hLineTo(far / 2)
    .vLine(grooveAt)
    .hLineTo(groove / 2)
    .vLine(grooveWidth)
    .hLineTo(far / 2)
    .vLineTo(length - C)
    .line(-C, C)
    .hLineTo(0)
    .close()
    .sketchOnPlane('XZ')
    .revolve();

  // The six holes stand in two threes, because the flats cut the other sides of the flange away.
  const foot = (from + to - long) / 2;
  const holes = [-45, 0, 45, 135, 180, 225].map((turn) =>
    makeCylinder(hole / 2, thick, [circle / 2, 0, foot]).rotate(turn),
  );
  const barrel = draw([0, foot])
    .hLine(body / 2)
    .vLine(long - C)
    .line(-C, C)
    .hLineTo(0)
    .close()
    .sketchOnPlane('XZ')
    .revolve();
  const nut = drawCircle(flange / 2)
    .intersect(drawRectangle(flange, flats))
    .sketchOnPlane('XY', foot)
    .extrude(thick)
    .fuse(barrel)
    .cutAll([makeCylinder(d / 2, long, [0, 0, foot]), ...holes]);
  return [
    { shape: screw, name: 'Screw' },
    { shape: nut, name: 'Nut', color: '#6f7780' },
  ];
}
