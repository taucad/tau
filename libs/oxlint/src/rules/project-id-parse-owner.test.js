import { describe, it } from 'vitest';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { projectIdParseOwnerRule } from './project-id-parse-owner.js';

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
  },
});

const route = 'apps/ui/app/routes/w.$workspace.$project/project-route-notices.tsx';

describe('project-id-parse-owner', () => {
  it('reports a direct project id parse in the web app and its libraries', () => {
    ruleTester.run('project-id-parse-owner', projectIdParseOwnerRule, {
      valid: [
        {
          name: 'a route key resolved through cloudProjectOf',
          filename: route,
          code: 'const projectId = cloudProjectOf(segment);',
        },
        {
          name: 'the schema inside a wire schema',
          filename: 'apps/ui/app/hooks/use-cloud-projects.ts',
          code: 'const row = z.object({ id: projectIdSchema });',
        },
        {
          name: 'another kind',
          filename: route,
          code: 'const id = workingCopyIdSchema.safeParse(segment);',
        },
        {
          name: 'a test mints a project id',
          filename: 'apps/ui/app/hooks/use-jobs.test.ts',
          code: "const project = projectIdSchema.parse('proj_JobsOneJobsOneJobsOn0');",
        },
        {
          name: 'a fixture mints a project id',
          filename: 'apps/libs/project-library/src/runtime/project-library.fixture.ts',
          code: 'const project = projectIdSchema.parse(id);',
        },
        {
          name: 'the API server parses what clients send',
          filename: 'apps/libs/api-projects/src/projects.service.ts',
          code: 'const project = projectIdSchema.parse(id);',
        },
        {
          name: 'a published package outside the web app',
          filename: 'packages/revisions/src/remotes.ts',
          code: 'const project = projectIdSchema.safeParse(id);',
        },
      ],
      invalid: [
        {
          name: 'a route segment read as a project',
          filename: route,
          code: 'const ok = projectIdSchema.safeParse(segment).success;',
          errors: [{ messageId: 'parse', data: { method: 'safeParse' } }],
        },
        {
          name: 'a library parse',
          filename: 'apps/libs/project-library/src/types/project-library.types.ts',
          code: 'const projectId = projectIdSchema.parse(routeKey);',
          errors: [{ messageId: 'parse', data: { method: 'parse' } }],
        },
        {
          name: 'the schema under another name',
          filename: 'apps/libs/project-library/src/runtime/project-library-commands.ts',
          code: "import { projectIdSchema as projectKeySchema } from '@taucad/project-core/project-id';\nconst id = projectKeySchema.parse(options.id);",
          errors: [{ messageId: 'parse', data: { method: 'parse' } }],
        },
      ],
    });
  });
});
