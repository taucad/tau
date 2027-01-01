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

import { srgbToLinear } from '@taucad/geometry-core';
import type { AnyCircuitElement } from 'circuit-json';
import type { ComponentType } from 'react';
import { z } from 'zod';

import type { PartAppearance } from '#engine/presentation-materials.js';
import type { PartsServices, PlacedBody, PlacedParts } from '#engine/part-shapes.js';
import { StageCache } from '#stage-cache.js';
import { UnitCache } from '#unit-cache.js';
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
  normalizeModelUrl,
  resolveModels,
} from '#model-resolver.js';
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
import type { AssetStore } from '#asset-store.js';
import type { ReadProjectFile } from '#project-files.js';

import type { KernelIssue } from '@taucad/runtime/types';
import { collectCircuitIssues } from '#engine/circuit-issues.js';
import type { KernelServices } from '@taucad/runtime/kernel';
import { createExportFile } from '@taucad/runtime/types';
import {
  createFrameClassifier,
  createKernelError,
  createKernelParameterDeclaration,
  createKernelSuccess,
  describeModuleParameters,
  defineKernel,
  deriveLocationFromFrames,
  enrichIssueLocation,
  extractDefaultParameters,
  gltfExportConventionSchema,
  isRecordObject,
  jsonSchemaFromJson,
  parseStackTrace,
  registerKernelModule,
  paramsKernelModule,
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
/** The version of `circuit-json-to-gltf`, which models the parts. */
const converterVersion = '0.0.169';
const propsPackage = { name: '@tscircuit/props', version: '0.0.751' } as const;
const reactPackage = { name: 'react', version: '19.3.1' } as const;

/** `circuit-json-to-gltf` writes Y-up millimetres; Tau's GLB space is Y-up metres. */
const millimetersToMeters = 0.001;

/** The kernel's version; it is also the provenance of the electrical document. */
const kernelVersion = `1.25.0+kicad.${kicadPackVersion}`;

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
 * The half of a circuit a run of its code settles, with what both share. Declared here, not in
 * `engine/circuit-phases.ts`, whose core types would otherwise enter this package's declarations through the kernel context.
 */
type CircuitScope = 'board' | 'schematic';

type TscircuitNativeHandle = {
  circuitJson: CircuitElement[];
  /** Public selection IDs mapped to the converter's current sheet IDs. */
  sheets: ReadonlyMap<string, string>;
  /**
   * What the circuit was evaluated from, on a handle whose circuit JSON lacks the arranged and wired schematic
   * (`engine/circuit-phases.ts`). The settled circuit draws it for the view or export that shows it; a handle restored
   * without its circuit has that half settled from this ({@link wholeCircuit}).
   */
  source?: CircuitSource;
};

/** An evaluated module: its bundled code, which later edits of the project cannot change, and its parameters. */
type CircuitSource = {
  readonly entryPath: string;
  readonly code: string;
  readonly parameters: Record<string, unknown>;
  /** The digest of all its schematic is drawn from: circuits that share it share a schematic, unless it is opaque. */
  readonly schematic?: string | undefined;
  /** Whether that carries a value the digest cannot tell from another, such as a function. */
  readonly isSchematicOpaque?: boolean | undefined;
};

type TscircuitContext = {
  /** Whether a render downloads models missing from the project's asset store. */
  acquire: boolean;
  /**
   * Evaluate an entry module's board component to settled circuit JSON, reading project footprints through
   * `readProjectFile` and `kicad:` footprints outside the pack through the project's asset `store`. The half outside
   * `scope` is left out where it can be.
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
  /** Draws the schematic a `board` scope left out, on this very circuit, and gives its circuit JSON whole. Runs once. */
  drawSchematic?: (() => Promise<CircuitElement[]>) | undefined;
  /** All the schematic is drawn from (`schematicInputOf`), of either half. */
  schematicInput?: { readonly text: string; readonly isOpaque: boolean } | undefined;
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

// How each part's materials should be read, from the converter input (after `resolveModels`): pack models,
// generic bodies and STEP models carry KiCad's palette as linear colours, user GLBs carry authored linear colours,
// and everything else (footprinter bodies, OBJ, STL) carries authored sRGB. LEDs add their lens colour.
const partAppearances = async (input: readonly CircuitElement[]): Promise<Map<string, PartAppearance>> => {
  const pack = await loadKicadPack();
  const { kicadPalette, ledTint } = await import('#engine/presentation-materials.js');
  const { resistorBandColors } = await import('#engine/resistor-bands.js');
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

/** Where a board conversion reads models from: the project, its asset store, and whether the store downloads. */
type ModelSources = {
  readonly acquire: boolean;
  readonly runtime: Pick<KernelServices, 'filesystem' | 'signal' | 'tracer'>;
};

const hasDownloadFailure = (issues: readonly KernelIssue[]): boolean =>
  issues.some((issue) => isRecordObject(issue.details) && issue.details['cause'] !== undefined);

const modelStore = ({ acquire, runtime }: ModelSources): AssetStore =>
  createAssetStore({
    filesystem: runtime.filesystem,
    acquire,
    fetch: hostFetch,
    signal: runtime.signal,
    tracer: runtime.tracer,
  });

/**
 * The units a kernel holds: about six of the densest board measured, without limit on small ones. They serve every view
 * option and every edit, so what counts is how many circuits back an undo stays cheap.
 */
const unitBudget = 192 * 1024 * 1024;

/** The routed boards a kernel holds, each a few hundred kilobytes of JSON. */
const routingBudget = 16 * 1024 * 1024;

/**
 * Core's memory of routed boards. Core names each result by its own version, the solver and everything it was given to
 * route, so an edit that leaves the copper alone takes the routes it had. The solvers may also ask for solutions of
 * parts of a problem, which they fit to the one at hand: those are refused, as a board routed with one's help could
 * differ from the same board routed from nothing.
 */
const routingMemory = () => {
  const routed = new StageCache<{ readonly text: string; readonly byteLength: number }>(routingBudget);
  const isWhole = (key: string): boolean => key.startsWith('routes:');
  // Async functions, by which the solvers know not to ask in the middle of a step.
  return {
    async getItem(key: string) {
      const held = isWhole(key) ? await routed.get(key) : undefined;
      return held?.text ?? null;
    },
    async setItem(key: string, text: string): Promise<void> {
      if (isWhole(key)) {
        await routed.set(key, async () => ({ text, byteLength: 2 * text.length }));
      }
    },
  };
};

/** What every unit is built with: a change of any of these is a change of geometry. */
const environment = `${kernelVersion} ${corePackage.version} ${converterVersion}`;

/** The drawings a kernel holds: about ten of the densest board measured. */
const drawingBudget = 16 * 1024 * 1024;

/** A view's SVG before anything that changes with the values and the diagnostics, and the issues of drawing it. */
type Drawing = { readonly svg: string; readonly issues: KernelIssue[]; readonly byteLength: number };

type DrawSchematic = () => Promise<CircuitElement[]>;

type ContextStages = {
  readonly units: UnitCache;
  readonly drawings: StageCache<Drawing>;
  /** Draws the schematic of a circuit that is still held, by its handle ({@link holdCircuit}). */
  readonly undrawn: WeakMap<TscircuitNativeHandle, DrawSchematic>;
  /** The handles of `undrawn`, the oldest first. */
  readonly recent: Array<WeakRef<TscircuitNativeHandle>>;
  /** What each stage reads of a settled circuit, and its key, as long as the evaluation lives. */
  readonly inputs: WeakMap<CircuitElement[], Map<CircuitStage, Promise<StageInput>>>;
  /** Each settled circuit's parts where they lie, as long as the evaluation lives. */
  readonly parts: WeakMap<CircuitElement[], Promise<PlacedParts>>;
};

/** What a stage reads of a circuit, and its digest: equal for circuits the stage cannot tell apart. */
type StageInput = { readonly elements: CircuitElement[]; readonly digest: string };

// Each kernel context's stages go with it.
const contextStages = new WeakMap<TscircuitContext, ContextStages>();

const stagesOf = (context: TscircuitContext): ContextStages => {
  const stages = contextStages.get(context) ?? {
    units: new UnitCache(environment, unitBudget),
    drawings: new StageCache<Drawing>(drawingBudget),
    undrawn: new WeakMap(),
    recent: [],
    inputs: new WeakMap(),
    parts: new WeakMap(),
  };
  contextStages.set(context, stages);
  return stages;
};

/** The settled circuits a kernel holds until their schematic is drawn: the densest board measured takes 32 MB. */
const heldCircuits = 2;

/** Holds a settled circuit for its handle, so its schematic is drawn on it; the oldest beyond the bound is let go. */
const holdCircuit = (
  { undrawn, recent }: ContextStages,
  handle: TscircuitNativeHandle,
  drawSchematic: DrawSchematic,
): void => {
  undrawn.set(handle, drawSchematic);
  recent.push(new WeakRef(handle));
  const oldest = recent.length > heldCircuits ? recent.shift()?.deref() : undefined;
  if (oldest) {
    undrawn.delete(oldest);
  }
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

/** The converter, given a part's elements at a time. It never rasterizes a board texture: the board is layer geometry. */
const convertElements: PartsServices['convert'] = async (elements) => {
  const { convertCircuitJsonToGltf } = await import('#engine/gltf.js');
  return convertCircuitJsonToGltf(asCircuitJson([...elements]), {
    format: 'glb',
    boardTextureResolution: 0,
  });
};

/**
 * A circuit's parts where they lie. The parts of an evaluation are found once; the shapes they show are units of the
 * context. Parts whose download failed are not kept, so the next render tries again (blueprint R17); a store miss is
 * kept, because the store records a bundle names are build dependencies, and a record arriving makes a new evaluation.
 */
const partsOf = async (
  circuitJson: CircuitElement[],
  { context, runtime }: { context: TscircuitContext; runtime: KernelServices },
): Promise<PlacedParts> => {
  const stages = stagesOf(context);
  const held = stages.parts.get(circuitJson);
  if (held) {
    try {
      return await held;
    } catch {
      // Another request's work may be cancelled or fail with it: this one then does its own.
    }
  }
  const { elements } = await stageInputOf(stages, 'parts', circuitJson);
  const store = modelStore({ acquire: context.acquire, runtime });
  const readProjectFile = projectFileReader(runtime.filesystem);
  const placed = (async () => {
    try {
      const { placedPartsOf } = await import('#engine/part-shapes.js');
      return await placedPartsOf(elements, {
        units: stages.units,
        signal: runtime.signal,
        convert: convertElements,
        offline: withOfflineFetch,
        appearanceOf: partAppearances,
        resolve: async (known) =>
          resolveModels(elements, {
            isAdmittedUrl: isAdmittedModelUrl,
            fetchAsset: hostFetch,
            storedModel: async ({ url }) => store.lookup(url),
            readProjectFile,
            ...known,
          }),
      });
    } finally {
      store.report();
    }
  })();
  stages.parts.set(circuitJson, placed);
  const forget = (): void => {
    if (stages.parts.get(circuitJson) === placed) {
      stages.parts.delete(circuitJson);
    }
  };
  try {
    const parts = await placed;
    if (hasDownloadFailure(parts.issues)) {
      forget();
    }
    return parts;
  } catch (error) {
    forget();
    throw error;
  }
};

// One GLB path for render and export (charter D6, D8): the units a request shows, where its circuit puts them, under one
// node carrying the requested convention.
const circuitJsonToGlb = async (
  circuitJson: CircuitElement[],
  { coordinateSystem, unit }: GlbConvention,
  {
    includeEdges = false,
    finish,
    markings: showsMarkings = true,
    context,
    runtime,
  }: BoardViewOptions & {
    includeEdges?: boolean | undefined;
    context: TscircuitContext;
    runtime: KernelServices;
  },
): Promise<{ content: Uint8Array<ArrayBuffer>; issues: KernelIssue[] }> => {
  const { bodies, markings, issues } = await partsOf(circuitJson, { context, runtime });
  runtime.signal.throwIfAborted();
  const { boardPieces, pieceEdges } = await import('#engine/part-shapes.js');
  const stages = stagesOf(context);
  const { units } = stages;
  const { elements } = await stageInputOf(stages, 'board', circuitJson);
  const board = await boardPieces(units, elements, { includeEdges, signal: runtime.signal });
  runtime.signal.throwIfAborted();
  const { assembleGlb } = await import('#engine/assemble-board.js');
  const { boardMetadataOf, componentIdsOf, boardComponentId, glbMetadataIssues } =
    await import('#engine/electrical-model.js');
  const { boardFinishStyle } = await import('#engine/board-geometry.js');

  const componentIds = componentIdsOf(circuitJson);
  const used = new Map<string, number>();
  // The same part keeps its id whatever else is edited: its designator's, as in the file's other metadata.
  const idOf = ({ component, name }: PlacedBody, suffix = ''): string => {
    const own = componentIds.get(component ?? '')?.id ?? `node:${name ?? 'unnamed'}`;
    const id = `${own}${suffix}`;
    const count = (used.get(id) ?? 0) + 1;
    used.set(id, count);
    return count === 1 ? id : `${id}-${String(count)}`;
  };
  const shown = [
    ...(await Promise.all(
      bodies.map(async (body) => ({
        ...body,
        identity: idOf(body),
        pieces: includeEdges ? [body.body, await pieceEdges(units, body.body)] : [body.body],
      })),
    )),
    ...(showsMarkings
      ? markings.map((marking) => ({ ...marking, identity: idOf(marking, '/marking'), pieces: [marking.body] }))
      : []),
  ];
  const nodes = [
    ...shown.map(({ identity, name, translation, pieces, extras }) => ({
      identity,
      name,
      translation,
      pieces,
      extras,
    })),
    ...(board.length > 0 ? [{ identity: boardComponentId, name: 'pcb', pieces: board }] : []),
  ];

  let payload: Parameters<typeof glbMetadataIssues>[1];
  const glbWith = (hasMetadata: boolean): Uint8Array<ArrayBuffer> =>
    assembleGlb({
      nodes,
      root: {
        name: 'tscircuit',
        scale: unit.length === 'meter' ? millimetersToMeters : 1,
        ...(coordinateSystem === 'z-up' ? { rotation: zUpRotation } : {}),
      },
      styleOf: (materialName) => boardFinishStyle(materialName, finish),
      // Every part and the board become components, and the board carries its electrical document (charter W2).
      ...(hasMetadata
        ? {
            metadata(written) {
              const described = boardMetadataOf(
                written.map((place, index) => ({ ...place, component: shown[index]?.component })),
                { circuitJson, producer, board: board.length > 0 ? nodes.length - 1 : undefined },
              );
              payload = described?.payload;
              return { extensions: described?.extensions ?? {} };
            },
          }
        : {}),
    });
  const content = glbWith(true);
  const problems = glbMetadataIssues(content, payload);
  if (problems.length === 0) {
    return { content, issues: [...issues] };
  }
  // Fail soft (charter D9): the board ships without metadata a reader would reject.
  return {
    content: glbWith(false),
    issues: [
      ...issues,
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

// Run an evaluated module's code and settle the half of its circuit `scope` names.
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

type SchematicHalf = { readonly elements: CircuitElement[]; readonly byteLength: number };

// The circuits joined with their schematics, as long as their handles live.
const wholeCircuits = new WeakMap<TscircuitNativeHandle, Promise<CircuitElement[] | undefined>>();

/**
 * The schematic of a handle's circuit, or of the circuit its code makes now when its own is no longer held.
 *
 * @returns The schematic, or `undefined` when that code gives the schematic other input than the evaluated circuit did.
 */
const schematicHalf = async (
  handle: TscircuitNativeHandle,
  source: CircuitSource,
  { runtime, context }: { runtime: KernelServices; context: TscircuitContext },
): Promise<readonly CircuitElement[] | undefined> => {
  const { schematicOf } = await import('#engine/circuit-phases.js');
  const { units, undrawn } = stagesOf(context);
  const drawSchematic = undrawn.get(handle);
  // What its schematic is shared under.
  const shared = source.isSchematicOpaque ? undefined : source.schematic;
  // A circuit draws its schematic once.
  undrawn.delete(handle);
  if (!drawSchematic) {
    const held = shared === undefined ? undefined : await units.held<SchematicHalf>('schematic', shared);
    if (held) {
      return held.elements;
    }
    const rerun = await settleCircuit(source, { runtime, context, scope: 'schematic', sourceMap: undefined });
    // The parts may be the same and only their arrangement (`schX`) differ, which the joined halves would not show.
    if (source.schematic !== undefined && source.schematic !== (await sha256String(rerun.schematicInput?.text ?? ''))) {
      return undefined;
    }
    // Not kept for other handles: this run may place what it draws differently.
    return schematicOf(rerun.circuitJson);
  }
  const draw = async (): Promise<SchematicHalf> => {
    const { value } = await withOfflineFetch(drawSchematic);
    const elements = schematicOf(value);
    return { elements, byteLength: 2 * JSON.stringify(elements).length };
  };
  // An edit that only places something on the board leaves the schematic as it was, whichever handle drew it.
  const { value: half } = shared === undefined ? { value: await draw() } : await units.unit('schematic', shared, draw);
  return half.elements;
};

/**
 * A handle's circuit JSON with its schematic arranged, wired and checked, drawn on first use. The circuit the handle was
 * evaluated from draws it. Where that is no longer held (a handle restored from a store, or one of several edits ago)
 * its code runs again, and what it makes is used only if it is the same circuit.
 *
 * @returns The whole circuit, or `undefined` for one whose code makes another circuit each time it runs.
 */
const wholeCircuit = async (
  handle: TscircuitNativeHandle,
  services: { runtime: KernelServices; context: TscircuitContext },
): Promise<CircuitElement[] | undefined> => {
  const { circuitJson, source } = handle;
  if (!source) {
    return circuitJson;
  }
  for (;;) {
    const held = wholeCircuits.get(handle);
    const whole =
      held ??
      (async () => {
        const { joinHalves } = await import('#engine/circuit-phases.js');
        const schematic = await schematicHalf(handle, source, services);
        return schematic && joinHalves(circuitJson, schematic);
      })();
    wholeCircuits.set(handle, whole);
    try {
      // oxlint-disable-next-line no-await-in-loop -- Runs again only after another request's work failed.
      return await whole;
    } catch (error) {
      // A failed or cancelled run is not kept, so the next request tries again.
      if (wholeCircuits.get(handle) === whole) {
        wholeCircuits.delete(handle);
      }
      // Another request's run may be cancelled or fail with it: this one then does its own.
      if (!held || services.runtime.signal.aborted) {
        throw error;
      }
    }
  }
};

const changedCircuitIssue: KernelIssue = {
  message:
    'The schematic could not be drawn because this design changes between runs: run again, its code made other parts, ' +
    'connections or schematic positions. Remove what varies, such as random numbers or the time.',
  code: 'RUNTIME',
  type: 'runtime',
  severity: 'error',
  details: { producer: 'tscircuit', view: 'schematic' },
};

/** The issues of a whole circuit that its evaluation, which left the schematic out, did not report. */
const schematicIssues = (whole: readonly CircuitElement[], evaluated: readonly CircuitElement[]): KernelIssue[] => {
  // Core quotes a component with the number of its render (`<chip#12 name=".U1" />`), which differs between runs.
  const textOf = ({ message }: KernelIssue): string => message.replaceAll(/#\d+/gu, '');
  const reported = new Set(collectCircuitIssues(evaluated).map((issue) => textOf(issue)));
  return collectCircuitIssues(whole).filter((issue) => !reported.has(textOf(issue)));
};

/** The ending of a finished circuit's file. */
const isCircuitFile = (path: string): boolean => path.toLowerCase().endsWith('.circuit.json');

/**
 * Read a finished circuit.
 *
 * @param entryPath - Its file, for the message.
 * @param text - The file's text.
 * @returns Its elements.
 */
const parseCircuitFile = (entryPath: string, text: string): CircuitElement[] => {
  const refuse = (reason: string): TscircuitBuildError =>
    new TscircuitBuildError([
      {
        message: `“${entryPath}” is not Circuit JSON: ${reason}.`,
        code: 'RUNTIME',
        type: 'compilation',
        severity: 'error',
        location: { fileName: entryPath, startLineNumber: 1, startColumn: 1 },
      },
    ]);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw refuse(error instanceof Error ? error.message : String(error));
  }
  if (!isCircuitElementArray(parsed)) {
    throw refuse('it should be a list of elements, each with a “type”');
  }
  return parsed;
};

/** What an evaluation offers of a circuit: its problems, and the views and exports that its elements allow. */
const evaluationOf = async (
  handle: TscircuitNativeHandle,
  { instances, issues }: { instances: ReturnType<typeof sheetsOf>['instances']; issues: KernelIssue[] },
) => {
  const { circuitJson } = handle;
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
    issues: [...checks, ...orphanPartIssues(circuitJson), ...issues],
    views: hasBoard ? undefined : boardlessViews,
    exports: hasBoard ? undefined : (['bom', 'netlist', 'circuit'] as const),
    ...(hasSchematic ? { instances: { schematic: instances } } : {}),
  };
};

// =============================================================================
// Kernel module definition
// =============================================================================

/** @public */
export const tscircuitKernel = defineKernel({
  id: 'tscircuit',
  // A finished circuit, as tscircuit saves it (`main.circuit.json`), opens without running any code.
  extensions: ['tsx', 'jsx', 'circuit.json'],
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
      version: converterVersion,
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
  // 1.24.13: each distinct part is modelled once and placed, so an edit builds what it changed; parts of one kind share
  // a mesh, every primitive names its geometry (`extras.tau.digest`) and every node says what it is (`extras.tau.id`). The
  // board is put together from pieces, so its mask has more, smaller triangles on level laminate, on the same surface.
  // A schematic is drawn again only after an edit that reaches it, and a board is routed again only when what is to be
  // routed has changed.
  // 1.24.14: bare laminate in a mask opening has the colour of the light the mask around it lets in, by the opening's
  // width; wider openings than a pad's clearance are laminate faces of their own.
  // 1.24.16: a part marking is one slab over the union of its strokes, so its curves show no speckles.
  // 1.25: a finished circuit saved as `<name>.circuit.json` opens like a board's code does.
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
    const [reactModule, jsxRuntimeModule, core, circuitPhases] = await Promise.all([
      import('#engine/react.js'),
      import('#engine/jsx-runtime.js'),
      import('#engine/core.js'),
      import('#engine/circuit-phases.js'),
    ]);
    const { boardHalfOf, limitPhases, schematicInputOf, settleTogether } = circuitPhases;
    const { React: react } = reactModule;
    const { jsxRuntime } = jsxRuntimeModule;
    const tscircuitCore: Record<string, unknown> = { ...core };
    // `React` as a global lets the bundler's classic JSX transform resolve without an import.
    registerKernelModule(runtime, paramsKernelModule);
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
    const localCacheEngine = routingMemory();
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
            localCacheEngine,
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
        const limited = limitPhases(circuit, { scope, phases: core.orderedRenderPhases });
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
        const circuitJson = circuit.getCircuitJson();
        return {
          authoredSheets,
          ignoredProps,
          circuitJson,
          ...(limited.isLimited()
            ? { schematicInput: schematicInputOf(circuit.firstChild ?? undefined, circuitJson) }
            : {}),
          ...(scope === 'board' && limited.isLimited()
            ? { circuitJson: boardHalfOf(circuitJson), drawSchematic: limited.drawSchematic }
            : {}),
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
    const isFinished = isCircuitFile(entryPath);
    const dependencies = isFinished
      ? { resolved: [entryPath], unresolved: [] }
      : await runtime.bundler.resolveDependencies(entryPath);
    const bundle = isFinished
      ? { success: true, code: await runtime.filesystem.readFile(entryPath, 'utf8') }
      : await runtime.bundler.bundle(entryPath);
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
    if (isCircuitFile(entryPath)) {
      return createKernelSuccess({
        parameters: createKernelParameterDeclaration(
          {},
          { type: 'object', properties: {}, additionalProperties: false },
          { id: 'urn:taucad:tscircuit:parameters', name: 'TscircuitParameters' },
        ),
      });
    }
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
      return await describeModuleParameters(
        {
          entryPath,
          defaults: defaultParameters,
          schema: jsonSchema,
          identity: { id: 'urn:taucad:tscircuit:parameters', name: 'TscircuitParameters' },
        },
        runtime,
      );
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
    if (isCircuitFile(entryPath)) {
      const circuitJson = canonicalModelReferences(
        parseCircuitFile(entryPath, await runtime.filesystem.readFile(entryPath, 'utf8')),
      );
      // Every name in a finished file is the author's: nothing generates them anew.
      const names = circuitJson.flatMap((element) => {
        const id = element.type === 'schematic_sheet' ? stringField(element, 'schematic_sheet_id') : undefined;
        const name = stringField(element, 'name');
        return id && name ? [[id, name] as const] : [];
      });
      const sheets = sheetsOf(circuitJson, new Map(names));
      return evaluationOf({ circuitJson, sheets: sheets.map }, { instances: sheets.instances, issues: [] });
    }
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
    const { authoredSheets, ignoredProps, networkIssues, drawSchematic, schematicInput } = rendered;

    // Canonical model references (R14): core appends the host's origin to tscircuit CDN URLs, so the same source
    // would give a different handle, export and cache key per host.
    const circuitJson = canonicalModelReferences(rendered.circuitJson);
    const sheets = sheetsOf(circuitJson, authoredSheets);
    const schematic = schematicInput === undefined ? undefined : await sha256String(schematicInput.text);
    const handle: TscircuitNativeHandle = {
      circuitJson,
      sheets: sheets.map,
      ...(drawSchematic
        ? {
            source: {
              ...source,
              ...(schematic === undefined ? {} : { schematic, isSchematicOpaque: schematicInput?.isOpaque }),
            },
          }
        : {}),
    };
    if (drawSchematic) {
      holdCircuit(stagesOf(context), handle, drawSchematic);
    }
    return evaluationOf(handle, {
      instances: sheets.instances,
      issues: [...ignoredPropertyIssues(ignoredProps), ...networkIssues],
    });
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
        if (!whole) {
          throw new TscircuitBuildError([changedCircuitIssue]);
        }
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
        return { content, digest: `sha256:${await sha256Bytes(content)}`, issues };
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
          files: [textExportFile('json', 'circuit.json', JSON.stringify(whole ?? circuitJson, null, 2))],
          issues: whole ? collectCircuitIssues(whole) : [...issues, changedCircuitIssue],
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
