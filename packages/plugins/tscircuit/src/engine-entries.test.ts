// @vitest-environment node
import { readdir, readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';

const sourceDirectory = new URL('./', import.meta.url);

describe('engine build entries', () => {
  // The toolkit build leaves `#engine/*` imports external, so one without an engine entry resolves here, from source,
  // and is missing from the published package.
  it('should build every engine module the toolkit imports', async () => {
    const config = await readFile(new URL('../tsdown.engine.ts', import.meta.url), 'utf8');
    const entries = new Set([...config.matchAll(/'src\/engine\/([\w-]+)\.ts'/g)].map((match) => match[1]));
    const names = await readdir(sourceDirectory);
    const files = names.filter((file) => file.endsWith('.ts') && !file.includes('.test'));
    const sources = await Promise.all(files.map(async (file) => readFile(new URL(file, sourceDirectory), 'utf8')));
    const imported = new Set(
      sources.flatMap((source) =>
        [...source.matchAll(/(?:from|import\()\s*'#engine\/([\w-]+)\.js'/g)].map((match) => match[1]),
      ),
    );
    expect(imported.size).toBeGreaterThan(0);
    expect([...imported].filter((name) => !entries.has(name))).toEqual([]);
  });
});
