/**
 * `tauClientExporter`: a GeoSpec model exporter over a connected Tau Runtime client. Hosts pass it in
 * the loader's `exporters`, so `loadModel({ file })` on a code-CAD file exports once through the Runtime
 * and admits the bytes; the Runtime stays out of GeoSpec.
 *
 * @module
 */

import { GeoSpecModelLoadError } from 'geospec/model';
import type {
  GeoSpecConsumedSources,
  GeoSpecExportFormat,
  GeoSpecLoadRegion,
  GeoSpecModelArtifact,
  GeoSpecModelExporter,
  GeoSpecModelExportRequest,
} from 'geospec/model';
import type { GeometryDiagnostic } from 'geospec/mesh';
import type { RuntimeClient } from '@taucad/runtime/client';
import type { KernelIssue } from '@taucad/runtime/types';

import { resolveRuntimeExportIntent } from '#geospec/tau-export-intent.js';
import type { GeoSpecExportRoute, RuntimeClientWithRoutes } from '#geospec/tau-export-intent.js';

/**
 * The Tau Runtime client surface the exporter uses. A connected `RuntimeClient` satisfies it.
 *
 * @public
 */
export type TauExporterClient = Pick<RuntimeClient, 'connect'> &
  Partial<Pick<RuntimeClient, 'shutdown' | 'terminate' | 'snapshotSource' | 'describe'>> & {
    readonly capabilities?:
      | {
          readonly registrations: ReadonlyArray<{
            readonly kind: string;
            readonly extensions?: readonly string[];
          }>;
          readonly routes?: readonly unknown[];
          /** Per kernel: the evaluate options it declares, read to open an export's document as its build. */
          readonly renderCapabilities?: Readonly<
            Record<
              string,
              | { readonly evaluateOptions?: { readonly schema: { readonly properties?: Record<string, unknown> } } }
              | undefined
            >
          >;
        }
      | undefined;
    open: (
      input: Pick<Parameters<RuntimeClient['open']>[0], 'source' | 'parameters' | 'watch' | 'signal'> & {
        readonly evaluateOptions?: Readonly<Record<string, unknown>>;
      },
    ) => Pick<ReturnType<RuntimeClient['open']>, 'export' | 'close'>;
  };

/**
 * Options for {@link tauClientExporter}.
 *
 * @public
 */
export type TauClientExporterOptions =
  | {
      /** A Runtime client the host owns; the exporter connects it and never shuts it down. */
      readonly client: TauExporterClient;
      /** File extensions to claim; defaults to every extension the client's kernels declare. */
      readonly extensions?: readonly string[];
      readonly id?: string;
    }
  | {
      /**
       * Creates a Runtime client on the first export of a scope. The exporter owns it: `close()` shuts it
       * down, and the next scope creates another.
       */
      readonly client: () => Promise<TauExporterClient>;
      /** File extensions to claim; a lazy client cannot be asked before it exists. */
      readonly extensions: readonly string[];
      readonly id?: string;
    };

/** The evaluate-option keys a kernel advertises in the client's render capabilities; none when it declares none. */
const evaluateOptionKeys = (client: TauExporterClient, kernelId: string): readonly string[] =>
  Object.keys(client.capabilities?.renderCapabilities?.[kernelId]?.evaluateOptions?.schema.properties ?? {});

const issueDiagnostic = (issue: KernelIssue): GeometryDiagnostic => ({
  code: issue.code,
  severity: issue.severity,
  message: issue.message,
  suggestion: 'Fix the model source or its Runtime export route, then retry the native run.',
});

const failure = (diagnostics: readonly GeometryDiagnostic[]): GeoSpecModelLoadError =>
  new GeoSpecModelLoadError([...diagnostics]);

const runtimeSource = (
  request: Pick<GeoSpecModelExportRequest, 'file' | 'inline'>,
): { files: Record<string, string>; entry: string } | { path: string } =>
  request.inline === undefined ? { path: request.file } : { files: { ...request.inline }, entry: request.file };

/**
 * Every export route the Runtime offers for a format: `routesFor` when it lists them, else its best
 * route, else none.
 *
 * @param client - The connected Runtime client.
 * @param format - The requested export format.
 * @returns The routes, possibly empty.
 */
const routesFor = (client: TauExporterClient, format: string): readonly GeoSpecExportRoute[] => {
  const { routesFor: list, bestRouteFor } = client as Partial<{
    routesFor: (format: string) => readonly GeoSpecExportRoute[];
    bestRouteFor: RuntimeClientWithRoutes['bestRouteFor'];
  }>;
  if (typeof list === 'function') {
    return list.call(client, format);
  }
  const best = typeof bestRouteFor === 'function' ? bestRouteFor.call(client, format) : undefined;
  return best === undefined ? [] : [best];
};

