/**
 * Measurements shared by the offline corpus gate (`src/corpus.test.ts`) and the acceptance script
 * (`scripts/acceptance.mts`), so a corpus baseline, a Tau render of the acceptance project and an
 * upstream run of either report the same numbers.
 */
import type { Document as GltfDocument, Node as GltfNode } from '@gltf-transform/core';

import { boardMeshOfNode, measureAlignment, partCopper } from '#engine/alignment.js';
import { genericBodyPrefix } from '#engine/generic-body.js';
import { kicadNameOfModelUrl, loadKicadPack } from '#kicad-pack.js';

/** The fields of a circuit JSON element these measurements read. */
export type CorpusElement = {
  readonly [key: string]: unknown;
  readonly type: string;
};

/** What a settled circuit says about routing and structure, independent of the JS engine's timing. */
export type CircuitMeasurement = {
  /** Count of each `*_error` element type, keys sorted. */
  readonly errors: Record<string, number>;
  readonly pcbTrace: number;
  readonly pcbVia: number;
  /** SHA-256 of the canonical route elements: see {@link canonicalRouteJson}. */
  readonly routeSha256: string;
  readonly schematicSheets: number;
  readonly cadComponents: number;
};

/** The `board` view's outcome: whether it rendered and which modelled components have no body. */
export type BoardMeasurement = {
  readonly rendered: boolean;
  /**
   * Names of components with a `cad_component` but no mesh in the GLB, sorted; every one of them
   * when the view failed. An empty list means every `cad_component` has a body.
   */
  readonly componentsWithoutBody: readonly string[];
  /** Issue counts of the `board` view by severity, keys sorted. */
  readonly issues: Record<string, number>;
  /**
   * Where each modelled component's 3D body comes from ({@link ModelSource}), by name, keys sorted
   * ({@link measureModelSources}). Present when the converter's input was captured.
   */
  readonly modelSources?: Record<string, string>;
  /**
   * How far each modelled component's drawn model stands off its own copper ({@link measurePartAlignment}), by name,
   * keys sorted. Present when the converter's input and output were captured.
   */
  readonly alignment?: Record<string, string>;
};

/**
 * Where a part's 3D body comes from, read from the converter's input (the model resolver's output):
 *
 * - `pack <entry> turn <degrees>`: the pack model the part's kind, name and pad fit resolved to, turned by the fit.
 * - `kicad:<entry>`: the pack model a `kicad:` footprint names.
 * - `built-in`: tscircuit's own body for the footprinter string or JSCAD model (converter, jscad-electronics).
 * - `generic`: Tau's generic body (a part drawn from nothing, a placeholder or an inline footprint).
 * - `authored`: a model the circuit names (project file, `data:` URL, asset store).
 * - `none`: no model and nothing to draw one from.
 */
export type ModelSource =
  | `pack ${string} turn ${number}`
  | `kicad:${string}`
  | 'built-in'
  | 'generic'
  | 'authored'
  | 'none';

const countBy = <T>(items: readonly T[], key: (item: T) => string | undefined): Record<string, number> => {
  const counts = new Map<string, number>();
  for (const item of items) {
    const name = key(item);
    if (name !== undefined) {
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  return Object.fromEntries([...counts].toSorted(([left], [right]) => left.localeCompare(right)));
};

const sortKeys = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map((item) => sortKeys(item));
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .toSorted(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, sortKeys(item)]),
    );
  }
  return value;
};

const isRouteElement = (element: CorpusElement): boolean => element.type === 'pcb_trace' || element.type === 'pcb_via';

// Web Crypto, not `node:crypto`: `src/` stays free of Node-only imports.
const sha256 = async (text: string): Promise<string> => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
};

/**
 * The route elements (`pcb_trace`, `pcb_via`) in emission order with every object's keys sorted, as
 * JSON. Key order is the only thing canonicalised: ids, numbers and element order are the engine's,
 * so any change to the copper or to how the engine names it changes the hash.
 *
 * @param circuitJson - A settled circuit.
 * @returns The canonical JSON text that `routeSha256` hashes.
 */
export const canonicalRouteJson = (circuitJson: readonly CorpusElement[]): string =>
  JSON.stringify(circuitJson.filter((element) => isRouteElement(element)).map((element) => sortKeys(element)));

/**
 * The route hash the 2026-12-09 review's `core-route-probe.tsx` recorded: the route elements exactly
 * as the engine emitted them. Kept so a run can be compared with that evidence.
 *
 * @param circuitJson - A settled circuit.
 * @returns The hex SHA-256.
 */
export const probeRouteSha256 = async (circuitJson: readonly CorpusElement[]): Promise<string> =>
  sha256(JSON.stringify(circuitJson.filter((element) => isRouteElement(element))));

