import { describe, expect, it } from 'vitest';
import { idScope } from './id-scope.utils.js';

describe('idScope', () => {
  it.each([
    ['packages/runtime/src/client/runtime-client.ts', 'source'],
    ['apps/ui/app/routes/route.tsx', 'source'],
    ['packages/runtime/src/contest.ts', 'source'],
    ['packages/runtime/src/x.test.ts', 'test'],
    ['packages/runtime/src/x.test.worker.ts', 'test'],
    ['packages/runtime/src/x.test-d.ts', 'test'],
    ['packages/runtime/src/x.fixture.ts', 'test'],
    ['packages/runtime/src/x.test-harness.tsx', 'test'],
    ['packages/runtime/src/x.test-utils.ts', 'test'],
    ['apps/ui/app/components/section-view-test-bridge-api.ts', 'test'],
    ['packages/runtime/vitest.config.ts', 'test'],
    ['packages/runtime/vitest.browser.config.ts', 'test'],
    ['packages/runtime/src/testing/x.ts', 'test'],
    ['packages/runtime/scripts/x.ts', 'test'],
    ['apps/ui-e2e/src/x.ts', 'test'],
    ['libs/tau-examples/src/kernels/replicad/a/spec/x.ts', 'test'],
    ['packages/runtime/src/spec/x.ts', 'source'],
    ['libs/ids/src/id-schema.ts', 'helper'],
    ['packages/runtime/src/generated/x.ts', 'none'],
    ['libs/oxlint/src/x.d.ts', 'none'],
    ['scripts/src/x.ts', 'none'],
  ])('%s is %s', (file, scope) => {
    expect(idScope(file)).toBe(scope);
  });
});
