/* oxlint-disable -- SPIKE-render attempt 2: throwaway evidence; the sequential awaits are the measurement. Promote or delete, do not lint-polish. */
/**
 * SPIKE-render, attempt 2 (chat file delivery, R9, open questions 3 to 7): the render path the runtime alignment review
 * recommends (`review/runtime-alignment.md`, "The aligned shape"), with running code.
 *
 * A. After a model export, take the document's display GLB (the default view's rendering, what `screenshot`, the viewer
 *    and the project thumbnail consume) and render it on a separate, image-only runtime (`imageRuntime` in the app, the
 *    daemon's `image-runtime.worker.ts`) with the shared viewer look (`buildViewerCaptureImageOptions`, bounds framing,
 *    a one-pixel edge floor).
 * B. The same with an explicit `export('glb', { content: { includeEdges: true } })` instead of the display GLB.
 *    Baseline: spike 1's routed `export('webp')` on the kernel runtime, with its default options and with the same look.
 * C. Render on send: STEP and STL files that sit in a project and were never exported in this session, opened through an
 *    import-only runtime (`brep`, `assimp`), cold and warm.
 * D. The display GLB after an export on a composition with Replicad's `computeReuse: false` (the phone composition).
 * E. One batch of three labelled views on the image runtime, and `visiblePrimitives` isolation through it.
 * F. The host split: the GLB is produced by one runtime and copied (as the daemon's wire would) to a second runtime that
 *    holds only the render transcoder. Emulated in process: no built `host-runtime-child.mjs` here.
 *
 * Throwaway evidence, not a gate. Needs a GPU adapter or lavapipe and skips without one. `SPIKE_RENDER_OUT=<dir>` keeps
 * the images.
 */
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { RuntimeOperationObservation } from '@taucad/runtime/types';
import type { RuntimeClient } from '@taucad/runtime/client';
import { createNodeClient } from '@taucad/runtime/node';
import { defineRuntime } from '@taucad/runtime/worker';
import { esbuild } from '@taucad/esbuild';
import { renderTranscoder } from '@taucad/image';
import { gltfEdgeDetection, parameterFileResolver, parameterUnits } from '@taucad/middleware';
import { replicad } from '@taucad/replicad';
import { buildViewerCaptureImageOptions, createIsometricCaptureCamera } from '@taucad/agent-tools/capture';
import { createExampleRuntimeClient } from '#scripts/runtime.js';

const rendererUnavailable = await (async (): Promise<string | undefined> => {
  try {
    const backend = new URL('../../../packages/plugins/image/src/image-backend.ts', import.meta.url).href;
    const { loadImageBackend } = (await import(backend)) as {
      loadImageBackend: () => Promise<{ describeAdapter: () => Promise<unknown> }>;
    };
    return (await (await loadImageBackend()).describeAdapter()) === undefined
      ? 'no GPU adapter on this host'
      : undefined;
  } catch (error) {
    return `the renderer does not load here: ${error instanceof Error ? error.message : String(error)}`;
  }
})();

if (rendererUnavailable !== undefined) {
  console.log(`[spike2] skipped: ${rendererUnavailable}`);
}

/* The import kernels are not dependencies of this library; the spike reaches their sources directly. */
const { brep } = (await import(new URL('../../../packages/plugins/brep/src/index.ts', import.meta.url).href)) as {
  brep: () => never;
};
const { assimp } = (await import(new URL('../../../packages/plugins/assimp/src/index.ts', import.meta.url).href)) as {
  assimp: (options?: unknown) => never;
};

const outDirectory = process.env['SPIKE_RENDER_OUT'];
const save = (name: string, bytes: Uint8Array): void => {
  if (outDirectory === undefined) {
    return;
  }
  mkdirSync(outDirectory, { recursive: true });
  writeFileSync(join(outDirectory, name), bytes);
};

/** The image-only runtime: `apps/ui/app/runtime/image-runtime.definition.ts` and `packages/cli/src/image-runtime.worker.ts`. */
const imageRuntime = defineRuntime({ transcoders: [renderTranscoder()] });

/* The card lead render: 192 × 144 CSS pixels at 2×, the viewer's light look, card edge weight, one-pixel floor. */
const renderWidth = 384;
const renderHeight = 288;
const look = buildViewerCaptureImageOptions({
  width: renderWidth,
  height: renderHeight,
  colorScheme: 'light',
  displayWidth: 192,
});
const renderOptions = {
  mode: 'single',
  width: renderWidth,
  height: renderHeight,
  ...look,
  lineWidth: Math.max(1, Math.round(look.lineWidth)),
  camera: createIsometricCaptureCamera(),
  quality: 0.85,
} as const;

