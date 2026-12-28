import process from 'node:process';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MyUIMessage } from '@taucad/chat';
import type { MessageAnnotations } from '@taucad/chat/annotations';
import type { EvaluateModelOutput } from '@taucad/chat/schemas/tools/evaluate-model';
import {
  buildEditedUserMessage,
  buildUserMessage,
  finalizeInterruptedToolParts,
  hasDraftContent,
  serializeMessage,
  serializeTranscript,
  stampMessageCreatedAt,
} from '#utils/chat.utils.js';
import type { RequestTerminationCause } from '@taucad/chat-ui/hooks/chat-persistence.machine';
import { clearLedger, recordRpcOutcome } from '@taucad/chat-ui/services/rpc-ledger';
import { metaConfig } from '#constants/meta.constants.js';
import { storedRef } from '@taucad/chat-ui/utils/attachment.test-utils';
import { initialChatProjection, reduceChatProjection, selectTranscript } from '#machines/chat-projection.logic.js';
import { lifecycleRow, logRow } from '#machines/chat-projection.fixture.js';
import { testChatId, testMessageId, testToolCallId } from '#services/agent-ids.fixture.js';
import { storedRunIdSchema } from '@taucad/agent-host/wire';
import { machineJobIdSchema, machineIdSchema } from '@taucad/runtime/machine/ids';
import { modelAttemptIdSchema } from '@taucad/project-core/model-attempt-id';
import { creditOperationIdSchema } from '@taucad/project-core/credit-operation-id';

const baseMessage = (parts: MyUIMessage['parts']): MyUIMessage => ({
  id: 'msg-1',
  role: 'assistant',
  parts,
});

it.each([1, 16, 113])('should converge live, reload and export for 55 calls and 9 edits in batches of %s', (size) => {
  const rows = [lifecycleRow(0, 'admitted'), lifecycleRow(1, 'running')];
  for (let index = 0; index < 55; index++) {
    const edit = index >= 46;
    const content = edit
      ? [
          {
            type: 'diff',
            path: index % 2 === 0 ? 'main.cs' : 'main.geospec.ts',
            oldText: 'before',
            newText: `after-${String(index)}`,
          },
        ]
      : { result: index };
    const call = { toolCallId: `vendor-${String(index)}`, kind: edit ? 'edit' : 'execute', content };
    const identity = {
      toolCallId: `call-${String(index)}`,
      toolName: edit ? 'applyPatch' : 'shell',
      metadata: { tauInternal: { kind: 'external-tool', origin: 'external' } },
    };
    rows.push(
      logRow(rows.length, {
        type: 'message.appended',
        message: {
          ...identity,
          id: `in-${String(index)}`,
          role: 'tool-input',
          content: { index },
          call: { ...call, status: 'pending' },
        },
      }),
    );
    rows.push(
      logRow(rows.length, {
        type: 'message.appended',
        message: {
          ...identity,
          id: `out-${String(index)}`,
          role: 'tool-output',
          content,
          call: { ...call, status: 'completed' },
          isError: false,
        },
      }),
    );
  }
  rows.push(lifecycleRow(rows.length, 'completed'));
  const prefix = 24; // The first 11 calls are visible before call 12's progress.
  let projection = reduceChatProjection(initialChatProjection, {
    type: 'batch',
    answer: { status: 'batch', cursor: 0, nextCursor: prefix, endCursor: rows.length, events: rows.slice(0, prefix) },
  }).state;
  /* Live is the fold as the page shows it, batch by batch; reload is the fold of the whole log read at once (T4). */
  let live = selectTranscript(projection);
  projection = reduceChatProjection(projection, {
    type: 'live',
    event: {
      type: 'tool-output-update',
      chatId: testChatId('convergence'),
      runId: storedRunIdSchema.parse('run_1'),
      messageId: testMessageId('in-11'),
      contentIndex: 0,
      toolCallId: testToolCallId('call-11'),
      toolName: 'shell',
      output: 'early',
      isError: false,
    },
  }).state;
  live = selectTranscript(projection, live);
  for (let cursor = prefix; cursor < rows.length; cursor += size) {
    const events = rows.slice(cursor, cursor + size);
    projection = reduceChatProjection(projection, {
      type: 'batch',
      answer: { status: 'batch', cursor, nextCursor: cursor + events.length, endCursor: rows.length, events },
    }).state;
    live = selectTranscript(projection, live);
  }
  const restored = [
    ...selectTranscript(
      reduceChatProjection(initialChatProjection, {
        type: 'batch',
        answer: { status: 'batch', cursor: 0, nextCursor: rows.length, endCursor: rows.length, events: rows },
      }).state,
    ),
  ];
  const tools = (messages: readonly MyUIMessage[]) =>
    messages.flatMap((message) => message.parts).filter((part) => part.type === 'dynamic-tool');
  expect(tools(live)).toEqual(tools(restored));
  expect(new Set(tools(restored).map((part) => part.toolCallId)).size).toBe(55);
  expect(tools(restored).every((part) => part.state === 'output-available')).toBe(true);
  expect(tools(restored).filter((part) => part.toolName === 'applyPatch')).toHaveLength(9);
  const exported = serializeTranscript(restored, 'Recovered fixture');
  expect(exported.match(/<tool_call /gu)).toHaveLength(55);
  expect(exported.match(/"type": "diff"/gu)).toHaveLength(9);
  expect(exported).toContain('main.cs');
  expect(exported).toContain('main.geospec.ts');
  expect(exported).not.toMatch(/\[Pending\.\.\.\]|\[Streaming\.\.\.\]/u);
});

