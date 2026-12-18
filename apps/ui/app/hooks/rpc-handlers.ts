import type { ToolCallId } from '@taucad/project-core/chat-history-id';
import type { ChatId } from '@taucad/project-core/chat-id';
import { workbenchPaths, workbenchRecords } from '@taucad/workbench';
/**
 * RPC Handlers Browser Adapter
 *
 * Thin adapter that bridges browser-specific dependencies (fileManager, XState actors,
 * WebGL) to the transport-agnostic RPC handler interfaces in @taucad/chat/rpc.
 *
 * The core handler logic lives in libs/chat/src/rpc/handlers/. This module only
 * adapts browser-specific deps into the abstract RpcDependencies interface.
 */
import type { ActorRefFrom, SnapshotFrom } from 'xstate';
import { awaitFreshRender, AwaitFreshOperationTimeoutError } from '#machines/await-fresh-render.js';
import type {
  RpcCall,
  RpcClientErrorCode,
  RpcResult,
  EvaluateModelRpcInput,
  EvaluateModelRpcResult,
  CaptureImagesRpcResult,
  RunGeoSpecTestsRpcResult,
} from '@taucad/chat';
import { rpcClientErrorCode, rpcClientErrorCodeSchema } from '@taucad/chat';
import { evaluateModelStatus } from '@taucad/chat/schemas/tools/evaluate-model';
import { mutatingRpcNames } from '@taucad/chat/constants';
import type { LargeObjectsFacet } from '@taucad/revisions';
import { guardLargeObjectFiles, guardLargeObjectKernel } from '@taucad/agent-host-ui/lib/large-object-guard';
import { applyClientTextMutation, createExactReplacementPlan, createRpcDispatcher } from '@taucad/chat/rpc';
import type {
  RpcDependencies,
  RpcFileSystem,
  RpcFileStat,
  RpcRuntimeClient,
  RpcGraphicsClient,
  RpcImageClient,
  CaptureImagesClientInput,
  RpcGeoSpecClient,
  RpcGraphicsExportModelResult,
  RpcDirectoryEntry,
  RpcReaddirOptions,
} from '@taucad/chat/rpc';
import type {
  CheckedFileWrite,
  CheckedFileWriteResult,
  FileStat,
  FileWritePrecondition,
  StatContentMetadata,
} from '@taucad/types';
import { assertRootedPath, foldedPathKey, resolveAuthorityPath } from '@taucad/utils/path';
import { asKnownArtifact, isGpuPresentedArtifact } from '@taucad/runtime';
import type { KernelIssue, Rendering, ViewOffer } from '@taucad/runtime';
import { DirectoryListingFailedError, DirectoryListingErrorCode } from '@taucad/fs-client/directory-listing';
import { FileNotFoundError } from '@taucad/fs-client/file-content-errors';
import type { FileTreeService } from '@taucad/fs-client/file-tree-service';
import { getErrno } from '@taucad/utils/error';
import { randomUuid } from '@taucad/utils/id';
import { recordRpcOutcome } from '@taucad/chat-ui/services/rpc-ledger';
import type { projectMachine } from '#machines/project.machine.js';
import { selectCadFailureIssues } from '#machines/cad.machine.js';
import type { cadMachine } from '#machines/cad.machine.js';
import type { graphicsMachine } from '@taucad/viewer/machines/graphics.machine';
import { createSourceModelInteractionUnitId } from '@taucad/viewer/machines/model-interaction.machine';
import { decodeTextFile, encodeTextFile } from '@taucad/ui-core/utils/filesystem.utils';
import { createLazySkillResolver } from '#lib/lazy-skill-resolver.js';
import type { HeadlessImageService } from '#services/headless-image.service.js';
import type { RuntimeFileSystem } from '@taucad/runtime/filesystem';
import {
  factsConcurrency,
  fileMetadataFields,
  getFileContentMetadata,
  headSniffByteLength,
  lineCountByteCap,
  mapConcurrent,
  ResourceQueue,
  seemsBinary,
} from '@taucad/filesystem';
import { z } from 'zod';
import { captureCadImages, captureFilesToDataUrls, omittedSectionCutsNotice } from '#services/headless-capture.js';
import { planarMultiAngleNotice } from '@taucad/agent-tools/capture';
import { isDefaultCaptureAngles } from '@taucad/chat/schemas/tools/screenshot';

/** Source of file write operations */
type FileWriteSource = 'editor' | 'user' | 'machine';

/**
 * Tree facade surface used by {@link createBrowserRpcFileSystem} after {@link RpcHandlerDependencies.fileManager.whenServicesReady}.
 */
type RpcHandlerTreeService = {
  exists(path: string): Promise<boolean>;
  listDirectory(path: string): ReturnType<FileTreeService['listDirectory']>;
  listDirectoryExact(path: string): ReturnType<FileTreeService['listDirectoryExact']>;
};