/**
 * The kernel that evaluates a source, so export routes are chosen among its own.
 *
 * @param client - The connected Runtime client.
 * @param request - The export naming the source.
 * @returns The kernel id, or `undefined` when the Runtime cannot describe the source; route selection
 *   then spans every kernel.
 */
const describedKernel = async (
  client: TauExporterClient,
  request: GeoSpecModelExportRequest,
): Promise<string | undefined> => {
  if (typeof client.describe !== 'function') {
    return undefined;
  }
  try {
    const { kernelId } = await client.describe({ source: runtimeSource(request) });
    return typeof kernelId === 'string' && kernelId.length > 0 ? kernelId : undefined;
  } catch {
    // A source the Runtime cannot describe still fails or succeeds at export, with its own issues.
    return undefined;
  }
};

/**
 * Refuse a region load no direct route of the evaluating kernel can crop, before exporting.
 *
 * @param client - The connected Runtime client.
 * @param context - The export, its format, region and evaluating kernel.
 * @throws GeoSpecModelLoadError `GEOSPEC_MODEL_REGION_UNSUPPORTED` when no direct route declares `region`.
 */
const assertRegionRoute = (
  client: TauExporterClient,
  context: {
    readonly file: string;
    readonly format: GeoSpecExportFormat;
    readonly region: GeoSpecLoadRegion;
    readonly kernelId: string | undefined;
  },
): void => {
  const { file, format, region, kernelId } = context;
  // A described kernel's own direct routes decide. Without one, the kernel that renders the file is chosen
  // when it opens, so admit the crop when any direct route declares it; the kernel's crop notice stays the
  // authority for the chosen route.
  const routes = routesFor(client, format).filter((route) => kernelId === undefined || route.kernelId === kernelId);
  const cropping = routes.some(
    (route) => route.transcoderId === undefined && 'region' in (route.exportOptions?.schema.properties ?? {}),
  );
  if (cropping) {
    return;
  }
  const kernelIds = [...new Set(routes.flatMap((route) => (route.kernelId === undefined ? [] : [route.kernelId])))];
  throw failure([
    {
      code: 'GEOSPEC_MODEL_REGION_UNSUPPORTED',
      severity: 'error',
      message: `No direct ${format.toUpperCase()} export of this Runtime${kernelIds.length === 0 ? '' : ` (${kernelIds.join(', ')})`} declares a region option, so GeoSpec cannot crop '${file}' before admission.`,
      suggestion:
        'Load the whole model; if it exceeds a host limit, report the claim as not decided at this capacity. A region load needs a kernel whose GLB export crops, such as PicoVoxel, and only scopes a separate claim to that region.',
      details: { file, format, region: { min: [...region.min], max: [...region.max] }, kernelIds },
    },
  ]);
};

const sameRegion = (cropped: unknown, region: GeoSpecLoadRegion): boolean => {
  if (cropped === null || typeof cropped !== 'object') {
    return false;
  }
  const { min, max } = cropped as { min?: unknown; max?: unknown };
  const axes = (actual: unknown, expected: readonly number[]): boolean =>
    Array.isArray(actual) &&
    actual.length === expected.length &&
    actual.every((value: unknown, index) => value === expected[index]);
  return axes(min, region.min) && axes(max, region.max);
};

const consumedFrom = (files: Readonly<Record<string, string>>): GeoSpecConsumedSources =>
  Object.entries(files).map(([path, sha256]) => ({ path, sha256 }));

/**
 * The extensions a client's kernels declare, without the catch-all `'*'`.
 *
 * @param client - The connected Runtime client.
 * @returns The extensions, without leading dots.
 * @throws TypeError when the client reports no capabilities.
 */
const kernelExtensions = (client: TauExporterClient): readonly string[] => {
  const { capabilities } = client;
  if (capabilities === undefined) {
    throw new TypeError('tauClientExporter needs a client that reports its kernels, or explicit extensions.');
  }
  return [
    ...new Set(
      capabilities.registrations
        .filter(({ kind }) => kind === 'kernel')
        .flatMap(({ extensions = [] }) => extensions)
        .map((extension) => extension.replace(/^\./u, ''))
        .filter((extension) => extension !== '*' && extension.length > 0),
    ),
  ];
};

type GltfJson = { meshes?: Array<{ primitives?: Array<{ attributes?: Record<string, unknown> }> }> };

