import { createWorkspaceMirror } from '@taucad/native-process-core';
import { withNativeDeployment } from '@taucad/native-process-core/adopter';
import { bindNativeKernel } from '@taucad/native-process-core/store';
import {
  createKernelError,
  createKernelParameterDeclaration,
  createKernelSuccess,
  defineKernel,
  nonemptyExportFiles,
} from '@taucad/runtime/kernel';
import type { KernelIssue, KernelServices } from '@taucad/runtime/kernel';

import { adaptOmega, fieldMimeType, OmegaAdapterRefusal, omegaParameters } from '#omega-adapter.js';
import type { OmegaAdaptation, OmegaParameter } from '#omega-adapter.js';
import { omegaBoundsSchema, omegaCompilationSchema, omegaDescriptionSchema, omegaMeshSchema } from '#omega.protocol.js';
import type { OmegaBounds, OmegaIssue } from '#omega.protocol.js';
import { omegaEvaluateOptionsSchema, omegaGlbExportSchema, omegaOptionsSchema } from '#omega.schemas.js';
import { OmegaSession } from '#omega-session.js';
import { OmegaWorkerError } from '#omega-worker-error.js';
import { omegaNative } from '#native.js';

/**
 * What one evaluation keeps: the field artifact as text, and what a later mesh export needs to ask the worker for the
 * same model. Plain data, so a snapshot is the handle itself.
 * @public
 */
export type OmegaHandle = {
  /** `JSON.stringify(FieldProgram)`: the `field` view's content, byte for byte. */
  readonly envelope: string;
  readonly entryPath: string;
  /** Slider values by authored name, clamped to their ranges. */
  readonly values: Readonly<Record<string, number>>;
  /** Whether the worker that built this handle can mesh (the full shape). */
  readonly meshable: boolean;
};

const producer = { kernel: 'omega', engine: 'omega-core' } as const;

/** Structured issues of a failed Omega operation. @internal */
export class OmegaKernelError extends Error {
  public readonly issues: KernelIssue[];

  public constructor(issues: KernelIssue[]) {
    super(issues.map(({ message }) => message).join('; '));
    this.issues = issues;
    this.name = 'OmegaKernelError';
  }
}

/** One worker issue as a runtime issue: provider-neutral code, the worker's own code in `details`. */
const toKernelIssue = ({ code, type, package: gslPackage, ...issue }: OmegaIssue): KernelIssue => ({
  ...issue,
  code: code === 'OMEGA_CAPABILITY_MISSING' ? 'KERNEL_CAPABILITY_MISSING' : 'RUNTIME',
  type: type === 'syntax' || type === 'validation' ? 'compilation' : type,
  details: { producer, workerCode: code, workerType: type, ...(gslPackage ? { package: gslPackage } : {}) },
});

/**
 * Map any failure of an Omega operation to runtime issues.
 * @param error - What the operation threw.
 * @param fileName - The entry, for an unlocated failure.
 * @returns At least one issue.
 * @internal
 */
export const omegaIssuesFrom = (error: unknown, fileName?: string): KernelIssue[] => {
  if (error instanceof OmegaKernelError) {
    return error.issues;
  }
  if (error instanceof OmegaWorkerError) {
    return error.issues.map((issue) => toKernelIssue(issue));
  }
  if (error instanceof OmegaAdapterRefusal) {
    return [
      {
        message: error.message,
        code: error.requires.length > 0 ? 'REPRESENTATION_UNSUPPORTED' : 'RUNTIME',
        type: 'kernel',
        severity: 'error',
        ...(fileName ? { location: { fileName, startLineNumber: 1, startColumn: 1 } } : {}),
        details: { producer, reason: error.reason, requires: error.requires },
      },
    ];
  }
  return [
    {
      message: error instanceof Error ? error.message : String(error),
      code: 'RUNTIME',
      type: 'runtime',
      severity: 'error',
      ...(fileName ? { location: { fileName, startLineNumber: 1, startColumn: 1 } } : {}),
      details: { producer },
    },
  ];
};

