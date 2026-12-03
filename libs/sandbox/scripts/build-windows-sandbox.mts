#!/usr/bin/env node

/**
 * Purpose: Build the Windows shell sandbox (`libs/sandbox/windows-sandbox`): the launcher `tau-windows-sandbox.exe` and
 *   the component `tau-sandbox-component.exe`, and stage both with their NOTICE and manifest under
 *   `out/windows-sandbox/win32-x64`.
 * Why: Both ship beside the Windows desktop app (`resources/windows-sandbox/win32-x64`). The launcher runs as the person
 *   for the sandboxed shell, Terminal and native kernels; the component is what an elevated `setup` installs once per
 *   machine, and holds the runner the launcher starts (Windows sandbox target state charter D4). They are joined by
 *   the launcher protocol, never by bytes, so the manifest records the launcher's protocol (`launcherProtocol`, what
 *   the promotion gate C03 reads from a served build) and the component's version, protocol range and unsigned digest
 *   (D12). Both are built from pinned inputs (the toolchain in `rust-toolchain.toml`, the locked crates) with the C
 *   runtime linked statically, reproducibly (`/Brepro`, path remapping), and refused unless each is an x64 console
 *   executable that imports no Visual C++ runtime DLL and answers `version` and `status`. The Windows signing step
 *   (`apps/desktop/scripts/package-windows.mts`) signs both with the rest of the app's PE files.
 * Environment: Node 24+, Windows x64, rustup (it installs the pinned toolchain and the MSVC target on first run) and the
 *   MSVC build tools.
 * Usage: node --import @oxc-node/core/register libs/sandbox/scripts/build-windows-sandbox.mts [--reproduce]
 *   [--resources <dir>]
 *   `--reproduce` builds the crate a second time from clean and refuses unless both executables come out with the same
 *   digests (charter acceptance: two component builds of one commit have one digest).
 *   `--resources <dir>` also copies the staged files into `<dir>` (the desktop's
 *   `resources/windows-sandbox/win32-x64`).
 * Exit codes: 0 when both are staged; non-zero on another host, a missing toolchain, a build failure, an executable
 *   that is not a static-CRT x64 console executable or does not answer, or a rebuild with other digests.
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

import { z } from 'zod';

/* oxlint-disable no-restricted-imports -- Operational scripts are outside the library's # source alias. */
import {
  crateNotice,
  ensureToolchain,
  linkedCrates,
  payloadManifest,
  pinnedToolchain,
  rustLibraryCopyright,
  toolchainDocuments,
  toolchainLicence,
} from './rust-payload.mjs';
import { componentSourceDigest } from './windows-sandbox-component.mjs';
import { windowsExecutableProblem } from './windows-executable.mjs';
/* oxlint-enable no-restricted-imports -- End operational script import exception. */

const workspaceRoot = resolve(import.meta.dirname, '../../..');
const crateRoot = resolve(workspaceRoot, 'libs/sandbox/windows-sandbox');
/* Cargo's own build tree stays in the crate (its `target`, ignored): `sandbox:build:windows-sandbox`, the WIN-X64
 * conformance row and source execution of the services host all read the release build there. */
const cargoTarget = resolve(crateRoot, 'target');
const stageRoot = resolve(workspaceRoot, 'out/windows-sandbox/win32-x64');
const target = 'x86_64-pc-windows-msvc';
/* The launcher keeps the helper's file name until the installer and the app name it by its target name (charter W3). */
const launcherName = 'tau-windows-sandbox.exe';
const componentName = 'tau-sandbox-component.exe';
const stagedFiles = [launcherName, componentName, 'NOTICE', 'manifest.json'] as const;

const usage = 'Usage: build-windows-sandbox.mts [--reproduce] [--resources <dir>]';

const parseArguments = (): Readonly<{ resources: string | undefined; reproduce: boolean }> => {
  const arguments_ = process.argv.slice(2);
  const reproduce = arguments_[0] === '--reproduce';
  const rest = reproduce ? arguments_.slice(1) : arguments_;
  if (rest.length === 0) {
    return { resources: undefined, reproduce };
  }
  const [flag, value] = rest;
  if (rest.length !== 2 || flag !== '--resources') {
    throw new TypeError(usage);
  }
  return { resources: resolve(value), reproduce };
};

/**
 * The flags of a reproducible build (charter D12, spike S4): `/Brepro` drops the link timestamp, and the remapped
 * prefixes keep the checkout, cargo and rustup paths out of the image. Setting them replaces the `rustflags` of
 * `.cargo/config.toml`, so the static C runtime is asked for again here. Encoded with the unit separator, so a path with
 * a space stays one argument.
 */