/**
 * Coerces an arbitrary thrown value into a {@link RpcClientErrorCode}.
 *
 * Reads `error.code` if present and validates against the canonical
 * `rpcClientErrorCodeSchema` enum. Anything that doesn't parse (missing,
 * non-string, or unknown enum member) collapses to `rpcClientErrorCode.unknown`
 * so the ledger never stores a free-form string that downstream consumers
 * (chat-utils, error-text JSON) would have to defensively re-validate.
 */
function extractRpcClientErrorCode(execError: unknown): RpcClientErrorCode {
  const parsed = z.object({ code: rpcClientErrorCodeSchema }).safeParse(execError);
  return parsed.success ? parsed.data.code : rpcClientErrorCode.unknown;
}

/**
 * Dependencies required for RPC execution.
 */
export type RpcHandlerDependencies = {
  /** Active chat thread identifier (ledger + Socket.IO room correlation). */
  chatId: ChatId;
  /** The working copy the chat belongs to: its ledger is that copy's chat's (project identity W8). */
  routeKey: string;
  fileManager: {
    fileManagerRef: { getSnapshot(): { context: { rootDirectory: string } } };
    workbenchFiles: {
      writeFileChecked(input: Omit<CheckedFileWrite, 'signal'>): Promise<CheckedFileWriteResult>;
      deleteFileChecked(input: {
        path: string;
        preconditions: readonly FileWritePrecondition[];
      }): Promise<CheckedFileWriteResult>;
    };
    readFile: (path: string) => Promise<Uint8Array<ArrayBuffer>>;
    /**
     * Bytes as they are, text or binary, up to `sizeLimit` (the open-time limit
     * when omitted), never entering the editor's content cache (D17).
     */
    readRawBytes: (path: string, options?: { sizeLimit?: number }) => Promise<Uint8Array<ArrayBuffer>>;
    writeFile: (path: string, data: Uint8Array<ArrayBuffer>, options: { source: FileWriteSource }) => Promise<void>;
    deleteFile: (path: string, options: { source: FileWriteSource }) => Promise<void>;
    stat: (path: string) => Promise<FileStat>;
    whenServicesReady: () => Promise<{ treeService: RpcHandlerTreeService }>;
    runtimeFileSystem: RuntimeFileSystem;
  };
  projectRef?: ActorRefFrom<typeof projectMachine>;
  /** Headless overrides retained independently of the visible project route. */
  kernelClient?: RpcRuntimeClient;
  graphicsClient?: RpcGraphicsClient;
  imageClient?: RpcImageClient;
  geoSpecClient?: RpcGeoSpecClient;
  headlessImageService?: Pick<HeadlessImageService, 'export'>;
  /**
   * Creates a runtime client owned by the GeoSpec test runner.
   *
   * The client must be backed by the project filesystem and shared geometry
   * cache, but must not be the active preview runtime client.
   */
  createGeoSpecClient?: () => RpcGeoSpecClient;
  /** The page's managed acquisition profile (`ENV.TAU_ACQUISITION`); `locked` makes `install_packages` refuse. */
  acquisition?: 'open' | 'locked';
  /** The checkout's large objects still to land; kernel calls wait for none (open first, model waits). */
  largeObjects?: () => LargeObjectsFacet | undefined;
};
export type RpcCallInput = RpcCall & {
  toolCallId: ToolCallId;
};

/**
 * Return type for createRpcHandlers
 */
export type RpcHandlers = {
  executeRpcCall<C extends RpcCallInput>(rpcCall: C): Promise<RpcResult<C['rpcName']>>;
};

const mutationQueuesByAuthority = new WeakMap<RuntimeFileSystem, ResourceQueue>();

const mutationQueueFor = (authority: RuntimeFileSystem): ResourceQueue => {
  const existing = mutationQueuesByAuthority.get(authority);
  if (existing) {
    return existing;
  }
  const queue = new ResourceQueue();
  mutationQueuesByAuthority.set(authority, queue);
  return queue;
};

