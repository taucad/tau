import { drawCircle, drawRectangle, drawRoundedRectangle, drawText, makeSphere } from 'replicad';
import type { Shape3D, Sketch } from 'replicad';
import { materials, plastic } from './workshop/materials';

export const defaultParams = {
  // What is on it
  top: 'moon', // [moon:Moon, letter:Letter]
  // The letter
  letter: 'R',
  // How high the key is
  height: 9.5, // [8:0.5:12]
  // Room around the cross of the switch
  gap: 0.05, // [0:0.01:0.15]
  // Turned over, to see the cross and the ribs
  below: false,
};

export default function main(p = defaultParams) {
  // A key for the common switch with a cross, 18 mm wide for a grid of 19.05.
  const [foot, crown, wall, dish] = [18, 12.6, 1.5, 0.8];
  const wideAt = (z: number) => foot - ((foot - crown) * z) / p.height;
  const block = (less: number, from: number, to: number) => {
    const slice = (z: number, round: number) => {
      const side = wideAt(z) - 2 * less;
      return drawRoundedRectangle(side, side, round).sketchOnPlane('XY', z) as Sketch;
    };
    return slice(from, 1.2).loftWith(slice(to, 2.6), { ruled: true }) as Shape3D;
  };
  const ball = (radius: number, x: number, y: number, z: number) => makeSphere(radius).translate(x, y, z) as Shape3D;

  let key = block(0, 0, p.height).fillet(0.8, (edge) => edge.inPlane('XY', p.height)) as Shape3D;
  const roof = p.height - dish - 1.6;
  if (p.top === 'moon') {
    // Craters have a raised rim that is 0.3 mm wide. Resin holds that, and melted plastic would not.
    const [r, sunk] = [5.4, 2.2];
    let moon = ball(r, 0, 0, 0);
    const craters = [
      [57, 15, 1.4],
      [46, 95, 1.2],
      [60, 185, 1.1],
      [44, 262, 1.2],
      [83, 90, 0.8],
      [42, 145, 0.7],
      [68, 300, 0.8],
      [38, 320, 0.7],
      [38, 225, 0.6],
      [66, 125, 0.6],
      [36, 55, 0.6],
    ];
    const at = (up: number, around: number, far: number): [number, number, number] => {
      const [a, b] = [(up * Math.PI) / 180, (around * Math.PI) / 180];
      return [far * Math.cos(a) * Math.cos(b), far * Math.cos(a) * Math.sin(b), far * Math.sin(a)];
    };
    for (const [up, around, size] of craters)
      moon = moon.fuse(ball(size + 0.3, ...at(up, around, r - size * 0.75))) as Shape3D;
    for (const [up, around, size] of craters) moon = moon.cut(ball(size, ...at(up, around, r - size * 0.1))) as Shape3D;
    key = key.fuse(moon.translate(0, 0, p.height - sunk) as Shape3D) as Shape3D;
  } else {
    // A dish for the finger, and the letter 0.3 mm deep in its floor.
    const round = 32;
    key = key.cut(ball(round, 0, 0, p.height - dish + round)) as Shape3D;
    const letter = drawText(p.letter.slice(0, 2), { fontSize: 7 });
    const [x, y] = letter.boundingBox.center;
    const floor = p.height - dish - 0.3;
    key = key.cut(letter.translate(-x, -y).sketchOnPlane('XY', floor).extrude(3) as Shape3D) as Shape3D;
  }
  // What is hollow opens downwards, so the resin runs out.
  key = key.cut(block(wall, -0.01, roof)) as Shape3D;

  // The post takes the cross of the switch, 4 by 1.17 mm. Ribs carry the push out to the walls.
  const [long, thin] = [4 + 2 * p.gap, 1.17 + 2 * p.gap];
  const cross = drawRectangle(long, thin).fuse(drawRectangle(thin + 0.12, long));
  const reach = wideAt(roof) - 2 * wall + 0.6;
  const ribs = drawRectangle(reach, 1).fuse(drawRectangle(1, reach));
  key = key
    .fuse(ribs.sketchOnPlane('XY', roof - 1.5).extrude(2) as Shape3D)
    .fuse(drawCircle(2.8).sketchOnPlane('XY', 0.6).extrude(roof) as Shape3D)
    .cut(cross.sketchOnPlane('XY', 0).extrude(4.6) as Shape3D) as Shape3D;
  const seen = p.below ? key.rotate(180, [0, 0, p.height / 2], [1, 0, 0]) : key;
  return { shape: seen, name: 'Key', ...plastic('#cfd2d6', materials.resin) };
}
