import type { KernelFileSystem, KernelIssue, KernelModels } from '@taucad/runtime/types';

import { builtinLayer, builtinPicture } from '#materials.js';
import { flattenParameters } from '#part-parameters.js';
import type { PartParameters } from '#part-parameters.js';
import { partLayer, sourceAttribute } from '#part-layer.js';
import { Stage } from '#stage.js';
import { readUsda } from '#usda-reader.js';
import { isKind } from '#usda-layer.js';
import type { Layer, PrimSpec } from '#usda-layer.js';

/** The endings of the layers that this kernel reads itself. */
const layerEnding = /\.usda?$/i;
const otherUsd = /\.usd[cz]$/i;
const pictureEnding = /\.(?:png|jpe?g|webp)$/i;

/** What a file that an assembly names is. */
type Named = 'layer' | 'model' | 'picture' | 'missing';

/** A model file of the project, described by its own kernel; one that could not be has no parameters. */
export type DescribedModel = Readonly<{ parameters?: PartParameters; issues: readonly KernelIssue[] }>;

/**
 * The rooted path that an asset path means.
 *
 * @param asset - As written between the `@`.
 * @param anchor - Rooted path of the file that it is written in.
 * @returns The path, or `undefined` when it leaves the project or is an address.
 */
export const resolveAsset = (asset: string, anchor: string): string | undefined => {
  if (asset === '' || /^[A-Za-z][\w+.-]+:/.test(asset)) {
    return undefined;
  }
  const from = asset.startsWith('/') ? [] : anchor.split('/').slice(0, -1);
  const found: string[] = [];
  for (const part of [...from, ...asset.split('/')]) {
    if (part === '..') {
      if (found.pop() === undefined) {
        return undefined;
      }
    } else if (part !== '' && part !== '.') {
      found.push(part);
    }
  }
  return found.join('/');
};

/** Every asset that a layer names, in all of its variants too, so that a choice needs no file that is not there yet. */
const assetsOf = (layer: Layer): string[] => {
  const found = [...layer.subLayers];
  const visit = (spec: PrimSpec): void => {
    for (const items of [...spec.lists.values()].flatMap((edits) => Object.values(edits))) {
      found.push(...items.flatMap((item) => (isKind(item, 'arc') ? [item.asset] : [])));
    }
    for (const [name, property] of spec.properties) {
      if (
        property.kind === 'attribute' &&
        isKind(property.value, 'asset') &&
        (name === sourceAttribute || name === 'inputs:file')
      ) {
        found.push(property.value.path);
      }
    }
    for (const child of [
      ...spec.children.values(),
      ...[...spec.variantSets.values()].flatMap((set) => [...set.values()]),
    ]) {
      visit(child);
    }
  };
  visit(layer.root);
  return found.filter((asset) => asset !== '');
};

const isMissing = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && 'code' in error && ['ENOENT', 'ENOTDIR'].includes(String(error.code));

/**
 * What to do when a kernel throws on one part: go on without it, unless the whole request was called off.
 *
 * @param error - What it threw.
 * @returns Nothing.
 */
export const partFailed = (error: unknown): undefined => {
  if (error instanceof Error && error.name === 'AbortError') {
    throw error;
  }
  return undefined;
};

/** The files of one assembly: its layers, the pictures and models that they name, and what is not there. */
export class ProjectFiles {
  /** Rooted paths of the layers and pictures that were found. */
  public readonly found = new Set<string>();
  /** Rooted paths of the files that are named and not there. A built-in one is here too, because a file would replace it. */
  public readonly absent = new Set<string>();
  /** Rooted paths of the models that the layers name. */
  public readonly models = new Set<string>();

  readonly #entry: Layer;
  readonly #kernels: KernelModels;
  private readonly layers = new Map<string, Layer>();
  private readonly pictures = new Map<string, () => Promise<Uint8Array<ArrayBuffer>>>();
  private readonly described = new Map<string, DescribedModel>();
  private readonly reasons = new Map<string, string>();

  private constructor(entry: Layer, kernels: KernelModels) {
    this.#entry = entry;
    this.#kernels = kernels;
  }

  /**
   * Read an assembly and every layer that it reaches.
   *
   * @param entryPath - Rooted path of the assembly.
   * @param services - The project's files, and the kernels that read its models.
   * @returns The files.
   * @throws UsdaSyntaxError when the assembly itself cannot be read. Another layer that cannot be is only left out.
   */
  public static async load(
    entryPath: string,
    services: Readonly<{ filesystem: KernelFileSystem; models: KernelModels }>,
  ): Promise<ProjectFiles> {
    const { filesystem, models } = services;
    const entry = readUsda(await readLayerText(filesystem, entryPath), entryPath);
    const files = new ProjectFiles(entry, models);
    files.layers.set(entryPath, entry);
    files.found.add(entryPath);
    const queue = [entry];
    for (let layer = queue.shift(); layer; layer = queue.shift()) {
      const { identifier } = layer;
      const paths = new Set(assetsOf(layer).flatMap((asset) => resolveAsset(asset, identifier) ?? []));
      // oxlint-disable-next-line no-await-in-loop -- each layer names the ones after it
      const added = await Promise.all([...paths].map(async (path) => files.add(path, filesystem)));
      queue.push(...added.flatMap((one) => (one ? [one] : [])));
    }
    return files;
  }

