/**
 * Test harness of the tracer: a build of a project with the operation tier installed (the untraced run), then the
 * kernel-requested source transform through the esbuild VM and the trace replay against that tier. White-box: it
 * stands for the kernel's own sequence without a worker, so a test can reach the tier and the trace.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as replicad from 'replicad';
import { createEsbuildModuleVm } from '@taucad/esbuild/vm';
import type { VmFileSystem } from '@taucad/esbuild/vm';
import { initOcct, wrapOcForExceptions } from '@taucad/occt-core';
import { scalarRuntimeKernelModules } from '@taucad/scalar-core/tracer';
import { loadReplicadSingleWasm } from '#replicad-wasm-single-loader.js';
import { createOperationTier } from '#live-tier/operation-tier.js';
import type { OperationTier } from '#live-tier/operation-tier.js';
import { installOperationTier } from '#live-tier/live-tier.js';
import { createTraceSourceTransform } from '#tracer/source-transform.js';
import type { TraceSourceTransform } from '#tracer/source-transform.js';
import { executeTracedModule, traceReplicadBuild } from '#tracer/trace.js';
import type { ReplicadTrace } from '#tracer/trace.js';

/** The esbuild module VM the harness bundles with. */
export type ModuleVm = Awaited<ReturnType<typeof createEsbuildModuleVm>>;

export const library = { ...replicad };
const libraryGlobal = '__w31TraceReplicad';

/** Initialise OpenCascade once for the test file. */
export const initReplicad = async (): Promise<void> => {
  const raw = await initOcct(
    new URL(import.meta.resolve('replicad-opencascadejs/wasm')).href,
    await loadReplicadSingleWasm(),
  );
  replicad.setOC(wrapOcForExceptions(raw));
  scalarRuntimeKernelModules.add('replicad');
  (globalThis as Record<string, unknown>)[libraryGlobal] = replicad;
  // The kernel's default font, so text models build as they do in the kernel.
  if (Object.is(replicad.getFont('default'), undefined)) {
    const font = readFileSync(fileURLToPath(new URL('../fonts/Geist-Regular.ttf', import.meta.url)));
    await replicad.loadFont(font.buffer.slice(font.byteOffset, font.byteOffset + font.byteLength), 'default');
  }
};

class MemoryFileSystem implements VmFileSystem {
  public readonly files = new Map<string, string | Uint8Array<ArrayBuffer>>();
  public async exists(path: string): Promise<boolean> {
    return this.files.has(path);
  }
  public async readFile(path: string): Promise<Uint8Array<ArrayBuffer>>;
  public async readFile(path: string, encoding: 'utf8'): Promise<string>;
  public async readFile(path: string, encoding?: 'utf8'): Promise<string | Uint8Array<ArrayBuffer>> {
    const file = this.files.get(path);
    if (file === undefined) {
      throw new Error(`ENOENT: ${path}`);
    }
    if (encoding === 'utf8') {
      return typeof file === 'string' ? file : new TextDecoder().decode(file);
    }
    return typeof file === 'string' ? new TextEncoder().encode(file) : file;
  }
  public async writeFile(path: string, content: string): Promise<void> {
    this.files.set(path, content);
  }
  public async ensureDir(): Promise<void> {
    return undefined;
  }
}

const identifier = /^[$A-Z_a-z][\w$]*$/u;

/** A VM over in-memory files with `replicad` as a built-in module reading the test's library. */
export const createProjectVm = async (
  files: Readonly<Record<string, string | Uint8Array<ArrayBuffer>>>,
): Promise<ModuleVm> => {
  const filesystem = new MemoryFileSystem();
  for (const [path, text] of Object.entries(files)) {
    filesystem.files.set(path, text);
  }
  const vm = await createEsbuildModuleVm({
    filesystem,
    autoExportNames: ['main', 'defaultParams'],
  });
  const names = Object.keys(replicad).filter((name) => identifier.test(name) && name !== 'default');
  vm.registerModule('replicad', {
    version: '0.0.0-test',
    // As the kernel registers it: a script global for remote modules that expect `replicad`.
    globalName: 'replicad',
    registryExpression: `globalThis.${libraryGlobal}`,
    code: [`const m = globalThis.${libraryGlobal};`, ...names.map((name) => `export const ${name} = m.${name};`)].join(
      '\n',
    ),
  });
  return vm;
};

/** Every file of one Tau example under `project/`, and the shared files beside the examples at the root. */
export const exampleFiles = (name: string): Record<string, string | Uint8Array<ArrayBuffer>> => {
  const kernelRoot = fileURLToPath(new URL('../../../../../libs/tau-examples/src/kernels/replicad/', import.meta.url));
  const root = join(kernelRoot, name);
  const files: Record<string, string | Uint8Array<ArrayBuffer>> = {};
  const read = (path: string): string | Uint8Array<ArrayBuffer> =>
    /\.(?:[cm]?[jt]sx?|json|svg|txt|md)$/u.test(path) ? readFileSync(path, 'utf8') : new Uint8Array(readFileSync(path));
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory)) {
      const path = join(directory, entry);
      if (statSync(path).isDirectory()) {
        walk(path);
      } else if (!entry.includes('.geospec.') && !entry.endsWith('.webp')) {
        files[`project/${relative(root, path)}`] = read(path);
      }
    }
  };
  walk(root);
  for (const entry of readdirSync(kernelRoot)) {
    if (statSync(join(kernelRoot, entry)).isFile()) {
      files[entry] = read(join(kernelRoot, entry));
    }
  }
  return files;
};

