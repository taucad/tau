// The script side when SolidGrad builds the shapes. A part's shape is then a name, so the parts always go as text.
import '../host.js';

const { __finish: finish } = globalThis;
globalThis.__finish = () => [JSON.stringify(finish(false))];
