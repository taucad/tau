/**
 * The tscircuit kernel module.
 *
 * Bundles a TSX board with the runtime bundler, evaluates it once through
 * `@tscircuit/core` to settled circuit JSON (the native handle), and meshes that
 * JSON by view: a GLB board, a schematic SVG or a
 * PCB SVG. Exports (`glb`, `csv` BOM, `txt` netlist, `json`; for a board also a Gerber and drill `zip` and a
 * pick-and-place `csv`) derive from the same
 * handle without re-evaluating (charter D8). Evaluation and conversion read only local inputs: no parts
 * engine, local autorouter, and `fetch` is trapped during evaluation and GLB
 * conversion so every URL becomes a warning issue instead of a request
 * (charter D3–D6, D10, I1, as amended by the out-of-the-box blueprint's D2). `kicad:` footprints and common
 * footprinter strings resolve from Tau's local KiCad pack, and other `kicad:` footprints from the project's asset store,
 * which downloads each `.kicad_mod` once during evaluation (blueprint R7a). Before conversion the model resolver (`model-resolver.ts`)
 * makes every 3D model reference local, so a model that cannot be loaded becomes a placeholder body and one warning,
 * never a failed board. A model on tscircuit's hosts comes from the project's asset store (`asset-store.ts`), which
 * downloads it once when the `parts` option is `online` (the default): with footprints, the one place the kernel
 * reaches the network.
 * Models and `.kicad_mod` footprints in the project (`import url from './part.glb'`, `'./part.obj'`,
 * `'/models/part.step'`) are read from the runtime filesystem (`project-files.ts`) and are build dependencies.
 */

import { Mesh, Primitive, WebIO } from '@gltf-transform/core';
import {
  allExtensions,
  detectEdges,
  markClosedMeshesSingleSided,
  normalizeGltfGeometryNames,
  srgbToLinear,
} from '@taucad/geometry-core';
import type { Document, Material, Node, Scene } from '@gltf-transform/core';
import type { AnyCircuitElement } from 'circuit-json';
import type { ComponentType } from 'react';
import { z } from 'zod';

import { compactGeometry, disposeUnusedAccessors } from '#compact-geometry.js';
import { joinHalves, limitPhases, settleTogether } from '#circuit-phases.js';
import type { PartAppearance } from '#presentation-materials.js';
import { StageCache } from '#stage-cache.js';
import { schematicThemeOptions } from '#svg-themes.js';
import {
  kicadFootprintCacheUrl,
  kicadPackVersion,
  loadKicadPack,
  loadPackFootprint,
  loadPackModel,
  packModelScheme,
} from '#kicad-pack.js';
import {
  canonicalModelReferences,
  causeText,
  decodeDataUrl,
  modelReferenceOf,
  normalizeModelUrl,
  resolveModels,
} from '#model-resolver.js';
import type { ResolverElement } from '#model-resolver.js';
import type * as GenericBodyEngine from '#engine/generic-body.js';
import type { CircuitStage } from '#engine/view-inputs.js';
import { projectFileReader, projectPathOfReference, projectReferencesIn } from '#project-files.js';
import {
  assetHosts,
  assetRecordPath,
  assetRecordPathsIn,
  createAssetStore,
  isAdmittedModelUrl,
  kicadFootprintUrls,
  kicadFootprintsIn,
} from '#asset-store.js';
import type { AssetOutcome, AssetStore } from '#asset-store.js';
import type { ReadProjectFile } from '#project-files.js';

import type { KernelIssue } from '@taucad/runtime/types';
import { collectCircuitIssues } from '#engine/circuit-issues.js';
import type { KernelServices } from '@taucad/runtime/kernel';
import { cadEdgeOverlayMaterialDefaults, createExportFile } from '@taucad/runtime/types';
import {
  createFrameClassifier,
  createKernelError,
  createKernelParameterDeclaration,
  createKernelSuccess,
  defineKernel,
  deriveLocationFromFrames,
  enrichIssueLocation,
  extractDefaultParameters,
  gltfExportConventionSchema,
  isRecordObject,
  jsonSchemaFromJson,
  parseStackTrace,
  registerKernelModule,
  resolveSourcePath,
  sha256Bytes,
  sha256String,
  toVmEntryPath,
} from '@taucad/runtime/kernel';

// =============================================================================
// Constants
// =============================================================================

/**
 * `name` and `version` of the installed packages the vendored engine bundles. They are dev
 * dependencies (and `@tscircuit/core` exports no `./package.json`), so a built kernel cannot read
 * their manifests; `tscircuit-package-identity.test.ts` fails when these differ from the installed
 * packages.
 */
const corePackage = { name: '@tscircuit/core', version: '0.0.2509' } as const;
const propsPackage = { name: '@tscircuit/props', version: '0.0.751' } as const;
const reactPackage = { name: 'react', version: '19.3.1' } as const;

/** `circuit-json-to-gltf` writes Y-up millimetres; Tau's GLB space is Y-up metres. */
const millimetersToMeters = 0.001;

/** The kernel's version; it is also the provenance of the electrical document. */
const kernelVersion = `1.24.12+kicad.${kicadPackVersion}`;

/** Who wrote a board's electrical document. */
const producer = { name: 'tscircuit', version: kernelVersion } as const;

/** Quaternion rotating +90° about X: Y-up to Z-up. */
const zUpRotation: [number, number, number, number] = [Math.SQRT1_2, 0, 0, Math.SQRT1_2];

/**
 * Canonical regex for detecting tscircuit usage in source code.
 *
 * Branches: ESM import, CJS require, for both `tscircuit` and `@tscircuit/core`.
 * Kernel selection itself claims `.tsx`/`.jsx` by extension and `.ts` files by
 * bundler-detected imports of {@link tscircuitKernel}'s builtin module names,
 * so this pattern serves hosts that classify sources by content.
 * @public
 */