function createBrowserRpcFileSystem(fileManager: RpcHandlerDependencies['fileManager']): RpcFileSystem {
  const authorityQueue = mutationQueueFor(fileManager.runtimeFileSystem);
  /* One queue key per file, whatever its spelling: see `foldedPathKey`. */
  const mutationQueue = {
    queueFor: async <T>(path: string, operation: () => Promise<T>): Promise<T> =>
      authorityQueue.queueFor(foldedPathKey(path), operation),
  };
  const absolute = (path: string): string =>
    resolveAuthorityPath(`${fileManager.fileManagerRef.getSnapshot().context.rootDirectory}/${assertRootedPath(path)}`);
  const absolutePreconditions = (preconditions: readonly FileWritePrecondition[]): FileWritePrecondition[] =>
    preconditions.map((precondition) => ({ ...precondition, path: absolute(precondition.path) }));
  /* Agent and runtime reads are incidental (D17): raw bytes, binary or text, outside the editor's cache. */
  const readFileBytes = async (path: string): Promise<Uint8Array<ArrayBuffer>> => fileManager.readRawBytes(path);
  /* A stat or listing carries content facts only when already known (I3), so
   * a missing one is measured here from one read. This client has no ranged
   * read to classify from a head, so a stat or listing measures only files
   * within the byte cap and shows the rest by size alone (D4, EQ15): no file
   * larger than the cap is ever read whole for its facts. */
  const factsOf = async (
    path: string,
    known: StatContentMetadata & Readonly<{ size: number; pending?: true }>,
  ): Promise<StatContentMetadata> => {
    if (known.contentKind === 'binary' || (known.contentKind === 'text' && known.lineCount !== undefined)) {
      return fileMetadataFields(known);
    }
    /* A pending row's size is not its bytes' (D9): a read for its facts would fetch its object or refuse. */
    if (known.pending === true) {
      return fileMetadataFields(known);
    }
    return known.size > lineCountByteCap
      ? fileMetadataFields(known)
      : getFileContentMetadata(await readFileBytes(path));
  };
  const writeFileIfUnchanged = async (
    path: string,
    expected: Uint8Array<ArrayBuffer>,
    replacement: Uint8Array<ArrayBuffer>,
  ): Promise<
    | Readonly<{ status: 'committed'; committedBytes: Uint8Array<ArrayBuffer> }>
    | Readonly<{ status: 'conflict'; currentBytes: Uint8Array<ArrayBuffer> }>
  > => {
    /* It takes no claim: `editFile` already holds the path's claim from its read to this commit. */
    const currentBytes = await readFileBytes(path);
    const unchanged =
      currentBytes.byteLength === expected.byteLength && currentBytes.every((byte, index) => byte === expected[index]);
    if (!unchanged) {
      return { status: 'conflict', currentBytes } as const;
    }
    await fileManager.writeFile(path, new Uint8Array(replacement), { source: 'machine' });
    return { status: 'committed', committedBytes: await readFileBytes(path) } as const;
  };
  const stat = async (path: string): Promise<RpcFileStat> => {
    const s = await fileManager.stat(path);
    const isoDate = new Date(s.mtimeMs).toISOString();
    if (s.type === 'dir') {
      return {
        size: s.size,
        isDirectory: true,
        createdAt: isoDate,
        modifiedAt: isoDate,
      };
    }
    const facts = await factsOf(path, s);
    return { size: s.size, isDirectory: false, createdAt: isoDate, modifiedAt: isoDate, ...facts };
  };

  return {
    async readBinaryFile(path: string): Promise<Uint8Array<ArrayBuffer>> {
      const rootedPath = assertRootedPath(path);
      const maximumReadBytes = 256 * 1024 * 1024;
      const metadata = await fileManager.stat(rootedPath);
      if (metadata.type === 'dir' || metadata.size > maximumReadBytes) {
        throw Object.assign(new Error(`File '${path}' exceeds the binary read limit or is a directory.`), {
          code: rpcClientErrorCode.resultTooLarge,
        });
      }
      const data = await fileManager.readRawBytes(rootedPath, { sizeLimit: maximumReadBytes });
      if (data.byteLength > maximumReadBytes) {
        throw Object.assign(new Error(`File '${path}' exceeds the binary read limit.`), {
          code: rpcClientErrorCode.resultTooLarge,
        });
      }
      return data;
    },
    async readFile(path: string): Promise<string> {
      const data = await readFileBytes(path);
      /* A stat past the line-count cap carries no kind (no ranged read crosses
       * this client's bridge), so the 512 B head of the bytes read here is what
       * keeps a text read of a binary refused (D4). */
      if (seemsBinary(data.subarray(0, headSniffByteLength))) {
        throw Object.assign(new Error(`File is binary (${data.byteLength} bytes) and cannot be read as text.`), {
          code: rpcClientErrorCode.ioError,
        });
      }
      try {
        // eslint-disable-next-line @typescript-eslint/naming-convention -- `ignoreBOM` is the native TextDecoder option name.
        return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data);
      } catch {
        throw Object.assign(new Error(`File '${path}' is not valid UTF-8 text.`), {
          code: rpcClientErrorCode.invalidTextEncoding,
        });
      }
    },
    async writeFile(path: string, content: string): Promise<void> {
      const data = encodeTextFile(content);
      await mutationQueue.queueFor(path, async () =>
        fileManager.writeFile(path, data, {
          source: 'machine',
        }),
      );
    },
    async writeFileChecked(input) {
      return fileManager.workbenchFiles.writeFileChecked({
        path: absolute(input.path),
        data: input.data,
        preconditions: absolutePreconditions(input.preconditions),
      });
    },
    async deleteFileChecked(input) {
      return fileManager.workbenchFiles.deleteFileChecked({
        path: absolute(input.path),
        preconditions: absolutePreconditions(input.preconditions),
      });
    },
    async writeBinaryFile(path: string, data: Uint8Array<ArrayBuffer>): Promise<void> {
      const ownedData = new Uint8Array(data);
      await mutationQueue.queueFor(path, async () => fileManager.writeFile(path, ownedData, { source: 'machine' }));
    },
    async deleteFile(path: string): Promise<void> {
      await mutationQueue.queueFor(path, async () => fileManager.deleteFile(path, { source: 'machine' }));
    },
    async readdir(path: string, options?: RpcReaddirOptions): Promise<RpcDirectoryEntry[]> {
      const { treeService } = await fileManager.whenServicesReady();
      try {
        /* A row a tree write has yet to land is listed for the person as arriving; it is not on disk, so the agent
           could not read it (I7). */
        const listed = await treeService.listDirectoryExact(path);
        const entries = listed.filter((entry) => entry.arriving !== true);
        return await mapConcurrent(entries, factsConcurrency, async (entry): Promise<RpcDirectoryEntry> => {
          const modifiedAt = entry.mtimeMs > 0 ? new Date(entry.mtimeMs).toISOString() : undefined;
          const common = {
            name: entry.name,
            size: entry.size,
            ...(modifiedAt ? { modifiedAt } : {}),
            ...(entry.provenance === undefined ? {} : { provenance: entry.provenance }),
          };
          if (entry.type === 'dir') {
            return {
              ...common,
              type: 'dir',
              ...(entry.provenance !== undefined && entry.provenance.source !== 'project'
                ? { traverseOnImplicitSearch: false }
                : {}),
            };
          }
          const facts =
            options?.contentFacts === false
              ? fileMetadataFields(entry)
              : await factsOf(path === '' ? entry.name : `${path}/${entry.name}`, entry);
          return { ...common, type: 'file', ...facts };
        });
      } catch (error) {
        if (error instanceof DirectoryListingFailedError) {
          const mappedError = new Error(error.message) as Error & { code?: string };
          if (error.listing.code === DirectoryListingErrorCode.NotFound) {
            mappedError.code = 'ENOENT';
          }
          throw mappedError;
        }
        throw error;
      }
    },
    async exists(path: string): Promise<boolean> {
      const { treeService } = await fileManager.whenServicesReady();
      return treeService.exists(path);
    },
    async appendFile(path: string, content: string): Promise<void> {
      await mutationQueue.queueFor(path, async () => {
        let existing = '';
        try {
          const data = await readFileBytes(path);
          existing = decodeTextFile(data);
        } catch (error) {
          if (!(error instanceof FileNotFoundError) && getErrno(error) !== 'ENOENT') {
            throw error;
          }
        }

        await fileManager.writeFile(path, encodeTextFile(existing + content), {
          source: 'machine',
        });
      });
    },
    async editFile({ targetFile: path, oldString, newString, replaceAll, expectedDigest }) {
      /* One transaction under the path's claim, as in the provider adapter (`provider-file-system.ts`): the read,
       * the plan and the commit are one step to every writer on this queue, and the compare-and-swap inside stays as
       * the fence against writers the queue cannot see. */
      const transaction = async () =>
        applyClientTextMutation({
          targetFile: path,
          expectedDigest,
          fileSystem: {
            stat,
            readFileBytes,
            writeFileIfUnchanged:
              expectedDigest === undefined
                ? writeFileIfUnchanged
                : async (target, expected, replacement) => {
                    const committed = await fileManager.workbenchFiles.writeFileChecked({
                      path: absolute(target),
                      data: replacement,
                      preconditions: [{ path: absolute(target), expected }],
                    });
                    if (committed.status === 'conflict') {
                      throw Object.assign(
                        new Error('Reviewed bytes changed before commit. Read and review the file again.'),
                        { code: rpcClientErrorCode.editConflict },
                      );
                    }
                    return { status: 'committed', committedBytes: new Uint8Array(committed.content) };
                  },
          },
          plan: createExactReplacementPlan({ oldString, newString, replaceAll, expectedDigest }),
        });
      const result = await mutationQueue.queueFor(path, transaction);
      if (!result.ok) {
        throw Object.assign(new Error(result.message), { code: result.errorCode });
      }
      return {
        occurrences: result.occurrences,
        ...(result.staleRecovered ? { staleRecovered: true } : {}),
        diffStats: result.diffStats,
        digest: result.digest,
      };
    },
    stat,
  };
}

