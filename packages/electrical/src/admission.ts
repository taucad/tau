import {
  electricalBoardIdSchema,
  electricalComponentIdSchema,
  electricalLayerIdSchema,
  electricalMarkerIdSchema,
  electricalNetIdSchema,
  electricalPadIdSchema,
  electricalPourIdSchema,
  electricalTraceIdSchema,
  electricalViaIdSchema,
} from '#electrical-ids.js';
import type {
  AdmitElectricalOutcome,
  ElectricalBoard,
  ElectricalComponent,
  ElectricalComponentSide,
  ElectricalIssue,
  ElectricalIssueCode,
  ElectricalLayer,
  ElectricalLayerKind,
  ElectricalLimits,
  ElectricalMarker,
  ElectricalMarkerSeverity,
  ElectricalNet,
  ElectricalPad,
  ElectricalPoint,
  ElectricalPolyline,
  ElectricalPour,
  ElectricalShape,
  ElectricalSide,
  ElectricalTrace,
  ElectricalVia,
  TauElectricalPayload,
} from '#types.js';
import type {
  ElectricalBoardId,
  ElectricalComponentId,
  ElectricalLayerId,
  ElectricalNetId,
  ElectricalObjectId,
} from '#electrical-ids.js';

/** Default {@link ElectricalLimits.maxBytes}: 8 MiB. */
const defaultMaxBytes = 8 * 1024 * 1024;
/** Default {@link ElectricalLimits.maxObjects}. */
const defaultMaxObjects = 200_000;

/** The recovery sentence each issue code carries. */
/* eslint-disable @typescript-eslint/naming-convention -- Keys are the wire issue codes. */
const recoveries: Readonly<Record<ElectricalIssueCode, string>> = {
  TOO_LARGE: 'Raise the limit for a trusted source, or have the producer pack traces and pours.',
  MALFORMED_JSON: 'Write the document with serializeElectrical.',
  UNSUPPORTED_SCHEMA: 'Upgrade the reader, or have the producer write schemaVersion 1.',
  INVALID_UNIT: 'Write lengths in millimetres and angles in degrees: units { length: "mm", angle: "deg" }.',
  INVALID_SHAPE: 'Write the field as TauElectricalPayload describes.',
  INVALID_ID: "Mint the id with its kind's schema, such as electricalPadIdSchema.",
  DUPLICATE_ID: 'Give each object a unique id; append #2 to a repeated designator or pin.',
  UNKNOWN_REFERENCE: 'Add the referenced object to the document, or remove the reference.',
  INVALID_NUMBER: 'Write finite numbers, and non-negative sizes, in board millimetres.',
  ODD_COORDINATES: 'Write coordinate arrays as x, y pairs: [x0, y0, x1, y1, …].',
  TOO_MANY: 'Split the board, or raise the limit for a trusted source.',
  UNKNOWN_VALUE: 'None needed: the value was read as its fallback. Upgrade the reader to use it.',
  DROPPED_REFERENCE: 'None needed to read the document; the producer should reference an object that exists.',
  MISSING_COMPONENT: 'Write the part into TAU_cad_topology with the same component id.',
  INVALID_BINDING: 'Bind every board to an existing node of the final document with a 16-number matrix.',
};
/* eslint-enable @typescript-eslint/naming-convention -- End wire issue codes. */

/** What one inspection collects. */
type Inspection = {
  readonly issues: ElectricalIssue[];
  readonly warnings: ElectricalIssue[];
};

/** A value and the JSON path it was read from. */
type At = { readonly value: unknown; readonly path: string };

/** An issue before its recovery sentence is attached. */
type Finding = { readonly code: ElectricalIssueCode; readonly path: string; readonly message: string };

/**
 * Attach the recovery sentence of a finding's code.
 *
 * @param finding - The code, path and message.
 * @returns The finding with its recovery sentence.
 */
export const issueOf = ({ code, path, message }: Finding): ElectricalIssue => ({
  code,
  path,
  message,
  recovery: recoveries[code],
});

/**
 * Record an issue. Typed as the reader's own result, so a reader can return it in place of a value.
 *
 * @param inspection - Where the issue is recorded.
 * @param finding - The issue.
 * @returns Nothing: the reader read no value.
 */
const fail = <T>(inspection: Inspection, finding: Finding): T | undefined => {
  inspection.issues.push(issueOf(finding));
  return undefined;
};

const warn = (inspection: Inspection, finding: Finding): void => {
  inspection.warnings.push(issueOf(finding));
};

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const describe = (value: unknown): string =>
  value === null ? 'null' : Array.isArray(value) ? 'an array' : `a ${typeof value}`;

const field = (record: Readonly<Record<string, unknown>>, key: string, path: string): At => ({
  value: record[key],
  path: `${path}.${key}`,
});

const readRecord = (inspection: Inspection, { value, path }: At): Readonly<Record<string, unknown>> | undefined =>
  isRecord(value)
    ? value
    : fail(inspection, {
        code: 'INVALID_SHAPE',
        path,
        message: `Expected an object at ${path}, found ${describe(value)}.`,
      });

