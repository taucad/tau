import { describe, expect, it } from 'vitest';
import {
  brepTableFreeformAtRest,
  brepTableRungOf,
  brepTableRungs,
  governBrepTableFrame,
  initialBrepTableGovernor,
} from '#graphics/three/materials/brep-table-governor.js';
import { fieldFrameBudgetMilliseconds, fieldStepRungs } from '#graphics/three/materials/field-guards.js';

describe('BRep table governor', () => {
  it('should have one rung for each of the field governor, the first at full resolution with the technique at rest', () => {
    expect(brepTableRungs).toHaveLength(fieldStepRungs.length);
    expect(brepTableRungOf(initialBrepTableGovernor)).toEqual({
      resolutionScale: 1,
      freeform: brepTableFreeformAtRest,
    });
  });

  it('should draw freeform faces as evaluated grids at rest until the hardware gate rules (D22, H3)', () => {
    expect(brepTableFreeformAtRest).toBe('grid');
    expect(brepTableRungs.every((rung) => rung.freeform === 'grid')).toBe(true);
  });

  it('should step down a rung after two slow frames, lowering resolution and drawing freeform faces as grids', () => {
    const slow = fieldFrameBudgetMilliseconds + 1;
    const once = governBrepTableFrame(initialBrepTableGovernor, slow);
    const twice = governBrepTableFrame(once, slow);

    expect(brepTableRungOf(once).resolutionScale).toBe(1);
    expect(brepTableRungOf(twice)).toEqual({
      resolutionScale: 0.75,
      freeform: 'grid',
    });
  });

  it('should exhaust at the last rung and never index past it', () => {
    let state = initialBrepTableGovernor;
    for (let frame = 0; frame < 10; frame++) {
      state = governBrepTableFrame(state, fieldFrameBudgetMilliseconds * 2);
    }

    expect(state.isExhausted).toBe(true);
    expect(brepTableRungOf(state)).toEqual(brepTableRungs.at(-1));
  });
});
