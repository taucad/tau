import { draw, drawCircle, drawRectangle, makeCompound, makeCylinder } from 'replicad';
import type { Shape3D } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  height: mm(75),
  open: mm(50),
  leaf: mm(1.5),
  knuckle: mm(7.3),
  hole: mm(5.7),
  holes: 3,
  knuckles: 5,
  // One of its pieces alone, by the name that the datasheet has for it. With nothing said it is the whole part.
  piece: '',
};

const play = 0.2;

export default function main({ height, open, leaf, knuckle, hole, holes, knuckles, piece } = defaultParams) {
  const pin = knuckle / 2 - leaf;
  const edge = knuckle / 2 + play;
  // A leaf seen along the pin: flat plate and rolled knuckle in one outline.
  const outline = drawRectangle(open / 2, leaf)
    .translate(open / 4, 0)
    .fuse(drawCircle(knuckle / 2))
    .cut(drawCircle(pin));
  // A screw hole with its countersink, about its own axis.
  const wide = hole / 2 + leaf * 0.8;
  const screw = draw([0, -leaf])
    .hLine(hole / 2)
    .vLineTo(-leaf * 0.3)
    .lineTo([wide, leaf / 2])
    .vLineTo(leaf)
    .hLineTo(0)
    .close()
    .sketchOnPlane('XY')
    .revolve([0, 1, 0]);

  const makeLeaf = (first: number): Shape3D => {
    const pitch = height / knuckles;
    const tools: Shape3D[] = [];
    for (let i = first; i < knuckles; i += 2) {
      tools.push(
        drawRectangle(2 * edge, 2 * edge)
          .sketchOnPlane('XY', i * pitch - play / 2)
          .extrude(pitch + play) as Shape3D,
      );
    }
    for (let i = 0; i < holes; i++) {
      // The holes stand in a zigzag where there are more than two.
      const aside = holes > 2 ? (i % 2 ? 1 : -1) * 0.12 : 0;
      tools.push(
        screw
          .clone()
          .translate(
            edge + (open / 2 - edge) * (0.5 + aside),
            0,
            height * (0.16 + (0.68 * i) / (holes - 1)),
          ) as Shape3D,
      );
    }
    return outline
      .sketchOnPlane('XY')
      .extrude(height)
      .cut(makeCompound(tools) as Shape3D) as Shape3D;
  };

  const makeFixed = () => [
    { shape: makeLeaf(1), name: 'Leaf with the end knuckles', color: '#b8bcc2' },
    { shape: makeCylinder(pin, height), name: 'Pin', color: '#8e9399' },
  ];
  const makeSwing = () => [{ shape: makeLeaf(0).mirror('YZ'), name: 'Leaf between them', color: '#b8bcc2' }];
  return [...(piece === 'Swing' ? [] : makeFixed()), ...(piece === 'Leaf' ? [] : makeSwing())];
}
