import { draw, drawRectangle, loft, makeBaseBox, makeCylinder } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  socket: false,
  pins: 8,
  row: mm(7.62),
  length: mm(9.27),
  width: mm(6.35),
  body: mm(3.3),
  above: mm(0.38),
  tail: mm(3.3),
  lead: mm(0.46),
  shoulder: mm(1.52),
  frame: mm(10.16),
  frameWidth: mm(10),
  frameHeight: mm(4.8),
};

const black = '#2b2b2e';
const tin = '#c9ccd1';

export default function main({
  socket,
  pins,
  row,
  length,
  width,
  body,
  above,
  tail,
  lead,
  shoulder,
  frame,
  frameWidth,
  frameHeight,
} = defaultParams) {
  const half = pins / 2;
  const middle = body / 2;
  // Two drafted halves meet where the leads leave the body; pin 1 is at -X and -Y, by the notch and the dimple.
  const slab = (inset, at) => drawRectangle(length - 2 * inset, width - 2 * inset).sketchOnPlane('XY', at);
  const lower = slab(0.3, above).loftWith(slab(0, above + middle), { ruled: true });
  const upper = slab(0, above + middle).loftWith(slab(0.3, above + body), { ruled: true });
  const notch = makeCylinder(0.8, 0.5, [0.3 - length / 2, 0, above + body - 0.5]);
  const dimple = makeCylinder(0.5, 0.15, [1.8 - length / 2, 1.5 - width / 2, above + body - 0.15]);
  const chip = upper.cut(notch).cut(dimple);

  // A lead leaves the body, turns down at its row and narrows to its tip. In a socket the tip is out of sight.
  const thick = 0.25;
  const out = row / 2 + thick / 2;
  const deep = socket ? 0 : tail;
  const side = draw([width / 2, above + middle + thick])
    .hLineTo(out - 0.25)
    .tangentArcTo([out, above + middle])
    .vLineTo(-deep)
    .hLine(-thick)
    .vLineTo(above + middle)
    .hLineTo(width / 2)
    .close()
    .sketchOnPlane('YZ', -shoulder / 2)
    .extrude(shoulder);
  const front = draw([-shoulder / 2, above + body])
    .hLineTo(shoulder / 2)
    .vLineTo(0)
    .hLineTo(lead / 2)
    .vLineTo(0.5 - deep)
    .lineTo([lead / 4, -deep])
    .hLineTo(-lead / 4)
    .lineTo([-lead / 2, 0.5 - deep])
    .vLineTo(0)
    .hLineTo(-shoulder / 2)
    .close();
  const leg = socket ? side : side.intersect(front.sketchOnPlane('XZ').extrude(-row));
  const place = (shape) =>
    Array.from({ length: pins }, (_, at) => {
      const near = at < half;
      const x = ((near ? at : pins - 1 - at) - (half - 1) / 2) * 2.54;
      return (near ? shape.clone().mirror('XZ') : shape.clone()).translate(x, 0, 0);
    });
  const lift = socket ? frameHeight : 0;
  const parts = [
    { shape: lower.translate(0, 0, lift), name: 'Body, lower half', color: black },
    { shape: chip.translate(0, 0, lift), name: 'Body', color: black },
    ...place(leg).map((shape, at) => ({ shape: shape.translate(0, 0, lift), name: `Pin ${at + 1}`, color: tin })),
  ];
  if (!socket) return parts;

  const window = row - 3.2;
  const holder = drawRectangle(frame, frameWidth)
    .cut(drawRectangle(frame - 4, window))
    .sketchOnPlane('XY', 0.5)
    .extrude(frameHeight - 0.5);
  const contact = makeBaseBox(0.6, 0.15, 3.65).translate(0, row / 2, -3.15);
  return [
    ...parts,
    { shape: holder, name: 'Socket', color: black },
    ...place(contact).map((shape, at) => ({ shape, name: `Contact ${at + 1}`, color: tin })),
  ];
}