export const tscircuitDetectPattern =
  /import\s+.*from\s+["'](tscircuit|@tscircuit\/core)["']|require\s*\(\s*["'](tscircuit|@tscircuit\/core)["']\s*\)/;

/**
 * Where parts come from. `online` (the default) downloads each 3D model on tscircuit's model CDN and each `kicad:`
 * footprint outside Tau's KiCad pack, with its STEP model, from tscircuit's KiCad library cache (`assetHosts` in
 * `asset-store.ts`) once into the project's asset store; `local` reads the store but never downloads, which hosts set
 * for the `locked` acquisition profile. Either way every other URL stays blocked.
 * @public
 */
export const tscircuitOptionsSchema = z.object({
  parts: z.enum(['local', 'online']).optional().meta({
    title: 'Parts',
    description:
      "Download 3D models and KiCad footprints from tscircuit's hosts into the project (online, the default), or never (local).",
  }),
});

/**
 * The schema annotation that names a view's board-side option, so the viewer bar's Flip sets it without knowing its
 * name (electronics viewer charter D15).
 */
const boardSideRole = { 'x-tau-role': 'board-side' } as const;

const pcbViewOptionsSchema = z.object({
  side: z
    .enum(['top', 'bottom'])
    .optional()
    .meta({
      title: 'Side',
      description: 'The top side, or the bottom side seen from below (mirrored left to right).',
      ...boardSideRole,
    }),
  palette: z.enum(['fabrication', 'engineering']).optional().meta({
    title: 'Palette',
    description: 'Fabrication preview (mask, finish, silkscreen) or engineering layer colours.',
  }),
  /*
   * Deprecated: the viewer's Layers section shows one copper layer alone in any palette. Kept because the runtime
   * refuses an option the schema would strip, so a saved view that set it would stop rendering; it is removed in the
   * next major version.
   */
  layer: z.enum(['all', 'top', 'inner1', 'inner2', 'inner3', 'inner4', 'inner5', 'inner6', 'bottom']).optional().meta({
    title: 'Copper layer',
    description: 'Deprecated: choose layers in the Model pane.',
    deprecated: true,
  }),
  pinNumbers: z.boolean().optional().meta({ title: 'Pin numbers' }),
  courtyards: z.boolean().optional().meta({ title: 'Courtyards' }),
  fabricationNotes: z.boolean().optional().meta({
    title: 'Fabrication notes',
    description: 'Fabrication-layer notes and outlines; off by default in the fabrication palette, on in engineering.',
  }),
  paste: z.boolean().optional().meta({ title: 'Solder paste' }),
});

const assemblyViewOptionsSchema = z.object({
  side: z
    .enum(['top', 'bottom'])
    .optional()
    .meta({
      title: 'Side',
      description: "The top side's parts, or the bottom side's seen from below (mirrored left to right).",
      ...boardSideRole,
    }),
});

const breadboardViewOptionsSchema = z.object({
  labels: z.boolean().optional().meta({
    title: 'Labels',
    description: "Each part's designator and value beside it, and each rail's net (on by default).",
  }),
});

const schematicViewOptionsSchema = z.object({
  theme: z.enum(['light', 'dark', 'engineering']).optional().meta({
    title: 'Theme',
    description: 'Light or dark presentation colours, or the classic engineering (KiCad) colours.',
  }),
});

/**
 * The board view's options. Edge lines are the runtime's `includeEdges` content, as on the mechanical kernels; a
 * saved `style` from before is stripped and ignored.
 */
const boardViewOptionsSchema = z.object({
  finish: z
    .enum(['enig', 'hasl', 'bare'])
    .optional()
    .meta({
      title: 'Pad finish',
      'x-tau-labels': { enig: 'ENIG', hasl: 'HASL', bare: 'Bare copper' },
    }),
  markings: z.boolean().optional().meta({
    title: 'Part markings',
    description: 'Part numbers and pin-1 dots on IC and module bodies.',
  }),
});

type BoardViewOptions = z.output<typeof boardViewOptionsSchema>;

/** Per-format export option schemas: GLB shares the runtime's glTF convention; the other formats take none. @public */
const tscircuitExportSchemas = {
  board: gltfExportConventionSchema.extend(boardViewOptionsSchema.shape),
  bom: z.object({}),
  netlist: z.object({}),
  circuit: z.object({}),
  gerber: z.object({}),
  pnp: z.object({}),
} as const satisfies Record<string, z.ZodType>;

type GlbConvention = z.output<typeof gltfExportConventionSchema>;

/** The display convention: Tau's GLB space is Y-up metres. */
const displayGlbConvention: GlbConvention = {
  coordinateSystem: 'y-up',
  unit: { length: 'meter' },
};

// =============================================================================
// Types
// =============================================================================

/**
 * Circuit JSON element as the handle stores it. Every element carries a `type`
 * discriminator; the full `circuit-json` union stays out of the public
 * declarations so consumers never type-check the tscircuit declaration closure.
 */
type CircuitElement = { type: string };

/**
 * How much of a circuit an evaluation settles: `all` of it, or one half and what both share. Declared here, not in
 * `circuit-phases.ts`, whose core types would otherwise enter this package's declarations through the kernel context.
 */
type CircuitScope = 'all' | 'board' | 'schematic';

type TscircuitNativeHandle = {
  circuitJson: CircuitElement[];
  /** Public selection IDs mapped to the converter's current sheet IDs. */
  sheets: ReadonlyMap<string, string>;
  /**
   * What the circuit was evaluated from, on a handle whose circuit JSON lacks the arranged and wired schematic
   * (`circuit-phases.ts`): a view or export that shows the schematic settles that half from it ({@link wholeCircuit}).
   */
  source?: CircuitSource;
};

/** An evaluated module: its bundled code, which later edits of the project cannot change, and its parameters. */
type CircuitSource = {
  readonly entryPath: string;
  readonly code: string;
  readonly parameters: Record<string, unknown>;
};

type TscircuitContext = {
  /** Whether a render downloads models missing from the project's asset store. */
  acquire: boolean;
  /**
   * Evaluate an entry module's board component to settled circuit JSON, reading project footprints through
   * `readProjectFile` and `kicad:` footprints outside the pack through the project's asset `store`. A `scope` other
   * than `all` leaves the other half of the circuit out where it can (`isLimited`).
   */
  renderCircuit: (
    module: unknown,
    parameters: Record<string, unknown>,
    sources: {
      readonly readProjectFile: ReadProjectFile;
      readonly store: AssetStore;
      readonly scope: CircuitScope;
    },
  ) => Promise<RenderedCircuit>;
};

type RenderedCircuit = {
  circuitJson: CircuitElement[];
  authoredSheets: ReadonlyMap<string, string>;
  /** Props the engine's schemas dropped, as `element\0prop` mapped to the number of components. */
  ignoredProps?: ReadonlyMap<string, number>;
  /** Whether the half outside `scope` was left out. */
  isLimited?: boolean;
};

type CircuitComponent = ComponentType<Record<string, unknown>>;

// =============================================================================
// Module resolution helpers
// =============================================================================

const isComponent = (value: unknown): value is CircuitComponent => typeof value === 'function';

// Resolve the board component from the evaluated entry module: the default export when it is a
// function, else the first exported function whose name does not start with `use` (charter D7,
// mirroring `@tscircuit/eval`).
const resolveCircuitComponent = (module: unknown): CircuitComponent | undefined => {
  if (!isRecordObject(module)) {
    return undefined;
  }
  const defaultExport = module['default'];
  if (isComponent(defaultExport)) {
    return defaultExport;
  }
  for (const [name, value] of Object.entries(module)) {
    if (!name.startsWith('use') && isComponent(value)) {
      return value;
    }
  }
  return undefined;
};

// =============================================================================
// Circuit JSON helpers
// =============================================================================

const isCircuitElementArray = (value: unknown): value is CircuitElement[] =>
  Array.isArray(value) && value.every((element) => isRecordObject(element) && typeof element['type'] === 'string');

// `circuit-json`'s schema rejects elements emitted by the installed `@tscircuit/core`.
// Preserve the handle's actual wire invariant while admitting converter input at one boundary.
const converterCircuitJsonSchema = z.custom<AnyCircuitElement[]>(isCircuitElementArray);
const asCircuitJson = (circuitJson: CircuitElement[]) => converterCircuitJsonSchema.parse(circuitJson);

const stringField = (element: CircuitElement, key: string): string | undefined => {
  const value: unknown = Reflect.get(element, key);
  return typeof value === 'string' && value !== '' ? value : undefined;
};

const numberField = (element: CircuitElement, key: string): number | undefined => {
  const value: unknown = Reflect.get(element, key);
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
};

// Names supplied by an author are stable across reordered evaluations. Generated names and
// duplicate names are evaluation-local; a fresh random token prevents a saved choice from retargeting.
const sheetsOf = (circuitJson: CircuitElement[], authoredSheets: ReadonlyMap<string, string>) => {
  const sheets = circuitJson.filter((element) => element.type === 'schematic_sheet');
  const counts = new Map<string, number>();
  for (const sheet of sheets) {
    const name = stringField(sheet, 'name');
    if (name) {
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  const localId = crypto.getRandomValues(new Uint32Array(4)).join('-');
  const map = new Map<string, string>();
  const instances = sheets.flatMap((sheet) => {
    const converterId = stringField(sheet, 'schematic_sheet_id');
    if (!converterId) {
      return [];
    }
    const name = stringField(sheet, 'name');
    const stable = name && counts.get(name) === 1 && authoredSheets.get(converterId) === name;
    const id = stable ? `sheet:${encodeURIComponent(name)}` : `local:${localId}:${converterId}`;
    map.set(id, converterId);
    const title = stringField(sheet, 'display_name') ?? name ?? 'Schematic sheet';
    return [{ id, title: stable ? title : `${title} (current evaluation)` }];
  });
  return { map, instances };
};

const orphanPartIssues = (circuitJson: CircuitElement[]): KernelIssue[] => {
  if (!circuitJson.some((element) => element.type === 'schematic_sheet')) {
    return [];
  }
  const names = circuitJson
    .filter((element) => element.type === 'schematic_component' && !stringField(element, 'schematic_sheet_id'))
    .map((element) => stringField(element, 'name') ?? stringField(element, 'source_component_id') ?? 'unnamed part');
  return names.length === 0
    ? []
    : [
        {
          message: `Parts outside every schematic sheet: ${names.join(', ')}.`,
          code: 'RUNTIME',
          type: 'runtime',
          severity: 'warning',
          details: { producer: 'tscircuit', components: names },
        },
      ];
};

/**
 * The breadboard view's problems: parts it leaves off the board, and (never expected) wiring that differs from the
 * circuit's nets, which the view would otherwise show as if it were right.
 */
const breadboardIssues = (view: {
  skipped: ReadonlyArray<{ name: string; reason: string }>;
  connected: boolean;
}): KernelIssue[] => [
  ...view.skipped
    .filter(({ reason }) => reason !== 'it has no physical part')
    .map(
      ({ name, reason }): KernelIssue => ({
        message: `${name} is not on the breadboard: ${reason}.`,
        code: 'RUNTIME',
        type: 'runtime',
        severity: 'warning',
        details: { producer: 'tscircuit', view: 'breadboard', component: name },
      }),
    ),
  ...(view.connected
    ? []
    : [
        {
          message: "The breadboard's wiring does not match the circuit's nets.",
          code: 'RUNTIME',
          type: 'runtime',
          severity: 'error',
          details: { producer: 'tscircuit', view: 'breadboard' },
        } satisfies KernelIssue,
      ]),
];

// =============================================================================
// Ignored props
// =============================================================================

/** Keys React or the reconciler put on a component's props; never schema props. */
const reactPropertyKeys = new Set(['children', 'key', 'ref']);

/** The fields of a core component the ignored-prop comparison reads. */
type ComponentProps = {
  lowercaseComponentName?: unknown;
  componentName?: unknown;
  props?: unknown;
  _parsedProps?: unknown;
  /** `{ zodProps }`: the props schema core parsed `props` with. */
  config?: unknown;
};

const isThunk = (value: unknown): value is () => unknown => typeof value === 'function';

/** Zod (v3) wrappers whose input keys are their inner schema's, by the `_def` field that holds it. */
const innerSchemaFields: ReadonlyMap<unknown, string> = new Map([
  ['ZodEffects', 'schema'],
  ['ZodPipeline', 'in'],
  ['ZodOptional', 'innerType'],
  ['ZodNullable', 'innerType'],
  ['ZodDefault', 'innerType'],
  ['ZodCatch', 'innerType'],
  ['ZodReadonly', 'innerType'],
  ['ZodBranded', 'type'],
]);

/**
 * The object keys a props schema accepts as input, before any transform renames them (`<cadmodel model>` reaches
 * `_parsedProps` as `modelUrl`): every key of every object it wraps, through effects, pipelines, unions and
 * intersections. `undefined` when it accepts any key (a passthrough or catch-all object) or is not a readable schema.
 */
const inputKeysOf = (schema: unknown, seen = new Set<unknown>()): Set<string> | undefined => {
  if (!isRecordObject(schema) || seen.has(schema)) {
    return new Set();
  }
  seen.add(schema);
  const { _def: definition } = schema;
  if (!isRecordObject(definition)) {
    return undefined;
  }
  const { typeName } = definition;
  const inner = innerSchemaFields.get(typeName);
  if (inner !== undefined) {
    return inputKeysOf(definition[inner], seen);
  }
  const union = (schemas: readonly unknown[]): Set<string> | undefined => {
    const keys = new Set<string>();
    for (const member of schemas) {
      const memberKeys = inputKeysOf(member, seen);
      if (memberKeys === undefined) {
        return undefined;
      }
      for (const key of memberKeys) {
        keys.add(key);
      }
    }
    return keys;
  };
  switch (typeName) {
    case 'ZodObject': {
      const { catchall, shape: declared } = definition;
      const catchallName =
        isRecordObject(catchall) && isRecordObject(catchall['_def']) ? catchall['_def']['typeName'] : undefined;
      const shape = isThunk(declared) ? declared() : declared;
      return definition['unknownKeys'] === 'passthrough' || catchallName !== 'ZodNever' || !isRecordObject(shape)
        ? undefined
        : new Set(Object.keys(shape));
    }
    case 'ZodUnion':
    case 'ZodDiscriminatedUnion': {
      const options: unknown = definition['options'];
      return Array.isArray(options) ? union(options) : undefined;
    }
    case 'ZodIntersection': {
      return union([definition['left'], definition['right']]);
    }
    case 'ZodLazy': {
      const { getter } = definition;
      return isThunk(getter) ? inputKeysOf(getter(), seen) : undefined;
    }
    default: {
      // A string, number or other non-object schema accepts no keys.
      return new Set();
    }
  }
};

const inputKeysBySchema = new WeakMap<Record<string, unknown>, Set<string> | undefined>();

const cachedInputKeysOf = (schema: unknown): Set<string> | undefined => {
  if (!isRecordObject(schema)) {
    return undefined;
  }
  if (!inputKeysBySchema.has(schema)) {
    inputKeysBySchema.set(schema, inputKeysOf(schema));
  }
  return inputKeysBySchema.get(schema);
};

/**
 * Counts, per element type and prop, the props an author passed that the engine's schema dropped: zod strips an
 * unknown key without a diagnostic, so a prop from a newer tscircuit release would otherwise be ignored silently.
 *
 * @param components - Every component of the settled circuit.
 * @returns `element\0prop` mapped to the number of components that passed it.
 */
const countIgnoredProps = (components: Iterable<ComponentProps>): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const component of components) {
    const { props: raw, _parsedProps: parsed } = component;
    if (!isRecordObject(raw) || !isRecordObject(parsed)) {
      continue;
    }
    const element = component.lowercaseComponentName ?? component.componentName;
    const { config } = component;
    const accepted = isRecordObject(config) ? cachedInputKeysOf(config['zodProps']) : undefined;
    for (const [key, value] of Object.entries(raw)) {
      if (value === undefined || reactPropertyKeys.has(key) || key in parsed || accepted?.has(key) === true) {
        continue;
      }
      const id = `${String(element)}\0${key}`;
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  return counts;
};

const ignoredPropertyIssues = (ignoredProps: ReadonlyMap<string, number> | undefined): KernelIssue[] =>
  [...(ignoredProps ?? [])].map(([id, count]) => {
    const [element = '', property = ''] = id.split('\0');
    const where = count === 1 ? 'one component' : `${count} components`;
    return {
      message:
        `<${element}> ${property} is not supported by this tscircuit engine (${corePackage.name} ${corePackage.version}) ` +
        `and was ignored on ${where}.`,
      code: 'RUNTIME',
      type: 'runtime',
      severity: 'warning',
      details: {
        producer: 'tscircuit',
        kind: 'ignored-prop',
        element,
        prop: property,
        count,
        engine: corePackage.version,
      },
    };
  });

// =============================================================================
// Offline guard
// =============================================================================

/**
 * The `withOfflineFetch` calls in flight; one shared trap serves them all. `urls` are the requests the trap
 * refused; `failures` the `data:` requests it served that did not load.
 */
type GuardCall = { urls: Set<string>; failures: Set<string> };
const activeCalls = new Set<GuardCall>();
let replacedFetch: typeof globalThis.fetch | undefined;

/** The host's own `fetch`, for the pack's bundled assets, even while the trap is installed. */
const hostFetch: typeof globalThis.fetch = async (input, init) => {
  const fetchImpl = activeCalls.size > 0 ? replacedFetch : globalThis.fetch;
  if (!fetchImpl) {
    throw new TypeError('This host has no fetch to load bundled tscircuit assets.');
  }
  return fetchImpl(input, init);
};

const hostOfUrl = (url: string): string => {
  try {
    return new URL(url).hostname || url;
  } catch {
    return url;
  }
};

// Why the trap refused a request, in words a user reads.
const blockedReason = 'Tau does not fetch URLs while it builds a tscircuit board';

const recordFailure = (url: string): void => {
  for (const call of activeCalls) {
    call.failures.add(normalizeModelUrl(url));
  }
};

const guardedFetch: typeof globalThis.fetch = async (input) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  // A `data:` URL is local bytes: decoded here, never handed to the host's fetch.
  if (url.startsWith('data:')) {
    const decoded = decodeDataUrl(url);
    if (!decoded) {
      recordFailure(url);
      throw new TypeError('A malformed data: URL cannot be decoded.');
    }
    return new Response(decoded.bytes, {
      headers: { 'content-type': decoded.mediaType },
    });
  }
  const pack = url.startsWith(packModelScheme) ? await loadKicadPack() : undefined;
  const packEntry = pack?.ofModelUrl(url);
  if (packEntry) {
    return new Response(await loadPackModel(packEntry, hostFetch), {
      headers: { 'content-type': 'model/gltf-binary' },
    });
  }
  if (pack) {
    const { buildGenericBodyGlb, parseGenericBodyUrl } = await import('#engine/generic-body.js');
    const body = parseGenericBodyUrl(url);
    if (body) {
      // The toolkit's own glTF-Transform and colour helper, so the engine bundles no second copy.
      const glb = await buildGenericBodyGlb(body, {
        ...(await import('@gltf-transform/core')),
        srgbToLinear,
      });
      return new Response(glb, {
        headers: { 'content-type': 'model/gltf-binary' },
      });
    }
  }
  for (const call of activeCalls) {
    call.urls.add(url);
  }
  // Core quotes this in its own footprint diagnostics, so it is user-facing copy.
  throw new TypeError(blockedReason);
};

const networkIssue = (url: string): KernelIssue => ({
  message: `${url} was not fetched: ${blockedReason}.`,
  code: 'RUNTIME',
  type: 'runtime',
  severity: 'warning',
  details: { url, host: hostOfUrl(url), producer: 'tscircuit' },
});

// Run `task` with `globalThis.fetch` replaced by a guard (charter I1): `@tscircuit/core` fetches
// `http(s)` footprints and `circuit-json-to-gltf` fetches `cadModel` URLs through the global. The
// guard serves `tau-models:` pack URLs and `data:` URLs, and records and rejects everything else; the asset store
// downloads through the host's own `fetch` ({@link hostFetch}). Nested calls share the one installation; the value
// replaced by the outermost call returns once every call has finished, and only if nothing else replaced it since.
const withOfflineFetch = async <T>(
  task: () => Promise<T>,
): Promise<{
  value: T;
  issues: KernelIssue[];
  failures: ReadonlySet<string>;
}> => {
  const call: GuardCall = { urls: new Set(), failures: new Set() };
  if (activeCalls.size === 0) {
    replacedFetch = globalThis.fetch;
    globalThis.fetch = guardedFetch;
  }
  activeCalls.add(call);
  try {
    const value = await task();
    return {
      value,
      issues: [...call.urls].map((url) => networkIssue(url)),
      failures: call.failures,
    };
  } finally {
    activeCalls.delete(call);
    if (activeCalls.size === 0 && globalThis.fetch === guardedFetch) {
      if (replacedFetch === undefined) {
        Reflect.deleteProperty(globalThis, 'fetch');
      } else {
        globalThis.fetch = replacedFetch;
      }
    }
  }
};

// =============================================================================
// KiCad footprints and models
// =============================================================================

type FootprintLibraryResult = {
  footprintCircuitJson: unknown[];
  cadModel?: { stepUrl: string };
};

/** The store records of the `kicad:` footprints outside the pack a bundle names, and of their STEP models. */
const kicadRecordPathsIn = async (code: string): Promise<string[]> => {
  const footprints = kicadFootprintsIn(code);
  if (footprints.length === 0) {
    return [];
  }
  const pack = await loadKicadPack();
  return Promise.all(
    footprints
      .filter(({ name }) => !pack.entry(name))
      .flatMap(({ footprint, model }) => [footprint, model])
      .map(async (url) => assetRecordPath(url)),
  );
};

// `kicad:Library/Footprint` resolves as @tscircuit/eval's resolver does from kicad-mod-cache, with the same STEP
// `cadModel`, so circuit JSON matches tscircuit's own: from the local pack (rendering swaps in the pack's GLB, see
// `resolveModels`), else from the footprint's `.kicad_mod` in the project's asset store, which downloads it once when
// the `parts` option is `online` (blueprint R7a). That host is mutable, so the stored bytes pin the footprint.
const resolveKicadFootprint = async (reference: string, store: AssetStore): Promise<FootprintLibraryResult> => {
  // KiCad writes `Library:Footprint`; kicad-mod-cache paths are `Library/Footprint`.
  const name = reference.replace(':', '/');
  const pack = await loadKicadPack();
  const entry = pack.entry(name);
  if (entry) {
    const footprint = await loadPackFootprint(entry, hostFetch);
    return {
      footprintCircuitJson: Array.isArray(footprint) ? footprint : [],
      cadModel: { stepUrl: `${kicadFootprintCacheUrl}/${name}.step` },
    };
  }
  const urls = kicadFootprintUrls(reference);
  if (!urls) {
    throw new Error(`"${reference}" is not a KiCad Library/Footprint name, so Tau does not download it.`);
  }
  const outcome = await store.lookup(urls.footprint, 'kicad-footprint');
  switch (outcome.kind) {
    case 'missing': {
      throw new Error(
        `KiCad footprint "${urls.name}" is not in Tau's KiCad pack or the project's asset store, and this host does not download parts.`,
      );
    }
    case 'failed': {
      throw new Error(
        `KiCad footprint "${urls.name}" could not be downloaded from ${new URL(urls.footprint).hostname}: ${causeText(outcome.reason)}.`,
      );
    }
    case 'stored': {
      const { parseKicadFootprint } = await import('#engine/kicad-footprint.js');
      return {
        footprintCircuitJson: parseKicadFootprint(new TextDecoder().decode(outcome.bytes)),
        cadModel: { stepUrl: urls.model },
      };
    }
  }
};

// `footprintFileParserMap.kicad_mod`: core hands a `.kicad_mod` footprint string here, a project reference as
// `/path` (it strips a leading `.`), else the URL as authored, which the offline guard serves or refuses.
const loadKicadFootprintFile = async (
  url: string,
  readProjectFile: ReadProjectFile,
): Promise<FootprintLibraryResult> => {
  const path = projectPathOfReference(url);
  let text: string;
  if (path === undefined) {
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`Failed to load the KiCad footprint ${url} (HTTP ${response.status}).`);
    }
    text = await response.text();
  } else {
    const bytes = await readProjectFile(path);
    if (!bytes) {
      throw new Error(`The KiCad footprint ${url} is not in the project.`);
    }
    text = new TextDecoder().decode(bytes);
  }
  const { parseKicadFootprint } = await import('#engine/kicad-footprint.js');
  return { footprintCircuitJson: parseKicadFootprint(text) };
};