/**
 * Measures a settled circuit.
 *
 * @param circuitJson - A settled circuit.
 * @returns Its routing and structure counts.
 */
export const measureCircuit = async (circuitJson: readonly CorpusElement[]): Promise<CircuitMeasurement> => {
  const types = countBy(circuitJson, (element) => element.type);
  return {
    errors: countBy(circuitJson, (element) => (element.type.endsWith('_error') ? element.type : undefined)),
    pcbTrace: types['pcb_trace'] ?? 0,
    pcbVia: types['pcb_via'] ?? 0,
    routeSha256: await sha256(canonicalRouteJson(circuitJson)),
    schematicSheets: types['schematic_sheet'] ?? 0,
    cadComponents: types['cad_component'] ?? 0,
  };
};

/**
 * Names of the components that carry a `cad_component`, in emission order.
 *
 * @param circuitJson - A settled circuit.
 * @returns One name per `cad_component`.
 */
export const modelledComponentNames = (circuitJson: readonly CorpusElement[]): string[] => {
  const names = new Map<unknown, string>();
  for (const element of circuitJson) {
    if (element.type === 'source_component' && typeof element['name'] === 'string') {
      names.set(element['source_component_id'], element['name']);
    }
  }
  return circuitJson
    .filter((element) => element.type === 'cad_component')
    .map((element) => names.get(element['source_component_id']) ?? String(element['source_component_id']));
};

const stringOf = (element: CorpusElement | undefined, key: string): string | undefined => {
  const value = element?.[key];
  return typeof value === 'string' && value !== '' ? value : undefined;
};

const rotationZ = (element: CorpusElement | undefined): number => {
  const rotation = element?.['rotation'];
  const z: unknown = rotation !== null && typeof rotation === 'object' ? Reflect.get(rotation, 'z') : undefined;
  return typeof z === 'number' ? z : 0;
};

const modelUrlFields = ['model_stl_url', 'model_obj_url', 'model_glb_url', 'model_gltf_url', 'model_step_url'];

/**
 * The model source of every `cad_component`, keyed by its component's name, read from what the model resolver
 * handed the converter. A pack model's turn is the resolver's change to the part's Z rotation.
 *
 * @param circuitJson - The settled circuit (the handle's circuit JSON).
 * @param converterInput - The converter's input for that circuit: the resolver's output of the conversion that drew it.
 * @returns Each part's {@link ModelSource}, keys sorted; a name shared by several parts joins their sources with `, `.
 */
export const measureModelSources = async (
  circuitJson: readonly CorpusElement[],
  converterInput: readonly CorpusElement[],
): Promise<Record<string, string>> => {
  const pack = await loadKicadPack();
  const names = new Map(
    circuitJson
      .filter((element) => element.type === 'source_component')
      .map((element) => [element['source_component_id'], stringOf(element, 'name')] as const),
  );
  const authoredOf = new Map(
    circuitJson
      .filter((element) => element.type === 'cad_component')
      .map((element) => [element['cad_component_id'], element] as const),
  );
  const sourceOf = (element: CorpusElement): ModelSource => {
    const authored = authoredOf.get(element['cad_component_id']);
    const glb = stringOf(element, 'model_glb_url');
    if (glb?.startsWith(genericBodyPrefix)) {
      return 'generic';
    }
    const entry = glb === undefined ? undefined : pack.ofModelUrl(glb);
    if (entry) {
      const kicadUrl = stringOf(authored, 'model_step_url') ?? stringOf(authored, 'model_wrl_url');
      if (kicadUrl !== undefined && kicadNameOfModelUrl(kicadUrl) === entry.name) {
        return `kicad:${entry.name}`;
      }
      const turn = (((rotationZ(element) - rotationZ(authored)) % 360) + 360) % 360;
      return `pack ${entry.name} turn ${turn}`;
    }
    if (modelUrlFields.some((field) => stringOf(element, field) !== undefined)) {
      return 'authored';
    }
    return stringOf(element, 'footprinter_string') !== undefined || Boolean(element['model_jscad'])
      ? 'built-in'
      : 'none';
  };
  const sources = new Map<string, ModelSource[]>();
  for (const element of converterInput.filter((candidate) => candidate.type === 'cad_component')) {
    const name = names.get(element['source_component_id']) ?? String(element['source_component_id']);
    sources.set(name, [...(sources.get(name) ?? []), sourceOf(element)]);
  }
  return Object.fromEntries(
    [...sources]
      .toSorted(([left], [right]) => left.localeCompare(right))
      .map(([name, each]) => [name, each.join(', ')]),
  );
};

/**
 * Measures the `board` view. `meshNodeNames` holds the names of GLB nodes that carry a mesh
 * themselves or through a descendant; the converter names each body after its component.
 *
 * @param input - The settled circuit, whether the view rendered, its mesh node names, issue severities and model sources.
 * @returns The view's outcome.
 */
