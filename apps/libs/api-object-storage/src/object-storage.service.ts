import { addAbortSignal } from 'node:stream';
import type { Readable } from 'node:stream';
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CopyObjectCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import type { S3ClientConfig } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { ObjectStorageEnvironment } from '@taucad/api-core';
import { storageHealthProbeKey, storageNamespacePrefixes } from '#storage.constants.js';
import type { StorageNamespace, StorageSeedKey } from '#storage.constants.js';
import { instrumentStorageClient } from '#storage-metrics.js';
import type { StorageMetricTier } from '#storage-metrics.js';
import { MetricsService } from '@taucad/api-observability/metrics';
import { multipartUploadIdSchema, storageAccountIdSchema } from '#storage-ids.js';
import type { MultipartUploadId, StorageAccountId } from '#storage-ids.js';

/* eslint-disable @typescript-eslint/naming-convention -- AWS SDK command inputs use PascalCase fields */

/**
 * Physical bucket selector. `public` is the CDN-served content bucket
 * (anonymous read); `private` is the fail-closed bucket with no custom
 * domain — readable only through the API's S3 credentials, so private
 * publication bytes are never anonymously fetchable.
 */
export type StorageTier = 'public' | 'private';

/**
 * Where a tenant's authoritative bytes live: endpoint, region, bucket and
 * credentials. Tau's own account is the only one that exists at launch
 * (charter D26); `project.storage_account_id` and credential decryption are
 * W3's, so this descriptor deliberately carries no secret handling of its own.
 */
export type StorageAccount = {
  /** Stable identity used to decide whether a scoped driver is needed. */
  id: StorageAccountId;
  endpoint: string;
  region: string;
  /** The account's single bucket. For the Tau default this is the public content bucket. */
  bucket: string;
  forcePathStyle: boolean;
  credentials: { accessKeyId: string; secretAccessKey: string };
};

/** Identity of the account the environment configures. */
export const TAU_DEFAULT_STORAGE_ACCOUNT_ID = storageAccountIdSchema.parse('tau-default');

export type PutBlobArgs = {
  namespace: StorageNamespace;
  key: string;
  body: Uint8Array<ArrayBuffer>;
  contentType: string;
  cacheControl?: string;
  /** `'*'` creates only when absent; any other value is an ETag precondition. Both are forwarded. */
  ifNoneMatch?: '*' | string;
  /** ETag precondition for a compare-and-swap write. A refusal is reported, never thrown. */
  ifMatch?: string;
  /** Base64 SHA-256 the backend verifies against the received bytes. */
  checksumSha256?: string;
  /**
   * Send exactly one request: no AWS SDK retry. For a caller whose own loop
   * owns the backoff, such as the manifest write's three attempts, where the
   * SDK's default three attempts inside each would put up to nine requests on
   * one contended key (review FR21).
   */
  singleAttempt?: boolean;
  tier?: StorageTier;
  signal?: AbortSignal;
};

/**
 * A put whose body is a stream (DA4). The stream has no length of its own, so
 * `contentLength` is required, and the AWS SDK never retries a streamed
 * request because it cannot rewind the body: a caller that streams owns its
 * own retry (see `S3RepositoryStore`).
 */
export type PutBlobStreamArgs = Omit<PutBlobArgs, 'body'> & { body: Readable; contentLength: number };

/**
 * The outcome of a put, discriminated on `lost` so a caller cannot read an
 * ETag that a refused write never produced.
 *
 * `lost` is true whenever a precondition refused the write — a `412`, or the
 * `404`/`NoSuchKey` an `ifMatch` against an absent key produces (AR-A E7).
 * `alreadyExisted` is its `ifNoneMatch: '*'` spelling, kept for the callers
 * that predate conditional writes. An unconditional put is never lost.
 */
export type PutBlobResult =
  | { lost: false; etag: string; alreadyExisted: boolean }
  | { lost: true; alreadyExisted: boolean };

export type HeadBlobArgs = {
  namespace: StorageNamespace;
  key: string;
  tier?: StorageTier;
  signal?: AbortSignal;
  /** Ask the store for the object's stored SHA-256 (`ChecksumMode: ENABLED`). */
  checksum?: boolean;
};

export type HeadBlobResult = {
  contentType: string;
  size: number;
  etag: string;
  cacheControl: string;
  /**
   * The base64 SHA-256 the store verified on write, when `checksum` was asked
   * and the object was written whole with one. A multipart object's composite
   * checksum (`ChecksumType: COMPOSITE`, or `<digest>-<parts>` from a store that
   * omits the type) is not the object's hash and is left out.
   */
  checksumSha256?: string;
  /** `true` when `checksum` was asked and the store reported such a composite instead; for the integrity inventory. */
  checksumComposite?: true;
};

