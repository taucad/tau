/** The occt-import-js package ships no declarations; `src/engine/gltf.ts` hands its factory to the converter. */
declare module 'occt-import-js' {
  const occtImportJs: (moduleArguments?: unknown) => Promise<unknown>;
  export default occtImportJs;
}
