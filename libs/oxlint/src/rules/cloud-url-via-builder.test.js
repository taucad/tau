/* oxlint-disable no-template-curly-in-string -- each case's code is source text holding a template literal. */
import { describe, it } from 'vitest';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { cloudUrlViaBuilderRule } from './cloud-url-via-builder.js';

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
  },
});

const client = 'apps/ui/app/hooks/use-cloud-projects.ts';

describe('cloud-url-via-builder', () => {
  it('refuses a hand-built Tau Cloud project URL outside the cloud-path builder', () => {
    ruleTester.run('cloud-url-via-builder', cloudUrlViaBuilderRule, {
      valid: [
        {
          name: 'the builder module spells the paths',
          filename: 'packages/core/project/src/cloud-path.ts',
          code: 'export const u = (b, p) => `${b}/v1/projects/${p}`;',
        },
        {
          name: 'the account listing names no project',
          filename: client,
          code: 'const r = fetch(`${base}/v1/projects`);',
        },
        {
          name: 'another API resource',
          filename: client,
          code: 'const r = fetch(`${base}/v1/telemetry-purposes?projectId=${id}`);',
        },
        {
          name: 'a comment is not a literal',
          filename: client,
          code: '/* GET /v1/projects/:id/share */ const x = 1;',
        },
        {
          name: 'the server serves the paths',
          filename: 'apps/api/app/api/projects/projects.controller.ts',
          code: "const route = '/v1/projects/:id';",
        },
        {
          name: 'an API library',
          filename: 'apps/libs/api-git-core/src/routes.ts',
          code: "const route = '/v1/git/:projectId';",
        },
        {
          name: 'tau-files serves its own storage layout',
          filename: 'apps/files/src/worker.ts',
          code: 'const key = `/v1/git/${owner}/${project}/`;',
        },
        {
          name: "tau-files' storage path builder",
          filename: 'libs/file-links/src/path.ts',
          code: 'const key = `/v1/git/${location.ownerId}/${location.projectId}/`;',
        },
        {
          name: 'e2e support stands in for the API',
          filename: 'apps/ui-e2e/src/support/cloud-stand-ins.ts',
          code: "const route = '/v1/projects/proj_x/git/pushes';",
        },
        {
          name: 'a test spells the answer it expects',
          filename: 'apps/ui/app/hooks/use-cloud-projects.test.tsx',
          code: "expect(url).toBe('https://api.test/v1/projects/proj_x/deletion');",
        },
        {
          name: 'test support',
          filename: 'packages/revisions/src/test/cold-open-bench.ts',
          code: "const files = 'https://files.test/v1/git/bench';",
        },
      ],
      invalid: [
        {
          name: 'a template literal naming a project',
          filename: client,
          code: 'const r = fetch(`${base}/v1/projects/${encodeURIComponent(projectId)}/deletion`);',
          errors: [{ messageId: 'handBuilt', data: { prefix: '/v1/projects/' } }],
        },
        {
          name: 'a concatenated path',
          filename: client,
          code: "const r = fetch(base + '/v1/projects/' + projectId);",
          errors: [{ messageId: 'handBuilt', data: { prefix: '/v1/projects/' } }],
        },
        {
          name: 'a new URL path',
          filename: 'apps/libs/publish-ui/src/components/publish/project-share-panel.tsx',
          code: 'const u = new URL(`/v1/projects/${id}/share`, base);',
          errors: [{ messageId: 'handBuilt', data: { prefix: '/v1/projects/' } }],
        },
        {
          name: 'a git URL',
          filename: 'packages/revisions/src/remotes.ts',
          code: 'const u = `${base}/v1/git/${id}.git`;',
          errors: [{ messageId: 'handBuilt', data: { prefix: '/v1/git/' } }],
        },
        {
          name: 'a git path, whatever follows it',
          filename: 'packages/revisions/src/remotes.ts',
          code: 'const u = `${base}/v1/git/proxy?url=${url}`;',
          errors: [{ messageId: 'handBuilt', data: { prefix: '/v1/git/' } }],
        },
        {
          name: 'e2e code outside support is client code',
          filename: 'apps/ui-e2e/src/cloud-open.ts',
          code: "const route = '/v1/projects/proj_x';",
          errors: [{ messageId: 'handBuilt', data: { prefix: '/v1/projects/' } }],
        },
      ],
    });
  });
});
