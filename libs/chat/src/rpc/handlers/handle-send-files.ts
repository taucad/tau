import type { ToolCallId } from '@taucad/project-core/chat-history-id';
import { lookupMimeType } from '@taucad/types/constants/mime-types';
import type { SendFilesRpcInput, SendFilesRpcResult } from '#schemas/rpc.schema.js';
import { rpcClientErrorCode } from '#schemas/rpc.schema.js';
import type { SentCapture, SentProjectFile } from '#schemas/tools/send-files.tool.schema.js';
import { isCaptureReference } from '#schemas/tools/send-files.tool.schema.js';
import type {
  RpcDependencies,
  RpcFileStat,
  RpcFileSystem,
  RpcGraphicsClient,
  RpcInvocationContext,
  RpcRenderOutcome,
} from '#rpc/rpc-dependencies.js';
import { getErrorCode } from '#rpc/rpc-error.js';
import { modelRenderPath, slugifyTargetFile } from '#rpc/handlers/write-artifact.js';

/** The largest file the card's download reads, in bytes: the bound `readBinaryFile` already enforces. @public */
export const sendFilesDownloadLimit = 256 * 1024 * 1024;

/** The largest project image a view may show, in bytes: the chat's image cap. @public */
export const sendFilesViewImageLimit = 4 * 1024 * 1024;

/**
 * One wall-clock budget for every render `send_files` makes on send in one call: the same budget as an export's
 * render. A model the budget does not reach, or a render that finishes late, has no render. Milliseconds.
 *
 * A cold image runtime takes about 2.3 s to start, more than this budget, so the hosts start it with a warm-up render
 * as an export or `send_files` starts (`RpcGraphicsClient.warmModelRender`). Measured on a 4-core lavapipe daemon on
 * 2026-12-10, a cold export's render then took 24 to 25 ms in 3 of 3 runs, so the budget stays at 2 s.
 * @public
 */
export const modelRenderBudget = 2000;

/**
 * The size gate before a render on send, in bytes, per import family. An import is synchronous native work an abort
 * cannot interrupt, so a file past its family's gate is never opened.
 * @public
 */
export const modelRenderSizeGate = { brep: 1024 * 1024, mesh: 16 * 1024 * 1024 } as const;

/** The import family of each model extension a render on send opens; anything else is not rendered on send. */
const importFamilies: ReadonlyMap<string, keyof typeof modelRenderSizeGate> = new Map([
  ['step', 'brep'],
  ['stp', 'brep'],
  ['iges', 'brep'],
  ['igs', 'brep'],
  ['brep', 'brep'],
  ['stl', 'mesh'],
  ['3mf', 'mesh'],
  ['obj', 'mesh'],
  ['glb', 'mesh'],
  ['gltf', 'mesh'],
  ['ply', 'mesh'],
  ['off', 'mesh'],
  ['fbx', 'mesh'],
  ['dae', 'mesh'],
]);

const viewImageExtensions: ReadonlySet<string> = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif']);

const artifactsDirectory = '.tau/artifacts/';

const extensionOf = (path: string): string => {
  const name = baseName(path);
  const dot = name.lastIndexOf('.');
  return dot <= 0 ? '' : name.slice(dot + 1).toLowerCase();
};

const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/**
 * A caption as a file-name stem: lower case, letters and digits joined by `-`, as the card names its archive.
 *
 * @param text - The caption.
 * @returns The stem, or `capture` when nothing is left.
 */
const slugCaption = (text: string): string => {
  const slug = text
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, '-')
    .replaceAll(/^-+|-+$/gu, '')
    .slice(0, 80)
    .replace(/-+$/u, '');
  return slug === '' ? 'capture' : slug;
};

type Checked = { readonly path: string; readonly stat: RpcFileStat };

/**
 * An export's render: one stat beside an artifact, under its name. Never a read.
 *
 * @param path - A delivered model's path.
 * @param fileSystem - The filesystem the call checks through.
 * @returns The render's reference, or undefined.
 */