// Transports may deliver the snapshot as any view or buffer; TextDecoder accepts either.
const toBufferSource = (value: unknown): ArrayBufferView | ArrayBuffer => {
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) {
    return value;
  }
  throw new TypeError('Invalid tscircuit serialized handle: expected UTF-8 circuit JSON bytes.');
};

// =============================================================================
// Artifact helpers
// =============================================================================

// `circuit-to-svg` emits `width`/`height` only; the SVG viewer fits by `viewBox`.
const withViewBox = (svg: string): string => {
  const rootTag = svg.slice(0, svg.indexOf('>'));
  if (rootTag.includes(' viewBox=')) {
    return svg;
  }
  const width = /\swidth="([\d.]+)"/.exec(rootTag)?.[1];
  const height = /\sheight="([\d.]+)"/.exec(rootTag)?.[1];
  return width !== undefined && height !== undefined
    ? svg.replace('<svg ', `<svg viewBox="0 0 ${width} ${height}" `)
    : svg;
};

/** The material of the feature edges, which tells them from the meshes' own primitives. */
const edgeMaterialName = 'tau-edge-material';

// Feature edges (30 degrees) for the given triangle primitives, as LINES beside each in its mesh.
const addFeatureEdges = (document: Document, primitives: readonly Primitive[]): void => {
  const edgeMaterial = document
    .createMaterial(edgeMaterialName)
    .setBaseColorFactor([...cadEdgeOverlayMaterialDefaults.baseColorFactor])
    .setMetallicFactor(cadEdgeOverlayMaterialDefaults.metallicFactor)
    .setRoughnessFactor(cadEdgeOverlayMaterialDefaults.roughnessFactor)
    .setDoubleSided(cadEdgeOverlayMaterialDefaults.doubleSided)
    .setAlphaMode(cadEdgeOverlayMaterialDefaults.alphaMode);
  for (const primitive of primitives) {
    const positions = primitive.getAttribute('POSITION')?.getArray();
    const indices = primitive.getIndices()?.getArray();
    if (primitive.getMode() !== Primitive.Mode['TRIANGLES'] || !(positions instanceof Float32Array)) {
      continue;
    }
    const edges = detectEdges(
      positions,
      indices instanceof Uint16Array || indices instanceof Uint32Array ? indices : undefined,
      30,
    );
    if (edges.positions.length === 0) {
      continue;
    }
    const lines = document
      .createPrimitive()
      .setMode(Primitive.Mode['LINES']!)
      .setMaterial(edgeMaterial)
      .setAttribute('POSITION', document.createAccessor('edge-positions').setType('VEC3').setArray(edges.positions));
    for (const parent of primitive.listParents()) {
      if (parent instanceof Mesh) {
        parent.addPrimitive(lines);
      }
    }
  }
};

const boundsOf = (node: Node): { min: number[]; max: number[] } | undefined => {
  const mesh = node.getMesh();
  if (!mesh) {
    return undefined;
  }
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const primitive of mesh.listPrimitives()) {
    const position = primitive.getAttribute('POSITION');
    if (!position) {
      continue;
    }
    const lo = position.getMin([]);
    const hi = position.getMax([]);
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis]!, lo[axis]!);
      max[axis] = Math.max(max[axis]!, hi[axis]!);
    }
  }
  return { min, max };
};

// The converter's board slab: the root mesh spanning a board's outline and thickness (the converter
// names it generically, so it is matched by size, not name).
const boardSlabTest = (circuitJson: CircuitElement[]): ((node: Node) => boolean) => {
  const boards = circuitJson.filter((element) => element.type === 'pcb_board');
  return (node) => {
    const bounds = boundsOf(node);
    if (!bounds) {
      return false;
    }
    const size = bounds.max.map((value, axis) => value - bounds.min[axis]!);
    return boards.some(
      (board) =>
        Math.abs((size[0] ?? 0) - (numberField(board, 'width') ?? Number.NaN)) < 0.5 &&
        Math.abs((size[2] ?? 0) - (numberField(board, 'height') ?? Number.NaN)) < 0.5 &&
        Math.abs((size[1] ?? 0) - (numberField(board, 'thickness') ?? 1.6)) < 0.2,
    );
  };
};

/** The name `circuit-json-to-gltf` gives the node of its own via barrels. */
const converterViaPlatingName = 'Via Plating';

// Swap the converter's untextured board slab for the layered presentation board, and give the
// component bodies presentation materials and markings.
const presentBoard = async (
  document: Document,
  scene: Scene | undefined,
  {
    circuitJson,
    appearances,
    input,
  }: {
    circuitJson: CircuitElement[];
    appearances: ReadonlyMap<string, PartAppearance>;
    input: readonly CircuitElement[];
  },
): Promise<{ board: Node | undefined; markings: Node[] }> => {
  const { buildPresentationBoard } = await import('#board-geometry.js');
  const { applyPartAppearances } = await import('#presentation-materials.js');
  const isBoardSlab = boardSlabTest(circuitJson);
  const slabMaterials = new Set<Material>();
  for (const node of scene?.listChildren() ?? []) {
    if (isBoardSlab(node)) {
      for (const primitive of node.getMesh()?.listPrimitives() ?? []) {
        const material = primitive.getMaterial();
        if (material) {
          slabMaterials.add(material);
        }
      }
      node.dispose();
    }
  }
  for (const material of slabMaterials) {
    material.dispose();
  }
  // The converter also lines some vias' drills with a tube of its own ("Via Plating"), core face to core face at the
  // drill's radius: hidden behind the presentation board's bore wall, coincident with the core's drilled wall, and
  // coloured as gold whatever the finish. The presentation board draws every plated bore itself.
  const viaPlating: Node[] = [];
  scene?.traverse((node) => {
    if (node.getName() === converterViaPlatingName) {
      viaPlating.push(node);
    }
  });
  for (const node of viaPlating) {
    const mesh = node.getMesh();
    const materials = new Set(mesh?.listPrimitives().map((primitive) => primitive.getMaterial()));
    for (const primitive of mesh?.listPrimitives() ?? []) {
      primitive.dispose();
    }
    mesh?.dispose();
    node.dispose();
    for (const material of materials) {
      // A material another primitive still uses stays.
      if (material && !material.listParents().some((parent) => parent instanceof Primitive)) {
        material.dispose();
      }
    }
  }
  const partNodes: Node[] = [];
  scene?.traverse((node) => {
    partNodes.push(node);
  });
  applyPartAppearances(document, partNodes, (name) => appearances.get(name));
  const markings: Node[] = [];
  if (scene) {
    const { addPartMarkings } = await import('#engine/markings.js');
    addPartMarkings(
      document,
      {
        addChild: (node) => {
          markings.push(node);
          return scene.addChild(node);
        },
      },
      {
        input,
        nodes: partNodes,
        authored: circuitJson,
      },
    );
  }
  const board = await buildPresentationBoard(document, circuitJson);
  if (board && scene) {
    scene.addChild(board);
  }
  return { board, markings };
};

/**
 * The presented board as a GLB of its own, in the converter's Y-up millimetres and with the default finish: everything
 * about it that takes long and that no view option changes. Each view and export reads it and applies its options
 * ({@link dressBoard}).
 */
type PresentedBoard = {
  readonly glb: Uint8Array<ArrayBuffer>;
  readonly byteLength: number;
  readonly hasEdges: boolean;
  /** The board's node and the markings' nodes, as indices into the document's nodes. */
  readonly board: number | undefined;
  readonly markings: ReadonlySet<number>;
  /** The conversion's issues. */
  readonly issues: KernelIssue[];
  /** What the conversion read outside the circuit, for {@link areInputsCurrent}. */
  readonly inputs: readonly ConversionInput[];
};

const boardIo = (): WebIO => new WebIO().registerExtensions(allExtensions);

const sceneOf = (document: Document): Scene | undefined =>
  document.getRoot().getDefaultScene() ?? document.getRoot().listScenes()[0];

const subtreeOf = (node: Node | undefined): Node[] => {
  const nodes: Node[] = [];
  node?.traverse((member) => {
    nodes.push(member);
  });
  return nodes;
};

// The part bodies and the board core (its outline and holes) get feature edges; copper, mask, finish, silkscreen and
// markings get none, as their outlines would be most of the lines and read as noise.
const addBoardEdges = (
  document: Document,
  { board, markings }: { board: Node | undefined; markings: readonly Node[] },
): void => {
  const plain = new Set([...subtreeOf(board), ...markings].map((node) => node.getMesh()));
  const meshes = document.getRoot().listMeshes();
  const parts = meshes.filter((mesh) => !plain.has(mesh)).flatMap((mesh) => mesh.listPrimitives());
  const core = (board ? subtreeOf(board) : [])
    .flatMap((node) => node.getMesh()?.listPrimitives() ?? [])
    .filter((primitive) => primitive.getMaterial()?.getName() === 'pcb-core');
  addFeatureEdges(document, [...parts, ...core]);
};