/** One object in a prefix listing, keyed relative to its namespace. */
/** One object located by namespace, key and tier. */
export type StoredObjectLocation = Readonly<{ namespace: StorageNamespace; key: string; tier?: StorageTier }>;

/**
 * A server-side copy between any two locations on one account: across
 * namespaces and across the tier buckets. The store moves the bytes, so the
 * caller reads none of them. The copy takes the metadata given here rather than
 * the source's.
 */
export type CopyObjectArgs = Readonly<{
  source: StoredObjectLocation;
  destination: StoredObjectLocation;
  contentType: string;
  cacheControl?: string;
  /** The source's ETag the copy requires (`x-amz-copy-source-if-match`); a moved source refuses with 412. */
  sourceIfMatch?: string;
  signal?: AbortSignal;
}>;

/** One object the API seeds into the public bucket at boot. */
export type SeedObjectArgs = Readonly<{
  key: StorageSeedKey;
  body: Uint8Array<ArrayBuffer>;
  contentType: string;
  cacheControl: string;
  signal?: AbortSignal;
}>;

/** `created` when this call wrote the object; `present` when the store refused it as already there (412). */
export type SeedObjectOutcome = 'created' | 'present';

export type ListedObject = { key: string; bytes: number; modifiedAt: Date | undefined };

export type ObjectStorageServiceContract = {
  putBlob(args: PutBlobArgs): Promise<PutBlobResult>;
  putBlobStream?(args: PutBlobStreamArgs): Promise<PutBlobResult>;
  getBlob(args: {
    namespace: StorageNamespace;
    key: string;
    range?: { start: number; end: number };
    tier?: StorageTier;
    signal?: AbortSignal;
  }): Promise<{ body: Readable; contentType: string; etag: string; contentLength?: number }>;
  headBlob(args: HeadBlobArgs): Promise<HeadBlobResult | undefined>;
  deleteBlob(args: {
    namespace: StorageNamespace;
    key: string;
    tier?: StorageTier;
    signal?: AbortSignal;
  }): Promise<void>;
  deleteBlobs(args: {
    namespace: StorageNamespace;
    keys: readonly string[];
    tier?: StorageTier;
  }): Promise<{ deleted: number }>;
  listObjects(args: {
    namespace: StorageNamespace;
    keyPrefix: string;
    tier?: StorageTier;
    pageSize?: number;
  }): AsyncIterable<ListedObject>;
  presignGet(args: {
    namespace: StorageNamespace;
    key: string;
    expiresInSeconds: number;
    tier?: StorageTier;
  }): Promise<string>;
  presignPut(args: {
    namespace: StorageNamespace;
    key: string;
    contentType: string;
    expiresInSeconds: number;
    contentLength?: number;
    checksumSha256?: string;
    tier?: StorageTier;
  }): Promise<string>;
  createMultipartUpload(args: {
    namespace: StorageNamespace;
    key: string;
    contentType: string;
    tier?: StorageTier;
    signal?: AbortSignal;
  }): Promise<MultipartUploadId>;
  uploadPart?(args: {
    namespace: StorageNamespace;
    key: string;
    uploadId: MultipartUploadId;
    partNumber: number;
    body: Uint8Array<ArrayBuffer>;
    checksumSha256: string;
    tier?: StorageTier;
    signal?: AbortSignal;
  }): Promise<{ etag: string; checksumSha256: string }>;
  presignUploadPart(args: {
    namespace: StorageNamespace;
    key: string;
    uploadId: MultipartUploadId;
    partNumber: number;
    checksumSha256: string;
    expiresInSeconds: number;
    tier?: StorageTier;
  }): Promise<string>;
  completeMultipartUpload(args: {
    namespace: StorageNamespace;
    key: string;
    uploadId: MultipartUploadId;
    parts: ReadonlyArray<{ partNumber: number; etag: string; checksumSha256: string }>;
    tier?: StorageTier;
    signal?: AbortSignal;
  }): Promise<void>;
  abortMultipartUpload(args: {
    namespace: StorageNamespace;
    key: string;
    uploadId: MultipartUploadId;
    tier?: StorageTier;
    signal?: AbortSignal;
  }): Promise<void>;
  copyBlob?(args: {
    namespace: StorageNamespace;
    sourceKey: string;
    destinationKey: string;
    tier?: StorageTier;
  }): Promise<void>;
  copyObject?(args: CopyObjectArgs): Promise<void>;
  listBlobs?(args: {
    namespace: StorageNamespace;
    keyPrefix: string;
    tier?: StorageTier;
  }): Promise<ReadonlyArray<{ key: string; size: number; lastModified: Date | undefined }>>;
  publicUrl(args: { namespace: StorageNamespace; key: string }): string;
  headProbeObject(signal?: AbortSignal): Promise<
    | {
        etag: string;
        size: number;
        contentType: string;
        cacheControl: string;
      }
    | undefined
  >;
  headPrivateBucket(signal?: AbortSignal): Promise<boolean>;
};

