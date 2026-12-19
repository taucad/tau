/**
 * Replicad dialects: kernels whose authoring language lowers to Replicad shapes.
 *
 * A dialect owns its file extensions, its builtin authoring modules and how one of its executed modules becomes a
 * Replicad module (`defaultParams` and a `main` that returns shapes). Everything after that, the OpenCascade realm,
 * build reuse, tessellation, materials, views, exports and handle snapshots, is the Replicad kernel's own, run
 * unchanged. A dialect is a runtime kernel of its own: it is selected by its extensions and `detectImport`, and its
 * builds are keyed by its own id and version.
 */

import {
  convertRawIssuesToKernelIssues,
  createKernelError,
  createKernelParameterDeclaration,
  createKernelSuccess,
  defineKernel,
  toVmEntryPath,
} from '@taucad/runtime/kernel';
import type { KernelServices } from '@taucad/runtime/kernel';
import { resolveRuntimePluginDefinition } from '@taucad/runtime/plugin';
import type { KernelIssue } from '@taucad/runtime/types';
import { replicadBuiltinPackages, replicadExports, replicadViews } from '#replicad.contract.js';
import { replicadOptionsSchema } from '#replicad.schemas.js';

/** A dialect's parameters: native defaults and the JSON Schema that describes them. @public */
export type ReplicadDialectParameters = Readonly<{
  defaults: Readonly<Record<string, unknown>>;
  schema: Readonly<Record<string, unknown>>;
}>;

/** How a dialect's language reaches Replicad. @public */
export type ReplicadDialect<Id extends string, Extensions extends readonly string[]> = Readonly<{
  /** Runtime kernel id; it keys the dialect's builds. */
  id: Id;
  /** Kernel display name. */
  name: string;
  /** Dialect version; change it whenever the lowering changes the geometry of an unchanged source. */
  version: string;
  extensions: Extensions;
  /** Source imports that claim a file for this dialect when another kernel shares its extension. */
  detectImport?: RegExp;
  /** The authoring modules {@link ReplicadDialect.registerModules} registers. */
  builtinModuleNames: readonly string[];
  /** Register the dialect's authoring modules for one kernel instance. */
  registerModules(services: KernelServices): void;
  /** The executed module's parameters, read when Tau describes the model. */
  parameters(module: unknown): ReplicadDialectParameters;
  /**
   * The executed module as Replicad runs it: `defaultParams`, and a `default` export that Replicad calls as
   * `main(replicad, parameters)` and that returns Replicad shapes or a `Model`.
   */
  toReplicadModule(module: unknown): Record<string, unknown>;
}>;

/*
 * The Replicad kernel loads on first use, never statically: a host that splits kernels into packs keeps Replicad's
 * OpenCascade build in Replicad's own pack instead of sharing it as core with every dialect.
 */
const loadReplicad = async () => {
  const { replicadKernel } = await import('#replicad.kernel.js');
  return resolveRuntimePluginDefinition('kernel', replicadKernel());
};
type ReplicadDefinition = Awaited<ReturnType<typeof loadReplicad>>;
type ReplicadContext = Awaited<ReturnType<ReplicadDefinition['initialize']>>;

type DialectContext = Readonly<{ replicad: ReplicadDefinition; context: ReplicadContext }>;

/**
 * The context a dialect kernel hands the runtime: an opaque session key. Replicad's own context stays in a module
 * map, so a dialect's declared type names none of Replicad's internals.
 * @public
 */
export type ReplicadDialectSession = Readonly<{ dialectSession: DialectSessionKey }>;

/** The identity of one dialect session. @public */
export type DialectSessionKey = Readonly<Record<string, never>>;

const sessions = new WeakMap<DialectSessionKey, DialectContext>();

const sessionOf = ({ dialectSession }: ReplicadDialectSession): DialectContext => {
  const session = sessions.get(dialectSession);
  if (session === undefined) {
    throw new Error('The Replicad dialect session was disposed.');
  }
  return session;
};

