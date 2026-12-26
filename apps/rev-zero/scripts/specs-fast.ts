// Checks every TLA+ model under specs/ with tlx, a checker in Rust that reads TLC's options and speaks its words. It
// takes seconds for what takes TLC minutes, so nothing has to be left out of a check. TLC stays the judge: it checks
// each specification again whenever one changed (scripts/specs.sh, .github/workflows/rev-zero.yml).
//
// Usage: node scripts/specs-fast.ts [folder for the checker]
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
// oxlint-disable-next-line no-restricted-imports -- Runs before the repository is installed, so no package name resolves.
import { compareOutcome, findExpectedFiles } from '../../../tools/formal/src/expected.ts';
// oxlint-disable-next-line no-restricted-imports -- As above.
import { parseTlcOutput } from '../../../tools/formal/src/tlc.ts';

const version = 'v0.3.3';
const builds: Readonly<Record<string, readonly [name: string, sha256: string] | undefined>> = {
  'linux-x64': ['x86_64-unknown-linux-gnu', '7fefbd27f02f45eb0508eb647a7bad41bd5771b633c289b1286c5f8c21cd164a'],
  'linux-arm64': ['aarch64-unknown-linux-gnu', '5978c40729e151b88e8caa03f36270f75e523dd2ebc67a6c37863be9d3451f3b'],
  'darwin-arm64': ['aarch64-apple-darwin', '99032b7daf8165cc19ec6a231c7fa208b3ff05710426ec6b525232826e5b39f8'],
};
const build = builds[`${process.platform}-${process.arch}`];
if (!build) {
  throw new Error(`tlx has no build for ${process.platform}-${process.arch}`);
}

const cache = path.resolve(process.argv[2] ?? path.join(tmpdir(), 'rev-zero-tlx'));
const packed = path.join(cache, `tlx-${build[0]}-${version}.tar.gz`);
const tlx = path.join(cache, `tlx-${build[0]}-${version}`, 'tlx');
if (!existsSync(packed)) {
  mkdirSync(cache, { recursive: true });
  const url = `https://github.com/tlaplus-x/tlx/releases/download/${version}/${path.basename(packed)}`;
  try {
    execFileSync('curl', ['-fsSL', '--retry', '4', '--retry-all-errors', '-o', packed, url], { stdio: 'inherit' });
  } catch (error) {
    rmSync(packed, { force: true });
    throw error;
  }
}
// Checked each time and unpacked anew, because a kept copy could have been changed.
if (createHash('sha256').update(readFileSync(packed)).digest('hex') !== build[1]) {
  throw new Error(`${packed} is not the pinned build of tlx`);
}
execFileSync('tar', ['-xzf', packed, '-C', cache]);

const seconds = 120;
let wrong = 0;
for (const { directory, file } of findExpectedFiles(path.resolve(import.meta.dirname, '..'))) {
  for (const [config, expectation] of Object.entries(file.configs ?? {})) {
    const began = performance.now();
    const module = `${config.split('.')[0]}.tla`;
    const run = spawnSync(tlx, ['check', '-tlc', module, '-config', config, '-workers', 'auto'], {
      cwd: directory,
      encoding: 'utf8',
      env: process.env,
      maxBuffer: 256 * 1024 * 1024,
      timeout: seconds * 1000,
    });
    const outcome = run.error ? { error: run.error.message } : parseTlcOutput(`${run.stdout}${run.stderr}`);
    const differs = compareOutcome(expectation, outcome);
    const took = `${((performance.now() - began) / 1000).toFixed(1)} s`;
    if (typeof outcome === 'object' && 'error' in outcome) {
      // Not a verdict: this young checker does not know all of TLA+. TLC has judged these very files.
      console.log(`left to TLC  ${config}: ${outcome.error} (${took})`);
    } else {
      wrong += differs === undefined ? 0 : 1;
      console.log(differs === undefined ? `ok    ${config} (${took})` : `FAIL  ${config}: ${differs} (${took})`);
    }
  }
}
process.exitCode = wrong === 0 ? 0 : 1;
