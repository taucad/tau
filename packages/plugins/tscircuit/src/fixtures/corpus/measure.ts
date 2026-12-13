/**
 * Measurements shared by the offline corpus gate (`src/corpus.test.ts`) and the acceptance script
 * (`scripts/acceptance.mts`), so a corpus baseline, a Tau render of the acceptance project and an
 * upstream run of either report the same numbers.
 */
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
};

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

/**
 * Measures the `board` view. `meshNodeNames` holds the names of GLB nodes that carry a mesh
 * themselves or through a descendant; the converter names each body after its component.
 *
 * @param input - The settled circuit, whether the view rendered, its mesh node names and issue severities.
 * @returns The view's outcome.
 */
export const measureBoard = (input: {
  readonly circuitJson: readonly CorpusElement[];
  readonly rendered: boolean;
  readonly meshNodeNames: ReadonlySet<string>;
  readonly issueSeverities: readonly string[];
}): BoardMeasurement => ({
  rendered: input.rendered,
  componentsWithoutBody: modelledComponentNames(input.circuitJson)
    .filter((name) => !input.rendered || !input.meshNodeNames.has(name))
    .toSorted((left, right) => left.localeCompare(right)),
  issues: countBy(input.issueSeverities, (severity) => severity),
});
