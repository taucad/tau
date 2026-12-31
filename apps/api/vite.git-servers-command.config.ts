import { defineConfig } from 'vite';
import { oxcRuntimeEsm } from '@taucad/vite/oxc-runtime-esm';

/** Ship the comparison of the two Git servers in the API image, which an operator runs on an API Machine. */
export default defineConfig({
  root: import.meta.dirname,
  envDir: false,
  plugins: [oxcRuntimeEsm()],
  build: {
    ssr: 'app/git-servers-command.ts',
    outDir: 'dist',
    sourcemap: 'hidden',
    emptyOutDir: false,
    rollupOptions: { output: { entryFileNames: 'git-servers-command.js' } },
  },
});
