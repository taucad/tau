import { createZodDto } from 'nestjs-zod';
import { githubSigningKeySchema } from '#api/github/github-signing-keys.schema.js';

export class GithubSigningKeyDto extends createZodDto(githubSigningKeySchema) {}
