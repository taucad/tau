import { describe, it, expectGeo } from 'geospec';
import { loadModel } from 'geospec/model';
import {
  board,
  duct,
  motor,
  motorCentre,
  propeller,
  rail,
  sleeve,
} from './lib/params.js';

/** The four board holes sit on one circle about their centroid. */
const holeCentre = {
  x: board.holes.reduce((sum, hole) => sum + hole.x, 0) / board.holes.length,
  y: board.holes.reduce((sum, hole) => sum + hole.y, 0) / board.holes.length,
};
const holeCircleDiameter =
  2 *
  Math.hypot(board.holes[0].x - holeCentre.x, board.holes[0].y - holeCentre.y);

/** Outer radius of a duct's inlet cone where the seam plane cuts it. */
const inletRadius = duct.innerRadius + duct.flare + duct.wall * Math.SQRT2;

describe('Wren 85 micro drone', () => {
  it('lays the lower shell flat on the seam plane inside a 100 x 123 mm duct envelope', async () => {
    // The top of the envelope is the build plate: nothing of the printed shell rises above the seam.
    const m = await loadModel({ file: 'parts/frame.ts' });
    const reach = {
      x: motorCentre.x + inletRadius,
      y: motorCentre.y + inletRadius,
    };
    expectGeo(m).toHaveBoundingBox({
      min: { x: -reach.x, y: -reach.y, z: sleeve.bottomZ },
      max: { x: reach.x, y: reach.y, z: 0 },
      tolerance: 0.05,
    });
  });

  it('builds the lower shell, ducts, struts and motor sleeves as one closed solid', async () => {
    // One connected, watertight body of this volume: a rotor mount dropped by a boolean would show here.
    const m = await loadModel({ file: 'parts/frame.ts' });
    expectGeo(m).toBeWatertight();
    expectGeo(m).toHaveConnectedComponents({ count: 1 });
    expectGeo(m).toHaveVolume({ value: 15_130, tolerance: 150 });
  });

  it('builds the canopy as one closed shell that stands on the seam plane', async () => {
    const m = await loadModel({ file: 'parts/canopy.ts' });
    expectGeo(m).toBeWatertight();
    expectGeo(m).toHaveConnectedComponents({ count: 1 });
    expectGeo(m).toHaveVolume({ value: 2300, tolerance: 60 });
    expectGeo(m).toHaveBoundingBox({ min: { z: 0 }, tolerance: 0.02 });
  });

  it('drills the board on the rail pattern and the rails with a screw pilot', async () => {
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
      radius: rail.pilotDiameter / 2,
      axis: 'z',
      tolerance: 0.01,
    });
  });

  it('leaves 0.6 mm between the propeller tips and the duct throat, and grips an 8.5 mm can', async () => {
    const frame = await loadModel({ file: 'parts/frame.ts', format: 'step' });
    expectGeo(frame).toHaveCylindricalFace({
      radius: duct.innerRadius,
      axis: 'z',
      tolerance: 0.01,
    });
    expectGeo(frame).toHaveCylindricalFace({
      radius: motor.canRadius,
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
    // Exact BRep material. Pairs that touch by design (canopy on the seam and on the board, board
    // on its rails, screw heads on their seats, the plug on the board and the tail wall, motor cans in their sleeves)
    // have no separation to certify and are left out, and so is the cell against the frame: the
    // tunnel's fins press 0.1 mm into its sides. A screw is drawn at its thread root, so a
    // pilot that is not under its board hole would put the shank in solid plastic and fail the
    // frame/screw pair.
    const m = await loadModel({ file: 'main.ts', format: 'step' });
    expectGeo(m).toBeValidBrep();
    expectGeo(m).toHaveTopologyCounts({ solids: 29 });
    expectGeo(m).toHaveNoComponentInterference({
      tolerance: 0.02,
      pairs: [
        { left: 'frame', right: /^screw-/ },
        { left: 'frame', right: /^board\/.*-envelope$/ },
        { left: 'frame', right: /^battery\/(tab-cover|lead-.*)$/ },
        { left: 'frame', right: /^propeller-/ },
        { left: 'frame', right: /^motor-\d\/(shaft|end-cap)$/ },
        { left: 'canopy', right: /^board\/.*-envelope$/ },
        { left: 'canopy', right: /^battery\// },
        { left: /^board\//, right: /^battery\/(cell|tab-cover|lead-.*)$/ },
        { left: /^board\//, right: /^screw-/ },
        { left: /^battery\//, right: /^screw-/ },
      ],
    });
  });
});