const readArray = (inspection: Inspection, { value, path }: At): readonly unknown[] | undefined =>
  Array.isArray(value)
    ? value
    : fail(inspection, {
        code: 'INVALID_SHAPE',
        path,
        message: `Expected an array at ${path}, found ${describe(value)}.`,
      });

const readString = (inspection: Inspection, { value, path }: At): string | undefined =>
  typeof value === 'string'
    ? value
    : fail(inspection, {
        code: 'INVALID_SHAPE',
        path,
        message: `Expected a string at ${path}, found ${describe(value)}.`,
      });

/**
 * Read an optional string: absent is fine, present must be a string. `null` reads as absent.
 *
 * @param inspection - Where issues are recorded.
 * @param at - The value and its path.
 * @returns The string, or `undefined` when absent or invalid.
 */
const readOptionalString = (inspection: Inspection, at: At): string | undefined =>
  at.value === undefined || at.value === null ? undefined : readString(inspection, at);

const readNumber = (inspection: Inspection, { value, path }: At): number | undefined => {
  if (typeof value !== 'number') {
    return fail(inspection, {
      code: 'INVALID_SHAPE',
      path,
      message: `Expected a number at ${path}, found ${describe(value)}.`,
    });
  }
  return Number.isFinite(value)
    ? value
    : fail(inspection, {
        code: 'INVALID_NUMBER',
        path,
        message: `Expected a finite number at ${path}, found ${String(value)}.`,
      });
};

/**
 * Read a finite number that is zero or more: a width, diameter, thickness or size.
 *
 * @param inspection - Where issues are recorded.
 * @param at - The value and its path.
 * @returns The size, or `undefined` when invalid.
 */
const readSize = (inspection: Inspection, at: At): number | undefined => {
  const value = readNumber(inspection, at);
  return value === undefined || value >= 0
    ? value
    : fail(inspection, {
        code: 'INVALID_NUMBER',
        path: at.path,
        message: `Expected a size of zero or more at ${at.path}, found ${String(value)}.`,
      });
};

const readNumbers = (inspection: Inspection, at: At): number[] | undefined => {
  const array = readArray(inspection, at);
  if (array === undefined) {
    return undefined;
  }
  const numbers = array.map((value, index) => readNumber(inspection, { value, path: `${at.path}[${String(index)}]` }));
  return numbers.every((value) => value !== undefined) ? numbers : undefined;
};

const readPoint = (inspection: Inspection, at: At): ElectricalPoint | undefined => {
  const numbers = readNumbers(inspection, at);
  if (numbers === undefined) {
    return undefined;
  }
  const [x, y] = numbers;
  return numbers.length === 2 && x !== undefined && y !== undefined
    ? [x, y]
    : fail(inspection, { code: 'INVALID_SHAPE', path: at.path, message: `Expected [x, y] at ${at.path}.` });
};

const readNonNegativePoint = (inspection: Inspection, at: At): ElectricalPoint | undefined => {
  const point = readPoint(inspection, at);
  return point === undefined || (point[0] >= 0 && point[1] >= 0)
    ? point
    : fail(inspection, {
        code: 'INVALID_NUMBER',
        path: at.path,
        message: `Expected a size of zero or more at ${at.path}.`,
      });
};

const readPolyline = (inspection: Inspection, at: At): ElectricalPolyline | undefined => {
  const numbers = readNumbers(inspection, at);
  return numbers === undefined || numbers.length % 2 === 0
    ? numbers
    : fail(inspection, {
        code: 'ODD_COORDINATES',
        path: at.path,
        message: `Expected x, y pairs at ${at.path}, found ${String(numbers.length)} values.`,
      });
};

const readRings = (inspection: Inspection, at: At): ElectricalPolyline[] | undefined => {
  const array = readArray(inspection, at);
  if (array === undefined) {
    return undefined;
  }
  const rings = array.map((value, index) => readPolyline(inspection, { value, path: `${at.path}[${String(index)}]` }));
  return rings.every((ring) => ring !== undefined) ? rings : undefined;
};

/** The schema and noun of one id kind. */
type IdKind<T> = {
  readonly schema: { safeParse: (value: unknown) => { success: true; data: T } | { success: false } };
  readonly noun: string;
};

const boardIds: IdKind<ElectricalBoardId> = { schema: electricalBoardIdSchema, noun: 'board id (board:…)' };
const layerIds: IdKind<ElectricalLayerId> = { schema: electricalLayerIdSchema, noun: 'layer id (layer:…)' };
const netIds: IdKind<ElectricalNetId> = { schema: electricalNetIdSchema, noun: 'net id (net:…)' };
const componentIds: IdKind<ElectricalComponentId> = {
  schema: electricalComponentIdSchema,
  noun: 'component id (component:…)',
};
const objectKinds: ReadonlyArray<IdKind<ElectricalObjectId>> = [
  componentIds,
  { schema: electricalPadIdSchema, noun: 'pad id' },
  netIds,
  { schema: electricalTraceIdSchema, noun: 'trace id' },
  { schema: electricalViaIdSchema, noun: 'via id' },
  { schema: electricalPourIdSchema, noun: 'pour id' },
];