/** Whether a glTF names an application-specific (`_`-prefixed) vertex attribute; drops them in place. */
const dropCustomAttributes = (json: GltfJson): boolean => {
  let dropped = false;
  for (const primitive of (json.meshes ?? []).flatMap(({ primitives = [] }) => primitives)) {
    const kept = Object.entries(primitive.attributes ?? {}).filter(([name]) => !name.startsWith('_'));
    if (primitive.attributes !== undefined && kept.length < Object.keys(primitive.attributes).length) {
      primitive.attributes = Object.fromEntries(kept);
      dropped = true;
    }
  }
  return dropped;
};

const glbMagic = 0x46_54_6c_67;
const jsonChunk = 0x4e_4f_53_4a;

/**
 * The GLB without its application-specific vertex attributes, such as a meshed WGSL field's
 * `_TAU_ROUGHNESS_METALLIC`. The glTF specification allows them, but geospec-engine 0.7 reads glTF with the `gltf`
 * crate's `extras` feature off and refuses the whole document; the attributes carry no geometry, so their accessors
 * stay, unreferenced. Bytes without one, or that are not a glTF, are returned unchanged.
 *
 * ponytail: remove once geospec-engine accepts `_`-prefixed semantics.
 *
 * @public
 * @param bytes - The exported primary file.
 * @param format - Its format; only `glb` is rewritten.
 * @returns The admissible bytes.
 */
export const withoutCustomAttributes = (
  bytes: Uint8Array<ArrayBuffer>,
  format: GeoSpecExportFormat,
): Uint8Array<ArrayBuffer> => {
  try {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (format !== 'glb' || bytes.byteLength < 20 || view.getUint32(0, true) !== glbMagic) {
      return bytes;
    }
    const jsonLength = view.getUint32(12, true);
    if (view.getUint32(16, true) !== jsonChunk || 20 + jsonLength > bytes.byteLength) {
      return bytes;
    }
    const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength))) as GltfJson;
    if (!dropCustomAttributes(json)) {
      return bytes;
    }
    const text = new TextEncoder().encode(JSON.stringify(json));
    const padded = Math.ceil(text.byteLength / 4) * 4;
    const rest = bytes.subarray(20 + jsonLength);
    const out = new Uint8Array(20 + padded + rest.byteLength);
    const header = new DataView(out.buffer);
    out.set(bytes.subarray(0, 8));
    header.setUint32(8, out.byteLength, true);
    header.setUint32(12, padded, true);
    header.setUint32(16, jsonChunk, true);
    out.set(text, 20);
    out.fill(0x20, 20 + text.byteLength, 20 + padded);
    out.set(rest, 20 + padded);
    return out;
  } catch {
    // Not a glTF this reads: GeoSpec's own admission reports it.
    return bytes;
  }
};

/**
 * Export one model through a connected Runtime client.
 *
 * @param client - The connected Runtime client.
 * @param request - The loader's export request.
 * @returns The artifact in the canonical Z-up millimetre frame.
 */
