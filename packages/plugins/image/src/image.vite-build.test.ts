import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { build } from 'vite';

describe('image transcoder browser build', () => {
  it('keeps Node builtin shims out of the browser-reachable bounds reader', async () => {
    const result = await build({
      configFile: false,
      logLevel: 'silent',
      build: {
        write: false,
        lib: { entry: fileURLToPath(new URL('image.transcoder.ts', import.meta.url)), formats: ['es'] },
        rollupOptions: {
          external: ['@taucad/camera', '@taucad/runtime/transcoder', 'nanoraster'],
        },
      },
    });
    const outputs = Array.isArray(result) ? result : [result];
    const javascript = outputs
      .flatMap((output) => ('output' in output ? output.output : []))
      .filter((output) => output.type === 'chunk')
      .map((output) => output.code)
      .join('\n');

    expect(javascript).not.toContain('__vite-browser-external');
    expect(javascript).not.toMatch(/(?:from|import\()\s*["'](?:node:)?(?:fs|path)["']/u);
  });

  it('should load the field adapter only through its own chunk', async () => {
    const result = await build({
      configFile: false,
      logLevel: 'silent',
      build: {
        write: false,
        lib: { entry: fileURLToPath(new URL('image.transcoder.ts', import.meta.url)), formats: ['es'] },
        rollupOptions: {
          external: ['@taucad/camera', '@taucad/runtime/transcoder', 'nanoraster', '@taucad/field-core'],
        },
      },
    });
    const chunks = (Array.isArray(result) ? result : [result])
      .flatMap((output) => ('output' in output ? output.output : []))
      .filter((output) => output.type === 'chunk');
    const entry = chunks.find((chunk) => chunk.isEntry);
    const adapter = chunks.find((chunk) => chunk.isDynamicEntry);

    expect(entry?.code).not.toContain('@taucad/field-core');
    expect(entry?.code).not.toContain('FieldRefusal');
    expect(adapter?.code).toContain('@taucad/field-core');
  });
});
