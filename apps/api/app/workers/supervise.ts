import type { ChildProcess, SpawnOptions } from 'node:child_process';

/**
 * The API image's background workers, which share one Fly Machine: the `workers`
 * process group (Tau Brain `research/fly-bill-audit-and-cloudflare-consolidation.md`, R10).
 *
 * Each worker runs as its own child process with `FLY_PROCESS_GROUP` set to the
 * name it had as a process group of its own. Everything keyed on that name keeps
 * working: the telemetry attribute `tau.process` (OTel resource), the maintenance
 * singleton guard (`assertSingletonProcessGroup`), dashboards and alert rules.
 * The group the Fly Machine itself runs in is `workers`.
 *
 * Charter D21 still holds: the group runs on exactly one Machine, and so do both
 * workers in it.
 */
export const workersProcessGroup = 'workers';

/** One worker's command line, after `node`. */
export type WorkerCommand = readonly string[];

/**
 * The worker commands by their former process-group name.
 *
 * @param environment - The `--environment` the billing worker runs for (`staging` or `production`).
 * @returns Each worker's arguments to `node`.
 */
export const workerCommands = (environment: string): Readonly<Record<string, WorkerCommand>> => ({
  /* One Stripe and database worker. Its arguments are the ones its own process group ran. */
  'billing-operations': [
    '/app/dist/billing-command.js',
    'billing-operations-worker',
    '--environment',
    environment,
    '--limit',
    '100',
    '--poll-milliseconds',
    '5000',
  ],
  /* The singleton lifecycle worker until the DC4 cutover moves it to `tau-maintenance`. */
  'revisions-maintenance': ['/app/dist/maintenance-command.js', 'worker'],
});

/** What `workers-command.js` was asked to run. */
export type WorkersArguments = {
  readonly groups: readonly string[];
  readonly environment: string;
};

/**
 * Parses `<group>... --environment <name>`.
 *
 * @param argv - The arguments after the script.
 * @returns The groups to run and the environment.
 * @throws When no group is named, a group is unknown or repeated, or the environment is missing.
 */
export const parseWorkersArguments = (argv: readonly string[]): WorkersArguments => {
  const groups: string[] = [];
  let environment: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--environment') {
      environment = argv[index + 1];
      index += 1;
    } else if (argument !== undefined) {
      groups.push(argument);
    }
  }
  if (environment === undefined || environment === '' || environment.startsWith('--')) {
    throw new Error('Usage: workers <group>... --environment <staging|production>');
  }
  const known = workerCommands(environment);
  if (groups.length === 0) {
    throw new Error(`Name at least one worker: ${Object.keys(known).join(', ')}`);
  }
  for (const group of groups) {
    if (!Object.hasOwn(known, group)) {
      throw new Error(`Unknown worker '${group}'; known: ${Object.keys(known).join(', ')}`);
    }
  }
  if (new Set(groups).size !== groups.length) {
    throw new Error('A worker is named twice; each runs once (charter D21)');
  }
  return { groups, environment };
};

type Spawn = (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;

/**
 * Runs the named workers as child processes until one exits or the Machine is stopped.
 *
 * - SIGTERM or SIGINT is passed to every child, which drains as it does when it
 *   is a process group of its own; the supervisor resolves 0 once all have exited.
 * - A child that exits on its own stops the others and resolves 1, so Fly
 *   restarts the Machine and both workers start again together.
 *
 * @param args - What to run and the process hooks; tests pass their own.
 * @returns The exit code for the supervisor.
 */
export const superviseWorkers = async (args: {
  readonly groups: readonly string[];
  readonly environment: string;
  readonly spawn: Spawn;
  readonly execPath: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly onSignal: (signal: NodeJS.Signals, handler: () => void) => void;
  readonly report: (line: string) => void;
}): Promise<number> => {
  const commands = workerCommands(args.environment);
  /* One object, so the exit and signal handlers' writes are visible to the closing read. */
  const state = { stopping: false, failed: false };
  const children = new Map<string, ChildProcess>();

  const stopAll = (signal: NodeJS.Signals): void => {
    for (const child of children.values()) {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill(signal);
      }
    }
  };

  const exits = args.groups.map(
    async (group) =>
      new Promise<void>((resolve) => {
        /* The same cast as `gitChildEnvironment`: the API's ProcessEnv declaration types parsed values. */
        // eslint-disable-next-line @typescript-eslint/naming-convention -- process environment name
        const environment: Record<string, string | undefined> = { ...args.env, FLY_PROCESS_GROUP: group };
        const child = args.spawn(args.execPath, commands[group] ?? [], {
          env: environment as NodeJS.ProcessEnv,
          stdio: 'inherit',
        });
        children.set(group, child);
        child.once('exit', (code, signal) => {
          args.report(JSON.stringify({ event: 'workers.child_exit', group, code, signal, stopping: state.stopping }));
          if (!state.stopping) {
            state.stopping = true;
            state.failed = true;
            stopAll('SIGTERM');
          }
          resolve();
        });
        child.once('error', (error) => {
          args.report(JSON.stringify({ event: 'workers.child_error', group, error: error.name }));
          if (!state.stopping) {
            state.stopping = true;
            state.failed = true;
            stopAll('SIGTERM');
          }
          resolve();
        });
      }),
  );

  const forward = (signal: NodeJS.Signals) => (): void => {
    if (!state.stopping) {
      state.stopping = true;
      args.report(JSON.stringify({ event: 'workers.stopping', signal }));
    }
    stopAll(signal);
  };
  args.onSignal('SIGTERM', forward('SIGTERM'));
  args.onSignal('SIGINT', forward('SIGINT'));

  args.report(JSON.stringify({ event: 'workers.started', groups: args.groups }));
  await Promise.all(exits);
  return state.failed ? 1 : 0;
};
