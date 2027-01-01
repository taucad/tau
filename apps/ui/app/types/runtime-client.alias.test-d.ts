import type { RuntimeClient, RuntimeClientOptionsWithTransport } from '@taucad/runtime/client';
import type { CollectKernelIds } from '@taucad/runtime';
import type { RuntimeKernels } from '@taucad/runtime/worker';
import type { CatalogKernelIdOf, KernelEntry, KernelId } from '@taucad/types/constants';
import { describe, expectTypeOf, it } from 'vitest';

import type { runtime } from '#runtime/ui-runtime.definition.js';
import type { AppRuntimeClient, KernelOptionsFactory, PageKernelOptionsFactory } from '#types/runtime-client.alias.js';

type BrowserKernelId = CollectKernelIds<RuntimeKernels<typeof runtime>>;
type HostKernelId = Extract<KernelEntry, { readonly requiresRuntimeKernelId: string }>['id'];

describe('kernel ids', () => {
  it('should install a plugin for every catalog kernel the browser offers', () => {
    expectTypeOf<string>().not.toExtend<BrowserKernelId>();
    expectTypeOf<Exclude<KernelId, HostKernelId>>().toExtend<CatalogKernelIdOf<BrowserKernelId>>();
  });

  it('should infer the described kernel id from the installed plugins', () => {
    type BrowserClient = RuntimeClient<typeof runtime>;
    expectTypeOf<Awaited<ReturnType<BrowserClient['describe']>>['kernelId']>().toEqualTypeOf<
      BrowserKernelId | undefined
    >();
  });
});

describe('runtime client aliases', () => {
  it('should keep selected-host clients wider than the browser runtime', () => {
    expectTypeOf<AppRuntimeClient>().toEqualTypeOf<RuntimeClient>();
    expectTypeOf<AppRuntimeClient>().not.toEqualTypeOf<RuntimeClient<typeof runtime>>();
  });

  it('should keep unknown-host options separate from exact browser authoring', () => {
    expectTypeOf<ReturnType<PageKernelOptionsFactory>>().toEqualTypeOf<RuntimeClientOptionsWithTransport>();
    expectTypeOf<ReturnType<PageKernelOptionsFactory>>().not.toExtend<ReturnType<KernelOptionsFactory>>();
  });
});