export const measureBoard = (input: {
  readonly circuitJson: readonly CorpusElement[];
  readonly rendered: boolean;
  readonly meshNodeNames: ReadonlySet<string>;
  readonly issueSeverities: readonly string[];
  /** The view's {@link measureModelSources}, when the converter's input was captured. */
  readonly modelSources?: Record<string, string>;
  /** The view's {@link measurePartAlignment}, when the converter's input and output were captured. */
  readonly alignment?: Record<string, string>;
}): BoardMeasurement => ({
  rendered: input.rendered,
  componentsWithoutBody: modelledComponentNames(input.circuitJson)
    .filter((name) => !input.rendered || !input.meshNodeNames.has(name))
    .toSorted((left, right) => left.localeCompare(right)),
  issues: countBy(input.issueSeverities, (severity) => severity),
  ...(input.modelSources === undefined ? {} : { modelSources: input.modelSources }),
  ...(input.alignment === undefined ? {} : { alignment: input.alignment }),
});

/**
 * Each modelled component's alignment with its own copper, measured on the converter's GLB with the check the kernel
 * applies to KiCad and downloaded models (`engine/alignment.ts`), for every part whatever its model:
 *
 * - `tht <mm>` or `smd <mm>`: the rule and the residual; ` misaligned` follows when it is over tolerance.
 * - `generic`: Tau's generic body, which stands for a missing model and is not judged.
 * - `unjudged <reason>`: no copper, no vertices, or copper of a shape the check does not read.
 * - `none`: no part node in the GLB.
 *
 * @param circuitJson - The settled circuit (the handle's circuit JSON).
 * @param converterInput - The converter's input for that circuit (the resolver's output).
 * @param glb - The converter's GLB of that input, read.
 * @returns Each part's alignment, keys sorted; a name shared by several parts joins theirs with `, `.
 */
export const measurePartAlignment = (
  circuitJson: readonly CorpusElement[],
  converterInput: readonly CorpusElement[],
  glb: GltfDocument,
): Record<string, string> => {
  const names = new Map(
    circuitJson
      .filter((element) => element.type === 'source_component')
      .map((element) => [element['source_component_id'], stringOf(element, 'name')] as const),
  );
  const nodes = new Map<unknown, GltfNode>();
  for (const node of glb.getRoot().listNodes()) {
    const metadata: unknown = node.getMesh() ? Reflect.get(node.getExtras(), 'tscircuit') : undefined;
    const id: unknown =
      metadata !== null && typeof metadata === 'object' ? Reflect.get(metadata, 'cad_component_id') : undefined;
    if (typeof id === 'string') {
      nodes.set(id, node);
    }
  }
  const board = circuitJson.find((element) => element.type === 'pcb_board');
  const thickness = typeof board?.['thickness'] === 'number' ? board['thickness'] : 1.6;
  const layers = new Map(
    circuitJson
      .filter((element) => element.type === 'pcb_component')
      .map((element) => [element['pcb_component_id'], stringOf(element, 'layer')] as const),
  );
  const alignmentOf = (element: CorpusElement): string => {
    if (stringOf(element, 'model_glb_url')?.startsWith(genericBodyPrefix)) {
      return 'generic';
    }
    const node = nodes.get(element['cad_component_id']);
    const pcbComponentId = stringOf(element, 'pcb_component_id');
    if (!node || pcbComponentId === undefined) {
      return 'none';
    }
    const copper = partCopper(circuitJson.filter((part) => part['pcb_component_id'] === pcbComponentId));
    if (!copper) {
      return 'unjudged unread-copper';
    }
    const bottom = layers.get(pcbComponentId) === 'bottom';
    const { position } = element;
    const z: unknown = position !== null && typeof position === 'object' ? Reflect.get(position, 'z') : undefined;
    const alignment = measureAlignment(boardMeshOfNode(node), copper, {
      surface: typeof z === 'number' ? z : (bottom ? -thickness : thickness) / 2,
      inward: bottom ? 1 : -1,
      thickness,
    });
    return alignment.rule === 'unjudged'
      ? `unjudged ${alignment.reason}`
      : `${alignment.rule} ${alignment.residual.toFixed(2)}${alignment.aligned ? '' : ' misaligned'}`;
  };
  const alignments = new Map<string, string[]>();
  for (const element of converterInput.filter((candidate) => candidate.type === 'cad_component')) {
    const name = names.get(element['source_component_id']) ?? String(element['source_component_id']);
    alignments.set(name, [...(alignments.get(name) ?? []), alignmentOf(element)]);
  }
  return Object.fromEntries(
    [...alignments]
      .toSorted(([left], [right]) => left.localeCompare(right))
      .map(([name, each]) => [name, each.join(', ')]),
  );
};
