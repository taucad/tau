// @vitest-environment node
/* oxlint-disable @typescript-eslint/no-unsafe-assignment -- vitest asymmetric matchers return any */
/* oxlint-disable eslint/no-await-in-loop -- radii run in order on one client. */
/**
 * An open solid is an evaluation error, not a ready build (chat agent loop M-0 finding 3): a fillet larger than a
 * cube's faces allow comes back from OCCT as a solid with gaps in its boundary, which still meshes.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { esbuildBundler } from '@taucad/esbuild';
import { createRuntimeClient } from '@taucad/runtime/client';
import type { Evaluation } from '@taucad/runtime/client';
import { fromMemoryFs } from '@taucad/runtime/filesystem';
import { inProcessTransport } from '@taucad/runtime/transport/in-process';
import { defineRuntime } from '@taucad/runtime/worker';
import { opencascadeKernel } from '#opencascade.kernel.js';

const filletedCube = `
import oc from 'libcascade';

export const defaultParams = { radius: 3 };

export default function main(p = defaultParams) {
  const box = new oc.BRepPrimAPI_MakeBox(20, 20, 20).Shape();
  const fillet = new oc.BRepFilletAPI_MakeFillet(box);
  const edges = new oc.TopExp_Explorer(box, oc.TopAbs_ShapeEnum.TopAbs_EDGE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
  for (; edges.More(); edges.Next()) {
    fillet.Add(p.radius, oc.TopoDS.Edge(edges.Current()));
  }
  return [{ shape: fillet.Shape(), name: 'Cube' }];
}
`;

const client = createRuntimeClient({
  transport: inProcessTransport({
    runtime: defineRuntime({ kernels: [opencascadeKernel()], bundlers: [esbuildBundler()] }),
    fileSystem: fromMemoryFs({ 'main.ts': filletedCube }),
    compute: { mode: 'memory' },
  }),
});

const evaluate = async (radius: number): Promise<Evaluation> => {
  const document = client.open({ source: { path: 'main.ts' }, parameters: { radius }, watch: false });
  try {
    const evaluated = await document.evaluation();
    if (evaluated.superseded) {
      throw new Error('superseded');
    }
    return evaluated.evaluation;
  } finally {
    document.close();
  }
};

afterAll(async () => {
  await client.shutdown();
});

describe('opencascade open solids', () => {
  it('should report an over-size fillet as an open-solid error and a valid one as nothing', async () => {
    const open = await evaluate(12);
    expect(open.success).toBe(true);
    expect(open.issues.filter(({ code }) => code === 'GEOMETRY_INVALID')).toEqual([
      expect.objectContaining({
        severity: 'error',
        message: expect.stringContaining("Part 'Cube' is not a closed solid."),
        details: {
          producer: { kernelId: 'opencascade', validator: 'BRep_Tool.IsClosed' },
          geometry: { partName: 'Cube', partIndex: 0, solids: 1, openSolids: 1 },
        },
      }),
    ]);

    for (const radius of [3, 9.999]) {
      const closed = await evaluate(radius);
      expect(closed.success, `radius ${radius}`).toBe(true);
      expect(closed.issues, `radius ${radius}`).toEqual([]);
    }
  }, 120_000);
});