const readId = <T>(inspection: Inspection, kind: IdKind<T>, at: At): T | undefined => {
  const parsed = kind.schema.safeParse(at.value);
  return parsed.success
    ? parsed.data
    : fail(inspection, { code: 'INVALID_ID', path: at.path, message: `Expected a ${kind.noun} at ${at.path}.` });
};

const readOptionalId = <T>(inspection: Inspection, kind: IdKind<T>, at: At): T | undefined =>
  at.value === undefined ? undefined : readId(inspection, kind, at);

const readObjectId = (inspection: Inspection, at: At): ElectricalObjectId | undefined => {
  for (const kind of objectKinds) {
    const parsed = kind.schema.safeParse(at.value);
    if (parsed.success) {
      return parsed.data;
    }
  }
  return fail(inspection, {
    code: 'INVALID_ID',
    path: at.path,
    message: `Expected a component, pad, net, trace, via or pour id at ${at.path}.`,
  });
};

const readIds = <T>(inspection: Inspection, kind: IdKind<T>, at: At): T[] | undefined => {
  const array = readArray(inspection, at);
  if (array === undefined) {
    return undefined;
  }
  const ids = array.map((value, index) => readId(inspection, kind, { value, path: `${at.path}[${String(index)}]` }));
  return ids.every((id) => id !== undefined) ? ids : undefined;
};

const layerKinds: ReadonlySet<string> = new Set<ElectricalLayerKind>([
  'copper',
  'mask',
  'silkscreen',
  'paste',
  'fabrication',
  'courtyard',
  'edge',
  'drill',
  'through',
  'unknown',
]);
const sides: ReadonlySet<string> = new Set<ElectricalSide>(['top', 'inner', 'bottom']);
const componentSides: ReadonlySet<string> = new Set<ElectricalComponentSide>(['top', 'bottom', 'unknown']);
const severities: ReadonlySet<string> = new Set<ElectricalMarkerSeverity>(['error', 'warning', 'info', 'unknown']);
const shapeTypes: ReadonlySet<string> = new Set<ElectricalShape['type']>(['circle', 'rect', 'polygon', 'unknown']);

/**
 * Read a labelling enum: an unknown string degrades to `fallback` with a warning.
 *
 * @param inspection - Where issues and warnings are recorded.
 * @param allowed - The known values and the fallback.
 * @param at - The value and its path.
 * @returns The value or its fallback, or `false` when it is not a string.
 */
const readLabel = <T extends string>(
  inspection: Inspection,
  allowed: { readonly values: ReadonlySet<string>; readonly fallback: T | undefined },
  at: At,
): T | undefined | false => {
  const value = readString(inspection, at);
  if (value === undefined) {
    return false;
  }
  if (allowed.values.has(value)) {
    return value as T;
  }
  warn(inspection, {
    code: 'UNKNOWN_VALUE',
    path: at.path,
    message: `"${value}" at ${at.path} is not known to this reader.`,
  });
  return allowed.fallback;
};

/**
 * Read one collection item by item.
 *
 * @param inspection - Where issues are recorded.
 * @param at - The collection and its path.
 * @param readItem - Reads one object at its path.
 * @returns The items, or `undefined` when the collection or any item is invalid.
 */
const readCollection = <T>(
  inspection: Inspection,
  at: At,
  readItem: (record: Readonly<Record<string, unknown>>, path: string) => T | undefined,
): T[] | undefined => {
  const array = readArray(inspection, at);
  if (array === undefined) {
    return undefined;
  }
  const items = array.map((value, index) => {
    const path = `${at.path}[${String(index)}]`;
    const record = readRecord(inspection, { value, path });
    return record === undefined ? undefined : readItem(record, path);
  });
  return items.every((item) => item !== undefined) ? items : undefined;
};

/**
 * Spread helper for optional fields.
 *
 * @param key - The field name.
 * @param value - The field value.
 * @returns `{ key: value }` when the value is defined, else an empty object.
 */
const optional = <K extends string, V>(key: K, value: V | undefined): Partial<Record<K, V>> => {
  const entry: Partial<Record<K, V>> = {};
  if (value !== undefined) {
    entry[key] = value;
  }
  return entry;
};

/**
 * Whether a reader recorded no issue since `before`.
 *
 * @param inspection - Where the reader records issues.
 * @param before - The issue count when the reader started.
 * @returns `true` when every field was read.
 */
const allRead = (inspection: Inspection, before: number): boolean => inspection.issues.length === before;