describe('serializeMessage', () => {
  describe('text parts', () => {
    it('serializes a single text part', () => {
      const message = baseMessage([{ type: 'text', text: 'Hello world' }]);
      expect(serializeMessage(message)).toBe('Hello world');
    });

    it('joins multiple text parts with double newline', () => {
      const message = baseMessage([
        { type: 'text', text: 'First' },
        { type: 'text', text: 'Second' },
      ]);
      expect(serializeMessage(message)).toBe('First\n\nSecond');
    });
  });

  describe('reasoning parts', () => {
    it('wraps reasoning in thinking tags', () => {
      const message = baseMessage([{ type: 'reasoning', text: 'Let me consider...' }]);
      expect(serializeMessage(message)).toBe('<thinking>\nLet me consider...\n</thinking>');
    });
  });

  describe('step-start parts', () => {
    it('omits step-start and produces no segment', () => {
      const message = baseMessage([{ type: 'step-start' }]);
      expect(serializeMessage(message)).toBe('');
    });

    it('omits step-start among other parts', () => {
      const message = baseMessage([
        { type: 'text', text: 'Before' },
        { type: 'step-start' },
        { type: 'text', text: 'After' },
      ]);
      expect(serializeMessage(message)).toBe('Before\n\nAfter');
    });
  });

  describe('file parts', () => {
    it('serializes file with filename', () => {
      const message = baseMessage([
        {
          type: 'file',
          url: 'data:image/png;base64,abc',
          mediaType: 'image/png',
          filename: 'screenshot.png',
        },
      ]);
      expect(serializeMessage(message)).toBe('[Attached file: screenshot.png (image/png)]');
    });

    it('serializes file without filename as image', () => {
      const message = baseMessage([
        {
          type: 'file',
          url: 'data:image/webp;base64,xyz',
          mediaType: 'image/webp',
        },
      ]);
      expect(serializeMessage(message)).toBe('[Attached image (image/webp)]');
    });
  });

  describe('source-url parts', () => {
    it('serializes as markdown link with title', () => {
      const message = baseMessage([
        {
          type: 'source-url',
          sourceId: 's1',
          url: 'https://example.com',
          title: 'Example',
        },
      ]);
      expect(serializeMessage(message)).toBe('[Example](https://example.com)');
    });

    it('falls back to url when title missing', () => {
      const message = baseMessage([{ type: 'source-url', sourceId: 's1', url: 'https://example.com' }]);
      expect(serializeMessage(message)).toBe('[https://example.com](https://example.com)');
    });
  });

  describe('source-document parts', () => {
    it('serializes document reference', () => {
      const message = baseMessage([
        {
          type: 'source-document',
          sourceId: 's1',
          mediaType: 'application/pdf',
          title: 'Doc',
        },
      ]);
      expect(serializeMessage(message)).toBe('[Document: Doc]');
    });
  });

  describe('data-usage parts', () => {
    it('serializes usage summary with model and tokens', () => {
      const message = baseMessage([
        {
          type: 'data-usage',
          data: {
            type: 'usage',
            id: 'u1',
            model: 'gpt-4',
            inputTokens: 10,
            outputTokens: 20,
            reasoningTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
          },
        },
      ]);
      expect(serializeMessage(message)).toBe('Model: gpt-4 | Tokens: 10 in / 0 cache read / 0 cache write / 20 out');
    });

    /* V6: an external turn's tokens are the vendor's own report, and Tau quotes
     * no price for them — it did not sell them. The agent is named instead. */
    it('names the external agent and quotes no Tau price for its usage', () => {
      const message = baseMessage([
        {
          type: 'data-usage',
          data: {
            type: 'usage',
            id: 'u1',
            agent: 'codex',
            model: 'gpt-5.3-codex',
            inputTokens: 1200,
            outputTokens: 300,
            reasoningTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
          },
        },
      ]);
      expect(serializeMessage(message)).toBe(
        'Agent: codex | Model: gpt-5.3-codex | Tokens: 1200 in / 0 cache read / 0 cache write / 300 out',
      );
    });

    /* B4 R2: an export names the funded operations whose receipts hold the
     * charge; it never quotes a locally multiplied amount. */
    it('names the funded Tau operations instead of quoting a price', () => {
      const message = baseMessage([
        {
          type: 'data-usage',
          data: {
            type: 'usage',
            id: 'u1',
            model: 'claude-3',
            inputTokens: 5,
            outputTokens: 15,
            reasoningTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            operationId: creditOperationIdSchema.parse('op_b'),
            attemptId: modelAttemptIdSchema.parse('att_1'),
            billingStatus: 'terminal',
          },
        },
        {
          type: 'data-usage',
          data: {
            type: 'usage',
            id: 'u2',
            model: 'claude-3',
            inputTokens: 1,
            outputTokens: 2,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            operationId: creditOperationIdSchema.parse('op_a'),
          },
        },
      ]);
      const serialized = serializeMessage(message);
      expect(serialized).toBe(
        'Model: claude-3 | Tokens: 6 in / 0 cache read / 0 cache write / 17 out | Tau operations: op_a, op_b',
      );
      expect(serialized).not.toContain('$');
    });

    it('aggregates multiple data-usage parts into one line with summed tokens', () => {
      const message = baseMessage([
        {
          type: 'data-usage',
          data: {
            type: 'usage',
            id: 'u1',
            model: 'gpt-4',
            inputTokens: 10,
            outputTokens: 20,
            reasoningTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
          },
        },
        {
          type: 'data-usage',
          data: {
            type: 'usage',
            id: 'u2',
            model: 'claude-3',
            inputTokens: 5,
            outputTokens: 15,
            reasoningTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
          },
        },
      ]);
      expect(serializeMessage(message)).toBe('Model: claude-3 | Tokens: 15 in / 0 cache read / 0 cache write / 35 out');
    });

    /* P3: input is the uncached count only. A cached turn's export must show the
     * cache reads and writes beside it, or a turn served from cache reads as a
     * dozen tokens of input. The counts are summed per field across parts. */
    it('separates uncached input, cache read, cache write and output', () => {
      const message = baseMessage([
        {
          type: 'data-usage',
          data: {
            type: 'usage',
            id: 'u1',
            model: 'claude-sonnet-4-5',
            inputTokens: 5,
            outputTokens: 4000,
            reasoningTokens: 0,
            cacheReadTokens: 100_000,
            cacheWriteTokens: 73_243,
            operationId: creditOperationIdSchema.parse('op_a'),
          },
        },
        {
          type: 'data-usage',
          data: {
            type: 'usage',
            id: 'u2',
            model: 'claude-sonnet-4-5',
            inputTokens: 7,
            outputTokens: 6969,
            reasoningTokens: 0,
            cacheReadTokens: 117_850,
            cacheWriteTokens: 0,
            operationId: creditOperationIdSchema.parse('op_a'),
          },
        },
      ]);
      expect(serializeMessage(message)).toBe(
        'Model: claude-sonnet-4-5 | Tokens: 12 in / 217850 cache read / 73243 cache write / 10969 out | Tau operations: op_a',
      );
    });
  });

  describe('machine tool parts', () => {
    it("keeps an old chat's object answer from get_machine readable", () => {
      const message = baseMessage([
        {
          type: 'tool-get_machine',
          toolCallId: 'c1',
          state: 'output-available',
          input: { machineId: machineIdSchema.parse('workshop-x1c') },
          // An answer recorded before get_machine answered in text.
          output: { name: 'Workshop X1C' } as unknown as string,
        },
      ]);
      expect(serializeMessage(message)).toContain('"name": "Workshop X1C"');
      expect(serializeMessage(message)).not.toContain('[object Object]');
    });
  });

  describe('dynamic-tool parts', () => {
    it('serializes input-streaming state', () => {
      const message = baseMessage([
        {
          type: 'dynamic-tool',
          toolName: 'unknown_tool',
          toolCallId: 'c1',
          state: 'input-streaming',
          input: { foo: 'bar' },
        },
      ]);
      expect(serializeMessage(message)).toBe(
        '<tool_call name="unknown_tool">\ninput:\n{\n  "foo": "bar"\n}\n</tool_call>\n<tool_result>\n[Streaming...]\n</tool_result>',
      );
    });

    it('serializes output-available state', () => {
      const message = baseMessage([
        {
          type: 'dynamic-tool',
          toolName: 'custom',
          toolCallId: 'c1',
          state: 'output-available',
          input: { x: 1 },
          output: 'Done',
        },
      ]);
      expect(serializeMessage(message)).toBe(
        '<tool_call name="custom">\ninput:\n{\n  "x": 1\n}\n</tool_call>\n<tool_result>\nDone\n</tool_result>',
      );
    });

    it('serializes output-error state', () => {
      const message = baseMessage([
        {
          type: 'dynamic-tool',
          toolName: 'custom',
          toolCallId: 'c1',
          state: 'output-error',
          input: {},
          errorText: 'Something failed',
        },
      ]);
      expect(serializeMessage(message)).toBe(
        '<tool_call name="custom">\ninput:\n{}\n</tool_call>\n<tool_result>\n[Error: Something failed]\n</tool_result>',
      );
    });
  });

  describe('tool parts', () => {
    it('serializes the arrange call keys and written record paths', () => {
      const message = baseMessage([
        {
          type: 'tool-arrange_workbench',
          toolCallId: 'arrange-1',
          state: 'output-available',
          input: { open: [{ kind: 'pane', pane: 'details' }], lanes: { workbench: true } },
          output: {
            status: 'written',
            revisions: [{ path: '.tau/workbench/layout.json', digest: 'missing', previousDigest: 'missing' }],
            visible: [{ kind: 'pane', pane: 'details' }],
          },
        },
      ]);
      expect(serializeMessage(message)).toBe(
        '<tool_call name="arrange_workbench">\narrange_workbench(open, lanes)\n</tool_call>\n<tool_result>\n-> .tau/workbench/layout.json\n</tool_result>',
      );
    });
    it('serializes the requested package edits and what was locked or refused', () => {
      const message = baseMessage([
        {
          type: 'tool-install_packages',
          toolCallId: 'install-1',
          state: 'output-available',
          input: { add: { alea: '^1.0.1', 'simplex-noise': '^9.0.0' }, remove: ['lodash'] },
          output: {
            manifestChanged: false,
            lockChanged: false,
            packages: [{ name: 'alea', version: '1.0.1', path: 'node_modules/alea' }],
            issues: [{ code: 'no-matching-version', name: 'simplex-noise', message: 'No published version matches.' }],
          },
        },
      ]);
      expect(serializeMessage(message)).toBe(
        '<tool_call name="install_packages">\nadd: alea@^1.0.1\nadd: simplex-noise@^9.0.0\nremove: lodash\n</tool_call>\n<tool_result>\nalea@1.0.1\nno-matching-version: No published version matches.\n</tool_result>',
      );
    });
    it('serializes the questions with lettered options and the answers with their source', () => {
      const message = baseMessage([
        {
          type: 'tool-ask_questions',
          toolCallId: 'ask-1',
          state: 'output-available',
          input: {
            chatId: testChatId('chat_a'),
            questions: [
              {
                id: 'form',
                header: 'Form',
                question: 'Which form?',
                options: [
                  { label: 'Ribbon', description: 'Prints without supports.' },
                  { label: 'Gem', description: 'Crisp facets.' },
                ],
              },
            ],
          },
          output: {
            status: 'defaulted',
            path: '.tau/chats/chat_a/questions.yaml',
            answers: [{ id: 'form', answer: 'Ribbon', source: 'recommended' }],
          },
        },
      ]);
      expect(serializeMessage(message)).toBe(
        '<tool_call name="ask_questions">\nWhich form?\n  A. Ribbon\n  B. Gem\n</tool_call>\n<tool_result>\nform: Ribbon (recommended, no reply)\n</tool_result>',
      );
    });
    it('serializes tool-web_search output-available', () => {
      const message = baseMessage([
        {
          type: 'tool-web_search',
          toolCallId: 'c1',
          state: 'output-available',
          input: { query: 'test' },
          output: [{ title: 'Result', url: 'https://a.com', content: 'Snippet' }],
        },
      ]);
      expect(serializeMessage(message)).toBe(
        '<tool_call name="web_search">\nquery: test\n</tool_call>\n<tool_result>\n- [Result](https://a.com)\n  Snippet\n</tool_result>',
      );
    });

    it('serializes tool-edit_file output-available', () => {
      const message = baseMessage([
        {
          type: 'tool-edit_file',
          toolCallId: 'c1',
          state: 'output-available',
          input: { targetFile: 'src/foo.ts', oldString: 'const x = 0;', newString: 'const x = 1;' },
          output: {
            diffStats: {
              linesAdded: 1,
              linesRemoved: 0,
              originalContent: '',
              modifiedContent: 'const x = 1;',
            },
          },
        },
      ]);
      expect(serializeMessage(message)).toBe(
        '<tool_call name="edit_file">\ntargetFile: src/foo.ts\nnewString: <12 chars>\n</tool_call>\n<tool_result>\n+1/-0 lines\n```\nconst x = 1;\n```\n</tool_result>',
      );
    });

    it('serializes tool-read_file output-available', () => {
      const message = baseMessage([
        {
          type: 'tool-read_file',
          toolCallId: 'c1',
          state: 'output-available',
          input: { targetFile: 'readme.md' },
          output: { content: 'Hello', totalLines: 1, startLine: 1, size: 5, contentKind: 'text' },
        },
      ]);
      expect(serializeMessage(message)).toBe(
        '<tool_call name="read_file">\ntargetFile: readme.md\n</tool_call>\n<tool_result>\nL1-L1\n```\nHello\n```\n</tool_result>',
      );
    });

    it('serializes a request_job for a finished program by its artifact', () => {
      const message = baseMessage([
        {
          type: 'tool-request_job',
          toolCallId: 'c1',
          state: 'output-error',
          input: { artifact: 'out/bracket.gcode', machineId: machineIdSchema.parse('router') },
          errorText: 'No machine',
        },
      ]);
      expect(serializeMessage(message)).toBe(
        '<tool_call name="request_job">\nartifact: out/bracket.gcode\nmachineId: router\n</tool_call>\n<tool_result>\n[Error: No machine]\n</tool_result>',
      );
    });

    it.each([
      { simulated: true, mark: ' (simulated)' },
      { simulated: false, mark: '' },
    ])('marks a request_job and check_job on a simulator: simulated $simulated', ({ simulated, mark }) => {
      const program = { name: 'part' };
      const message = baseMessage([
        {
          type: 'tool-request_job',
          toolCallId: 'c1',
          state: 'output-available',
          input: { artifact: 'out/part.gcode.3mf' },
          output: {
            job: {
              jobId: machineJobIdSchema.parse('job-1'),
              machineId: machineIdSchema.parse('x1c'),
              state: 'started',
              program,
            },
            machineName: 'Workshop X1C',
            simulated,
          },
        },
        {
          type: 'tool-check_job',
          toolCallId: 'c2',
          state: 'output-available',
          input: { artifact: 'out/part.gcode.3mf' },
          output: { status: 'ready', simulated, program },
        },
      ]);
      const text = serializeMessage(message);
      expect(text).toContain(`<tool_result>\npart on Workshop X1C${mark}: started\n</tool_result>`);
      expect(text).toContain(`<tool_result>\nready${mark}: part\n</tool_result>`);
    });

    it('serializes tool with output-error state', () => {
      const message = baseMessage([
        {
          type: 'tool-read_file',
          toolCallId: 'c1',
          state: 'output-error',
          input: { targetFile: 'missing.ts' },
          errorText: 'File not found',
        },
      ]);
      expect(serializeMessage(message)).toBe(
        '<tool_call name="read_file">\ntargetFile: missing.ts\n</tool_call>\n<tool_result>\n[Error: File not found]\n</tool_result>',
      );
    });

    it('serializes tool-use_skill without dumping the raw SKILL.md body', () => {
      const message = baseMessage([
        {
          type: 'tool-use_skill',
          toolCallId: 'c1',
          state: 'output-available',
          input: { skillName: 'woodworking', reason: 'Need joinery guidance' },
          output: {
            skillName: 'woodworking',
            resourceUri: 'file:.agents/skills/woodworking/SKILL.md',
            skillPath: '.agents/skills/woodworking/SKILL.md',
            baseDirectory: '.agents/skills/woodworking',
            source: 'user',
            fingerprint: 'woodhash',
            frontmatter: {},
            content: '# Full Woodworking Skill Body',
            supportingFiles: [],
          },
        },
      ]);

      const serialized = serializeMessage(message);
      expect(serialized).toBe(
        '<tool_call name="use_skill">\nskillName: woodworking\nreason: Need joinery guidance\n</tool_call>\n<tool_result>\nActivated skill: woodworking\npath: .agents/skills/woodworking/SKILL.md\nresource: file:.agents/skills/woodworking/SKILL.md\nsource: user\nfingerprint: woodhash\n</tool_result>',
      );
      expect(serialized).not.toContain('Full Woodworking Skill Body');
    });

    it('serializes tool-list_directory output-available', () => {
      const message = baseMessage([
        {
          type: 'tool-list_directory',
          toolCallId: 'c1',
          state: 'output-available',
          input: { path: '/' },
          output: {
            path: '/',
            entries: [
              { name: 'src', type: 'dir', size: 0 },
              { name: 'file.txt', type: 'file', size: 10, contentKind: 'text', lineCount: 1 },
            ],
          },
        },
      ]);
      expect(serializeMessage(message)).toBe(
        '<tool_call name="list_directory">\npath: /\n</tool_call>\n<tool_result>\nPath: /\n  [dir] src\n   file.txt (1 line, 10B)\n</tool_result>',
      );
    });

    it('serializes tool-glob_search output-available with enriched entries', () => {
      const message = baseMessage([
        {
          type: 'tool-glob_search',
          toolCallId: 'c1',
          state: 'output-available',
          input: { pattern: '**/*' },
          output: {
            files: ['src/main.ts', 'preview.glb'],
            entries: [
              { path: 'src/main.ts', size: 4096, contentKind: 'text', lineCount: 142 },
              { path: 'preview.glb', size: 1_363_149, contentKind: 'binary' },
            ],
            totalFiles: 2,
          },
        },
      ]);

      expect(serializeMessage(message)).toBe(
        '<tool_call name="glob_search">\npattern: **/*\n</tool_call>\n<tool_result>\nTotal: 2\nsrc/main.ts (142 lines, 4KB)\npreview.glb (binary, 1.3MB)\n</tool_result>',
      );
    });

    it('serializes a glob entry whose kind or line count was not measured by its size alone', () => {
      const message = baseMessage([
        {
          type: 'tool-glob_search',
          toolCallId: 'c1',
          state: 'output-available',
          input: { pattern: '**/*' },
          output: {
            files: ['big.log', 'huge.txt'],
            entries: [
              { path: 'big.log', size: 5_242_880 },
              { path: 'huge.txt', size: 2048, contentKind: 'text' },
            ],
            totalFiles: 2,
          },
        },
      ]);

      expect(serializeMessage(message)).toBe(
        '<tool_call name="glob_search">\npattern: **/*\n</tool_call>\n<tool_result>\nTotal: 2\nbig.log (5.0MB)\nhuge.txt (2KB)\n</tool_result>',
      );
    });

    it('serializes tool-grep output-available', () => {
      const message = baseMessage([
        {
          type: 'tool-grep',
          toolCallId: 'c1',
          state: 'output-available',
          input: { pattern: 'foo' },
          output: {
            matches: [{ file: 'a.ts', line: 1, content: 'foo' }],
            totalMatches: 1,
            appliedHeadLimit: 50,
            appliedOffset: 0,
          },
        },
      ]);
      expect(serializeMessage(message)).toBe(
        '<tool_call name="grep">\npattern: foo\n</tool_call>\n<tool_result>\nTotal: 1\na.ts:1: foo\n</tool_result>',
      );
    });

    it('serializes the files a grep could not search because their large object is pending', () => {
      const message = baseMessage([
        {
          type: 'tool-grep',
          toolCallId: 'c1',
          state: 'output-available',
          input: { pattern: 'foo' },
          output: {
            matches: [],
            totalMatches: 0,
            pendingFiles: ['models/part.step'],
            appliedHeadLimit: 50,
            appliedOffset: 0,
          },
        },
      ]);
      expect(serializeMessage(message)).toBe(
        '<tool_call name="grep">\npattern: foo\n</tool_call>\n<tool_result>\nTotal: 0\nNot searched (still downloading): models/part.step\n</tool_result>',
      );
    });

    it('serializes tool-grep context lines with ripgrep-style separators', () => {
      const message = baseMessage([
        {
          type: 'tool-grep',
          toolCallId: 'c1',
          state: 'output-available',
          input: { pattern: 'fn', context: 1 },
          output: {
            matches: [{ file: 'a.kcl', line: 2, content: 'fn box(', before: ['// Box.'], after: ['  w: number,'] }],
            totalMatches: 1,
            appliedHeadLimit: 50,
            appliedOffset: 0,
          },
        },
      ]);
      expect(serializeMessage(message)).toBe(
        '<tool_call name="grep">\npattern: fn\ncontext: 1\n</tool_call>\n<tool_result>\nTotal: 1\na.kcl-1- // Box.\na.kcl:2: fn box(\na.kcl-3-   w: number,\n</tool_result>',
      );
    });

    it('serializes a screenshot by the angles it asked for', () => {
      const message = baseMessage([
        {
          type: 'tool-screenshot',
          toolCallId: 'c1',
          state: 'output-available',
          input: { targetFile: 'main.scad', angles: ['front', 'top'] },
          output: {
            images: [
              { view: 'model', angle: 'front', dataUrl: 'data:image/webp;base64,AA==' },
              { view: 'model', angle: 'top', dataUrl: 'data:image/webp;base64,AA==' },
            ],
          },
        },
      ]);
      expect(serializeMessage(message)).toBe(
        '<tool_call name="screenshot">\nangles: front, top\n</tool_call>\n<tool_result>\nCaptured 2 image(s)\n</tool_result>',
      );
    });

    it('serializes tool-test_model output-available with [targetFile] prefix on each failure', () => {
      const message = baseMessage([
        {
          type: 'tool-test_model',
          toolCallId: 'c1',
          state: 'output-available',
          input: {},
          output: {
            passed: 2,
            total: 4,
            passes: [{ id: 'p1', requirement: 'r1', targetFile: 'main.scad' }],
            failures: [
              {
                id: 'f1',
                requirement: 'req-main',
                reason: 'main failed',
                suggestion: 'fix main',
                targetFile: 'main.scad',
              },
              {
                id: 'f2',
                requirement: 'req-lib',
                reason: 'lib failed',
                suggestion: 'fix lib',
                targetFile: 'lib/bracket.scad',
              },
            ],
          },
        },
      ]);
      expect(serializeMessage(message)).toBe(
        '<tool_call name="test_model">\n</tool_call>\n<tool_result>\nGeoSpec unqualified: 2 passed, 2 failed of 4. Failed: f1, f2.\n- FAIL [main.scad]: req-main\n  main failed\n  suggestion: fix main\n- FAIL [lib/bracket.scad]: req-lib\n  lib failed\n  suggestion: fix lib\n</tool_result>',
      );
    });

    it('serializes an inconclusive test_model row as undecided, never as a failure', () => {
      const message = baseMessage([
        {
          type: 'tool-test_model',
          toolCallId: 'c1',
          state: 'output-available',
          input: {},
          output: {
            passed: 1,
            total: 2,
            runStatus: 'inconclusive',
            passes: [{ id: 'p1', requirement: 'r1', targetFile: 'main.ts' }],
            failures: [
              {
                id: 'f1',
                requirement: 'no interference',
                reason: 'Continuous evidence needs 35.6 MiB; the analysis limit is 32 MiB.',
                suggestion: 'Not decided: report the claim as not decided.',
                status: 'inconclusive',
                category: 'analysis-limit',
                targetFile: 'main.ts',
              },
            ],
          },
        },
      ]);
      expect(serializeMessage(message)).toBe(
        '<tool_call name="test_model">\n</tool_call>\n<tool_result>\nGeoSpec inconclusive: 1 passed, 0 failed, 1 inconclusive of 2. Undecided: f1 (analysis-limit).\n- UNDECIDED (analysis-limit) [main.ts]: no interference\n  Continuous evidence needs 35.6 MiB; the analysis limit is 32 MiB.\n  suggestion: Not decided: report the claim as not decided.\n</tool_result>',
      );
    });

    it('serializes tool-evaluate_model output-available', () => {
      const message = baseMessage([
        {
          type: 'tool-evaluate_model',
          toolCallId: 'c1',
          state: 'output-available',
          input: { targetFile: 'main.kcl' },
          output: {
            status: 'error',
            kernelIssues: [{ message: 'Syntax error', code: 'RUNTIME', severity: 'error' }],
          },
        },
      ]);
      expect(serializeMessage(message)).toBe(
        '<tool_call name="evaluate_model">\ntargetFile: main.kcl\n</tool_call>\n<tool_result>\nStatus: error\nIssues:\n  - Syntax error\n</tool_result>',
      );
    });

    it.each<[string, NonNullable<EvaluateModelOutput['tessellation']>, string]>([
      [
        'a voxel kernel',
        { triangles: 1308, vertices: 656, elapsed: 41.6, voxelSize: 0.5, activeVoxels: 2846, memoryBytes: 1_296_848 },
        'Mesh: 1308 triangles, 656 vertices, 42 ms (voxelSize 0.5 mm, 2846 active voxels, 1296848 bytes)',
      ],
      ['a mesh kernel', { triangles: 12, vertices: 8, elapsed: 3 }, 'Mesh: 12 triangles, 8 vertices, 3 ms'],
      [
        'a preset render',
        {
          triangles: 4096,
          vertices: 2050,
          elapsed: 18,
          requested: 'high',
          linearTolerance: 0.06,
          angularTolerance: 12,
        },
        'Mesh: 4096 triangles, 2050 vertices, 18 ms\nResolution: requested high, linearTolerance 0.06 mm, angularTolerance 12°',
      ],
    ])('serializes the evaluate_model mesh cost of %s', (_kernel, tessellation, line) => {
      const message = baseMessage([
        {
          type: 'tool-evaluate_model',
          toolCallId: 'c1',
          state: 'output-available',
          input: { targetFile: 'main.ts' },
          output: { status: 'ready', tessellation },
        },
      ]);
      expect(serializeMessage(message)).toBe(
        `<tool_call name="evaluate_model">\ntargetFile: main.ts\n</tool_call>\n<tool_result>\nStatus: ready\n${line}\n</tool_result>`,
      );
    });

    it.each<[string, Pick<EvaluateModelOutput, 'build' | 'tessellation'>, string]>([
      [
        'a computed build and the meshes kept',
        {
          build: {
            reused: false,
            elapsed: 7735.4,
            operations: { reused: 412, computed: 108 },
            costliest: [
              { operation: 'Shape.fillet', elapsed: 2100.5, calls: 12 },
              { operation: 'Shape.cut', elapsed: 300, calls: 4 },
            ],
          },
          tessellation: { triangles: 12, vertices: 8, elapsed: 3, meshes: { reused: 30, computed: 4 } },
        },
        'Build: computed, 7735 ms; operations 412 reused, 108 computed; costliest Shape.fillet 2101 ms (12 calls), Shape.cut 300 ms (4 calls)\nMesh: 12 triangles, 8 vertices, 3 ms\nMeshes: 30 reused, 4 computed',
      ],
      ['a reused build', { build: { reused: true, elapsed: 6.2 } }, 'Build: reused, 6 ms'],
    ])('serializes the evaluate_model build report of %s', (_case, output, lines) => {
      const message = baseMessage([
        {
          type: 'tool-evaluate_model',
          toolCallId: 'c1',
          state: 'output-available',
          input: { targetFile: 'main.ts' },
          output: { status: 'ready', ...output },
        },
      ]);
      expect(serializeMessage(message)).toBe(
        `<tool_call name="evaluate_model">\ntargetFile: main.ts\n</tool_call>\n<tool_result>\nStatus: ready\n${lines}\n</tool_result>`,
      );
    });

    it('serializes the export_model validation of its files', () => {
      const message = baseMessage([
        {
          type: 'tool-export_model',
          toolCallId: 'c1',
          state: 'output-available',
          input: { targetFile: 'main.ts', to: 'glb' },
          output: {
            to: 'glb',
            exportId: 'glb',
            files: [
              {
                name: 'model.glb',
                artifactPath: '.tau/artifacts/c1__main.ts-glb/model.glb',
                mimeType: 'model/gltf-binary',
                byteLength: 10,
              },
            ],
            validation: { units: 'm', triangles: 12, watertight: true },
          },
        },
      ]);
      expect(serializeMessage(message)).toBe(
        '<tool_call name="export_model">\ntargetFile: main.ts\nto: glb\n</tool_call>\n<tool_result>\nto: glb\nexportId: glb\nmodel.glb: .tau/artifacts/c1__main.ts-glb/model.glb (model/gltf-binary, 10 bytes)\nValidation: units m, 12 triangles, watertight\n</tool_result>',
      );
    });

    it.each<[string, NonNullable<EvaluateModelOutput['mechanism']>, string]>([
      [
        'an admitted mechanism',
        { declared: true, admitted: true, links: 6, joints: 5, couplings: 4, animations: ['four-sun-turns'] },
        'Mechanism: 6 links, 5 joints, 4 couplings, animations four-sun-turns',
      ],
      [
        'a dropped mechanism',
        { declared: true, admitted: false, links: 0, joints: 0, couplings: 0, animations: [] },
        'Mechanism: declared, not admitted',
      ],
    ])('serializes the evaluate_model mechanism of %s', (_case, mechanism, line) => {
      const message = baseMessage([
        {
          type: 'tool-evaluate_model',
          toolCallId: 'c1',
          state: 'output-available',
          input: { targetFile: 'main.ts' },
          output: { status: 'ready', mechanism },
        },
      ]);
      expect(serializeMessage(message)).toBe(
        `<tool_call name="evaluate_model">\ntargetFile: main.ts\n</tool_call>\n<tool_result>\nStatus: ready\n${line}\n</tool_result>`,
      );
    });

    it('serializes tool in input-available state as Pending', () => {
      const message = baseMessage([
        {
          type: 'tool-read_file',
          toolCallId: 'c1',
          state: 'input-available',
          input: { targetFile: 'x.ts' },
        },
      ]);
      expect(serializeMessage(message)).toBe(
        '<tool_call name="read_file">\ntargetFile: x.ts\n</tool_call>\n<tool_result>\n[Pending...]\n</tool_result>',
      );
    });
  });

  describe('mixed parts', () => {
    it('serializes text, reasoning, and tool in order', () => {
      const message = baseMessage([
        { type: 'text', text: 'Here is the result.' },
        { type: 'reasoning', text: 'I looked it up.' },
        {
          type: 'tool-web_search',
          toolCallId: 'c1',
          state: 'output-available',
          input: { query: 'test' },
          output: [{ title: 'T', url: 'https://u', content: 'C' }],
        },
      ]);
      expect(serializeMessage(message)).toBe(
        'Here is the result.\n\n<thinking>\nI looked it up.\n</thinking>\n\n<tool_call name="web_search">\nquery: test\n</tool_call>\n<tool_result>\n- [T](https://u)\n  C\n</tool_result>',
      );
    });
  });
});

