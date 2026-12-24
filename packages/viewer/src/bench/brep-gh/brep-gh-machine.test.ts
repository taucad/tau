// @vitest-environment node
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  benchFiles,
  commandProcesses,
  judgeMachine,
  readMachine,
  swapShareOf,
} from '#bench/brep-gh/brep-gh-machine.js';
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

  it('should start only with room for the bench above the line a run stops at', () => {
    const sixteen = (bytes: number): MachineReading => ({
      ...healthy,
      availableMemoryBytes: bytes,
      availableMemoryShare: bytes / (16 * gigabyte),
    });
    const taken = 2 * gigabyte;

    expect(judgeMachine(sixteen(3 * gigabyte), taken).refusals).toEqual([
      '3.0 GB of memory (19%) is available and the bench takes up to 2.0 GB; close other programs first',
    ]);
    expect(judgeMachine(sixteen(3.7 * gigabyte), taken).refusals).toEqual([]);
    expect(judgeMachine(sixteen(0), taken).refusals).toHaveLength(1);
    expect(judgeMachine(sixteen(0)).refusals).toHaveLength(1);
    // The same machine during the run, the bench's memory taken.
    expect(judgeMachine(sixteen(1.7 * gigabyte)).refusals).toEqual([]);
    expect(judgeMachine(sixteen(1.5 * gigabyte)).refusals).toHaveLength(1);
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

  it('should ask the run to stop, forced or not, once a process of its command is gone', () => {
    const command = [process.ppid];
    const files = benchFiles(directory, { read: () => healthy, force: true, command });

    expect(files.save('a.json', '{}')).toEqual([]);
    // Above every system's largest process id.
    command.push(999_999_999);
    expect(files.save('a.json', '{}')).toEqual(['the command that started the run was killed']);
    expect(files.load('a.json')).toBe('{}');
  });

  it('should keep a row the operator stopped apart from one a crash ended', () => {
    const files = benchFiles(directory, { read: () => healthy });
    const read = (): unknown => JSON.parse(files.load('a.json')!);
    files.stop();
    expect(files.save('a.json', '{"rows":{}}')).toEqual(['stopped by hand']);

    const next = benchFiles(directory, { read: () => healthy });
    next.save('a.json', '{"rows":{"row":{"state":"drawing","from":"new"}}}');
    // A crash leaves the file as it is; a signal comes here first.
    expect(read()).toEqual({ rows: { row: { state: 'drawing', from: 'new' } } });
    next.stop();
    expect(read()).toEqual({ rows: { row: { state: 'stopped' } } });
  });

  it('should stop every file it saved by hand, and warn of those of an older bench', () => {
    const drawing = '{"rows":{"row":{"state":"drawing","from":"new"}}}';
    const files = benchFiles(directory, { read: () => healthy });
    files.save('memory.json', drawing);
    files.save('results.json', drawing);
    files.stop();
    for (const name of ['memory.json', 'results.json']) {
      expect(JSON.parse(files.load(name)!)).toEqual({ rows: { row: { state: 'stopped' } } });
    }

    expect(files.open().warnings).toEqual([]);
    writeFileSync(join(directory, 'brep-gh-old.json'), '{"schema":"tau.brep-gh-bench","version":7}');
    expect(files.open().warnings).toEqual([expect.stringContaining('(brep-gh-old.json)')]);
  });

  it('should find the processes of its command, and not a shell or script that names it', () => {
    const processes = new Map([
      [40, ' 30 /bin/sh -c vitest run --config src/bench/brep-gh/brep-gh.vitest.browser.config.ts\n'],
      [30, ' 20 node ./node_modules/nx/dist/bin/nx.js run viewer:bench:brep-gh\n'],
      [20, ' 10 /usr/local/bin/pnpm nx run viewer:bench:brep-gh\n'],
      [10, '  1 /bin/bash -c pnpm nx run viewer:bench:brep-gh\n'],
    ]);

    expect(commandProcesses((pid) => processes.get(pid), 40)).toEqual([40, 30, 20]);
    expect(commandProcesses(() => undefined, 40)).toEqual([]);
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