const renderBeside = async (path: string, fileSystem: RpcFileSystem): Promise<{ path: string } | undefined> => {
  if (!path.startsWith(artifactsDirectory)) {
    return undefined;
  }
  const candidate = modelRenderPath(path);
  const stat = await fileSystem.stat(candidate).catch(() => undefined);
  return stat === undefined || stat.isDirectory ? undefined : { path: candidate };
};

/** What a render on send needs: the models with no render, the call's id and signal, and its ports. */
type RenderOnSendRequest = Readonly<{
  models: readonly Checked[];
  toolCallId: ToolCallId;
  fileSystem: RpcFileSystem;
  graphics: RpcGraphicsClient | undefined;
  signal: AbortSignal | undefined;
}>;

/**
 * Render on send: each model with no render, in file order, under one budget for the call. A file past its family's
 * size gate is never opened; a render that finishes late is dropped, not written. Renders are written in the call's
 * own directory, never beside the delivered file.
 *
 * @param request - The models, the call's id and signal, the filesystem and the graphics client's render port.
 * @returns Each rendered model's render, by path.
 */
const renderOnSend = async (request: RenderOnSendRequest): Promise<ReadonlyMap<string, { path: string }>> => {
  const { models, toolCallId, fileSystem, graphics, signal } = request;
  const renders = new Map<string, { path: string }>();
  const renderModelFile = graphics?.renderModelFile?.bind(graphics);
  if (renderModelFile === undefined || models.length === 0) {
    return renders;
  }
  const record = (outcome: RpcRenderOutcome): void => {
    graphics?.recordRenderOutcome?.({ tool: 'send_files', outcome });
  };
  const budget = AbortSignal.any([...(signal === undefined ? [] : [signal]), AbortSignal.timeout(modelRenderBudget)]);
  /* Read at each step: the budget fires while a render is awaited. */
  const spent = (): boolean => budget.aborted;
  const directory = `${artifactsDirectory}${slugifyTargetFile(toolCallId)}__send`;
  for (const [index, { path, stat }] of models.entries()) {
    const family = importFamilies.get(extensionOf(path));
    if (spent()) {
      record('timeout');
    } else if (family !== undefined && stat.size > modelRenderSizeGate[family]) {
      record('too-large');
    } else if (family !== undefined) {
      // oxlint-disable-next-line no-await-in-loop -- Renders run in file order inside one budget.
      const { render, outcome } = await renderModelFile({ path }, budget).catch(
        (): { render?: undefined; outcome: RpcRenderOutcome } => ({ outcome: spent() ? 'timeout' : 'encode' }),
      );
      record(spent() ? 'timeout' : outcome);
      if (render !== undefined && !spent()) {
        const target = `${directory}/${String(index + 1)}-${baseName(path)}.render.webp`;
        // oxlint-disable-next-line no-await-in-loop -- One small write per render.
        const written = await fileSystem.writeBinaryFile(target, render.bytes).then(
          () => true,
          () => false,
        );
        if (written) {
          renders.set(path, { path: target });
        }
      }
    }
  }
  return renders;
};

/** Where each failing path of a call belongs: the one error answers the first non-empty group, naming every path. */
type Failures = {
  readonly refused: string[];
  readonly missing: string[];
  readonly problems: string[];
  readonly unreadable: string[];
};

/**
 * Stat one project path, filing a refusal by its kind.
 *
 * @param path - A delivered or viewed project path.
 * @param fileSystem - The filesystem the call checks through.
 * @param failures - Where a failure is filed.
 * @returns The stat, or undefined when it failed.
 */