/**
 * Claims the compilation-unit actor for `targetFile`, creating or resuming it
 * as needed, then awaits a *fresh*
 * render to settle (per `awaitFreshRender` in `apps/ui/app/lib/`).
 *
 * Runtime, export, and image operations route through this helper so they
 * share one bootstrap contract and never observe stale geometry from a prior
 * render generation.
 */
/** Subset of {@link RpcClientErrorCode} emitted by `ensureGeometryUnit` only. */
export type EnsureGeometryUnitErrorCode = Extract<RpcClientErrorCode, 'UNKNOWN' | 'OPERATION_TIMEOUT'>;

export type EnsureGeometryUnitResult =
  | {
      ok: true;
      cadUnit: ActorRefFrom<typeof cadMachine>;
      cadSnapshot: SnapshotFrom<typeof cadMachine>;
      release: () => void;
    }
  | {
      ok: false;
      errorCode: EnsureGeometryUnitErrorCode;
      message: string;
    };

async function ensureGeometryUnit(
  projectRef: ActorRefFrom<typeof projectMachine>,
  targetFile: string,
  options: {
    operationTimeoutForFile: (path: string) => Promise<number | undefined>;
    signal?: AbortSignal;
  },
): Promise<EnsureGeometryUnitResult> {
  const claimId = randomUuid();
  let retained = false;
  try {
    const operationTimeout = await options.operationTimeoutForFile(targetFile);
    options.signal?.throwIfAborted();
    projectRef.send({
      type: 'claimGeometryUnit',
      claimId,
      entryPath: targetFile,
      operationTimeout,
    });
    const cadUnit = projectRef.getSnapshot().context.geometryUnits.get(targetFile);

    if (!cadUnit) {
      return {
        ok: false,
        errorCode: rpcClientErrorCode.unknown,
        message: `Failed to create geometry unit for ${targetFile}`,
      };
    }

    const cadSnapshot = await awaitFreshRender(cadUnit, { signal: options.signal });

    retained = true;
    return {
      ok: true,
      cadUnit,
      cadSnapshot,
      release: () => {
        projectRef.send({ type: 'releaseGeometryUnit', claimId });
      },
    };
  } catch (error) {
    if (error instanceof AwaitFreshOperationTimeoutError) {
      return {
        ok: false,
        errorCode: rpcClientErrorCode.operationTimeout,
        message: `Render for ${targetFile} did not settle in time. Inspect recent model changes, kernel diagnostics, and parameter values; fix the render blocker or increase render timeout for legitimately long operations.`,
      };
    }
    return {
      ok: false,
      errorCode: rpcClientErrorCode.unknown,
      message: error instanceof Error ? error.message : 'Unknown error',
    };
  } finally {
    if (!retained) {
      projectRef.send({ type: 'releaseGeometryUnit', claimId });
    }
  }
}

