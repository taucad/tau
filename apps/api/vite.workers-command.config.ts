import { defineConfig } from 'vite';
import { oxcRuntimeEsm } from '@taucad/vite/oxc-runtime-esm';

/** Ship the `workers` process group's supervisor beside the API in its existing image (it runs the billing and maintenance workers on one Machine). */
export default defineConfig({
  root: import.meta.dirname,
  envDir: false,
  plugins: [oxcRuntimeEsm()],
  build: {
    ssr: 'app/workers-command.ts',
    outDir: 'dist',
    sourcemap: 'hidden',
    emptyOutDir: false,
    rollupOptions: { output: { entryFileNames: 'workers-command.js' } },
  },
});
