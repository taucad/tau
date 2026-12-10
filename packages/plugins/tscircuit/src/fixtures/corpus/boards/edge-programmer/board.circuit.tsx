/* oxlint-disable eslint/no-restricted-imports, import/extensions, typescript/explicit-module-boundary-types, no-barrel-files/no-barrel-files -- A corpus board is a tscircuit user project in tscircuit's own conventions (relative extensionless imports, JSON default imports, JSX typed by the engine); the kernel's bundler and engine check it, not Tau's library rules. */
// Entry re-exports the board, as tscircuit's `*.circuit.tsx` preview files do.
export { EdgeProgrammer as default } from './programmer';
