import type { IdSchema } from '@taucad/ids';
import { canonicalizeCacheValue, encodeCacheValue } from '#cache-value.js';
import { actionDigestSchema, contentDigestSchema, sceneDigestSchema } from '#digest-kinds.js';
import type { ActionDigest, ContentDigest, SceneDigest } from '#digest-kinds.js';
import type { CacheValue, ComputeAction } from '#types.js';

/**
 * Parse a digest with its kind's schema, refusing anything else with the `TypeError` these parsers always threw.
 * @param schema - The kind's schema.
 * @param value - The digest text.
 * @param name - The name the refusal message gives the value.
 * @returns The digest as its kind.
 */
const parseDigest = <Digest extends ContentDigest | ActionDigest | SceneDigest>(
  schema: IdSchema<Digest>,
  value: string,
  name: string,
): Digest => {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new TypeError(`${name} must be a lowercase sha256: digest.`);
  }
  return parsed.data;
};

const validateIdentityPart = (value: string, path: string): void => {
  if (value.length === 0) {
    throw new TypeError(`${path} must not be empty.`);
  }
  if (!value.isWellFormed()) {
    throw new TypeError(`${path} must be well-formed Unicode.`);
  }
};

const actionValue = (action: ComputeAction): CacheValue => {
  const schemaVersion: unknown = action.schemaVersion;
  if (schemaVersion !== 1) {
    throw new TypeError('action.schemaVersion must be 1.');
  }
  validateIdentityPart(action.namespace, 'action.namespace');
  validateIdentityPart(action.producer.id, 'action.producer.id');
  validateIdentityPart(action.producer.version, 'action.producer.version');
  validateIdentityPart(action.operation, 'action.operation');
  validateIdentityPart(action.codec.id, 'action.codec.id');
  validateIdentityPart(action.codec.version, 'action.codec.version');
  for (const [index, asset] of action.producer.implementationAssets.entries()) {
    contentDigest({ value: asset, name: `action.producer.implementationAssets[${index}]` });
  }
  for (const [index, item] of action.inputs.entries()) {
    validateIdentityPart(item.role, `action.inputs[${index}].role`);
    const kind: unknown = item.kind;
    switch (kind) {
      case 'content': {
        contentDigest({ value: item.digest });
        break;
      }
      case 'action': {
        actionDigest({ value: item.digest });
        break;
      }
      case 'scene': {
        sceneDigest({ value: item.digest });
        break;
      }
      default: {
        throw new TypeError(`action.inputs[${index}].kind is invalid.`);
      }
    }
  }
  return {
    schemaVersion: action.schemaVersion,
    namespace: action.namespace,
    producer: {
      id: action.producer.id,
      version: action.producer.version,
      implementationAssets: action.producer.implementationAssets,
    },
    operation: action.operation,
    inputs: action.inputs.map((item) => ({ kind: item.kind, role: item.role, digest: item.digest })),
    arguments: action.arguments,
    environment: action.environment,
    codec: { id: action.codec.id, version: action.codec.version },
  };
};

/**
 * Validate and synchronously canonicalize a compute action for local identity maps.
 * @param action - Action descriptor to canonicalize.
 * @returns Canonical JSON text; use {@link digestAction} for a durable identity.
 * @public
 */
export const canonicalizeComputeAction = (action: ComputeAction): string =>
  canonicalizeCacheValue({ value: actionValue(action) });

const sha256 = async (bytes: Uint8Array<ArrayBuffer>): Promise<string> => {
  // WebCrypto copies its input before hashing, so the caller's buffer needs no defensive copy.
  const hash = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  const hexadecimal = [...new Uint8Array(hash)].map((value) => value.toString(16).padStart(2, '0')).join('');
  return `sha256:${hexadecimal}`;
};

/**
 * Validate and brand an externally supplied content digest.
 * @param input - Digest text and optional diagnostic name.
 * @returns A branded content digest.
 * @public
 */
export const contentDigest = (input: { readonly value: string; readonly name?: string }): ContentDigest =>
  parseDigest(contentDigestSchema, input.value, input.name ?? 'ContentDigest');

/**
 * Validate and brand an externally supplied action digest.
 * @param input - Digest text and optional diagnostic name.
 * @returns A branded action digest.
 * @public
 */
export const actionDigest = (input: { readonly value: string; readonly name?: string }): ActionDigest =>
  parseDigest(actionDigestSchema, input.value, input.name ?? 'ActionDigest');

/**
 * Validate and brand an externally supplied scene digest.
 * @param input - Digest text and optional diagnostic name.
 * @returns A branded scene digest.
 * @public
 */
export const sceneDigest = (input: { readonly value: string; readonly name?: string }): SceneDigest =>
  parseDigest(sceneDigestSchema, input.value, input.name ?? 'SceneDigest');

/**
 * Hash immutable bytes into a content digest.
 * @param input - Bytes to hash.
 * @returns Their SHA-256 digest.
 * @public
 */
export const digestContent = async (input: { readonly bytes: Uint8Array<ArrayBuffer> }): Promise<ContentDigest> =>
  contentDigestSchema.parse(await sha256(input.bytes));

/**
 * Validate, canonicalize, and hash a compute action.
 * @param input - Action descriptor.
 * @returns Its SHA-256 digest.
 * @public
 */
export const digestAction = async (input: { readonly action: ComputeAction }): Promise<ActionDigest> =>
  actionDigestSchema.parse(await sha256(new TextEncoder().encode(canonicalizeComputeAction(input.action))));

/**
 * Canonicalize and hash a scene identity value.
 * @param input - Scene manifest value.
 * @returns Its SHA-256 digest.
 * @public
 */
export const digestScene = async (input: { readonly value: CacheValue }): Promise<SceneDigest> =>
  sceneDigestSchema.parse(await sha256(encodeCacheValue(input)));
