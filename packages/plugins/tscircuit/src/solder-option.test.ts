/* eslint-disable @typescript-eslint/naming-convention -- circuit JSON field names are snake_case. */
/**
 * The board view's `solder` option: off (or a bare board), the joint builder never runs and no solder geometry or
 * material is made. The solver module is wrapped so its calls can be counted.
 */
import { Document } from '@gltf-transform/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { buildPresentationBoard } from '#board-geometry.js';
import type { BoardPresentationOptions } from '#board-geometry.js';
import { padJoints } from '#engine/solder-fillets.js';

vi.mock(import('#engine/solder-fillets.js'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, padJoints: vi.fn(original.padJoints) };
});

/** One chip on two pads: metal end caps standing on them. */
const circuitJson: Array<{ type: string } & Record<string, unknown>> = [
  { type: 'pcb_board', pcb_board_id: 'b', center: { x: 0, y: 0 }, width: 10, height: 10, thickness: 1.6 },
  { type: 'pcb_component', pcb_component_id: 'c1', layer: 'top' },
  {
    type: 'cad_component',
    cad_component_id: 'cad_c1',
    pcb_component_id: 'c1',
    position: { x: 0, y: 0, z: 0.8 },
    model_glb_url: 'https://example.test/c1.glb',
  },
  ...[-0.9, 0.9].map((x) => ({
    type: 'pcb_smtpad',
    pcb_component_id: 'c1',
    shape: 'rect',
    layer: 'top',
    x,
    y: 0,
    width: 1,
    height: 1.2,
  })),
];

/** The two end caps as one board-frame mesh: two boxes' bottom faces, enough for a contact. */
const caps = {
  positions: Float64Array.from(
    [
      [-1, -0.5, 0.8],
      [-0.6, -0.5, 0.8],
      [-0.6, 0.5, 0.8],
      [-1, 0.5, 0.8],
      [-1, -0.5, 1.4],
      [0.6, -0.5, 0.8],
      [1, -0.5, 0.8],
      [1, 0.5, 0.8],
      [0.6, 0.5, 0.8],
      [1, 0.5, 1.4],
    ].flat(),
  ),
  triangles: Uint32Array.from([0, 1, 2, 0, 2, 3, 0, 1, 4, 5, 6, 7, 5, 7, 8, 6, 7, 9]),
};

const build = async (options: BoardPresentationOptions) => {
  const meshOf = vi.fn(() => caps);
  const parts = vi.fn(async () => ({ meshOf }));
  const document = new Document();
  await buildPresentationBoard(document, circuitJson, { ...options, parts });
  const names = document
    .getRoot()
    .listAccessors()
    .map((accessor) => accessor.getName());
  return {
    parts,
    meshOf,
    solderPrimitives: names.filter((name) => name.endsWith('-solder-position')),
    solderMaterial: document
      .getRoot()
      .listMaterials()
      .some((material) => material.getName() === 'pcb-solder'),
  };
};

describe('solder option', () => {
  beforeEach(() => {
    vi.mocked(padJoints).mockClear();
  });

  it("should build the joints of each side's populated pads by default", async () => {
    const built = await build({});

    // Once per side; the top's two pads get joints.
    expect(padJoints).toHaveBeenCalledTimes(2);
    expect(built.meshOf).toHaveBeenCalledWith('c1');
    expect(built.solderPrimitives).toEqual(['top-solder-position']);
    expect(built.solderMaterial).toBe(true);
  });

  it.each<BoardPresentationOptions>([{ solder: false }, { assembly: 'bare' }, { assembly: 'bare', solder: true }])(
    'should compute no solder at all with %o',
    async (options) => {
      const built = await build(options);

      expect(padJoints).not.toHaveBeenCalled();
      expect(built.parts).not.toHaveBeenCalled();
      expect(built.meshOf).not.toHaveBeenCalled();
      expect(built.solderPrimitives).toEqual([]);
      expect(built.solderMaterial).toBe(false);
    },
  );
});
