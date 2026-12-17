import { idSchema, sha256DigestFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/*
 * The three digest kinds cache-core mints. Each is `sha256:` and 64 lowercase hex digits, the shape `digestContent`,
 * `digestAction` and `digestScene` produce; the format is shared and the kinds are not, so a content digest never
 * passes where an action or scene digest is expected.
 */

/** A validated lowercase SHA-256 identity for immutable bytes. @public */
export type ContentDigest = Id<'ContentDigest', `sha256:${string}`>;

/** A validated lowercase SHA-256 identity for a canonical compute action. @public */
export type ActionDigest = Id<'ActionDigest', `sha256:${string}`>;

/** A validated lowercase SHA-256 identity for a canonical scene value. @public */
export type SceneDigest = Id<'SceneDigest', `sha256:${string}`>;

/**
 * The schema of a content digest: `sha256:` and 64 lowercase hex digits. Parse one wherever a digest arrives as text,
 * from a wire, a file or a store.
 *
 * @public
 */
export const contentDigestSchema: IdSchema<ContentDigest> = idSchema(sha256DigestFormat({ noun: 'content digest' }));

/**
 * The schema of an action digest: `sha256:` and 64 lowercase hex digits.
 *
 * @public
 */
export const actionDigestSchema: IdSchema<ActionDigest> = idSchema(sha256DigestFormat({ noun: 'action digest' }));

/**
 * The schema of a scene digest: `sha256:` and 64 lowercase hex digits.
 *
 * @public
 */
export const sceneDigestSchema: IdSchema<SceneDigest> = idSchema(sha256DigestFormat({ noun: 'scene digest' }));
