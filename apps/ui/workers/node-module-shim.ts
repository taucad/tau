/**
 * Cloudflare Workers staging spike: `node:module` for the Worker bundle (`wrangler.jsonc` `alias`).
 *
 * The Node-format server build keeps a few CommonJS dependencies (the `use-sync-external-store` shim) that call
 * `require('react')` at run time through Rolldown's `__require = createRequire(import.meta.url)`. workerd's
 * `createRequire` only resolves Node built-ins, so this `createRequire` answers the bundled packages from static
 * imports and passes every other specifier to the real one.
 */
import * as React from 'react';
// oxlint-disable-next-line unicorn/prefer-node-protocol -- `node:module` is aliased to this file; `module` is the real one.
import * as nodeModule from 'module';

const bundled: Readonly<Record<string, unknown>> = { react: React };

export const createRequire = (url: string | URL): NodeJS.Require => {
  const real = nodeModule.createRequire(url);
  const shimmed = ((id: string): unknown => (id in bundled ? bundled[id] : (real(id) as unknown))) as NodeJS.Require;
  return Object.assign(shimmed, { resolve: real.resolve, cache: real.cache, main: real.main });
};

const shim = { ...nodeModule, createRequire };

export default shim;
