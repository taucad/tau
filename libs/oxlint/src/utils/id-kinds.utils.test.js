import { describe, expect, it } from 'vitest';
import { adviceFor, kindOf, parseAdviceFor } from './id-kinds.utils.js';

const app = 'apps/ui/app/lib/x.ts';
const library = 'packages/revisions/src/x.ts';

/**
 * @param {string} name
 * @param {string | undefined} kindName
 * @param {{ file?: string; as?: 'type' | 'schema' }} [site]
 */
const advice = (name, kindName, { file = library, as = 'type' } = {}) => adviceFor({ name, kindName, file, as });

describe('adviceFor', () => {
  it('should name the kind, what to import and what it is', () => {
    expect(advice('chatId', 'ChatId')).toBe(
      "If it is a `ChatId`, type it `ChatId` (`import type { ChatId } from '@taucad/project-core/chat-id'`). " +
        `${kindOf('ChatId')?.summary ?? 'no summary'} Otherwise give it its own kind, or, if it is not an id, list it in ` +
        '`libs/oxlint/src/utils/branded-id-exemptions.js` with its class.',
    );
    expect(advice('chatId', 'ChatId', { as: 'schema' })).toContain(
      "use `chatIdSchema` (`import { chatIdSchema } from '@taucad/project-core/chat-id'`).",
    );
  });

  it('should name the file of a kind in the same project', () => {
    expect(advice('chatId', 'ChatId', { file: 'packages/core/project/src/x.ts' })).toContain(
      'type it `ChatId` (`packages/core/project/src/chat-id.ts`).',
    );
  });

  it("should never tell a package to import an app's kind", () => {
    expect(advice('agentHostSessionId', 'AgentHostSessionId')).toContain(
      'move the kind to the lowest project that names it',
    );
    expect(advice('agentHostSessionId', 'AgentHostSessionId', { file: app })).toContain('type it `AgentHostSessionId`');
  });

  it('should offer the kind a longer name ends in, without claiming it is one', () => {
    expect(advice('afterTerminalRunId', 'AfterTerminalRunId')).toMatch(
      /^If it is a `RunId`, type it `RunId` .+ Otherwise give it its own kind, or, if it is not an id, list it in /u,
    );
  });

  it('should give three choices and name no kind that does not exist', () => {
    expect(advice('frobId', 'FrobId')).toBe(
      "No kind `FrobId` exists. Type it with the kind of what it names; or declare `FrobId` in its owner's kind module; " +
        'or, if it is not an id, list it in `libs/oxlint/src/utils/branded-id-exemptions.js` with its class. ' +
        'TypeScript policy § 14 has the three tests.',
    );
    expect(advice('frobId', 'FrobId', { as: 'schema' })).toContain(
      'with its class and `fields: true`. A closed set is `z.enum`.',
    );
    expect(advice('id', undefined, { as: 'schema' })).toMatch(
      /^Use the schema of the kind of what `id` names here; or, /u,
    );
  });
});

describe('parseAdviceFor', () => {
  it('should name the schema in source and exampleId in a test', () => {
    expect(parseAdviceFor('ChatId', library, false)).toBe(
      " Parse it with `chatIdSchema` (`import { chatIdSchema } from '@taucad/project-core/chat-id'`).",
    );
    expect(parseAdviceFor('ChatId', library, true)).toContain(
      "Make one with `exampleId(chatIdSchema, 'a')` from `@taucad/ids/testing`",
    );
  });

  it('should name the file of a schema its package does not export', () => {
    expect(parseAdviceFor('EntryIdentity', library, false)).toBe(
      ' Parse it with `entryIdentitySchema` (`packages/filesystem/src/backend/node/entry-identity-id.ts`).',
    );
  });

  it('should say nothing of a name that is no kind', () => {
    expect(parseAdviceFor('FrobId', library, false)).toBe('');
    expect(parseAdviceFor(undefined, library, true)).toBe('');
  });
});