describe('serializeTranscript', () => {
  const originalTz = process.env.TZ;
  const header = `# Test Chat\n\n_Exported on 2/8/2026 at 23:29:19 GMT+13 from ${metaConfig.userAgent}_`;

  beforeAll(() => {
    process.env.TZ = 'Pacific/Auckland';
  });

  afterAll(() => {
    process.env.TZ = originalTz;
  });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-02-08T10:29:19Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns header only for empty array', () => {
    expect(serializeTranscript([], 'Test Chat')).toBe(header);
  });

  it('serializes single user message with bold role header', () => {
    const message: MyUIMessage = {
      id: 'msg-1',
      role: 'user',
      parts: [{ type: 'text', text: 'Hello' }],
      metadata: { createdAt: 0 },
    };
    expect(serializeTranscript([message], 'Test Chat')).toBe(`${header}\n\n---\n\n**User**\n\nHello\n`);
  });

  it('serializes single assistant message with bold role header', () => {
    const message = baseMessage([{ type: 'text', text: 'Hi there' }]);
    expect(serializeTranscript([message], 'Test Chat')).toBe(`${header}\n\n---\n\n**Assistant**\n\nHi there\n`);
  });

  it('serializes two messages separated by horizontal rules', () => {
    const userMessage: MyUIMessage = {
      id: 'msg-1',
      role: 'user',
      parts: [{ type: 'text', text: 'Hello' }],
      metadata: { createdAt: 0 },
    };
    const assistantMessage = baseMessage([{ type: 'text', text: 'Hi there' }]);
    expect(serializeTranscript([userMessage, assistantMessage], 'Test Chat')).toBe(
      `${header}\n\n---\n\n**User**\n\nHello\n\n---\n\n**Assistant**\n\nHi there\n`,
    );
  });

  it('emits role header only when message body is empty (e.g. step-start only)', () => {
    const message = baseMessage([{ type: 'step-start' }]);
    expect(serializeTranscript([message], 'Test Chat')).toBe(`${header}\n\n---\n\n**Assistant**\n`);
  });
});

