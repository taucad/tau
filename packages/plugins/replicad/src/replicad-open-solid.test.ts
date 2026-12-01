// @vitest-environment node
/* oxlint-disable @typescript-eslint/no-unsafe-assignment -- vitest asymmetric matchers return any */
/* oxlint-disable eslint/no-await-in-loop -- builds run in order: the second call must reuse the first one's build. */
/**
 * An open solid is an evaluation error, not a ready build (chat agent loop M-0 finding 3): a fillet larger than a
 * cube's faces allow comes back from OCCT as a solid with gaps in its boundary, which still meshes.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { esbuildBundler } from '@taucad/esbuild';
import { createRuntimeClient } from '@taucad/runtime/client';
import type { Evaluation, Rendering } from '@taucad/runtime/client';
import { fromMemoryFs } from '@taucad/runtime/filesystem';
import { inProcessTransport } from '@taucad/runtime/transport/in-process';
import { defineRuntime } from '@taucad/runtime/worker';
import { replicadKernel } from '#replicad.kernel.js';

const renderTimeout = 120_000;

const filletedCube = `
  import { drawCircle, drawRoundedRectangle, makeBaseBox, makeBox } from 'replicad';

  export const defaultParams = { radius: 3, sketch: false, torus: false };

  export default function main(p = defaultParams) {
    if (p.torus) {
      // The fuse leaves the torus as one face with no edge, a closed solid that BRep_Tool::IsClosed calls open.
      const ring = drawCircle(0.8).translate([18, -68.8]).sketchOnPlane('XY').revolve([0, 1, 0], { origin: [0, 0, 0] });
      return [{ shape: ring.fuseAll([makeBox([-10, -69.5, -1], [10, -68.1, 1])]), name: 'Badge' }];
    }
    if (p.sketch) {
      return [{ shape: drawRoundedRectangle(20, 10, 2), name: 'Outline' }];
    }
    return [
      { shape: makeBaseBox(20, 20, 20).fillet(p.radius), name: 'Cube' },
      { shape: makeBaseBox(5, 5, 5).translate([30, 0, 0]), name: 'Block' },
    ];
  }
`;

const clients: Array<{ shutdown(): Promise<void> }> = [];

const agentClient = (computeReuse: boolean) => {
  const runtime = defineRuntime({
    kernels: [replicadKernel({ wasm: 'single', ...(computeReuse ? {} : { computeReuse: false }) })],
    bundlers: [esbuildBundler()],
  });
  const client = createRuntimeClient({
    transport: inProcessTransport({
      runtime,
      fileSystem: fromMemoryFs({ 'main.ts': filletedCube }),
      compute: { mode: 'memory' },
    }),
  });
  clients.push(client);
  return async (
    parameters: Readonly<Record<string, unknown>>,
  ): Promise<{ evaluation: Evaluation; rendering: Rendering }> => {
    const document = client.open({ source: { path: 'main.ts' }, parameters, watch: false });
    const view = document.view('model');
    try {
      const evaluated = await document.evaluation();
      const rendered = await view.rendering();
      if (evaluated.superseded || rendered.superseded) {
        throw new Error('superseded');
      }
      return { evaluation: evaluated.evaluation, rendering: rendered.rendering };
    } finally {
      view.close();
      document.close();
    }
  };
};

const openSolidIssues = (evaluation: Evaluation) => evaluation.issues.filter(({ code }) => code === 'GEOMETRY_INVALID');

afterEach(async () => {
  await Promise.all(clients.splice(0).map(async (client) => client.shutdown()));
});

describe.each([true, false])('replicad open solids (compute reuse %s)', (computeReuse) => {
  it(
    'should report an over-size fillet as an open-solid error on every build, and still render it',
    async () => {
      const call = agentClient(computeReuse);
      for (const attempt of [1, 2]) {
        const { evaluation, rendering } = await call({ radius: 12, sketch: false, torus: false });
        expect(evaluation.success, `attempt ${attempt}`).toBe(true);
        expect(rendering.success, `attempt ${attempt}`).toBe(true);
        expect(openSolidIssues(evaluation)).toEqual([
          expect.objectContaining({
            code: 'GEOMETRY_INVALID',
            severity: 'error',
            message: expect.stringContaining("Part 'Cube' is not a closed solid."),
            details: {
              producer: { kernelId: 'replicad', validator: 'BRep_Tool.IsClosed' },
              geometry: { partName: 'Cube', partIndex: 0, solids: 1, openSolids: 1 },
            },
          }),
        ]);
      }
    },
    renderTimeout,
  );

  it(
    'should report nothing for closed solids, an edgeless torus or 2D drawings',
    async () => {
      const call = agentClient(computeReuse);
      for (const parameters of [
        { radius: 3, sketch: false, torus: false },
        { radius: 9.999, sketch: false, torus: false },
        { radius: 3, sketch: true, torus: false },
        { radius: 3, sketch: false, torus: true },
      ]) {
        const { evaluation, rendering } = await call(parameters);
        expect(evaluation.success, JSON.stringify(parameters)).toBe(true);
        // A drawing offers its own view, not the 3D model view.
        expect(rendering.success, JSON.stringify(parameters)).toBe(!parameters.sketch);
        expect(openSolidIssues(evaluation), JSON.stringify(parameters)).toEqual([]);
      }
    },
    renderTimeout,
  );
});