const presentedBoard = async (
  document: Document,
  {
    board,
    markings,
    ...rest
  }: Pick<PresentedBoard, 'hasEdges' | 'issues' | 'inputs'> & { board: Node | undefined; markings: readonly Node[] },
): Promise<PresentedBoard> => {
  const nodes = document.getRoot().listNodes();
  const glb = await writeGlb(boardIo(), document);
  const boardIndex = board ? nodes.indexOf(board) : -1;
  return {
    ...rest,
    glb,
    byteLength: glb.byteLength,
    board: boardIndex === -1 ? undefined : boardIndex,
    markings: new Set(markings.map((node) => nodes.indexOf(node))),
  };
};

/** Convert a circuit and present its board. */
const presentCircuit = async (
  circuitJson: CircuitElement[],
  { sources, includeEdges }: { sources: ModelSources; includeEdges: boolean },
): Promise<PresentedBoard> => {
  const { glb, issues, inputs, appearances, input } = await convertedGlb(circuitJson, sources);
  const { value: presented, issues: networkIssues } = await withOfflineFetch(async () => {
    const document = await boardIo().readBinary(glb);
    // Converter part bodies only: the presentation board below is built afterwards.
    markClosedMeshesSingleSided(document);
    const nodes = await presentBoard(document, sceneOf(document), { circuitJson, appearances, input });
    compactGeometry(document);
    if (includeEdges) {
      addBoardEdges(document, nodes);
    }
    return presentedBoard(document, { ...nodes, hasEdges: includeEdges, issues, inputs });
  });
  return { ...presented, issues: [...issues, ...networkIssues] };
};

/** Add the feature edges to a board presented without them. */
const withEdges = async (presented: PresentedBoard): Promise<PresentedBoard> => {
  const document = await boardIo().readBinary(presented.glb);
  const nodes = document.getRoot().listNodes();
  const named = {
    board: presented.board === undefined ? undefined : nodes[presented.board],
    markings: [...presented.markings].map((index) => nodes[index]!),
  };
  addBoardEdges(document, named);
  return presentedBoard(document, { ...named, hasEdges: true, issues: presented.issues, inputs: presented.inputs });
};

// Apply a request's options to the presented board and re-parent its Y-up millimetre scene under one node carrying the
// requested convention.
const dressBoard = async (
  presented: PresentedBoard,
  { coordinateSystem, unit }: GlbConvention,
  {
    circuitJson,
    options: { finish, markings = true },
    includeEdges,
  }: {
    circuitJson: CircuitElement[];
    options: BoardViewOptions;
    includeEdges: boolean;
  },
): Promise<{ content: Uint8Array<ArrayBuffer>; issues: KernelIssue[] }> => {
  const io = boardIo();
  const document = await io.readBinary(presented.glb);
  const scene = sceneOf(document);
  if (!scene) {
    return { content: new Uint8Array(presented.glb), issues: [] };
  }
  const nodes = document.getRoot().listNodes();
  const board = presented.board === undefined ? undefined : nodes[presented.board];
  if (board) {
    const { setBoardFinish } = await import('#board-geometry.js');
    setBoardFinish(board, finish);
  }
  const unusedMaterials = new Set<Material>();
  if (!markings) {
    for (const node of [...presented.markings].map((index) => nodes[index]!)) {
      const mesh = node.getMesh();
      for (const primitive of mesh?.listPrimitives() ?? []) {
        const material = primitive.getMaterial();
        if (material) {
          unusedMaterials.add(material);
        }
        primitive.dispose();
      }
      mesh?.dispose();
      node.dispose();
    }
  }
  if (presented.hasEdges && !includeEdges) {
    for (const material of document.getRoot().listMaterials()) {
      if (material.getName() === edgeMaterialName) {
        unusedMaterials.add(material);
        for (const lines of material.listParents().filter((parent) => parent instanceof Primitive)) {
          lines.dispose();
        }
      }
    }
  }
  if (unusedMaterials.size > 0) {
    for (const material of unusedMaterials) {
      material.dispose();
    }
    disposeUnusedAccessors(document);
  }
  const scale = unit.length === 'meter' ? millimetersToMeters : 1;
  const wrapper = document.createNode('tscircuit').setScale([scale, scale, scale]);
  if (coordinateSystem === 'z-up') {
    wrapper.setRotation(zUpRotation);
  }
  for (const child of scene.listChildren()) {
    // oxlint-disable-next-line unicorn/prefer-dom-node-remove -- gltf-transform scene graph, not the DOM
    scene.removeChild(child);
    wrapper.addChild(child);
  }
  scene.addChild(wrapper);
  // Every part and the board become components, and the board carries its electrical document (charter W2).
  const metadata = await import('#engine/electrical-model.js');
  const payload = metadata.attachElectricalMetadata(document, { circuitJson, producer, board });
  const content = new Uint8Array(await io.writeBinary(document));
  const problems = metadata.glbMetadataIssues(content, payload);
  if (problems.length === 0) {
    return { content, issues: [] };
  }
  // Fail soft (charter D9): the board ships without metadata a reader would reject.
  metadata.detachElectricalMetadata(document);
  return {
    content: new Uint8Array(await io.writeBinary(document)),
    issues: [
      {
        message: `The board's part and electrical metadata were left out: ${problems.slice(0, 5).join('; ')}.`,
        code: 'RUNTIME',
        type: 'runtime',
        severity: 'warning',
        details: { producer: 'tscircuit', kind: 'electrical-metadata', problems },
      },
    ],
  };
};

// Write a document and clear the converter's generated names (`Scene`, `Material_1`, `Box0`) at the Tau
// boundary, per the geometry naming policy.
const writeGlb = async (io: WebIO, document: Document): Promise<Uint8Array<ArrayBuffer>> =>
  normalizeGltfGeometryNames(new Uint8Array(await io.writeBinary(document)), {
    format: 'glb',
    rewriteLegacyGeneratedShapeNames: true,
    materialNamePolicy: 'clear-generated',
    materialNameSource: 'external-generated',
    sceneNamePolicy: 'clear-generated',
    sceneNameSource: 'external-generated',
  });

type ConverterOutput = {
  glb: Uint8Array<ArrayBuffer>;
  issues: KernelIssue[];
  /** Each part node's colour source, per-model material fixes and LED lens, by node (source component) name. */
  appearances: ReadonlyMap<string, PartAppearance>;
  /** The converter's input (circuit JSON after model resolution), which the part markings read. */
  input: readonly CircuitElement[];
};

/** A file or stored asset a conversion read, and what it found: the digest of its bytes, or why there were none. */
type ConversionInput = { readonly kind: 'project' | 'asset'; readonly reference: string; readonly found: string };

// How each part's materials should be read, from the converter input (after `resolveModels`): pack models,
// generic bodies and STEP models carry KiCad's palette as linear colours, user GLBs carry authored linear colours,
// and everything else (footprinter bodies, OBJ, STL) carries authored sRGB. LEDs add their lens colour.
const partAppearances = async (input: CircuitElement[]): Promise<Map<string, PartAppearance>> => {
  const pack = await loadKicadPack();
  const { kicadPalette, ledTint } = await import('#presentation-materials.js');
  const { resistorBandColors } = await import('#resistor-bands.js');
  const sources = new Map(
    input
      .filter((element) => element.type === 'source_component')
      .map((element) => [stringField(element, 'source_component_id'), element] as const),
  );
  const appearances = new Map<string, PartAppearance>();
  for (const element of input) {
    if (element.type !== 'cad_component') {
      continue;
    }
    const source = sources.get(stringField(element, 'source_component_id'));
    const name = source ? stringField(source, 'name') : undefined;
    if (!source || !name) {
      continue;
    }
    const isLed = stringField(source, 'ftype') === 'simple_led';
    // Core writes a `<led wavelength>` prop to the source component as `wave_length`.
    const wavelength: unknown = Reflect.get(source, 'wave_length') ?? Reflect.get(source, 'wavelength');
    const ledColor = isLed ? ledTint(Reflect.get(source, 'color'), wavelength) : undefined;
    const led = ledColor ? { ledColor } : {};
    const glb = stringField(element, 'model_glb_url') ?? stringField(element, 'model_gltf_url');
    if (glb?.startsWith(`${packModelScheme}generic/`)) {
      // A generic LED body is a white package; its upper half becomes the lens.
      appearances.set(name, {
        source: 'kicad',
        ...(isLed ? { lens: { color: kicadPalette['white body'], form: 'cap' }, ...led } : {}),
      });
    } else if (glb?.startsWith(packModelScheme)) {
      const { colorBands, ...appearance } = pack.ofModelUrl(glb)?.appearance ?? {};
      const resistance: unknown = Reflect.get(source, 'resistance');
      const bands =
        colorBands && stringField(source, 'ftype') === 'simple_resistor' && typeof resistance === 'number'
          ? resistorBandColors(resistance)
          : undefined;
      appearances.set(name, {
        source: 'kicad',
        ...appearance,
        ...(appearance.lens ? led : {}),
        ...(colorBands && bands ? { colorBands: { body: colorBands.body, bands } } : {}),
      });
    } else if (glb) {
      appearances.set(name, { source: 'linear' });
    } else if (stringField(element, 'model_step_url')) {
      appearances.set(name, { source: 'kicad' });
    } else {
      // An IC or transistor package's authored body: its mid-grey top reads as moulded epoxy.
      const moulded = /^simple_(?:chip|op_amp|transistor|mosfet)$/u.test(stringField(source, 'ftype') ?? '');
      appearances.set(name, {
        source: 'srgb',
        ...(moulded ? { moulded } : {}),
      });
    }
  }
  return appearances;
};

// The passed-on references whose model fails to convert on its own. A model can fetch and still not parse (a
// malformed glTF), which rejects the whole board without the guard seeing a failure; converting each passed-on
// model alone names the ones to replace, so the others keep their authored models.
const failingModels = async ({
  input,
  passThrough,
}: {
  readonly input: readonly CircuitElement[];
  readonly passThrough: ReadonlySet<string>;
}): Promise<string[]> => {
  const { convertCircuitJsonToGltf } = await import('#engine/gltf.js');
  const probes = new Map<string, CircuitElement>();
  for (const element of input) {
    const reference = element.type === 'cad_component' ? modelReferenceOf(element) : undefined;
    const url = reference === undefined ? undefined : normalizeModelUrl(reference.url);
    if (url !== undefined && passThrough.has(url) && !probes.has(url)) {
      probes.set(url, element);
    }
  }
  const failing = await Promise.all(
    [...probes].map(async ([url, element]) => {
      const probe = await withOfflineFetch(async () => {
        try {
          await convertCircuitJsonToGltf(asCircuitJson([element]), {
            format: 'glb',
            boardTextureResolution: 0,
          });
          return true;
        } catch {
          return false;
        }
      });
      return probe.value && !probe.failures.has(url) ? [] : [url];
    }),
  );
  return failing.flat();
};

// Footprint strings the converter drew no body for, kept for the life of the module so a later conversion gives
// their parts the generic body on its first pass. Learned from the converter's output only (see `partsWithoutBody`).
const bodilessFootprints = new Set<string>();

/**
 * The parts a conversion drew no body for: by `cad_component_id`, to give a generic body or to retry as failed; and
 * the parts whose checked model it placed off their copper, with their residuals in millimetres.
 */
type PartsWithoutBody = {
  readonly bodiless: ReadonlySet<string>;
  readonly failed: ReadonlySet<string>;
  readonly misaligned: ReadonlyMap<string, number>;
};

// The residual of each checked part (`alignmentChecked`) whose drawn model misses its own copper (`engine/alignment.ts`):
// its leads outside its drills or a pad without a contact. Only those parts' vertices are read. A part on a folded
// board, or one whose copper or mesh cannot be read, is not judged.
const misalignedParts = async (
  byId: ReadonlyMap<string, Node>,
  {
    circuitJson,
    input,
    alignmentChecked,
  }: {
    circuitJson: CircuitElement[];
    input: readonly ResolverElement[];
    alignmentChecked: ReadonlySet<string>;
  },
): Promise<Map<string, number>> => {
  const misaligned = new Map<string, number>();
  const checked = input.filter(
    (element) =>
      element.type === 'cad_component' &&
      alignmentChecked.has(stringField(element, 'cad_component_id') ?? '') &&
      Reflect.get(element, 'is_on_folded_board') !== true,
  );
  if (checked.length === 0) {
    return misaligned;
  }
  const { boardMeshOfNode, measureAlignment, partCopper } = await import('#engine/alignment.js');
  const board = circuitJson.find((element) => element.type === 'pcb_board');
  const thickness = (board && numberField(board, 'thickness')) ?? 1.6;
  const layers = new Map(
    circuitJson
      .filter((element) => element.type === 'pcb_component')
      .map((element) => [stringField(element, 'pcb_component_id'), stringField(element, 'layer')] as const),
  );
  for (const element of checked) {
    const id = stringField(element, 'cad_component_id') ?? '';
    const pcbComponentId = stringField(element, 'pcb_component_id');
    const node = byId.get(id);
    const copper =
      pcbComponentId === undefined
        ? undefined
        : partCopper(circuitJson.filter((part) => stringField(part, 'pcb_component_id') === pcbComponentId));
    if (!node || !copper) {
      continue;
    }
    const position: unknown = Reflect.get(element, 'position');
    const bottom = layers.get(pcbComponentId) === 'bottom';
    const surface =
      isRecordObject(position) && typeof position['z'] === 'number'
        ? position['z']
        : (bottom ? -thickness : thickness) / 2;
    const alignment = measureAlignment(boardMeshOfNode(node), copper, {
      surface,
      inward: bottom ? 1 : -1,
      thickness,
    });
    if (alignment.rule !== 'unjudged' && !alignment.aligned) {
      misaligned.set(id, alignment.residual);
    }
  }
  return misaligned;
};

