// The script side when SolidGrad builds the shapes. A part's shape is then a name, so the parts always go as text.
/* oxlint-disable typescript/no-unsafe-argument, typescript/no-unsafe-assignment, typescript/no-unsafe-call, typescript/no-unsafe-return -- The native side has no types here. */
// oxlint-disable-next-line eslint/no-restricted-imports, import/no-unassigned-import -- Both become one script, and it only sets globals.
import '../host.js';

const { __finish: finish } = globalThis;
globalThis.__finish = () => [JSON.stringify(finish(false))];
