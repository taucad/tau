import { expectTypeOf, test } from 'vitest';
import type { ExpandPluginKernels } from '@taucad/runtime/plugin';
import { resolveRuntimePluginDefinition } from '@taucad/runtime/plugin';
import type { fieldKernel } from '#index.js';
import { plugin, openrscad, openrscadKernel } from '#index.js';

test('openrscad.plugin types', async () => {
  const selected = plugin();

  expectTypeOf<ExpandPluginKernels<readonly [typeof selected]>>().toEqualTypeOf<
    readonly [ReturnType<typeof openrscadKernel>, ReturnType<typeof fieldKernel>]
  >();

  expectTypeOf(openrscad).toEqualTypeOf(plugin);

  const registration = openrscadKernel();
  const definition = await resolveRuntimePluginDefinition('kernel', registration);
  expectTypeOf(registration.id).toEqualTypeOf<'openrscad'>();
  expectTypeOf<keyof typeof registration.views>().toEqualTypeOf<'model'>();
  expectTypeOf<keyof typeof registration.exports>().toEqualTypeOf<'glb' | '3mf'>();
  expectTypeOf<Parameters<NonNullable<typeof definition.render>>[0]['view']>().toEqualTypeOf<'model'>();
  expectTypeOf<Parameters<NonNullable<typeof definition.export>>[0]['exportId']>().toEqualTypeOf<'glb' | '3mf'>();
});