// A part body the converter drew from nothing: when a model it was handed does not load (a GLB or STEP it cannot
// read), it draws one translucent box (`createBoxMesh`) in the part's place. A model the part asked to show
// translucent is not one, and neither is a loaded model whose own materials are translucent. The box is told apart by
// both marks the converter gives a meshless part (circuit-json-to-gltf `addMaterialFromColor` with `makeTransparent`):
// its material (blended, alpha 0.5, metalness 0.05, roughness 0.95, untextured) and its geometry (a single primitive
// whose vertices are exactly the eight corners of its bounds). A loaded model keeps its own materials.
const meshlessMaterial = {
  alpha: 0.5,
  metallic: 0.05,
  roughness: 0.95,
} as const;
const isUnloadedModelBox = (node: Node): boolean => {
  const primitives = node.getMesh()?.listPrimitives() ?? [];
  const [primitive] = primitives;
  const material = primitive?.getMaterial();
  const position = primitive?.getAttribute('POSITION');
  if (
    primitives.length !== 1 ||
    !material ||
    !position ||
    material.getAlphaMode() !== 'BLEND' ||
    material.getAlpha() !== meshlessMaterial.alpha ||
    material.getMetallicFactor() !== meshlessMaterial.metallic ||
    material.getRoughnessFactor() !== meshlessMaterial.roughness ||
    material.getBaseColorTexture() !== null
  ) {
    return false;
  }
  const min = position.getMin([]);
  const max = position.getMax([]);
  const corners = new Set<string>();
  const vertex: number[] = [];
  for (let index = 0; index < position.getCount(); index++) {
    position.getElement(index, vertex);
    if (vertex.some((value, axis) => value !== min[axis] && value !== max[axis])) {
      return false;
    }
    corners.add(vertex.join(','));
  }
  return corners.size === 8;
};

// The converter's part nodes: by the `cad_component_id` each carries in `extras.tscircuit`, else counted by name.
const partNodesOf = (document: Document): { byId: Map<string, Node>; byName: Map<string, number> } => {
  const byId = new Map<string, Node>();
  const byName = new Map<string, number>();
  for (const node of document.getRoot().listNodes()) {
    const metadata: unknown = node.getMesh() ? Reflect.get(node.getExtras(), 'tscircuit') : undefined;
    const id: unknown = isRecordObject(metadata) ? metadata['cad_component_id'] : undefined;
    if (typeof id === 'string') {
      byId.set(id, node);
    } else if (node.getMesh()) {
      byName.set(node.getName(), (byName.get(node.getName()) ?? 0) + 1);
    }
  }
  return { byId, byName };
};

// Whether a part with no node is one the converter was to draw from its footprint string alone (no model, no JSCAD)
// and is not copper only: its kind has a body (`genericBodyOf`) and it is more than one lone pad or hole.
const takesGenericBody = (
  element: ResolverElement,
  {
    circuitJson,
    ftype,
    genericBodyOf,
  }: {
    circuitJson: CircuitElement[];
    ftype: string | undefined;
    genericBodyOf: typeof GenericBodyEngine.genericBodyOf;
  },
): boolean => {
  const pcbComponentId = stringField(element, 'pcb_component_id');
  if (
    pcbComponentId === undefined ||
    modelReferenceOf(element) !== undefined ||
    Boolean(Reflect.get(element, 'model_jscad'))
  ) {
    return false;
  }
  const own = circuitJson.filter((part) => stringField(part, 'pcb_component_id') === pcbComponentId);
  const copper = own.filter((part) => part.type === 'pcb_smtpad' || part.type === 'pcb_plated_hole').length;
  const lonePad = copper <= 1 && !own.some((part) => part.type.startsWith('pcb_courtyard'));
  return !lonePad && genericBodyOf(circuitJson, pcbComponentId, { ftype }) !== undefined;
};

// Compare the converter's part nodes with the circuit's `cad_component`s; a node without a `cad_component_id` counts
// for one part of its name, so parts sharing a name are counted, not merged. A part with no node that
// `takesGenericBody` is bodiless (and its footprint string is remembered); a part whose passed-on model did not load
// (no node, or the converter's translucent box) is failed, so the resolver gives it a placeholder.
const partsWithoutBody = async (
  glb: Uint8Array<ArrayBuffer>,
  {
    circuitJson,
    input,
    passThrough,
    alignmentChecked,
  }: {
    circuitJson: CircuitElement[];
    input: readonly ResolverElement[];
    passThrough: ReadonlySet<string>;
    alignmentChecked: ReadonlySet<string>;
  },
): Promise<PartsWithoutBody> => {
  const { byId, byName } = partNodesOf(await new WebIO().registerExtensions(allExtensions).readBinary(glb));
  const sources = new Map(
    circuitJson
      .filter((element) => element.type === 'source_component')
      .map((element) => [stringField(element, 'source_component_id'), element] as const),
  );
  const { genericBodyOf } = await import('#engine/generic-body.js');
  const bodiless = new Set<string>();
  const failed = new Set<string>();
  for (const element of input.filter((candidate) => candidate.type === 'cad_component')) {
    const id = stringField(element, 'cad_component_id') ?? '';
    const source = sources.get(stringField(element, 'source_component_id'));
    const name = (source && stringField(source, 'name')) ?? '';
    const node = byId.get(id);
    const sameName = byName.get(name) ?? 0;
    const reference = modelReferenceOf(element);
    const url = reference ? normalizeModelUrl(reference.url) : undefined;
    const passedOn = url !== undefined && passThrough.has(url);
    if (node !== undefined || sameName > 0) {
      if (!node) {
        byName.set(name, sameName - 1);
      } else if (passedOn && Reflect.get(element, 'show_as_translucent_model') !== true && isUnloadedModelBox(node)) {
        failed.add(url);
      }
      continue;
    }
    const footprint = stringField(element, 'footprinter_string');
    if (passedOn) {
      failed.add(url);
    } else if (
      footprint &&
      takesGenericBody(element, {
        circuitJson,
        ftype: source && stringField(source, 'ftype'),
        genericBodyOf,
      })
    ) {
      bodiless.add(id);
      bodilessFootprints.add(footprint);
    }
  }
  // A model that did not load is the converter's box, not the model: it is retried, not judged.
  const loaded = new Set(
    [...alignmentChecked].filter((id) => {
      const element = input.find((candidate) => stringField(candidate, 'cad_component_id') === id);
      const reference = element && modelReferenceOf(element);
      return !(reference && failed.has(normalizeModelUrl(reference.url)));
    }),
  );
  const misaligned = await misalignedParts(byId, {
    circuitJson,
    input,
    alignmentChecked: loaded,
  });
  return { bodiless, failed, misaligned };
};

// The parts whose footprint string an earlier conversion drew no body for.
const knownBodiless = (circuitJson: readonly CircuitElement[]): Set<string> =>
  new Set(
    circuitJson.flatMap((element) => {
      const footprint = element.type === 'cad_component' ? stringField(element, 'footprinter_string') : undefined;
      const id = stringField(element, 'cad_component_id');
      return footprint !== undefined && id !== undefined && bodilessFootprints.has(footprint) ? [id] : [];
    }),
  );

// Convert with every model reference made local by the resolver. A reference the resolver passed on (the `data:` URL
// of an authored, project or stored model) can still fail: the converter drops a failed GLB or STEP silently and rejects the
// whole board on a failed OBJ, STL or glTF. So a conversion in which one failed runs again with the failed
// references as placeholder bodies. When the converter rejected without the guard seeing a failure, each passed-on
// model is converted alone to find the failing ones (all of them, if none fails alone); each retry has strictly
// fewer passed-on references, so the recursion ends. After a conversion succeeds, a part it drew no body for
// (`partsWithoutBody`) is converted once more as a generic body or a placeholder, each with a warning; the sets only
// grow, so that recursion ends too.
const convert = async (
  circuitJson: CircuitElement[],
  {
    store,
    readProjectFile,
    failed = new Set(),
    bodiless = knownBodiless(circuitJson),
    misaligned = new Map(),
  }: {
    store: AssetStore;
    readProjectFile: ReadProjectFile | undefined;
    failed?: ReadonlySet<string>;
    bodiless?: ReadonlySet<string>;
    misaligned?: ReadonlyMap<string, number>;
  },
): Promise<ConverterOutput> => {
  const { convertCircuitJsonToGltf } = await import('#engine/gltf.js');
  const attempt = await withOfflineFetch(async () => {
    const resolved = await resolveModels(circuitJson, {
      isAdmittedUrl: isAdmittedModelUrl,
      fetchAsset: hostFetch,
      storedModel: async ({ url }) => store.lookup(url),
      ...(readProjectFile ? { readProjectFile } : {}),
      failed,
      bodiless,
      misaligned,
    });
    try {
      // The converter never rasterizes a board texture: the presentation board is layer geometry.
      const glb = await convertCircuitJsonToGltf(asCircuitJson(resolved.input), {
        format: 'glb',
        boardTextureResolution: 0,
      });
      // Read inside the trap too: the GLB reader may try to fetch a resource the GLB names.
      const missing =
        glb instanceof ArrayBuffer
          ? await partsWithoutBody(new Uint8Array(glb), {
              circuitJson,
              ...resolved,
            })
          : undefined;
      return { resolved, glb, missing, error: undefined };
    } catch (error) {
      return { resolved, glb: undefined, missing: undefined, error };
    }
  });
  const { resolved, glb, missing, error } = attempt.value;
  const failures = [...resolved.passThrough].filter((url) => attempt.failures.has(url));
  let retry = failures;
  if (failures.length === 0 && error !== undefined && resolved.passThrough.size > 0) {
    const failing = await failingModels(resolved);
    retry = failing.length > 0 ? failing : [...resolved.passThrough];
  }
  if (retry.length > 0) {
    return convert(circuitJson, {
      store,
      readProjectFile,
      failed: new Set([...failed, ...retry]),
      bodiless,
      misaligned,
    });
  }
  if (error !== undefined) {
    throw error instanceof Error ? error : new Error('circuit-json-to-gltf failed without an error object.');
  }
  if (!(glb instanceof ArrayBuffer) || !missing) {
    throw new TypeError('circuit-json-to-gltf did not return binary GLB bytes.');
  }
  const newlyBodiless = [...missing.bodiless].filter((id) => !bodiless.has(id));
  const newlyFailed = [...missing.failed].filter((url) => !failed.has(url));
  const newlyMisaligned = [...missing.misaligned].filter(([id]) => !misaligned.has(id));
  if (newlyBodiless.length > 0 || newlyFailed.length > 0 || newlyMisaligned.length > 0) {
    return convert(circuitJson, {
      store,
      readProjectFile,
      failed: new Set([...failed, ...newlyFailed]),
      bodiless: new Set([...bodiless, ...newlyBodiless]),
      misaligned: new Map([...misaligned, ...newlyMisaligned]),
    });
  }
  // The resolver names each model it replaced once, by part; the trap does not repeat those URLs.
  const networkIssues = attempt.issues.filter((issue) => {
    const url: unknown = isRecordObject(issue.details) ? issue.details['url'] : undefined;
    return typeof url !== 'string' || !resolved.reported.has(normalizeModelUrl(url));
  });
  return {
    glb: new Uint8Array(glb),
    issues: [...resolved.issues, ...networkIssues],
    appearances: await partAppearances(resolved.input),
    input: resolved.input,
  };
};

/** Where a board conversion reads models from: the project, its asset store, and whether the store downloads. */
type ModelSources = {
  readonly acquire: boolean;
  readonly runtime: Pick<KernelServices, 'filesystem' | 'signal' | 'tracer'>;
};

const hasDownloadFailure = ({ issues }: Pick<ConverterOutput, 'issues'>): boolean =>
  issues.some((issue) => isRecordObject(issue.details) && issue.details['cause'] !== undefined);

const projectInput = async (
  reference: string,
  bytes: Uint8Array<ArrayBuffer> | undefined,
): Promise<ConversionInput> => ({
  kind: 'project',
  reference,
  found: bytes ? await sha256Bytes(bytes) : 'missing',
});

const assetInput = async (reference: string, outcome: AssetOutcome): Promise<ConversionInput> => ({
  kind: 'asset',
  reference,
  found: outcome.kind === 'stored' ? await sha256Bytes(outcome.bytes) : outcome.kind,
});

const modelStore = ({ acquire, runtime }: ModelSources): AssetStore =>
  createAssetStore({
    filesystem: runtime.filesystem,
    acquire,
    fetch: hostFetch,
    signal: runtime.signal,
    tracer: runtime.tracer,
  });