/** The Replicad examples that have a `main.ts`. */
export const exampleNames = (): string[] => {
  const root = fileURLToPath(new URL('../../../../../libs/tau-examples/src/kernels/replicad/', import.meta.url));
  return readdirSync(root)
    .filter((name) => statSync(join(root, name)).isDirectory())
    .filter((name) => {
      try {
        return statSync(join(root, name, 'main.ts')).isFile();
      } catch {
        return false;
      }
    })
    .toSorted();
};

const callMain = async (module: unknown, parameters: Record<string, unknown>): Promise<unknown> => {
  const exports = module as Record<string, unknown>;
  const main = (exports['default'] ?? exports['main']) as ((...values: unknown[]) => unknown) | undefined;
  if (main === undefined) {
    return undefined;
  }
  return main.length >= 2 ? await main(replicad, parameters) : await main(parameters);
};

/** The default parameters a module exports. */
export const defaultParameters = (module: unknown): Record<string, unknown> => {
  const exports = module as Record<string, unknown>;
  const value = exports['defaultParams'];
  return value !== null && typeof value === 'object' ? structuredClone(value as Record<string, unknown>) : {};
};

/** A delivered build: what `main` returned and how long `main` took with the tier installed. */
export type Build = {
  readonly entry: string;
  readonly value: unknown;
  /** Milliseconds. */
  readonly time: number;
  readonly module: unknown;
  readonly parameters: Record<string, unknown>;
};

/** Run the untraced build: execute the plain bundle and `main` with `tier` installed. */
export const buildWithTier = async (
  vm: ModuleVm,
  tier: OperationTier,
  { entry, parameters }: { readonly entry: string; readonly parameters?: Record<string, unknown> },
): Promise<Build> => {
  const bundle = await vm.bundle(entry);
  if (!bundle.success) {
    throw new Error(`bundle failed: ${bundle.issues.map((issue: { message: string }) => issue.message).join('; ')}`);
  }
  const executed = await vm.execute(bundle.code);
  if (!executed.success) {
    throw new Error(`execute failed: ${executed.issues.map((issue: { message: string }) => issue.message).join('; ')}`);
  }
  const values = parameters ?? defaultParameters(executed.value);
  const endBuild = installOperationTier(library, tier);
  let outcome: 'delivered' | 'failed' = 'failed';
  const started = performance.now();
  try {
    const value = await callMain(executed.value, values);
    outcome = 'delivered';
    return {
      entry,
      value,
      time: performance.now() - started,
      module: executed.value,
      parameters: values,
    };
  } finally {
    endBuild(outcome);
  }
};

/** Run `main` with no cache installed (a kernel run at other parameters, for comparisons). */
export const buildPlain = async (
  vm: ModuleVm,
  entry: string,
  parameters: Record<string, unknown>,
): Promise<unknown> => {
  const bundle = await vm.bundle(entry);
  const executed = await vm.execute(bundle.code);
  if (!executed.success) {
    throw new Error('execute failed');
  }
  return callMain(executed.value, parameters);
};

/** The trace of the last build, as the kernel runs it: transform, execute under a refusing cache, replay. */
export const traceLastBuild = async (
  vm: ModuleVm,
  tier: OperationTier,
  { entry, parameters }: Pick<Build, 'entry' | 'parameters'>,
): Promise<
  ReplicadTrace & {
    readonly transform: TraceSourceTransform;
    readonly bundleTime: number;
  }
> => {
  const transform = createTraceSourceTransform();
  const started = performance.now();
  const bundle = await vm.bundle(entry, undefined, { transform });
  const bundleTime = performance.now() - started;
  if (!bundle.success) {
    throw new Error(
      `traced bundle failed: ${bundle.issues.map((issue: { message: string }) => issue.message).join('; ')}`,
    );
  }
  const executed = await executeTracedModule(library, async () => vm.execute(bundle.code));
  if ('refusal' in executed) {
    return {
      outcome: executed.refusal.reason,
      detail: executed.refusal.message,
      replayTime: 0,
      slots: [],
      structural: [],
      escapes: [],
      instances: 0,
      transform,
      bundleTime,
    };
  }
  if (!executed.value.success) {
    throw new Error(
      `traced execute failed: ${executed.value.issues.map((issue: { message: string }) => issue.message).join('; ')}`,
    );
  }
  const trace = await traceReplicadBuild({
    library,
    tier,
    module: executed.value.value,
    parameters,
    sites: transform.sites,
    gaps: transform.gaps,
    leaks: executed.leaks,
    firstArg: replicad,
  });
  return { ...trace, transform, bundleTime };
};

/** A fresh tier over the test library; `entryCap` bounds the entries it keeps. */
export const freshTier = (entryCap?: number): OperationTier =>
  createOperationTier(entryCap === undefined ? { library } : { library, entryCap });
