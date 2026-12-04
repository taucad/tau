// @vitest-environment node

import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Worker as NodeWorker } from 'node:worker_threads';
import { afterEach, describe, expect, it } from 'vitest';
import { asKnownArtifact, createRuntimeClient } from '@taucad/runtime';
import { fromNodeFs } from '@taucad/runtime/filesystem/node';
import { nodeWorkerTransport } from '@taucad/runtime/transport/node';

/**
 * BP-8 (Q15): an edit that supersedes a running offset on a Node worker thread. On the multi artifact the module's
 * interrupt words are shared, the worker hands them to its client, and the client's abort raises the build's cancel
 * word from its own thread, so the offset stops inside the call. On the serial artifact nothing is handed over, and
 * the build stops at its next call, as before.
 */

/** The worker entry is TypeScript in this workspace, so the thread needs tsx's loader. */
class TsxWorker extends NodeWorker {
  public constructor(url: string | URL) {
    super(url, { execArgv: ['--import', 'tsx'] });
  }
}

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map(async (directory) => rm(directory, { recursive: true })));
});

/**
 * One sphere and one offset. With `markers`, the model writes `started` just before the offset, then `completed` when
 * the offset returns or `stopped` when it throws, each holding the worker's wall time in milliseconds.
 */
const model = `
  import type { Pico } from 'picovoxel';
  export const defaultParams = { voxelSize: 0.4, radius: 12, distance: 1, markers: '' };
  const mark = (directory: string, name: string): void => {
    if (directory !== '') {
      const fs = (globalThis as unknown as { process: { getBuiltinModule(id: string): typeof import('node:fs') } })
        .process.getBuiltinModule('node:fs');
      fs.writeFileSync(directory + '/' + name, String(performance.timeOrigin + performance.now()));
    }
  };
  export default function main(pico: Pico, params = defaultParams) {
    const sphere = pico.createVoxels({ shape: 'sphere', radius: params.radius });
    mark(params.markers, 'started');
    let grown;
    try {
      grown = sphere.offset({ distance: params.distance });
    } catch (error) {
      mark(params.markers, 'stopped');
      throw error;
    }
    mark(params.markers, 'completed');
    return grown;
  }
`;

const light = { distance: 1, markers: '' } as const;
// About 1-3 s of one offset call on a 4-core host; the supersede lands inside it.
const heavyDistance = 6;

/** Wait until the worker wrote `path`, ordered by the worker's own write rather than by a delay. */
const written = async (path: string): Promise<void> => {
  while (!existsSync(path)) {
    // oxlint-disable-next-line no-await-in-loop -- polls one file the worker writes.
    await delay(1);
  }
};

const readTime = async (path: string): Promise<number | undefined> =>
  existsSync(path) ? Number(await readFile(path, 'utf8')) : undefined;

const createClient = (fixture: string, projectPath: string, compute: 'memory' | 'off') =>
  createRuntimeClient({
    transport: nodeWorkerTransport({
      url: new URL(`fixtures/${fixture}`, import.meta.url),
      fileSystem: fromNodeFs(projectPath),
      workerCtor: TsxWorker,
      compute: { mode: compute },
    }),
  });

/** The GLB a document's model view renders. */
const preview = async (
  document: ReturnType<ReturnType<typeof createClient>['open']>,
): Promise<Uint8Array<ArrayBuffer>> => {
  const outcome = await document.view('model').rendering();
  const artifact =
    !outcome.superseded && outcome.rendering.success ? asKnownArtifact(outcome.rendering.artifact) : undefined;
  if (artifact?.mimeType !== 'model/gltf-binary') {
    throw new Error('PicoVoxel preview failed');
  }
  return artifact.content;
};

describe.each([
  { artifact: 'multi', fixture: 'picovoxel-multi-node-runtime.ts', inCall: true },
  { artifact: 'serial', fixture: 'picovoxel-node-runtime.ts', inCall: false },
] as const)('PicoVoxel in-call cancellation on the $artifact artifact (BP-8, Q15)', ({ artifact, fixture, inCall }) => {
  it(`should stop a superseded running offset ${inCall ? 'inside the call' : 'at its next call'} and build the next frame's bytes as reuse-off does`, async () => {
    const projectPath = await mkdtemp(join(tmpdir(), 'tau-picovoxel-interrupt-'));
    temporaryDirectories.push(projectPath);
    await writeFile(join(projectPath, 'main.ts'), model);
    const markers = join(projectPath, 'markers');
    await mkdir(markers);

    const client = createClient(fixture, projectPath, 'memory');
    const reference = createClient(fixture, projectPath, 'off');
    try {
      const document = client.open({
        source: { path: 'main.ts' },
        parameters: light,
        // The fast lane is the slider's lane, and the one that runs the host's artifact; an exact build runs serial.
        evaluateOptions: { lane: 'fast' },
      });
      const logs: string[] = [];
      const stopLogs = client.on('log', ({ message }) => logs.push(message));
      // Warm the worker (bundle, module, runtime) so the heavy build reaches its offset quickly.
      const warm = await document.evaluation();
      expect(!warm.superseded && warm.evaluation.success).toBe(true);

      const heavy = document.update({ parameters: { distance: heavyDistance, markers } });
      await written(join(markers, 'started'));
      const supersededAt = performance.timeOrigin + performance.now();
      const next = await document.update({ parameters: light });

      const superseded = await heavy;
      expect(superseded.superseded).toBe(true);
      expect(!next.superseded && next.evaluation.success).toBe(true);

      const stoppedAt = await readTime(join(markers, 'stopped'));
      const completedAt = await readTime(join(markers, 'completed'));
      // In the call: the offset threw and never returned. Between calls: it returned, and the next check stopped it.
      expect(stoppedAt !== undefined).toBe(inCall);
      expect(completedAt !== undefined).toBe(!inCall);
      const latency = (stoppedAt ?? completedAt!) - supersededAt;
      console.info(
        `BP-8 ${artifact}: superseded offset ${inCall ? 'stopped' : 'returned'} ${latency.toFixed(1)} ms after the edit`,
      );

      // The stop is recorded: the kernel's own check reported the superseded build, with its sphere and offset admitted.
      await expect
        .poll(() =>
          logs
            .map((message) => /^PicoVoxel stopped a superseded build after (\d+) PicoVoxel calls$/u.exec(message)?.[1])
            .filter((calls) => calls !== undefined),
        )
        .toEqual(['2']);
      // Every build of this document ran the artifact under test.
      expect(logs.filter((message) => message.startsWith('PicoVoxel session variant=')).length).toBeGreaterThan(0);
      expect(
        logs.filter(
          (message) => message.startsWith('PicoVoxel session variant=') && !message.includes(` variant=${artifact} `),
        ),
      ).toEqual([]);
      stopLogs();

      // The next frame's bytes equal a reuse-off build of the same parameters: its preview, and its exact export.
      const offDocument = reference.open({
        source: { path: 'main.ts' },
        parameters: light,
        evaluateOptions: { lane: 'fast' },
      });
      expect(await preview(document)).toEqual(await preview(offDocument));
      const stl = await document.export('stl');
      const offStl = await offDocument.export('stl');
      expect(stl.success && offStl.success).toBe(true);
      if (stl.success && offStl.success) {
        expect(Buffer.from(stl.files[0].bytes).equals(Buffer.from(offStl.files[0].bytes))).toBe(true);
      }
    } finally {
      client.terminate();
      reference.terminate();
    }
  }, 300_000);
});
