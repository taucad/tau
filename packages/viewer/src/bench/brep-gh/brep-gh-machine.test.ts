// @vitest-environment node
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { benchFiles, judgeMachine, readMachine, swapShareOf } from '#bench/brep-gh/brep-gh-machine.js';
import type { MachineReading } from '#bench/brep-gh/brep-gh-machine.js';

const gigabyte = 1024 ** 3;

const healthy: MachineReading = {
  freeDiskBytes: 200 * gigabyte,
  availableMemoryBytes: 20 * gigabyte,
  availableMemoryShare: 0.6,
  swapUsedShare: 0.1,
};

describe('Bench preflight', () => {
  it('should pass a machine with room', () => {
    expect(judgeMachine(healthy)).toEqual({ refusals: [], warnings: [] });
  });

  it('should refuse the disk of the run that went down, and warn of its swap', () => {
    const verdict = judgeMachine({ ...healthy, freeDiskBytes: 6 * gigabyte, swapUsedShare: 0.97 });

    expect(verdict.refusals).toEqual(['6.0 GB of disk is free; the bench needs 8.0 GB']);
    expect(verdict.warnings).toEqual(['swap is 97% full: a restart before the bench is safer']);
  });

  it('should refuse low memory, warn of little, and say what it could not read', () => {
    expect(judgeMachine({ ...healthy, availableMemoryShare: 0.05 }).refusals).toHaveLength(1);
    expect(judgeMachine({ ...healthy, availableMemoryShare: 0.2 }).warnings).toHaveLength(1);
    expect(
      judgeMachine({
        freeDiskBytes: undefined,
        availableMemoryBytes: undefined,
        availableMemoryShare: undefined,
        swapUsedShare: undefined,
      }),
    ).toEqual({ refusals: [], warnings: ['free disk space could not be read', 'available memory could not be read'] });
  });

  it('should read swap from macOS and Linux text', () => {
    expect(swapShareOf('total = 2048.00M  used = 1986.56M  free = 61.44M  (encrypted)')).toBeCloseTo(0.97, 6);
    expect(swapShareOf('total = 0.00M  used = 0.00M  free = 0.00M')).toBeUndefined();
    expect(swapShareOf('SwapTotal:  1000 kB\nSwapFree:  250 kB\n')).toBeCloseTo(0.75, 6);
  });

  it('should read this machine', () => {
    expect(readMachine(tmpdir()).freeDiskBytes).toBeGreaterThan(0);
  });
});

describe('Bench results folder', () => {
  let directory = '';
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'brep-gh-'));
  });
  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it('should replace a file whole and leave no temporary file', () => {
    const files = benchFiles(directory, { read: () => healthy });
    files.save('a.json', '{"rows":1}');
    files.save('a.json', '{"rows":2}');

    expect(files.load('a.json')).toBe('{"rows":2}');
    expect(files.load('b.json')).toBeUndefined();
    expect(readdirSync(directory)).toEqual(['a.json']);
  });

  it('should refuse a name outside the folder', () => {
    const files = benchFiles(directory, { read: () => healthy });

    expect(() => files.save('../a.json', '{}')).toThrow('Not a results file name');
  });

  it('should save, then ask the run to stop, when the disk fills during it', () => {
    let reading = healthy;
    const files = benchFiles(directory, { read: () => reading });

    expect(files.open().refusals).toEqual([]);
    reading = { ...healthy, freeDiskBytes: gigabyte };
    expect(files.save('a.json', '{}')).toHaveLength(1);
    expect(files.load('a.json')).toBe('{}');
  });

  it('should turn refusals into warnings only when forced', () => {
    const low = { ...healthy, freeDiskBytes: gigabyte };

    expect(benchFiles(directory, { read: () => low }).open().refusals).toHaveLength(1);
    const forced = benchFiles(directory, { read: () => low, force: true }).open();
    expect(forced.refusals).toEqual([]);
    expect(forced.warnings[0]).toContain('(forced)');
  });

  it('should keep a second run out while the first lives, and take over from a dead one', () => {
    const files = benchFiles(directory, { read: () => healthy });
    writeFileSync(join(directory, '.running'), String(process.ppid));

    expect(files.open().refusals[0]).toContain('another bench run');
    // Above every system's largest process id.
    writeFileSync(join(directory, '.running'), '999999999');
    expect(files.open().refusals).toEqual([]);
    expect(readFileSync(join(directory, '.running'), 'utf8')).toBe(String(process.pid));
    files.close();
    expect(readdirSync(directory)).toEqual([]);
  });
});
