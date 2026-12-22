import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/** A board of the document (`board:0`). @public */
export type ElectricalBoardId = Id<'ElectricalBoardId', `board:${string}`>;
/** A layer of one board (`layer:top`). @public */
export type ElectricalLayerId = Id<'ElectricalLayerId', `layer:${string}`>;
/** A net: `net:<name>` for an authored net (durable), `net:~<n>` otherwise (this evaluation only). @public */
export type ElectricalNetId = Id<'ElectricalNetId', `net:${string}`>;
/** A placed part; the same string as its `TAU_cad_topology` component and manifest node id. @public */
export type ElectricalComponentId = Id<'ElectricalComponentId', `component:${string}`>;
/** A pad or pin of a component (`pad:u1.1`). @public */
export type ElectricalPadId = Id<'ElectricalPadId', `pad:${string}`>;
/** A same-layer, same-width copper run; evaluation-scoped. @public */
export type ElectricalTraceId = Id<'ElectricalTraceId', `trace:${string}`>;
/** A via; evaluation-scoped. @public */
export type ElectricalViaId = Id<'ElectricalViaId', `via:${string}`>;
/** A copper pour; evaluation-scoped. @public */
export type ElectricalPourId = Id<'ElectricalPourId', `pour:${string}`>;
/** A check marker; evaluation-scoped. @public */
export type ElectricalMarkerId = Id<'ElectricalMarkerId', `marker:${string}`>;

/** Parses a board id: `board:` and at least one more character, at most 512 in all. @public */
export const electricalBoardIdSchema: IdSchema<ElectricalBoardId> = idSchema(
  opaqueIdFormat({ noun: 'board id', maxLength: 512, alphabet: 'any' }).regex(
    /^board:./u,
    'Expected a board id: board: and a name.',
  ),
);

/** Parses a layer id: `layer:` and at least one more character, at most 512 in all. @public */
export const electricalLayerIdSchema: IdSchema<ElectricalLayerId> = idSchema(
  opaqueIdFormat({ noun: 'layer id', maxLength: 512, alphabet: 'any' }).regex(
    /^layer:./u,
    'Expected a layer id: layer: and a name.',
  ),
);

/** Parses a net id: `net:` and at least one more character, at most 512 in all. @public */
export const electricalNetIdSchema: IdSchema<ElectricalNetId> = idSchema(
  opaqueIdFormat({ noun: 'net id', maxLength: 512, alphabet: 'any' }).regex(
    /^net:./u,
    'Expected a net id: net: and a name.',
  ),
);

/** Parses a component id: `component:` and at least one more character, at most 512 in all. @public */
export const electricalComponentIdSchema: IdSchema<ElectricalComponentId> = idSchema(
  opaqueIdFormat({ noun: 'component id', maxLength: 512, alphabet: 'any' }).regex(
    /^component:./u,
    'Expected a component id: component: and a name.',
  ),
);

/** Parses a pad id: `pad:` and at least one more character, at most 512 in all. @public */
export const electricalPadIdSchema: IdSchema<ElectricalPadId> = idSchema(
  opaqueIdFormat({ noun: 'pad id', maxLength: 512, alphabet: 'any' }).regex(
    /^pad:./u,
    'Expected a pad id: pad: and a name.',
  ),
);

/** Parses a trace id: `trace:` and at least one more character, at most 512 in all. @public */
export const electricalTraceIdSchema: IdSchema<ElectricalTraceId> = idSchema(
  opaqueIdFormat({ noun: 'trace id', maxLength: 512, alphabet: 'any' }).regex(
    /^trace:./u,
    'Expected a trace id: trace: and a name.',
  ),
);

/** Parses a via id: `via:` and at least one more character, at most 512 in all. @public */
export const electricalViaIdSchema: IdSchema<ElectricalViaId> = idSchema(
  opaqueIdFormat({ noun: 'via id', maxLength: 512, alphabet: 'any' }).regex(
    /^via:./u,
    'Expected a via id: via: and a name.',
  ),
);

/** Parses a pour id: `pour:` and at least one more character, at most 512 in all. @public */
export const electricalPourIdSchema: IdSchema<ElectricalPourId> = idSchema(
  opaqueIdFormat({ noun: 'pour id', maxLength: 512, alphabet: 'any' }).regex(
    /^pour:./u,
    'Expected a pour id: pour: and a name.',
  ),
);

/** Parses a marker id: `marker:` and at least one more character, at most 512 in all. @public */
export const electricalMarkerIdSchema: IdSchema<ElectricalMarkerId> = idSchema(
  opaqueIdFormat({ noun: 'marker id', maxLength: 512, alphabet: 'any' }).regex(
    /^marker:./u,
    'Expected a marker id: marker: and a name.',
  ),
);

