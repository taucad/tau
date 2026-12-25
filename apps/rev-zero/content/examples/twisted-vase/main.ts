/**
 * Parametric Wavy Vase
 * A vase with adjustable dimensions and wavy edges.
 */
import { drawCircle, drawPolysides, polysideInnerRadius } from 'replicad';
import type { Shape3D } from 'replicad';

export const defaultParams = {
  // Height of the vase
  height: 150, // [80:5:240]
  // Radius at the bottom
  radius: 40, // [30:1:60]
  // Number of sides
  sidesCount: 12, // [6:1:16]
  // How far each side bows; below zero it bows in
  sideRadius: -2, // [-5:0.5:5]
  // How many sides it turns past from bottom to top
  sideTwist: 6, // [0:1:8]
  // How much wider the top is
  endFactor: 1.5, // [0.8:0.05:1.8]
  // Rounding of the rim
  topFillet: 0, // [0:0.1:0.6]
  // Rounding of the bottom
  bottomFillet: 5, // [1:0.5:6]
  // Inside
  holeMode: 1, // [0:Solid, 1:Round inside, 2:Even wall]
  // Wall thickness
  wallThickness: 2, // [1.2:0.1:4]
};

export default function main(p = defaultParams): Shape3D {
  const extrusionProfile = p.endFactor
    ? Object.freeze({
        profile: 's-curve',
        endFactor: p.endFactor,
      })
    : undefined;
  const twistAngle = (360 / p.sidesCount) * p.sideTwist;

  let shape = drawPolysides(p.radius, p.sidesCount, -p.sideRadius)
    .sketchOnPlane()
    .extrude(p.height, {
      twistAngle,
      extrusionProfile,
    });

  if (p.bottomFillet) {
    shape = shape.fillet(p.bottomFillet, (edgeFinder) =>
      edgeFinder.inPlane('XY'),
    );
  }

  if (p.holeMode === 1 || p.holeMode === 2) {
    const holeHeight = p.height - p.wallThickness;

    let hole;
    if (p.holeMode === 1) {
      const insideRadius =
        polysideInnerRadius(p.radius, p.sidesCount, p.sideRadius) -
        p.wallThickness;

      hole = drawCircle(insideRadius).sketchOnPlane().extrude(holeHeight, {
        extrusionProfile,
      });

      shape = shape.cut(
        hole
          .fillet(
            Math.max(p.wallThickness / 3, p.bottomFillet - p.wallThickness),
            (edgeFinder) => edgeFinder.inPlane('XY'),
          )
          .translate([0, 0, p.wallThickness]),
      );
    } else {
      shape = shape.shell(p.wallThickness, (faceFinder) =>
        faceFinder.inPlane('XY', p.height),
      );
    }
  }

  if (p.topFillet) {
    shape = shape.fillet(p.topFillet, (edgeFinder) =>
      edgeFinder.inPlane('XY', p.height),
    );
  }

  return shape;
}