const readLayer = (inspection: Inspection, record: Readonly<Record<string, unknown>>, path: string) => {
  const before = inspection.issues.length;
  const id = readId(inspection, layerIds, field(record, 'id', path));
  const name = readString(inspection, field(record, 'name', path));
  const kind = readLabel<ElectricalLayerKind>(
    inspection,
    { values: layerKinds, fallback: 'unknown' },
    field(record, 'kind', path),
  );
  const sideAt = field(record, 'side', path);
  const side =
    sideAt.value === undefined
      ? undefined
      : readLabel<ElectricalSide>(inspection, { values: sides, fallback: undefined }, sideAt);
  if (
    !allRead(inspection, before) ||
    id === undefined ||
    name === undefined ||
    kind === undefined ||
    kind === false ||
    side === false
  ) {
    return undefined;
  }
  return { id, name, kind, ...optional('side', side) } satisfies ElectricalLayer;
};

const readBoard = (inspection: Inspection, record: Readonly<Record<string, unknown>>, path: string) => {
  const before = inspection.issues.length;
  const id = readId(inspection, boardIds, field(record, 'id', path));
  const outline = readRings(inspection, field(record, 'outline', path));
  const thickness = readSize(inspection, field(record, 'thickness', path));
  const layers = readCollection(inspection, field(record, 'layers', path), (layer, layerPath) =>
    readLayer(inspection, layer, layerPath),
  );
  if (
    !allRead(inspection, before) ||
    id === undefined ||
    outline === undefined ||
    thickness === undefined ||
    layers === undefined
  ) {
    return undefined;
  }
  return { id, outline, thickness, layers } satisfies ElectricalBoard;
};

const readNet = (inspection: Inspection, record: Readonly<Record<string, unknown>>, path: string) => {
  const id = readId(inspection, netIds, field(record, 'id', path));
  const name = readString(inspection, field(record, 'name', path));
  return id === undefined || name === undefined ? undefined : ({ id, name } satisfies ElectricalNet);
};

const readSource = (inspection: Inspection, at: At): Readonly<Record<string, string>> | undefined | false => {
  if (at.value === undefined) {
    return undefined;
  }
  const record = readRecord(inspection, at);
  if (record === undefined) {
    return false;
  }
  const entries = Object.entries(record).map(
    ([key, value]) => [key, readString(inspection, { value, path: `${at.path}.${key}` })] as const,
  );
  return entries.every((entry): entry is readonly [string, string] => entry[1] !== undefined)
    ? Object.fromEntries(entries)
    : false;
};

const readComponent = (inspection: Inspection, record: Readonly<Record<string, unknown>>, path: string) => {
  const before = inspection.issues.length;
  const id = readId(inspection, componentIds, field(record, 'id', path));
  const board = readOptionalId(inspection, boardIds, field(record, 'board', path));
  const refdes = readString(inspection, field(record, 'refdes', path));
  const kind = readOptionalString(inspection, field(record, 'kind', path));
  const value = readOptionalString(inspection, field(record, 'value', path));
  const mpn = readOptionalString(inspection, field(record, 'mpn', path));
  const manufacturer = readOptionalString(inspection, field(record, 'manufacturer', path));
  const footprint = readOptionalString(inspection, field(record, 'footprint', path));
  const side = readLabel<ElectricalComponentSide>(
    inspection,
    { values: componentSides, fallback: 'unknown' },
    field(record, 'side', path),
  );
  const at = readPoint(inspection, field(record, 'at', path));
  const rotation = readNumber(inspection, field(record, 'rotation', path));
  const sizeAt = field(record, 'size', path);
  const size = sizeAt.value === undefined ? undefined : readNonNegativePoint(inspection, sizeAt);
  const source = readSource(inspection, field(record, 'source', path));
  if (
    !allRead(inspection, before) ||
    id === undefined ||
    refdes === undefined ||
    side === undefined ||
    side === false ||
    at === undefined ||
    rotation === undefined ||
    source === false
  ) {
    return undefined;
  }
  return {
    id,
    ...optional('board', board),
    refdes,
    ...optional('kind', kind),
    ...optional('value', value),
    ...optional('mpn', mpn),
    ...optional('manufacturer', manufacturer),
    ...optional('footprint', footprint),
    side,
    at,
    rotation,
    ...optional('size', size),
    ...optional('source', source),
  } satisfies ElectricalComponent;
};

const readShape = (inspection: Inspection, at: At): ElectricalShape | undefined => {
  const record = readRecord(inspection, at);
  if (record === undefined) {
    return undefined;
  }
  const before = inspection.issues.length;
  const typeAt = field(record, 'type', at.path);
  const type = readLabel<ElectricalShape['type']>(inspection, { values: shapeTypes, fallback: 'unknown' }, typeAt);
  if (type === 'circle') {
    const center = readPoint(inspection, field(record, 'at', at.path));
    const diameter = readSize(inspection, field(record, 'diameter', at.path));
    return center === undefined || diameter === undefined ? undefined : { type, at: center, diameter };
  }
  if (type === 'rect') {
    const center = readPoint(inspection, field(record, 'at', at.path));
    const size = readNonNegativePoint(inspection, field(record, 'size', at.path));
    const rotationAt = field(record, 'rotation', at.path);
    const rotation = rotationAt.value === undefined ? undefined : readNumber(inspection, rotationAt);
    const radiusAt = field(record, 'radius', at.path);
    const radius = radiusAt.value === undefined ? undefined : readSize(inspection, radiusAt);
    if (!allRead(inspection, before) || center === undefined || size === undefined) {
      return undefined;
    }
    return { type, at: center, size, ...optional('rotation', rotation), ...optional('radius', radius) };
  }
  if (type === 'polygon') {
    const rings = readRings(inspection, field(record, 'rings', at.path));
    return rings === undefined ? undefined : { type, rings };
  }
  // A shape type this reader does not know keeps the pad, without copper to draw or hit; a non-string type is invalid.
  return type === 'unknown' ? { type } : undefined;
};

