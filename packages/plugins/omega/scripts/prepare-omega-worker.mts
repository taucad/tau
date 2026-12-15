#!/usr/bin/env node

/**
 * Purpose: Build `tau-omega-worker` from the pinned Omega Core source for each closure target, pack each build with the
 *   licence texts of everything it links and its SBOM into a layer archive, record the archive's digest, stage a
 *   seed the native suites prepare from offline, and (--compose) rewrite `tau-plugin.json`, `tau-plugin.variants.json`
 *   and `tau-plugin.cdx.json` from the records.
 * Why: Tau ships no upstream Omega binary. Upstream's own compiler command needs cgo (Rust and C++); the compile-only
 *   worker is a Tau-owned `main` over Omega's public Go packages plus a one-file build overlay, so it cross-compiles
 *   to every target from one machine. The module is fetched through the Go module proxy and verified against
 *   `go/go.sum`, whose `h1:` hash `omega-source.pin.json` repeats; nothing is cloned and no upstream script runs.
 * Environment: Node 24+; Go exactly as `omega-source.pin.json` names it, from --go, `TAU_OMEGA_GO` or `PATH`
 *   (`GOTOOLCHAIN=local`, so Go never downloads another toolchain). Network: the Go module proxy and checksum
 *   database on a cold module cache. `--shape full` also needs cgo, a C++ compiler and --omega-src pointing at an
 *   Omega checkout whose `tool/build-wheel.sh --programs-only` has produced `target/static/release/*.a`.
 * Usage: node --import @oxc-node/core/register packages/plugins/omega/scripts/prepare-omega-worker.mts \
 *          [--targets linux-x64,darwin-arm64 | --host | --all] [--shape compile|full] [--probe] [--omega-src <dir>]
 *          [--out <dir>] [--go <path>] [--reproduce] [--compose [--check]]
 *   --probe builds the test-only worker (the `stress` method) for the sandbox suites; a probe layer is never composed.
 *   --reproduce builds each target twice from separate caches and fails when the executables differ.
 *   --compose rewrites the three manifests from the records under --out; with --check it compares instead.
 * Exit codes: 0 success; 1 a pin, build, reproduction or --check comparison failed; 2 usage.
 */
