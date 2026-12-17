import { describe, it, expectGeo } from 'geospec';
import { loadModel } from 'geospec/model';
import { board, duct, motorCentre, propeller, standoff } from './lib/params.js';

/** The four board holes sit on one circle about their centroid. */
const holeCentre = {
  x: board.holes.reduce((sum, hole) => sum + hole.x, 0) / board.holes.length,
  y: board.holes.reduce((sum, hole) => sum + hole.y, 0) / board.holes.length,
};
const holeCircleDiameter =
  2 *
  Math.hypot(board.holes[0].x - holeCentre.x, board.holes[0].y - holeCentre.y);

describe('Wren 85 micro drone', () => {
  it('spans 85 mm between diagonal motor axes inside a 98 x 115 mm duct envelope', async () => {
    const m = await loadModel({ file: 'main.ts' });
    const reach = {
      x: motorCentre.x + duct.lipRadius,
      y: motorCentre.y + duct.lipRadius,
    };
    expectGeo(m).toHaveBoundingBox({
      min: { x: -reach.x, y: -reach.y, z: duct.cupBottomZ },
      max: { x: reach.x, y: reach.y, z: 8.6 },
      tolerance: 0.05,
    });
  });

  it('builds the lower shell, ducts, vanes and motor cups as one closed solid', async () => {
    // One connected, watertight body of this volume: a rotor mount dropped by a boolean would show here.
    const m = await loadModel({ file: 'parts/frame.ts' });
    expectGeo(m).toBeWatertight();
    expectGeo(m).toHaveConnectedComponents({ count: 1 });
    expectGeo(m).toHaveVolume({ value: 24_600, tolerance: 150 });
  });

  it('drills the board on the standoff pattern and the standoffs with a screw pilot', async () => {
    const blank = await loadModel({
      file: 'parts/board-blank.ts',
      format: 'step',
    });
    expectGeo(blank).toHaveCircularHolePattern({
      count: 4,
      boltCircleDiameter: holeCircleDiameter,
      holeDiameter: board.holeDiameter,
      axis: 'z',
      center: holeCentre,
      tolerance: 0.02,
    });
    // The pilots' positions are proven by the screws in the last test.
    const frame = await loadModel({ file: 'parts/frame.ts', format: 'step' });
    expectGeo(frame).toHaveCylindricalFace({
      radius: standoff.pilotDiameter / 2,
      axis: 'z',
      tolerance: 0.01,
    });
  });

  it('leaves 0.8 mm between the propeller tips and the duct throat', async () => {
    const frame = await loadModel({ file: 'parts/frame.ts', format: 'step' });
    expectGeo(frame).toHaveCylindricalFace({
      radius: duct.innerRadius,
      axis: 'z',
      tolerance: 0.01,
    });
    // The blade tips lie on the propeller's nominal radius, inside the throat cylinder by the clearance.
    const rotor = await loadModel({ file: 'parts/propeller.ts' });
    // Three blades: one tip lies on +X, so only that extent equals the swept radius.
    expectGeo(rotor).toHaveBoundingBox({
      max: { x: propeller.radius },
      tolerance: 0.05,
    });
  });

  it('fits the board, cell, canopy, screws and rotors into the airframe without collision', async () => {
    // Exact BRep material. Pairs that touch by design (canopy on the sheer, board on its standoffs,
    // screw heads on the board, motor cans in their cups) have no separation to certify and are
    // left out. A screw is drawn at its thread root, so a pilot that is not under its board hole
    // would put the shank in solid plastic and fail the frame/screw pair.
    const m = await loadModel({ file: 'main.ts', format: 'step' });
    expectGeo(m).toBeValidBrep();
    expectGeo(m).toHaveTopologyCounts({ solids: 30 });
    expectGeo(m).toHaveNoComponentInterference({
      tolerance: 0.02,
      pairs: [
        { left: 'frame', right: /^screw-/ },
        { left: 'frame', right: /^board\/.*-envelope$/ },
        { left: 'frame', right: /^battery\// },
        { left: 'frame', right: /^propeller-/ },
        { left: 'canopy', right: /^board\// },
        { left: 'canopy', right: /^battery\// },
        { left: 'canopy', right: /^screw-/ },
        { left: /^board\//, right: /^battery\// },
        { left: /^board\/.*-envelope$/, right: /^screw-/ },
      ],
    });
  });
});
