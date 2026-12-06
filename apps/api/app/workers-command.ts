import { spawn } from 'node:child_process';
import process from 'node:process';
import { parseWorkersArguments, superviseWorkers } from '#workers/supervise.js';

/**
 * `workers`: the entry of the API image's `workers` process group, which runs the
 * billing and maintenance workers on one Machine (`apps/api/fly.*.toml`).
 *
 * Usage: `node /app/dist/workers-command.js <group>... --environment <staging|production>`
 */
try {
  const { groups, environment } = parseWorkersArguments(process.argv.slice(2));
  process.exitCode = await superviseWorkers({
    groups,
    environment,
    spawn,
    execPath: process.execPath,
    env: process.env,
    onSignal: (signal, handler) => {
      process.on(signal, handler);
    },
    report: (line) => {
      console.log(line);
    },
  });
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Workers command failed');
  process.exitCode = 1;
}
