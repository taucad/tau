// @vitest-environment node
/* eslint-disable @typescript-eslint/naming-convention -- Circuit JSON keys use snake case. */
/** A finished circuit opens from its file, and an edit to the file shows. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { esbuildBundler } from '@taucad/esbuild';
import { asKnownArtifact, defineRuntime } from '@taucad/runtime';
import { createRuntimeClient } from '@taucad/runtime/client';
import { fromNodeFs } from '@taucad/runtime/filesystem/node';
import { inProcessTransport } from '@taucad/runtime/transport/in-process';
import { getBounds } from '@gltf-transform/core';
import { createNodeIo } from '@taucad/geometry-core';
import { afterEach, beforeEach, expect, it } from 'vitest';

import { tscircuitKernel } from '#tscircuit.kernel.js';

const path = 'main.circuit.json';
const board = (width: number): string =>
  JSON.stringify([
    {
      type: 'pcb_board',
      pcb_board_id: 'pcb_board_0',
      center: { x: 0, y: 0 },
      width,
      height: 20,
      thickness: 1.6,
      num_layers: 2,
      material: 'fr4',
    },
  ]);

let project: string;
beforeEach(async () => {
  project = await mkdtemp(join(tmpdir(), 'tau-circuit-'));
});
afterEach(async () => {
  await rm(project, { recursive: true, force: true });
});

it('opens a circuit file, and opens it anew after an edit', async () => {
  const client = createRuntimeClient({
    transport: inProcessTransport({
      runtime: defineRuntime({ kernels: [tscircuitKernel({ parts: 'local' })], bundlers: [esbuildBundler()] }),
      fileSystem: fromNodeFs(project),
    }),
  });
  const widthOf = async (): Promise<number> => {
    const document = client.open({ source: { path }, watch: false });
    const outcome = await document.view('board').rendering();
    if (outcome.superseded || !outcome.rendering.success) {
      throw new Error(`Not rendered: ${JSON.stringify(outcome)}`);
    }
    const artifact = asKnownArtifact(outcome.rendering.artifact);
    if (artifact?.mimeType !== 'model/gltf-binary') {
      throw new TypeError('The board is not a GLB.');
    }
    const io = await createNodeIo();
    const glb = await io.readBinary(artifact.content);
    const { min, max } = getBounds(glb.getRoot().listScenes()[0]!);
    return (max[0] - min[0]) * 1000;
  };
  try {
    await writeFile(join(project, path), board(30));
    await expect(widthOf()).resolves.toBeCloseTo(30, 1);
    await writeFile(join(project, path), board(44));
    await expect(widthOf()).resolves.toBeCloseTo(44, 1);

    await writeFile(join(project, path), '{"type":"pcb_board"}');
    await expect(widthOf()).rejects.toThrow('is not Circuit JSON');
  } finally {
    client.terminate();
  }
});