  /** What the kernel of a model says of it, once the stage has used it. */
  public model(path: string): DescribedModel | undefined {
    return this.described.get(path);
  }

  /** The bytes of a picture. */
  public async picture(path: string): Promise<Uint8Array<ArrayBuffer> | undefined> {
    return this.pictures.get(path)?.();
  }

  /** What a path is. */
  public kindOf(path: string): Named {
    if (this.layers.has(path)) {
      return 'layer';
    }
    if (this.models.has(path)) {
      return 'model';
    }
    return this.pictures.has(path) ? 'picture' : 'missing';
  }

  /** What is wrong with a file that cannot be used. */
  public reasonFor(path: string): string {
    return this.reasons.get(path) ?? `“${path}” is not there`;
  }

  /**
   * Compose the stage. A model has to be described before a prim can stand for it, and which models there are depends on
   * the variants that are chosen, so the stage is composed again until it asks for nothing new.
   *
   * @param prepare - Sets what is chosen, on a new stage each time.
   * @returns The stage, with every model that it uses described.
   */
  public async compose(prepare: (stage: Stage) => void = () => undefined): Promise<Stage> {
    for (;;) {
      const wanted = new Set<string>();
      const stage = new Stage(this.#entry, (asset, anchor) => this.layerFor(asset, anchor, wanted));
      prepare(stage);
      for (const path of stage.prims()) {
        const source = this.sourceOf(stage, path);
        if (source !== undefined && this.models.has(source) && !this.described.has(source)) {
          wanted.add(source);
        }
      }
      if (wanted.size === 0) {
        return stage;
      }
      for (const path of wanted) {
        // oxlint-disable-next-line no-await-in-loop -- model calls run one after another in the caller's operation
        const description = await this.#kernels.describe({ entryPath: path }).catch(partFailed);
        // A part that cannot say what its parameters are says why when it is built.
        this.described.set(path, description ? readDescription(description) : { issues: [] });
      }
    }
  }

  /** The model that a prim stands for. */
  public sourceOf(stage: Stage, path: string): string | undefined {
    const asset = stage.asset(path, sourceAttribute);
    return asset === undefined ? undefined : resolveAsset(asset.path, asset.anchor);
  }

  private layerFor(asset: string, anchor: string, wanted: Set<string>): Layer | Readonly<{ missing: string }> {
    const path = resolveAsset(asset, anchor);
    if (path === undefined) {
      return { missing: `“${asset}” is not a file of this project` };
    }
    const layer = this.layers.get(path);
    if (layer) {
      return layer;
    }
    if (!this.models.has(path)) {
      return { missing: this.reasonFor(path) };
    }
    const model = this.described.get(path);
    if (!model) {
      wanted.add(path);
    }
    return partLayer(path, model?.parameters);
  }

  /** Take in one file. Returns it when it is a layer, which can name others. */
  private async add(path: string, filesystem: KernelFileSystem): Promise<Layer | undefined> {
    if (this.kindOf(path) !== 'missing' || this.absent.has(path)) {
      return undefined;
    }
    const isLayer = layerEnding.test(path);
    const isPicture = pictureEnding.test(path);
    if (otherUsd.test(path)) {
      this.reasons.set(path, `“${path}” is binary USD, which cannot be read here yet. Save it as .usda`);
      this.found.add(path);
      return undefined;
    }
    if (!isLayer && !isPicture && !this.#kernels.reads(path)) {
      this.reasons.set(path, `Nothing here can open “${path}”`);
      this.absent.add(path);
      return undefined;
    }
    try {
      if (isLayer) {
        const layer = readUsda(await readLayerText(filesystem, path), path);
        this.layers.set(path, layer);
        this.found.add(path);
        return layer;
      }
      if (isPicture) {
        await filesystem.stat(path);
        this.pictures.set(path, async () => filesystem.readFile(path));
        this.found.add(path);
        return undefined;
      }
      await filesystem.stat(path);
      this.models.add(path);
      return undefined;
    } catch (error) {
      if (!isMissing(error)) {
        this.found.add(path);
        this.reasons.set(path, `“${path}” cannot be read: ${error instanceof Error ? error.message : String(error)}`);
        return undefined;
      }
      this.absent.add(path);
      const picture = isPicture ? builtinPicture(path) : undefined;
      if (picture) {
        this.pictures.set(path, picture);
      }
      const layer = isLayer ? builtinLayer(path) : undefined;
      if (layer) {
        this.layers.set(path, layer);
      }
      return layer;
    }
  }
}

const readLayerText = async (filesystem: KernelFileSystem, path: string): Promise<string> => {
  const bytes = await filesystem.readFile(path);
  if (new TextDecoder().decode(bytes.subarray(0, 8)) === 'PXR-USDC') {
    throw new Error('it is binary USD, which cannot be read here yet. Save it as .usda');
  }
  return new TextDecoder().decode(bytes);
};

const readDescription = (result: Awaited<ReturnType<KernelModels['describe']>>): DescribedModel => {
  if (!result.success || result.data.legacyProjection.status !== 'usable') {
    return { issues: result.issues };
  }
  const { legacyProjection, defaults, bindings } = result.data;
  return {
    parameters: flattenParameters(legacyProjection.schema, defaults, (pointer) => bindings[pointer]?.unit),
    issues: result.issues,
  };
};