/* eslint-disable @typescript-eslint/naming-convention -- environment variables and Go's JSON keys keep their wire names. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

import {
  composeManifest,
  composeSbom,
  composeStagedVariants,
  omegaLayerRecordSchema,
  omegaLayerTargets,
} from '#omega-layer.js';
import type { OmegaLayerRecord, OmegaLayerTarget } from '#omega-layer.js';

const packageRoot = resolve(import.meta.dirname, '..');
const workspaceRoot = resolve(packageRoot, '../../..');

type Pin = {
  omega: { module: string; commit: string; version: string; sum: string; license: string };
  go: { version: string };
  overlay: Record<string, string>;
  full: { rust: string; submodules: Record<string, { commit: string; describe: string; license: string }> };
};
const pin = JSON.parse(readFileSync(join(packageRoot, 'omega-source.pin.json'), 'utf8')) as Pin;

const fail = (message: string, code = 1): never => {
  process.stderr.write(`prepare-omega-worker: ${message}\n`);
  process.exit(code);
};

// ---- arguments -----------------------------------------------------------------------------------------------------

const args = process.argv.slice(2);
const flag = (name: string): boolean => args.includes(name);
const option = (name: string): string | undefined => {
  const index = args.indexOf(name);
  return index === -1 ? undefined : (args[index + 1] ?? fail(`${name} needs a value`, 2));
};
const shapeOption = option('--shape') ?? 'compile';
if (shapeOption !== 'compile' && shapeOption !== 'full') {
  fail(`--shape must be compile or full, got ${shapeOption}`, 2);
}
const shape: 'compile' | 'full' = shapeOption;
const probe = flag('--probe');
const outRoot = resolve(workspaceRoot, option('--out') ?? 'out/omega-layer');
const hostTarget = `${process.platform}-${process.arch}` as OmegaLayerTarget;
const targets: OmegaLayerTarget[] = flag('--all')
  ? [...omegaLayerTargets]
  : flag('--host') || option('--targets') === undefined
    ? [hostTarget]
    : (option('--targets')!.split(',') as OmegaLayerTarget[]);
for (const target of targets) {
  if (!omegaLayerTargets.includes(target)) {
    fail(`unknown target ${target}; one of ${omegaLayerTargets.join(', ')}`, 2);
  }
}
if (shape === 'full' && (targets.length !== 1 || targets[0] !== hostTarget)) {
  fail(`--shape full links C++ and Rust for the host only (${hostTarget}); cross targets need a builder per target`, 2);
}

// ---- compose -------------------------------------------------------------------------------------------------------

const readRecords = (): OmegaLayerRecord[] =>
  omegaLayerTargets
    .map((target) => join(outRoot, target, 'tau-layer.json'))
    .filter((path) => existsSync(path))
    .map((path) => omegaLayerRecordSchema.parse(JSON.parse(readFileSync(path, 'utf8'))));

const compose = (): void => {
  const records = readRecords().filter((record) => !record.probe && record.shape === 'compile');
  if (records.length === 0) {
    fail(`no compile-shape layer records under ${outRoot}; build them first`);
  }
  const outputs: Array<[string, unknown]> = [
    ['tau-plugin.json', composeManifest(records)],
    ['tau-plugin.variants.json', composeStagedVariants(records)],
    ['tau-plugin.cdx.json', composeSbom(records)],
  ];
  let stale = false;
  for (const [name, value] of outputs) {
    const text = `${JSON.stringify(value, undefined, 2)}\n`;
    const path = join(packageRoot, name);
    if (flag('--check')) {
      // The committed files are formatted by the workspace formatter, so a pin is compared as JSON, not as text.
      if (!existsSync(path) || JSON.stringify(JSON.parse(readFileSync(path, 'utf8'))) !== JSON.stringify(value)) {
        process.stderr.write(`prepare-omega-worker: ${name} differs from the layer records\n`);
        stale = true;
      }
    } else {
      writeFileSync(path, text);
      process.stdout.write(`wrote ${name}\n`);
    }
  }
  process.exit(stale ? 1 : 0);
};
if (flag('--compose')) {
  compose();
}

// ---- toolchain and pins --------------------------------------------------------------------------------------------

const go = option('--go') ?? process.env.TAU_OMEGA_GO ?? 'go';
const scratch = mkdtempSync(join(tmpdir(), 'tau-omega-build-'));
process.on('exit', () => {
  rmSync(scratch, { recursive: true, force: true });
});
const cacheRoot = resolve(workspaceRoot, 'out/cache/omega-go');
const goEnvironment = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  // The proxy settings of a build host; Go reads its own trust store unless SSL_CERT_FILE names one.
  ...(process.env.HTTPS_PROXY ? { HTTPS_PROXY: process.env.HTTPS_PROXY } : {}),
  ...(process.env.SSL_CERT_FILE ? { SSL_CERT_FILE: process.env.SSL_CERT_FILE } : {}),
  GOTOOLCHAIN: 'local',
  GOFLAGS: '-mod=readonly',
  GOTELEMETRY: 'off',
  GOPROXY: 'https://proxy.golang.org,direct',
  GOSUMDB: 'sum.golang.org',
  GOMODCACHE: join(cacheRoot, 'mod'),
  GOCACHE: join(cacheRoot, 'build'),
  GOPATH: join(cacheRoot, 'gopath'),
  ...extra,
});
const run = (argv: string[], cwd: string, env: NodeJS.ProcessEnv): string =>
  execFileSync(go, argv, {
    cwd,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
    maxBuffer: 64 * 1024 * 1024,
  });

const goVersion = run(['env', 'GOVERSION'], packageRoot, goEnvironment()).trim();
if (goVersion !== pin.go.version) {
  fail(`Go is ${goVersion}, the pin is ${pin.go.version}; pass --go or set TAU_OMEGA_GO`);
}
const goModule = readFileSync(join(packageRoot, 'go/go.mod'), 'utf8');
const goSum = readFileSync(join(packageRoot, 'go/go.sum'), 'utf8');
if (!goModule.includes(`${pin.omega.module} ${pin.omega.version}`)) {
  fail(`go/go.mod does not require ${pin.omega.module} ${pin.omega.version}`);
}
if (!goSum.includes(`${pin.omega.module} ${pin.omega.version} ${pin.omega.sum}`)) {
  fail(`go/go.sum does not carry ${pin.omega.sum} for ${pin.omega.module} ${pin.omega.version}`);
}
if (!pin.omega.version.endsWith(pin.omega.commit.slice(0, 12))) {
  fail(`the pinned module version ${pin.omega.version} does not name commit ${pin.omega.commit}`);
}

// ---- source tree ---------------------------------------------------------------------------------------------------

const buildRoot = join(scratch, 'worker');
cpSync(join(packageRoot, 'go'), buildRoot, { recursive: true });
const omegaSource = option('--omega-src');
const buildFlags: string[] = [];
let goFlagsMode = '-mod=vendor';
if (shape === 'compile') {
  // `go build -overlay` refuses a replacement beneath GOMODCACHE, so the verified module is vendored into the scratch
  // tree first and the overlay names the vendored file. `go mod vendor` checks every module against go.sum.
  run(['mod', 'vendor'], buildRoot, goEnvironment());
  const replace: Record<string, string> = {};
  for (const [upstream, replacement] of Object.entries(pin.overlay)) {
    const target = join(buildRoot, 'vendor', ...pin.omega.module.split('/'), ...upstream.split('/'));
    if (!existsSync(target)) {
      fail(`the overlay names ${upstream}, which the pinned Omega Core no longer has; drop the overlay or re-pin`);
    }
    replace[target] = join(packageRoot, ...replacement.split('/'));
  }
  writeFileSync(join(buildRoot, 'overlay.json'), JSON.stringify({ Replace: replace }));
  buildFlags.push('-overlay', join(buildRoot, 'overlay.json'));
} else {
  if (omegaSource === undefined || !existsSync(join(omegaSource, 'target/static/release/librender.a'))) {
    fail('--shape full needs --omega-src <checkout> with target/static/release/librender.a and libmanifold_glue.a');
  }
  // Omega's cgo directives name ${SRCDIR}/../../target/static/release, so the module must be the checkout itself.
  const head = execFileSync('git', ['-C', omegaSource!, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  if (head !== pin.omega.commit) {
    fail(`${omegaSource} is at ${head}, the pin is ${pin.omega.commit}`);
  }
  // Upstream's build scripts regenerate tracked files (stdlib/*/package.pb) when file times say so.
  const modified = execFileSync('git', ['-C', omegaSource!, 'status', '--porcelain', '--untracked-files=no'], {
    encoding: 'utf8',
  }).trim();
  if (modified !== '') {
    fail(`${omegaSource} has modified tracked files, so it is not the pinned source:\n${modified}`);
  }
  run(['mod', 'edit', `-replace=${pin.omega.module}=${resolve(omegaSource!)}`], buildRoot, goEnvironment());
  goFlagsMode = '-mod=mod';
}

