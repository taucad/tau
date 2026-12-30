/** A plate with a rib under its middle and a round where the two meet. */
import { draw } from 'replicad';
import type { Shape3D } from 'replicad';

export const defaultParams = {
  rib: 4.4, // How thick the rib is
  round: 4, // Where the rib meets the plate
};

export default function main(p = defaultParams): Shape3D {
  const half = p.rib / 2;
  return draw([-20, 0])
    .lineTo([-half, 0])
    .lineTo([-half, -12])
    .lineTo([half, -12])
    .lineTo([half, 0])
    .lineTo([20, 0])
    .lineTo([20, 3])
    .lineTo([-20, 3])
    .close()
    .sketchOnPlane('XY')
    .extrude(80)
    .fillet(p.round, (edge) => edge.inDirection('Z').inBox([-10, -1, 0], [10, 1, 80]));
}