const convertedGlb = async (
  circuitJson: CircuitElement[],
  sources: ModelSources,
): Promise<ConverterOutput & { inputs: ConversionInput[] }> => {
  const store = modelStore(sources);
  const readProjectFile = projectFileReader(sources.runtime.filesystem);
  const inputs = new Map<string, ConversionInput>();
  try {
    const converted = await convert(circuitJson, {
      store: {
        ...store,
        async lookup(url, kind) {
          const outcome = await store.lookup(url, kind);
          inputs.set(`asset ${url}`, await assetInput(url, outcome));
          return outcome;
        },
      },
      async readProjectFile(path) {
        const bytes = await readProjectFile(path);
        inputs.set(`project ${path}`, await projectInput(path, bytes));
        return bytes;
      },
    });
    return { ...converted, inputs: [...inputs.values()] };
  } finally {
    store.report();
  }
};

// Whether everything a conversion read outside the circuit still reads the same. A build's key covers a project
// model's bytes, so this only decides whether another build of an equal circuit may use the board.
const areInputsCurrent = async (inputs: readonly ConversionInput[], sources: ModelSources): Promise<boolean> => {
  if (inputs.length === 0) {
    return true;
  }
  const store = modelStore(sources);
  const readProjectFile = projectFileReader(sources.runtime.filesystem);
  try {
    const current = await Promise.all(
      inputs.map(async ({ kind, reference }) =>
        kind === 'project'
          ? projectInput(reference, await readProjectFile(reference))
          : assetInput(reference, await store.lookup(reference)),
      ),
    );
    return current.every(({ found }, index) => found === inputs[index]!.found);
  } finally {
    store.report();
  }
};

/** The presented boards a kernel holds: three of the densest board measured, without limit on small ones. */
const presentedBoardBudget = 128 * 1024 * 1024;

/** The drawings a kernel holds: about ten of the densest board measured. */
const drawingBudget = 16 * 1024 * 1024;

/** A view's SVG before anything that changes with the values and the diagnostics, and the issues of drawing it. */
type Drawing = { readonly svg: string; readonly issues: KernelIssue[]; readonly byteLength: number };

type ContextStages = {
  readonly boards: StageCache<PresentedBoard>;
  /** The boards known to be current for an evaluation. */
  readonly checkedBoards: WeakMap<CircuitElement[], WeakSet<PresentedBoard>>;
  readonly drawings: StageCache<Drawing>;
  /** What each stage reads of a settled circuit, and its key, as long as the evaluation lives. */
  readonly inputs: WeakMap<CircuitElement[], Map<CircuitStage, Promise<StageInput>>>;
};

/** What a stage reads of a circuit, and its digest: equal for circuits the stage cannot tell apart. */
type StageInput = { readonly elements: CircuitElement[]; readonly digest: string };

// Each kernel context's stages go with it.
const contextStages = new WeakMap<TscircuitContext, ContextStages>();

const stagesOf = (context: TscircuitContext): ContextStages => {
  const stages = contextStages.get(context) ?? {
    boards: new StageCache<PresentedBoard>(presentedBoardBudget),
    checkedBoards: new WeakMap(),
    drawings: new StageCache<Drawing>(drawingBudget),
    inputs: new WeakMap(),
  };
  contextStages.set(context, stages);
  return stages;
};

// A stage depends on what it reads of the circuit's content alone (`engine/view-inputs.ts`), so an edit that leaves
// that as it was (a comment, the schematic, a capacitor's value, a parameter nothing reads) finds the stage under the
// same key. The diagnostics, whose text numbers each render, and the values reach a view only with its electrical
// document, which is written anew.
const stageInputOf = async (
  { inputs }: ContextStages,
  stage: CircuitStage,
  circuitJson: CircuitElement[],
): Promise<StageInput> => {
  const known = inputs.get(circuitJson) ?? new Map<CircuitStage, Promise<StageInput>>();
  inputs.set(circuitJson, known);
  let input = known.get(stage);
  if (!input) {
    input = (async () => {
      const { stageInput } = await import('#engine/view-inputs.js');
      const elements = stageInput(stage, circuitJson);
      return { elements, digest: await sha256String(JSON.stringify(elements)) };
    })();
    known.set(stage, input);
  }
  return input;
};

/** A view's drawing of what it reads of a circuit, from the context's memory when it holds it. */
const drawingOf = async (
  circuitJson: CircuitElement[],
  {
    context,
    stage,
    options,
    draw,
  }: {
    context: TscircuitContext;
    stage: Exclude<CircuitStage, 'board'>;
    options: Readonly<Record<string, unknown>>;
    draw: (elements: CircuitElement[]) => Promise<Omit<Drawing, 'byteLength'>>;
  },
): Promise<Drawing> => {
  const stages = stagesOf(context);
  const { elements, digest } = await stageInputOf(stages, stage, circuitJson);
  return stages.drawings.reuse(`${stage}/${digest}/${JSON.stringify(options)}`, async () => {
    // A converter may sort the array it is given.
    const { svg, issues } = await draw([...elements]);
    return { svg, issues, byteLength: 2 * svg.length };
  });
};

/**
 * The presented board of a circuit, from the context's memory when it holds it. A conversion in which a download
 * failed is not kept, so the next render tries again (blueprint R17); a store miss is kept, because the store records a
 * bundle names are build dependencies, and a record arriving makes a new evaluation.
 */
const presentedBoardOf = async (
  circuitJson: CircuitElement[],
  { context, runtime, includeEdges }: { context: TscircuitContext; runtime: KernelServices; includeEdges: boolean },
): Promise<PresentedBoard> => {
  const stages = stagesOf(context);
  const { boards, checkedBoards } = stages;
  const { elements, digest } = await stageInputOf(stages, 'board', circuitJson);
  const checked = checkedBoards.get(circuitJson) ?? new WeakSet();
  checkedBoards.set(circuitJson, checked);
  const sources: ModelSources = { acquire: context.acquire, runtime };
  const held = boards.get(digest);
  let presented: PresentedBoard | undefined;
  if (held) {
    // Another request's conversion may be cancelled or fail with it: this one then converts for itself.
    presented = await held.catch(() => undefined);
    if (presented && !checked.has(presented) && !(await areInputsCurrent(presented.inputs, sources))) {
      presented = undefined;
    }
  }
  if (!presented || (includeEdges && !presented.hasEdges)) {
    const base = presented;
    const next = await boards.set(digest, async () =>
      base ? withEdges(base) : presentCircuit(elements, { sources, includeEdges }),
    );
    presented = next;
    if (hasDownloadFailure(next)) {
      boards.forget(digest, next);
    }
  }
  checked.add(presented);
  return presented;
};

// One GLB path for render and export (charter D6, D8).
const circuitJsonToGlb = async (
  circuitJson: CircuitElement[],
  convention: GlbConvention,
  {
    includeEdges = false,
    context,
    runtime,
    ...options
  }: BoardViewOptions & {
    includeEdges?: boolean | undefined;
    context: TscircuitContext;
    runtime: KernelServices;
  },
): Promise<{ content: Uint8Array<ArrayBuffer>; issues: KernelIssue[] }> => {
  const presented = await presentedBoardOf(circuitJson, { context, runtime, includeEdges });
  const { value: dressed, issues } = await withOfflineFetch(async () =>
    dressBoard(presented, convention, { circuitJson, options, includeEdges }),
  );
  return { content: dressed.content, issues: [...presented.issues, ...issues, ...dressed.issues] };
};

const textExportFile = (format: 'csv' | 'txt' | 'json', name: string, text: string) =>
  createExportFile(format, name, new TextEncoder().encode(text));

// =============================================================================
// Evaluation
// =============================================================================

class TscircuitBuildError extends Error {
  public readonly issues: KernelIssue[];
  public constructor(issues: KernelIssue[]) {
    super(issues.map((issue) => issue.message).join('; '));
    this.issues = issues;
  }
}

type SettledCircuit = RenderedCircuit & { readonly networkIssues: KernelIssue[] };

// Run an evaluated module's code and settle its circuit, or the half of it `scope` names. The code runs again for the
// other half, so a kernel that restored the handle elsewhere can settle it too.
const settleCircuit = async (
  { entryPath, code, parameters }: CircuitSource,
  {
    runtime,
    context,
    scope,
    sourceMap,
  }: {
    runtime: KernelServices;
    context: TscircuitContext;
    scope: CircuitScope;
    sourceMap: string | undefined;
  },
): Promise<SettledCircuit> => {
  const executeResult = await runtime.execute(code);
  if (!executeResult.success) {
    throw new TscircuitBuildError(enrichIssueLocation(executeResult.issues, toVmEntryPath(entryPath)));
  }
  // `kicad:` footprints come from the store before core places their pads: footprints shape the circuit, so unlike
  // 3D models they cannot wait for the board view. The store reaches only the admitted `.kicad_mod` URLs, through the
  // host's own `fetch`; the trap still refuses every other request.
  const store = createAssetStore({
    filesystem: runtime.filesystem,
    acquire: context.acquire,
    fetch: hostFetch,
    signal: runtime.signal,
    tracer: runtime.tracer,
  });
  try {
    const { value, issues } = await withOfflineFetch(async () =>
      context.renderCircuit(executeResult.value, parameters, {
        readProjectFile: projectFileReader(runtime.filesystem),
        store,
        scope,
      }),
    );
    return { ...value, networkIssues: issues };
  } catch (error) {
    const stackFrames = parseStackTrace(error, {
      classifyFrame: createFrameClassifier(),
      sourceMap,
      resolveSourcePath,
      lastEntryName: executeResult.entryUrl,
    });
    const location = deriveLocationFromFrames(stackFrames, sourceMap, resolveSourcePath);
    throw new TscircuitBuildError([
      {
        message: error instanceof Error ? error.message : String(error),
        code: 'RUNTIME',
        type: 'runtime',
        severity: 'error',
        stackFrames,
        location,
      },
    ]);
  } finally {
    store.report();
  }
};

const isCircuitSource = (value: unknown): value is CircuitSource =>
  isRecordObject(value) &&
  typeof value['entryPath'] === 'string' &&
  typeof value['code'] === 'string' &&
  isRecordObject(value['parameters']);

// The circuits joined with their schematics, as long as their handles live.
const wholeCircuits = new WeakMap<TscircuitNativeHandle, Promise<CircuitElement[]>>();

/**
 * A handle's circuit JSON with its schematic arranged, wired and checked, settled on first use. A module whose second
 * run makes another circuit (random or timed code) has no half to join, so that run settles whole.
 */
const wholeCircuit = async (
  handle: TscircuitNativeHandle,
  { runtime, context }: { runtime: KernelServices; context: TscircuitContext },
): Promise<CircuitElement[]> => {
  const { circuitJson, source } = handle;
  if (!source) {
    return circuitJson;
  }
  let whole = wholeCircuits.get(handle);
  if (!whole) {
    whole = (async () => {
      const settle = async (scope: CircuitScope): Promise<CircuitElement[]> => {
        const settled = await settleCircuit(source, { runtime, context, scope, sourceMap: undefined });
        return canonicalModelReferences(settled.circuitJson);
      };
      return joinHalves(circuitJson, await settle('schematic')) ?? settle('all');
    })();
    wholeCircuits.set(handle, whole);
  }
  try {
    return await whole;
  } catch (error) {
    // A failed or cancelled run is not kept, so the next request tries again.
    if (wholeCircuits.get(handle) === whole) {
      wholeCircuits.delete(handle);
    }
    throw error;
  }
};

