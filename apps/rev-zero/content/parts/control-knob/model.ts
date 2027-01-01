import { draw, drawCircle, makeBaseBox, makeCylinder } from 'replicad';
import { mm, oneOf } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  diameter: mm(16.2),
  height: mm(13.9),
  shaft: oneOf('6 mm D', ['6 mm D', '6 mm knurled', '6.35 mm round']),
};

// An outline with that many teeth, between two radii.
const toothed = (teeth, outer, inner) => {
  const at = (n) => {
    const [radius, angle] = [n % 2 ? inner : outer, (Math.PI * n) / teeth];
    return [radius * Math.cos(angle), radius * Math.sin(angle)];
  };
  return Array.from({ length: 2 * teeth - 1 }, (_, n) => at(n + 1))
    .reduce((pen, point) => pen.lineTo(point), draw(at(0)))
    .close();
};

export default function main({ diameter, height, shaft } = defaultParams) {
  const r = diameter / 2;
  const grip = r * 0.8;
  const [skirt, waist, bevel] = [height * 0.18, height * 0.3, height * 0.05];
  const deep = Math.min(12.3, height - 1.6);

  const foot = draw([0, 0])
    .lineTo([r, 0])
    .lineTo([r, skirt])
    .lineTo([grip, waist])
    .lineTo([0, waist])
    .close()
    .sketchOnPlane('XZ')
    .revolve();
  const cap = draw([0, waist])
    .lineTo([grip, waist])
    .lineTo([grip, height - bevel])
    .lineTo([grip - bevel, height])
    .lineTo([0, height])
    .close()
    .sketchOnPlane('XZ')
    .revolve();
  const fluted = toothed(36, grip, grip * 0.95)
    .sketchOnPlane('XY', waist)
    .extrude(height - waist)
    .intersect(cap);
  // The line that says where the knob stands points along +X, away from the flat of a D shaft.
  const line = makeBaseBox(r, 0.8, 1).translate(r / 2, 0, height - 0.5);

  const bores = {
    '6 mm D': () => drawCircle(3).cut(draw([-2, -4]).lineTo([-2, 4]).lineTo([-4, 4]).lineTo([-4, -4]).close()),
    '6 mm knurled': () => toothed(18, 3, 2.6),
    '6.35 mm round': () => drawCircle(3.175),
  };
  const body = foot.fuse(fluted).cut(line).cut(bores[shaft]().sketchOnPlane('XY').extrude(deep));
  // A round shaft has nothing to turn the knob by, so a grub screw holds it.
  return shaft === '6.35 mm round' ? body.cut(makeCylinder(1.75, r, [0, 0, deep / 2], [-1, 0, 0])) : body;
}
