import { describe, expect, it } from 'vitest';
import { boardFixture } from '#testing/payload.fixture.js';
import { electricalBoardIdSchema, electricalComponentIdSchema } from '#electrical-ids.js';
import type { TauElectricalCarrier } from '#types.js';
import { validateTauElectrical } from '#validation.js';

const board = electricalBoardIdSchema.parse('board:0');
const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const componentIds: readonly string[] = [...boardFixture.components.map(({ id }) => id), 'component:board'];
const carrier: TauElectricalCarrier = {
  componentIds,
  nodeCount: 3,
  boards: { [board]: { node: 2, matrix: identity } },
};

describe('validateTauElectrical', () => {
  it('accepts the fixture against a matching carrier', () => {
    expect(validateTauElectrical(boardFixture, carrier)).toEqual([]);
  });

  it('requires the whole carrier, so no check is skipped by leaving a field out', () => {
    // @ts-expect-error -- the carrier is required.
    expect(() => validateTauElectrical(boardFixture)).toThrow(TypeError);
    // @ts-expect-error -- the topology component ids are required (I2).
    expect(validateTauElectrical(boardFixture, { nodeCount: 3, boards: carrier.boards }).length).toBeGreaterThan(0);
  });

  it('reports what admission reports, warnings included', () => {
    const dangling = { ...boardFixture, traces: boardFixture.traces.map((trace) => ({ ...trace, width: Number.NaN })) };
    const droppedRef = {
      ...boardFixture,
      markers: boardFixture.markers.map((marker) => ({
        ...marker,
        refs: [electricalComponentIdSchema.parse('component:u9')],
      })),
    };

    expect(validateTauElectrical(dangling, carrier)).toMatchObject([
      { code: 'INVALID_NUMBER', path: '$.traces[0].width' },
    ]);
    expect(validateTauElectrical(droppedRef, carrier)).toMatchObject([
      { code: 'DROPPED_REFERENCE', path: '$.markers[0].refs[0]' },
    ]);
  });

  it('reports a component missing from the topology (I2), and every component of an empty topology', () => {
    expect(validateTauElectrical(boardFixture, { ...carrier, componentIds: [componentIds[0]!] })).toEqual([
      {
        code: 'MISSING_COMPONENT',
        path: '$.components[1].id',
        message: 'component:j1 has no TAU_cad_topology component.',
        recovery: 'Write the part into TAU_cad_topology with the same component id.',
      },
    ]);
    expect(validateTauElectrical(boardFixture, { ...carrier, componentIds: [] }).map(({ code }) => code)).toEqual([
      'MISSING_COMPONENT',
      'MISSING_COMPONENT',
    ]);
  });

  it('reports an unbound board, a stray binding, a node out of range and a bad matrix', () => {
    const stray = electricalBoardIdSchema.parse('board:9');

    expect(validateTauElectrical(boardFixture, { ...carrier, boards: {} })).toMatchObject([
      { code: 'INVALID_BINDING', message: 'board:0 has no board binding.' },
    ]);
    expect(
      validateTauElectrical(boardFixture, {
        componentIds,
        nodeCount: 2,
        boards: { [board]: { node: 2, matrix: [1, 2] }, [stray]: { node: -1, matrix: identity } },
      }).map(({ path }) => path),
    ).toEqual([
      'carrier.boards["board:0"].node',
      'carrier.boards["board:0"].matrix',
      'carrier.boards["board:9"]',
      'carrier.boards["board:9"].node',
    ]);
    expect(
      validateTauElectrical(boardFixture, {
        componentIds,
        nodeCount: 3,
        boards: { [board]: { node: 1.5, matrix: identity.map(() => Number.NaN) }, [stray]: undefined },
      }).map(({ message }) => message),
    ).toEqual(['board:0 is bound to node 1.5 of 3.', "board:0's binding matrix is not 16 finite numbers."]);
  });
});