describe('finalizeInterruptedToolParts', () => {
  afterEach(() => {
    clearLedger({ routeKey: 'wc_ledgercopy', chatId: testChatId('chat_finalize_test') });
  });

  it('returns the same reference when the last message is not an assistant message', () => {
    const userOnly: MyUIMessage[] = [
      { id: 'u', role: 'user', parts: [{ type: 'text', text: 'hi' }], metadata: { createdAt: 1 } },
    ];

    expect(finalizeInterruptedToolParts(userOnly, undefined, 'user_stop')).toBe(userOnly);
  });

  it.each<{
    cause: RequestTerminationCause;
    expectedCode: 'USER_INTERRUPTED' | 'CLIENT_DISCONNECTED' | 'STREAM_ERROR' | 'ORPHANED_TOOL_CALL';
    expectedMessage: string;
  }>([
    {
      cause: 'user_stop',
      expectedCode: 'USER_INTERRUPTED',
      expectedMessage: 'Interrupted by user.',
    },
    {
      cause: 'preempt',
      expectedCode: 'USER_INTERRUPTED',
      expectedMessage: 'Interrupted by user.',
    },
    {
      cause: 'disconnect',
      expectedCode: 'CLIENT_DISCONNECTED',
      expectedMessage: 'The network dropped while the tool was running.',
    },
    {
      cause: 'error',
      expectedCode: 'STREAM_ERROR',
      expectedMessage: 'The chat stream ended before this tool could finish.',
    },
    {
      cause: 'success',
      expectedCode: 'ORPHANED_TOOL_CALL',
      expectedMessage: 'The chat stream ended before this tool produced a result.',
    },
  ])(
    'demotes in-flight tools to the fallback error for cause $cause when ledger is unavailable',
    ({ cause, expectedCode, expectedMessage }) => {
      const messages: MyUIMessage[] = [
        {
          id: 'a',
          role: 'assistant',
          parts: [
            {
              type: 'tool-create_file',
              toolCallId: 'tc_x',
              state: 'input-available',
              input: { targetFile: 'z.scad', content: '//' },
            },
          ],
          metadata: { createdAt: 2 },
        },
      ];

      const next = finalizeInterruptedToolParts(
        messages,
        { routeKey: 'wc_ledgercopy', chatId: testChatId('chat_finalize_test') },
        cause,
      );

      expect(next).not.toBe(messages);
      const part = next.at(-1)!.parts[0]!;
      expect(part.type).toBe('tool-create_file');
      expect((part as { state: string }).state).toBe('output-error');

      expect(JSON.parse((part as { errorText: string }).errorText)).toEqual({
        errorCode: expectedCode,
        message: expectedMessage,
        toolCallId: 'tc_x',
        toolName: 'create_file',
      });
    },
  );

  it('upgrades interrupted parts to output-available when the ledger captured success', () => {
    recordRpcOutcome(
      { routeKey: 'wc_ledgercopy', chatId: testChatId('chat_finalize_test') },
      testToolCallId('tc_keep'),
      {
        kind: 'success',
        output: { wrote: true },
      },
    );

    const messages: MyUIMessage[] = [
      {
        id: 'a',
        role: 'assistant',
        parts: [
          {
            type: 'tool-create_file',
            toolCallId: 'tc_keep',
            state: 'input-available',
            input: { targetFile: 'z.scad', content: '//' },
          },
        ],
        metadata: { createdAt: 2 },
      },
    ];

    const next = finalizeInterruptedToolParts(
      messages,
      { routeKey: 'wc_ledgercopy', chatId: testChatId('chat_finalize_test') },
      'disconnect',
    );

    const part = next.at(-1)!.parts[0] as { state: string; output: unknown };
    expect(part.state).toBe('output-available');
    expect(part.output).toEqual({ wrote: true });
  });

  it('writes output-error using ledger codes when ledger captured failure', () => {
    recordRpcOutcome(
      { routeKey: 'wc_ledgercopy', chatId: testChatId('chat_finalize_test') },
      testToolCallId('tc_fail'),
      {
        kind: 'error',
        errorCode: 'IO_ERROR',
        message: 'broken',
      },
    );

    const messages: MyUIMessage[] = [
      {
        id: 'a',
        role: 'assistant',
        parts: [
          {
            type: 'tool-create_file',
            toolCallId: 'tc_fail',
            state: 'input-available',
            input: { targetFile: 'z.scad', content: '//' },
          },
        ],
        metadata: { createdAt: 2 },
      },
    ];

    const next = finalizeInterruptedToolParts(
      messages,
      { routeKey: 'wc_ledgercopy', chatId: testChatId('chat_finalize_test') },
      'error',
    );
    const { errorText } = next.at(-1)!.parts[0] as { errorText: string };
    expect(JSON.parse(errorText)).toMatchObject({
      errorCode: 'IO_ERROR',
      message: 'broken',
      toolName: 'create_file',
      toolCallId: 'tc_fail',
    });
  });

  // T2.6: chatId provided but no ledger entry → USER_INTERRUPTED preserved.
  it('falls through to USER_INTERRUPTED when chatId is provided but ledger has no entry', () => {
    const messages: MyUIMessage[] = [
      {
        id: 'a',
        role: 'assistant',
        parts: [
          {
            type: 'tool-create_file',
            toolCallId: 'tc_no_ledger',
            state: 'input-available',
            input: { targetFile: 'z.scad', content: '//' },
          },
        ],
        metadata: { createdAt: 2 },
      },
    ];

    const next = finalizeInterruptedToolParts(
      messages,
      { routeKey: 'wc_ledgercopy', chatId: testChatId('chat_finalize_test') },
      'user_stop',
    );

    expect(next).not.toBe(messages);
    const part = next.at(-1)!.parts[0] as { state: string; errorText: string };
    expect(part.state).toBe('output-error');
    expect(JSON.parse(part.errorText)).toMatchObject({
      errorCode: 'USER_INTERRUPTED',
      message: 'Interrupted by user.',
      toolCallId: 'tc_no_ledger',
      toolName: 'create_file',
    });
  });

  it('finalizes dynamic-tool input-available parts with their dynamic toolName', () => {
    const messages: MyUIMessage[] = [
      {
        id: 'a',
        role: 'assistant',
        parts: [
          {
            type: 'dynamic-tool',
            toolName: 'experimental_tool',
            toolCallId: 'tc_dynamic',
            state: 'input-available',
            input: { draft: true },
          },
        ],
        metadata: { createdAt: 2 },
      },
    ];

    const next = finalizeInterruptedToolParts(messages, undefined, 'user_stop');

    expect(next).not.toBe(messages);
    const part = next.at(-1)!.parts[0] as { state: string; errorText: string; input: unknown };
    expect(part.state).toBe('output-error');
    expect(part.input).toEqual({ draft: true });
    expect(JSON.parse(part.errorText)).toEqual({
      errorCode: 'USER_INTERRUPTED',
      message: 'Interrupted by user.',
      toolCallId: 'tc_dynamic',
      toolName: 'experimental_tool',
    });
  });
});