const readHole = (inspection: Inspection, at: At): ElectricalPad['hole'] | false => {
  if (at.value === undefined || at.value === null) {
    return undefined;
  }
  const record = readRecord(inspection, at);
  if (record === undefined) {
    return false;
  }
  const size = readNonNegativePoint(inspection, field(record, 'size', at.path));
  const platedAt = field(record, 'plated', at.path);
  if (typeof platedAt.value !== 'boolean') {
    fail(inspection, {
      code: 'INVALID_SHAPE',
      path: platedAt.path,
      message: `Expected true or false at ${platedAt.path}.`,
    });
    return false;
  }
  return size === undefined ? false : { size, plated: platedAt.value };
};

const readPad = (inspection: Inspection, record: Readonly<Record<string, unknown>>, path: string) => {
  const before = inspection.issues.length;
  const id = readId(inspection, { schema: electricalPadIdSchema, noun: 'pad id (pad:…)' }, field(record, 'id', path));
  const component = readId(inspection, componentIds, field(record, 'component', path));
  const pin = readString(inspection, field(record, 'pin', path));
  const name = readOptionalString(inspection, field(record, 'name', path));
  const net = readOptionalId(inspection, netIds, field(record, 'net', path));
  const layers = readIds(inspection, layerIds, field(record, 'layers', path));
  const shape = readShape(inspection, field(record, 'shape', path));
  const hole = readHole(inspection, field(record, 'hole', path));
  if (
    !allRead(inspection, before) ||
    id === undefined ||
    component === undefined ||
    pin === undefined ||
    layers === undefined ||
    shape === undefined ||
    hole === false
  ) {
    return undefined;
  }
  return {
    id,
    component,
    pin,
    ...optional('name', name),
    ...optional('net', net),
    layers,
    shape,
    ...optional('hole', hole),
  } satisfies ElectricalPad;
};

const readTrace = (inspection: Inspection, record: Readonly<Record<string, unknown>>, path: string) => {
  const before = inspection.issues.length;
  const id = readId(
    inspection,
    { schema: electricalTraceIdSchema, noun: 'trace id (trace:…)' },
    field(record, 'id', path),
  );
  const board = readOptionalId(inspection, boardIds, field(record, 'board', path));
  const net = readOptionalId(inspection, netIds, field(record, 'net', path));
  const layer = readId(inspection, layerIds, field(record, 'layer', path));
  const width = readSize(inspection, field(record, 'width', path));
  const points = readPolyline(inspection, field(record, 'points', path));
  if (
    !allRead(inspection, before) ||
    id === undefined ||
    layer === undefined ||
    width === undefined ||
    points === undefined
  ) {
    return undefined;
  }
  return { id, ...optional('board', board), ...optional('net', net), layer, width, points } satisfies ElectricalTrace;
};

const readVia = (inspection: Inspection, record: Readonly<Record<string, unknown>>, path: string) => {
  const before = inspection.issues.length;
  const id = readId(inspection, { schema: electricalViaIdSchema, noun: 'via id (via:…)' }, field(record, 'id', path));
  const board = readOptionalId(inspection, boardIds, field(record, 'board', path));
  const net = readOptionalId(inspection, netIds, field(record, 'net', path));
  const at = readPoint(inspection, field(record, 'at', path));
  const diameter = readSize(inspection, field(record, 'diameter', path));
  const drill = readSize(inspection, field(record, 'drill', path));
  const layers = readIds(inspection, layerIds, field(record, 'layers', path));
  if (
    !allRead(inspection, before) ||
    id === undefined ||
    at === undefined ||
    diameter === undefined ||
    drill === undefined ||
    layers === undefined
  ) {
    return undefined;
  }
  return {
    id,
    ...optional('board', board),
    ...optional('net', net),
    at,
    diameter,
    drill,
    layers,
  } satisfies ElectricalVia;
};

const readPour = (inspection: Inspection, record: Readonly<Record<string, unknown>>, path: string) => {
  const before = inspection.issues.length;
  const id = readId(
    inspection,
    { schema: electricalPourIdSchema, noun: 'pour id (pour:…)' },
    field(record, 'id', path),
  );
  const board = readOptionalId(inspection, boardIds, field(record, 'board', path));
  const net = readOptionalId(inspection, netIds, field(record, 'net', path));
  const layer = readId(inspection, layerIds, field(record, 'layer', path));
  const rings = readRings(inspection, field(record, 'rings', path));
  if (!allRead(inspection, before) || id === undefined || layer === undefined || rings === undefined) {
    return undefined;
  }
  return { id, ...optional('board', board), ...optional('net', net), layer, rings } satisfies ElectricalPour;
};