const exportThrough = async (
  client: TauExporterClient,
  request: GeoSpecModelExportRequest,
): Promise<GeoSpecModelArtifact> => {
  const { file, format, region } = request;
  const kernelId = await describedKernel(client, request);
  const intent = resolveRuntimeExportIntent({
    runtime: client,
    format,
    ...(kernelId === undefined ? {} : { kernelId }),
    ...(request.mesh?.linearTolerance === undefined ? {} : { meshLinearTolerance: request.mesh.linearTolerance }),
    ...(request.mesh?.angularToleranceDegrees === undefined
      ? {}
      : { meshAngularToleranceDegrees: request.mesh.angularToleranceDegrees }),
  });
  if ('success' in intent) {
    throw failure(intent.diagnostics);
  }
  if (region !== undefined) {
    assertRegionRoute(client, { file, format, region, kernelId });
  }
  const exportOptions = {
    ...structuredClone(intent.options),
    ...(region === undefined ? {} : { region: { min: [...region.min], max: [...region.max] } }),
  };
  /* Open the document with the export's own construction options, so its first evaluation is the build the export
   * runs on and no view build is made that nothing renders. Only the keys the kernel's evaluate options declare are
   * sent; a kernel that declares none opens as before. */
  const evaluateKeys = kernelId === undefined ? [] : evaluateOptionKeys(client, kernelId);
  // The export's own options as its schema completes them: a route's defaults (an exact lane, a uniform mesh) count.
  const routeDefaults =
    routesFor(client, format).find((route) => route.kernelId === kernelId && route.transcoderId === undefined)
      ?.exportOptions?.defaults ?? {};
  const evaluateOptions = Object.fromEntries(
    Object.entries({ ...routeDefaults, ...exportOptions }).filter(([key]) => evaluateKeys.includes(key)),
  );
  // One export, then close: a file watcher would outlive the worker that tears it down.
  const document = client.open({
    source: runtimeSource(request),
    ...(request.parameters === undefined ? {} : { parameters: structuredClone({ ...request.parameters }) }),
    ...(Object.keys(evaluateOptions).length === 0 ? {} : { evaluateOptions: structuredClone(evaluateOptions) }),
    watch: false,
  });
  const exported = await (async () => {
    try {
      return await document.export(format, { options: structuredClone(exportOptions) });
    } finally {
      document.close();
    }
  })();
  if (!exported.success) {
    throw failure(exported.issues.map((issue) => issueDiagnostic(issue)));
  }
  if (
    region !== undefined &&
    !exported.issues.some(({ details }) =>
      sameRegion(
        details !== null && typeof details === 'object' && 'region' in details ? details.region : undefined,
        region,
      ),
    )
  ) {
    throw failure([
      {
        code: 'GEOSPEC_MODEL_REGION_NOT_HONORED',
        severity: 'error',
        message: `The Runtime export of '${file}' did not confirm the requested region crop, so its bytes may be the whole model.`,
        suggestion: 'Load the whole model, or update the kernel so its export reports the region it cropped.',
        details: { file, format, region: { min: [...region.min], max: [...region.max] } },
      },
    ]);
  }
  // The Runtime type promises a file, but the reply crosses a worker boundary, so an empty one still refuses.
  const files: ReadonlyArray<(typeof exported.files)[number]> = exported.files;
  const [primary, ...resources] = files;
  if (primary === undefined) {
    throw failure([
      {
        code: 'GEOSPEC_NATIVE_MODEL_EXPORT_EMPTY',
        severity: 'error',
        message: `The Tau Runtime exported no ${format.toUpperCase()} artifact for '${file}'.`,
        suggestion: 'Check that the selected source exports geometry in the requested format.',
        details: { file, format },
      },
    ]);
  }
  const revision = exported.sourceRevision;
  return {
    bytes: withoutCustomAttributes(primary.bytes, format),
    format,
    sourceUnit: intent.sourceUnit,
    resources: resources.map(({ name, bytes }) => ({ name, bytes })),
    ...(revision === undefined ? {} : { consumedSources: consumedFrom(revision.files) }),
    diagnostics: exported.issues.map((issue) => issueDiagnostic(issue)),
    exportOptions,
  };
};

/** At most this many exports are kept for reuse in one scope; the oldest goes first. */
const keptExports = 16;

/** JSON with object keys in order, so equal requests give equal keys however their objects were built. */
const canonicalJson = (value: unknown): string =>
  JSON.stringify(value, (_key, entry: unknown) =>
    entry !== null && typeof entry === 'object' && !Array.isArray(entry) && !ArrayBuffer.isView(entry)
      ? Object.fromEntries(Object.entries(entry).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)))
      : entry,
  );

/**
 * What decides a Runtime export's bytes: the source, the format and every option the loader forwards. GeoSpec keys
 * its own admissions by more (ingest options, units), so two loads it keeps apart can share one export.
 */
const exportKey = (request: GeoSpecModelExportRequest): string =>
  canonicalJson({
    file: request.file,
    format: request.format,
    projectPath: request.projectPath,
    parameters: request.parameters,
    mesh: request.mesh,
    region: request.region,
    inline: request.inline,
  });

/** A caller's own copy, so an admission that transfers or mutates the bytes leaves the kept export intact. */
const copyArtifact = (artifact: GeoSpecModelArtifact): GeoSpecModelArtifact => ({
  ...artifact,
  bytes: new Uint8Array(artifact.bytes),
  ...(artifact.resources === undefined
    ? {}
    : { resources: artifact.resources.map(({ name, bytes }) => ({ name, bytes: new Uint8Array(bytes) })) }),
  ...(artifact.exportOptions === undefined ? {} : { exportOptions: structuredClone(artifact.exportOptions) }),
});

const sameSources = (left: GeoSpecConsumedSources | undefined, right: GeoSpecConsumedSources | undefined): boolean => {
  if (left === undefined || right === undefined || left.length !== right.length) {
    return false;
  }
  const digests = new Map(left.map(({ path, sha256 }) => [path, sha256]));
  return right.every(({ path, sha256 }) => digests.get(path) === sha256);
};

/**
 * The source files a project load reads now, as the Runtime snapshots them, or `undefined` when it cannot say.
 *
 * @param client - The connected Runtime client.
 * @param file - The project path of the model.
 * @returns The consumed sources.
 */