describe('hasDraftContent', () => {
  const commented = (text: string): MessageAnnotations => ({
    version: 1,
    comments: [{ number: 1, text, model: { point: [0, 0, 0] } }],
    images: [],
  });

  it('should count a comment with words as content, with no text or picture', () => {
    expect(hasDraftContent({ text: '', attachments: [], annotations: commented('Too thin here') })).toBe(true);
  });

  it('should not count a comment without words, which is left behind at send', () => {
    expect(hasDraftContent({ text: '  ', attachments: [], annotations: commented('  ') })).toBe(false);
    expect(hasDraftContent({ text: '', attachments: [], annotations: undefined })).toBe(false);
  });

  it('should count words or an attachment as before', () => {
    expect(hasDraftContent({ text: 'Hi', attachments: [], annotations: undefined })).toBe(true);
    expect(hasDraftContent({ text: '', attachments: [{}], annotations: undefined })).toBe(true);
  });
});

describe('buildUserMessage', () => {
  // P38: the one user-message builder; the data-URL builders it replaced are gone.
  it('should be the only user-message builder the module exports', async () => {
    const exported = Object.keys(await import('#utils/chat.utils.js'));
    expect(exported).toContain('buildUserMessage');
    expect(exported).not.toContain('createMessage');
    expect(exported).not.toContain('extractMimeTypeFromDataUrl');
  });

  const imageHash = 'a'.repeat(64);
  const documentHash = 'b'.repeat(64);

  it('should put each attachment reference ahead of the trimmed text', () => {
    const message = buildUserMessage({
      text: '  model the bracket  ',
      attachments: [
        storedRef({ hash: imageHash, mediaType: 'image/jpeg' }),
        storedRef({ hash: documentHash, mediaType: 'application/pdf', filename: 'bracket-spec.pdf' }),
      ],
    });

    expect(message).toMatchObject({ id: expect.stringMatching(/^msg_/u) as unknown, role: 'user' });
    expect(message.metadata).toMatchObject({ status: 'pending', createdAt: expect.any(Number) as unknown });
    expect(message.parts).toEqual([
      { type: 'file', mediaType: 'image/jpeg', url: `attachments/${imageHash}.jpg` },
      {
        type: 'file',
        mediaType: 'application/pdf',
        filename: 'bracket-spec.pdf',
        url: `attachments/${documentHash}.pdf`,
      },
      { type: 'text', text: 'model the bracket' },
    ]);
  });

  it('should carry the byte length only when the reference knows it (P29)', () => {
    const message = buildUserMessage({
      text: '',
      attachments: [storedRef({ hash: imageHash, mediaType: 'image/png', byteLength: 42 })],
    });

    expect(message.parts).toEqual([
      {
        type: 'file',
        mediaType: 'image/png',
        url: `attachments/${imageHash}.png`,
        providerMetadata: { common: { byteLength: 42 } },
      },
    ]);
  });

  it('should omit an empty text part and give every message its own id', () => {
    const first = buildUserMessage({ text: '   ' });
    const second = buildUserMessage({ text: 'x' });

    expect(first.parts).toEqual([]);
    expect(first.id).not.toBe(second.id);
  });

  describe('geometry references', () => {
    const picked = {
      resource: { kind: 'workspace-file', path: 'gears/main.ts', revision: 'hash-1' },
      target: {
        kind: 'component',
        componentId: 'component:sun_gear',
        selector: 'node/3',
        label: 'Sun gear',
        componentKind: 'part',
      },
    } as const;

    it('should carry the chip reference for each token in the text, and a bare one for a typed token', () => {
      const message = buildUserMessage({
        text: 'Widen @cad[gears/main.ts#component:sun_gear] and @cad[b.ts#x], again @cad[gears/main.ts#component:sun_gear]',
        references: [picked],
      });
      expect(message.metadata?.references).toEqual([
        picked,
        {
          resource: { kind: 'workspace-file', path: 'b.ts' },
          target: { kind: 'component', componentId: 'x', label: 'x', componentKind: 'unknown' },
        },
      ]);
    });

    it('should drop a chip reference whose token left the text, and stamp nothing without tokens', () => {
      expect(buildUserMessage({ text: 'Plain text', references: [picked] }).metadata).not.toHaveProperty('references');
    });

    describe('when a message is edited', () => {
      const original = {
        ...buildUserMessage({ text: 'Widen @cad[gears/main.ts#component:sun_gear]', references: [picked] }),
        id: 'msg_original',
      };

      it("should drop the original's references when the edit removes their tokens", () => {
        const edited = buildEditedUserMessage(original, { text: 'Widen the plate instead' });
        expect(edited.id).toBe('msg_original');
        expect(edited.metadata).not.toHaveProperty('references');
      });

      it("should keep the original's reference for a token the edit kept, and add a token the edit typed", () => {
        const edited = buildEditedUserMessage(original, {
          text: 'Widen @cad[gears/main.ts#component:sun_gear] and @cad[b.ts#x]',
        });
        expect(edited.metadata?.references).toEqual([
          picked,
          {
            resource: { kind: 'workspace-file', path: 'b.ts' },
            target: { kind: 'component', componentId: 'x', label: 'x', componentKind: 'unknown' },
          },
        ]);
      });

      it("should prefer the edit composer's chip over the original's reference for the same token", () => {
        const repicked = { ...picked, resource: { ...picked.resource, revision: 'hash-2' } };
        const edited = buildEditedUserMessage(original, {
          text: 'Widen @cad[gears/main.ts#component:sun_gear]',
          references: [repicked],
        });
        expect(edited.metadata?.references).toEqual([repicked]);
      });
    });
  });
});