/** Maximum keys one `DeleteObjects` request accepts, per the S3 API. */
const DELETE_OBJECTS_BATCH_SIZE = 1000;

/**
 * True only for "this key does not exist". Deliberately narrower than
 * {@link isS3ObjectMissing}: a `404 NoSuchBucket` is a misconfiguration and
 * must not be reported as a lost conditional write.
 */
const isNoSuchKey = (error: unknown): boolean =>
  error !== null &&
  typeof error === 'object' &&
  'name' in error &&
  ((error as { name: string }).name === 'NoSuchKey' || (error as { name: string }).name === 'NotFound');

/**
 * True only for genuine AWS S3, the endpoint the SDK's default checksum mode
 * was designed against.
 *
 * Charter D8 puts every other endpoint on `WHEN_REQUIRED`, which still sends
 * the checksums an operation requires (`DeleteObjects`) and the ones callers
 * pass explicitly (`checksumSha256` on a single-part put), and stops the SDK
 * adding a CRC32 trailer of its own to every request.
 *
 * It also decides per-part multipart checksums. W0b measured real R2: it
 * silently drops `ChecksumAlgorithm` on `CreateMultipartUpload` and answers
 * `501 NotImplemented` to an `UploadPart` carrying `x-amz-checksum-sha256`.
 * MinIO accepts both, so only AWS is treated as supporting them.
 */
const isAwsEndpoint = (endpoint: string): boolean => {
  try {
    return new URL(endpoint).hostname.endsWith('.amazonaws.com');
  } catch {
    return false;
  }
};

export const isPreconditionFailed = (error: unknown): boolean =>
  error !== null &&
  typeof error === 'object' &&
  'name' in error &&
  (error as { name: string }).name === 'PreconditionFailed';

export const isS3ObjectMissing = (error: unknown): boolean => {
  if (error === null || typeof error !== 'object') {
    return false;
  }

  const candidate = error as { name?: string; $metadata?: { httpStatusCode?: number } };
  return candidate.$metadata?.httpStatusCode === 404 || candidate.name === 'NotFound' || candidate.name === 'NoSuchKey';
};

@Injectable()
export class ObjectStorageService implements ObjectStorageServiceContract {
  /** The storage account this instance addresses. See {@link forAccount}. */
  public readonly account: StorageAccount;

  private readonly client: S3Client;

  /**
   * The same endpoint and credentials with `maxAttempts: 1`, built on first
   * use, for {@link PutBlobArgs.singleAttempt}.
   */
  private singleAttemptClient: S3Client | undefined;

  private readonly clientConfig: S3ClientConfig;

  private readonly tierOfBucket: (bucket: string | undefined) => StorageMetricTier;

  private readonly bucket: string;

  private readonly privateBucket: string;

  private readonly publicBaseUrl: string;

  /**
   * Whether this endpoint supports per-part SHA-256 on a multipart upload.
   * Only AWS does (see {@link isAwsEndpoint}); elsewhere per-part integrity
   * rests on the part ETag (MD5) that `CompleteMultipartUpload` verifies.
   */
  private readonly supportsPartChecksums: boolean;

  // Pnpm currently resolves the presigner and S3 client through two compatible
  // @smithy/types patch versions. Keep that package-manager detail at this
  // boundary instead of leaking casts into every caller.
  private readonly signingClient: Parameters<typeof getSignedUrl>[0];

