// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
// oxlint-disable-next-line eslint/no-restricted-imports -- Build plugin tests live outside app aliases.
import { createServedSolidcraftEngine, solidcraftEnginePath } from './served-solidcraft-engine.vite-plugin.js';

type Hooks = {
  readonly transform: { readonly handler: (this: unknown, code: string) => { readonly code: string } };
  readonly generateBundle: (this: unknown) => void;
};

const hooks = (): Hooks => createServedSolidcraftEngine() as unknown as Hooks;
const context = {
  error(message: string): never {
    throw new Error(message);
  },
};
const engineSource = readFileSync(
  new URL('../../packages/plugins/solidcraft/src/solidcraft.engine.ts', import.meta.url),
  'utf8',
);

describe('createServedSolidcraftEngine', () => {
  it("points the kernel's own source at the daemon and leaves no engine to bundle", () => {
    const { code } = hooks().transform.handler.call(context, engineSource);
    expect(code).toContain(`new URL("${solidcraftEnginePath}engine_bg.wasm"`);
    expect(code).not.toContain('@taucad/solidcraft-wasm/engine.wasm');
  });

  it('fails the build when the engine is named in another form', () => {
    expect(() =>
      hooks().transform.handler.call(context, "import url from '@taucad/solidcraft-wasm/engine.wasm?url';"),
    ).toThrow(/would be bundled/u);
  });

  it('states the installed version and digest at the client root only', () => {
    const emitFile = vi.fn<(file: { readonly fileName: string; readonly source: string }) => void>();
    hooks().generateBundle.call({ environment: { name: 'ssr' }, emitFile });
    expect(emitFile).not.toHaveBeenCalled();
    hooks().generateBundle.call({ environment: { name: 'client' }, emitFile });
    const file = emitFile.mock.calls[0]![0];
    expect(file.fileName).toBe('solidcraft-engine.json');
    expect(JSON.parse(file.source)).toMatchObject({
      schemaVersion: 1,
      package: '@taucad/solidcraft-wasm',
      path: solidcraftEnginePath,
      modules: { engine: { sha256: expect.stringMatching(/^[\da-f]{64}$/u) as unknown } },
    });
  });
});