const reproducibleRustFlags = (): string =>
  [
    '-C',
    'target-feature=+crt-static',
    '-C',
    'link-arg=/Brepro',
    `--remap-path-prefix=${crateRoot}=/tau-windows-sandbox`,
    `--remap-path-prefix=${process.env.CARGO_HOME ?? join(homedir(), '.cargo')}=/cargo`,
    `--remap-path-prefix=${process.env.RUSTUP_HOME ?? join(homedir(), '.rustup')}=/rustup`,
  ].join('\u001F');

/**
 * What the executable links from the toolchain itself: the Rust standard library (`std`, `core`, `alloc`, with the
 * notices the toolchain ships for it) and, statically, the Microsoft C runtime.
 */
const toolchainNotice = async (): Promise<string[]> => {
  const documents = toolchainDocuments(crateRoot);
  return [
    '',
    '===== Toolchain components linked into the executable =====',
    '',
    '- Rust standard library (std, core, alloc): Apache-2.0 OR MIT, with the exceptions listed below.',
    '- Microsoft C runtime (libcmt, libvcruntime, libucrt), linked statically from the MSVC build tools for',
    '  x86_64-pc-windows-msvc: distributable code under the Microsoft Software License Terms for those tools.',
    '',
    '===== Rust standard library: COPYRIGHT-library =====',
    '',
    await rustLibraryCopyright(documents),
    '',
    '===== MIT =====',
    '',
    await toolchainLicence(documents, 'MIT.txt'),
    '',
    '===== Apache-2.0 =====',
    '',
    await toolchainLicence(documents, 'Apache-2.0.txt'),
    '',
    '===== Unicode-3.0 =====',
    '',
    await toolchainLicence(documents, 'Unicode-3.0.txt'),
  ];
};

/** The crate's own version, from the locked metadata. */
const crateVersion = (): string => {
  const metadata = z
    .object({
      packages: z.array(z.object({ name: z.string(), version: z.string() })),
    })
    .parse(
      JSON.parse(
        execFileSync('cargo', ['metadata', '--format-version', '1', '--no-deps', '--locked'], {
          cwd: crateRoot,
          encoding: 'utf8',
          maxBuffer: 16 * 1024 * 1024,
        }),
      ),
    );
  const root = metadata.packages.find((entry) => entry.name === 'tau-windows-sandbox');
  if (root === undefined) {
    throw new Error(`${crateRoot} is not the tau-windows-sandbox crate.`);
  }
  return `tau-windows-sandbox ${root.version}`;
};

/**
 * Run a built executable's `status`, which never elevates and always answers JSON: proof that it starts on this
 * machine, its C runtime included.
 */
const statusAnswers = (executable: string): void => {
  const printed = execFileSync(executable, ['status'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 60_000,
  });
  const record: unknown = JSON.parse(printed);
  if (typeof record !== 'object' || record === null || typeof Reflect.get(record, 'installed') !== 'boolean') {
    throw new Error(`${executable} status did not answer an install record: ${printed.slice(0, 200)}`);
  }
};

const protocolNumber = z.number().int().nonnegative();
const launcherIdentity = z.strictObject({ launcherProtocol: protocolNumber });
const componentIdentity = z.strictObject({
  componentVersion: protocolNumber.positive(),
  protocol: protocolNumber.positive(),
  oldestSupportedLauncher: protocolNumber.positive(),
});

/** What a built executable's `version` says of itself. */
const versionOf = <T,>(executable: string, schema: z.ZodType<T>): T =>
  schema.parse(
    JSON.parse(execFileSync(executable, ['version'], { encoding: 'utf8', windowsHide: true, timeout: 60_000 })),
  );

const releaseDirectory = resolve(cargoTarget, target, 'release');

/** Build both executables (and the conformance row's stand-in native worker, never staged) reproducibly. */
const build = (): void => {
  execFileSync(
    'cargo',
    ['build', '--release', '--locked', '--target', target, '--bins', '--example', 'tau-worker-probe'],
    {
      cwd: crateRoot,
      stdio: 'inherit',
      env: {
        ...process.env,
        // eslint-disable-next-line @typescript-eslint/naming-convention -- environment variables keep their wire names.
        CARGO_TARGET_DIR: cargoTarget,
        // eslint-disable-next-line @typescript-eslint/naming-convention -- environment variables keep their wire names.
        CARGO_ENCODED_RUSTFLAGS: reproducibleRustFlags(),
      },
    },
  );
};