/** Services whose `execute` hands Replicad the dialect's module in place of the user's. */
const withDialectModule = (services: KernelServices, toModule: (module: unknown) => Record<string, unknown>) =>
  new Proxy(services, {
    get(target, key) {
      if (key === 'execute') {
        const execute: KernelServices['execute'] = async (code, options) => {
          const result = await target.execute(code, options);
          return result.success ? { ...result, value: toModule(result.value) } : result;
        };
        return execute;
      }
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });

/** A hook every Replicad kernel defines; its absence is a broken Replicad build. */
const hook = <Hook>(value: Hook | undefined, name: string): Hook => {
  if (value === undefined) {
    throw new Error(`The Replicad kernel has no ${name} hook.`);
  }
  return value;
};

const thrownIssue = (error: unknown, entryPath: string): KernelIssue[] =>
  convertRawIssuesToKernelIssues(
    [{ message: error instanceof Error ? error.message : String(error), severity: 'error', code: 'RUNTIME' }],
    entryPath,
  );

/** The kernel factory a dialect defines. @public */
export type ReplicadDialectKernel<Id extends string, Extensions extends readonly string[]> = ReturnType<
  typeof defineDialectKernel<Id, Extensions>
>;

/**
 * Define a kernel whose language lowers to Replicad.
 * @param dialect - The dialect's identity, authoring modules and module adapter.
 * @returns A kernel factory with Replicad's options, views and exports.
 * @public
 */
export function defineReplicadDialect<const Id extends string, const Extensions extends readonly string[]>(
  dialect: ReplicadDialect<Id, Extensions>,
): ReplicadDialectKernel<Id, Extensions> {
  return defineDialectKernel(dialect);
}

function defineDialectKernel<Id extends string, Extensions extends readonly string[]>(
  dialect: ReplicadDialect<Id, Extensions>,
) {
  return defineKernel({
    id: dialect.id,
    extensions: dialect.extensions,
    ...(dialect.detectImport ? { detectImport: dialect.detectImport } : {}),
    builtinModuleNames: ['replicad', '@taucad/replicad/annotations', ...dialect.builtinModuleNames],
    builtinPackages: replicadBuiltinPackages,
    sourceIdentity: 'bundle',
    name: dialect.name,
    version: dialect.version,
    optionsSchema: replicadOptionsSchema,
    views: replicadViews,
    cancellation: 'cooperative',
    exports: replicadExports,

    async initialize(options, services): Promise<ReplicadDialectSession> {
      const replicad = await loadReplicad();
      const context = await replicad.initialize(options, services);
      try {
        dialect.registerModules(services);
      } catch (error) {
        await replicad.onDispose?.(context);
        throw error;
      }
      const dialectSession: DialectSessionKey = {};
      sessions.set(dialectSession, { replicad, context });
      return { dialectSession };
    },

    async resolve(input, services, session) {
      const { replicad, context } = sessionOf(session);
      return replicad.resolve(input, services, context);
    },

    async describe({ entryPath }, services) {
      const relativeFilePath = toVmEntryPath(entryPath);
      try {
        const bundle = await services.bundler.bundle(entryPath);
        if (!bundle.success) {
          return createKernelError(convertRawIssuesToKernelIssues(bundle.issues, relativeFilePath));
        }
        const executed = await services.execute(bundle.code);
        if (!executed.success) {
          return createKernelError(convertRawIssuesToKernelIssues(executed.issues, relativeFilePath));
        }
        const { defaults, schema } = dialect.parameters(executed.value);
        return createKernelSuccess({
          parameters: createKernelParameterDeclaration(defaults, schema, {
            id: `urn:taucad:${dialect.id}:parameters`,
            name: `${dialect.name}Parameters`,
          }),
        });
      } catch (error) {
        return createKernelError(thrownIssue(error, relativeFilePath));
      }
    },

    async evaluate(input, services, session) {
      const { replicad, context } = sessionOf(session);
      return replicad.evaluate(input, withDialectModule(services, dialect.toReplicadModule), context);
    },

    async render(input, services, session) {
      const { replicad, context } = sessionOf(session);
      return hook(replicad.render, 'render')(input, services, context);
    },

    async export(input, services, session) {
      const { replicad, context } = sessionOf(session);
      return hook(replicad.export, 'export')(input, services, context);
    },

    serializeHandle(input, services, session) {
      const { replicad, context } = sessionOf(session);
      return hook(replicad.serializeHandle, 'serializeHandle')(input, services, context);
    },

    deserializeHandle(input, services, session) {
      const { replicad, context } = sessionOf(session);
      return hook(replicad.deserializeHandle, 'deserializeHandle')(input, services, context);
    },

    releaseHandle(input, services, session) {
      const { replicad, context } = sessionOf(session);
      replicad.releaseHandle?.(input, services, context);
    },

    heapBytes: (session) => {
      const { replicad, context } = sessionOf(session);
      return replicad.heapBytes?.(context);
    },

    observedHeapBytes: (session) => {
      const { replicad, context } = sessionOf(session);
      return replicad.observedHeapBytes?.(context);
    },

    async onDispose(session) {
      const { replicad, context } = sessionOf(session);
      sessions.delete(session.dialectSession);
      await replicad.onDispose?.(context);
    },
  });
}

/*
 * The handle types a dialect kernel's declared type names, re-exported so a dialect package's declarations can name
 * them through this entry point (TS2742 otherwise).
 */
// oxlint-disable-next-line no-barrel-files/no-barrel-files -- public `./dialect` entry names its handle types
export type { ResolvedReplicadInterface } from '#export/interface-export.js';
// oxlint-disable-next-line no-barrel-files/no-barrel-files -- public `./dialect` entry names its handle types
export type { NativeHandleEntry } from '#interface-resolution.js';
