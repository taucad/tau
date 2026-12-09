/* oxlint-disable -- SPIKE-render: throwaway evidence; the sequential awaits are the measurement. Promote or delete, do not lint-polish. */
/**
 * SPIKE-render (chat file delivery, R9): after `export_model` writes STL, STEP or 3MF, can the same open runtime
 * document export `webp` (kernel → glb → webp through `@taucad/image`'s render transcoder) without a second build?
 *
 * Throwaway evidence, not a gate: delete it, or promote the assertions into the export handler's tests once WP1 lands.
 * It renders for real, so it needs a GPU adapter or lavapipe (`VK_ICD_FILENAMES=/opt/lavapipe/lvp_icd.json` in Claude's
 * cloud container) and skips without one. `SPIKE_RENDER_OUT=<dir>` keeps the WebP files.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { RuntimeOperationObservation } from '@taucad/runtime/types';
import { createExampleRuntimeClient } from '#scripts/runtime.js';

const rendererUnavailable = await (async (): Promise<string | undefined> => {
  try {
    // The image plugin's own loader, as `packages/host/src/fixtures/renderer-availability.ts` does.
    const backend = new URL('../../../packages/plugins/image/src/image-backend.ts', import.meta.url).href;
    // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- the loader's one export.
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
  // eslint-disable-next-line no-console -- spike evidence
  console.log(`[spike] skipped: ${rendererUnavailable}`);
}

const outDirectory = process.env['SPIKE_RENDER_OUT'];

type Example = Readonly<{ kernel: string; name: string; entry: string; formats: readonly string[] }>;

const examples: readonly Example[] = [
  { kernel: 'replicad', name: 'card-holder', entry: 'main.ts', formats: ['stl', 'step', '3mf'] },
  { kernel: 'openscad', name: 'chamfered-cutout-cube', entry: 'main.scad', formats: ['stl', 'step', '3mf'] },
];

const examplePath = (example: Example): string =>
  fileURLToPath(new URL(`kernels/${example.kernel}/${example.name}/`, import.meta.url));

type Row = {
  run: string;
  step: string;
  ms: number;
  success: boolean;
  bytes: number;
  issues: string;
  route: string;
  reuse: string;
  phases: string;
  /** Every operation the step started, with its phases: an implicit evaluate or render shows up here. */
  operations: string;
  /** `kernel.*` span counts the worker emitted during the step. */
  spans: string;
  /** Worker log lines that mention reuse, the retained build or a build. */
  logs: string;
};

const summarize = (observation: RuntimeOperationObservation | undefined): Pick<Row, 'route' | 'reuse' | 'phases'> => ({
  route:
    observation === undefined
      ? '?'
      : `${observation.sourceFormat ?? '-'}→${observation.format ?? '-'} via ${observation.plugin ?? observation.worker?.plugin ?? 'kernel'}`,
  reuse: observation?.worker?.reuse ?? `facts:${observation?.facts ?? 'none'}`,
  phases: JSON.stringify(
    Object.fromEntries(Object.entries(observation?.worker?.phases ?? {}).map(([phase, ms]) => [phase, Math.round(ms)])),
  ),
});

const save = (example: Example, name: string, bytes: Uint8Array): void => {
  if (outDirectory === undefined) {
    return;
  }
  mkdirSync(outDirectory, { recursive: true });
  writeFileSync(join(outDirectory, `${example.kernel}-${example.name}-${name}`), bytes);
};

