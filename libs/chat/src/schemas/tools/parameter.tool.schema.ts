import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';
import { fileParameterEntrySchema } from '@taucad/types';
import { z } from 'zod';
import { rootedFilePathSchema } from '#schemas/rooted-path.schema.js';
import { sourceRevisionSchema } from '#schemas/tools/source-revision.schema.js';

const tokenSchema = z
  .string()
  .min(1)
  .refine((value) => value.trim().length > 0);
// oxlint-disable typescript/no-restricted-types -- JSON wire data uses null as a canonical value.
type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
// oxlint-enable typescript/no-restricted-types
const jsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.null(),
    z.boolean(),
    z.number(),
    z.string(),
    z.array(jsonValueSchema),
    z.object({}).catchall(jsonValueSchema),
  ]),
);
const jsonObjectSchema = z.object({}).catchall(jsonValueSchema);

/*
 * Provider-facing JSON values. The recursive schemas above serialize as `$ref` loops through
 * `definitions`, which Vertex refuses outright ("ref loops are only supported if they include
 * optional or nullable property values"). Piping a typeless input side into them keeps the full
 * runtime check — non-finite numbers and non-JSON graphs are still rejected — while the wire form
 * `z.toJSONSchema(…, { io: 'input' })` emits is just the description.
 */
const wireJsonValueSchema = z.any().describe('Any JSON value.').pipe(jsonValueSchema);
const wireJsonObjectSchema = z
  .any()
  .describe('A JSON object mapping parameter names to any JSON value.')
  .pipe(jsonObjectSchema);

/**
 * Parameter values for one geometry call, merged over the active parameter group as caller
 * overrides (`defaults ← stored group ← these values`) and never written to the project. Keys
 * are parameter names; a nested parameter is a nested object, as in GeoSpec `loadModel`.
 * The kernel admits them against the model's parameter schema, so an unknown name or an
 * out-of-range value fails the call instead of being ignored. @public
 */
export const parameterOverridesSchema = z
  .any()
  .describe(
    'Parameter values for this call only, e.g. {"voxelSize": 0.5}. Merged over the active parameter group and never saved; omit to use the stored values.',
  )
  .pipe(jsonObjectSchema);

/**
 * The admitted manifest a parameter read or operation was built from. A source change produces a
 * new manifest revision, so this one token covers every semantic input. @public
 */
export const parameterSetIdentitySchema = z.object({ manifestRevision: tokenSchema }).strict();

const parameterSourceUnitCapabilitySchema = z
  .object({
    producer: tokenSchema,
    sourceRevision: tokenSchema,
    capability: tokenSchema,
  })
  .strict();

const parameterEditSchema = z
  .object({
    pointer: z.string(),
    value: wireJsonValueSchema,
    inputUnit: tokenSchema.optional(),
  })
  .strict();

/** Existing parameter-set operation union carried without agent-specific variants. @public */
export const parameterSetOperationSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.enum(['native-value']),
      group: tokenSchema,
      pointer: z.string(),
      value: wireJsonValueSchema,
    })
    .strict(),
  z
    .object({
      kind: z.enum(['unit-value']),
      group: tokenSchema,
      pointer: z.string(),
      inputUnit: tokenSchema,
      value: z.string(),
    })
    .strict(),
  z
    .object({
      kind: z.enum(['batch']),
      group: tokenSchema,
      edits: z.array(parameterEditSchema).min(1),
    })
    .strict(),
  z.object({ kind: z.enum(['reset-group']), group: tokenSchema }).strict(),
  z
    .object({
      kind: z.enum(['replace-group-values']),
      group: tokenSchema,
      values: wireJsonObjectSchema,
    })
    .strict(),
  z
    .object({
      kind: z.enum(['create-group']),
      group: tokenSchema,
      values: wireJsonObjectSchema.optional(),
    })
    .strict(),
  z.object({ kind: z.enum(['delete-group']), group: tokenSchema }).strict(),
  z.object({ kind: z.enum(['select-group']), group: tokenSchema }).strict(),
  z
    .object({
      kind: z.enum(['rename-group']),
      group: tokenSchema,
      nextGroup: tokenSchema,
    })
    .strict(),
  z
    .object({
      kind: z.enum(['source-unit']),
      mode: z.enum(['preserve-size']),
      group: tokenSchema,
      pointer: z.string(),
      unit: tokenSchema,
      producerCapability: parameterSourceUnitCapabilitySchema,
    })
    .strict(),
]);

