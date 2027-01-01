// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/*
 * The CI shards of `viewer:verify-browser` (the `browser` lane of `ci.yml` runs one job per `verify-browser:shard-<n>`
 * target): together they must run every file of `verify-browser` exactly once, whatever files the config later gains.
 */

const root = path.resolve(import.meta.dirname, '../../../..');

type Target = {
  readonly cache?: boolean;
  readonly parallelism?: boolean;
  readonly options?: { readonly command?: string; readonly cwd?: string; readonly env?: Record<string, string> };
};
const { targets } = JSON.parse(readFileSync(path.join(root, 'project.json'), 'utf8')) as {
  readonly targets: Readonly<Record<string, Target>>;
};
const shards = Object.keys(targets).filter((name) => name.startsWith('verify-browser:shard-'));

/** The files a target's `vitest run` command collects, as Vitest itself lists them. */
const collected = (name: string): string[] => {
  const [command, verb, ...parameters] = targets[name]?.options?.command?.split(' ') ?? [];
  expect([command, verb], name).toEqual(['vitest', 'run']);
  const vitest = path.resolve(root, '../../node_modules/vitest/vitest.mjs');
  const output = execFileSync(process.execPath, [vitest, 'list', '--filesOnly', '--json', ...parameters], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, ...targets[name]?.options?.env },
  });
  const files = JSON.parse(output.slice(output.indexOf('['))) as ReadonlyArray<{ readonly file: string }>;
  return files.map(({ file }) => path.relative(root, file).split(path.sep).join('/')).toSorted();
};

describe('viewer:verify-browser shards', () => {
  it('should declare the shards 1 to N, each set up as verify-browser is', () => {
    expect(shards).toEqual(['verify-browser:shard-1', 'verify-browser:shard-2', 'verify-browser:shard-3']);
    const whole = targets['verify-browser'];
    for (const name of shards) {
      expect(targets[name]?.cache, name).toBe(whole?.cache);
      expect(targets[name]?.parallelism, name).toBe(whole?.parallelism);
      expect(targets[name]?.options, name).toEqual({ ...whole?.options, command: targets[name]?.options?.command });
      expect(targets[name]?.options?.command, name).toContain(`${whole?.options?.command} `);
    }
  });

  it('should run every file of verify-browser in exactly one shard', () => {
    const all = collected('verify-browser');
    const dealt = shards.map((name) => collected(name));
    expect(all.length).toBeGreaterThan(shards.length);
    expect(dealt.every((files) => files.length > 0)).toBe(true);
    expect(dealt.flat().toSorted()).toEqual(all);
  }, 120_000);
});