function geometryFailureMessage(issues: readonly KernelIssue[]): string {
  return issues.map((issue) => issue.message).join('; ');
}

type DefaultViewVerdict = Pick<
  Extract<EvaluateModelRpcResult, { success: true }>,
  'status' | 'kernelIssues' | 'sourceRevision' | 'tessellation'
>;

/** The default view's verdict from the settled viewer projection. */
function viewerVerdict(cadSnapshot: SnapshotFrom<typeof cadMachine>, targetFile: string): DefaultViewVerdict {
  const { evaluation, lastProjection } = cadSnapshot.context;
  const sourceRevision =
    (lastProjection?.evaluationId === evaluation?.id ? lastProjection?.sourceRevision : undefined) ??
    evaluation?.sourceRevision;
  const ready =
    evaluation?.success === true &&
    (!evaluation.views.some((view) => isDefaultViewCandidate(view)) ||
      cadSnapshot.context.latestRenderingOutcome === 'success');
  const kernelIssues = cadSnapshot.context.kernelIssues.get(targetFile) ?? [];
  return {
    status: evaluateModelStatus({ rendered: ready, issues: kernelIssues }),
    kernelIssues,
    ...(sourceRevision ? { sourceRevision } : {}),
  };
}

/** The default view's verdict from the rendering made with the caller's options. */
function optionedVerdict(cadSnapshot: SnapshotFrom<typeof cadMachine>, optioned: Rendering): DefaultViewVerdict {
  const { evaluation } = cadSnapshot.context;
  const sourceRevision = optioned.sourceRevision ?? evaluation?.sourceRevision;
  const tessellation = optioned.success ? optioned.artifact.tessellation : undefined;
  const kernelIssues = [...(evaluation?.issues ?? []), ...optioned.issues];
  return {
    status: evaluateModelStatus({ rendered: evaluation?.success === true && optioned.success, issues: kernelIssues }),
    kernelIssues,
    ...(sourceRevision ? { sourceRevision } : {}),
    ...(tessellation === undefined ? {} : { tessellation }),
  };
}

/**
 * Whether the runtime may render a view when a request names none: any view except a GPU-presented kind other than a
 * field, so a BRep table is never the default (D24), whatever order its kernel lists it in. It mirrors the runtime's own
 * default (`kernel-runtime-worker.ts`, `defaultViewId`), so the verdict and the published offer order name the view the
 * runtime renders.
 */
const isDefaultViewCandidate = (view: Pick<ViewOffer, 'mimeType'>): boolean =>
  !isGpuPresentedArtifact(view) || view.mimeType === 'model/vnd.tau.field+json';

/** The offered view ids with the runtime's default first, as `evaluate_model` publishes them ("default first"). */
const defaultFirstViewIds = (views: ReadonlyArray<Pick<ViewOffer, 'id' | 'mimeType'>>): string[] => {
  const defaultView = views.find((view) => isDefaultViewCandidate(view));
  return defaultView === undefined
    ? views.map(({ id }) => id)
    : [defaultView.id, ...views.filter((view) => view !== defaultView).map(({ id }) => id)];
};

