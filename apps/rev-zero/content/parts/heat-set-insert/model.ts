import { draw } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  d: mm(3),
  pitch: mm(0.5),
  outside: mm(4.6),
  end: mm(3.9),
  l: mm(5.7),
};

// One profile turned round Z: two bands where the knurls are with a groove between them, a cone, a neck and the end that finds
// the hole. The bands are as wide as the knurls.
export default function main({ d, pitch, outside, end, l } = defaultParams) {
  const core = d / 2 - 0.54125 * pitch;
  const sunk = d / 2 - core;
  const [band, foot] = [outside / 2, end / 2];
  const neck = foot - (foot - d / 2) * 0.3;
  return draw([d / 2, 0])
    .lineTo([band, 0])
    .lineTo([band, -l * 0.28])
    .lineTo([neck, -l * 0.28])
    .lineTo([neck, -l * 0.39])
    .lineTo([band, -l * 0.39])
    .lineTo([band, -l * 0.66])
    .lineTo([neck, -l * 0.76])
    .lineTo([neck, -l * 0.86])
    .lineTo([foot, -l * 0.86])
    .lineTo([foot, -l * 0.97])
    .lineTo([foot - l * 0.03, -l])
    .lineTo([d / 2, -l])
    .lineTo([core, sunk - l])
    .lineTo([core, -sunk])
    .close()
    .sketchOnPlane('XZ')
    .revolve();
}