/** Anything a marker can point at. @public */
export type ElectricalObjectId =
  | ElectricalComponentId
  | ElectricalPadId
  | ElectricalNetId
  | ElectricalTraceId
  | ElectricalViaId
  | ElectricalPourId;

/** `[x, y]` in board millimetres: x right, y up, seen from the top side. @public */
export type ElectricalPoint = readonly [x: number, y: number];

/** Flat `[x0, y0, x1, y1, …]` in board millimetres. @public */
export type ElectricalPolyline = readonly number[];

/** Where a layer sits in the stack. @public */
export type ElectricalSide = 'top' | 'inner' | 'bottom';

/** What a layer holds. A reader that meets a kind it does not know sees `unknown`. @public */
export type ElectricalLayerKind =
  | 'copper'
  | 'mask'
  | 'silkscreen'
  | 'paste'
  | 'fabrication'
  | 'courtyard'
  | 'edge'
  | 'drill'
  | 'through'
  | 'unknown';

/** One layer of a board. @public */
export type ElectricalLayer = {
  readonly id: ElectricalLayerId;
  readonly name: string;
  readonly kind: ElectricalLayerKind;
  readonly side?: ElectricalSide;
};

/** One board: its outline, thickness and layer stack. @public */
export type ElectricalBoard = {
  readonly id: ElectricalBoardId;
  /** Rings; the first is the edge, the rest are cutouts. */
  readonly outline: readonly ElectricalPolyline[];
  /** Millimetres. */
  readonly thickness: number;
  /** Ordered top to bottom: this order is the stack and the hit order. */
  readonly layers: readonly ElectricalLayer[];
};

/** One net. @public */
export type ElectricalNet = { readonly id: ElectricalNetId; readonly name: string };

/** Which side of the board a part is mounted on. A reader that meets another value sees `unknown`. @public */
export type ElectricalComponentSide = 'top' | 'bottom' | 'unknown';

/** One placed part. @public */
export type ElectricalComponent = {
  /** Equals the `TAU_cad_topology` component id and the manifest node id. */
  readonly id: ElectricalComponentId;
  /** Omitted for the first board. */
  readonly board?: ElectricalBoardId;
  readonly refdes: string;
  /**
   * The part's class as the producer names it, lower case: `ic`, `resistor`, `capacitor`, `connector`. Display only;
   * readers never branch on it, so it is an open label rather than an enum.
   */
  readonly kind?: string;
  readonly value?: string;
  readonly mpn?: string;
  readonly manufacturer?: string;
  readonly footprint?: string;
  /** `unknown` when the producer wrote a side this reader does not know; such a part is drawn unmirrored. */
  readonly side: ElectricalComponentSide;
  readonly at: ElectricalPoint;
  /** Degrees, counter-clockwise seen from the top. */
  readonly rotation: number;
  /** Width and height in millimetres, before rotation. */
  readonly size?: ElectricalPoint;
  /** The producer's own ids, opaque to readers. */
  readonly source?: Readonly<Record<string, string>>;
};

/**
 * A pad's copper: a circle, a rotated rounded rectangle, or polygon rings. A reader that meets another shape type sees
 * `{ type: 'unknown' }`: the pad keeps its id, pin, net and layers, but has no copper to draw or hit, so hit tests
 * skip it.
 *
 * @public
 */
export type ElectricalShape =
  | { readonly type: 'unknown' }
  | { readonly type: 'circle'; readonly at: ElectricalPoint; readonly diameter: number }
  | {
      readonly type: 'rect';
      readonly at: ElectricalPoint;
      readonly size: ElectricalPoint;
      /** Degrees, counter-clockwise. */
      readonly rotation?: number;
      /** Corner radius in millimetres. */
      readonly radius?: number;
    }
  | { readonly type: 'polygon'; readonly rings: readonly ElectricalPolyline[] };

/** One pad or pin of a component. @public */
export type ElectricalPad = {
  readonly id: ElectricalPadId;
  readonly component: ElectricalComponentId;
  readonly pin: string;
  readonly name?: string;
  /** Omitted for an unconnected pad. */
  readonly net?: ElectricalNetId;
  readonly layers: readonly ElectricalLayerId[];
  readonly shape: ElectricalShape;
  /** A drilled hole through the pad. */
  readonly hole?: { readonly size: ElectricalPoint; readonly plated: boolean };
};

/** One same-layer, same-width copper run. @public */
export type ElectricalTrace = {
  readonly id: ElectricalTraceId;
  readonly board?: ElectricalBoardId;
  readonly net?: ElectricalNetId;
  readonly layer: ElectricalLayerId;
  readonly width: number;
  readonly points: ElectricalPolyline;
};

/** One via. @public */
export type ElectricalVia = {
  readonly id: ElectricalViaId;
  readonly board?: ElectricalBoardId;
  readonly net?: ElectricalNetId;
  readonly at: ElectricalPoint;
  readonly diameter: number;
  readonly drill: number;
  readonly layers: readonly ElectricalLayerId[];
};

