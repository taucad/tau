import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { electricalPourIdSchema, electricalViaIdSchema } from '@taucad/electrical';
import { useElectricalBoardPick } from '#graphics/three/react/use-electrical-board-pick.js';

const pour = { featureId: electricalPourIdSchema.parse('pour:0') };
const via = { featureId: electricalViaIdSchema.parse('via:0') };

const renderPick = () =>
  renderHook(() =>
    useElectricalBoardPick({ scene: undefined, associations: undefined, document: undefined, viewportHeight: 600 }),
  ).result.current;

describe('useElectricalBoardPick click stepping', () => {
  it('should select a ground pour on one click and clear it on the next', () => {
    const { stepClick } = renderPick();
    expect(stepClick([pour], {})).toBe(pour);
    expect(stepClick([pour], pour)).toBeUndefined();
    expect(stepClick([pour], {})).toBe(pour);
  });

  it('should select again when the selection was cleared elsewhere between two clicks', () => {
    const { stepClick } = renderPick();
    expect(stepClick([via, pour], {})).toBe(via);
    expect(stepClick([via, pour], {})).toBe(via);
  });

  it('should step through stacked copper before clearing', () => {
    const { stepClick } = renderPick();
    expect(stepClick([via, pour], {})).toBe(via);
    expect(stepClick([via, pour], via)).toBe(pour);
    expect(stepClick([via, pour], pour)).toBeUndefined();
  });
});