type DefaultViewRendering =
  | Readonly<{ success: true; rendering: Rendering }>
  | Readonly<{ success: false; errorCode: RpcClientErrorCode; message: string }>;

/**
 * Render the settled unit's default view once more with the caller's options, as the agent host does,
 * without changing what the viewer shows. Options the view refuses are the caller's input error.
 */
async function renderDefaultViewWith(
  cadSnapshot: SnapshotFrom<typeof cadMachine>,
  input: Readonly<{ targetFile: string; options: NonNullable<EvaluateModelRpcInput['options']> }>,
  signal: AbortSignal | undefined,
): Promise<DefaultViewRendering | undefined> {
  const { document, evaluation } = cadSnapshot.context;
  if (!evaluation?.success) {
    return undefined;
  }
  const defaultView = evaluation.views.find((view) => isDefaultViewCandidate(view));
  if (defaultView === undefined) {
    return {
      success: false,
      errorCode: rpcClientErrorCode.validationError,
      message: 'options apply to the default view, and this model offers no view. Omit options for this file.',
    };
  }
  if (!document) {
    return {
      success: false,
      errorCode: rpcClientErrorCode.unknown,
      message: `Runtime client not connected for ${input.targetFile}`,
    };
  }
  const view = document.view(defaultView.id, { options: input.options });
  try {
    const projected = await view.rendering({ signal });
    if (projected.superseded) {
      return {
        success: false,
        errorCode: rpcClientErrorCode.unknown,
        message: `Default view rendering for ${input.targetFile} was superseded`,
      };
    }
    const refused = projected.rendering.success
      ? []
      : projected.rendering.issues.filter((issue) => issue.code === 'VIEW_OPTIONS_INVALID');
    if (refused.length > 0) {
      return {
        success: false,
        errorCode: rpcClientErrorCode.validationError,
        message: geometryFailureMessage(refused),
      };
    }
    return { success: true, rendering: projected.rendering };
  } catch (error) {
    signal?.throwIfAborted();
    return {
      success: false,
      errorCode: rpcClientErrorCode.unknown,
      message: error instanceof Error ? error.message : 'Default view rendering failed',
    };
  } finally {
    view.close();
  }
}

function createBrowserRuntimeClient(
  projectRef: ActorRefFrom<typeof projectMachine>,
  operationTimeoutForFile: (path: string) => Promise<number | undefined>,
): RpcRuntimeClient {
  return {
    async evaluateModel({ targetFile, includeCapabilities, options }, context): Promise<EvaluateModelRpcResult> {
      const resolved = await ensureGeometryUnit(projectRef, targetFile, {
        operationTimeoutForFile,
        signal: context?.signal,
      });
      if (!resolved.ok) {
        return { success: false, errorCode: resolved.errorCode, message: resolved.message };
      }
      try {
        const { cadSnapshot } = resolved;
        context?.signal?.throwIfAborted();
        const { evaluation, kernelClient, activeKernelId } = cadSnapshot.context;
        const viewed =
          options === undefined
            ? undefined
            : await renderDefaultViewWith(cadSnapshot, { targetFile, options }, context?.signal);
        if (viewed?.success === false) {
          return viewed;
        }
        const verdict =
          viewed === undefined
            ? viewerVerdict(cadSnapshot, targetFile)
            : optionedVerdict(cadSnapshot, viewed.rendering);
        const offered = evaluation?.success
          ? {
              views: defaultFirstViewIds(evaluation.views),
              instances: Object.fromEntries(
                evaluation.views
                  .filter(({ instances }) => instances !== undefined)
                  .map(({ id, instances }) => [id, [...(instances ?? [])]]),
              ),
              exports: Object.fromEntries(evaluation.exports.map(({ id, extension }) => [id, extension])),
            }
          : {};
        const metadata = (options: ViewOffer['options']) => ({
          schema: Object.fromEntries(Object.entries(options?.schema ?? { type: 'object', properties: {} })),
          defaults: z.record(z.string(), z.json()).parse(options?.defaults ?? {}),
        });
        const capabilities =
          includeCapabilities && evaluation?.success
            ? {
                capabilities: {
                  views: Object.fromEntries(evaluation.views.map(({ id, options }) => [id, metadata(options)])),
                  exports: Object.fromEntries(evaluation.exports.map(({ id, options }) => [id, metadata(options)])),
                  targets: [
                    ...new Set([
                      ...evaluation.exports.map(({ id }) => id),
                      ...evaluation.exports.map(({ extension }) => extension),
                      ...(kernelClient?.capabilities?.routes
                        .filter((route) => route.kernelId === activeKernelId)
                        .map(({ targetFormat }) => targetFormat) ?? []),
                    ]),
                  ],
                },
              }
            : {};
        return {
          success: true,
          ...verdict,
          ...offered,
          ...capabilities,
        };
      } finally {
        resolved.release();
      }
    },
  };
}

