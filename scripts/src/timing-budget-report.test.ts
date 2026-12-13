import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Summary, VitestReport } from '#timing-budget-report.js';
import { compare, drift, median, readReports, resultTable, specPath, summarize } from '#timing-budget-report.js';

const file = (
  spec: string,
  seconds: number,
  { statuses = ['passed'], status = 'passed' }: { statuses?: readonly string[]; status?: string } = {},
): VitestReport['testResults'][number] => ({
  name: `/home/runner/work/tau/tau/apps/ui-e2e/${spec}`,
  status,
  startTime: 1000,
  endTime: 1000 + seconds * 1000,
  assertionResults: statuses.map((entry) => ({ status: entry })),
});
const sample = (...files: Array<VitestReport['testResults'][number]>): VitestReport => ({ testResults: files });

describe('timing-budget report (ring 2, WP5)', () => {
  it('should name a spec by its workspace path', () => {
    expect(specPath('/home/runner/work/tau/tau/apps/ui-e2e/src/home-load-gate.spec.ts')).toBe(
      'apps/ui-e2e/src/home-load-gate.spec.ts',
    );
  });

  it('should take the median of an odd and an even count, and none of nothing', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([])).toBeUndefined();
  });

  it('should count each spec samples and their passes, and take the median time', () => {
    const summary = summarize([
      sample(file('src/project-load-frames.spec.ts', 60)),
      sample(file('src/project-load-frames.spec.ts', 90, { statuses: ['passed', 'failed'], status: 'failed' })),
      sample(file('src/project-load-frames.spec.ts', 70)),
      sample(file('src/revision-latency.spec.ts', 30, { statuses: ['passed', 'skipped'] })),
    ]);
    expect(summary).toEqual({
      version: 1,
      specs: {
        'apps/ui-e2e/src/project-load-frames.spec.ts': {
          samples: 3,
          passed: 2,
          medianTime: 70_000,
        },
        'apps/ui-e2e/src/revision-latency.spec.ts': {
          samples: 1,
          passed: 1,
          medianTime: 30_000,
        },
      },
    });
  });

  it('should compare each spec median with the median of the earlier nights, and mark a drift past a quarter', () => {
    const spec = 'apps/ui-e2e/src/project-load-frames.spec.ts';
    const night = (medianTime: number): Summary => ({
      version: 1,
      specs: { [spec]: { samples: 3, passed: 3, medianTime } },
    });
    const rows = compare(night(100_000), [night(70_000), night(80_000), night(75_000)]);
    expect(rows).toEqual([
      {
        spec,
        samples: 3,
        passed: 3,
        medianTime: 100_000,
        baselineTime: 75_000,
        nights: 3,
      },
    ]);
    expect(drift(rows[0]!)).toBe('**slower** +33 %');
    expect(drift({ ...rows[0]!, medianTime: 80_000 })).toBe('+7 %');
    expect(drift({ ...rows[0]!, medianTime: 50_000 })).toBe('faster -33 %');
    // A first night has no baseline.
    const [first] = compare(night(100_000), []);
    expect(first).toEqual({
      spec,
      samples: 3,
      passed: 3,
      medianTime: 100_000,
      nights: 0,
    });
    expect(drift(first!)).toBe('no baseline');
    expect(resultTable(rows)).toContain(`| \`${spec}\` | 3 of 3 | 100.0 s | 75.0 s (3) | **slower** +33 % |`);
  });

  it('should read every sample report under the downloaded artifacts, and none from a missing directory', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'timing-budget-report-'));
    try {
      mkdirSync(join(directory, 'timing-budget-samples-ui-e2e--shard-1-of-9'), {
        recursive: true,
      });
      for (const index of [1, 2]) {
        writeFileSync(
          join(directory, 'timing-budget-samples-ui-e2e--shard-1-of-9', `sample-${index}.json`),
          JSON.stringify(sample(file('src/home-load-gate.spec.ts', 10 * index))),
        );
      }
      expect(await readReports(directory)).toHaveLength(2);
      expect(await readReports(join(directory, 'missing'))).toEqual([]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
