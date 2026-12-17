import { describe, it } from 'vitest';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { noPostgresClientOutsideApiDatabaseRule } from './no-postgres-client-outside-api-database.js';

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
  },
});

const command = 'apps/api/app/mirror-command.ts';

describe('no-postgres-client-outside-api-database', () => {
  it('allows only type imports of postgres in production source outside the factory', () => {
    ruleTester.run('no-postgres-client-outside-api-database', noPostgresClientOutsideApiDatabaseRule, {
      valid: [
        {
          name: 'the factory',
          filename: command,
          code: "import { createPostgresClient } from '@taucad/api-database/postgres-client';",
        },
        {
          name: 'a type import',
          filename: command,
          code: "import type postgres from 'postgres';",
        },
        {
          name: 'a type-qualified specifier',
          filename: command,
          code: "import { type Sql } from 'postgres';",
        },
        {
          name: 'the factory file',
          filename: 'apps/libs/api-database/src/postgres-client.ts',
          code: "import postgres from 'postgres';",
        },
        {
          name: 'a unit test',
          filename: 'apps/libs/api-database/src/database.service.test.ts',
          code: "import postgres from 'postgres';",
        },
        {
          name: 'a test harness',
          filename: 'apps/libs/api-database/src/testing/scratch-database.ts',
          code: "import postgres from 'postgres';",
        },
        {
          name: 'the shared test fixtures',
          filename: 'apps/libs/api-testing/src/project-deletion.fixture.ts',
          code: "import postgres from 'postgres';",
        },
        {
          name: 'an e2e suite',
          filename: 'apps/api-e2e/src/git/project-deletion-race.ts',
          code: "import postgres from 'postgres';",
        },
        {
          name: 'another package',
          filename: command,
          code: "import pg from 'postgres-array';",
        },
      ],
      invalid: [
        {
          name: 'a default import',
          filename: command,
          code: "import postgres from 'postgres';",
          errors: [{ messageId: 'valueImport' }],
        },
        {
          name: 'a mixed import',
          filename: command,
          code: "import postgres, { type Sql } from 'postgres';",
          errors: [{ messageId: 'valueImport' }],
        },
        {
          name: 'a dynamic import',
          filename: command,
          code: "const pg = await import('postgres');",
          errors: [{ messageId: 'valueImport' }],
        },
        {
          name: 'another library',
          filename: 'apps/libs/api-billing/src/cli/billing-command.ts',
          code: "import * as pg from 'postgres';",
          errors: [{ messageId: 'valueImport' }],
        },
      ],
    });
  });
});
