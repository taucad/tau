import { NativeProcessSession, NativeWorkerReportedError } from '@taucad/native-process-core';
import type { NativeProtocolResponse } from '@taucad/native-process-core';
import type { RuntimeLogger } from '@taucad/runtime/kernel';
import type { z } from 'zod';

import {
  omegaIssueSchema,
  omegaProtocolVersion,
  omegaReadySchema,
  omegaResponseSchema,
  omegaShutdownSchema,
} from '#omega.protocol.js';
import type { OmegaIssue, OmegaReady } from '#omega.protocol.js';
import { OmegaWorkerError } from '#omega-worker-error.js';

/**
 * Host-owned paths and bounds of one Omega worker session. The runtime root (the prepared closure's root) is the only
 * host path the sandbox lets the worker read besides its workspace mirror.
 * @public
 */
export type OmegaSessionOptions = {
  readonly executablePath: string;
  readonly executableSha256: string;
  readonly runtimePath: string;
  readonly workspacePath: string;
  readonly artifactPath: string;
  /** Milliseconds. Zero waits for completion or cancellation. */
  readonly requestTimeout: number;
  readonly maxArtifactBytes: number;
  readonly logger: RuntimeLogger;
};

/** One schema-validated worker operation. @public */
export type OmegaRequest<Result> = {
  readonly method: string;
  readonly params: Record<string, unknown>;
  readonly schema: z.ZodType<Result>;
  readonly signal: AbortSignal;
  /**
   * Stop cooperatively instead of ending the worker. Only the evaluator methods (`bounds`, `mesh`) observe it:
   * Omega's assembler takes no context, so `describe` and `compile` are stopped by ending the process.
   */
  readonly cooperative?: boolean;
};

/**
 * Largest response line: `compile` carries the module inline. The largest measured module is 1.4 MB (the sandworm
 * with analytic gradients); JSON escaping adds a few percent.
 */
const maxProtocolLineBytes = 8 * 1024 * 1024;

/** One serialized, warm `tau-omega-worker` session. @public */
export class OmegaSession {
  private readonly session: NativeProcessSession<OmegaIssue>;
  private readyFrame: OmegaReady | undefined;

  public constructor(options: OmegaSessionOptions) {
    const parseResponse = (value: unknown): NativeProtocolResponse<OmegaIssue> => {
      const response = omegaResponseSchema.parse(value);
      if ((response.result === undefined) === (response.error === undefined)) {
        throw new Error('Expected exactly one of result or error.');
      }
      return response.error
        ? { requestId: response.requestId, issues: response.error.issues }
        : { requestId: response.requestId, result: response.result };
    };
    this.session = new NativeProcessSession<OmegaIssue>({
      executablePath: options.executablePath,
      executableSha256: options.executableSha256,
      arguments: [
        '--workspace',
        options.workspacePath,
        '--artifacts',
        options.artifactPath,
        '--parent-pid',
        String(process.pid),
      ],
      runtimePath: options.runtimePath,
      workspacePath: options.workspacePath,
      artifactPath: options.artifactPath,
      resources: [],
      protocolVersion: omegaProtocolVersion,
      parseReady: (value) => {
        this.readyFrame = omegaReadySchema.parse(value);
      },
      parseResponse,
      requestTimeout: options.requestTimeout,
      maxArtifactBytes: options.maxArtifactBytes,
      maxProtocolLineBytes,
      logger: options.logger,
      sessionName: 'Omega GSL',
      executableName: 'Omega GSL worker',
      shutdown: { method: 'shutdown', parseResult: (value) => omegaShutdownSchema.parse(value) },
    });
  }

  /** The live worker's handshake: its shape and methods. `undefined` until the first request started a worker. */
  public get ready(): OmegaReady | undefined {
    return this.readyFrame;
  }

  /**
   * Submit one schema-validated operation through the serialized worker lane.
   * @returns The validated result; rejects with {@link OmegaWorkerError} when the worker reports issues.
   */
  public async request<Result>({ schema, cooperative, ...request }: OmegaRequest<Result>): Promise<Result> {
    try {
      return await this.session.request({
        ...request,
        parseResult: (value) => schema.parse(value),
        ...(cooperative === true ? { cancelMethod: 'cancel' } : {}),
      });
    } catch (error) {
      if (error instanceof NativeWorkerReportedError) {
        throw new OmegaWorkerError(omegaIssueSchema.array().parse(error.issues));
      }
      throw error;
    }
  }

  /**
   * Read and consume a confined worker artifact.
   * @returns The artifact bytes.
   */
  public async readArtifact(result: {
    readonly artifactPath: string;
    readonly byteLength: number;
  }): Promise<Uint8Array<ArrayBuffer>> {
    return this.session.readArtifact(result);
  }

  /**
   * One resident sample of the worker's process tree, for observation only.
   * @returns The summed resident bytes, or `undefined` with no live worker or without a reader.
   */
  public async sampleResident(): Promise<number | undefined> {
    return this.session.sampleResident();
  }

  /** Stop the worker and release its process resources. */
  public async cleanup(): Promise<void> {
    await this.session.cleanup();
  }
}