  public constructor(
    private readonly configService: ConfigService<ObjectStorageEnvironment, true>,
    // oxlint-disable-next-line eslint/new-cap -- Nest's Optional decorator is a function by contract.
    @Optional() scopedAccount?: StorageAccount,
    // oxlint-disable-next-line eslint/new-cap -- Nest's Optional decorator is a function by contract.
    @Optional() private readonly metrics?: MetricsService,
  ) {
    const configuredEndpoint = this.configService.get('TAU_S3_ENDPOINT', { infer: true });
    const configuredRegion = this.configService.get('TAU_S3_REGION', { infer: true });
    const configuredAccessKeyId = this.configService.get('TAU_S3_ACCESS_KEY_ID', { infer: true });
    const configuredSecretAccessKey = this.configService.get('TAU_S3_SECRET_ACCESS_KEY', { infer: true });
    const configuredForcePathStyle = this.configService.get('TAU_S3_FORCE_PATH_STYLE', { infer: true });

    const endpoint = scopedAccount?.endpoint ?? configuredEndpoint;
    const region = scopedAccount?.region ?? configuredRegion;
    const accessKeyId = scopedAccount?.credentials.accessKeyId ?? configuredAccessKeyId;
    const secretAccessKey = scopedAccount?.credentials.secretAccessKey ?? configuredSecretAccessKey;
    const forcePathStyle = scopedAccount?.forcePathStyle ?? configuredForcePathStyle;

    // A non-default account has one bucket, so both tiers resolve to it: the
    // public/private split is Tau's own CDN arrangement, and publications are
    // never placed in another account's bucket.
    this.bucket = scopedAccount?.bucket ?? this.configService.get('TAU_S3_BUCKET', { infer: true });
    this.privateBucket = scopedAccount?.bucket ?? this.configService.get('TAU_S3_PRIVATE_BUCKET', { infer: true });
    this.publicBaseUrl =
      scopedAccount === undefined
        ? this.configService.get('TAU_S3_PUBLIC_BASE_URL', { infer: true }).replace(/\/$/u, '')
        : '';

    this.account = scopedAccount ?? {
      id: TAU_DEFAULT_STORAGE_ACCOUNT_ID,
      endpoint,
      region,
      bucket: this.bucket,
      forcePathStyle,
      credentials: { accessKeyId, secretAccessKey },
    };

    const clientConfig: S3ClientConfig = {
      region,
      endpoint,
      forcePathStyle,
      credentials: {
        accessKeyId,
        secretAccessKey,
      },
    };

    this.supportsPartChecksums = isAwsEndpoint(endpoint);

    if (!this.supportsPartChecksums) {
      clientConfig.requestChecksumCalculation = 'WHEN_REQUIRED';
      clientConfig.responseChecksumValidation = 'WHEN_REQUIRED';
    }

    this.clientConfig = clientConfig;
    this.tierOfBucket = (bucket) =>
      scopedAccount === undefined ? (bucket === this.privateBucket ? 'private' : 'public') : 'account';
    this.client = this.newClient(clientConfig);
    this.signingClient = this.client as unknown as Parameters<typeof getSignedUrl>[0];
  }

  /**
   * Returns a driver bound to `account`. The Tau default account returns this
   * instance; any other account builds one client for that endpoint.
   *
   * Only the Tau default exists at launch (charter D26), so there is
   * deliberately no registry and no client cache: a second account arrives
   * with `storage_account` in W3, and the cache belongs with it.
   */
  public forAccount(account: StorageAccount): ObjectStorageService {
    if (account.id === this.account.id) {
      return this;
    }

    return new ObjectStorageService(this.configService, account, this.metrics);
  }

  public async putBlob(args: PutBlobArgs): Promise<PutBlobResult> {
    return this.put(args);
  }

  /** {@link putBlob} with a streamed body: memory is the stream's chunks, never the object. */
  public async putBlobStream(args: PutBlobStreamArgs): Promise<PutBlobResult> {
    return this.put(args);
  }

  public async getBlob(args: {
    namespace: StorageNamespace;
    key: string;
    range?: { start: number; end: number };
    tier?: StorageTier;
    signal?: AbortSignal;
  }): Promise<{ body: Readable; contentType: string; etag: string; contentLength?: number }> {
    const { resolvedKey } = this.resolveKey(args.namespace, args.key);

    const response = await this.client.send(
      new GetObjectCommand({
        Bucket: this.resolveBucket(args.tier),
        Key: resolvedKey,
        ...(args.range ? { Range: `bytes=${String(args.range.start)}-${String(args.range.end)}` } : {}),
      }),
      { abortSignal: args.signal },
    );

    if (!response.Body || !(typeof response.Body === 'object' && 'pipe' in response.Body)) {
      throw new Error('S3 GetObject returned empty body');
    }

    const body = response.Body as Readable;
    if (args.signal !== undefined) {
      addAbortSignal(args.signal, body);
    }
    return {
      body,
      contentType: response.ContentType ?? 'application/octet-stream',
      etag: response.ETag?.replaceAll('"', '') ?? '',
      ...(response.ContentLength === undefined ? {} : { contentLength: Number(response.ContentLength) }),
    };
  }

  public async headBlob(args: HeadBlobArgs): Promise<HeadBlobResult | undefined> {
    const { resolvedKey } = this.resolveKey(args.namespace, args.key);

    try {
      const response = await this.client.send(
        new HeadObjectCommand({
          Bucket: this.resolveBucket(args.tier),
          Key: resolvedKey,
          ...(args.checksum === true ? { ChecksumMode: 'ENABLED' } : {}),
        }),
        { abortSignal: args.signal },
      );
      const checksumSha256 = response.ChecksumSHA256;
      // The SDK's `ChecksumType` names a multipart composite; a store that omits it still marks one `<digest>-<parts>`.
      const composite = response.ChecksumType === 'COMPOSITE' || checksumSha256?.includes('-') === true;

      return {
        contentType: response.ContentType ?? 'application/octet-stream',
        size: Number(response.ContentLength ?? 0),
        etag: response.ETag?.replaceAll('"', '') ?? '',
        cacheControl: response.CacheControl ?? '',
        ...(checksumSha256 === undefined || composite ? {} : { checksumSha256 }),
        ...(composite ? { checksumComposite: true } : {}),
      };
    } catch (error) {
      if (isS3ObjectMissing(error)) {
        return undefined;
      }

      throw error;
    }
  }