/** One built executable: its bytes, checked, and their digest. */
const checkedImage = async (
  name: string,
): Promise<Readonly<{ path: string; image: Uint8Array<ArrayBuffer>; sha256: string }>> => {
  const path = resolve(releaseDirectory, name);
  const image = new Uint8Array(await readFile(path));
  const problem = windowsExecutableProblem(image);
  if (problem !== undefined) {
    throw new Error(`${path} is ${problem}; it must be a static-CRT x64 console executable.`);
  }
  statusAnswers(path);
  return { path, image, sha256: createHash('sha256').update(image).digest('hex') };
};

const { resources, reproduce } = parseArguments();
if (process.platform !== 'win32' || process.arch !== 'x64') {
  throw new Error(
    `The Windows sandbox is built on win32-x64 for win32-x64; this host is ${process.platform}-${process.arch}. ` +
      `Elsewhere, check it with \`cargo check --target ${target}\` in ${crateRoot}.`,
  );
}
ensureToolchain(crateRoot, 'the Windows sandbox');
build();
const launcher = await checkedImage(launcherName);
const component = await checkedImage(componentName);
if (reproduce) {
  /* Only this crate is rebuilt; the dependencies' compiled crates are reused, as they would be from any cache. */
  execFileSync('cargo', ['clean', '--release', '--target', target, '-p', 'tau-windows-sandbox'], {
    cwd: crateRoot,
    stdio: 'inherit',
    // eslint-disable-next-line @typescript-eslint/naming-convention -- environment variables keep their wire names.
    env: { ...process.env, CARGO_TARGET_DIR: cargoTarget },
  });
  build();
  const rebuiltLauncher = await checkedImage(launcherName);
  const rebuiltComponent = await checkedImage(componentName);
  console.log(
    `Rebuilt from clean: ${launcherName} sha256:${rebuiltLauncher.sha256}, ${componentName} sha256:${rebuiltComponent.sha256}`,
  );
  if (rebuiltLauncher.sha256 !== launcher.sha256 || rebuiltComponent.sha256 !== component.sha256) {
    throw new Error(
      `Two builds of one commit differ: ${launcherName} ${launcher.sha256} then ${rebuiltLauncher.sha256}, ${componentName} ${component.sha256} then ${rebuiltComponent.sha256}.`,
    );
  }
}
const { launcherProtocol } = versionOf(launcher.path, launcherIdentity);
const componentVersions = versionOf(component.path, componentIdentity);
const sourceDigest = await componentSourceDigest(crateRoot);
console.log(
  `${launcherName} speaks launcher protocol ${String(launcherProtocol)}, sha256:${launcher.sha256}; ` +
    `${componentName} is component ${String(componentVersions.componentVersion)} (protocols ` +
    `${String(componentVersions.oldestSupportedLauncher)} to ${String(componentVersions.protocol)}), unsigned ` +
    `sha256:${component.sha256}, source ${sourceDigest}`,
);
const version = crateVersion();
const crates = linkedCrates(crateRoot, target);
await rm(stageRoot, { recursive: true, force: true });
await mkdir(stageRoot, { recursive: true });
await copyFile(launcher.path, join(stageRoot, launcherName));
await copyFile(component.path, join(stageRoot, componentName));
await writeFile(
  join(stageRoot, 'NOTICE'),
  await crateNotice(
    [
      `tau-windows-sandbox: the shell sandbox for Tau's Windows desktop app (libs/sandbox/windows-sandbox in taucad/tau),`,
      `the launcher ${launcherName} and the component ${componentName}, each built from the Rust crates below, each under`,
      `its own licence.`,
    ],
    crates,
    await toolchainNotice(),
  ),
);
await writeFile(
  join(stageRoot, 'manifest.json'),
  payloadManifest({
    version,
    target,
    rust: await pinnedToolchain(crateRoot),
    /* The top-level digest and size are the launcher's: `desktop:package-desktop` checks them. */
    sha256: launcher.sha256,
    bytes: launcher.image.byteLength,
    crates,
    extra: {
      /* C03: the protocol of this build's launcher, which the promotion gate reads from a served build. */
      launcherProtocol,
      component: {
        file: componentName,
        ...componentVersions,
        sha256: component.sha256,
        bytes: component.image.byteLength,
        sourceDigest,
      },
    },
  }),
);
console.log(`Staged ${version} at ${stageRoot}`);
if (resources !== undefined) {
  await rm(resources, { recursive: true, force: true });
  await mkdir(resources, { recursive: true });
  for (const name of stagedFiles) {
    // oxlint-disable-next-line no-await-in-loop -- four files.
    await copyFile(join(stageRoot, name), join(resources, name));
  }
  console.log(`Copied into ${resources}`);
}
