/**
 * The field render bench (work package FP-0) on the CI adapter: a small matrix of the hardware plan runs without a
 * person and writes a report the schema accepts, to `out/test-results/vitest-browser/viewer-field/field-bench.json`.
 * Times on a software adapter mean nothing; the rows check the matrix, the counts and the schema.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { commands } from 'vitest/browser';
import { fieldBenchReportSchema, runFieldBench } from '#graphics/three/field-bench.js';
import { createFieldBenchFields } from '#graphics/three/field-bench-fixtures.js';
import type { FieldBenchReport } from '#graphics/three/field-bench.js';
// Read as text: the spec tsconfig lists no WGSL files.
import bracketCode from '#graphics/three/fixtures/field-bracket.module.wgsl?raw';
import lampshadeCode from '#graphics/three/fixtures/field-lampshade.module.wgsl?raw';
import texturedCode from '#graphics/three/fixtures/field-textured-clock.module.wgsl?raw';

const canvas = document.createElement('canvas');
document.body.append(canvas);

afterAll(() => {
  canvas.remove();
});

const fields = createFieldBenchFields({ bracket: bracketCode, lampshade: lampshadeCode, texturedClock: texturedCode });
const runSmallMatrix = async (): Promise<FieldBenchReport> =>
  runFieldBench({
    canvas,
    fields: fields.filter((field) => field.name !== 'lampshade'),
    viewports: [{ name: 'small', width: 128, height: 96, ratio: 1 }],
    scales: [1, 0.5, 'free'],
    dragFrames: 4,
    hoverToggles: 4,
    playbackMilliseconds: 150,
    soakMilliseconds: 250,
  });

describe('field render bench', () => {
  it('should run the scripted matrix without a person and write the report schema', { timeout: 180_000 }, async () => {
    const report = await runSmallMatrix();
    await commands.writeFile(
      '../../out/test-results/vitest-browser/viewer-field/field-bench.json',
      JSON.stringify(report, undefined, 2),
    );

    expect(fieldBenchReportSchema.parse(report)).toEqual(report);
    expect(report.stepCap).toBe(256);
    // Bracket: orbit, two scrubs and hover at three scales, plain and with the cone prepass; no clock. Textured clock:
    // orbit, one scrub, playback and hover at three scales, and one soak row, plain only: it has no local slot and no
    // distance bound for the cone.
    const keys = report.rows.map((row) => `${row.field}:${row.variant}:${row.scenario}:${String(row.scale)}`);
    expect(keys.filter((key) => key.startsWith('bracket:presenter:'))).toHaveLength(12);
    expect(keys.filter((key) => key.startsWith('bracket:cone:'))).toHaveLength(12);
    expect(keys.filter((key) => key.startsWith('textured-clock:presenter:'))).toHaveLength(13);
    expect(keys.filter((key) => key.startsWith('textured-clock:cone:'))).toHaveLength(0);
    expect(
      report.skipped.map(({ field, variant, scenario }) => `${field}:${variant}:${scenario ?? '*'}`).toSorted(),
    ).toEqual([
      'bracket:cone:playback',
      'bracket:cone:soak',
      'bracket:presenter:playback',
      'bracket:presenter:soak',
      'textured-clock:cone:*',
      'textured-clock:presenter:scrub-local',
    ]);

    for (const row of report.rows) {
      expect(row.timing).toBe(report.timestampQuery ? 'timestamp-query' : 'submitted-work-done');
      expect(row.gpu.trace.count).toBe(row.frames);
      expect(row.governor.scalePerFrame).toHaveLength(row.frames);
      // A drawn frame creates no texture and reconfigures no canvas.
      expect(row.allocations).toEqual({ texturesCreated: 0, textureBytes: 0, canvasReconfigurations: 0 });
    }

    // Every frame marches the field once in the scene pass; a hovered frame once more in the emphasis pass.
    const isPlain = (row: FieldBenchReport['rows'][number]): boolean => row.variant === 'presenter';
    const orbit = report.rows.find(
      (row) => isPlain(row) && row.field === 'bracket' && row.scenario === 'orbit' && row.scale === 1,
    )!;
    expect(orbit.marchesPerFrame).toMatchObject({ count: 4, median: 1, max: 1 });
    const hover = report.rows.find(
      (row) => isPlain(row) && row.field === 'bracket' && row.scenario === 'hover' && row.scale === 1,
    )!;
    expect(hover.marchesPerFrame).toMatchObject({ count: 4, max: 2 });
    if (report.timestampQuery) {
      // Each pass that marched has its own GPU time: the emphasis pass only on the two hovered frames.
      expect(hover.gpu.passes['scene']?.count).toBe(4);
      expect(hover.gpu.passes['emphasis']?.count).toBe(2);
    }

    // A forced scale draws a smaller buffer per side.
    const half = report.rows.find(
      (row) => isPlain(row) && row.field === 'bracket' && row.scenario === 'orbit' && row.scale === 0.5,
    )!;
    expect(half.drawingBuffer).toEqual({ width: 64, height: 48 });

    const soak = report.rows.find((row) => row.scenario === 'soak')!;
    expect(soak.soak?.map((window) => window.scale)).toEqual([1, 1, 1, 1]);
    expect(report.pipelines.map((pipeline) => `${pipeline.field}:${pipeline.variant}`)).toEqual([
      'bracket:presenter',
      'bracket:cone',
      'textured-clock:presenter',
    ]);
    expect(report.pipelines.every((pipeline) => pipeline.containingModule > 0)).toBe(true);
  });
});