const readMarker = (inspection: Inspection, record: Readonly<Record<string, unknown>>, path: string) => {
  const before = inspection.issues.length;
  const id = readId(
    inspection,
    { schema: electricalMarkerIdSchema, noun: 'marker id (marker:…)' },
    field(record, 'id', path),
  );
  const board = readOptionalId(inspection, boardIds, field(record, 'board', path));
  const severity = readLabel<ElectricalMarkerSeverity>(
    inspection,
    { values: severities, fallback: 'unknown' },
    field(record, 'severity', path),
  );
  const code = readOptionalString(inspection, field(record, 'code', path));
  const message = readString(inspection, field(record, 'message', path));
  const at = readPoint(inspection, field(record, 'at', path));
  const layer = readOptionalId(inspection, layerIds, field(record, 'layer', path));
  const referencesAt = field(record, 'refs', path);
  const referencesArray = readArray(inspection, referencesAt);
  const references = referencesArray?.map((value, index) =>
    readObjectId(inspection, { value, path: `${referencesAt.path}[${String(index)}]` }),
  );
  if (
    !allRead(inspection, before) ||
    id === undefined ||
    severity === undefined ||
    severity === false ||
    message === undefined ||
    at === undefined ||
    references === undefined ||
    !references.every((reference) => reference !== undefined)
  ) {
    return undefined;
  }
  return {
    id,
    ...optional('board', board),
    severity,
    ...optional('code', code),
    message,
    at,
    ...optional('layer', layer),
    refs: references,
  } satisfies ElectricalMarker;
};

const readProducer = (inspection: Inspection, at: At): TauElectricalPayload['producer'] | false => {
  if (at.value === undefined) {
    return undefined;
  }
  const record = readRecord(inspection, at);
  if (record === undefined) {
    return false;
  }
  const name = readString(inspection, field(record, 'name', at.path));
  const version = readOptionalString(inspection, field(record, 'version', at.path));
  const versionValid = record['version'] === undefined || record['version'] === null || version !== undefined;
  return name === undefined || !versionValid ? false : { name, ...optional('version', version) };
};

/** The top-level collections, in document order. */
const collectionKeys = ['boards', 'nets', 'components', 'pads', 'traces', 'vias', 'pours', 'markers'] as const;

/**
 * Count every entry the limit covers, reading only lengths, so an oversized document is refused before it is walked.
 *
 * @param record - The parsed document.
 * @returns The entry count.
 */
const countObjects = (record: Readonly<Record<string, unknown>>): number => {
  let count = 0;
  for (const key of collectionKeys) {
    const value = record[key];
    if (!Array.isArray(value)) {
      continue;
    }
    count += value.length;
    for (const item of value) {
      const nested = isRecord(item)
        ? key === 'boards'
          ? item['layers']
          : key === 'markers'
            ? item['refs']
            : undefined
        : undefined;
      count += Array.isArray(nested) ? nested.length : 0;
    }
  }
  return count;
};

const checkUnique = (inspection: Inspection, items: ReadonlyArray<{ readonly id: string }>, path: string): void => {
  const seen = new Set<string>();
  for (const [index, { id }] of items.entries()) {
    if (seen.has(id)) {
      fail(inspection, { code: 'DUPLICATE_ID', path: `${path}[${String(index)}].id`, message: `${id} is duplicated.` });
    }
    seen.add(id);
  }
};

/**
 * Check ids, references and board membership of a structurally valid document; drop dangling marker refs.
 *
 * @param inspection - Where issues and warnings are recorded.
 * @param payload - The structurally valid document.
 * @returns The document with dangling marker refs removed.
 */