  public async deleteBlob(args: {
    namespace: StorageNamespace;
    key: string;
    tier?: StorageTier;
    signal?: AbortSignal;
  }): Promise<void> {
    const { resolvedKey } = this.resolveKey(args.namespace, args.key);

    await this.client.send(
      new DeleteObjectCommand({
        Bucket: this.resolveBucket(args.tier),
        Key: resolvedKey,
      }),
      { abortSignal: args.signal },
    );
  }

  /**
   * Deletes the named keys in `DeleteObjects` batches. Deleting a key that was
   * never written is not an error, so a sweep that stopped part-way can run
   * again over the same retired packs, their indexes and `retired/` markers.
   */
  public async deleteBlobs(args: {
    namespace: StorageNamespace;
    keys: readonly string[];
    tier?: StorageTier;
  }): Promise<{ deleted: number }> {
    const bucket = this.resolveBucket(args.tier);
    let deleted = 0;

    for (let offset = 0; offset < args.keys.length; offset += DELETE_OBJECTS_BATCH_SIZE) {
      const batch = args.keys.slice(offset, offset + DELETE_OBJECTS_BATCH_SIZE);
      // oxlint-disable-next-line no-await-in-loop -- batches are sequential so a failure stops the sweep.
      const response = await this.client.send(
        new DeleteObjectsCommand({
          Bucket: bucket,
          Delete: { Objects: batch.map((key) => ({ Key: this.resolveKey(args.namespace, key).resolvedKey })) },
        }),
      );

      const failure = response.Errors?.[0];
      if (failure !== undefined) {
        throw new Error(
          `S3 DeleteObjects failed for ${failure.Key ?? '<unknown>'}: ${failure.Message ?? failure.Code ?? 'unknown error'}`,
        );
      }

      deleted += batch.length;
    }

    return { deleted };
  }

  /**
   * Deletes every object under a namespace-relative prefix and reports what it
   * listed and removed.
   *
   * Charter D31: the purge job is the only permitted caller, gated on a
   * tombstone whose `purge_after` has passed, planning before it deletes and
   * requiring explicit confirmation above a bounded object count. No request
   * path and no other job may call this. With no bucket versioning, no object
   * lock and no second copy yet, an unbounded prefix delete is the one
   * irrecoverable action the system can take — hence the name.
   *
   * The repository-store conformance suite is the single sanctioned exception
   * (D32): it runs against a dedicated scratch bucket, under a tenant prefix it
   * created itself, and never against `tau-staging-au-content*`.
   */
  public async deleteEntirePrefixForPurgeJob(args: {
    namespace: StorageNamespace;
    keyPrefix: string;
    tier?: StorageTier;
  }): Promise<{ listed: number; deleted: number }> {
    const keys: string[] = [];
    for await (const object of this.listObjects(args)) {
      keys.push(object.key);
    }

    const { deleted } = await this.deleteBlobs({
      namespace: args.namespace,
      keys,
      ...(args.tier === undefined ? {} : { tier: args.tier }),
    });

    return { listed: keys.length, deleted };
  }

  /**
   * Yields every object under a namespace-relative prefix, following
   * continuation tokens. `pageSize` exists so tests can force pagination
   * without writing a thousand objects; production leaves it at the S3 default.
   */
  public async *listObjects(args: {
    namespace: StorageNamespace;
    keyPrefix: string;
    tier?: StorageTier;
    pageSize?: number;
  }): AsyncIterable<ListedObject> {
    const prefix = this.resolveKey(args.namespace, args.keyPrefix).resolvedKey;
    const namespacePrefix = storageNamespacePrefixes[args.namespace];
    const bucket = this.resolveBucket(args.tier);
    let continuationToken: string | undefined;

    do {
      // oxlint-disable-next-line no-await-in-loop -- S3 pagination is sequential by token.
      const response = await this.client.send(
        new ListObjectsV2Command({
          Bucket: bucket,
          Prefix: prefix,
          ...(args.pageSize === undefined ? {} : { MaxKeys: args.pageSize }),
          ...(continuationToken === undefined ? {} : { ContinuationToken: continuationToken }),
        }),
      );

      for (const object of response.Contents ?? []) {
        if (object.Key !== undefined) {
          yield {
            key: object.Key.slice(namespacePrefix.length),
            bytes: Number(object.Size ?? 0),
            modifiedAt: object.LastModified,
          };
        }
      }

      continuationToken = response.IsTruncated === true ? response.NextContinuationToken : undefined;
    } while (continuationToken !== undefined);
  }

