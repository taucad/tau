import { diffLines } from 'diff';
import type { DiffStatsWithContent } from '#schemas/tools/diff.schema.js';
import type { RpcClientErrorCode } from '#schemas/rpc.schema.js';
import { rpcClientErrorCode } from '#schemas/rpc.schema.js';
import { editFileMaxBytes } from '#schemas/tools/edit-file.tool.schema.js';
import type { RpcFileStat } from '#rpc/rpc-dependencies.js';
import { assertRootedPath } from '@taucad/utils/path';
import { sha256Bytes } from '@taucad/utils/hash';

const utf8Bom = new Uint8Array([0xef, 0xbb, 0xbf]);

/** Authoritative decoded text snapshot passed to a pure edit planner. @public */
export type ClientTextSnapshot = Readonly<{
  bytes: Uint8Array<ArrayBuffer>;
  content: string;
  bom: boolean;
}>;

/** Pure planner output; filesystem concerns remain in {@link applyClientTextMutation}. @public */
export type ClientTextPlan =
  | Readonly<{
      ok: true;
      content: string;
      occurrences: number;
    }>
  | Readonly<{
      ok: false;
      errorCode: RpcClientErrorCode;
      message: string;
    }>;

/** Exact-byte compare/write/readback transaction supplied by the filesystem authority adapter. @public */
export type ClientTextMutationFileSystem = Readonly<{
  stat(path: string): Promise<RpcFileStat>;
  readFileBytes(path: string): Promise<Uint8Array<ArrayBuffer>>;
  writeFileIfUnchanged(
    path: string,
    expected: Uint8Array<ArrayBuffer>,
    replacement: Uint8Array<ArrayBuffer>,
  ): Promise<
    | Readonly<{ status: 'committed'; committedBytes: Uint8Array<ArrayBuffer> }>
    | Readonly<{ status: 'conflict'; currentBytes: Uint8Array<ArrayBuffer> }>
  >;
}>;

/** Shared client-mutation result used by deterministic text edits. @public */
export type ClientTextMutationResult =
  | Readonly<{
      ok: true;
      occurrences: number;
      staleRecovered?: true;
      diffStats: DiffStatsWithContent;
      /**
       * R4 digest of the bytes now at the path, `sha256:`-prefixed.
       *
       * Over the committed bytes, never over {@link DiffStatsWithContent.modifiedContent}:
       * that is the decode, which has had any UTF-8 BOM stripped, while the
       * kernel's `sourceRevision` hashes what is on disk. Hashing the text
       * would make every edit to a BOM file look like a different revision to
       * the freshness gate.
       */
      digest: string;
    }>
  | Readonly<{ ok: false; errorCode: RpcClientErrorCode; message: string }>;

const bytesEqual = (left: Uint8Array<ArrayBuffer>, right: Uint8Array<ArrayBuffer>): boolean =>
  left.byteLength === right.byteLength && left.every((byte, index) => byte === right[index]);

const startsWith = (value: Uint8Array<ArrayBuffer>, prefix: Uint8Array<ArrayBuffer>): boolean =>
  value.byteLength >= prefix.byteLength && prefix.every((byte, index) => value[index] === byte);

const unsupportedBom = (bytes: Uint8Array<ArrayBuffer>): boolean =>
  startsWith(bytes, new Uint8Array([0xff, 0xfe, 0x00, 0x00])) ||
  startsWith(bytes, new Uint8Array([0x00, 0x00, 0xfe, 0xff])) ||
  startsWith(bytes, new Uint8Array([0xff, 0xfe])) ||
  startsWith(bytes, new Uint8Array([0xfe, 0xff]));

