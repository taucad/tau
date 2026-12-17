import { useCallback, useRef, useState } from 'react';
import type { JSX, RefCallback } from 'react';
import type { MetaFunction } from 'react-router';
import { Button } from '@taucad/ui/components/button';
import { isFieldBenchVariant, runFieldBench } from '@taucad/viewer/graphics/three/field-bench';
import { createFieldBenchFields } from '@taucad/viewer/graphics/three/field-bench-fixtures';
import type { FieldBenchOptions, FieldBenchReport } from '@taucad/viewer/graphics/three/field-bench';
import { PageContent } from '#components/layout/page-content.js';
import { PageHeader } from '#components/layout/page-header.js';

/*
 * The field render bench (WGSL field render performance blueprint, "Hardware Measurement Plan", work package FP-0):
 * the scripted matrix of the plan runs without a person and downloads one JSON report. A debug-routes build only
 * (`lib/debug-routes-gate.ts`): the dev server, or a build with `TAU_DEBUG_ROUTES=1`.
 *
 * Query parameters: `fields` (comma-separated: bracket, lampshade, textured-clock), `scenarios` (orbit, scrub-global,
 * scrub-local, playback, hover, soak), `variants` (presenter, cone: the plain march and the cone prepass), `quick=1` (20-frame drags, 20 toggles, 2 s playback, 10 s soak) and `auto=1`
 * (start on load, for a scripted browser).
 */

export const meta: MetaFunction = () => [{ title: 'Field render bench · Tau' }];

/*
 * The bench fields' WGSL is the viewer's own fixture source. A glob, not an import: the files are not package exports,
 * and the build reads them as text.
 */
const fixtureCode = import.meta.glob<string>(
  '../../../../../packages/viewer/src/graphics/three/fixtures/field-*.wgsl',
  { query: '?raw', import: 'default', eager: true },
);

const readFixture = (name: string): string => {
  const entry = Object.entries(fixtureCode).find(([path]) => path.endsWith(`/field-${name}.module.wgsl`));
  if (entry === undefined) {
    throw new Error(`The field bench fixture ${name} is missing.`);
  }
  return entry[1];
};

/**
 * The matrix the query asks for.
 *
 * @param search - The page's query.
 * @returns The bench options other than the canvas.
 */
export const readFieldBenchMatrix = (
  search: URLSearchParams,
): Omit<FieldBenchOptions, 'canvas' | 'onRow' | 'signal'> => {
  const names = search.get('fields')?.split(',');
  const fields = createFieldBenchFields({
    bracket: readFixture('bracket'),
    lampshade: readFixture('lampshade'),
    texturedClock: readFixture('textured-clock'),
  }).filter((field) => names === undefined || names.includes(field.name));
  const scenarios = search.get('scenarios')?.split(',') as FieldBenchOptions['scenarios'];
  const variants = search.get('variants')?.split(',');
  const unknown = variants?.filter((name) => !isFieldBenchVariant(name));
  if (unknown !== undefined && unknown.length > 0) {
    throw new Error(`Unknown field bench variants: ${unknown.map((name) => JSON.stringify(name)).join(', ')}.`);
  }
  const quick =
    search.get('quick') === '1'
      ? { dragFrames: 20, hoverToggles: 20, playbackMilliseconds: 2000, soakMilliseconds: 10_000 }
      : {};
  return {
    fields,
    ...(scenarios === undefined ? {} : { scenarios }),
    ...(variants === undefined ? {} : { variants: variants.filter((name) => isFieldBenchVariant(name)) }),
    ...quick,
  };
};

const download = (report: FieldBenchReport): void => {
  const blob = new Blob([JSON.stringify(report, undefined, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `field-bench-${report.adapter.vendor || 'gpu'}-${report.createdAt.replaceAll(':', '-')}.json`;
  link.click();
  URL.revokeObjectURL(url);
};

type BenchState =
  | Readonly<{ status: 'idle' }>
  | Readonly<{ status: 'running'; done: number; total: number; line: string }>
  | Readonly<{ status: 'done'; report: FieldBenchReport }>
  | Readonly<{ status: 'error'; message: string }>;

const FieldBenchRoute = (): JSX.Element => {
  const canvasReference = useRef<HTMLCanvasElement | undefined>(undefined);
  const abort = useRef<AbortController | undefined>(undefined);
  const [state, setState] = useState<BenchState>({ status: 'idle' });

  const run = useCallback(async () => {
    const canvas = canvasReference.current;
    if (!canvas) {
      return;
    }
    abort.current = new AbortController();
    setState({ status: 'running', done: 0, total: 0, line: 'Compiling the first field' });
    try {
      const report = await runFieldBench({
        canvas,
        ...readFieldBenchMatrix(new URLSearchParams(globalThis.location.search)),
        signal: abort.current.signal,
        onRow(row, done, total) {
          setState({
            status: 'running',
            done,
            total,
            line: `${row.field} · ${row.scenario} · ${row.viewport.name} · scale ${String(row.scale)}`,
          });
        },
      });
      (globalThis as typeof globalThis & { __TAU_FIELD_BENCH__?: FieldBenchReport }).__TAU_FIELD_BENCH__ = report;
      setState({ status: 'done', report });
      download(report);
    } catch (error) {
      setState({ status: 'error', message: error instanceof Error ? error.message : String(error) });
    }
  }, []);

  const attachCanvas = useCallback<RefCallback<HTMLCanvasElement>>(
    (canvas) => {
      canvasReference.current = canvas ?? undefined;
      if (canvas && new URLSearchParams(globalThis.location.search).get('auto') === '1') {
        // async-iife: bootstrap -- a scripted browser starts the run on load.
        void run();
      }
    },
    [run],
  );

  return (
    <PageContent>
      <PageHeader title='Field render bench' />
      <p className='max-w-prose text-sm text-muted-foreground'>
        Runs the hardware measurement plan&apos;s scenarios on this GPU without input and downloads one JSON report.
        Keep this tab in front and the machine on mains power. The full matrix takes about an hour; add{' '}
        <code>?quick=1</code> for a short run.
      </p>
      <div className='flex items-center gap-2'>
        <Button
          disabled={state.status === 'running'}
          onClick={() => {
            void run();
          }}
        >
          Run the bench
        </Button>
        <Button
          variant='outline'
          disabled={state.status !== 'running'}
          onClick={() => {
            abort.current?.abort();
          }}
        >
          Stop after this row
        </Button>
        {state.status === 'done' ? (
          <Button
            variant='outline'
            onClick={() => {
              download(state.report);
            }}
          >
            Download again
          </Button>
        ) : undefined}
      </div>
      <output data-testid='field-bench-status' data-status={state.status} className='block text-sm'>
        {state.status === 'idle' ? 'Ready.' : undefined}
        {state.status === 'running'
          ? `${String(state.done)} of ${state.total === 0 ? '…' : String(state.total)} rows. ${state.line}`
          : undefined}
        {state.status === 'done'
          ? `${String(state.report.rows.length)} rows, timed by ${state.report.timestampQuery ? 'timestamp queries' : 'submitted work'}.`
          : undefined}
        {state.status === 'error' ? state.message : undefined}
      </output>
      <canvas ref={attachCanvas} aria-label='Field render bench canvas' className='size-80 border' />
    </PageContent>
  );
};

export default FieldBenchRoute;