/** What the executable links, by module, with the licence files a distribution must carry. */
const licences: Partial<Record<string, { license: string; files: string[] }>> = {
  [pin.omega.module]: { license: 'MIT', files: ['LICENSE', 'THIRD_PARTY_NOTICES.md', 'stdlib/NOTICES.md'] },
  'github.com/alecthomas/participle/v2': { license: 'MIT', files: ['COPYING'] },
  'google.golang.org/protobuf': { license: 'BSD-3-Clause', files: ['LICENSE', 'PATENTS'] },
  'gopkg.in/yaml.v3': { license: 'MIT AND Apache-2.0', files: ['LICENSE', 'NOTICE'] },
};

type LinkedModule = { path: string; version: string; dir: string };
const linkedModules = (tags: string, env: NodeJS.ProcessEnv): LinkedModule[] => {
  const lines = run(
    [
      'list',
      '-deps',
      ...(tags ? ['-tags', tags] : []),
      '-f',
      '{{with .Module}}{{.Path}}\t{{.Version}}\t{{.Dir}}{{end}}',
      './cmd/tau-omega-worker',
    ],
    buildRoot,
    { ...env, GOFLAGS: '-mod=mod' },
  );
  const seen = new Map<string, LinkedModule>();
  for (const line of lines.split('\n')) {
    const [path = '', version = '', directory = ''] = line.split('\t');
    if (path !== '' && directory !== '' && path !== 'tau.new/omega-worker') {
      seen.set(path, { path, version, dir: directory });
    }
  }
  return [...seen.values()].sort((a, b) => a.path.localeCompare(b.path));
};

