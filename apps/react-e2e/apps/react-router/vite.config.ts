import { reactRouter } from '@react-router/dev/vite';
import { tauRuntime } from '@taucad/runtime/vite';
import { defineConfig } from 'vite';

const deployment = process.env['TAU_REACT_E2E_DEPLOYMENT'] ?? 'isolated';
if (deployment !== 'isolated' && deployment !== 'non-isolated') {
  throw new Error(`TAU_REACT_E2E_DEPLOYMENT must be "isolated" or "non-isolated", received ${deployment}`);
}

const port = deployment === 'isolated' ? 3102 : 3104;

export default defineConfig({
  root: import.meta.dirname,
  plugins: [tauRuntime({ crossOriginIsolation: deployment === 'isolated' }), reactRouter()],
  build: {
    target: 'es2022',
  },
  // Every dev server start is cold, as it always is on a fresh CI checkout.
  // React Router gives the dependency scanner no entries, so without these the
  // runtime's dependencies are found while the page loads and re-optimized under it:
  // the reload races in-flight imports, and a route import that fails is not retried.
  optimizeDeps: {
    entries: ['app/root.tsx', 'app/routes/**/*.tsx', 'app/runtime.worker.ts'],
    force: true,
  },
  server: {
    allowedHosts: true,
    host: '127.0.0.1',
    port,
  },
  preview: {
    host: '127.0.0.1',
    port,
  },
});
