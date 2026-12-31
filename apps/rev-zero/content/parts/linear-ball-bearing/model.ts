import { draw } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  d: mm(8),
  D: mm(15),
  L: mm(24),
  B: mm(17.5),
  W: mm(1.1),
  D1: mm(14.3),
};

// The steel sleeve with its two grooves, and the plastic cage with its seals, each turned from one outline.
export default function main({ d, D, L, B, W, D1 } = defaultParams) {
  const inside = D / 2 - 0.15 * (D - d);
  const bevel = (D - d) / 20;
  const turned = (half) => {
    const [first, ...others] = [...half, ...half.toReversed().map(([radius, z]) => [radius, -z])];
    return others
      .reduce((pen, point) => pen.lineTo(point), draw(first))
      .close()
      .sketchOnPlane('XZ')
      .revolve();
  };
  const sleeve = turned([
    [inside, L / 2],
    [D / 2 - bevel, L / 2],
    [D / 2, L / 2 - bevel],
    [D / 2, B / 2],
    [D1 / 2, B / 2],
    [D1 / 2, B / 2 - W],
    [D / 2, B / 2 - W],
  ]);
  const cage = turned([
    [d / 2, L / 2 - bevel],
    [inside, L / 2 - bevel],
  ]);
  return [
    { shape: sleeve, name: 'Sleeve', color: '#b9bcc2' },
    { shape: cage, name: 'Cage and seals', color: '#26262a' },
  ];
}
