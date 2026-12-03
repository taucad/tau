import { EventEmitter } from 'node:events';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { parseWorkersArguments, superviseWorkers, workerCommands } from '#workers/supervise.js';

/* oxlint-disable typescript/no-restricted-types -- ChildProcess reports exitCode and signalCode as null until exit. */
/** A child process double: records the signals it is sent and exits when told to. */
// oxlint-disable-next-line unicorn/prefer-event-target -- it stands in for ChildProcess, an EventEmitter.
class FakeChild extends EventEmitter {
  public exitCode: number | null = null;
  public signalCode: NodeJS.Signals | null = null;
  public readonly signals: NodeJS.Signals[] = [];

  public kill(signal: NodeJS.Signals): boolean {
    this.signals.push(signal);
    return true;
  }

  public exit(code: number | null, signal: NodeJS.Signals | null = null): void {
    this.exitCode = code;
    this.signalCode = signal;
    this.emit('exit', code, signal);
  }
}
/* oxlint-enable typescript/no-restricted-types */

const harness = (groups: readonly string[]) => {
  const spawned: Array<{ child: FakeChild; args: readonly string[]; options: SpawnOptions }> = [];
  const handlers = new Map<string, () => void>();
  const lines: string[] = [];
  const result = superviseWorkers({
    groups,
    environment: 'staging',
    execPath: '/usr/local/bin/node',
    // eslint-disable-next-line @typescript-eslint/naming-convention -- process environment names
    env: { PATH: '/usr/bin', FLY_PROCESS_GROUP: 'workers' },
    spawn: (_command, args, options) => {
      const child = new FakeChild();
      spawned.push({ child, args, options });
      return child as unknown as ChildProcess;
    },
    onSignal: (signal, handler) => {
      handlers.set(signal, handler);
    },
    report: (line) => {
      lines.push(line);
    },
  });
  return { spawned, handlers, lines, result };
};

describe('parseWorkersArguments', () => {
  it('should read the groups and the environment', () => {
    expect(
      parseWorkersArguments(['billing-operations', 'revisions-maintenance', '--environment', 'production']),
    ).toEqual({ groups: ['billing-operations', 'revisions-maintenance'], environment: 'production' });
  });

  it.each([
    [['billing-operations'], /Usage/u],
    [['--environment', 'staging'], /at least one/u],
    [['app', '--environment', 'staging'], /Unknown worker 'app'/u],
    [['billing-operations', 'billing-operations', '--environment', 'staging'], /named twice/u],
  ])('should refuse %j', (argv, message) => {
    expect(() => parseWorkersArguments(argv)).toThrow(message);
  });
});

describe('superviseWorkers', () => {
  it('should run each worker under its own process-group name', () => {
    const { spawned } = harness(['billing-operations', 'revisions-maintenance']);

    expect(spawned.map(({ args }) => args)).toEqual([
      workerCommands('staging')['billing-operations'],
      workerCommands('staging')['revisions-maintenance'],
    ]);
    expect(spawned.map(({ options }) => (options.env as Record<string, string>)['FLY_PROCESS_GROUP'])).toEqual([
      'billing-operations',
      'revisions-maintenance',
    ]);
    expect(spawned[0]?.args).toContain('staging');
  });

  it('should pass SIGTERM to every worker and exit 0 once all have drained', async () => {
    const { spawned, handlers, result } = harness(['billing-operations', 'revisions-maintenance']);

    handlers.get('SIGTERM')?.();

    expect(spawned.map(({ child }) => child.signals)).toEqual([['SIGTERM'], ['SIGTERM']]);
    for (const { child } of spawned) {
      child.exit(0);
    }
    await expect(result).resolves.toBe(0);
  });

  it('should stop the other worker and exit 1 when one exits on its own, so Fly restarts the Machine', async () => {
    const { spawned, lines, result } = harness(['billing-operations', 'revisions-maintenance']);

    spawned[1]?.child.exit(1);

    expect(spawned[0]?.child.signals).toEqual(['SIGTERM']);
    spawned[0]?.child.exit(null, 'SIGTERM');
    await expect(result).resolves.toBe(1);
    expect(lines.some((line) => line.includes('"group":"revisions-maintenance"'))).toBe(true);
  });

  it('should treat a clean exit outside a stop as a failure', async () => {
    const { spawned, result } = harness(['billing-operations']);

    spawned[0]?.child.exit(0);

    await expect(result).resolves.toBe(1);
  });
});