const resolveReferences = (inspection: Inspection, payload: TauElectricalPayload): TauElectricalPayload => {
  checkUnique(inspection, payload.boards, '$.boards');
  for (const [index, board] of payload.boards.entries()) {
    checkUnique(inspection, board.layers, `$.boards[${String(index)}].layers`);
  }
  for (const key of ['nets', 'components', 'pads', 'traces', 'vias', 'pours', 'markers'] as const) {
    checkUnique(inspection, payload[key], `$.${key}`);
  }

  const boardsById = new Map(payload.boards.map((board) => [board.id as string, board]));
  const firstBoard = payload.boards[0];
  const netIdSet = new Set<string>(payload.nets.map(({ id }) => id));
  const componentsById = new Map<string, ElectricalComponent>(
    payload.components.map((component) => [component.id, component]),
  );

  const unknown = (path: string, message: string): void => {
    fail(inspection, { code: 'UNKNOWN_REFERENCE', path, message });
  };
  const boardOf = (board: ElectricalBoardId | undefined, path: string): ElectricalBoard | undefined => {
    const resolved = board === undefined ? firstBoard : boardsById.get(board);
    if (resolved === undefined) {
      unknown(`${path}.board`, `${board ?? 'The first board'} is not a board of this document.`);
    }
    return resolved;
  };
  const checkNet = (net: ElectricalNetId | undefined, path: string): void => {
    if (net !== undefined && !netIdSet.has(net)) {
      unknown(`${path}.net`, `${net} is not a net of this document.`);
    }
  };
  const checkLayer = (
    board: ElectricalBoard | undefined,
    layer: { readonly id: ElectricalLayerId; readonly path: string },
  ): void => {
    if (board !== undefined && !board.layers.some(({ id }) => id === layer.id)) {
      unknown(layer.path, `${layer.id} is not a layer of ${board.id}.`);
    }
  };

  for (const [index, component] of payload.components.entries()) {
    boardOf(component.board, `$.components[${String(index)}]`);
  }
  for (const [index, pad] of payload.pads.entries()) {
    const path = `$.pads[${String(index)}]`;
    const component = componentsById.get(pad.component);
    if (component === undefined) {
      unknown(`${path}.component`, `${pad.component} is not a component of this document.`);
    }
    checkNet(pad.net, path);
    const board = component === undefined ? undefined : boardsById.get(component.board ?? firstBoard?.id ?? '');
    for (const [layerIndex, id] of pad.layers.entries()) {
      checkLayer(board, { id, path: `${path}.layers[${String(layerIndex)}]` });
    }
  }
  for (const [index, trace] of payload.traces.entries()) {
    const path = `$.traces[${String(index)}]`;
    checkNet(trace.net, path);
    checkLayer(boardOf(trace.board, path), { id: trace.layer, path: `${path}.layer` });
  }
  for (const [index, via] of payload.vias.entries()) {
    const path = `$.vias[${String(index)}]`;
    checkNet(via.net, path);
    const board = boardOf(via.board, path);
    for (const [layerIndex, id] of via.layers.entries()) {
      checkLayer(board, { id, path: `${path}.layers[${String(layerIndex)}]` });
    }
  }
  for (const [index, pour] of payload.pours.entries()) {
    const path = `$.pours[${String(index)}]`;
    checkNet(pour.net, path);
    checkLayer(boardOf(pour.board, path), { id: pour.layer, path: `${path}.layer` });
  }

  const referable = new Set<string>([
    ...netIdSet,
    ...componentsById.keys(),
    ...[payload.pads, payload.traces, payload.vias, payload.pours].flatMap((items) =>
      items.map(({ id }) => id as string),
    ),
  ]);
  const markers = payload.markers.map((marker, index) => {
    const path = `$.markers[${String(index)}]`;
    const board = boardOf(marker.board, path);
    if (marker.layer !== undefined) {
      checkLayer(board, { id: marker.layer, path: `${path}.layer` });
    }
    const references = marker.refs.filter((reference, referenceIndex) => {
      if (referable.has(reference)) {
        return true;
      }
      warn(inspection, {
        code: 'DROPPED_REFERENCE',
        path: `${path}.refs[${String(referenceIndex)}]`,
        message: `Marker ref ${reference} does not resolve and was dropped.`,
      });
      return false;
    });
    return references.length === marker.refs.length ? marker : { ...marker, refs: references };
  });
  return { ...payload, markers };
};

/** Result of inspecting one parsed value. */
type InspectionResult = Inspection & { readonly payload?: TauElectricalPayload };

/**
 * Inspect one parsed value as a version-1 document: version, units, counts, structure, ids, references.
 *
 * @param value - The parsed, untrusted value.
 * @param maxObjects - The object limit.
 * @returns The issues and warnings, and the typed document when there are no issues.
 */
export const inspectElectrical = (value: unknown, maxObjects: number = defaultMaxObjects): InspectionResult => {
  const inspection: Inspection = { issues: [], warnings: [] };
  const record = readRecord(inspection, { value, path: '$' });
  if (record === undefined) {
    return inspection;
  }
  if (record['schemaVersion'] !== 1) {
    fail(inspection, {
      code: 'UNSUPPORTED_SCHEMA',
      path: '$.schemaVersion',
      message: `Electrical schemaVersion ${String(record['schemaVersion'])} is not supported; this reader understands 1.`,
    });
    return inspection;
  }
  const { units } = record;
  if (!isRecord(units) || units['length'] !== 'mm' || units['angle'] !== 'deg') {
    fail(inspection, {
      code: 'INVALID_UNIT',
      path: '$.units',
      message: 'Electrical units must be { length: "mm", angle: "deg" }.',
    });
    return inspection;
  }
  const count = countObjects(record);
  if (count > maxObjects) {
    fail(inspection, {
      code: 'TOO_MANY',
      path: '$',
      message: `Electrical document has ${String(count)} objects; the limit is ${String(maxObjects)}.`,
    });
    return inspection;
  }

  const producer = readProducer(inspection, field(record, 'producer', '$'));
  const boards = readCollection(inspection, field(record, 'boards', '$'), (item, path) =>
    readBoard(inspection, item, path),
  );
  const nets = readCollection(inspection, field(record, 'nets', '$'), (item, path) => readNet(inspection, item, path));
  const components = readCollection(inspection, field(record, 'components', '$'), (item, path) =>
    readComponent(inspection, item, path),
  );
  const pads = readCollection(inspection, field(record, 'pads', '$'), (item, path) => readPad(inspection, item, path));
  const traces = readCollection(inspection, field(record, 'traces', '$'), (item, path) =>
    readTrace(inspection, item, path),
  );
  const vias = readCollection(inspection, field(record, 'vias', '$'), (item, path) => readVia(inspection, item, path));
  const pours = readCollection(inspection, field(record, 'pours', '$'), (item, path) =>
    readPour(inspection, item, path),
  );
  const markers = readCollection(inspection, field(record, 'markers', '$'), (item, path) =>
    readMarker(inspection, item, path),
  );
  if (
    inspection.issues.length > 0 ||
    producer === false ||
    boards === undefined ||
    nets === undefined ||
    components === undefined ||
    pads === undefined ||
    traces === undefined ||
    vias === undefined ||
    pours === undefined ||
    markers === undefined
  ) {
    return inspection;
  }
  const payload = resolveReferences(inspection, {
    schemaVersion: 1,
    units: { length: 'mm', angle: 'deg' },
    ...optional('producer', producer),
    boards,
    nets,
    components,
    pads,
    traces,
    vias,
    pours,
    markers,
  });
  return inspection.issues.length > 0 ? inspection : { ...inspection, payload };
};