// ---- deterministic tar.gz ------------------------------------------------------------------------------------------

type Bytes = Uint8Array<ArrayBuffer>;
type Entry = { path: string; bytes: Bytes; mode: number };
const tarHeader = (path: string, size: number, mode: number): Bytes => {
  const header = Buffer.alloc(512);
  if (Buffer.byteLength(path) > 100) {
    fail(`archive path ${path} exceeds the 100 bytes a ustar name holds`);
  }
  header.write(path, 0);
  header.write(`${mode.toString(8).padStart(7, '0')}\0`, 100);
  header.write('0000000\0', 108);
  header.write('0000000\0', 116);
  header.write(`${size.toString(8).padStart(11, '0')}\0`, 124);
  header.write('00000000000\0', 136); // Mtime 0: the archive's bytes depend on its contents alone
  header.write('        ', 148);
  header.write('0', 156);
  header.write('ustar\u000000', 257);
  let sum = 0;
  for (const byte of header) {
    sum += byte;
  }
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
  return header;
};
const tarGz = (entries: Entry[]): Bytes => {
  const blocks: Bytes[] = [];
  for (const entry of [...entries].sort((a, b) => (a.path < b.path ? -1 : 1))) {
    blocks.push(tarHeader(entry.path, entry.bytes.length, entry.mode), entry.bytes);
    const padding = (512 - (entry.bytes.length % 512)) % 512;
    if (padding > 0) {
      blocks.push(Buffer.alloc(padding));
    }
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks), { level: 9 });
};
const sha256 = (bytes: Bytes): string => createHash('sha256').update(bytes).digest('hex');

// ---- build ---------------------------------------------------------------------------------------------------------

const goTarget = (target: OmegaLayerTarget): { GOOS: string; GOARCH: string } => {
  const [os, arch] = target.split('-') as [string, string];
  return { GOOS: os === 'win32' ? 'windows' : os, GOARCH: arch === 'x64' ? 'amd64' : arch };
};
const tags = [
  ...(shape === 'full' ? ['omega_full', 'omega_static', 'netgo'] : []),
  ...(probe ? ['omega_probe'] : []),
].join(' ');
// -trimpath and an empty build id leave no build-machine path or cache key in the executable; -s -w drop the symbol
// table and DWARF; -buildvcs=false keeps Tau's own git state out of it.
const ldflags = `-s -w -buildid= -X main.pinnedSum=${pin.omega.sum} -X main.pinnedCommit=${pin.omega.commit}`;
const buildOnce = (target: OmegaLayerTarget, output: string, env: NodeJS.ProcessEnv): string[] => {
  const argv = [
    'build',
    ...buildFlags,
    ...(tags ? ['-tags', tags] : []),
    '-trimpath',
    '-buildvcs=false',
    '-ldflags',
    ldflags,
    '-o',
    output,
    './cmd/tau-omega-worker',
  ];
  run(argv, buildRoot, {
    ...env,
    GOFLAGS: goFlagsMode,
    ...goTarget(target),
    CGO_ENABLED: shape === 'full' ? '1' : '0',
  });
  return argv;
};