describe.skipIf(rendererUnavailable !== undefined)('SPIKE-render: export then webp on one document', () => {
  it.each(examples)('$kernel/$name: webp after each export reuses the build', { timeout: 600_000 }, async (example) => {
    const client = await createExampleRuntimeClient(examplePath(example));
    const seen: RuntimeOperationObservation[] = [];
    client.on('operation', (observation) => seen.push(observation));
    client.observe('facts');
    const spans: string[] = [];
    client.on('telemetry', (batch) => {
      for (const entry of batch.entries) {
        spans.push(entry.name);
      }
    });
    const logs: string[] = [];
    client.on('log', (entry) => {
      if (/reuse|retained|build/i.test(entry.message)) {
        logs.push(`${entry.level}: ${entry.message}`);
      }
    });
    const rows: Row[] = [];
    const timed = async (
      run: string,
      step: string,
      call: () => Promise<{
        success: boolean;
        files?: readonly { bytes: Uint8Array; name: string }[];
        issues: readonly { code: string; message: string }[];
      }>,
    ) => {
      const before = seen.length;
      const spansBefore = spans.length;
      const logsBefore = logs.length;
      const started = performance.now();
      const result = await call();
      const ms = performance.now() - started;
      await expect
        .poll(() => seen.slice(before).find((o) => o.operation === 'export')?.facts, { timeout: 5000 })
        .not.toBeUndefined();
      await new Promise((resolve) => setTimeout(resolve, 200));
      const observation = seen.slice(before).find((o) => o.operation === 'export');
      const counts = new Map<string, number>();
      for (const name of spans.slice(spansBefore).filter((n) => n.startsWith('kernel.'))) {
        counts.set(name, (counts.get(name) ?? 0) + 1);
      }
      rows.push({
        run,
        step,
        ms: Math.round(ms),
        success: result.success,
        bytes: result.files?.reduce((sum, file) => sum + file.bytes.byteLength, 0) ?? 0,
        issues: result.issues.map((issue) => `${issue.code}: ${issue.message.slice(0, 120)}`).join(' | '),
        ...summarize(observation),
        operations: seen
          .slice(before)
          .map((o) => `${o.operation}[${o.facts}${o.worker?.cold ? ',cold' : ''}]${summarize(o).phases}`)
          .join(' '),
        spans: JSON.stringify(Object.fromEntries(counts)),
        logs: logs.slice(logsBefore).join(' | '),
      });
      return result;
    };
    try {
      for (const run of ['cold', 'warm']) {
        const document = client.open({ source: { path: example.entry }, watch: false });
        try {
          for (const format of example.formats) {
            await timed(run, format, async () => document.export(format as never));
            const webp = await timed(run, `webp after ${format}`, async () => document.export('webp' as never));
            if (webp.success && run === 'warm' && format === example.formats[0]) {
              save(example, 'default.webp', webp.files![0]!.bytes);
            }
          }
          const labelled = await timed(run, 'webp labelled batch', async () =>
            document.export(
              'webp' as never,
              {
                options: {
                  mode: 'batch',
                  width: 1200,
                  height: 900,
                  background: '#242424',
                  views: [
                    { id: 'front', label: 'Front', camera: { framing: 'fit', direction: [0, -1, 0] } },
                    { id: 'iso', label: 'Three-quarter view', camera: { framing: 'fit', direction: [1, -1, 0.7] } },
                  ],
                },
              } as never,
            ),
          );
          if (labelled.success && run === 'warm') {
            for (const file of labelled.files ?? []) {
              save(example, `labelled-${file.name}`, file.bytes);
            }
          }
        } finally {
          document.close();
        }
      }
      // A fresh document on the warm client: what a handler that opens one document per call would see.
      const fresh = client.open({ source: { path: example.entry }, watch: false });
      try {
        await timed('fresh-doc', 'webp only', async () => fresh.export('webp' as never));
      } finally {
        fresh.close();
      }
    } finally {
      client.terminate();
    }
    // eslint-disable-next-line no-console -- spike evidence
    console.log(`\n[spike] ${example.kernel}/${example.name}\n${JSON.stringify(rows, null, 1)}`);
    const webps = rows.filter((row) => row.step.startsWith('webp'));
    expect(
      webps.every((row) => row.success),
      JSON.stringify(webps),
    ).toBe(true);
  });
});
