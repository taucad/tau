/**
 * Hardware bench kit (W20), the one command: runs Gate GH's H1 to H7 from the committed tables and GLBs and writes one
 * results file to `out/brep-gh/`. The operator's session runs it with `TAU_E2E_WEBGPU_PROFILE=hardware` and a device
 * class (`BREP_GH_CLASS`); the software profile is the dry run on SwiftShader, which also checks that the kit still
 * reproduces S6's and S7's counts (A1, A3, A4). See `run-sheet.md` beside this file.
 */
import { describe, expect, inject, it } from 'vitest';
// oxlint-disable-next-line import/no-empty-named-blocks -- Type-only ProvidedContext augmentation for `webGpuProfile`.
import type {} from '#test/webgpu-profile.test-utils.js';
import { commands } from 'vitest/browser';
import { benchResultsSchema, deviceClasses, runBrepGhBench } from '#bench/brep-gh/brep-gh-run.browser.test.js';
import type { DeviceClass } from '#bench/brep-gh/brep-gh-run.browser.test.js';
import { committedFixtures, measureDisplayInterval } from '#bench/brep-gh/brep-gh-fixtures.browser.test.js';

const profile = inject('webGpuProfile');
const deviceClass = inject('brepGhClass');
const only = inject('brepGhOnly');
const fixtures = inject('brepGhFixtures');

describe('BRep hardware bench (Gate GH)', () => {
  it('should run H1 to H7 and write one results file', { timeout: 6 * 60 * 60 * 1000 }, async () => {
    const isDeviceClass = (value: string): value is DeviceClass => (deviceClasses as readonly string[]).includes(value);
    const results = await runBrepGhBench({
      profile: profile === 'software' ? 'dry-run' : 'hardware',
      deviceClass: isDeviceClass(deviceClass) ? deviceClass : 'unspecified',
      displayIntervalMilliseconds: await measureDisplayInterval(),
      only: only ? only.split(',') : undefined,
      fixtures: fixtures ? fixtures.split(',') : undefined,
      source: committedFixtures,
      userAgent: navigator.userAgent,
      onProgress: (line) => {
        console.info(`[brep-gh] ${line}`);
      },
    });
    const name = `brep-gh-${results.profile}-${results.deviceClass}-${results.createdAt.replaceAll(':', '-')}.json`;
    await commands.writeFile(`../../out/brep-gh/${name}`, `${JSON.stringify(results, undefined, 2)}\n`);
    console.info(`[brep-gh] wrote out/brep-gh/${name}: ${results.verdict.outcome}`);

    expect(benchResultsSchema.parse(results)).toEqual(results);
    // The lines are declared before the first measurement.
    expect(results.lines.declaredAt <= (results.finishedAt ?? '')).toBe(true);
    // A3: no shader module or pipeline after start-up, across every row, table swap and cut; no WebGPU errors.
    expect(results.a3).toEqual({
      modulesAfterWarmup: 0,
      pipelinesAfterWarmup: 0,
      uncapturedErrors: [],
    });
    // A1 and A4: S6's and S7's software-adapter counts, unchanged: no interior pixel and no interior pick differs.
    for (const row of results.h7.rows) {
      expect(row.interiorMismatch, `${row.fixture} ${row.view}`).toEqual({
        tableOnly: 0,
        meshOnly: 0,
        otherFace: 0,
      });
      expect(row.pick.interiorDiffer, `${row.fixture} ${row.view}`).toBe(0);
    }
    // The programs' own atan2 is right on every quadrant edge, whatever the driver's builtin returns.
    for (const probe of results.h7.atan2) {
      expect(Math.abs(probe.own - probe.expected), `atan2(${probe.y}, ${probe.x})`).toBeLessThan(1e-6);
    }
  });
});