mkdirSync(join(outRoot, 'seed/blobs/sha256'), { recursive: true });
for (const target of targets) {
  const started = Date.now();
  const executableName = target.startsWith('win32') ? 'omega.exe' : 'omega';
  const built = join(scratch, `${target}-${executableName}`);
  const flags = buildOnce(target, built, goEnvironment());
  const executable = readFileSync(built);
  if (flag('--reproduce')) {
    const second = join(scratch, `${target}-second-${executableName}`);
    buildOnce(target, second, goEnvironment({ GOCACHE: mkdtempSync(join(tmpdir(), 'tau-omega-gocache-')) }));
    if (sha256(readFileSync(second)) !== sha256(executable)) {
      fail(
        `${target}: two builds from separate caches differ (${sha256(executable)} and ${sha256(readFileSync(second))})`,
      );
    }
    process.stdout.write(`${target}: reproduced ${sha256(executable)} from a cold cache\n`);
  }

  // Licence texts of everything linked, collected from the verified module sources and GOROOT, never from a list.
  const env = { ...goEnvironment(), ...goTarget(target), CGO_ENABLED: shape === 'full' ? '1' : '0' };
  const goRoot = run(['env', 'GOROOT'], buildRoot, env).trim();
  const entries: Entry[] = [{ path: `omega/${executableName}`, bytes: executable, mode: 0o755 }];
  const components: OmegaLayerRecord['components'] = [
    {
      name: 'Go standard library and runtime',
      version: goVersion,
      license: 'BSD-3-Clause',
      purl: `pkg:golang/std@${goVersion}`,
      files: ['licenses/go/LICENSE', 'licenses/go/PATENTS'],
    },
  ];
  for (const name of ['LICENSE', 'PATENTS']) {
    entries.push({ path: `omega/licenses/go/${name}`, bytes: readFileSync(join(goRoot, name)), mode: 0o644 });
  }
  for (const linked of linkedModules(tags, env)) {
    const known = licences[linked.path];
    if (known === undefined) {
      fail(
        `${linked.path} is linked and has no licence entry in this script: a layer never ships terms it does not carry`,
      );
    }
    const directory = linked.path.replaceAll('/', '_');
    const files: string[] = [];
    for (const file of known.files) {
      const source = join(linked.dir, ...file.split('/'));
      if (!existsSync(source)) {
        fail(`${linked.path} ${linked.version} has no ${file}`);
      }
      const packed = `licenses/${directory}/${file.replaceAll('/', '_')}`;
      entries.push({ path: `omega/${packed}`, bytes: readFileSync(source), mode: 0o644 });
      files.push(packed);
    }
    const version = linked.path === pin.omega.module ? pin.omega.version : linked.version;
    components.push({
      name: linked.path,
      version,
      license: known.license,
      purl: `pkg:golang/${linked.path}@${version}`,
      files,
    });
  }
  if (shape === 'full') {
    // The Rust crates and C++ libraries librender.a and libmanifold_glue.a bundle: Omega's own collector writes their
    // texts. It omits Manifold (Apache-2.0), which the glue links; this script adds it.
    const collected = join(scratch, 'THIRD_PARTY_LICENSES.txt');
    execFileSync('python3', ['-I', join(omegaSource!, 'tool/third_party_licenses.py'), collected], {
      stdio: 'inherit',
    });
    entries.push(
      { path: 'omega/licenses/omega-native/THIRD_PARTY_LICENSES.txt', bytes: readFileSync(collected), mode: 0o644 },
      {
        path: 'omega/licenses/manifold/LICENSE',
        bytes: readFileSync(join(omegaSource!, 'third_party/cpp/manifold/LICENSE')),
        mode: 0o644,
      },
    );
    // One SBOM component per Rust crate (from the collector's own listing) and per C++ library (from the pinned
    // submodules, Manifold included).
    const nativeFiles = ['licenses/omega-native/THIRD_PARTY_LICENSES.txt'];
    const listing = readFileSync(collected, 'utf8');
    const crates = listing.slice(listing.indexOf('== Rust crates =='), listing.indexOf('== C and C++ libraries'));
    for (const match of crates.matchAll(/^(?<name>\S+) (?<version>\S+) {2}\((?<license>[^\n]*?)\) {2}texts/gmu)) {
      const { name = '', version = '', license = '' } = match.groups ?? {};
      components.push({
        name,
        version,
        license: license.split(';')[0]?.replaceAll('/', ' OR ').trim() || 'see texts',
        purl: `pkg:cargo/${name}@${version}`,
        files: nativeFiles,
      });
    }
    components.push({
      name: 'Rust standard library',
      version: pin.full.rust,
      license: 'MIT OR Apache-2.0',
      purl: `pkg:generic/rust-std@${pin.full.rust}`,
      files: nativeFiles,
    });
    for (const [path, submodule] of Object.entries(pin.full.submodules)) {
      const name = path.slice(path.lastIndexOf('/') + 1);
      components.push({
        name,
        version: submodule.describe,
        license: submodule.license,
        purl: `pkg:generic/${name}@${submodule.commit}`,
        files: name === 'manifold' ? ['licenses/manifold/LICENSE'] : nativeFiles,
      });
    }
  }
  const asset = `tau-omega-${shape}${probe ? '-probe' : ''}-${target}.tar.gz`;
  const recordBase = {
    schemaVersion: 1,
    package: '@taucad/omega',
    target,
    shape,
    probe,
    asset,
    executable: { path: `bin/${executableName}`, sha256: sha256(executable), byteLength: executable.length },
    omega: { module: pin.omega.module, version: pin.omega.version, commit: pin.omega.commit, sum: pin.omega.sum },
    go: goVersion,
    flags: flags.map((value) => value.replaceAll(scratch, '<scratch>')),
    components,
  };
  // The layer's own inventory, inside the layer: what this one executable links.
  entries.push({
    path: 'omega/tau-omega-sbom.cdx.json',
    bytes: Buffer.from(
      `${JSON.stringify(
        {
          bomFormat: 'CycloneDX',
          specVersion: '1.6',
          version: 1,
          metadata: {
            component: {
              type: 'application',
              name: 'tau-omega-worker',
              version: pin.omega.version,
              hashes: [{ alg: 'SHA-256', content: sha256(executable) }],
            },
          },
          components: components.map((component) => ({
            type: 'library',
            name: component.name,
            version: component.version,
            purl: component.purl,
            licenses: [{ expression: component.license }],
          })),
        },
        undefined,
        2,
      )}\n`,
    ),
    mode: 0o644,
  });
  const archive = tarGz(entries);
  const record: OmegaLayerRecord = omegaLayerRecordSchema.parse({
    ...recordBase,
    sha256: sha256(archive),
    byteLength: archive.length,
    unpackedByteLength: entries.reduce((total, entry) => total + entry.bytes.length, 0),
  });
  const directory = join(outRoot, probe ? `${target}-probe` : shape === 'full' ? `${target}-full` : target);
  rmSync(directory, { recursive: true, force: true });
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, asset), archive);
  writeFileSync(join(directory, 'tau-layer.json'), `${JSON.stringify(record, undefined, 2)}\n`);
  writeFileSync(join(outRoot, 'seed/blobs/sha256', record.sha256), archive);
  process.stdout.write(
    `${target} ${shape}${probe ? ' probe' : ''}: executable ${String(executable.length)} B ${record.executable.sha256}, archive ${String(archive.length)} B ${record.sha256}, ${String(Date.now() - started)} ms\n`,
  );
}
// A sha256 pin needs no index; the file marks the directory as a seed.
if (!existsSync(join(outRoot, 'seed/tau-seed.json'))) {
  writeFileSync(join(outRoot, 'seed/tau-seed.json'), '{}\n');
}
