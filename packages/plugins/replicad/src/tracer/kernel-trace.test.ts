// @vitest-environment node
/* oxlint-disable eslint/no-await-in-loop -- builds run in order: each one's history is the next one's input. */
/**
 * The kernel's on-demand trace of a delivered build (W31, Q10): run once against the operations that answered the build,
 * whatever was built since; refused when they are gone or the source is another; and the project's opt-out.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { ModuleVm } from '#tracer/trace.test-utils.js';
import type { OperationTier } from '#live-tier/operation-tier.js';
import type { KernelServices } from '@taucad/runtime/kernel';
import { replicadOptionsSchema } from '#replicad.schemas.js';
import { recordBuildTrace } from '#tracer/kernel-trace.js';
import { buildWithTier, createProjectVm, freshTier, initReplicad, library } from '#tracer/trace.test-utils.js';

vi.setConfig({ testTimeout: 120_000 });

beforeAll(async () => {
  await initReplicad();
}, 120_000);

const model = `
import { makeCylinder } from 'replicad';
export const defaultParams = { radius: 4, height: 10 };
export default function main(p = defaultParams) {
  return makeCylinder(p.radius, p.height).translate(0, 0, p.height);
}
`;

/** The kernel services a trace uses, over a test VM. */
const servicesOf = (vm: ModuleVm): Pick<KernelServices, 'bundler' | 'execute' | 'tracer'> => {
  const span = { end: () => undefined };
  return {
    bundler: {
      bundle: async (entryPath, options) => {
        const result = await vm.bundle(entryPath, undefined, { transform: options?.transform });
        return { ...result, issues: [] };
      },
      resolveDependencies: async () => ({ resolved: [], unresolved: [] }),
      registerModule: () => undefined,
    },
    execute: (async (code: string) => vm.execute(code)) as KernelServices['execute'],
    tracer: { startSpan: () => span } as unknown as KernelServices['tracer'],
  };
};

describe('recordBuildTrace', () => {
  it('is on by default and can be switched off per project', () => {
    expect(replicadOptionsSchema.parse({}).parameterTracing).toBe(true);
    expect(replicadOptionsSchema.parse({ parameterTracing: false }).parameterTracing).toBe(false);
  });

  /** A delivered build of `main.ts` and its trace, held as the kernel holds it. */
  const recorded = async (vm: ModuleVm, tier: OperationTier, parameters?: Record<string, unknown>) => {
    const build = await buildWithTier(vm, tier, { entry: 'project/main.ts', parameters });
    const stream = tier.lastStream()!;
    tier.hold(stream);
    const bundle = await vm.bundle('project/main.ts');
    const trace = recordBuildTrace({
      library,
      firstArg: library,
      entryPath: 'project/main.ts',
      parameters: build.parameters,
      code: bundle.success ? bundle.code : '',
      tier,
      stream,
      enabled: true,
    });
    return { trace, stream };
  };

  it('traces once on request, also after later builds of other values', async () => {
    const vm = await createProjectVm({ 'project/main.ts': model });
    const tier = freshTier();
    const { trace } = await recorded(vm, tier);
    for (const radius of [5, 6, 7, 8, 9]) {
      await buildWithTier(vm, tier, { entry: 'project/main.ts', parameters: { radius, height: 10 } });
    }
    const services = servicesOf(vm);
    const first = await trace(services);
    expect(first.outcome).toBe('answered');
    expect(first.slots.map(({ pointer, level, base }) => [pointer, level, base])).toEqual([
      ['/radius', 'first-order', 4],
      ['/height', 'first-order', 10],
    ]);
    expect(await trace(services)).toBe(first);
    tier.dispose();
  });

  it('refuses a build whose answers went, also when a later build made them again', async () => {
    const vm = await createProjectVm({ 'project/main.ts': model });
    const tier = freshTier();
    const { trace, stream } = await recorded(vm, tier);
    tier.drop(stream);
    for (const radius of [5, 6, 7, 8]) {
      await buildWithTier(vm, tier, { entry: 'project/main.ts', parameters: { radius, height: 10 } });
    }
    await buildWithTier(vm, tier, { entry: 'project/main.ts' });
    expect(tier.lastStream()!.keys).toEqual(stream.keys);
    expect(await trace(servicesOf(vm))).toMatchObject({
      outcome: 'parity-unavailable',
      detail: 'the operations of this build are no longer kept',
    });
    tier.dispose();
  });

  it('refuses while the source is not the one the build ran, and answers once it is again', async () => {
    const vm = await createProjectVm({ 'project/main.ts': model });
    // The same operations with the same values, by another rule: the stream alone would not tell.
    const edited = await createProjectVm({
      'project/main.ts': model.replace('makeCylinder(p.radius,', 'makeCylinder(p.radius * 2 - 4,'),
    });
    const tier = freshTier();
    const { trace } = await recorded(vm, tier);
    expect(await trace(servicesOf(edited))).toMatchObject({
      outcome: 'parity-unavailable',
      detail: 'the source changed since this build',
    });
    const again = await trace(servicesOf(vm));
    expect(again.outcome).toBe('answered');
    tier.dispose();
  });

  it('reports every numeric parameter opted out when the project switched tracing off', async () => {
    const trace = recordBuildTrace({
      library,
      firstArg: library,
      entryPath: 'project/main.ts',
      parameters: { radius: 4, height: 10, label: 'x' },
      code: '',
      tier: undefined,
      stream: undefined,
      enabled: false,
    });
    const result = await trace(servicesOf(await createProjectVm({ 'project/main.ts': model })));
    expect(result.slots.map(({ level, reason }) => `${level} ${reason}`)).toEqual([
      'structural opted-out',
      'structural opted-out',
    ]);
    expect(result.structural).toEqual([{ pointer: '/label', reason: 'text' }]);
  });
});