/** Decode one bounded UTF-8 file without normalizing its text. @public */
export const decodeClientText = (
  bytes: Uint8Array<ArrayBuffer>,
): { ok: true; snapshot: ClientTextSnapshot } | { ok: false; errorCode: RpcClientErrorCode; message: string } => {
  if (bytes.byteLength > editFileMaxBytes) {
    return {
      ok: false,
      errorCode: rpcClientErrorCode.resultTooLarge,
      message: `Target file exceeds the ${editFileMaxBytes}-byte limit.`,
    };
  }
  if (unsupportedBom(bytes)) {
    return {
      ok: false,
      errorCode: rpcClientErrorCode.unsupportedTextEncoding,
      message: 'Only UTF-8 text files are supported.',
    };
  }

  const bom = startsWith(bytes, utf8Bom);
  const payload = bom ? bytes.slice(utf8Bom.byteLength) : bytes;
  try {
    // eslint-disable-next-line @typescript-eslint/naming-convention -- `ignoreBOM` is the native TextDecoder option name.
    const content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(payload);
    return {
      ok: true,
      snapshot: {
        bytes: new Uint8Array(bytes),
        content,
        bom,
      },
    };
  } catch {
    return {
      ok: false,
      errorCode: rpcClientErrorCode.invalidTextEncoding,
      message: 'Target file is not valid UTF-8.',
    };
  }
};

/** Encode text using the authoritative snapshot's UTF-8 BOM convention. @public */
export const encodeClientText = (content: string, bom: boolean): Uint8Array<ArrayBuffer> => {
  const encoded = new TextEncoder().encode(content);
  if (!bom) {
    return encoded;
  }
  const bytes = new Uint8Array(utf8Bom.byteLength + encoded.byteLength);
  bytes.set(utf8Bom);
  bytes.set(encoded, utf8Bom.byteLength);
  return bytes;
};

/** Build line-level evidence for one file mutation. @public */
export const createFileEditDiffStats = (originalContent: string, modifiedContent: string): DiffStatsWithContent => {
  let linesAdded = 0;
  let linesRemoved = 0;
  for (const change of diffLines(originalContent, modifiedContent)) {
    if (change.added) {
      linesAdded += change.count;
    } else if (change.removed) {
      linesRemoved += change.count;
    }
  }
  return { linesAdded, linesRemoved, originalContent, modifiedContent };
};

const failure = (errorCode: RpcClientErrorCode, message: string): ClientTextMutationResult => ({
  ok: false,
  errorCode,
  message,
});

const planSnapshot = (
  bytes: Uint8Array<ArrayBuffer>,
  plan: (snapshot: ClientTextSnapshot) => ClientTextPlan,
):
  | Readonly<{
      ok: true;
      snapshot: ClientTextSnapshot;
      replacementBytes: Uint8Array<ArrayBuffer>;
      plan: Extract<ClientTextPlan, { ok: true }>;
    }>
  | Readonly<{ ok: false; errorCode: RpcClientErrorCode; message: string }> => {
  const decoded = decodeClientText(bytes);
  if (!decoded.ok) {
    return decoded;
  }
  const planned = plan(decoded.snapshot);
  if (!planned.ok) {
    return planned;
  }
  const replacementBytes = encodeClientText(planned.content, decoded.snapshot.bom);
  if (replacementBytes.byteLength > editFileMaxBytes) {
    return {
      ok: false,
      errorCode: rpcClientErrorCode.resultTooLarge,
      message: `Edited file exceeds the ${editFileMaxBytes}-byte limit.`,
    };
  }
  return { ok: true, snapshot: decoded.snapshot, replacementBytes, plan: planned };
};

/* Every success below either wrote `replacementBytes` and verified the commit
 * byte-for-byte, or found them already at the path, so they are the bytes on
 * disk in all three arms. */
const success = async (
  planned: Extract<ReturnType<typeof planSnapshot>, { ok: true }>,
  staleRecovered: boolean,
): Promise<ClientTextMutationResult> => ({
  ok: true,
  occurrences: planned.plan.occurrences,
  ...(staleRecovered ? { staleRecovered: true } : {}),
  diffStats: createFileEditDiffStats(planned.snapshot.content, planned.plan.content),
  digest: `sha256:${await sha256Bytes(planned.replacementBytes)}`,
});