const viewCamera = (direction: [number, number, number]) => ({
  ...createIsometricCaptureCamera(),
  direction,
});
const featureViews = [
  { id: 'iso', label: 'Three-quarter view', camera: viewCamera([0.6123724357, -0.6123724357, 0.5]) },
  { id: 'left', label: 'From the left', camera: { ...viewCamera([-1, 0, 0]), projection: { kind: 'orthographic' } } },
  { id: 'top', label: 'From above', camera: { ...viewCamera([0, 0, 1]), up: [0, 1, 0] as [number, number, number] } },
];
const batchOptions = (extra: Record<string, unknown> = {}) => {
  const big = buildViewerCaptureImageOptions({ width: 800, height: 600, colorScheme: 'light', displayWidth: 400 });
  return {
    mode: 'batch',
    width: 800,
    height: 600,
    ...big,
    lineWidth: Math.max(1, Math.round(big.lineWidth)),
    quality: 0.9,
    views: featureViews.map((view) => ({ ...view, ...extra })),
  };
};

type Row = Record<string, unknown>;
const rows: Row[] = [];

/** One observed client: operations and `kernel.*` spans per step. */
const observe = (client: RuntimeClient<never> | RuntimeClient<any>) => {
  const seen: RuntimeOperationObservation[] = [];
  const spans: string[] = [];
  client.on('operation', (observation: RuntimeOperationObservation) => seen.push(observation));
  client.observe('facts');
  client.on('telemetry', (batch: { entries: readonly { name: string }[] }) => {
    for (const entry of batch.entries) {
      spans.push(entry.name);
    }
  });
  return async <T>(label: Row, call: () => Promise<T>, bytes: (result: T) => number): Promise<T> => {
    const before = seen.length;
    const spansBefore = spans.length;
    const started = performance.now();
    const result = await call();
    const ms = performance.now() - started;
    await new Promise((resolve) => setTimeout(resolve, 150));
    const counts = new Map<string, number>();
    for (const name of spans.slice(spansBefore).filter((n) => n.startsWith('kernel.'))) {
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    rows.push({
      ...label,
      ms: Math.round(ms),
      bytes: bytes(result),
      operations: seen
        .slice(before)
        .map(
          (o) =>
            `${o.operation}[${o.worker?.reuse ?? o.facts ?? '-'}${o.worker?.cold ? ',cold' : ''}]${JSON.stringify(
              Object.fromEntries(Object.entries(o.worker?.phases ?? {}).map(([p, v]) => [p, Math.round(v)])),
            )}`,
        )
        .join(' '),
      spans: JSON.stringify(Object.fromEntries(counts)),
    });
    return result;
  };
};

type Rendered = {
  success: boolean;
  data?: readonly { name: string; bytes: Uint8Array }[];
  issues: readonly { message: string }[];
};

/** The `exportImage` port's daemon body (`packages/host/src/agent-tools.ts`), with the GLB copied as a wire would. */
const renderOn = async (
  imageClient: RuntimeClient<typeof imageRuntime>,
  glb: Uint8Array,
  options: Record<string, unknown> = renderOptions,
): Promise<Rendered> => {
  const wire = new Uint8Array(glb.byteLength);
  wire.set(glb);
  return (await imageClient.transcode({
    from: 'glb',
    to: 'webp',
    files: [{ name: 'render.glb', mimeType: 'model/gltf-binary', bytes: wire }],
    options: options as never,
  })) as Rendered;
};

/** The display GLB: the default view's rendering, as `captureImages` and the thumbnail generator take it. */
const displayGlb = async (document: any): Promise<Uint8Array> => {
  const evaluated = await document.evaluation();
  const id = evaluated.evaluation.views?.[0]?.id;
  const view = document.view(id, { content: { includeEdges: true } });
  try {
    const outcome = await view.rendering();
    if (outcome.superseded || !outcome.rendering.success) {
      throw new Error(`display GLB failed: ${JSON.stringify(outcome.rendering?.issues ?? 'superseded').slice(0, 400)}`);
    }
    return outcome.rendering.artifact.content as Uint8Array;
  } finally {
    view.close();
  }
};

/** Every reachable primitive of a GLB: `{ nodeIndex, meshIndex, primitiveIndex }`. */
const glbPrimitives = (glb: Uint8Array) => {
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  const length = view.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + length))) as {
    nodes?: { mesh?: number }[];
    meshes?: { primitives: unknown[] }[];
  };
  return (json.nodes ?? []).flatMap((node, nodeIndex) =>
    node.mesh === undefined
      ? []
      : json.meshes![node.mesh]!.primitives.map((_, primitiveIndex) => ({
          nodeIndex,
          meshIndex: node.mesh!,
          primitiveIndex,
        })),
  );
};

