import { describe, it } from 'vitest';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { projectIdSignatureRule } from './project-id-signature.js';

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
  },
});

const filename = 'apps/ui/app/hooks/use-cloud-projects.ts';

describe('project-id-signature', () => {
  it('requires a project id in an exported signature to be a ProjectId', () => {
    ruleTester.run('project-id-signature', projectIdSignatureRule, {
      valid: [
        { filename, name: 'a ProjectId', code: 'export const f = (projectId: ProjectId) => projectId;' },
        { filename, name: 'a route key named for what it is', code: 'export type P = { routeKey: string };' },
        { filename, name: 'ids of other kinds', code: 'export type P = { jobId: string; deviceId: string };' },
        { filename, name: 'a generic id', code: 'export type P = { id: string };' },
        { filename, name: 'a local parameter', code: 'const f = (projectId: string) => projectId;' },
        {
          filename: 'apps/ui/app/hooks/use-cloud-projects.test.tsx',
          name: 'a test',
          code: 'export const f = (projectId: string) => projectId;',
        },
      ],
      invalid: [
        {
          filename,
          name: 'a parameter',
          code: 'export const f = (projectId: string) => projectId;',
          errors: [{ messageId: 'plainId', data: { name: 'projectId', type: 'string' } }],
        },
        {
          filename,
          name: 'a qualified project id member',
          code: 'export type P = { cloudProjectId: string | undefined };',
          errors: [{ messageId: 'plainId', data: { name: 'cloudProjectId', type: 'string | undefined' } }],
        },
        {
          filename,
          name: 'a list of project ids',
          code: 'export type P = { projectIds: readonly string[] };',
          errors: [{ messageId: 'plainId', data: { name: 'projectIds', type: 'readonly string[]' } }],
        },
      ],
    });
  });
});
