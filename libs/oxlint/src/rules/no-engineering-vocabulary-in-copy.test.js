import { describe, it } from 'vitest';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { noEngineeringVocabularyInCopyRule } from './no-engineering-vocabulary-in-copy.js';

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
  },
});

describe('no-engineering-vocabulary-in-copy', () => {
  it('reports violations and accepts valid code', () => {
    ruleTester.run('no-engineering-vocabulary-in-copy', noEngineeringVocabularyInCopyRule, {
      valid: [
        { name: 'product vocabulary', code: "toast.error('Couldn’t restore');" },
        { name: 'reference is not ref', code: "toast.error('The referenced file is missing');" },
        { name: 'refresh is not ref', code: "toast.info('Refresh to try again');" },
        { name: 'headline is not head', code: "toast.info('Read the headline');" },
        { name: 'Git host is the product phrase', code: "toast.error('Your Git host asked for a sign-in');" },
        { name: 'online is not line', code: "toast.info('Back online');" },
        { name: 'non-toast call', code: "console.error('checkout');" },
        { name: 'the decision phrase', code: "toast.warning('Needs your decision on main');" },
        { name: 'Tau agent is a product word', code: "toast.info('Tau agent saved this');" },
        { name: 'a restore row', code: "toast.success('Restored “Add vent slots”');" },
        { name: 'opens is not ops', code: "toast.info('Opens in History');" },
        { name: 'the cloud is the product word', code: "toast.success('Backed up to the cloud');" },
        { name: 'dynamic message', code: 'toast.error(message);' },
        { name: 'bare toast with a dynamic message', code: 'toast(message);' },
        { name: 'dynamic description', code: "toast.error('Could not switch', { description: reason });" },
        {
          name: 'an activity label that says what happens to the part',
          filename: 'apps/libs/chat-ui/src/utils/assistant-message-activity.ts',
          code: "const edit = { doing: 'Building your model', did: 'Changed your model', to: 'change your model' };",
        },
        {
          name: 'an activity state built from a plain phrase',
          filename: 'apps/libs/chat-ui/src/utils/assistant-message-activity.ts',
          code: `const approval = \`Waiting for approval to \${to}\`;`,
        },
        {
          name: 'a cue sentence in plain words',
          filename: 'apps/libs/chat-ui/src/utils/chat-activity-cue.ts',
          code: "const cue = { kind: 'working', sentence: 'Working out the next step…' };",
        },
        {
          name: 'a tool part type is a key, not a label',
          filename: 'apps/libs/chat-ui/src/utils/assistant-message-activity.ts',
          code: "const families = new Map([['tool-read_file', 'read'], ['tool-test_model', 'test']]);",
        },
        {
          name: 'a part type compared in code',
          filename: 'apps/libs/chat-ui/src/utils/chat-activity-cue.ts',
          code: "const isTool = part.type === 'dynamic tool';",
        },
        {
          name: 'profile is not file',
          filename: 'apps/libs/chat-ui/src/utils/assistant-message-activity.ts',
          code: "const label = 'Reading the print profile';",
        },
        {
          name: 'a tool-family label outside the activity label modules',
          filename: 'apps/ui/app/routes/import.$/import-processing-view.tsx',
          code: "const read = { active: 'Reading files…' };",
        },
        {
          name: 'suppressed line',
          code: [
            '// eslint-disable-next-line rule-to-test/no-engineering-vocabulary-in-copy -- developer-facing debug toast',
            "toast.error('checkout debug');",
          ].join('\n'),
        },
      ],
      invalid: [
        {
          name: 'Tau Cloud in product copy (UX Rule 13)',
          code: "toast.error('Couldn’t back up to Tau Cloud');",
          errors: [{ messageId: 'violation', data: { word: 'Tau Cloud' } }],
        },
        {
          name: 'head in any case (C8)',
          code: "toast.info('Moved the head of main');",
          errors: [{ messageId: 'violation', data: { word: 'head' } }],
        },
        {
          name: 'remote (C8)',
          code: "toast.error('Could not reach the remote');",
          errors: [{ messageId: 'violation', data: { word: 'remote' } }],
        },
        {
          name: 'line (C8)',
          code: "toast.info('2 files changed on both lines');",
          errors: [{ messageId: 'violation', data: { word: 'lines' } }],
        },
        {
          name: 'linked (C8)',
          code: "toast.info('This branch is linked');",
          errors: [{ messageId: 'violation', data: { word: 'linked' } }],
        },
        {
          name: 'host without Git (C8)',
          code: "toast.error('Tau could not reach the host');",
          errors: [{ messageId: 'violation', data: { word: 'host' } }],
        },
        {
          name: 'banned noun in a toast argument',
          code: "toast.error('Could not move the checkout');",
          errors: [{ messageId: 'violation', data: { word: 'checkout' } }],
        },
        {
          name: 'banned noun in a bare toast argument',
          code: "toast('Could not move the checkout');",
          errors: [{ messageId: 'violation', data: { word: 'checkout' } }],
        },
        {
          name: 'banned verb in a template literal',
          code: `toast.error(\`Could not lease \${name}\`);`,
          errors: [{ messageId: 'violation', data: { word: 'lease' } }],
        },
        {
          name: 'banned noun in a description option',
          code: "toast.error('Title', { description: 'The backend refused' });",
          errors: [{ messageId: 'violation', data: { word: 'backend' } }],
        },
        {
          name: 'banned noun in a title option',
          code: "toast.success('Done', { title: 'Worktrees updated' });",
          errors: [{ messageId: 'violation', data: { word: 'Worktrees' } }],
        },
        {
          name: 'uppercase HEAD',
          code: "toast.warning('HEAD moved');",
          errors: [{ messageId: 'violation', data: { word: 'HEAD' } }],
        },
        ...[
          ['detached', 'You are on a detached revision', 'detached'],
          ['Return to latest', 'Return to latest to keep working', 'Return to latest'],
          ['Viewing Rev N', 'Viewing Rev 3', 'Viewing Rev 3'],
          ['viewing an older revision', 'You are viewing an older revision', 'viewing an older revision'],
          ['Needs resolution', 'Needs resolution', 'Needs resolution'],
          ['Changes need review', 'Changes need review', 'Changes need review'],
          ['a raw conflict line', 'Merged into conflicts/main-1', 'conflicts/main-1'],
          ['a raw sync line', 'Pulled sync/origin', 'sync/origin'],
          ['a raw account id', 'Saved by user_2abc', 'user_2abc'],
          ['a raw pseudonym', 'Saved by anon:4f2a', 'anon:'],
          ['a bare agent actor', 'agent', 'agent'],
          ['op-log ops', '3 ops not applied', 'ops'],
        ].map(([name, copy, word]) => ({
          name,
          code: `toast.warning(${JSON.stringify(copy)});`,
          errors: [{ messageId: 'violation', data: { word } }],
        })),
        ...[
          ['Loading tools', 'tools'],
          ['Reading files', 'files'],
          ['Editing files', 'files'],
          ['Rendering models', 'Rendering'],
          ['Running tests', 'tests'],
          ['Capturing images', 'images'],
          ['Running commands', 'commands'],
          ['Tool call', 'Tool'],
          ['Choosing a kernel', 'kernel'],
          ['Loaded the skill', 'skill'],
          ['Took a screenshot', 'screenshot'],
        ].map(([copy, word]) => ({
          name: `activity label "${copy}" names a tool family`,
          filename: '/repo/apps/libs/chat-ui/src/utils/assistant-message-activity.ts',
          code: `const label = ${JSON.stringify(copy)};`,
          errors: [{ messageId: 'activityLabel', data: { word } }],
        })),
        {
          name: 'a tool-family word in a cue sentence',
          filename: 'apps/libs/chat-ui/src/utils/chat-activity-cue.ts',
          code: "const cue = { kind: 'working', sentence: 'Running tests…' };",
          errors: [{ messageId: 'activityLabel', data: { word: 'tests' } }],
        },
        {
          name: 'a tool-family word in a template label',
          filename: 'apps\\libs\\chat-ui\\src\\utils\\assistant-message-activity.ts',
          code: `const label = \`\${count} files changed\`;`,
          errors: [{ messageId: 'activityLabel', data: { word: 'files' } }],
        },
        {
          name: 'a toast in a label module still follows the product vocabulary',
          filename: 'apps/libs/chat-ui/src/utils/chat-activity-cue.ts',
          code: "toast.error('Could not move the checkout');",
          errors: [{ messageId: 'violation', data: { word: 'checkout' } }],
        },
        {
          name: 'plural refs',
          code: "toast.info('Two refs are behind');",
          errors: [{ messageId: 'violation', data: { word: 'refs' } }],
        },
      ],
    });
  });
});
