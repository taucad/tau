/**
 * Hardware bench kit (W20), the one command: runs Gate GH's re-measure GH-2 (two runs) and H2 to H7 from the committed tables and GLBs into
 * one results file in `out/reports/benchmarks/brep-gh/`, saved after every row. Run again, it goes on from there. The operator's session runs it with
 * `TAU_E2E_WEBGPU_PROFILE=hardware` and a device class (`BREP_GH_CLASS`, HC1 to HC4); the software profile is the dry
 * run on SwiftShader (HC5), which also checks that the kit still reproduces S6's and S7's counts (A1, A3, A4). See
 * `run-sheet.md` beside this file.
 */
// oxlint-disable no-await-in-loop -- Printed lines keep their order.

import { describe, expect, inject, it } from 'vitest';
// oxlint-disable-next-line import/no-empty-named-blocks -- Type-only ProvidedContext augmentation for `webGpuProfile`.
import type {} from '#test/webgpu-profile.test-utils.js';
import { commands } from 'vitest/browser';
// oxlint-disable-next-line import/no-empty-named-blocks -- Type-only augmentation: the bench's provided context and commands.
import type {} from '#bench/brep-gh/brep-gh.vitest.browser.config.js';
import type { BenchOpening } from '#bench/brep-gh/brep-gh-machine.js';
import {
  benchResultsSchema,
  errorLines,
  gateLines,
  h7Failures,
  h7Notes,
  h7Problems,
  leftOutLines,
  parseDeviceClass,
  resultsFileName,
  runBrepGhBench,
  runProblems,
} from '#bench/brep-gh/brep-gh-run.browser.test.js';
import { committedFixtures, measureDisplayInterval } from '#bench/brep-gh/brep-gh-fixtures.browser.test.js';

declare module 'vitest/internal/browser' {
  /** The bench's Node side (`brep-gh-machine.ts`). */
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Module augmentation needs an interface.
  export interface BrowserCommands {
    brepGhOpen: () => Promise<BenchOpening>;
    brepGhLoad: (name: string) => Promise<string | undefined>;
    brepGhSave: (name: string, text: string) => Promise<string[]>;
    brepGhClose: () => Promise<void>;
    brepGhProgress: (line: string) => Promise<void>;
  }
}

const profile = inject('webGpuProfile') === 'software' ? 'dry-run' : 'hardware';
const only = inject('brepGhOnly');
const fixtures = inject('brepGhFixtures');

describe('BRep hardware bench (Gate GH)', () => {
  it('should run GH-2 and H2 to H7 into one results file', { timeout: 6 * 60 * 60 * 1000 }, async () => {
    // Before any GPU work: a run with no class (or a misspelt one) has no frame line to read.
    const deviceClass = parseDeviceClass(inject('brepGhClass') || undefined, profile);
    const selected = only ? only.split(',') : undefined;
    const opening = await commands.brepGhOpen();
    if (opening.refusals.length > 0) {
      throw new Error(`The bench does not start: ${opening.refusals.join('; ')} (BREP_GH_FORCE=1 overrides)`);
    }
    for (const warning of opening.warnings) {
      await commands.brepGhProgress(`warning: ${warning}`);
    }
    // One line after another, whatever order the bridge answers in.
    let printed: Promise<void> = Promise.resolve();
    const results = await runBrepGhBench({
      profile,
      deviceClass,
      displayIntervalMilliseconds: await measureDisplayInterval(),
      only: selected,
      fixtures: fixtures ? fixtures.split(',') : undefined,
      newton: inject('brepGhNewton'),
      hierarchy: inject('brepGhHierarchy'),
      retry: inject('brepGhRetry'),
      budgetMinutes: inject('brepGhBudgetMinutes'),
      commit: inject('brepGhCommit'),
      warnings: opening.warnings,
      store: { load: commands.brepGhLoad, save: commands.brepGhSave },
      source: committedFixtures,
      userAgent: navigator.userAgent,
      onProgress: (line) => {
        printed = printed.then(async () => commands.brepGhProgress(line));
      },
    }).finally(async () => {
      await printed;
      await commands.brepGhClose();
    });
    const { pending, verdict } = results;
    for (const line of [...gateLines(results), ...results.restEffect, ...leftOutLines(results)]) {
      await commands.brepGhProgress(line);
    }
    await commands.brepGhProgress(
      `${pending.length === 0 ? 'complete' : `${pending.length} steps of a whole session left (${pending.slice(0, 4).join(', ')}${pending.length > 4 ? ', …' : ''})`}. Verdict so far: ${verdict.outcome}`,
    );
    await commands.brepGhProgress(`results: out/reports/benchmarks/brep-gh/${resultsFileName(results)}`);

    expect(benchResultsSchema.parse(results)).toEqual(results);
    // The lines are declared before the first measurement (H5's pipeline creation), and the run ends after it.
    expect(Date.parse(results.lines.declaredAt)).toBeLessThanOrEqual(Date.parse(results.measuredFrom));
    expect(Date.parse(results.measuredFrom)).toBeLessThanOrEqual(Date.parse(results.sessions.at(-1)?.finishedAt ?? ''));
    // A3: no shader module or pipeline after start-up, across every row, table swap and cut.
    expect(runProblems(results)).toEqual([]);
    // No WebGPU error in this run. An earlier run's is against its row and leaves this one alone.
    expect(errorLines(results, results.sessions.at(-1)?.startedAt)).toEqual([]);
    // H7 (A1, A2, A4 and the shaders' own atan2): S6's and S7's counts, unchanged. An empty H7, an empty atan2 probe,
    // a blank frame or a view with no A2 sample fails here instead of passing vacuously.
    // A run that stopped early leaves what is missing to the run that ends it; what is measured wrong fails either way.
    if (!selected || selected.includes('H7')) {
      for (const note of h7Notes(results)) {
        await commands.brepGhProgress(`H7 note: ${note}`);
      }
      const isStopped = results.sessions.at(-1)?.stopped !== undefined;
      expect(isStopped ? h7Failures(results) : h7Problems(results)).toEqual([]);
    }
  });
});