/** The JSON Schema of a document's parameters: one bounded number per `@range` slider. */
const parameterSchema = (parameters: readonly OmegaParameter[]): Record<string, unknown> => ({
  type: 'object',
  properties: Object.fromEntries(
    parameters.map((parameter) => [
      parameter.name,
      {
        type: 'number',
        default: parameter.default,
        minimum: parameter.minimum,
        maximum: parameter.maximum,
        // No `multipleOf`: Omega's `decimals` is how many digits its slider shows, inferred from how the author
        // spelled the literals. `@range(2, 12) r = 8` accepts 8.5, and a divisibility rule would reject it.
      },
    ]),
  ),
  additionalProperties: false,
});

const noteIssues = (adaptation: OmegaAdaptation, fileName: string): KernelIssue[] =>
  adaptation.notes.map(({ reason, message }) => ({
    message,
    code: 'RUNTIME',
    type: 'kernel',
    severity: 'info',
    location: { fileName, startLineNumber: 1, startColumn: 1 },
    details: { producer, reason },
  }));

type OmegaContext = {
  readonly session: OmegaSession;
  readonly sync: (services: KernelServices) => Promise<readonly string[]>;
  readonly revision: () => number;
  readonly cleanup: () => Promise<void>;
  readonly boundsBudget: number;
  readonly stepScale: number;
  /** Boxes the evaluator already found, by source bytes and values: a slider drag back to a value costs nothing. */
  readonly boxes: Map<string, OmegaBounds | undefined>;
};

const maxKeptBoxes = 64;

