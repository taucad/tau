import { draw, drawCircle, drawRectangle, makeBaseBox } from 'replicad';
import { mm, oneOf } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  colour: oneOf('red', ['red', 'green', 'blue', 'yellow', 'white']),
  dome: mm(5),
  flange: mm(5.9),
  rim: mm(1),
  height: mm(8.6),
  flat: mm(2.5),
  pitch: mm(2.54),
  leg: mm(0.5),
  cathode: mm(27),
  anode: mm(28.5),
};

const lens = { red: '#e0262b', green: '#25b34b', blue: '#2a62e0', yellow: '#f2c21b', white: '#f3f4ee' };

export default function main({ colour, dome, flange, rim, height, flat, pitch, leg, cathode, anode } = defaultParams) {
  const r = dome / 2;
  const bulb = draw([0, rim])
    .hLineTo(r)
    .vLineTo(height - r)
    .tangentArcTo([0, height])
    .close()
    .sketchOnPlane('XZ')
    .revolve();
  const foot = drawCircle(flange / 2)
    .cut(drawRectangle(flange, flange).translate(-flat - flange / 2, 0))
    .sketchOnPlane('XY')
    .extrude(rim);
  const wire = (length) => makeBaseBox(leg, leg, length).translate(0, 0, -length);
  return [
    { shape: bulb, name: 'Dome', color: lens[colour] },
    { shape: foot, name: 'Flange', color: lens[colour] },
    { shape: wire(cathode).translate(-pitch / 2, 0, 0), name: 'Cathode', color: '#c9ccd1' },
    { shape: wire(anode).translate(pitch / 2, 0, 0), name: 'Anode', color: '#c9ccd1' },
  ];
}
