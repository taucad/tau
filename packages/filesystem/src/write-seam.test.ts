import { describe, expect, it } from 'vitest';
import { MemoryProvider } from '#backend/memory-provider.js';
import { ProviderRegistry } from '#provider-registry.js';
import { tauPathPolicy } from '#path-registry.js';
import { instrumentWrites, isVersionedPath } from '#testing/instrumented-provider.js';
import { withWriteScope } from '#write-seam.js';

/** A root that is one project. */
const versioned = (path: string): boolean => isVersionedPath(tauPathPolicy, path);

/**
 * The write seam and the instrumented provider that holds every writer to it (STO-25 E1a, sub-lane 1): a write to a
 * versioned path counts as unmarked unless a scope open on its provider names it.
 */
describe('write seam', () => {
  it('should count a write to a versioned path that no scope names', async () => {
    const provider = new MemoryProvider();
    const writes = instrumentWrites(provider, versioned);

    await provider.writeFile('main.ts', 'export {};');

    expect(writes.unmarked()).toEqual(['main.ts']);
  });

  it('should not count a write its open scope names, and close the scope when the write settles', async () => {
    const provider = new MemoryProvider();
    const writes = instrumentWrites(provider, versioned);

    await withWriteScope(provider, { paths: ['main.ts'] }, async () => provider.writeFile('main.ts', 'a'));
    await expect(
      withWriteScope(provider, { paths: ['main.ts'] }, async () => {
        throw new Error('refused');
      }),
    ).rejects.toThrow('refused');
    await provider.writeFile('main.ts', 'b');

    expect(writes.unmarked()).toEqual(['main.ts']);
  });

  it('should cover a subtree by its prefix, and look at a batch once per entry', async () => {
    const provider = new MemoryProvider();
    await provider.writeFile('src/a.ts', 'a');
    await provider.writeFile('src/deep/b.ts', 'b');
    const writes = instrumentWrites(provider, versioned);

    await withWriteScope(provider, { paths: [], prefixes: ['src'] }, async () =>
      provider.applyBatch([{ op: 'delete', path: 'src', kind: 'dir', recursive: true }]),
    );
    await provider.applyBatch([{ op: 'write', path: 'other.ts', data: new TextEncoder().encode('o') }]);

    expect(writes.unmarked()).toEqual(['other.ts']);
  });

  it('should leave unversioned paths alone', async () => {
    const provider = new MemoryProvider();
    const writes = instrumentWrites(provider, versioned);

    await provider.writeFile('.git/HEAD', 'ref: refs/heads/main\n');
    await provider.writeFile('.tau/index/root-id', 'root');
    await provider.writeFile('.tau/staging/owner/file', 'x');
    await provider.writeFile('.tau-staging/canary-1', '');
    await provider.writeFile('.tau/chats/chat.json', '{}');

    expect(writes.unmarked()).toEqual([]);
  });

  it('should count a write the seam scoped for want of a caller scope as unscoped, not unmarked', async () => {
    const provider = new MemoryProvider();
    const writes = instrumentWrites(provider, versioned);

    await withWriteScope(provider, { paths: ['tau.json'], unscoped: true }, async () =>
      provider.writeFile('tau.json', '{}'),
    );

    expect(writes.unmarked()).toEqual([]);
    expect(writes.unscoped()).toEqual(['tau.json']);
  });

  it('should see a scope opened on a registry view at the provider the view wraps', async () => {
    const registry = new ProviderRegistry({ databasePrefix: 'write-seam-view' });
    const view = await registry.getProvider({ backend: 'memory', storageRootKey: 'memory:seam' });
    const writes = instrumentWrites(view, versioned);
    const background = registry.backgroundOperation(view);

    await withWriteScope(background, { paths: ['main.ts'] }, async () => view.writeFile('main.ts', 'a'));

    expect(writes.unmarked()).toEqual([]);
    writes.restore();
    registry.disposeAll();
  });
});
