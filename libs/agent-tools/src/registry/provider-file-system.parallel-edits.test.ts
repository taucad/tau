/**
 * Parallel edits of one file through the host file system authority.
 *
 * Staging trace fb1fc41cb60f552335d8bf45325711da (2026-11-29): five `edit_file` calls on one file in one response, no
 * two overlapping, three answered `EDIT_CONFLICT`. The edit read and planned outside the per-path queue and only the
 * commit was queued, so the host's own sibling calls used up the one stale re-plan. The edit is now one transaction
 * under the path's claim (Tau Brain `research/chat-parallel-tool-calls-blueprint.md`, WP-1, guards G1 to G3).
 */
import { ResourceQueue } from '@taucad/filesystem';
import { MemoryProvider } from '@taucad/filesystem/backend';
import type { ComposedView } from '@taucad/filesystem/composed-view';
import { composeView } from '@taucad/filesystem/composed-view';
import { tauPathPolicy } from '@taucad/filesystem/path-registry';
import { describe, expect, it } from 'vitest';

import { createProviderRpcFileSystem } from '#registry/provider-file-system.js';

type CheckedWrite = NonNullable<ComposedView['writeFileChecked']>;

const decoder = new TextDecoder();

/* Disjoint regions, as in the trace (L85-129, L364-373, L491-504, L549-572, L614-639). */
const regions = ['roof', 'window', 'door', 'walls', 'bay', 'porch'] as const;
const original = regions.map((name) => `// ${name}\nconst ${name} = 1;\n`).join('\n');
const edited = original.replaceAll('= 1;', '= 2;');

const view = (provider: MemoryProvider) =>
  composeView({ filesystem: provider }, { consumer: 'agent', policy: tauPathPolicy });

const setup = async (file = 'main.ts') => {
  const provider = new MemoryProvider();
  await provider.writeFile(file, original);
  const mutations = new ResourceQueue();
  const fileSystem = createProviderRpcFileSystem({ provider: view(provider), mutations });
  return { provider, mutations, fileSystem };
};

const bump = (name: string, targetFile = 'main.ts') => ({
  targetFile,
  oldString: `const ${name} = 1;`,
  newString: `const ${name} = 2;`,
});

describe('edit_file under parallel calls', () => {
  it('commits every non-overlapping edit to one file when all start together', async () => {
    const { provider, fileSystem } = await setup();

    const settled = await Promise.allSettled(regions.map(async (name) => fileSystem.editFile(bump(name))));

    expect(settled.map((outcome) => outcome.status)).toStrictEqual(regions.map(() => 'fulfilled'));
    expect(decoder.decode(await provider.readFile('main.ts'))).toBe(edited);
    /* No edit needed the outside-writer re-plan: each one read the bytes the one before it committed. */
    expect(
      settled.map((outcome) => (outcome.status === 'fulfilled' ? outcome.value.staleRecovered : undefined)),
    ).toStrictEqual(regions.map(() => undefined));
  });

  it('commits every edit when two runs share one authority queue', async () => {
    const { provider, mutations, fileSystem: first } = await setup();
    const second = createProviderRpcFileSystem({ provider: view(provider), mutations });

    const settled = await Promise.allSettled(
      regions.map(async (name, index) => (index % 2 === 0 ? first : second).editFile(bump(name))),
    );

    expect(settled.map((outcome) => outcome.status)).toStrictEqual(regions.map(() => 'fulfilled'));
    expect(decoder.decode(await provider.readFile('main.ts'))).toBe(edited);
  });

  it('applies a dependent pair in the order the edits were started', async () => {
    const { provider, fileSystem } = await setup();

    const settled = await Promise.allSettled([
      fileSystem.editFile({
        targetFile: 'main.ts',
        oldString: 'const roof = 1;',
        newString: 'const roof = 1; // pitch',
      }),
      fileSystem.editFile({ targetFile: 'main.ts', oldString: '1; // pitch', newString: '35; // pitch' }),
    ]);

    expect(settled.map((outcome) => outcome.status)).toStrictEqual(['fulfilled', 'fulfilled']);
    expect(decoder.decode(await provider.readFile('main.ts'))).toContain('const roof = 35; // pitch');
  });

  it('still refuses an edit whose old string a parallel sibling removed', async () => {
    const { provider, fileSystem } = await setup();

    const settled = await Promise.allSettled([
      fileSystem.editFile({ targetFile: 'main.ts', oldString: 'const roof = 1;', newString: 'const roof = 2;' }),
      fileSystem.editFile({ targetFile: 'main.ts', oldString: 'const roof = 1;', newString: 'const roof = 3;' }),
    ]);

    expect(settled.map((outcome) => outcome.status)).toStrictEqual(['fulfilled', 'rejected']);
    expect(decoder.decode(await provider.readFile('main.ts'))).toContain('const roof = 2;');
  });

  it('holds one claim for two spellings of a path that differ only by case', async () => {
    const { mutations, fileSystem } = await setup('Main.ts');
    const order: string[] = [];
    const held = Promise.withResolvers<void>();
    /* A writer holding the folded key, as a call on `main.ts` would on a case-insensitive checkout. */
    const holder = mutations.queueFor('main.ts', async () => {
      order.push('holder');
      await held.promise;
    });
    const edit = (async () => {
      await fileSystem.editFile(bump('roof', 'Main.ts'));
      order.push('edit');
    })();
    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });
    order.push('released');
    held.resolve();
    await Promise.all([holder, edit]);

    expect(order).toStrictEqual(['holder', 'released', 'edit']);
  });

  it('names a writer outside the queue when the file changes twice under one edit', async () => {
    /* A person typing in the editor: every commit attempt finds bytes this host's queue did not write. */
    class TypedOver extends MemoryProvider {
      public async writeFileChecked(input: Parameters<CheckedWrite>[0]): ReturnType<CheckedWrite> {
        const next = `${decoder.decode(await this.readFile(input.path))}// typed\n`;
        await this.writeFile(input.path, next);
        return { status: 'conflict', conflicts: [{ path: input.path, actual: new TextEncoder().encode(next) }] };
      }
    }
    const provider = new TypedOver();
    await provider.writeFile('main.ts', original);
    const fileSystem = createProviderRpcFileSystem({ provider: view(provider), mutations: new ResourceQueue() });

    await expect(fileSystem.editFile(bump('roof'))).rejects.toMatchObject({
      code: 'EDIT_CONFLICT',
      message:
        "main.ts was changed outside this chat's tools (for example in the editor) after this edit read it. Read it again.",
    });
    expect(decoder.decode(await provider.readFile('main.ts'))).toBe(`${original}// typed\n// typed\n`);
  });

  it('withdraws a stopped edit that is still waiting for the path', async () => {
    const provider = new MemoryProvider();
    await provider.writeFile('main.ts', original);
    const mutations = new ResourceQueue();
    const controller = new AbortController();
    const stopped = createProviderRpcFileSystem({ provider: view(provider), mutations, signal: controller.signal });
    const held = Promise.withResolvers<void>();
    const holder = mutations.queueFor('main.ts', async () => held.promise);

    const edit = stopped.editFile(bump('roof'));
    controller.abort(new DOMException('stopped', 'AbortError'));

    await expect(edit).rejects.toThrow('stopped');
    held.resolve();
    await holder;
    expect(decoder.decode(await provider.readFile('main.ts'))).toBe(original);
  });
});