const statOf = async (
  path: string,
  fileSystem: RpcFileSystem,
  failures: Failures,
): Promise<RpcFileStat | undefined> => {
  try {
    return await fileSystem.stat(path);
  } catch (error) {
    switch (getErrorCode(error)) {
      case rpcClientErrorCode.permissionDenied: {
        failures.refused.push(path);
        break;
      }
      case rpcClientErrorCode.fileNotFound: {
        failures.missing.push(path);
        break;
      }
      case rpcClientErrorCode.validationError: {
        failures.problems.push(`${path} is not a path inside the project.`);
        break;
      }
      default: {
        failures.unreadable.push(path);
      }
    }
    return undefined;
  }
};

/**
 * Check the whole set: duplicates, view sources, and every project path's existence, kind and size. Captures are
 * checked by form alone: no chat identity reaches a tool call. Reads no byte.
 *
 * @param input - The call's files and views.
 * @param fileSystem - The filesystem the call checks through.
 * @returns The delivered project files with their stats, or the one error naming every failing path.
 */
const checkDelivery = async (
  input: Pick<SendFilesRpcInput, 'files' | 'views'>,
  fileSystem: RpcFileSystem,
): Promise<{ readonly found: readonly Checked[] } | Extract<SendFilesRpcResult, { success: false }>> => {
  const views = input.views ?? [];
  /* One picture, one place on the card: a path is a file or a view, once. */
  const listed = [...input.files.map((file) => file.path), ...views.map((view) => view.path)];
  const twice = [...new Set(listed.filter((path, index) => listed.indexOf(path) !== index))];
  /* A view's part must hold a file, or the card would show views over no row. */
  const fileSources = new Set(input.files.flatMap((file) => (file.source === undefined ? [] : [file.source])));
  const orphans = views.filter((view) => view.source !== undefined && !fileSources.has(view.source));
  /* Every file downloads under its own name, so two files of one name are two things the person cannot tell apart
   * (chat file send naming blueprint, N4). A capture is saved under the caption and its place, never its path. */
  const byName = new Map<string, string[]>();
  for (const path of new Set(input.files.map((file) => file.path))) {
    if (!isCaptureReference(path)) {
      const name = path.slice(path.lastIndexOf('/') + 1);
      byName.set(name.toLowerCase(), [...(byName.get(name.toLowerCase()) ?? []), path]);
    }
  }
  const clashes = [...byName.values()].filter((paths) => paths.length > 1);
  const failures: Failures = {
    refused: [],
    missing: [],
    unreadable: [],
    problems: [
      ...twice.map((path) => `${path} is listed twice.`),
      ...clashes.map(
        (paths) =>
          `${paths.join(' and ')} would ${paths.length === 2 ? 'both' : 'all'} download as ${paths[0]!.slice(paths[0]!.lastIndexOf('/') + 1)}. Give each file its own name: export it again with \`name\`, then send the new paths.`,
      ),
      ...orphans.map(
        (view) => `No file has the source of view "${view.label}". Give that part's files the same source.`,
      ),
    ],
  };
  const projectPaths = (paths: readonly string[]): string[] => [
    ...new Set(paths.filter((path) => !isCaptureReference(path))),
  ];
  const [fileStats, viewStats] = await Promise.all([
    Promise.all(
      projectPaths(input.files.map((file) => file.path)).map(async (path) => ({
        path,
        stat: await statOf(path, fileSystem, failures),
      })),
    ),
    Promise.all(
      projectPaths(views.map((view) => view.path)).map(async (path) => ({
        path,
        stat: await statOf(path, fileSystem, failures),
      })),
    ),
  ]);
  for (const { path, stat } of fileStats) {
    if (stat?.isDirectory === true) {
      failures.problems.push(`${path} is a folder. Name its files or send an archive.`);
    } else if (stat !== undefined && stat.size > sendFilesDownloadLimit) {
      failures.problems.push(`${path} is larger than 256 MiB and cannot be downloaded.`);
    }
  }
  for (const { path, stat } of viewStats) {
    if (
      stat !== undefined &&
      (stat.isDirectory || !viewImageExtensions.has(extensionOf(path)) || stat.size > sendFilesViewImageLimit)
    ) {
      failures.problems.push(`${path} is not an image a view can show. A view is a capture or a project image.`);
    }
  }
  const failed = [
    [rpcClientErrorCode.permissionDenied, failures.refused, `Not readable: ${failures.refused.join(', ')}`],
    [rpcClientErrorCode.fileNotFound, failures.missing, `Not found: ${failures.missing.join(', ')}`],
    [rpcClientErrorCode.validationError, failures.problems, failures.problems.join(' ')],
    [rpcClientErrorCode.ioError, failures.unreadable, `Could not check: ${failures.unreadable.join(', ')}`],
  ] as const;
  const first = failed.find(([, paths]) => paths.length > 0);
  if (first !== undefined) {
    return { success: false, errorCode: first[0], message: first[2] };
  }
  return { found: fileStats.flatMap(({ path, stat }) => (stat === undefined ? [] : [{ path, stat }])) };
};