const parameterDiagnosticSchema = z
  .object({
    // Manifest, record, authority and host producers each own codes; the vocabulary stays open like outcome codes.
    code: tokenSchema.describe(
      'Stable diagnostic code, for example INVALID_SCHEMA, INVALID_RECORD, RESOLUTION_FAILED, WATCH_FAILED or RESOLUTION_SUPERSEDED.',
    ),
    message: z.string(),
    severity: z.enum(['error', 'warning']),
    resource: z.string(),
    schemaPointer: z.string(),
    instancePointer: z.string().optional(),
    parameterId: z.string().optional(),
    expected: jsonValueSchema.optional(),
    actual: jsonValueSchema.optional(),
  })
  .strict();

const parameterAuthoritySnapshotSchema = z
  .object({
    entry: fileParameterEntrySchema,
    identity: parameterSetIdentitySchema,
  })
  .strict();

/** A JSON wire envelope; runtime admission remains the semantic authority. @public */
export const parameterManifestWireSchema = jsonObjectSchema;

/** Resolve the admitted parameter manifest and current checked authority state. @public */
export const getParametersInputSchema = z
  .object({
    targetFile: rootedFilePathSchema.describe('Geometry source file relative to the project root.'),
    resolutionMode: z.enum(['default', 'declared-only']).optional(),
    detail: z
      .enum(['values', 'full'])
      .optional()
      .describe(
        'values (default): each parameter with its value, default, unit and constraints. full: the whole admitted manifest with unit provenance; read it before trusting or changing a unitInferred field.',
      ),
  })
  .strict();

/**
 * One parameter of the active group as the agent reads and writes it, keyed by its instance
 * pointer in {@link getParametersOutputSchema}. @public
 */
export const parameterValueSchema = z
  .object({
    value: jsonValueSchema
      .optional()
      .describe('Effective value in the active group: its stored value, else the default.'),
    default: jsonValueSchema.optional(),
    unit: z.string().optional().describe('Unit of value, default and constraints.'),
    unitInferred: z
      .literal(true)
      .optional()
      .describe('Tau inferred the unit from the parameter name; the source did not declare it.'),
    constraints: z.record(z.string(), jsonValueSchema).optional(),
    enum: z.array(jsonValueSchema).optional(),
    description: z.string().optional(),
  })
  .strict();

/** Complete parameter resolution result, including exact semantic diagnostics. @public */
export const getParametersOutputSchema = z
  .object({
    status: z.enum(['resolved', 'unresolved']),
    detail: z.enum(['values', 'full']).optional().describe('The projection a resolved read returned.'),
    parameters: z
      .record(z.string(), parameterValueSchema)
      .optional()
      .describe('The values projection, keyed by instance pointer such as /voxelSize.'),
    manifest: parameterManifestWireSchema.optional().describe('The full projection: the admitted manifest.'),
    current: parameterAuthoritySnapshotSchema.optional(),
    diagnostics: z.array(parameterDiagnosticSchema).optional(),
    sourceRevision: sourceRevisionSchema
      .optional()
      .describe('Digests of the source this manifest was compiled from (R4).'),
  })
  .strict()
  .superRefine((output, context) => {
    if (output.status === 'resolved') {
      const projected = output.detail === 'full' ? output.manifest : output.parameters;
      if (output.detail === undefined || projected === undefined || output.current === undefined) {
        context.addIssue({
          code: 'custom',
          message: 'Resolved parameters require their detail projection and current authority state',
        });
      }
    }
    if (output.status === 'unresolved' && output.diagnostics === undefined) {
      context.addIssue({
        code: 'custom',
        message: 'Unresolved parameters require diagnostics',
      });
    }
  });

/**
 * One parameter operation (`apply_parameter_operation`'s `requestId`): chosen by the agent that proposes it, reused
 * only for an identical retry, and named again to confirm or cancel the plan it proposed (branded ids ID2).
 *
 * @public
 */
export type ParameterRequestId = Id<'ParameterRequestId'>;

/** The format of a parameter request id, unbranded, for the flat input object that pipes into its kind. */
const parameterRequestIdFormat = opaqueIdFormat({ noun: 'parameter request id', maxLength: 256, alphabet: 'any' });

/**
 * A parameter request id: the agent chooses it, so it is opaque. Any characters, 1 to 256 of them; the tool's input
 * also refuses one of whitespace only.
 *
 * @public
 */
export const parameterRequestIdSchema: IdSchema<ParameterRequestId> = idSchema(parameterRequestIdFormat);

/** An id of whitespace only names nothing an agent could reuse. */
const isNotBlank = (value: string): boolean => value.trim().length > 0;
const notBlankMessage = 'A parameter request id holds a character other than whitespace.';

const targetFileField = rootedFilePathSchema.describe('Geometry source file relative to the project root.');
const requestIdDescription =
  'Stable caller-owned identifier. Reuse it only for an identical retry, and reuse the proposal’s id to confirm or cancel it.';
