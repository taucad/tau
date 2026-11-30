/*
 * MEASUREMENT ONLY (taucad/tau#3117), never landed: times every `expect.poll` of a run so the poll budgets can be
 * set from a measured p99. Each poll runs with a ceiling of at least 120 s, so the time it takes to be satisfied is
 * observed instead of cut off at its deadline, and prints one `[poll-measure]` line with its site, the timeout it
 * asked for, how long it took and its reads' latencies.
 */
import { expect } from 'vitest';

const ceiling = 120_000;
const original = expect.poll;

const frames = (stack: string | undefined): string[] =>
  (stack ?? '')
    .split('\n')
    .slice(1)
    .filter((line) => /\/src\//u.test(line) && !/poll-measure/u.test(line))
    .slice(0, 4)
    .map((line) =>
      line
        .trim()
        .replace(/^at /u, '')
        .replace(/https?:\/\/[^/]+\//u, '')
        .replace(/\?[^:)]*/u, ''),
    );

const quantile = (sorted: readonly number[], q: number): number =>
  sorted.length === 0 ? 0 : sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)]!;

type PollOptions = { timeout?: number; interval?: number; message?: string };

expect.poll = function measuredPoll(fn: (...args: never[]) => unknown, options: PollOptions = {}) {
  const site = frames(new Error('site').stack);
  const test = expect.getState().currentTestName ?? '';
  const requested = options.timeout ?? 1000;
  const reads: number[] = [];
  let inFlightAtDeadline = false;
  let started = 0;
  const timed = async (...args: never[]): Promise<unknown> => {
    const at = performance.now();
    started ||= at;
    try {
      return await fn(...args);
    } finally {
      const end = performance.now();
      reads.push(end - at);
      if (at - started < requested && end - started > requested) {
        inFlightAtDeadline = true;
      }
    }
  };
  const assertion = original.call(this, timed as never, { ...options, timeout: Math.max(requested, ceiling) });
  const record = (status: string, matcher: string): void => {
    const sorted = reads.toSorted((a, b) => a - b);
    console.info(
      `[poll-measure] ${JSON.stringify({
        test,
        site,
        fn: String(fn).replaceAll(/\s+/gu, ' ').slice(0, 140),
        matcher,
        requested,
        elapsed: Math.round(performance.now() - started),
        reads: reads.length,
        readP50: Math.round(quantile(sorted, 0.5)),
        readMax: Math.round(sorted.at(-1) ?? 0),
        inFlightAtDeadline,
        status,
      })}`,
    );
  };
  const wrap = (inner: object): object => {
    const outer: object = new Proxy(inner, {
      get(target, key) {
        const value: unknown = Reflect.get(target, key);
        if (value === target || value === inner) {
          return outer;
        }
        if (typeof value !== 'function' || key === 'assert') {
          return value;
        }
        return (...args: unknown[]) => {
          started = 0;
          const result: unknown = (value as (...a: unknown[]) => unknown).apply(target, args);
          if (result && typeof (result as Promise<unknown>).then === 'function') {
            return (result as Promise<unknown>).then(
              (output) => {
                record('pass', String(key));
                return output;
              },
              (error: unknown) => {
                record('fail', String(key));
                throw error;
              },
            );
          }
          return result === inner ? outer : result;
        };
      },
    });
    return outer;
  };
  return wrap(assertion as object) as ReturnType<typeof original>;
} as typeof expect.poll;
