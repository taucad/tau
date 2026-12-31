import '#test/browser.css';
/*
 * A table in place of another in one renderer of the production viewer (BRep WGSL blueprint, W42): the picture is a fresh
 * viewer's, whatever buffers the table before it had.
 */
import { describe, expect, it, vi } from 'vitest';
import { writeFaceTable } from '@taucad/brep-table-core';
import type { FaceTable } from '@taucad/brep-table-core';
import { preview } from '#graphics/three/react/brep-table-view-mocks.test-utils.jsx';
import {
  isEvidenceKept,
  benchModel,
  deviceOf,
  drawFrame,
  settle,
  poseOf,
  mountViewer,
  capture,
  saveCapture,
  linePixels,
  hollowBoxStep,
  unmountViewer,
  keepEvidence,
} from '#graphics/three/react/brep-table-view.test-utils.jsx';
import type { PreviewStep } from '#graphics/three/react/brep-table-view.test-utils.jsx';

vi.mock('#graphics/three/renderer.js', async (importOriginal) => {
  const { readableRenderer } = await import('#graphics/three/react/brep-table-view-mocks.test-utils.jsx');
  return readableRenderer(await importOriginal());
});
vi.mock('#graphics/three/three-context.jsx', async (importOriginal) => {
  const { probedThreeContext } = await import('#graphics/three/react/brep-table-view-mocks.test-utils.jsx');
  return probedThreeContext(await importOriginal());
});
vi.mock('#graphics/three/react/brep-table-mesh.jsx', async (importOriginal) => {
  const { previewedTableMesh } = await import('#graphics/three/react/brep-table-view-mocks.test-utils.jsx');
  return previewedTableMesh(await importOriginal());
});

const evidence = keepEvidence('replacement-results');

/** A build of `count` of a table's first part, side by side. */
const rowOf = (table: FaceTable, count: number): Uint8Array<ArrayBuffer> => {
  const { build, parts, tolerance } = table.header;
  const { name, componentId, selector, closed, bounds } = parts[0]!;
  const step = (bounds[3] - bounds[0]) * 1.2;
  const written = writeFaceTable({
    build,
    parts: [
      {
        name,
        componentId,
        selector,
        closed,
        material: 0,
        sections: {
          faces: table.words(0, 'faces'),
          surfaces: table.words(0, 'surfaces'),
          loops: table.words(0, 'loops'),
          curves: table.words(0, 'curves'),
          trimPoles: table.floats(0, 'trimPoles'),
        },
        tolerance: { surfaceFit: tolerance.surfaceFit, trimApproximation: tolerance.trimApproximation },
      },
    ],
    instances: Array.from({ length: count }, (_, index) => ({
      part: 0,
      transform: [1, 0, 0, 0, 1, 0, 0, 0, 1, index * step, 0, 0],
    })),
    materials: [{ authored: true, colour: [0.7, 0.4, 0.2], opacity: 1, roughness: 0.5, metallic: 0 }],
  });
  if (!written.ok) {
    throw new Error(written.issues[0].code);
  }
  return written.value;
};

describe('a table in place of another in one renderer', () => {
  const benchTable = async (model: string): Promise<Uint8Array<ArrayBuffer>> => {
    const { table } = await benchModel(model);
    return table;
  };
  type Swap = Readonly<{ from: Uint8Array<ArrayBuffer>; to: Uint8Array<ArrayBuffer>; plan?: PreviewStep }>;
  const swaps: ReadonlyArray<Readonly<{ name: string; swapOf: () => Promise<Swap> }>> = [
    {
      name: 'a larger one',
      swapOf: async () => ({
        from: await benchTable('drinking-glass'),
        to: await benchTable('gridfinity-box'),
      }),
    },
    {
      name: 'one over 2 MB',
      swapOf: async () => ({
        from: await benchTable('drinking-glass'),
        to: await benchTable('step-planetary-gearbox'),
      }),
    },
    {
      // The build has more of the part than the one that was dragged, as after a count, so it needs larger buffers.
      name: 'the build after a parameter release',
      swapOf: async () => {
        const { content, plan, fresh } = await hollowBoxStep();
        return { from: content, to: rowOf(fresh, 5), plan };
      },
    },
  ];

  it.each(swaps)(
    'should draw $name as a fresh viewer does',
    async ({ name, swapOf }) => {
      const { from, to, plan } = await swapOf();
      const viewer = await mountViewer({ table: from, other: to }, { fov: 40 });
      await viewer.show({ kind: 'table' });
      if (plan !== undefined) {
        expect(preview.show({ content: from, plan })).toBe('drawn');
        await drawFrame();
      }
      const errors: string[] = [];
      (deviceOf() as unknown as EventTarget).addEventListener('uncapturederror', (event) => {
        errors.push((event as Event & Readonly<{ error: Readonly<{ message: string }> }>).error.message);
      });
      await viewer.show({ kind: 'other' });
      // The viewer keeps its camera over a change of model, and a fresh one frames its own.
      viewer.actor
        .getSnapshot()
        .context.cameraRef.send({ type: 'poseObserved', source: 'input', ...poseOf({ table: to }, { fov: 40 }) });
      await settle(true);
      const swapped = await capture();
      if (isEvidenceKept) {
        await saveCapture(`swap-to-${name.replaceAll(' ', '-')}`, swapped);
      }
      viewer.stop();
      preview.clear();
      await unmountViewer();

      const fresh = await mountViewer({ table: to }, { fov: 40 });
      await fresh.show({ kind: 'table' });
      const wanted = await capture();
      fresh.stop();
      const differing = linePixels(swapped, wanted, 0).reduce((sum, pixel) => sum + pixel, 0);
      evidence[`swap to ${name}`] = { differing, errors: errors.length };
      console.info(`W42 swap to ${name} ${JSON.stringify({ differing, errors: errors.length, first: errors[0] })}`);
      expect(errors).toEqual([]);
      expect(differing).toBe(0);
    },
    300_000,
  );
});