function createBrowserGeoSpecClient(createGeoSpecClient: (() => RpcGeoSpecClient) | undefined): RpcGeoSpecClient {
  return {
    async runTests(args): Promise<RunGeoSpecTestsRpcResult> {
      try {
        if (!createGeoSpecClient) {
          throw new Error('GeoSpec browser worker runner is not configured.');
        }
        return await createGeoSpecClient().runTests(args);
      } catch (error) {
        return {
          success: false,
          errorCode: rpcClientErrorCode.unknown,
          message: error instanceof Error ? error.message : 'GeoSpec tests failed to run.',
        };
      }
    },
  };
}

function createBrowserGraphicsClient(
  projectRef: ActorRefFrom<typeof projectMachine>,
  operationTimeoutForFile: (path: string) => Promise<number | undefined>,
): RpcGraphicsClient {
  return {
    async exportModel({ targetFile, to, options }, context): Promise<RpcGraphicsExportModelResult> {
      const resolved = await ensureGeometryUnit(projectRef, targetFile, {
        operationTimeoutForFile,
        signal: context?.signal,
      });
      if (!resolved.ok) {
        return { success: false, errorCode: resolved.errorCode, message: resolved.message };
      }

      try {
        const { cadSnapshot } = resolved;
        const { document, evaluation } = cadSnapshot.context;
        if (!document) {
          return {
            success: false,
            errorCode: rpcClientErrorCode.unknown,
            message: `Runtime client not connected for ${targetFile}`,
          };
        }

        if (!evaluation?.success) {
          const failedIssues = evaluation?.issues ?? selectCadFailureIssues(cadSnapshot) ?? [];
          return {
            success: false,
            errorCode: rpcClientErrorCode.unknown,
            message: geometryFailureMessage(failedIssues) || `Model evaluation failed for ${targetFile}`,
          };
        }
        try {
          context?.signal?.throwIfAborted();
          const exportResult = await document.export(to, { options, signal: context?.signal });
          if (!exportResult.success) {
            const message = exportResult.issues.map((issue) => issue.message).join('; ') || 'Geometry export failed';
            return { success: false, errorCode: rpcClientErrorCode.unknown, message };
          }

          return {
            success: true,
            exportId: exportResult.exportId,
            files: [...exportResult.files],
            issues: [...exportResult.issues],
            ...(exportResult.sourceRevision === undefined ? {} : { sourceRevision: exportResult.sourceRevision }),
          };
        } catch (error) {
          return {
            success: false,
            errorCode: rpcClientErrorCode.unknown,
            message: error instanceof Error ? error.message : 'Geometry export failed',
          };
        }
      } finally {
        resolved.release();
      }
    },
  };
}

function createBrowserImageClient(
  projectRef: ActorRefFrom<typeof projectMachine>,
  imageService: Pick<HeadlessImageService, 'export'>,
  operationTimeoutForFile: (path: string) => Promise<number | undefined>,
): RpcImageClient {
  const findGraphicsRef = (targetFile: string): ActorRefFrom<typeof graphicsMachine> | undefined => {
    const unitId = createSourceModelInteractionUnitId(targetFile);
    for (const graphicsRef of projectRef.getSnapshot().context.viewGraphics.values()) {
      if (graphicsRef.getSnapshot().context.modelInteractionUnitId === unitId) {
        return graphicsRef;
      }
    }
    return undefined;
  };

  return {
    async captureImages(input: CaptureImagesClientInput, context): Promise<CaptureImagesRpcResult> {
      if (input.workbenchView !== undefined) {
        return {
          success: false,
          errorCode: rpcClientErrorCode.validationError,
          message: `This host captures the open viewer, which cannot draw saved view ${input.workbenchView.id}; omit workbenchView and pass targetFile.`,
        };
      }
      const resolved = await ensureGeometryUnit(projectRef, input.targetFile, {
        operationTimeoutForFile,
        signal: context?.signal,
      });
      if (!resolved.ok) {
        return { success: false, errorCode: resolved.errorCode, message: resolved.message };
      }
      try {
        if (!resolved.cadSnapshot.context.entryPath) {
          return {
            success: false,
            errorCode: rpcClientErrorCode.unknown,
            message: `Settled geometry unit for ${input.targetFile} has no entry path`,
          };
        }

        const includeEdges = input.includeEdges ?? true;
        try {
          const { files, omittedSectionCutIds, cardPictures } = await captureCadImages({
            cadRef: resolved.cadUnit,
            graphicsRef: findGraphicsRef(input.targetFile),
            imageService,
            recipe: { purpose: 'agent', angles: input.angles, includeEdges },
          });
          const planar =
            resolved.cadSnapshot.context.rendering?.success === true &&
            asKnownArtifact(resolved.cadSnapshot.context.rendering.artifact)?.mimeType === 'image/svg+xml';
          const views = planar ? (['drawing'] as const) : input.angles;
          const dataUrls = captureFilesToDataUrls(files);
          const cardDataUrls = cardPictures?.length === files.length ? captureFilesToDataUrls(cardPictures) : undefined;
          const images = views.map((view, index) => ({
            view,
            dataUrl: dataUrls[index]!,
            ...(cardDataUrls?.[index] === undefined ? {} : { cardPicture: { dataUrl: cardDataUrls[index] } }),
          }));
          // One line each, so the agent never describes a cut the images do not show or expects six drawings.
          const notes = [
            ...(planar && !isDefaultCaptureAngles(input.angles) ? [planarMultiAngleNotice('drawing')] : []),
            ...(omittedSectionCutIds.length > 0 ? [omittedSectionCutsNotice] : []),
          ];
          return {
            success: true,
            images,
            ...(notes.length > 0 ? { message: notes.join(' ') } : {}),
          };
        } catch (error) {
          return {
            success: false,
            errorCode: rpcClientErrorCode.ioError,
            message: error instanceof Error ? error.message : 'Image capture failed',
          };
        }
      } finally {
        resolved.release();
      }
    },
  };
}