/** The issues of a whole circuit that its evaluation, which left the schematic out, did not report. */
const schematicIssues = (whole: readonly CircuitElement[], evaluated: readonly CircuitElement[]): KernelIssue[] => {
  // Core quotes a component with the number of its render (`<chip#12 name=".U1" />`), which differs between runs.
  const textOf = ({ message }: KernelIssue): string => message.replaceAll(/#\d+/gu, '');
  const reported = new Set(collectCircuitIssues(evaluated).map((issue) => textOf(issue)));
  return collectCircuitIssues(whole).filter((issue) => !reported.has(textOf(issue)));
};

// =============================================================================
// Kernel module definition
// =============================================================================

/** @public */
export const tscircuitKernel = defineKernel({
  id: 'tscircuit',
  extensions: ['tsx', 'jsx'],
  builtinModuleNames: ['tscircuit', '@tscircuit/core'],
  // Resolves through the bundler and reads model sources only as bundle output.
  sourceIdentity: 'bundle',
  builtinPackages: {
    tscircuit: corePackage,
    '@tscircuit/core': corePackage,
    '@tscircuit/props': propsPackage,
    react: reactPackage,
    'react-dom': { name: 'react-dom', version: reactPackage.version },
    // The published core requires wildcard peers. Projects own the same exact versions as the vendored engine.
    '@tscircuit/cableprinter': {
      name: '@tscircuit/cableprinter',
      version: '0.0.6',
    },
    '@tscircuit/capacity-autorouter': {
      name: '@tscircuit/capacity-autorouter',
      version: '0.0.1165',
    },
    '@tscircuit/checks': { name: '@tscircuit/checks', version: '0.0.285' },
    '@tscircuit/circuit-json-util': {
      name: '@tscircuit/circuit-json-util',
      version: '0.0.135',
    },
    '@tscircuit/create-fdm-enclosure': {
      name: '@tscircuit/create-fdm-enclosure',
      version: '0.0.7',
    },
    '@tscircuit/footprinter': {
      name: '@tscircuit/footprinter',
      version: '0.0.451',
    },
    '@tscircuit/infgrid-ijump-astar': {
      name: '@tscircuit/infgrid-ijump-astar',
      version: '0.0.35',
    },
    '@tscircuit/manifold-2d': {
      name: '@tscircuit/manifold-2d',
      version: '0.0.8',
    },
    '@tscircuit/math-utils': {
      name: '@tscircuit/math-utils',
      version: '0.0.39',
    },
    '@tscircuit/modelprinter': {
      name: '@tscircuit/modelprinter',
      version: '0.0.37',
    },
    '@tscircuit/schematic-match-adapt': {
      name: '@tscircuit/schematic-match-adapt',
      version: '0.0.22',
    },
    'circuit-json-to-bpc': { name: 'circuit-json-to-bpc', version: '0.0.14' },
    'bpc-graph': { name: 'bpc-graph', version: '0.0.67' },
    '@tscircuit/matchpack': {
      name: '@tscircuit/matchpack',
      version: '0.0.100',
    },
    'circuit-json': { name: 'circuit-json', version: '0.0.567' },
    'circuit-json-to-connectivity-map': {
      name: 'circuit-json-to-connectivity-map',
      version: '0.0.38',
    },
    'circuit-json-to-spice': {
      name: 'circuit-json-to-spice',
      version: '0.0.52',
    },
    'schematic-symbols': { name: 'schematic-symbols', version: '0.0.252' },
    spicets: { name: 'spicets', version: '0.0.6' },
    typescript: { name: 'typescript', version: '5.9.3' },
    '@tscircuit/soup-util': { name: '@tscircuit/soup-util', version: '0.0.41' },
    // These runtime imports are incorrectly declared as dev dependencies by the published core.
    '@tscircuit/copper-pour-solver': {
      name: '@tscircuit/copper-pour-solver',
      version: '0.0.74',
    },
    '@tscircuit/image-utils': {
      name: '@tscircuit/image-utils',
      version: '0.0.10',
    },
    '@tscircuit/infer-cable-insertion-point': {
      name: '@tscircuit/infer-cable-insertion-point',
      version: '0.0.5',
    },
    '@tscircuit/miniflex': { name: '@tscircuit/miniflex', version: '0.0.4' },
    '@tscircuit/solver-utils': {
      name: '@tscircuit/solver-utils',
      version: '0.0.21',
    },
    'calculate-elbow': { name: 'calculate-elbow', version: '0.0.13' },
    'circuit-json-to-gltf': {
      name: 'circuit-json-to-gltf',
      version: '0.0.169',
    },
    earcut: { name: 'earcut', version: '3.2.4' },
    'graphics-debug': { name: 'graphics-debug', version: '0.0.100' },
    minicssgrid: { name: 'minicssgrid', version: '0.0.9' },
    spicey: { name: 'spicey', version: '0.0.14' },
    debug: { name: 'debug', version: '4.4.3' },
    flatbush: { name: 'flatbush', version: '4.6.2' },
  },
  // Models and `kicad:` footprints are downloaded from tscircuit's hosts into the project's asset store (`asset-store.ts`).
  permissions: {
    network: assetHosts.map((host) => `https://${host}`),
    filesystemWrite: true,
  },
  name: 'TscircuitKernel',
  // 1.7: models on tscircuit's model CDN render from the project's asset store, downloaded once by default.
  // 1.7.1: silkscreen sits one ink thickness above the mask beneath it, over laminate and over copper.
  // 1.8: `kicad:` footprints outside the pack place their pads from the project's asset store, downloaded once.
  // 1.9: a part the converter draws no body for gets the generic body or a placeholder, with a warning.
  // 1.10: KiCad models sit in their footprint's frame, every model names its origin, and a KiCad or downloaded model
  // that misses its part's copper gets the placeholder body with a `model-misaligned` warning.
  // 1.12: IC and module bodies carry their part number and a pin-1 dot (the `markings` option), and an authored IC
  // package's grey body is moulded black epoxy with tin terminals.
  // 1.13: the 3D board's mask conforms over the copper with a bevelled edge, tents vias and tones its colour by its
  // translucency, and the FR-4 core shows its own colour at the board's edge.
  // 1.14: silkscreen text on the 3D board and in the PCB view is drawn from the same stroke font, laid out as
  // tscircuit's Gerber exporter plots it, with its curves refined; board and marking walls shade smoothly.
  // 1.15: the PCB view draws the whole board: its edge on a neutral surround, either side (the bottom seen from below),
  // one copper layer, courtyards, fabrication notes and paste on request, and pin numbers that contrast with their pads.
  // 1.16: a board's silkscreen is checked, with a positioned warning for each label over an exposed pad, overlapping
  // labels, small or thin text, upside-down text, characters the stroke font lacks and parts without a designator.
  // 1.16.1: the PCB view declares physical stroke widths, so traces, outlines and silkscreen scale with zoom.
  // 1.17: the 3D board draws only its outer copper; the mask's colour over copper and over a via's drill is derived from
  // its colour by an absorbing layer model under a satin coat, vias are tented over an open drill, silkscreen lies on the
  // mask's relief, and the `green` preset is #22521f.
  // 1.18: the mask over laminate is one surface with the mask over copper, joined at the copper's outline with no hidden
  // wall there, and the mask's underside lies inside the mask, so the viewer's depth bias no longer shows a jagged line
  // along each trace's foot.
  // 1.19: a mask's scattering is inferred from its colour, so the titanium white mask hides copper and the translucent
  // `yellow` preset (#a08307) shows it; every mask has a satin coat.
  // 1.20: a board also exports its Gerber and Excellon drill files as one zip (`gerber`) and its pick-and-place CSV
  // (`pnp`), both from tscircuit's own exporters; the drill files cover boards of up to ten copper layers.
  // 1.21: a board adds the `assembly` view: one side's part outlines, pin-1 marks, designators and values, in the PCB
  // view's colours and scale, the bottom seen from below.
  // 1.22: the 3D board carries `TAU_cad_topology` (one component per designator and one for the board, ids from the
  // designator) and `TAU_electrical` (nets, pads, traces, vias, pours, layers and check markers, bound to the board node);
  // board primitives declare their electrical role and side.
  // 1.23: the PCB view carries the same electrical document as a metadata block, names its side and board on the root
  // and every drawn element's layer (`data-tau-layer`); the document lists every layer a view can draw.
  // 1.23.2: circular arcs (pour edges with a bulge, large circles and corners) are traced to 5 µm.
  // 1.24: a circuit with parts adds the `breadboard` view: its through-hole twin built on BB830 (or BB400) breadboards
  // from above at true size, every leg in a hole, jumper wires joining each net, the supply beside the board.
  // 1.24.1: the PCB and assembly views' `side` is annotated `x-tau-role: board-side` for the viewer's Flip, and the PCB
  // view's `layer` option is deprecated in favour of the viewer's Layers section.
  // 1.24.2: the breadboard view draws its holes and shadows without `<use>`, `<symbol>` or filters, which the
  // viewer's SVG sanitizer strips (it had left only the labels on screen).
  // 1.24.3: the PCB view paints copper in the electrical document's hit order: pours beneath their traces (no longer
  // masked out inside the pour), vias beneath pads, the nearer layer last (gate G2).
  // 1.24.4: part metals take their measured reflectance (gold, tin, stainless, copper, aluminium), and a user glTF
  // exported from KiCad is read by KiCad's palette, so its gold pins render as metal.
  // 1.24.5: the 3D board's mask fillets onto the laminate and covers a trace's knee above the pad finish up to a mask
  // opening, ENIG pads are measured gold with a rounded edge, tented-via dimples and relief walls shade smoothly, and
  // presentation arcs are drawn at a 1 µm chord (at least 64 sides).
  // 1.24.6: copper pour outlines retrace the circular clearances tscircuit writes as 32-gons as true arcs, so the
  // mask border around a pour's clearance shows no facets.
  // 1.24.7: a plated bore is one wall from mouth to mouth with a plating knee onto an exposed finish, carrying the
  // bore's geometric visibility in the glTF occlusion channel; the laminate's faces have their own material, apart from
  // its routed edge; the converter's duplicate "Via Plating" barrels are dropped.
  // 1.24.8: every check with a board position, silkscreen checks included, is a marker of the electrical document, and
  // its issue names that marker (`details.marker`) for the viewer's "Show on board".
  // 1.24.9: two-terminal chip parts have Tau's own rounded bodies, capacitor ceramic is a neutral tan, a generic LED's
  // lens is rounded, and chip resistors of 0603 and larger carry their value code (the `markings` option).
  // 1.24.10: a tapered trace (a teardrop) is drawn to its curve on the board and in the Gerber export, a free-standing
  // via on the trace's net takes one, and the board opens the mask at a `pcbsoldermaskopening`.
  // 1.24.12: board GLBs carry no texture coordinates nothing reads, store equal vertices and equal geometry once and
  // leave out the vertices no triangle uses; the triangles are unchanged. A handle lacks the arranged and wired
  // schematic, and says what to settle it from; footprints load in step, so a circuit is numbered alike every time.
  version: kernelVersion,
  optionsSchema: tscircuitOptionsSchema,
  views: {
    board: {
      title: '3D board',
      mimeType: 'model/gltf-binary',
      optionsSchema: boardViewOptionsSchema,
      content: ['includeEdges'],
    },
    schematic: {
      title: 'Schematic',
      mimeType: 'image/svg+xml',
      instances: true,
      optionsSchema: schematicViewOptionsSchema,
    },
    pcb: {
      title: 'PCB',
      mimeType: 'image/svg+xml',
      optionsSchema: pcbViewOptionsSchema,
    },
    // Board only, as `board` and `pcb` are: `evaluate` offers it only when the circuit has a `pcb_board`.
    assembly: {
      title: 'Assembly',
      mimeType: 'image/svg+xml',
      optionsSchema: assemblyViewOptionsSchema,
    },
    // Any circuit with parts, board or not.
    breadboard: {
      title: 'Breadboard',
      mimeType: 'image/svg+xml',
      optionsSchema: breadboardViewOptionsSchema,
    },
  },
  exports: {
    board: {
      title: '3D board (glTF)',
      mimeType: 'model/gltf-binary',
      extension: 'glb',
      optionsSchema: tscircuitExportSchemas.board,
      content: ['includeEdges'],
    },
    bom: {
      title: 'Bill of materials',
      mimeType: 'text/csv',
      extension: 'csv',
      optionsSchema: tscircuitExportSchemas.bom,
    },
    netlist: {
      title: 'Netlist',
      mimeType: 'text/plain',
      extension: 'txt',
      optionsSchema: tscircuitExportSchemas.netlist,
    },
    circuit: {
      title: 'Circuit JSON',
      mimeType: 'application/json',
      extension: 'json',
      optionsSchema: tscircuitExportSchemas.circuit,
    },
    // Board only: `evaluate` offers these two when the circuit has a `pcb_board`.
    gerber: {
      title: 'Gerber and drill files (zip)',
      mimeType: 'application/zip',
      extension: 'zip',
      optionsSchema: tscircuitExportSchemas.gerber,
    },
    pnp: {
      title: 'Pick-and-place',
      mimeType: 'text/csv',
      extension: 'csv',
      optionsSchema: tscircuitExportSchemas.pnp,
    },
  },

  async initialize(options, runtime): Promise<TscircuitContext> {
    const [reactModule, jsxRuntimeModule, core] = await Promise.all([
      import('#engine/react.js'),
      import('#engine/jsx-runtime.js'),
      import('#engine/core.js'),
    ]);
    const { React: react } = reactModule;
    const { jsxRuntime } = jsxRuntimeModule;
    const tscircuitCore: Record<string, unknown> = { ...core };
    // `React` as a global lets the bundler's classic JSX transform resolve without an import.
    registerKernelModule(runtime, {
      name: 'react',
      exports: { ...react },
      package: reactPackage,
      globalName: 'React',
    });
    registerKernelModule(runtime, {
      name: 'react/jsx-runtime',
      exports: { ...jsxRuntime },
      package: reactPackage,
    });
    registerKernelModule(runtime, {
      name: '@tscircuit/core',
      exports: tscircuitCore,
      package: corePackage,
    });
    // `tscircuit` runs `@tscircuit/core`, so its identity is the alias `npm:@tscircuit/core@<version>`.
    registerKernelModule(runtime, {
      name: 'tscircuit',
      exports: tscircuitCore,
      package: corePackage,
    });
    // Types-only package: an empty runtime module, as `@tscircuit/eval` provides.
    registerKernelModule(runtime, {
      name: '@tscircuit/props',
      exports: {},
      package: propsPackage,
    });
    runtime.logger.debug('Initialized tscircuit kernel with @tscircuit/core');
    return {
      acquire: options.parts !== 'local',
      async renderCircuit(module, parameters, { readProjectFile, store, scope }) {
        const component = resolveCircuitComponent(module);
        if (!component) {
          throw new Error(
            'tscircuit entry must export a board component: a default export or a named function export.',
          );
        }
        // No `partsEngine` and the local autorouter keep evaluation offline (charter D4); `kicad:` footprints resolve
        // from the local pack or the project's asset store, whose `.kicad_mod` downloads are the one request evaluation
        // makes.
        // Routing is never gated (blueprint R11, D7): core skips autorouting when its pre-route placement checks
        // find an error unless `placementDrcChecksDisabled` is set, and reads the platform's value before any
        // board's. An author's own `drcChecksDisabled` or `placementDrcChecksDisabled` still turns checks off.
        const inStep = settleTogether();
        const circuit = new core.RootCircuit({
          platform: {
            autorouter: 'auto',
            placementDrcChecksDisabled: true,
            footprintLibraryMap: {
              kicad: async (name: string) => inStep(async () => resolveKicadFootprint(name, store)),
            },
            // Project `.kicad_mod` files and imports. Tau sets no `projectBaseUrl`, so references stay as authored.
            footprintFileParserMap: {
              // eslint-disable-next-line @typescript-eslint/naming-convention -- core keys parsers by file extension.
              kicad_mod: {
                loadFromUrl: async (url: string) => inStep(async () => loadKicadFootprintFile(url, readProjectFile)),
              },
            },
          },
        });
        circuit.add(react.createElement(component, parameters));
        const isLimited =
          scope === 'all' ? undefined : limitPhases(circuit, { scope, phases: core.orderedRenderPhases });
        await circuit.renderUntilSettled();
        const authoredSheets = new Map<string, string>();
        const components = circuit.children.flatMap((child) => [child, ...child.getDescendants()]);
        for (const component of components) {
          if (component.componentName !== 'SchematicSheet') {
            continue;
          }
          const props: unknown = Reflect.get(component, '_parsedProps');
          const name = isRecordObject(props) && typeof props['name'] === 'string' ? props['name'] : undefined;
          const converterId: unknown = Reflect.get(component, 'schematic_sheet_id');
          if (name && typeof converterId === 'string') {
            authoredSheets.set(converterId, name);
          }
        }
        // Blueprint R6: report every prop the engine's schemas dropped, after settling, as core no longer warns.
        const ignoredProps = countIgnoredProps(components);
        return {
          circuitJson: circuit.getCircuitJson(),
          authoredSheets,
          ignoredProps,
          isLimited: isLimited?.() ?? false,
        };
      },
    };
  },

  // The bundle's sources, plus the project models and footprints its code names as string literals: the kernel reads
  // those itself, so they are keyed by content (an imported one is already a bundle dependency the code only names).
  // Likewise the asset-store record of each model URL on tscircuit's hosts the code names, and of the footprint and
  // STEP model of each `kicad:` name outside the pack (R7a, R14): a render without the asset keys on the record's
  // absence, so the record arriving renders the board again with it.
  async resolve({ entryPath }, runtime) {
    const dependencies = await runtime.bundler.resolveDependencies(entryPath);
    const bundle = await runtime.bundler.bundle(entryPath);
    const known = new Set([...dependencies.resolved, ...dependencies.unresolved]);
    const referenced = bundle.success
      ? [
          ...projectReferencesIn(bundle.code),
          ...(await assetRecordPathsIn(bundle.code)),
          ...(await kicadRecordPathsIn(bundle.code)),
        ].filter((path, index, paths) => !known.has(path) && paths.indexOf(path) === index)
      : [];
    if (referenced.length === 0) {
      return dependencies;
    }
    const present = await Promise.all(referenced.map(async (path) => runtime.filesystem.exists(path)));
    return {
      resolved: [...dependencies.resolved, ...referenced.filter((_path, index) => present[index])],
      unresolved: [...dependencies.unresolved, ...referenced.filter((_path, index) => !present[index])],
    };
  },

  async describe({ entryPath }, runtime) {
    const relativeFilePath = toVmEntryPath(entryPath);
    try {
      const bundleResult = await runtime.bundler.bundle(entryPath);
      if (!bundleResult.success) {
        return createKernelError(enrichIssueLocation(bundleResult.issues, relativeFilePath));
      }
      const executeResult = await runtime.execute(bundleResult.code);
      if (!executeResult.success) {
        return createKernelError(enrichIssueLocation(executeResult.issues, relativeFilePath));
      }
      const defaultParameters = extractDefaultParameters(executeResult.value);
      const jsonSchema = await jsonSchemaFromJson(defaultParameters);
      return createKernelSuccess({
        parameters: createKernelParameterDeclaration(defaultParameters, jsonSchema, {
          id: 'urn:taucad:tscircuit:parameters',
          name: 'TscircuitParameters',
        }),
      });
    } catch (error) {
      return createKernelError([
        {
          message: error instanceof Error ? error.message : 'Failed to extract parameters',
          code: 'RUNTIME',
          location: {
            fileName: relativeFilePath,
            startLineNumber: 1,
            startColumn: 1,
          },
          type: 'runtime',
          severity: 'error',
        },
      ]);
    }
  },

  async evaluate({ entryPath, parameters }, runtime, context) {
    const relativeFilePath = toVmEntryPath(entryPath);

    const bundleResult = await runtime.bundler.bundle(entryPath);
    if (!bundleResult.success) {
      throw new TscircuitBuildError(enrichIssueLocation(bundleResult.issues, relativeFilePath));
    }
    const source: CircuitSource = { entryPath, code: bundleResult.code, parameters };
    const rendered = await settleCircuit(source, {
      runtime,
      context,
      scope: 'board',
      sourceMap: bundleResult.sourceMap,
    });
    runtime.signal.throwIfAborted();
    const { authoredSheets, ignoredProps, networkIssues, isLimited } = rendered;

    // Canonical model references (R14): core appends the host's origin to tscircuit CDN URLs, so the same source
    // would give a different handle, export and cache key per host.
    const circuitJson = canonicalModelReferences(rendered.circuitJson);
    const sheets = sheetsOf(circuitJson, authoredSheets);
    const handle: TscircuitNativeHandle = { circuitJson, sheets: sheets.map, ...(isLimited ? { source } : {}) };
    const hasBoard = circuitJson.some((element) => element.type === 'pcb_board');
    const hasSchematic = circuitJson.some((element) => element.type.startsWith('schematic_'));
    // Without a board, a circuit offers its schematic and, with parts, its breadboard.
    const boardlessViews: Array<'schematic' | 'breadboard'> = [];
    if (hasSchematic) {
      boardlessViews.push('schematic');
    }
    if (circuitJson.some((element) => element.type === 'source_component')) {
      boardlessViews.push('breadboard');
    }
    // Silkscreen problems are in the data and would be fabricated as drawn: flag them, never hide them in a view. On a
    // board every check with a position names the marker its views draw for it (`details.marker`).
    let checks = collectCircuitIssues(circuitJson);
    if (hasBoard) {
      const { boardChecks } = await import('#engine/board-checks.js');
      checks = boardChecks(circuitJson).map(({ issue }) => issue);
    }
    return {
      handle,
      issues: [...checks, ...orphanPartIssues(circuitJson), ...ignoredPropertyIssues(ignoredProps), ...networkIssues],
      views: hasBoard ? undefined : boardlessViews,
      exports: hasBoard ? undefined : (['bom', 'netlist', 'circuit'] as const),
      ...(hasSchematic ? { instances: { schematic: sheets.instances } } : {}),
    };
  },

  async render(request, runtime, context) {
    const { handle, view } = request;
    const { circuitJson } = handle;
    switch (view) {
      case 'schematic': {
        const { convertCircuitJsonToSchematicSvg } = await import('#engine/svg.js');
        const sheetId = request.instance === undefined ? undefined : handle.sheets.get(request.instance);
        if (request.instance !== undefined && sheetId === undefined) {
          throw new TypeError(`Unknown schematic sheet instance: ${request.instance}`);
        }
        const whole = await wholeCircuit(handle, { runtime, context });
        return {
          issues: schematicIssues(whole, circuitJson),
          content: withViewBox(
            convertCircuitJsonToSchematicSvg(asCircuitJson(whole), {
              ...(sheetId === undefined ? {} : { schematicSheetId: sheetId }),
              ...schematicThemeOptions(request.options.theme),
            }),
          ),
        };
      }
      case 'pcb': {
        const { renderPcbView, withElectricalDocument } = await import('#engine/pcb-view.js');
        const { svg } = await drawingOf(circuitJson, {
          context,
          stage: 'pcb',
          options: request.options,
          draw: async (elements) => ({ svg: renderPcbView(elements, request.options), issues: [] }),
        });
        // The same document as the board GLB's, from the same handle and producer (charter I5).
        const { content, issues } = withElectricalDocument(svg, { circuitJson, producer });
        return { content: withViewBox(content), issues };
      }
      case 'assembly': {
        const { renderAssemblyView } = await import('#engine/assembly-view.js');
        const { svg } = await drawingOf(circuitJson, {
          context,
          stage: 'assembly',
          options: request.options,
          draw: async (elements) => ({ svg: withViewBox(renderAssemblyView(elements, request.options)), issues: [] }),
        });
        return { content: svg };
      }
      case 'breadboard': {
        const { renderBreadboardView } = await import('#engine/breadboard-view.js');
        const { svg, issues } = await drawingOf(circuitJson, {
          context,
          stage: 'breadboard',
          options: request.options,
          async draw(elements) {
            const view = renderBreadboardView(elements, request.options);
            return { svg: view.svg, issues: breadboardIssues(view) };
          },
        });
        return { content: svg, issues };
      }
      case 'board': {
        const { content, issues } = await circuitJsonToGlb(circuitJson, displayGlbConvention, {
          ...request.options,
          includeEdges: request.content?.includeEdges === true,
          context,
          runtime,
        });
        return { content, issues };
      }
    }
  },

  serializeHandle({ handle }) {
    return new TextEncoder().encode(
      JSON.stringify({
        circuitJson: handle.circuitJson,
        sheets: [...handle.sheets],
        source: handle.source,
      }),
    );
  },

  deserializeHandle({ serialized }): TscircuitNativeHandle {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(toBufferSource(serialized)));
    if (
      !isRecordObject(parsed) ||
      !isCircuitElementArray(parsed['circuitJson']) ||
      !Array.isArray(parsed['sheets']) ||
      !parsed['sheets'].every(
        (entry: unknown) =>
          Array.isArray(entry) && entry.length === 2 && entry.every((part) => typeof part === 'string'),
      )
    ) {
      throw new TypeError('Invalid tscircuit serialized handle: expected circuit JSON and sheet mappings.');
    }
    const mappings = new Map<string, string>(parsed['sheets']);
    const converterIds = new Set(
      parsed['circuitJson']
        .filter((element) => element.type === 'schematic_sheet')
        .map((element) => stringField(element, 'schematic_sheet_id')),
    );
    if (
      mappings.size !== parsed['sheets'].length ||
      mappings.size !== converterIds.size ||
      [...mappings].some(([id, converterId]) => !id || !converterIds.has(converterId)) ||
      new Set(mappings.values()).size !== mappings.size
    ) {
      throw new TypeError('Invalid tscircuit serialized handle: sheet mappings do not match circuit JSON.');
    }
    const { source } = parsed;
    if (source !== undefined && !isCircuitSource(source)) {
      throw new TypeError('Invalid tscircuit serialized handle: expected the evaluated source.');
    }
    return { circuitJson: parsed['circuitJson'], sheets: mappings, ...(source ? { source } : {}) };
  },

  async export(input, runtime, context) {
    const { circuitJson } = input.handle;
    const issues = collectCircuitIssues(circuitJson);
    switch (input.exportId) {
      case 'board': {
        const { options, content: exportContent } = input;
        const { coordinateSystem, unit, finish } = options;
        const { content, issues: glbIssues } = await circuitJsonToGlb(
          circuitJson,
          { coordinateSystem, unit },
          {
            finish,
            includeEdges: exportContent?.includeEdges === true,
            context,
            runtime,
          },
        );
        return {
          files: [createExportFile('glb', 'model.glb', content)],
          issues: [...issues, ...glbIssues],
        };
      }
      case 'bom': {
        const { convertBomRowsToCsv, convertCircuitJsonToBomRows } = await import('#engine/bom.js');
        const rows = await convertCircuitJsonToBomRows({
          circuitJson: asCircuitJson(circuitJson),
        });
        return {
          files: [textExportFile('csv', 'bom.csv', convertBomRowsToCsv(rows))],
          issues,
        };
      }
      case 'netlist': {
        const { convertCircuitJsonToReadableNetlist } = await import('#engine/netlist.js');
        return {
          files: [
            textExportFile('txt', 'netlist.txt', convertCircuitJsonToReadableNetlist(asCircuitJson(circuitJson))),
          ],
          issues,
        };
      }
      case 'circuit': {
        const whole = await wholeCircuit(input.handle, { runtime, context });
        return {
          files: [textExportFile('json', 'circuit.json', JSON.stringify(whole, null, 2))],
          issues: collectCircuitIssues(whole),
        };
      }
      case 'gerber': {
        const { fabricationZip } = await import('#engine/fabrication.js');
        return {
          files: [createExportFile('zip', 'gerbers.zip', fabricationZip(asCircuitJson(circuitJson)))],
          issues,
        };
      }
      case 'pnp': {
        const { pickAndPlaceCsv } = await import('#engine/fabrication.js');
        return {
          files: [textExportFile('csv', 'pnp.csv', pickAndPlaceCsv(asCircuitJson(circuitJson)))],
          issues,
        };
      }
      default: {
        const exhaustive: never = input;
        throw new Error(
          `Export '${JSON.stringify(Reflect.get(exhaustive, 'exportId'))}' is not supported by tscircuit.`,
        );
      }
    }
  },
});
