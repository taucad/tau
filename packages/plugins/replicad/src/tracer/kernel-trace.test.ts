// @vitest-environment node
/**
 * The kernel's on-demand trace of a delivered build (W31, Q10): run once against the build's own tier stream, refused
 * once a later build replaced it, and the project's opt-out.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { ModuleVm } from '#tracer/trace.test-utils.js';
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

  it("traces once on request, and refuses after a later build replaced the build's stream", async () => {
    const vm = await createProjectVm({ 'project/main.ts': model });
    const tier = freshTier();
    let token = {};
    const build = await buildWithTier(vm, tier, { entry: 'project/main.ts' });
    const mine = token;
    const trace = recordBuildTrace({
      library,
      firstArg: library,
      entryPath: 'project/main.ts',
      parameters: build.parameters,
      tier,
      enabled: true,
      current: () => token === mine,
    });
    const services = servicesOf(vm);
    const first = await trace(services);
    expect(first.outcome).toBe('answered');
    expect(first.slots.map(({ pointer, level }) => [pointer, level])).toEqual([
      ['/radius', 'first-order'],
      ['/height', 'first-order'],
    ]);
    expect(await trace(services)).toBe(first);

    const later = recordBuildTrace({
      library,
      firstArg: library,
      entryPath: 'project/main.ts',
      parameters: build.parameters,
      tier,
      enabled: true,
      current: () => token === mine,
    });
    token = {};
    await buildWithTier(vm, tier, {
      entry: 'project/main.ts',
      parameters: { radius: 5, height: 10 },
    });
    expect(await later(services)).toMatchObject({
      outcome: 'parity-unavailable',
    });
  });

  it('reports every numeric parameter opted out when the project switched tracing off', async () => {
    const trace = recordBuildTrace({
      library,
      firstArg: library,
      entryPath: 'project/main.ts',
      parameters: { radius: 4, height: 10, label: 'x' },
      tier: undefined,
      enabled: false,
      current: () => true,
    });
    const result = await trace(servicesOf(await createProjectVm({ 'project/main.ts': model })));
    expect(result.slots.map(({ level, reason }) => `${level} ${reason}`)).toEqual([
      'structural opted-out',
      'structural opted-out',
    ]);
    expect(result.structural).toEqual([{ pointer: '/label', reason: 'text' }]);
  });
});
