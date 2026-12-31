import type { Readable } from 'node:stream';
import { NotImplementedException } from '@nestjs/common';
import type { AdvertisementDialect } from '#advertisement.js';
import type { ArtifactFileOperation, ArtifactOperation, StorageGrantFacts } from '#forwarding/contract/grant.js';

/**
 * Where tau-api's git requests execute (DC1): tau-storage, behind a signed
 * grant. The API authorizes, budgets and applies receipts; forwarded, it
 * holds no lease, no `git` child and no lease disk. `git-execution.ts` picks
 * the executor once at boot: the HTTP forwarder (`storage-forwarder.ts`) when
 * `TAU_STORAGE_URL` is set, otherwise the worker in this process
 * (`in-process-executor.ts`), so both cross the same contract. A set URL
 * never falls back in process.
 */

/** Injection token for the executor. */
export const gitExecutorKey = Symbol('GitExecutor');

/** A grant's facts without the method and path, which the executor fills from the operation. */
export type GrantFacts = Omit<StorageGrantFacts, 'method' | 'path'>;

/** What a push answers through either executor. */
export type ReceivePackAnswer = {
  readonly report: Uint8Array<ArrayBuffer>;
  readonly receipt: string | undefined;
  readonly bodyBytes: number;
  /** Whether a branch or tag was backed up before this push; `undefined` when the worker did not say. */
  readonly historyBefore: boolean | undefined;
};

/** The request body of a smart-HTTP RPC. */
export type RpcBody = {
  readonly body: Readable;
  readonly gzipped: boolean;
  readonly abort?: AbortSignal;
};

export type GitExecutor = {
  /** `git-upload-pack`: git's stream, with the repair receipt read off its front. */
  uploadPack(
    facts: GrantFacts,
    request: RpcBody,
  ): Promise<{ readonly output: Readable; readonly receipt: string | undefined }>;

  /**
   * `git-receive-pack`: report-status once the commit resolved, the receipt, the body bytes that arrived, and
   * whether the manifest the push was prepared against held a branch or tag (`undefined` from an older worker).
   */
  receivePack(facts: GrantFacts, request: RpcBody): Promise<ReceivePackAnswer>;

  /** The audited ref removal's commit; `facts.ref` and `facts.tip` name it. */
  removeRef(facts: GrantFacts): Promise<{
    readonly ref: string;
    readonly tip: string;
    readonly generation: number;
    readonly receipt: string | undefined;
  }>;

  /** A repair with no client waiting: the receipt, when the manifest is ahead of `recordedGeneration`. */
  derive(facts: GrantFacts): Promise<{ readonly receipt: string | undefined }>;

  /**
   * One read-only git command over a lease of the manifest at `generation`,
   * for the publication materializer until DC3 moves it to tau-storage:
   * `rev-parse`, `ls-tree` and `cat-file --batch` only. Commands that name the
   * same `session` share one lease on the worker that serves them, so one
   * materialization costs one hydrate (review S1).
   */
  gitRead(facts: GrantFacts, request: GitReadRequest): Promise<Uint8Array<ArrayBuffer>>;

  /** Ends a read session: its lease is disposed once its last command is done. */
  endRead(facts: GrantFacts, session: string): Promise<void>;

  /**
   * One version and one folder of it, found by the SHA-256 name of its commit: the commit, the trees on the way and
   * everything below, each in the form Git hashes, gzipped as a whole. Only what a branch or version leads to is
   * served, and only by tau-git; tau-storage refuses it.
   */
  version(facts: GrantFacts, question: GitVersionQuestion): Promise<Uint8Array<ArrayBuffer>>;

  /** The SHA-256 name of a commit that a branch or version leads to. Only tau-git answers. */
  versionName(facts: GrantFacts, commit: string): Promise<string>;

  /**
   * Asks for or changes a project's artifacts: files of one version that a link can show to others. Only tau-git has
   * them; anything else answers `501 ARTIFACTS_UNAVAILABLE`.
   */
  artifact(facts: GrantFacts, asked: ArtifactRequest): Promise<unknown>;

  /** The bytes of one file of an artifact. */
  artifactFile(facts: GrantFacts, operation: ArtifactFileOperation, question: ArtifactQuestion): Promise<ArtifactFile>;

  /**
   * A project deletion's fence (D10, NI12): the tombstone manifest, committed
   * by tau-storage so no repository write is reachable from tau-api's image.
   * Idempotent: an already tombstoned repository answers its tombstone.
   */
  tombstone(facts: GrantFacts, request?: { readonly abort?: AbortSignal }): Promise<StorageTombstone>;

  /**
   * The dialect of the git tau-storage runs (DB1): the advertisement tau-api
   * writes from the manifest promises what that binary will honour.
   */
  dialect(): Promise<AdvertisementDialect>;

  /**
   * Stores a validated catalog preview under the repository's prefix
   * (`facts.bodySha256` and `facts.createOnly` say which bytes and how), so
   * tau-api writes nothing under `repos/` (DC1).
   */
  putPreview(facts: GrantFacts, bytes: Uint8Array<ArrayBuffer>): Promise<{ readonly lost: boolean }>;
};

/** One git read: the command, its stdin, the generation it reads at, and the session it joins. */
export type GitReadRequest = {
  readonly args: readonly string[];
  readonly stdin?: string;
  readonly generation: number;
  readonly session?: string;
};

/** The version a link names, and the project's folder in it; `''` is the repository's root. */
export type GitVersionQuestion = { readonly name: string; readonly folder: string };

/** What a request about artifacts says, in the words of `apps/git-server/src/artifact.rs`. */
export type ArtifactQuestion = Readonly<Record<string, string | number | boolean | undefined>>;

/** One question about a project's artifacts, and what ends the wait for its answer. */
export type ArtifactRequest = {
  readonly operation: ArtifactOperation;
  readonly question: ArtifactQuestion;
  readonly abort?: AbortSignal;
};

/** One file of an artifact as tau-git sends it. */
export type ArtifactFile = {
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly contentType: string;
  readonly etag: string;
};

/** The answer of everything that is not tau-git. Saving goes on without artifacts. */
export const artifactsUnavailable = (): NotImplementedException =>
  new NotImplementedException({
    code: 'ARTIFACTS_UNAVAILABLE',
    message: 'Artifacts are not available here yet.',
  });

/** What a tombstone commit reports: the moments the purge is scheduled from. */
export type StorageTombstone = {
  readonly tombstonedAt: string;
  readonly purgeAfter: string;
};