const decoder = new TextDecoder('utf-8', { fatal: true });

/**
 * The UTF-8 length of text, so a text source meets the same byte limit as its encoded bytes. A UTF-16 unit encodes to
 * one to three bytes and a surrogate pair (two units) to four, so text longer than the limit, or short enough to fit at
 * three bytes a unit, is not counted; otherwise counting stops once the limit is passed.
 *
 * @param text - The text to measure.
 * @param limit - The byte limit, past which counting stops.
 * @returns Its UTF-8 length in bytes when that matters to the limit: at most `limit` exactly when the text fits.
 */
const utf8Length = (text: string, limit: number): number => {
  if (text.length > limit || text.length * 3 <= limit) {
    return text.length;
  }
  let bytes = 0;
  for (let index = 0; index < text.length && bytes <= limit; index++) {
    const point = text.codePointAt(index) ?? 0;
    if (point > 0xff_ff) {
      // A surrogate pair: one code point over two units.
      bytes += 4;
      index++;
    } else {
      bytes += point < 0x80 ? 1 : point < 0x8_00 ? 2 : 3;
    }
  }
  return bytes;
};

/**
 * Admit an untrusted serialized document, as a GLB bufferView or an SVG metadata block carries it. Admission checks
 * the length in UTF-8 bytes (text is measured as it would encode) before parsing, then the version, units, object count, structure, ids and references. Unknown fields are
 * ignored and left out of the admitted document. An enum value this reader does not know degrades with an
 * `UNKNOWN_VALUE` warning: a layer kind, component side, marker severity or pad shape type reads as `unknown` (a pad
 * of unknown shape is kept, and hit tests skip it), and an unknown layer side is left out. A marker ref that resolves
 * to nothing is dropped with a `DROPPED_REFERENCE` warning. Admission never throws.
 *
 * @param source - The document's text, or its UTF-8 bytes.
 * @param limits - Bounds on size and object count; defaults are 8 MiB and 200,000 objects.
 * @returns `admitted` with the typed document and any warnings, or `invalid` with coded issues.
 *
 * @public
 *
 * @example <caption>Refuse a version this reader does not know</caption>
 * ```typescript
 * import { admitElectrical } from '@taucad/electrical';
 *
 * const outcome = admitElectrical('{"schemaVersion":2}');
 * if (outcome.status === 'invalid') {
 *   console.log(outcome.issues[0]?.code); // 'UNSUPPORTED_SCHEMA'
 * }
 * ```
 */
export const admitElectrical = (
  source: string | Uint8Array<ArrayBuffer>,
  limits: ElectricalLimits = {},
): AdmitElectricalOutcome => {
  const maxBytes = limits.maxBytes ?? defaultMaxBytes;
  const size = typeof source === 'string' ? utf8Length(source, maxBytes) : source.byteLength;
  if (size > maxBytes) {
    return {
      status: 'invalid',
      issues: [
        issueOf({
          code: 'TOO_LARGE',
          path: '$',
          message: `Electrical document is ${String(size)} bytes; the limit is ${String(maxBytes)}.`,
        }),
      ],
    };
  }
  let value: unknown;
  try {
    value = JSON.parse(typeof source === 'string' ? source : decoder.decode(source));
  } catch {
    return {
      status: 'invalid',
      issues: [issueOf({ code: 'MALFORMED_JSON', path: '$', message: 'Electrical document is not UTF-8 JSON.' })],
    };
  }
  const result = inspectElectrical(value, limits.maxObjects);
  return result.payload === undefined
    ? { status: 'invalid', issues: result.issues }
    : { status: 'admitted', payload: result.payload, warnings: result.warnings };
};
