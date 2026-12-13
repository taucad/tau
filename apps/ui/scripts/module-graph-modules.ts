/**
 * The module records each bundle's module graph (`assets/tau-module-graph-<hash>.json`, written by `vite.config.ts`)
 * carries beside its chunks and assets: every module of the bundle with its static and dynamic imports, as indices into
 * the same list, and the emitted files its rendered code names. The chunk records say which chunk holds a module; these
 * say which module reaches which, through a dynamic import too, and which module loads which wasm, font or data file,
 * which a chunk cannot say when one chunk holds every kernel (the runtime worker's). The kernel asset index
 * (`kernel-asset-index.ts`, KA1) reads them.
 *
 * Imports nothing app-aliased, so `vite.config.ts` can load it.
 */

/** One module of a bundle, as the module graph records it. */
export type ModuleGraphModule = Readonly<{
  /** The module id, workspace-relative (`normalizeProvenancePath`). */
  id: string;
  /** Indices of the modules it imports statically. */
  imports: readonly number[];
  /** Indices of the modules it imports dynamically. */
  dynamicImports: readonly number[];
  /** Emitted files its rendered code names (`assets/<name>-<hash>.<ext>`), sorted. */
  assets: readonly string[];
}>;

/** What the bundler knows of one module (Rolldown's `ModuleInfo`, the two fields read here). */
type ModuleEdges = Readonly<{ importedIds: readonly string[]; dynamicallyImportedIds: readonly string[] }>;

/** The bundle facts {@link moduleGraphModules} reads, so it can be tested without a bundler. */
export type ModuleGraphInput = Readonly<{
  /** Every module id of the bundle (`this.getModuleIds()`). */
  moduleIds: readonly string[];
  /** A module's imports (`this.getModuleInfo(id)`), or `undefined` when the bundler has none. */
  moduleInfo: (moduleId: string) => ModuleEdges | undefined;
  /** Each rendered module's code (`chunk.modules[id].code`), before the chunk's asset placeholders are replaced. */
  renderedCode: ReadonlyMap<string, string>;
  /** The bundle's emitted asset file names. */
  assetFileNames: readonly string[];
  /** The file name of an emitted file's reference id (`this.getFileName`), or `undefined` when unknown. */
  resolveReference: (referenceId: string) => string | undefined;
  /** Turns a module id into the workspace-relative id the graph records. */
  normalize: (moduleId: string) => string;
}>;

/**
 * Asset placeholders a module's rendered code may still hold: `@taucad/runtime`'s package assets
 * (`__TAUCAD_RUNTIME_ASSET__<id>__`) and Vite's (`__VITE_ASSET__<id>__`), which `renderChunk` replaces in the chunk.
 * The id is matched greedily, as Vite's own pattern does: a reference id may itself hold `__`.
 */
const assetPlaceholder = /__(?:TAUCAD_RUNTIME|VITE)_ASSET__([\w$]+)__/gu;

/** A hashed file name as the bundler writes it, `<name>-<hash>.<ext>`, so a literal reference is found by lookup. */
const hashedFileName = /[\w.-]+-[\w-]{8}\.\w+/gu;

/**
 * The module records of one bundle ({@link ModuleGraphModule}), sorted by id so the graph is the same whatever order
 * the bundler lists its modules in.
 *
 * @param input - The bundle's modules, their imports and rendered code, and its emitted assets.
 * @returns One record per module.
 */
export const moduleGraphModules = (input: ModuleGraphInput): ModuleGraphModule[] => {
  const ids = [...new Set(input.moduleIds)].toSorted((left, right) => {
    const a = input.normalize(left);
    const b = input.normalize(right);
    return a < b ? -1 : a > b ? 1 : 0;
  });
  const indexOf = new Map(ids.map((id, index) => [id, index]));
  const byBaseName = new Map(
    input.assetFileNames.map((fileName) => [fileName.split('/').at(-1) ?? fileName, fileName]),
  );
  const assetNames = new Set(input.assetFileNames);
  const indices = (moduleIds: readonly string[]): number[] =>
    [
      ...new Set(moduleIds.map((id) => indexOf.get(id)).filter((index): index is number => index !== undefined)),
    ].toSorted((left, right) => left - right);
  return ids.map((id) => {
    const info = input.moduleInfo(id);
    const code = input.renderedCode.get(id) ?? '';
    const assets = new Set<string>();
    for (const [, referenceId] of code.matchAll(assetPlaceholder)) {
      const fileName = referenceId === undefined ? undefined : input.resolveReference(referenceId);
      if (fileName !== undefined && assetNames.has(fileName)) {
        assets.add(fileName);
      }
    }
    for (const [name] of code.matchAll(hashedFileName)) {
      const fileName = byBaseName.get(name);
      if (fileName !== undefined) {
        assets.add(fileName);
      }
    }
    return {
      id: input.normalize(id),
      imports: indices(info?.importedIds ?? []),
      dynamicImports: indices(info?.dynamicallyImportedIds ?? []),
      assets: [...assets].toSorted(),
    };
  });
};