/** One copper pour. @public */
export type ElectricalPour = {
  readonly id: ElectricalPourId;
  readonly board?: ElectricalBoardId;
  readonly net?: ElectricalNetId;
  readonly layer: ElectricalLayerId;
  readonly rings: readonly ElectricalPolyline[];
};

/** How serious a marker is. A reader that meets another value sees `unknown`. @public */
export type ElectricalMarkerSeverity = 'error' | 'warning' | 'info' | 'unknown';

/** One check result the kernel reported, placed on the board. @public */
export type ElectricalMarker = {
  readonly id: ElectricalMarkerId;
  readonly board?: ElectricalBoardId;
  readonly severity: ElectricalMarkerSeverity;
  readonly code?: string;
  readonly message: string;
  readonly at: ElectricalPoint;
  readonly layer?: ElectricalLayerId;
  readonly refs: readonly ElectricalObjectId[];
};

/**
 * The `TAU_electrical` document, version 1: one board model carried byte for byte by a GLB root extension and a PCB
 * SVG metadata block. Lengths are millimetres, angles degrees, coordinates in the board frame.
 *
 * @public
 *
 * @example <caption>Admit a document from untrusted text</caption>
 * ```typescript
 * import { admitElectrical } from '@taucad/electrical';
 *
 * const outcome = admitElectrical('{"schemaVersion":1}');
 * console.log(outcome.status); // 'invalid'
 * ```
 */
export type TauElectricalPayload = {
  readonly schemaVersion: 1;
  readonly units: { readonly length: 'mm'; readonly angle: 'deg' };
  /** Provenance only; readers never branch on it. */
  readonly producer?: { readonly name: string; readonly version?: string };
  readonly boards: readonly ElectricalBoard[];
  readonly nets: readonly ElectricalNet[];
  readonly components: readonly ElectricalComponent[];
  readonly pads: readonly ElectricalPad[];
  readonly traces: readonly ElectricalTrace[];
  readonly vias: readonly ElectricalVia[];
  readonly pours: readonly ElectricalPour[];
  readonly markers: readonly ElectricalMarker[];
};

/** Stable code of an admission or validation issue. @public */
export type ElectricalIssueCode =
  | 'TOO_LARGE'
  | 'MALFORMED_JSON'
  | 'UNSUPPORTED_SCHEMA'
  | 'INVALID_UNIT'
  | 'INVALID_SHAPE'
  | 'INVALID_ID'
  | 'DUPLICATE_ID'
  | 'UNKNOWN_REFERENCE'
  | 'INVALID_NUMBER'
  | 'ODD_COORDINATES'
  | 'TOO_MANY'
  | 'UNKNOWN_VALUE'
  | 'DROPPED_REFERENCE'
  | 'MISSING_COMPONENT'
  | 'INVALID_BINDING';

/** One problem with a document, with the JSON path of the offending value and what to do about it. @public */
export type ElectricalIssue = {
  readonly code: ElectricalIssueCode;
  /** JSON path of the offending value, such as `$.pads[3].net`. */
  readonly path: string;
  readonly message: string;
  readonly recovery: string;
};

/** Bounds admission applies before and after parsing. @public */
export type ElectricalLimits = {
  /** Largest accepted document, in UTF-8 bytes (a string is measured as it encodes). Default 8 MiB. */
  readonly maxBytes?: number;
  /** Most entries across all collections, board layers and marker refs included. Default 200,000. */
  readonly maxObjects?: number;
};

/** Outcome of admitting an untrusted document. @public */
export type AdmitElectricalOutcome =
  | {
      readonly status: 'admitted';
      readonly payload: TauElectricalPayload;
      readonly warnings: readonly ElectricalIssue[];
    }
  | { readonly status: 'invalid'; readonly issues: readonly ElectricalIssue[] };

/** A GLB board binding: board millimetres to the local space of one node, as a column-major 4×4 matrix. @public */
export type ElectricalBoardBinding = { readonly node: number; readonly matrix: readonly number[] };

/**
 * What a carrier adds to the document: the topology it must agree with and its board bindings. Every field is
 * required, so no check is skipped by leaving one out.
 *
 * @public
 */
export type TauElectricalCarrier = {
  /**
   * Component ids of the carrier's `TAU_cad_topology` payload, as written; every electrical component must be among
   * them (I2). Plain strings, since the topology payload's ids are not electrical ids.
   */
  readonly componentIds: readonly string[];
  /** Node count of the final glTF document. */
  readonly nodeCount: number;
  /** One binding per board of the document, and none for a board it does not have. */
  readonly boards: Readonly<Partial<Record<ElectricalBoardId, ElectricalBoardBinding>>>;
};