/**
 * Hand files to the person: check every delivered path and every view, find or make each model's render, and answer
 * once with a receipt. It reads no byte of a delivered file and changes no file it delivers; its one write is a render
 * for a delivered model that has none, in a directory of its own call under `.tau/artifacts/`.
 *
 * @param input - The tool input and the call's trusted id.
 * @param dependencies - The filesystem the call checks and writes through, and the graphics client for a render on
 *   send; without its render port no render is made on send.
 * @param context - The call's abort signal.
 * @returns The receipt, or one error naming every failing path.
 * @public
 */
export async function handleSendFiles(
  input: SendFilesRpcInput,
  dependencies: Pick<RpcDependencies, 'graphics' | 'fileSystem'>,
  context?: RpcInvocationContext,
): Promise<SendFilesRpcResult> {
  context?.signal?.throwIfAborted();
  const { fileSystem, graphics } = dependencies;
  /* A model may need a render on send: start the renderer while the paths are checked, not inside the budget. */
  if (input.files.some(({ path }) => importFamilies.has(extensionOf(path)))) {
    graphics?.warmModelRender?.();
  }
  const checked = await checkDelivery(input, fileSystem);
  context?.signal?.throwIfAborted();
  if (!('found' in checked)) {
    return checked;
  }
  const { found } = checked;

  /* Every check passed. An export's render is found by one stat; a model with none is rendered on send. */
  const models = found.filter(({ path }) => importFamilies.has(extensionOf(path)));
  const besides = await Promise.all(
    models.map(async ({ path }) => ({ path, render: await renderBeside(path, fileSystem) })),
  );
  const existing = new Map(
    besides.flatMap(({ path, render }) => (render === undefined ? [] : [[path, render] as const])),
  );
  const made = await renderOnSend({
    models: models.filter(({ path }) => !existing.has(path)),
    toolCallId: input.toolCallId,
    fileSystem,
    graphics,
    signal: context?.signal,
  });
  context?.signal?.throwIfAborted();

  let captures = 0;
  const caption = slugCaption(input.caption);
  const files = input.files.map(({ path }): SentProjectFile | SentCapture => {
    if (isCaptureReference(path)) {
      /* Named from the caption and its place among the call's captures, never by its hash. */
      captures += 1;
      const webp = extensionOf(path) === 'webp';
      return {
        path,
        name: `${caption}-${String(captures)}.${webp ? 'webp' : 'png'}`,
        mimeType: webp ? 'image/webp' : 'image/png',
      };
    }
    const stat = found.find((entry) => entry.path === path)?.stat;
    const render = existing.get(path) ?? made.get(path);
    return {
      path,
      name: baseName(path),
      mimeType: lookupMimeType(extensionOf(path)),
      byteLength: stat?.size ?? 0,
      ...(render === undefined ? {} : { render }),
    };
  });
  return { success: true, files };
}
