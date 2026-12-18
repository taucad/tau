/**
 * Hardware bench kit (W20), the one command: runs Gate GH's H1 to H7 from the committed tables and GLBs and writes one
 * results file to `out/reports/benchmarks/brep-gh/`. The operator's session runs it with
 * `TAU_E2E_WEBGPU_PROFILE=hardware` and a device class (`BREP_GH_CLASS`, HC1 to HC4); the software profile is the dry
 * run on SwiftShader (HC5), which also checks that the kit still reproduces S6's and S7's counts (A1, A3, A4). See
 * `run-sheet.md` beside this file.
 */
import { describe, expect, inject, it } from 'vitest';
// oxlint-disable-next-line import/no-empty-named-blocks -- Type-only ProvidedContext augmentation for `webGpuProfile`.
import type {} from '#test/webgpu-profile.test-utils.js';
import { commands } from 'vitest/browser';
import {
  benchResultsSchema,
  h7Notes,
  h7Problems,
  parseDeviceClass,
  runBrepGhBench,
  runProblems,
} from '#bench/brep-gh/brep-gh-run.browser.test.js';
import { committedFixtures, measureDisplayInterval } from '#bench/brep-gh/brep-gh-fixtures.browser.test.js';

const profile = inject('webGpuProfile') === 'software' ? 'dry-run' : 'hardware';
const only = inject('brepGhOnly');
const fixtures = inject('brepGhFixtures');

describe('BRep hardware bench (Gate GH)', () => {
  it('should run H1 to H7 and write one results file', { timeout: 6 * 60 * 60 * 1000 }, async () => {
    // Before any GPU work: a run with no class (or a misspelt one) has no frame line to read.
    const deviceClass = parseDeviceClass(inject('brepGhClass') || undefined, profile);
    const selected = only ? only.split(',') : undefined;
    const results = await runBrepGhBench({
      profile,
      deviceClass,
      displayIntervalMilliseconds: await measureDisplayInterval(),
      only: selected,
      fixtures: fixtures ? fixtures.split(',') : undefined,
      source: committedFixtures,
      userAgent: navigator.userAgent,
      onProgress: (line) => {
        console.info(`[brep-gh] ${line}`);
      },
    });
    const name = `brep-gh-${results.profile}-${results.deviceClass}-${results.createdAt.replaceAll(':', '-')}.json`;
    await commands.writeFile(
      `../../out/reports/benchmarks/brep-gh/${name}`,
      `${JSON.stringify(results, undefined, 2)}\n`,
    );
    console.info(`[brep-gh] wrote out/reports/benchmarks/brep-gh/${name}: ${results.verdict.outcome}`);

    expect(benchResultsSchema.parse(results)).toEqual(results);
    // The lines are declared before the first measurement (H5's pipeline creation), and the run ends after it.
    expect(Date.parse(results.lines.declaredAt)).toBeLessThanOrEqual(Date.parse(results.measuredFrom));
    expect(Date.parse(results.measuredFrom)).toBeLessThanOrEqual(Date.parse(results.finishedAt ?? ''));
    // A3: no shader module or pipeline after start-up, across every row, table swap and cut; no WebGPU errors.
    expect(runProblems(results)).toEqual([]);
    // H7 (A1, A2, A4 and the shaders' own atan2): S6's and S7's counts, unchanged. An empty H7, an empty atan2 probe,
    // a blank frame or a view with no A2 sample fails here instead of passing vacuously.
    if (!selected || selected.includes('H7')) {
      for (const note of h7Notes(results)) {
        console.info(`[brep-gh] H7 note: ${note}`);
      }
      expect(h7Problems(results)).toEqual([]);
    }
  });
});