describe('stampMessageCreatedAt', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should stamp createdAt on an assistant message that lacks it', () => {
    vi.spyOn(Date, 'now').mockReturnValue(1000);
    const messages: MyUIMessage[] = [{ id: 'a', role: 'assistant', parts: [{ type: 'text', text: 'reply' }] }];

    const stamped = stampMessageCreatedAt(messages);

    expect(stamped[0]?.metadata?.createdAt).toBe(1000);
    expect(stamped).not.toBe(messages); // A mutation returns a fresh array.
  });

  it('should stamp createdAt on a user message that lacks it (defense in depth, R5)', () => {
    vi.spyOn(Date, 'now').mockReturnValue(1500);
    const messages: MyUIMessage[] = [{ id: 'u', role: 'user', parts: [{ type: 'text', text: 'prompt' }] }];

    const stamped = stampMessageCreatedAt(messages);

    expect(stamped[0]?.metadata?.createdAt).toBe(1500);
    expect(stamped).not.toBe(messages);
  });

  it('should return the same reference when every message is already stamped', () => {
    vi.spyOn(Date, 'now').mockReturnValue(2000);
    const messages: MyUIMessage[] = [
      { id: 'u', role: 'user', parts: [{ type: 'text', text: 'prompt' }], metadata: { createdAt: 5 } },
      { id: 'a', role: 'assistant', parts: [{ type: 'text', text: 'reply' }], metadata: { createdAt: 7 } },
    ];

    const result = stampMessageCreatedAt(messages);

    expect(result).toBe(messages); // No-op → original reference.
    expect(result[0]?.metadata?.createdAt).toBe(5); // User untouched.
    expect(result[1]?.metadata?.createdAt).toBe(7); // Existing assistant stamp not overwritten.
  });

  it('should be idempotent and stable across re-persists even as the clock advances', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(3000);
    const messages: MyUIMessage[] = [{ id: 'a', role: 'assistant', parts: [{ type: 'text', text: 'reply' }] }];

    const first = stampMessageCreatedAt(messages);
    now.mockReturnValue(9999); // Clock advances before the next persist.
    const second = stampMessageCreatedAt(first);

    expect(first[0]?.metadata?.createdAt).toBe(3000);
    expect(second).toBe(first); // Second persist is a no-op.
    expect(second[0]?.metadata?.createdAt).toBe(3000); // Value never changes.
  });

  it('should preserve existing metadata (status) when stamping createdAt', () => {
    vi.spyOn(Date, 'now').mockReturnValue(4000);
    const messages: MyUIMessage[] = [
      { id: 'a', role: 'assistant', parts: [{ type: 'text', text: 'reply' }], metadata: { status: 'success' } },
    ];

    const stamped = stampMessageCreatedAt(messages);

    expect(stamped[0]?.metadata).toEqual({ status: 'success', createdAt: 4000 });
  });
});

it('exports an unregistered static tool through generic recorded-data serialization', () => {
  const part = {
    type: 'tool-unregistered_operation',
    toolCallId: 'unknown',
    state: 'output-available',
    input: { note: 'Recorded input' },
    output: 'Recorded output',
  } as unknown as MyUIMessage['parts'][number];
  const transcript = serializeMessage(baseMessage([part]));
  expect(transcript).toContain('<tool_call name="unregistered_operation">');
  expect(transcript).toContain('Recorded input');
  expect(transcript).toContain('Recorded output');
});
