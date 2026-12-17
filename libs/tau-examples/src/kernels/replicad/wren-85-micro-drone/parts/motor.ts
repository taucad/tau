import { draw, type Shape3D } from 'replicad';
import { motor } from '../lib/params.js';

/**
 * 8.5 x 20 mm coreless brushed motor, modelled about its own axis with the top of the
 * can at Z = 0: steel can, plastic brush end cap and a 1.0 mm shaft.
 */
export function buildMotor(): {
  can: Shape3D;
  endCap: Shape3D;
  shaft: Shape3D;
} {
  const { canRadius, canLength, shaftRadius, shaftTipZ, canTopZ } = motor;
  const capHeight = 2.4;
  const can = draw([shaftRadius, 0.5])
    .hLineTo(1.6)
    .vLineTo(0)
    .hLineTo(canRadius - 0.7)
    .cubicBezierCurveTo(
      [canRadius, -0.7],
      [canRadius - 0.3, 0],
      [canRadius, -0.3],
    )
    .vLineTo(-(canLength - capHeight))
    .hLineTo(shaftRadius)
    .close()
    .sketchOnPlane('XZ')
    .revolve();
  const endCap = draw([0, -(canLength - capHeight)])
    .hLineTo(canRadius)
    .vLineTo(-(canLength - 0.5))
    .lineTo([canRadius - 0.5, -canLength])
    .hLineTo(0)
    .close()
    .sketchOnPlane('XZ')
    .revolve();
  const shaft = draw([0, -(canLength - capHeight)])
    .hLineTo(shaftRadius)
    .vLineTo(shaftTipZ - canTopZ - 0.15)
    .lineTo([shaftRadius - 0.15, shaftTipZ - canTopZ])
    .hLineTo(0)
    .close()
    .sketchOnPlane('XZ')
    .revolve();
  return { can, endCap, shaft };
}

export default function main() {
  const { can, endCap, shaft } = buildMotor();
  return [
    {
      shape: can,
      name: 'motor/can',
      color: '#c9ccd1',
      metalness: 0.9,
      roughness: 0.32,
    },
    { shape: endCap, name: 'motor/end-cap', color: '#2b2f36', roughness: 0.6 },
    {
      shape: shaft,
      name: 'motor/shaft',
      color: '#8d9299',
      metalness: 1,
      roughness: 0.25,
    },
  ];
}
