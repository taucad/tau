import { defineReplicadDialect } from '@taucad/replicad/dialect';
import { isRecordObject, registerKernelModule } from '@taucad/runtime/kernel';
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
 * `solidcraft` kernel capability: SolidCraft Code TSX models, lowered to OpenCascade through Replicad (beta).
 * @public
 */
export const solidcraftKernel = defineReplicadDialect({
  id: 'solidcraft',
  name: 'SolidcraftKernel',
  // 0.1.0: first beta lowering.
  version: '0.1.0',
  extensions: ['tsx'],
  detectImport: solidcraftDetectPattern,
  builtinModuleNames: ['solidcraft', 'solidcraft/jsx-runtime', 'solidcraft/jsx-dev-runtime'],
  registerModules(services) {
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
  parameters(module) {
    return describeParams(schemaOf(module));
  },
  toReplicadModule(module) {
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
});