const requestIdField = parameterRequestIdSchema.refine(isNotBlank, notBlankMessage).describe(requestIdDescription);

/**
 * The narrow shape each action really carries. Every field a given action does not use is refused,
 * so a `confirm` cannot smuggle an operation and a `propose` cannot smuggle a plan fingerprint.
 */
const applyParameterOperationActionSchema = z.discriminatedUnion('action', [
  z
    .object({
      action: z.enum(['propose']),
      targetFile: targetFileField,
      requestId: requestIdField,
      expected: parameterSetIdentitySchema,
      pressure: z.enum(['transient', 'final']),
      operation: parameterSetOperationSchema,
    })
    .strict(),
  z
    .object({
      action: z.enum(['confirm']),
      targetFile: targetFileField,
      requestId: requestIdField,
      planFingerprint: tokenSchema,
    })
    .strict(),
  z
    .object({
      action: z.enum(['cancel']),
      targetFile: targetFileField,
      requestId: requestIdField,
    })
    .strict(),
]);

/**
 * Propose, confirm, or cancel one checked parameter operation.
 *
 * The wire form is one flat object: a top-level union has no `type: 'object'`, which Anthropic
 * rejects outright and pi's Anthropic codec silently degrades to a tool with no parameters at all.
 * The flat object is only the input side — it narrows to {@link applyParameterOperationActionSchema},
 * so per-action requirements are still enforced at the boundary rather than at every consumer.
 * @public
 */
export const applyParameterOperationInputSchema = z
  .object({
    action: z
      .enum(['propose', 'confirm', 'cancel'])
      .describe(
        'propose submits one operation; confirm applies a plan a previous propose returned as confirmation-required; cancel discards it.',
      ),
    targetFile: targetFileField,
    /* Text here: the action schema it pipes into parses it as a parameter request id. */
    requestId: parameterRequestIdFormat.refine(isNotBlank, notBlankMessage).describe(requestIdDescription),
    expected: parameterSetIdentitySchema
      .describe('Required for propose: the exact identity get_parameters returned.')
      .optional(),
    pressure: z
      .enum(['transient', 'final'])
      .describe('Required for propose: transient for an intermediate step, final for the settled value.')
      .optional(),
    operation: parameterSetOperationSchema.describe('Required for propose: the operation to apply.').optional(),
    planFingerprint: tokenSchema
      .describe('Required for confirm: the planFingerprint from the confirmation-required outcome.')
      .optional(),
  })
  .strict()
  .pipe(applyParameterOperationActionSchema);

const parameterSetOutcomeSchema = z.discriminatedUnion('status', [
  z
    .object({
      status: z.literal('confirmation-required'),
      requestId: parameterRequestIdSchema,
      proposed: parameterAuthoritySnapshotSchema,
      planFingerprint: tokenSchema,
      producerCapability: parameterSourceUnitCapabilitySchema,
    })
    .strict(),
  z
    .object({
      status: z.literal('committed'),
      requestId: parameterRequestIdSchema,
      revision: parameterSetIdentitySchema,
      write: z.enum(['applied', 'authority-no-op', 'durable-no-op', 'reconciled']),
    })
    .strict(),
  z
    .object({
      status: z.literal('rejected'),
      requestId: parameterRequestIdSchema,
      code: tokenSchema,
      message: z.string(),
    })
    .strict(),
  z
    .object({
      status: z.literal('cancelled-before-apply'),
      requestId: parameterRequestIdSchema,
    })
    .strict(),
  z
    .object({
      status: z.literal('known-not-applied-failure'),
      requestId: parameterRequestIdSchema,
      code: tokenSchema,
      message: z.string(),
    })
    .strict(),
  z
    .object({
      status: z.literal('indeterminate'),
      requestId: parameterRequestIdSchema,
      code: tokenSchema,
      message: z.string(),
    })
    .strict(),
]);

/** Complete business outcome; RPC execution success is represented separately. @public */
export const applyParameterOperationOutputSchema = z.object({ outcome: parameterSetOutcomeSchema }).strict();

/** @public */
export type GetParametersInput = z.infer<typeof getParametersInputSchema>;
/** @public */
export type GetParametersOutput = z.infer<typeof getParametersOutputSchema>;
/** @public */
export type ParameterValue = z.infer<typeof parameterValueSchema>;
/** @public */
export type ParameterOverrides = z.infer<typeof parameterOverridesSchema>;
/** @public */
export type ApplyParameterOperationInput = z.infer<typeof applyParameterOperationInputSchema>;
/** @public */
export type ApplyParameterOperationOutput = z.infer<typeof applyParameterOperationOutputSchema>;
