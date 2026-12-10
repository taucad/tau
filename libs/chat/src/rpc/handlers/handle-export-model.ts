import type { ExportModelRpcInput, ExportModelRpcResult } from '#schemas/rpc.schema.js';
import { rpcClientErrorCode } from '#schemas/rpc.schema.js';
import type {
  RpcDependencies,
  RpcFileSystem,
  RpcGraphicsClient,
  RpcInvocationContext,
  RpcRenderOutcome,
} from '#rpc/rpc-dependencies.js';
import { exportFileName, modelRenderPath, writeArtifactSet } from '#rpc/handlers/write-artifact.js';
import type { WrittenArtifactFile } from '#rpc/handlers/write-artifact.js';
import type { ExportFile } from '@taucad/types';

export async function handleExportModel(
  input: ExportModelRpcInput,
  dependencies: Pick<RpcDependencies, 'graphics' | 'fileSystem'>,
  context?: RpcInvocationContext,
): Promise<ExportModelRpcResult> {
  context?.signal?.throwIfAborted();
  const { graphics, fileSystem } = dependencies;
  if (!graphics) {
    return {
      success: false,
      errorCode: rpcClientErrorCode.unknown,
      message: 'No graphics view is currently mounted',
    };
  }

  const result = await graphics.exportModel(
    {
      targetFile: input.targetFile,
      to: input.to,
      ...(input.options === undefined ? {} : { options: input.options }),
      ...(input.content === undefined ? {} : { content: input.content }),
      ...(input.parameters === undefined ? {} : { parameters: input.parameters }),
    },
    context,
  );
  context?.signal?.throwIfAborted();

  if (!result.success) {
    return result;
  }

  const files = await writeArtifactSet(
    {
      toolCallId: input.toolCallId,
      targetFile: input.targetFile,
      format: input.to,
      files: result.files.map((file) => ({
        ...file,
        name: exportFileName(
          input.targetFile,
          result.files.map(({ name }) => name),
          file.name,
        ),
      })),
    },
    fileSystem,
  );
  context?.signal?.throwIfAborted();

  if (!files) {
    return {
      success: false,
      errorCode: rpcClientErrorCode.ioError,
      message: 'Failed to persist export artifact to the project filesystem',
    };
  }

  const rendered = await writeRender(files, result, { graphics, fileSystem });
  context?.signal?.throwIfAborted();

  /* A transcoder can succeed with less than was asked, such as one colour for a multi-colour model; the agent must hear it. */
  const warnings = result.issues?.filter((issue) => issue.severity === 'warning') ?? [];
  return {
    success: true,
    to: input.to,
    exportId: result.exportId,
    files,
    ...rendered,
    ...(result.validation === undefined ? {} : { validation: result.validation }),
    ...(result.sourceRevision === undefined ? {} : { sourceRevision: result.sourceRevision }),
    ...(warnings.length === 0 ? {} : { warnings }),
  };
}

/**
 * Record the client's render outcome and write its render beside the primary file, under its name. Best effort: a
 * producer file that already holds the name, or a failed write, leaves the export without a render and never fails it.
 *
 * @param files - The written export, primary first.
 * @param made - The render the graphics client made, if any, and its outcome.
 * @param ports - The graphics client that records the outcome, and the record filesystem the export was written through.
 * @returns The output's `render`, or nothing.
 */
async function writeRender(
  files: readonly WrittenArtifactFile[],
  made: Readonly<{ render?: ExportFile; renderOutcome?: RpcRenderOutcome }>,
  ports: Readonly<{ graphics: RpcGraphicsClient; fileSystem: RpcFileSystem }>,
): Promise<{ render?: { path: string } }> {
  const { render, renderOutcome } = made;
  const { graphics, fileSystem } = ports;
  if (renderOutcome !== undefined) {
    graphics.recordRenderOutcome?.({ tool: 'export_model', outcome: renderOutcome });
  }
  const [primary] = files;
  if (render === undefined || primary === undefined) {
    return {};
  }
  const path = modelRenderPath(primary.artifactPath);
  if (files.some((file) => file.artifactPath === path)) {
    return {};
  }
  try {
    await fileSystem.writeBinaryFile(path, render.bytes);
    return { render: { path } };
  } catch {
    return {};
  }
}
