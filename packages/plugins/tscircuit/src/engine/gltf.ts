import { setOcctImportJs } from 'circuit-json-to-gltf';

// oxlint-disable-next-line no-barrel-files/no-barrel-files, import/export -- bundle upstream public exports without freezing its JSX catalog
export * from 'circuit-json-to-gltf';

// The converter would import occt-import-js from a CDN in a browser, past the kernel's fetch guard. Resolving it as a
// bundled import instead reads STEP models in Node and, where the engine build stubs occt-import-js, fails the load,
// so the part gets a placeholder body.
setOcctImportJs(async (options) => {
  const { default: occtImportJs } = await import('occt-import-js');
  return occtImportJs(options);
});