const currentSources = async (client: TauExporterClient, file: string): Promise<GeoSpecConsumedSources | undefined> => {
  if (client.snapshotSource === undefined) {
    return undefined;
  }
  const snapshot = await client.snapshotSource({ source: { path: file } });
  if (!snapshot.success) {
    return undefined;
  }
  return snapshot.sourceRevision === undefined
    ? snapshot.data.files.map(({ path, sha256 }) => ({ path, sha256 }))
    : consumedFrom(snapshot.sourceRevision.files);
};

const release = async (created: TauExporterClient): Promise<void> => {
  if (created.shutdown) {
    await created.shutdown();
  } else {
    created.terminate?.();
  }
};

const start = async (client: () => Promise<TauExporterClient>): Promise<TauExporterClient> => {
  const created = await client();
  try {
    await created.connect();
  } catch (error) {
    try {
      await release(created);
    } catch {
      // The connect failure is the one to report.
    }
    throw error;
  }
  return created;
};

/**
 * A GeoSpec model exporter over a Tau Runtime client: it claims the files the client's kernels declare,
 * resolves the route that gives canonical Z-up millimetre evidence, exports once and closes the document.
 * A kernel without the route a load needs refuses with a typed diagnostic, never another kernel's route.
 *
 * @param options - The client, or a lazy client factory with explicit extensions.
 * @returns The exporter, once the client's kernels are known.
 * @public
 */
export const tauClientExporter = async (options: TauClientExporterOptions): Promise<GeoSpecModelExporter> => {
  const { client } = options;
  let owned: Promise<TauExporterClient> | undefined;
  const connected = async (): Promise<TauExporterClient> => {
    if (typeof client !== 'function') {
      await client.connect();
      return client;
    }
    owned ??= start(client);
    const pending = owned;
    try {
      return await pending;
    } catch (error) {
      // A failed start is not cached, so the next export starts a fresh client.
      if (owned === pending) {
        owned = undefined;
      }
      throw error;
    }
  };
  const extensions = options.extensions ?? kernelExtensions(await connected());
  /*
   * One scope's exports by request (LRP-11). A GeoSpec run loads one model for many requirements, often with ingest
   * options that keep the loads apart while the Runtime export is the same; each export holds the runtime thread for
   * seconds, so a load whose sources are unchanged reuses it and the viewer and parameter tools stay responsive.
   */
  const kept = new Map<string, Promise<GeoSpecModelArtifact>>();
  const reusable = async (
    client: TauExporterClient,
    request: GeoSpecModelExportRequest,
    artifact: GeoSpecModelArtifact,
  ): Promise<boolean> => {
    if (request.inline !== undefined) {
      // The request carries every source, and the key holds them.
      return true;
    }
    try {
      return sameSources(artifact.consumedSources, await currentSources(client, request.file));
    } catch {
      // An unverifiable closure exports afresh, and that export reports any real error.
      return false;
    }
  };
  return {
    id: options.id ?? 'tau',
    extensions: [...extensions],
    capabilities: { formats: ['glb', 'step'], parameters: true, region: true, inlineSources: true },
    async export(request) {
      const client = await connected();
      const key = exportKey(request);
      const earlier = kept.get(key);
      if (earlier !== undefined) {
        const artifact = await earlier.catch(() => undefined);
        if (artifact !== undefined && (await reusable(client, request, artifact))) {
          return copyArtifact(artifact);
        }
      }
      const pending = exportThrough(client, request);
      /* The exporting load gets the bytes themselves; the scope keeps its own copy for the loads that reuse it. */
      // oxlint-disable-next-line promise/prefer-await-to-then -- The kept copy settles beside the caller's promise.
      const stored = pending.then(copyArtifact);
      kept.delete(key);
      kept.set(key, stored);
      if (kept.size > keptExports) {
        kept.delete(kept.keys().next().value!);
      }
      // A failed export is never reused: the next load of the same request exports again.
      // async-iife: bootstrap -- Drop only a failed entry; the caller awaits the export itself.
      // oxlint-disable-next-line promise/prefer-await-to-then -- Settlement callback must not replace the caller's promise.
      void stored.then(undefined, () => {
        if (kept.get(key) === stored) {
          kept.delete(key);
        }
      });
      return pending;
    },
    async revision(request) {
      return currentSources(await connected(), request.file);
    },
    async close() {
      kept.clear();
      const pending = owned;
      owned = undefined;
      if (pending === undefined) {
        return;
      }
      let created: TauExporterClient;
      try {
        created = await pending;
      } catch {
        // The export that started it already reported the failure.
        return;
      }
      await release(created);
    },
  };
};
