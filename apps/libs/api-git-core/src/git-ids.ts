/*
 * The git planes' id kinds (TypeScript policy § 14; branded ids GI5). A repository's own id is in
 * `project-repository-id.ts`. App-private: no published package names them.
 */
import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

const anyText = Number.MAX_SAFE_INTEGER;

/**
 * What holds a freeze on one repository, or on all of them: the storage migration an operator named, or the restore or
 * incident they gave as the reason. The route table stores it and compares it, and only a caller who names it again may
 * extend, lift or switch, so it is an id though a person typed it.
 */
export type StorageMigrationId = Id<'StorageMigrationId'>;
/** Validates and brands a storage migration id: any text that is not empty. */
export const storageMigrationIdSchema: IdSchema<StorageMigrationId> = idSchema(
  opaqueIdFormat({ noun: 'storage migration id', maxLength: anyText, alphabet: 'any' }),
);

/**
 * Who asks for one git operation: a user, a cloud host (`device:<id>`), or a named system caller such as the
 * derived-state repair. The hydrate budgets and tau-storage's owner fairness are kept by it. It authorizes nothing and
 * is not the owner whose storage the operation touches.
 */
export type GitCallerId = Id<'GitCallerId'>;
/** Validates and brands a git caller id: any 1 to 256 characters, what a grant has always carried. */
export const gitCallerIdSchema: IdSchema<GitCallerId> = idSchema(
  opaqueIdFormat({ noun: 'git caller id', maxLength: 256, alphabet: 'any' }),
);

/**
 * Who a push is recorded as in its repository's manifest: the user, or the operator's verb that wrote it
 * (`restore:<name>`). A page shows it, so a record of any age is listed.
 */
export type GitPusherId = Id<'GitPusherId'>;
/** Validates and brands a git pusher id: any text that is not empty. */
export const gitPusherIdSchema: IdSchema<GitPusherId> = idSchema(
  opaqueIdFormat({ noun: 'git pusher id', maxLength: anyText, alphabet: 'any' }),
);

/** One process that counts its git requests in Redis, so another can wait for them or pass over a dead one's. */
export type GitInstanceId = Id<'GitInstanceId'>;
/** Validates and brands a git instance id: any text that is not empty. */
export const gitInstanceIdSchema: IdSchema<GitInstanceId> = idSchema(
  opaqueIdFormat({ noun: 'git instance id', maxLength: anyText, alphabet: 'any' }),
);

/**
 * One artifact of a project: a file or folder of one version, with a title. The client that publishes it makes the id
 * up, so that asking twice is the same as once. It is no secret: what opens a link is its key.
 */
export type ArtifactId = Id<'ArtifactId'>;
/** Validates and brands an artifact id: 32 lowercase hexadecimal digits, as tau-git asks for. */
export const artifactIdSchema: IdSchema<ArtifactId> = idSchema(
  opaqueIdFormat({ noun: 'artifact id', maxLength: 32 }).regex(
    /^[0-9a-f]{32}$/u,
    'An artifact id is 32 lowercase hexadecimal digits.',
  ),
);
