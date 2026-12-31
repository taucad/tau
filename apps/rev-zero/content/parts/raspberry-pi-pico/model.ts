import { drawCircle, drawRoundedRectangle, makeBaseBox } from 'replicad';

export default function main() {
  const holes = [-23.5, 23.5].flatMap((x) => [-5.7, 5.7].map((y) => drawCircle(1.05).translate(x, y)));
  const board = holes
    .reduce((plate, hole) => plate.cut(hole), drawRoundedRectangle(51, 21, 0.5))
    .sketchOnPlane('XY')
    .extrude(1);
  const usb = makeBaseBox(6, 8, 2.9).translate(-23.8, 0, 1);
  const chip = makeBaseBox(7, 7, 0.9).translate(0, 0, 1);
  return [
    { shape: board, name: 'Board', color: '#2f7d4f' },
    { shape: usb, name: 'USB socket', color: '#b8b8b8' },
    { shape: chip, name: 'RP2040', color: '#222222' },
  ];
}
