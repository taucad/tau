// Lane B loader hook registration. Usage:
//   node --import @oxc-node/core/register --import ./hooks.mjs <script.mts>
// Registered AFTER oxc-node so our hooks run outermost: `resolve` sees the kernel's imports and `load` sees
// transpiled JS.
//
// The hooks must join the same chain as oxc-node's. Hooks registered with `module.registerHooks()` (synchronous, on
// this thread) and with `module.register()` (asynchronous, on a hooks thread) form separate chains, so ours would
// never see the kernel's imports. @oxc-node/core 1.0.2 uses `registerHooks()` from Node v26.2.0 and `register()`
// below it (its `canRegisterSyncHooks()`), and this mirrors that choice. If the two ever disagree again, run-arm fails
// the run because the module seams were never reached; nothing runs unmeasured.
import * as nodeModule from 'node:module';
import { load, resolve } from './hook-impl.mjs';

const [major, minor] = process.versions.node.split('.', 2).map(Number);
const syncHooks = typeof nodeModule.registerHooks === 'function' && (major > 26 || (major === 26 && minor >= 2));

if (syncHooks) {
  nodeModule.registerHooks({ resolve, load });
} else {
  nodeModule.register('./hook-impl.mjs', import.meta.url);
}
