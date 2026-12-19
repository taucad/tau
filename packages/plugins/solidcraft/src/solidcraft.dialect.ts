import { isRecordObject, registerKernelModule } from '@taucad/runtime/kernel';
import type { KernelServices } from '@taucad/runtime/kernel';
import { render } from '#authoring/element.js';
import { solidcraftClassicJsx, solidcraftJsxRuntime, solidcraftModule } from '#authoring/module.js';
import { describeParams } from '#authoring/params.js';
import { lowerModel } from '#solidcraft.lower.js';

/** Version of the SolidCraft Code authoring surface Tau implements. */
const authoringVersion = '0.1.0';

/** Files that import SolidCraft Code claim `.tsx` ahead of other TSX kernels. */
export const solidcraftDetectPattern = /from\s+["']solidcraft(?:\/[\w-]+)?["']|@jsxImportSource\s+solidcraft\b/u;

const schemaOf = (module: unknown): unknown => (isRecordObject(module) ? module['params'] : undefined);

/**
 * SolidCraft Code as a Replicad dialect: its identity, authoring modules and how a model's module becomes a Replicad
 * module. `@taucad/replicad` defines the `solidcraft` kernel from it, so the kernel lives in Replicad's own pack.
 * @public
 */
export const solidcraftDialect = {
  id: 'solidcraft',
  name: 'SolidcraftKernel',
  // 0.1.0: first beta lowering.
  version: '0.1.0',
  extensions: ['tsx'] as const,
  detectImport: solidcraftDetectPattern,
  builtinModuleNames: ['solidcraft', 'solidcraft/jsx-runtime', 'solidcraft/jsx-dev-runtime'],
  registerModules(services: KernelServices): void {
    registerKernelModule(services, { name: 'solidcraft', exports: solidcraftModule, version: authoringVersion });
    registerKernelModule(services, {
      name: 'solidcraft/jsx-runtime',
      exports: solidcraftJsxRuntime,
      version: authoringVersion,
    });
    registerKernelModule(services, {
      name: 'solidcraft/jsx-dev-runtime',
      exports: solidcraftJsxRuntime,
      version: authoringVersion,
    });
    // The classic JSX transform, used when a file names no JSX import source, calls `React.createElement`.
    registerKernelModule(services, {
      name: 'react',
      exports: solidcraftClassicJsx,
      version: authoringVersion,
      globalName: 'React',
    });
  },
  parameters(module: unknown): ReturnType<typeof describeParams> {
    return describeParams(schemaOf(module));
  },
  toReplicadModule(module: unknown): Record<string, unknown> {
    const exports = isRecordObject(module) ? module : {};
    const component = exports['default'];
    const { defaults } = describeParams(schemaOf(module));
    return {
      ...exports,
      defaultParams: defaults,
      // Two parameters: Replicad passes its library first.
      default: function main(replicad: Parameters<typeof lowerModel>[0], parameters: Record<string, unknown>) {
        if (typeof component !== 'function') {
          throw new TypeError('A SolidCraft Code model exports its part as a default function component.');
        }
        const tree: unknown = Reflect.apply(component, undefined, [{ ...defaults, ...parameters }]);
        return lowerModel(replicad, render(tree, component.name || undefined));
      },
    };
  },
} as const;