const exampleDirectory = (kernel: string, name: string): string =>
  fileURLToPath(new URL(`kernels/${kernel}/${name}/`, import.meta.url));

const examples = [
  { kernel: 'replicad', name: 'card-holder', entry: 'main.ts' },
  { kernel: 'openscad', name: 'chamfered-cutout-cube', entry: 'main.scad' },
] as const;

const fileBytes = (result: any): number =>
  result?.success
    ? (result.files ?? result.data ?? []).reduce((sum: number, f: any) => sum + f.bytes.byteLength, 0)
    : -1;

/* Files C opens: written by a first client, then opened by a second that never exported them. */
const sendRoot = mkdtempSync(join(tmpdir(), 'spike2-send-'));

describe.skipIf(rendererUnavailable !== undefined)('SPIKE-render 2: display GLB on an image-only runtime', () => {
  it.each(examples)('A, B, E: $kernel/$name', { timeout: 900_000 }, async (example) => {
    const tag = `${example.kernel}-${example.name}`;
    const kernelClient = await createExampleRuntimeClient(exampleDirectory(example.kernel, example.name));
    const imageClient = await createNodeClient({ runtime: imageRuntime });
    const kernelTimed = observe(kernelClient);
    const imageTimed = observe(imageClient);
    try {
      for (const run of ['cold', 'warm']) {
        const document = kernelClient.open({ source: { path: example.entry }, watch: false });
        try {
          for (const format of ['stl', 'step']) {
            const exported = await kernelTimed(
              { tag, run, step: `export ${format}` },
              async () => document.export(format as never),
              fileBytes,
            );
            if (run === 'cold' && example.kernel === 'replicad') {
              for (const file of (exported as any).files ?? []) {
                writeFileSync(join(sendRoot, `${example.name}.${format}`), file.bytes);
              }
            }
            const glb = await kernelTimed(
              { tag, run, step: `A display GLB after ${format}` },
              async () => displayGlb(document),
              (b) => b.byteLength,
            );
            const rendered = await imageTimed(
              { tag, run, step: `A render after ${format}` },
              async () => renderOn(imageClient, glb),
              fileBytes,
            );
            expect(rendered.success, JSON.stringify(rendered.issues)).toBe(true);
            if (run === 'warm' && format === 'stl') {
              save(`${tag}-A-display-glb.webp`, rendered.data![0]!.bytes);
            }
          }
          const exportedGlb = await kernelTimed(
            { tag, run, step: 'B export glb (edges)' },
            async () => document.export('glb' as never, { content: { includeEdges: true } } as never),
            fileBytes,
          );
          const b = await imageTimed(
            { tag, run, step: 'B render' },
            async () => renderOn(imageClient, (exportedGlb as any).files[0].bytes),
            fileBytes,
          );
          expect(b.success, JSON.stringify(b.issues)).toBe(true);
          const routed = await kernelTimed(
            { tag, run, step: 'routed webp (spike 1, defaults)' },
            async () => document.export('webp' as never),
            fileBytes,
          );
          const routedLook = await kernelTimed(
            { tag, run, step: 'routed webp (same look)' },
            async () => document.export('webp' as never, { options: renderOptions } as never),
            fileBytes,
          );
          const glb = await displayGlb(document);
          const batch = await imageTimed(
            { tag, run, step: 'E batch 3 labelled views' },
            async () => renderOn(imageClient, glb, batchOptions()),
            fileBytes,
          );
          expect(batch.success, JSON.stringify(batch.issues)).toBe(true);
          expect(batch.data).toHaveLength(3);
          if (run === 'warm') {
            save(`${tag}-B-export-glb.webp`, b.data![0]!.bytes);
            if ((routed as any).success) {
              save(`${tag}-routed-default.webp`, (routed as any).files[0].bytes);
            }
            if ((routedLook as any).success) {
              save(`${tag}-routed-same-look.webp`, (routedLook as any).files[0].bytes);
            }
            for (const file of batch.data!) {
              save(`${tag}-E-${file.name}`, file.bytes);
            }
          }
        } finally {
          document.close();
        }
      }
      // The per-call handler: a fresh document on the warm client, display GLB only.
      const fresh = kernelClient.open({ source: { path: example.entry }, watch: false });
      try {
        const glb = await kernelTimed(
          { tag, run: 'fresh-doc', step: 'A display GLB' },
          async () => displayGlb(fresh),
          (b) => b.byteLength,
        );
        await imageTimed(
          { tag, run: 'fresh-doc', step: 'A render' },
          async () => renderOn(imageClient, glb),
          fileBytes,
        );
      } finally {
        fresh.close();
      }
    } finally {
      kernelClient.terminate();
      imageClient.terminate();
    }
  });

  it('D: computeReuse off (the phone composition)', { timeout: 600_000 }, async () => {
    for (const computeReuse of [true, false]) {
      const runtime = defineRuntime({
        plugins: [replicad({ kernels: { default: { computeReuse } } } as never), esbuild()],
        middleware: [parameterFileResolver(), parameterUnits(), gltfEdgeDetection()],
      });
      const client = await createNodeClient({ runtime, projectPath: exampleDirectory('replicad', 'card-holder') });
      const timed = observe(client as never);
      const tag = `replicad-card-holder computeReuse=${String(computeReuse)}`;
      try {
        for (const run of ['first-doc', 'second-doc']) {
          const document = client.open({ source: { path: 'main.ts' }, watch: false });
          try {
            await timed({ tag, run, step: 'export stl' }, async () => document.export('stl' as never), fileBytes);
            await timed(
              { tag, run, step: 'A display GLB after stl' },
              async () => displayGlb(document),
              (b) => b.byteLength,
            );
          } finally {
            document.close();
          }
        }
      } finally {
        client.terminate();
      }
    }
  });

  it('C, E isolation: render on send of files never exported in this session', { timeout: 900_000 }, async () => {
    const fixtures = fileURLToPath(new URL('../../../apps/desktop-e2e/fixtures/', import.meta.url));
    copyFileSync(join(fixtures, 'two-cube-assembly.step'), join(sendRoot, 'two-cube-assembly.step'));
    copyFileSync(join(fixtures, 'planetary-gearbox-cad.step'), join(sendRoot, 'planetary-gearbox-cad.step'));
    const files = ['card-holder.step', 'card-holder.stl', 'two-cube-assembly.step', 'planetary-gearbox-cad.step'];
    const importRuntime = defineRuntime({
      plugins: [brep(), assimp({ preset: 'all' })],
      middleware: [gltfEdgeDetection()],
    });
    const client = await createNodeClient({ runtime: importRuntime as never, projectPath: sendRoot });
    const imageClient = await createNodeClient({ runtime: imageRuntime });
    const timed = observe(client as never);
    const imageTimed = observe(imageClient);
    try {
      for (const run of ['cold', 'warm']) {
        for (const file of files) {
          const tag = `send ${file}`;
          const document = (client as any).open({ source: { path: file }, watch: false });
          try {
            const started = performance.now();
            const glb = await timed(
              { tag, run, step: 'C open + display GLB' },
              async () => displayGlb(document),
              (b) => b.byteLength,
            );
            const rendered = await imageTimed(
              { tag, run, step: 'C render' },
              async () => renderOn(imageClient, glb),
              fileBytes,
            );
            rows.push({ tag, run, step: 'C total (open → webp)', ms: Math.round(performance.now() - started) });
            expect(rendered.success, JSON.stringify(rendered.issues)).toBe(true);
            if (run === 'warm') {
              save(`send-${file.replace('.', '-')}.webp`, rendered.data![0]!.bytes);
            }
            if (run === 'warm' && file === 'two-cube-assembly.step') {
              const primitives = glbPrimitives(glb);
              rows.push({ tag, run, step: 'E primitives in display GLB', value: JSON.stringify(primitives) });
              const isolated = await imageTimed(
                { tag, run, step: 'E batch 3 views, isolate first primitive' },
                async () => renderOn(imageClient, glb, batchOptions({ visiblePrimitives: [primitives[0]] })),
                fileBytes,
              );
              expect(isolated.success, JSON.stringify(isolated.issues)).toBe(true);
              const whole = await renderOn(imageClient, glb, batchOptions());
              for (const [index, image] of isolated.data!.entries()) {
                save(`send-two-cube-E-isolated-${image.name}`, image.bytes);
                save(`send-two-cube-E-whole-${whole.data![index]!.name}`, whole.data![index]!.bytes);
              }
              rows.push({
                tag,
                run,
                step: 'E isolated vs whole bytes',
                value: isolated
                  .data!.map((image, index) => `${image.bytes.byteLength}/${whole.data![index]!.bytes.byteLength}`)
                  .join(' '),
              });
            }
          } finally {
            document.close();
          }
        }
      }
    } finally {
      client.terminate();
      imageClient.terminate();
      console.log(`\n[spike2] rows\n${rows.map((row) => JSON.stringify(row)).join('\n')}`);
    }
  });
});