const omegaKernelDefinition = defineKernel({
  id: 'omega',
  extensions: ['gsl'],
  name: 'OmegaKernel',
  // Kernel id and version are cache identity: bump on any change to the envelope, the adapter or the pinned Omega.
  version: '0.1.0+omega9fb33f4b.protocol1.contract0',
  // Every option is optional: `omega()` binds to the closure `tau prepare omega` sealed.
  optionsSchema: omegaOptionsSchema,
  evaluateOptionsSchema: omegaEvaluateOptionsSchema,
  // The kernel reads the entry itself (through the mirror), so a comment edit must reach it: identity by files.
  sourceIdentity: 'files',
  views: { field: { title: 'Field', mimeType: fieldMimeType } },
  exports: {
    glb: {
      title: 'GLB (Omega mesher)',
      mimeType: 'model/gltf-binary',
      extension: 'glb',
      optionsSchema: omegaGlbExportSchema,
    },
  },
  async initialize(options, services) {
    // Late binding: an explicit closure, else the sealed closure the host's resolver or the dependency store gives. An
    // unprepared kernel throws KERNEL_NOT_PREPARED here, and the runtime retries on the next operation.
    const { options: bound } = await bindNativeKernel({ deployment: omegaNative, kernel: 'omega', options });
    const mirror = await createWorkspaceMirror({
      temporaryPrefix: 'tau-omega-',
      displayName: 'Omega',
      excludedPaths: ['thumbnail.webp'],
    });
    const session = new OmegaSession({
      executablePath: bound.executablePath,
      executableSha256: bound.executableSha256,
      runtimePath: bound.runtimePath,
      workspacePath: mirror.workspacePath,
      artifactPath: mirror.artifactPath,
      requestTimeout: bound.requestTimeout,
      maxArtifactBytes: bound.maxArtifactBytes,
      logger: services.logger,
    });
    const context: OmegaContext = {
      session,
      sync: async (current) => mirror.sync(current.filesystem, current.fileContentCache, current.operationId),
      revision: () => mirror.revision(),
      cleanup: async () => mirror.cleanup(),
      boundsBudget: bound.boundsBudget,
      stepScale: bound.stepScale,
      boxes: new Map(),
    };
    return context;
  },

  async resolve({ entryPath }, services, context) {
    // GSL imports resolve against the workspace inside the worker, so every mirrored file is a dependency: an edit
    // to a helper package invalidates the build without a GSL import scanner in TypeScript.
    try {
      const paths = await context.sync(services);
      return { resolved: paths.includes(entryPath) ? [...paths] : [entryPath, ...paths], unresolved: [] };
    } catch (error) {
      throw new OmegaKernelError(omegaIssuesFrom(error, entryPath));
    }
  },

  async describe({ entryPath }, services, context) {
    try {
      await context.sync(services);
      const description = await context.session.request({
        method: 'describe',
        params: { entryPath, revision: String(context.revision()) },
        schema: omegaDescriptionSchema,
        signal: services.signal,
      });
      const parameters = omegaParameters(description.sliders);
      return createKernelSuccess({
        parameters: createKernelParameterDeclaration(
          Object.fromEntries(parameters.map((parameter) => [parameter.name, parameter.default])),
          parameterSchema(parameters),
          { id: 'urn:taucad:omega:parameters', name: 'OmegaParameters' },
        ),
      });
    } catch (error) {
      return createKernelError(omegaIssuesFrom(error, entryPath));
    }
  },

  async evaluate({ entryPath, parameters, options }, services, context) {
    try {
      await context.sync(services);
      const compiled = await context.session.request({
        method: 'compile',
        params: { entryPath, gradient: options.gradient, revision: String(context.revision()) },
        schema: omegaCompilationSchema,
        signal: services.signal,
      });
      // First pass without a box: it clamps the values and refuses what the contract cannot carry before the
      // evaluator is asked for anything.
      const meshable = context.session.ready?.methods.includes('mesh') === true;
      // A zero budget still asks the full worker for a declared or derived box, which needs no search.
      const canBound = context.session.ready?.methods.includes('bounds') === true;
      const framed = (bounds?: OmegaBounds): OmegaAdaptation =>
        adaptOmega(compiled, {
          values: parameters,
          stepScale: context.stepScale,
          multiBody: options.multiBody,
          ...(bounds ? { bounds } : {}),
        });
      const issues: KernelIssue[] = [];
      let bounds: OmegaBounds | undefined;
      // oxlint-disable-next-line prefer-const -- assigned in the branches below.
      let adaptation: OmegaAdaptation | undefined;
      const valuesOf = (current: OmegaAdaptation): Record<string, number> =>
        Object.fromEntries(
          current.parameters.map(({ name }) => {
            const value = current.envelope.uniforms.values[`omega_p_${name}`];
            return [name, typeof value === 'number' ? value : 0];
          }),
        );
      if (canBound) {
        // The values are only known clamped after an adaptation, and an adaptation without a box needs @scene. Ask
        // the adapter for the clamped values with a placeholder box that is replaced below.
        const probe = framed({ min: [0, 0, 0], max: [0, 0, 0], source: 'declared', ms: 0 });
        const values = valuesOf(probe);
        const key = `${compiled.sourceHash}\0${JSON.stringify(values)}`;
        // A document that declares no box and derives none does so at every slider value: asking again for each
        // value costs one evaluator assembly (109 to 310 ms on the S-10 models) to learn the same thing.
        const unboxed = `${compiled.sourceHash}\0*`;
        if (context.boxes.has(unboxed)) {
          bounds = undefined;
        } else if (context.boxes.has(key)) {
          bounds = context.boxes.get(key);
        } else {
          try {
            bounds = await context.session.request({
              method: 'bounds',
              params: {
                entryPath,
                values,
                ...(context.boundsBudget > 0 ? { budget: context.boundsBudget } : { declaredOnly: true }),
                ...(compiled.scene && compiled.scene.size > 0
                  ? { region: [-1, -1, -1, 1, 1, 1].map((sign) => (sign * compiled.scene!.size) / 2) }
                  : {}),
              },
              schema: omegaBoundsSchema,
              signal: services.signal,
              cooperative: true,
            });
          } catch (error) {
            if (!(error instanceof OmegaWorkerError)) {
              throw error;
            }
            // No box within the budget: fall back to the framing cube and say so.
            issues.push(...error.issues.map((issue): KernelIssue => ({ ...toKernelIssue(issue), severity: 'info' })));
            if (context.boundsBudget === 0 && error.issues.some(({ code }) => code === 'OMEGA_NO_BOUNDS')) {
              context.boxes.set(unboxed, undefined);
            }
          }
          context.boxes.set(key, bounds);
          if (context.boxes.size > maxKeptBoxes) {
            context.boxes.delete(context.boxes.keys().next().value!);
          }
        }
      }
      adaptation = framed(bounds);
      issues.push(
        ...compiled.diagnostics.map((diagnostic) => toKernelIssue(diagnostic)),
        ...noteIssues(adaptation, entryPath),
        ...compiled.gradientNotes.map(
          ({ return: index, reason }): KernelIssue => ({
            message: `Return ${String(index)} has no analytic gradient: ${reason}`,
            code: 'RUNTIME',
            type: 'kernel',
            severity: 'info',
            details: { producer, reason: 'gradient-unavailable' },
          }),
        ),
      );
      const handle: OmegaHandle = {
        envelope: JSON.stringify(adaptation.envelope),
        entryPath,
        values: valuesOf(adaptation),
        meshable,
      };
      return {
        handle,
        views: ['field'],
        exports: meshable ? ['glb'] : [],
        issues,
        nativeHandleBytes: Buffer.byteLength(handle.envelope),
        build: { reused: compiled.timings.cacheHit },
      };
    } catch (error) {
      throw new OmegaKernelError(omegaIssuesFrom(error, entryPath));
    }
  },

  async render({ handle }) {
    // The artifact is text built at evaluate; render never re-evaluates source or talks to the worker.
    return { content: handle.envelope };
  },

  async export(input, services, context) {
    try {
      if (!input.handle.meshable) {
        throw new OmegaKernelError([
          {
            message:
              'This Omega worker is the compile-only shape and cannot mesh. Export needs the full Omega worker, or a Tau mesher over the field.',
            code: 'KERNEL_CAPABILITY_MISSING',
            type: 'kernel',
            severity: 'error',
            details: { producer, reason: 'compile-only-worker' },
          },
        ]);
      }
      // The mirror still holds the bytes the handle was built from only if nothing changed since; sync again so the
      // worker meshes the current workspace, which is what the build key of this export names.
      await context.sync(services);
      const mesh = await context.session.request({
        method: 'mesh',
        params: {
          entryPath: input.handle.entryPath,
          values: input.handle.values,
          subdivision: input.options.subdivision,
          algorithm: input.options.algorithm,
        },
        schema: omegaMeshSchema,
        signal: services.signal,
        cooperative: true,
      });
      const bytes = await context.session.readArtifact(mesh);
      const open = mesh.bodies.filter(({ openEdges, nonManifoldEdges }) => openEdges + nonManifoldEdges > 0);
      return {
        files: nonemptyExportFiles([{ name: 'model.glb', mimeType: 'model/gltf-binary', bytes }]),
        issues: open.map(
          ({ name, openEdges, nonManifoldEdges }): KernelIssue => ({
            message: `Body ${name} is not watertight: ${String(openEdges)} open and ${String(nonManifoldEdges)} non-manifold edges. Raise subdivision.`,
            code: 'GEOMETRY_INVALID',
            type: 'kernel',
            severity: 'warning',
            details: { producer, reason: 'mesh-open' },
          }),
        ),
      };
    } catch (error) {
      throw new OmegaKernelError(omegaIssuesFrom(error, input.handle.entryPath));
    }
  },

  serializeHandle: ({ handle }): OmegaHandle => ({ ...handle, values: { ...handle.values } }),
  deserializeHandle: ({ serialized }): OmegaHandle => {
    // oxlint-disable-next-line tau-lint/no-kernel-type-assertion -- narrowed field by field below before use.
    const candidate = serialized as Partial<OmegaHandle> | undefined;
    if (
      typeof candidate?.envelope !== 'string' ||
      typeof candidate.entryPath !== 'string' ||
      typeof candidate.values !== 'object'
    ) {
      throw new TypeError('Invalid Omega serialized handle: expected an envelope, an entry path and values.');
    }
    return {
      envelope: candidate.envelope,
      entryPath: candidate.entryPath,
      values: { ...candidate.values },
      meshable: candidate.meshable === true,
    };
  },

  // Observation only: the resident set of the worker's process tree.
  observedChildResidentBytes: async (context) => context.session.sampleResident(),

  async onDispose(context) {
    try {
      await context.session.cleanup();
    } finally {
      await context.cleanup();
    }
  },
});

/** `omega` kernel capability; every registration carries `omegaNative`. @public */
export const omegaKernel = withNativeDeployment(omegaKernelDefinition, omegaNative);
