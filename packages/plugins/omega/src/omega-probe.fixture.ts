// A direct session on the probe worker, for the sandbox and lifecycle suites. GSL has no file, network or process
// access and cannot hang or crash on demand, so a hostile model cannot test containment the way a hostile C# or
// Python program does; the probe worker's `stress` method makes the worker itself try.
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { RuntimeLogger } from '@taucad/runtime/types';
import { z } from 'zod';

import { probeKernelOptions } from '#omega-native.fixture.js';
import { OmegaSession } from '#omega-session.js';

/** Lines the worker and the session logged, newest last. */
export type ProbeLog = string[];

const loggerInto = (lines: ProbeLog): RuntimeLogger => {
  const write = (message: string): void => {
    lines.push(message);
  };
  return { log: write, debug: write, trace: write, warn: write, error: write } as unknown as RuntimeLogger;
};

/** One `stress` outcome. */
export const outcomeSchema = z.object({ allowed: z.boolean(), error: z.string().optional() });

/** A probe session with its own workspace and artifact directories. */
export type Probe = {
  readonly session: OmegaSession;
  readonly workspacePath: string;
  readonly artifactPath: string;
  readonly log: ProbeLog;
  readonly stress: <Result>(
    params: Record<string, unknown>,
    schema: z.ZodType<Result>,
    options?: { readonly signal?: AbortSignal; readonly cooperative?: boolean },
  ) => Promise<Result>;
  readonly dispose: () => Promise<void>;
};

/**
 * Start a probe session.
 * @param options - The request timeout in milliseconds; zero waits.
 * @returns The session and its directories.
 */
export const createProbe = (options: { readonly requestTimeout?: number } = {}): Probe => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tau-omega-probe-')));
  const workspacePath = mkdtempSync(join(root, 'workspace-'));
  const artifactPath = mkdtempSync(join(root, 'artifacts-'));
  const log: ProbeLog = [];
  const session = new OmegaSession({
    ...probeKernelOptions,
    workspacePath,
    artifactPath,
    requestTimeout: options.requestTimeout ?? 30_000,
    maxArtifactBytes: 64 * 1024 * 1024,
    logger: loggerInto(log),
  });
  return {
    session,
    workspacePath,
    artifactPath,
    log,
    stress: async (params, schema, request = {}) =>
      session.request({
        method: 'stress',
        params,
        schema,
        signal: request.signal ?? new AbortController().signal,
        ...(request.cooperative === undefined ? {} : { cooperative: request.cooperative }),
      }),
    dispose: async () => {
      await session.cleanup();
      rmSync(root, { recursive: true, force: true });
    },
  };
};
