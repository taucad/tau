/**
 * Cloudflare Workers staging target (`TAU_UI_TARGET=cloudflare`), a timing spike beside the Netlify build.
 *
 * The only build change: the server build's document renderer is `app/entry.server.worker.tsx` (Web streams,
 * `renderToReadableStream`) in place of `app/entry.server.tsx` (`renderToPipeableStream`, Node streams). React Router
 * imports the entry from its virtual server-build module; this redirects that one import, so the worker variant can
 * still re-export `handleError` and friends from the Node entry. `wrangler deploy` then bundles the Node-format server
 * build with workerd conditions (`workers/app.ts`, `wrangler.jsonc`). The Netlify build never loads this plugin.
 */
import path from 'node:path';
import type { Plugin } from 'vite';

/**
 * @param appDirectory - The React Router app directory.
 * @param target - `TAU_UI_TARGET`; only `cloudflare` selects the Workers target.
 * @returns The entry-swap plugin for the Workers target, or nothing.
 */
export const createCloudflareSpikePlugins = (appDirectory: string, target: string | undefined): Plugin[] =>
  target === 'cloudflare' ? [createEntrySwapPlugin(appDirectory)] : [];

const createEntrySwapPlugin = (appDirectory: string): Plugin => {
  const nodeEntry = path.join(appDirectory, 'entry.server.tsx');
  const workerEntry = path.join(appDirectory, 'entry.server.worker.tsx');
  return {
    name: 'tau-cloudflare-spike-entry',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      if (importer === undefined || !importer.includes('virtual:react-router/server-build')) {
        return undefined;
      }
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      return resolved?.id === nodeEntry ? workerEntry : undefined;
    },
  };
};
