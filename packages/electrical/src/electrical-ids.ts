/*
 * The id kinds of an electrical document (TypeScript policy § 14). The producer names each object, and the id's prefix
 * says which kind of object it is.
 */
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