const verifyCommit = (
  commit: Readonly<{ status: 'committed'; committedBytes: Uint8Array<ArrayBuffer> }>,
  planned: Extract<ReturnType<typeof planSnapshot>, { ok: true }>,
): ClientTextMutationResult | undefined => {
  return bytesEqual(commit.committedBytes, planned.replacementBytes)
    ? undefined
    : failure(rpcClientErrorCode.writeVerificationFailed, 'Committed bytes did not match the planned edit.');
};

/**
 * Apply one pure text plan through Tau's client filesystem authority.
 * Owns bounds, fatal decode, byte CAS and exact readback. Ordinary edits allow
 * one stale replan; reviewed edits fence the raw digest and attempt one CAS even for no-op.
 * @public
 */
export const applyClientTextMutation = async ({
  targetFile,
  fileSystem,
  plan,
  expectedDigest,
}: {
  targetFile: string;
  fileSystem: ClientTextMutationFileSystem;
  plan: (snapshot: ClientTextSnapshot) => ClientTextPlan;
  expectedDigest?: string;
}): Promise<ClientTextMutationResult> => {
  const path = assertRootedPath(targetFile);
  const stat = await fileSystem.stat(path);
  if (stat.isDirectory || stat.contentKind !== 'text') {
    return failure(rpcClientErrorCode.validationError, 'The edit target must be a text file.');
  }
  if (stat.size > editFileMaxBytes) {
    return failure(rpcClientErrorCode.resultTooLarge, `Target file exceeds the ${editFileMaxBytes}-byte limit.`);
  }

  const original = await fileSystem.readFileBytes(path);
  if (original.byteLength > editFileMaxBytes) {
    return failure(rpcClientErrorCode.resultTooLarge, `Target file exceeds the ${editFileMaxBytes}-byte limit.`);
  }
  if (expectedDigest !== undefined) {
    if (!/^sha256:[0-9a-f]{64}$/u.test(expectedDigest)) {
      return failure(rpcClientErrorCode.validationError, 'Expected a lowercase sha256 content digest.');
    }
    if (`sha256:${await sha256Bytes(original)}` !== expectedDigest) {
      return failure(rpcClientErrorCode.editConflict, 'Reviewed bytes changed. Read and review the file again.');
    }
  }
  const first = planSnapshot(original, plan);
  if (!first.ok) {
    return first;
  }
  if (expectedDigest === undefined && bytesEqual(first.snapshot.bytes, first.replacementBytes)) {
    return success(first, false);
  }

  const firstCommit = await fileSystem.writeFileIfUnchanged(path, first.snapshot.bytes, first.replacementBytes);
  if (firstCommit.status === 'committed') {
    const verification = verifyCommit(firstCommit, first);
    return verification ?? success(first, false);
  }
  if (expectedDigest !== undefined) {
    return failure(
      rpcClientErrorCode.editConflict,
      'Reviewed bytes changed before commit. Read and review the file again.',
    );
  }

  const recovered = planSnapshot(firstCommit.currentBytes, plan);
  if (!recovered.ok) {
    return failure(rpcClientErrorCode.editConflict, 'The file changed and the edit no longer applies. Read it again.');
  }
  if (bytesEqual(recovered.snapshot.bytes, recovered.replacementBytes)) {
    return success(recovered, true);
  }

  const recoveredCommit = await fileSystem.writeFileIfUnchanged(
    path,
    recovered.snapshot.bytes,
    recovered.replacementBytes,
  );
  if (recoveredCommit.status === 'conflict') {
    /* The authority holds the path's claim from read to commit, so this host's own tool calls cannot land here.
     * A second conflict means a writer outside its queue: the person typing, another tab, another process. */
    return failure(
      rpcClientErrorCode.editConflict,
      `${path} was changed outside this chat's tools (for example in the editor) after this edit read it. Read it again.`,
    );
  }
  const verification = verifyCommit(recoveredCommit, recovered);
  return verification ?? success(recovered, true);
};