/**
 * Creates RPC handlers with the given browser dependencies.
 * Adapts browser-specific deps to abstract RpcDependencies, then delegates
 * to createRpcDispatcher from @taucad/chat/rpc.
 */
export function createRpcHandlers(deps: RpcHandlerDependencies): RpcHandlers {
  const { chatId, routeKey, fileManager, projectRef, headlessImageService, createGeoSpecClient } = deps;
  const ledgerChat = { routeKey, chatId };
  const operationTimeoutForFile = async (path: string): Promise<number | undefined> => {
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      bytes = await fileManager.readRawBytes(workbenchPaths.entries);
    } catch (error) {
      if (error instanceof FileNotFoundError || getErrno(error) === 'ENOENT') {
        return undefined;
      }
      throw error;
    }
    const read = workbenchRecords.entries.read(bytes);
    // Refuse rather than render with an assumed default timeout the person never chose.
    if (read.status !== 'current') {
      const record = `\`${workbenchPaths.entries}\``;
      const stopped = 'so rendering stopped rather than assume a default render timeout.';
      throw new Error(
        read.code === 'NEWER_RECORD'
          ? `${record} was written by a newer Tau, ${stopped} Update Tau to use it; do not rewrite it to work around this.`
          : `${record} is not valid, ${stopped} The person can review it from the project's Settings not applied action; do not rewrite it to work around this. ${read.message}`,
      );
    }
    return read.record.entries[path]?.renderTimeout;
  };
  /* A file still downloading is never read as its pointer or written over. */
  const fileSystem = guardLargeObjectFiles(createBrowserRpcFileSystem(fileManager));
  const skillResolver = createLazySkillResolver({
    async readFile(path) {
      return fileManager.readRawBytes(path);
    },
    async listDirectory(path) {
      const { treeService } = await fileManager.whenServicesReady();
      return treeService.listDirectory(path);
    },
  });

  const kernelDeps = {
    kernelClient:
      deps.kernelClient ??
      (projectRef
        ? createBrowserRuntimeClient(projectRef, operationTimeoutForFile)
        : {
            evaluateModel: async () => ({
              success: false,
              errorCode: rpcClientErrorCode.unknown,
              message: 'No project runtime is available',
            }),
          }),
    geospec: deps.geoSpecClient ?? createBrowserGeoSpecClient(createGeoSpecClient),
    graphics:
      deps.graphicsClient ??
      (projectRef ? createBrowserGraphicsClient(projectRef, operationTimeoutForFile) : undefined),
    images:
      deps.imageClient ??
      (projectRef && headlessImageService
        ? createBrowserImageClient(projectRef, headlessImageService, operationTimeoutForFile)
        : undefined),
  };
  const rpcDeps: RpcDependencies = {
    fileSystem,
    skillResolver,
    ...(deps.largeObjects === undefined ? kernelDeps : guardLargeObjectKernel(kernelDeps, deps.largeObjects)),
    ...(deps.acquisition === undefined ? {} : { acquisition: deps.acquisition }),
  };

  const dispatcher = createRpcDispatcher(rpcDeps);

  return {
    async executeRpcCall<C extends RpcCallInput>(rpcCall: C): Promise<RpcResult<C['rpcName']>> {
      const call = { rpcName: rpcCall.rpcName, args: rpcCall.args };
      const shouldLedger = mutatingRpcNames.has(rpcCall.rpcName);

      try {
        // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- the wire union `RpcCallInput` does not keep `rpcName`↔`args` paired in a fresh object for tsgo; handlers still correlate at runtime
        const result = await dispatcher.dispatch<C['rpcName']>(call as RpcCall<C['rpcName']>);
        if (shouldLedger) {
          recordRpcOutcome(ledgerChat, rpcCall.toolCallId, { kind: 'success', output: result });
        }

        return result;
      } catch (execError) {
        if (shouldLedger) {
          const message = execError instanceof Error ? execError.message : String(execError);
          recordRpcOutcome(ledgerChat, rpcCall.toolCallId, {
            kind: 'error',
            errorCode: extractRpcClientErrorCode(execError),
            message,
          });
        }

        throw execError;
      }
    },
  };
}
