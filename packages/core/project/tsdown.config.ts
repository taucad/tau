import { defineConfig } from 'tsdown';
import type { UserConfig } from 'tsdown';

const baseConfig: UserConfig = {
  entry: [
    'src/index.ts',
    'src/identity.ts',
    'src/project-id.ts',
    'src/publication-id.ts',
    'src/revision-id.ts',
    'src/checkout-id.ts',
    'src/chat-id.ts',
    'src/stored-chat-id.ts',
    'src/stored-project-id.ts',
    'src/chat-history-id.ts',
    'src/agent-host-id.ts',
    'src/acp-session-id.ts',
    'src/workspace-id.ts',
    'src/shell-execution-id.ts',
    'src/model-route-id.ts',
    'src/model-attempt-id.ts',
    'src/parameter-request-id.ts',
    'src/record-device-id.ts',
    'src/host-device-id.ts',
    'src/paired-device-id.ts',
    'src/credit-operation-id.ts',
    'src/host-session-id.ts',
    'src/operation-id.ts',
    'src/measurement-id.ts',
    'src/placement-request-id.ts',
    'src/user-id.ts',
    'src/cloud-path.ts',
    'src/share-artifact.ts',
    'src/share-direct.ts',
    'src/share-error.ts',
    'src/share-locator.ts',
    'src/share-snapshot.ts',
  ],
  sourcemap: false,
  clean: true,
  dts: { eager: true },
  minify: true,
  tsconfig: 'tsconfig.build.json',
  unbundle: true,
  external: ['zod', 'jose', 'jszip', 'nanoid', 'xstate'],
};

const packageConfig: UserConfig = {
  ...baseConfig,
  format: 'esm',
  outDir: 'dist',
};

export default defineConfig(packageConfig);