  public async presignGet(args: {
    namespace: StorageNamespace;
    key: string;
    expiresInSeconds: number;
    tier?: StorageTier;
  }): Promise<string> {
    const { resolvedKey } = this.resolveKey(args.namespace, args.key);

    return this.presign(
      new GetObjectCommand({ Bucket: this.resolveBucket(args.tier), Key: resolvedKey }),
      args.expiresInSeconds,
    );
  }

  public async presignPut(args: {
    namespace: StorageNamespace;
    key: string;
    contentType: string;
    expiresInSeconds: number;
    contentLength?: number;
    checksumSha256?: string;
    tier?: StorageTier;
  }): Promise<string> {
    const { resolvedKey } = this.resolveKey(args.namespace, args.key);

    return this.presign(
      new PutObjectCommand({
        Bucket: this.resolveBucket(args.tier),
        Key: resolvedKey,
        ContentType: args.contentType,
        ...(args.contentLength === undefined ? {} : { ContentLength: args.contentLength }),
        ...(args.checksumSha256 === undefined ? {} : { ChecksumSHA256: args.checksumSha256 }),
      }),
      args.expiresInSeconds,
    );
  }

  public async createMultipartUpload(args: {
    namespace: StorageNamespace;
    key: string;
    contentType: string;
    tier?: StorageTier;
    signal?: AbortSignal;
  }): Promise<MultipartUploadId> {
    const { resolvedKey } = this.resolveKey(args.namespace, args.key);
    const response = await this.client.send(
      new CreateMultipartUploadCommand({
        Bucket: this.resolveBucket(args.tier),
        Key: resolvedKey,
        ContentType: args.contentType,
        ...(this.supportsPartChecksums ? { ChecksumAlgorithm: 'SHA256' } : {}),
      }),
      { abortSignal: args.signal },
    );
    if (!response.UploadId) {
      throw new Error('S3 CreateMultipartUpload returned no upload ID');
    }
    return multipartUploadIdSchema.parse(response.UploadId);
  }

  public async presignUploadPart(args: {
    namespace: StorageNamespace;
    key: string;
    uploadId: MultipartUploadId;
    partNumber: number;
    checksumSha256: string;
    expiresInSeconds: number;
    tier?: StorageTier;
  }): Promise<string> {
    const { resolvedKey } = this.resolveKey(args.namespace, args.key);
    return this.presign(
      new UploadPartCommand({
        Bucket: this.resolveBucket(args.tier),
        Key: resolvedKey,
        UploadId: args.uploadId,
        PartNumber: args.partNumber,
        ...(this.supportsPartChecksums ? { ChecksumSHA256: args.checksumSha256 } : {}),
      }),
      args.expiresInSeconds,
    );
  }

  /**
   * The headers a client must send with a URL from {@link presignUploadPart}.
   * Empty off AWS, where a part checksum is rejected outright.
   */
  public uploadPartHeaders(checksumSha256: string): Readonly<Record<string, string>> {
    return this.supportsPartChecksums ? { 'x-amz-checksum-sha256': checksumSha256 } : {};
  }

  public async uploadPart(args: {
    namespace: StorageNamespace;
    key: string;
    uploadId: MultipartUploadId;
    partNumber: number;
    body: Uint8Array<ArrayBuffer>;
    checksumSha256: string;
    tier?: StorageTier;
    signal?: AbortSignal;
  }): Promise<{ etag: string; checksumSha256: string }> {
    const { resolvedKey } = this.resolveKey(args.namespace, args.key);
    const response = await this.client.send(
      new UploadPartCommand({
        Bucket: this.resolveBucket(args.tier),
        Key: resolvedKey,
        UploadId: args.uploadId,
        PartNumber: args.partNumber,
        Body: args.body,
        ...(this.supportsPartChecksums ? { ChecksumSHA256: args.checksumSha256 } : {}),
      }),
      { abortSignal: args.signal },
    );
    return {
      etag: response.ETag?.replaceAll('"', '') ?? '',
      checksumSha256: response.ChecksumSHA256 ?? args.checksumSha256,
    };
  }

  public async completeMultipartUpload(args: {
    namespace: StorageNamespace;
    key: string;
    uploadId: MultipartUploadId;
    parts: ReadonlyArray<{ partNumber: number; etag: string; checksumSha256: string }>;
    tier?: StorageTier;
    signal?: AbortSignal;
  }): Promise<void> {
    const { resolvedKey } = this.resolveKey(args.namespace, args.key);
    await this.client.send(
      new CompleteMultipartUploadCommand({
        Bucket: this.resolveBucket(args.tier),
        Key: resolvedKey,
        UploadId: args.uploadId,
        MultipartUpload: {
          // Off AWS the parts list carries ETags only, and the part ETag (MD5)
          // that CompleteMultipartUpload verifies is the per-part integrity check.
          Parts: args.parts.map((part) => ({
            PartNumber: part.partNumber,
            ETag: part.etag,
            ...(this.supportsPartChecksums ? { ChecksumSHA256: part.checksumSha256 } : {}),
          })),
        },
      }),
      { abortSignal: args.signal },
    );
  }

  public async abortMultipartUpload(args: {
    namespace: StorageNamespace;
    key: string;
    uploadId: MultipartUploadId;
    tier?: StorageTier;
    signal?: AbortSignal;
  }): Promise<void> {
    const { resolvedKey } = this.resolveKey(args.namespace, args.key);
    await this.client.send(
      new AbortMultipartUploadCommand({
        Bucket: this.resolveBucket(args.tier),
        Key: resolvedKey,
        UploadId: args.uploadId,
      }),
      { abortSignal: args.signal },
    );
  }

  public async copyBlob(args: {
    namespace: StorageNamespace;
    sourceKey: string;
    destinationKey: string;
    tier?: StorageTier;
  }): Promise<void> {
    const bucket = this.resolveBucket(args.tier);
    const source = this.resolveKey(args.namespace, args.sourceKey).resolvedKey;
    const destination = this.resolveKey(args.namespace, args.destinationKey).resolvedKey;
    await this.client.send(
      new CopyObjectCommand({ Bucket: bucket, Key: destination, CopySource: `${bucket}/${source}` }),
    );
  }

  /**
   * Copy one object to another location on this account, server-side.
   *
   * Unlike {@link copyBlob} it crosses namespaces and tier buckets, and it
   * replaces the copy's metadata with `contentType` and `cacheControl`.
   *
   * @param args - Source, destination and the copy's metadata.
   */
  public async copyObject(args: CopyObjectArgs): Promise<void> {
    const sourceBucket = this.resolveBucket(args.source.tier);
    const source = this.resolveKey(args.source.namespace, args.source.key).resolvedKey;
    const destination = this.resolveKey(args.destination.namespace, args.destination.key).resolvedKey;
    const encodedSource = source
      .split('/')
      .map((segment) => encodeURIComponent(segment))
      .join('/');
    await this.client.send(
      new CopyObjectCommand({
        Bucket: this.resolveBucket(args.destination.tier),
        Key: destination,
        CopySource: `${sourceBucket}/${encodedSource}`,
        MetadataDirective: 'REPLACE',
        ContentType: args.contentType,
        ...(args.cacheControl === undefined ? {} : { CacheControl: args.cacheControl }),
        ...(args.sourceIfMatch === undefined ? {} : { CopySourceIfMatch: `"${args.sourceIfMatch}"` }),
      }),
      { abortSignal: args.signal },
    );
  }

  public async listBlobs(args: {
    namespace: StorageNamespace;
    keyPrefix: string;
    tier?: StorageTier;
  }): Promise<ReadonlyArray<{ key: string; size: number; lastModified: Date | undefined }>> {
    const objects: Array<{ key: string; size: number; lastModified: Date | undefined }> = [];
    for await (const object of this.listObjects(args)) {
      objects.push({ key: object.key, size: object.bytes, lastModified: object.modifiedAt });
    }
    return objects;
  }

  /**
   * The physical bucket a tier resolves to on this account. Exposed so a
   * destructive test suite can apply the D32 allowlist to the bucket it will
   * actually write to, which for the default account differs per tier and is
   * never `account.bucket` for the private tier.
   */
  public bucketFor(tier?: StorageTier): string {
    return this.resolveBucket(tier);
  }

  public publicUrl(args: { namespace: StorageNamespace; key: string }): string {
    const prefix = storageNamespacePrefixes[args.namespace];
    const encodedKey = args.key
      .split('/')
      .map((segment) => encodeURIComponent(segment))
      .join('/');
    return `${this.publicBaseUrl}/${prefix}${encodedKey}`;
  }

  /**
   * Issues HeadObject against the bucket-root health probe key (`__health/probe.txt`).
   * NOT namespace-prefixed — the probe lives outside all namespace prefixes so that
   * the `/__health/*` no-store cache rule never interferes with namespace paths.
   * Used only by `S3HealthIndicator`.
   */
  public async headProbeObject(signal?: AbortSignal): Promise<
    | {
        etag: string;
        size: number;
        contentType: string;
        cacheControl: string;
      }
    | undefined
  > {
    try {
      const response = await this.client.send(
        new HeadObjectCommand({
          Bucket: this.bucket,
          Key: storageHealthProbeKey,
        }),
        { abortSignal: signal },
      );

      return {
        etag: response.ETag?.replaceAll('"', '') ?? '',
        size: Number(response.ContentLength ?? 0),
        contentType: response.ContentType ?? 'text/plain',
        cacheControl: response.CacheControl ?? '',
      };
    } catch (error) {
      if (isS3ObjectMissing(error)) {
        return undefined;
      }

      throw error;
    }
  }

  /**
   * Creates one seed object in the public bucket unless it already exists: the
   * put carries `If-None-Match: *`, and the store's `412` means another Machine
   * or an earlier boot seeded it. A seeded object is never replaced. The key is
   * one of `storageSeedKeys`, the only bucket-root keys this driver writes
   * outside a namespace. Any other failure throws for the caller to retry.
   */
  public async seedObject(args: SeedObjectArgs): Promise<SeedObjectOutcome> {
    try {
      await this.client.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: args.key,
          Body: args.body,
          ContentType: args.contentType,
          CacheControl: args.cacheControl,
          IfNoneMatch: '*',
        }),
        { abortSignal: args.signal },
      );
      return 'created';
    } catch (error) {
      if (isPreconditionFailed(error)) {
        return 'present';
      }
      throw error;
    }
  }

  /**
   * Verifies the fail-closed private bucket is provisioned and reachable.
   * Used by `S3HealthIndicator` so a deploy missing the paired
   * `repos/tau-cloud` private-bucket change fails readiness instead of
   * 500ing on the first private publish.
   */
  public async headPrivateBucket(signal?: AbortSignal): Promise<boolean> {
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.privateBucket }), { abortSignal: signal });
      return true;
    } catch (error) {
      if (isS3ObjectMissing(error)) {
        return false;
      }

      throw error;
    }
  }

  private async put(args: PutBlobArgs | PutBlobStreamArgs): Promise<PutBlobResult> {
    const { resolvedKey } = this.resolveKey(args.namespace, args.key);
    const contentLength = 'contentLength' in args ? args.contentLength : undefined;

    try {
      const client = args.singleAttempt === true ? this.singleAttempt() : this.client;
      const response = await client.send(
        new PutObjectCommand({
          Bucket: this.resolveBucket(args.tier),
          Key: resolvedKey,
          Body: args.body,
          ...(contentLength === undefined ? {} : { ContentLength: contentLength }),
          ContentType: args.contentType,
          ...(args.cacheControl ? { CacheControl: args.cacheControl } : {}),
          ...(args.ifNoneMatch === undefined ? {} : { IfNoneMatch: args.ifNoneMatch }),
          ...(args.ifMatch === undefined ? {} : { IfMatch: args.ifMatch }),
          ...(args.checksumSha256 === undefined ? {} : { ChecksumSHA256: args.checksumSha256 }),
        }),
        { abortSignal: args.signal },
      );

      const etag = response.ETag?.replaceAll('"', '') ?? '';

      return { lost: false, etag, alreadyExisted: false };
    } catch (error) {
      const conditional = args.ifNoneMatch !== undefined || args.ifMatch !== undefined;

      // A conditional write that loses is an outcome, not a fault. MinIO and R2
      // answer `404 NoSuchKey` rather than `412` when an `If-Match` names an
      // absent key (AR-A E7); that is a lost race, never a create.
      const absentTarget = args.ifMatch !== undefined && isNoSuchKey(error);

      if (conditional && (isPreconditionFailed(error) || absentTarget)) {
        return { lost: true, alreadyExisted: args.ifNoneMatch === '*' };
      }

      throw error;
    }
  }

  private newClient(config: S3ClientConfig): S3Client {
    const client = new S3Client(config);
    if (this.metrics !== undefined) {
      instrumentStorageClient(client, this.metrics, this.tierOfBucket);
    }
    return client;
  }

  private singleAttempt(): S3Client {
    this.singleAttemptClient ??= this.newClient({ ...this.clientConfig, maxAttempts: 1 });
    return this.singleAttemptClient;
  }

  private async presign(command: unknown, expiresIn: number): Promise<string> {
    return getSignedUrl(this.signingClient, command as Parameters<typeof getSignedUrl>[1], {
      expiresIn,
      // R2 validates the checksum header, but ignores a query-hoisted checksum.
      // Signing the header also prevents a still-valid URL from replacing verified bytes.
      unhoistableHeaders: new Set(['x-amz-checksum-sha256']),
    });
  }

  /**
   * Resolves a namespace + namespace-relative key to the physical bucket key.
   * Prefix already ends with `/`, so concatenation is always correct:
   * `blobs/` + `ab/cde...` → `blobs/ab/cde...`
   */
  private resolveKey(namespace: StorageNamespace, key: string): { resolvedKey: string } {
    return { resolvedKey: `${storageNamespacePrefixes[namespace]}${key}` };
  }

  private resolveBucket(tier: StorageTier | undefined): string {
    return tier === 'private' ? this.privateBucket : this.bucket;
  }
}
/* eslint-enable @typescript-eslint/naming-convention -- end AWS SDK PascalCase inputs scope */
