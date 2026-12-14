import { describe, expect, it, vi } from 'vitest';
import type { Api, Model } from '@earendil-works/pi-ai';
import {
  createTurnContextSnapshot,
  normalizeLatexDelimiters,
  pinnedSkillsBlock,
  skillsUpdateMessageId,
  trimToolResultContext,
} from '#harness/cad-middleware.js';
import { toPiToolContent } from '#harness/tools.js';
import { MessageIdentities, piMessageToProvider, providerMessageToPi } from '#harness/session-record.js';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { chatStateMessage } from '#log/event-types.js';
import type { JsonObject, UserProviderMessage } from '#log/event-types.js';
import { testChatId, testMessageId } from '#test/wire-ids.fixture.js';

const model: Model<Api> = {
  id: 'stub',
  name: 'stub',
  api: 'openai-responses',
  provider: 'stub',
  baseUrl: '',
  reasoning: false,
  input: ['text'],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 8192,
  maxTokens: 1024,
};

/**
 * What the transport sends for a trimmed history: the session serialises each
 * message to its durable envelope (`providerHistory`) and the gateway transport
 * rebuilds pi content from that envelope on every request (`piContextFor`).
 */
const onTheWire = (messages: readonly AgentMessage[]): AgentMessage[] => {
  const identities = new MessageIdentities(() => 'id');
  return trimToolResultContext(messages).map((message) => {
    const provider = piMessageToProvider(message, identities);
    if (provider.role === 'tool-input') {
      throw new TypeError('A tool result never serialises to tool input.');
    }
    return providerMessageToPi(provider, model, identities);
  });
};

describe('ToolResultTrimmer', () => {
  it('should preserve run qualification and retained evidence references through provider replay', () => {
    const content = {
      failures: [],
      passes: [{ requirement: 'individual pass' }],
      passed: 1,
      total: 2,
      runStatus: 'inconclusive',
      lineageStatus: 'mixed',
      accounting: { selected: 2, completed: 1, notRun: 1, discoveryComplete: false },
      tests: [
        { id: 'spec:0', status: 'passed' },
        { id: 'spec:1', status: 'not-run' },
      ],
      fullResult: {
        path: '.tau/artifacts/call-1__geospec-json/result.json',
        sha256: 'a'.repeat(64),
        byteLength: 1024,
        mimeType: 'application/json',
      },
      omittedPasses: 3,
      omittedLineage: 1,
    };
    const [sent] = onTheWire([
      {
        role: 'toolResult',
        toolCallId: 'call-1',
        toolName: 'test_model',
        content: [{ type: 'text', text: JSON.stringify(content) }],
        details: { content, isError: false, substituted: false },
        isError: false,
        timestamp: 0,
      },
    ]);
    const text = sent?.role === 'toolResult' && sent.content[0]?.type === 'text' ? sent.content[0].text : '';
    const { passes, ...expected } = content;
    expect(passes).toHaveLength(1);
    expect(JSON.parse(text)).toStrictEqual(expected);
  });
  it('keeps test failures and total while dropping redundant pass payloads', () => {
    const content = { failures: [{ targetFile: 'main.ts', message: 'bad' }], passes: [{ huge: 'x' }], total: 2 };
    const [trimmed] = trimToolResultContext([
      {
        role: 'toolResult',
        toolCallId: 'call-1',
        toolName: 'test_model',
        content: [{ type: 'text', text: JSON.stringify(content) }],
        details: { content, isError: false, substituted: false },
        isError: false,
        timestamp: 0,
      },
    ]);

    expect(trimmed?.role === 'toolResult' ? trimmed.content : undefined).toEqual([
      { type: 'text', text: '{"failures":[{"targetFile":"main.ts","message":"bad"}],"total":2}' },
    ]);
  });

  // WP-11 item 2: every step sends the whole history; a recorded result is trimmed once in its life.
  it('should trim a recorded result once and give every later step the same message', () => {
    const content = { failures: [], passes: [{ huge: 'x' }], total: 1 };
    const result: Parameters<typeof trimToolResultContext>[0][number] = {
      role: 'toolResult',
      toolCallId: 'call-1',
      toolName: 'test_model',
      content: [{ type: 'text', text: JSON.stringify(content) }],
      details: { content, isError: false, substituted: false },
      isError: false,
      timestamp: 0,
    };
    const parse = vi.spyOn(JSON, 'parse');

    const [first] = trimToolResultContext([result]);
    const parsedOnce = parse.mock.calls.length;
    const [second] = trimToolResultContext([result]);

    expect(second).toBe(first);
    expect(parse.mock.calls.length).toBe(parsedOnce);
    parse.mockRestore();
  });

  it('keeps the source revision a trimmed verdict was computed from (R4)', () => {
    const sourceRevision = { entry: 'main.ts', files: { 'main.ts': `sha256:${'a'.repeat(64)}` } };
    const content = {
      status: 'error',
      kernelIssues: [{ code: 'RUNTIME', message: 'boom', severity: 'error' }],
      sourceRevision,
    };
    const [trimmed] = trimToolResultContext([
      {
        role: 'toolResult',
        toolCallId: 'call-1',
        toolName: 'evaluate_model',
        content: [{ type: 'text', text: JSON.stringify(content) }],
        details: { content, isError: false, substituted: false },
        isError: false,
        timestamp: 0,
      },
    ]);

    const text = trimmed?.role === 'toolResult' && trimmed.content[0]?.type === 'text' ? trimmed.content[0].text : '';
    expect(JSON.parse(text)).toMatchObject({ status: 'error', sourceRevision });
  });

  describe('verdict results (EV-1)', () => {
    const recorded = (toolName: string, content: JsonObject): AgentMessage => ({
      role: 'toolResult',
      toolCallId: 'call-1',
      toolName,
      content: [{ type: 'text', text: JSON.stringify(content) }],
      details: { content, isError: false, substituted: false },
      isError: false,
      timestamp: 0,
    });
    const sentText = (message: AgentMessage | undefined): string =>
      message?.role === 'toolResult' && message.content[0]?.type === 'text' ? message.content[0].text : '';
    const sent = (message: AgentMessage | undefined): JsonObject => JSON.parse(sentText(message)) as JsonObject;
    const digest = `sha256:${'a'.repeat(64)}`;
    const sourceRevision = { entry: 'main.ts', files: { 'main.ts': digest } };

    /** A ready 40 mm cube with a 10 mm hole, as `evaluate_model` records it. */
    const readyCube = {
      status: 'ready',
      sourceRevision,
      projectRoot: '/projects/cube',
      views: ['default', 'section'],
      instances: { default: [{ id: 'body', title: 'Body' }] },
      exports: { glb: 'glb', step: 'step', stl: 'stl' },
      build: { kernel: 'replicad', duration: 412, cache: 'miss', stages: [{ name: 'evaluate', duration: 300 }] },
      tessellation: { linearDeflection: 0.1, angularDeflection: 0.5, adaptivity: 0 },
      summary: {
        bounds: { min: [-20, -20, -20], max: [20, 20, 20], size: [40, 40, 40] },
        parts: 1,
        triangles: 284,
        vertices: 142,
        units: 'mm',
      },
      mechanism: { declared: false, admitted: false, links: 0, joints: 0, couplings: 0, animations: [] },
    };

    it('should keep the summary, mechanism, views and exports of an evaluate_model result', () => {
      const [trimmed] = trimToolResultContext([recorded('evaluate_model', readyCube)]);

      expect(sent(trimmed)).toEqual({
        status: 'ready',
        sourceRevision,
        views: readyCube.views,
        exports: readyCube.exports,
        summary: readyCube.summary,
        mechanism: readyCube.mechanism,
      });
    });

    it('should still strip build, tessellation, instances and projectRoot from an evaluate_model result', () => {
      const [trimmed] = trimToolResultContext([recorded('evaluate_model', readyCube)]);

      const view = sent(trimmed);
      for (const stripped of ['build', 'tessellation', 'instances', 'projectRoot']) {
        expect(view).not.toHaveProperty(stripped);
      }
    });

    it('should keep requested capabilities under the detail bound and say when they exceed it', () => {
      const capabilities = {
        views: { section: { title: 'Section', description: 'A cut through the model.' } },
        exports: { step: { title: 'STEP' } },
        targets: ['step', 'stl'],
      };
      const oversized = { ...capabilities, targets: Array.from({ length: 900 }, (_, index) => `target-${index}`) };

      const [kept] = trimToolResultContext([recorded('evaluate_model', { ...readyCube, capabilities })]);
      const [cut] = trimToolResultContext([recorded('evaluate_model', { ...readyCube, capabilities: oversized })]);
      const [absent] = trimToolResultContext([recorded('evaluate_model', readyCube)]);

      expect(sent(kept)['capabilities']).toEqual(capabilities);
      expect(sent(cut)['capabilities']).toEqual({ _trimmed: true, reason: 'capabilities exceeded 6000 characters' });
      expect(sent(cut)['summary']).toEqual(readyCube.summary);
      expect(sent(absent)).not.toHaveProperty('capabilities');
    });

    const assertion = (label: string) => ({
      label,
      status: 'passed',
      expected: { kind: 'volume', value: 60_073.45, tolerance: 1 },
      measured: { value: 60_073.4518, unit: 'mm3' },
      evidence: { subjectHash: 'f'.repeat(64), toleranceMm: 0.001 },
    });
    const testRow = (requirement: string) => ({
      id: `main.geospec.ts:cube > ${requirement}`,
      requirement: `cube > ${requirement}`,
      targetFile: 'main.geospec.ts',
      status: 'passed',
      ordinal: 1,
      assertions: [assertion('volume'), assertion('bounds')],
    });
    const requirements = ['is 40 mm on each side', 'has a 10 mm through hole', 'is one solid'];
    /** A three-test run that passed, as `test_model` records it. */
    const passingRun = {
      failures: [],
      passes: requirements.map((requirement) => ({
        id: `main.geospec.ts:cube > ${requirement}`,
        requirement: `cube > ${requirement}`,
        targetFile: 'main.geospec.ts',
      })),
      passed: 3,
      total: 3,
      runStatus: 'passed',
      accounting: {
        requestedFiles: ['main.geospec.ts'],
        discovered: 3,
        selected: 3,
        completed: 3,
        passed: 3,
        failed: 0,
        inconclusive: 0,
        unsupported: 0,
        notRun: 0,
        skipped: 0,
      },
      lineageStatus: 'complete',
      lineage: [
        {
          file: 'main.geospec.ts',
          lineage: {
            status: 'complete',
            modules: [{ path: 'main.geospec.ts', digest }],
            loads: [{ file: 'main.ts', format: 'glb', digest, consumedSources: [{ path: 'main.ts', digest }] }],
          },
        },
      ],
      tests: requirements.map((requirement) => testRow(requirement)),
      sourceRevisions: [sourceRevision],
      projectRoot: '/projects/cube',
      engine: {
        name: 'geospec-engine',
        version: '0.9.0',
        protocol: 3,
        numericProfile: 'f64-strict',
        qualification: 'experimental',
      },
      fullResult: { path: '.tau/results/test-model/call-1.json', bytes: 18_422 },
      manifestRefusal: 'tau.json is not a valid manifest: kernels must be an object.',
    };

    it('should compact a test_model run that passed to its verdict, counts and provenance', () => {
      const [trimmed] = trimToolResultContext([recorded('test_model', passingRun)]);

      const view = sent(trimmed);
      expect(view).not.toHaveProperty('passes');
      expect(view).not.toHaveProperty('lineage');
      expect(view['tests']).toEqual(passingRun.tests.map(({ assertions: _assertions, ...row }) => row));
      for (const kept of [
        'failures',
        'passed',
        'total',
        'runStatus',
        'accounting',
        'sourceRevisions',
        'engine',
        'fullResult',
        'manifestRefusal',
        'lineageStatus',
      ] as const) {
        expect(view[kept]).toEqual(passingRun[kept]);
      }
      const timedOut = { ...passingRun, timeout: { budget: 60_000, elapsed: 60_001 } };
      expect(sent(trimToolResultContext([recorded('test_model', timedOut)])[0])['timeout']).toEqual(timedOut.timeout);
    });

    it.each(['failed', 'inconclusive', 'unsupported', 'not-run', undefined])(
      'should leave the lineage and assertions of a run whose status is %s',
      (runStatus) => {
        const { runStatus: _passed, ...unqualified } = passingRun;
        const run = runStatus === undefined ? unqualified : { ...passingRun, runStatus };

        const view = sent(trimToolResultContext([recorded('test_model', run)])[0]);

        expect(view).not.toHaveProperty('passes');
        expect(view['lineage']).toEqual(passingRun.lineage);
        expect(view['tests']).toEqual(passingRun.tests);
      },
    );

    it('should leave a run that says it passed but lists a failure as it is', () => {
      const run = { ...passingRun, failures: [{ id: 'x', requirement: 'x', targetFile: 'main.geospec.ts' }] };

      const view = sent(trimToolResultContext([recorded('test_model', run)])[0]);

      expect(view['lineage']).toEqual(passingRun.lineage);
      expect(view['tests']).toEqual(passingRun.tests);
    });

    it.each([
      ['evaluate_model', readyCube],
      ['test_model', passingRun],
    ])('should trim an already trimmed %s result to the same content', (toolName, content) => {
      const [once] = trimToolResultContext([recorded(toolName, content)]);

      const [twice] = trimToolResultContext([recorded(toolName, sent(once))]);

      expect(sentText(twice)).toBe(sentText(once));
    });

    it('should bring a ready cube verdict and a passing three-test run under their size targets', () => {
      const evaluated = sentText(trimToolResultContext([recorded('evaluate_model', readyCube)])[0]);
      const tested = sentText(trimToolResultContext([recorded('test_model', passingRun)])[0]);

      expect({
        recorded: { evaluated: JSON.stringify(readyCube).length, tested: JSON.stringify(passingRun).length },
        sent: { evaluated: evaluated.length, tested: tested.length },
      }).toEqual({ recorded: { evaluated: 731, tested: 3593 }, sent: { evaluated: 460, tested: 1181 } });
      // Before EV-1 the same fixtures were sent as 149 characters (status and provenance: no bounds, no part count)
      // and 3,204 (only `passes` dropped). The fixtures are hand-built to the output schemas, not captured turns.
      expect(tested.length).toBeLessThan(1500);
    });
  });

  it('should keep every capture whole, whichever is newest, and send text instead only to a model without images', () => {
    // Built the way the tool records it, so the trimmer sees what pi sees.
    const capture = (toolCallId: string, view: string): AgentMessage => {
      const content = { success: true, images: [{ view, dataUrl: 'data:image/webp;base64,AAAA' }] };
      return {
        role: 'toolResult',
        toolCallId,
        toolName: 'screenshot',
        content: toPiToolContent(content),
        details: { content, isError: false, substituted: false },
        isError: false,
        timestamp: 0,
      };
    };
    const captures = [capture('call-1', 'top'), capture('call-2', 'isometric')];

    const [older, newest] = trimToolResultContext(captures);

    // Untouched: `toPiToolContent` already built the blocks, and a newer capture never rewrites an older one (I1).
    expect(older).toBe(captures[0]);
    expect(newest).toBe(captures[1]);

    // A model that cannot take images loses both, on every step alike, which is the point of the gate.
    const textOnly = trimToolResultContext(captures, { allowImageBlocks: false });
    expect(
      textOnly.every(
        (message) => message.role === 'toolResult' && message.content.every((block) => block.type === 'text'),
      ),
    ).toBe(true);
    expect(textOnly[0]?.role === 'toolResult' ? textOnly[0].content.at(-1) : undefined).toEqual({
      type: 'text',
      text: '[screenshot image omitted: this model takes no image input]',
    });
  });

  describe('on the wire', () => {
    const capture = (toolCallId: string): AgentMessage => {
      const content = { success: true, images: [{ view: 'top', dataUrl: 'data:image/webp;base64,AAAA' }] };
      return {
        role: 'toolResult',
        toolCallId,
        toolName: 'screenshot',
        content: toPiToolContent(content),
        details: { content, isError: false, substituted: false },
        isError: false,
        timestamp: 0,
      };
    };
    const imageCount = (message: AgentMessage | undefined): number =>
      message?.role === 'toolResult' ? message.content.filter((block) => block.type === 'image').length : -1;

    it('should send every capture as image blocks', () => {
      const [older, newest] = onTheWire([capture('call-1'), capture('call-2')]);

      expect(imageCount(older)).toBe(1);
      expect(imageCount(newest)).toBe(1);
    });

    it('should send the trimmed structured result, not the durable one', () => {
      const content = { failures: [{ targetFile: 'main.ts', message: 'bad' }], passes: [{ huge: 'x' }], total: 2 };
      const [sent] = onTheWire([
        {
          role: 'toolResult',
          toolCallId: 'call-1',
          toolName: 'test_model',
          content: [{ type: 'text', text: JSON.stringify(content) }],
          details: { content, isError: false, substituted: false },
          isError: false,
          timestamp: 0,
        },
      ]);

      expect(sent?.role === 'toolResult' ? sent.content : undefined).toEqual([
        { type: 'text', text: '{"failures":[{"targetFile":"main.ts","message":"bad"}],"total":2}' },
      ]);
    });

    it('should leave an already trimmed history as it is', () => {
      const once = trimToolResultContext([capture('call-1'), capture('call-2')]);

      expect(trimToolResultContext(once)).toEqual(once);
    });
  });
});

describe('normalizeLatexDelimiters', () => {
  it('should return text without those delimiters unchanged', () => {
    expect(normalizeLatexDelimiters('plain $x$ text')).toBe('plain $x$ text');
  });

  it('should rewrite inline and display delimiters and leave code spans alone', () => {
    expect(normalizeLatexDelimiters('\\(x\\) and `\\(code\\)` then \\[y\\]')).toBe('$x$ and `\\(code\\)` then $$y$$');
  });
});

describe('ClientContext', () => {
  it('adds the skills catalogue to the system prompt and carries memory as a context message', async () => {
    const context = await createTurnContextSnapshot({
      chatId: testChatId('chat-1'),
      systemPrompt: 'static',
      clientContext: {
        skills: [{ name: 'brep', description: 'Build native BRep geometry' }],
        memory: { 'AGENTS.md': 'Use millimetres.' },
      },
    });

    expect(context.systemPrompt).toContain('**brep**');
    expect(context.systemPrompt).toContain('**How to Use Skills (Progressive Disclosure):**');
    expect(context.initialMessages[0]?.role).toBe('user');
    expect(JSON.stringify(context.initialMessages)).toContain('Use millimetres.');
    expect(JSON.stringify(context.initialMessages)).toContain(String.raw`<agent_memory>\nAGENTS.md\nUse millimetres.`);
  });

  /* Operator ruling U4: the reminder describes the file; when to update it is the agent's judgement. */
  it('describes the instruction file without telling the agent when to write to it', async () => {
    const context = await createTurnContextSnapshot({
      chatId: testChatId('chat-1'),
      systemPrompt: 'static',
      clientContext: { memory: { 'AGENTS.md': 'Use millimetres.' } },
    });

    const reminder = JSON.stringify(context.initialMessages);
    expect(reminder).toContain("the project's instruction file as it reads now");
    expect(reminder).not.toContain('<memory_guidelines>');
    expect(reminder).not.toMatch(/\bmust\b|IMMEDIATE|MAIN PRIORIT/u);
  });
});

describe('RecentSkills', () => {
  it('evicts stale fingerprints and restores exact current skill content after compaction', async () => {
    const remove = vi.fn(async () => undefined);
    const context = await createTurnContextSnapshot({
      chatId: testChatId('chat-1'),
      systemPrompt: 'static',
      recentSkills: {
        load: async () => [
          { skillName: 'fresh', resourceUri: 'skill://fresh', fingerprint: 'a', content: 'fresh body' },
          { skillName: 'stale', resourceUri: 'skill://stale', fingerprint: 'old', content: 'stale body' },
        ],
        remove,
      },
      clientContext: {
        skills: [
          { name: 'fresh', description: 'fresh', fingerprint: 'a' },
          { name: 'stale', description: 'stale', fingerprint: 'new' },
        ],
      },
    });

    expect(JSON.stringify(context.postCompactionMessages)).toContain('fresh body');
    expect(JSON.stringify(context.initialMessages)).not.toContain('fresh body');
    expect(JSON.stringify(context.postCompactionMessages)).not.toContain('stale body');
    expect(remove).toHaveBeenCalledWith('chat-1', 'stale');
  });

  it('evicts stored content when the current listing has no comparable fingerprint', async () => {
    const remove = vi.fn(async () => undefined);
    const context = await createTurnContextSnapshot({
      chatId: testChatId('chat-1'),
      systemPrompt: 'static',
      recentSkills: {
        load: async () => [{ skillName: 'unversioned', resourceUri: 'skill://old', content: 'stale body' }],
        remove,
      },
      clientContext: { skills: [{ name: 'unversioned', description: 'current listing' }] },
    });

    expect(JSON.stringify(context.postCompactionMessages)).not.toContain('stale body');
    expect(context.postCompactionMessages.some((message) => message.id.startsWith('tau:recent-skills'))).toBe(false);
    expect(remove).toHaveBeenCalledWith('chat-1', 'unversioned');
  });
});

describe('TurnContextSnapshot skills pin', () => {
  const blocks = [
    { type: 'text', text: 'static', cacheControl: { type: 'ephemeral' } },
    { type: 'text', text: 'dynamic' },
  ] as const;
  const brep = { name: 'brep', description: 'Build native BRep geometry', fingerprint: 'a' };
  const gears = { name: 'gears', description: 'Involute gears', fingerprint: 'b' };
  type Snapshot = Awaited<ReturnType<typeof createTurnContextSnapshot>>;
  /** The turn after `previous`, whose request history carries every earlier context's messages. */
  const snapshot = async (
    skills: ReadonlyArray<typeof brep> | undefined,
    ...previous: readonly Snapshot[]
  ): Promise<Snapshot> => {
    const carried = previous
      .flatMap((context) => context.initialMessages)
      .findLast((message) => message.id === skillsUpdateMessageId);
    return createTurnContextSnapshot({
      chatId: testChatId('chat-1'),
      systemPrompt: 'static\n\ndynamic',
      systemPromptBlocks: blocks,
      clientContext: skills === undefined ? undefined : { skills },
      previousContext: previous.at(-1),
      carriedSkillsNote: typeof carried?.content === 'string' ? carried.content : undefined,
    });
  };

  it("should keep the first turn's skills block byte for byte when the catalog changes, and note the change", async () => {
    const first = await snapshot([brep]);
    const second = await snapshot([brep, gears], first);
    expect(second.systemPromptBlocks).toEqual(first.systemPromptBlocks);
    expect(second.systemPrompt).toBe(first.systemPrompt);
    const note = second.initialMessages.find((message) => message.id === skillsUpdateMessageId);
    expect(note?.content).toContain('**gears**');
    expect(second.postCompactionMessages.some((message) => message.id === skillsUpdateMessageId)).toBe(true);
  });

  it('should keep a chat that began without a catalog free of a skills block, and carry the catalog as a note', async () => {
    const first = await snapshot(undefined);
    const second = await snapshot([brep], first);
    expect(pinnedSkillsBlock(first)).toBeUndefined();
    expect(second.systemPromptBlocks).toEqual(first.systemPromptBlocks);
    expect(second.initialMessages.find((message) => message.id === skillsUpdateMessageId)?.content).toContain(
      '**brep**',
    );
  });

  it('should add no note while the catalog matches the pinned block', async () => {
    const first = await snapshot([brep]);
    const second = await snapshot([brep], first);
    expect(second.systemPromptBlocks).toEqual(first.systemPromptBlocks);
    expect(second.initialMessages.some((message) => message.id === skillsUpdateMessageId)).toBe(false);
  });

  /* SK-1: the workflow names two skills a task needs, so the block allows activating them together. */
  it('should say that the skills a task needs may be activated together, and only those', async () => {
    const block = pinnedSkillsBlock(await snapshot([brep]));
    expect(block).toContain(
      'Activate the skills a task needs, together in one response when it needs more than one. Do not activate skills the task does not need.',
    );
    expect(block).not.toContain("Don't activate all skills upfront");
    expect(block).toContain('**Project Skills**: `.agents/skills/`');
  });

  /* The block is pinned per chat, so a chat that began under earlier wording keeps it. Its catalog is the same one,
   * and a reworded block is not a changed catalog. */
  it('should keep a block pinned under earlier wording and add no note while its catalog is unchanged', async () => {
    const current = await snapshot([brep]);
    const earlier: Snapshot = {
      ...current,
      systemPromptBlocks: current.systemPromptBlocks?.map((block) =>
        block.text.startsWith('\n## Skills System\n')
          ? {
              ...block,
              text: block.text
                .replace('**Project Skills**', '**Skills Skills**')
                .replace(
                  /Activate the skills a task needs.*$/su,
                  "Only activate a skill when you're about to perform that task. Don't activate all skills upfront.",
                ),
            }
          : block,
      ),
    };
    expect(pinnedSkillsBlock(earlier)).not.toBe(pinnedSkillsBlock(current));

    const next = await snapshot([brep], earlier);
    expect(pinnedSkillsBlock(next)).toBe(pinnedSkillsBlock(earlier));
    expect(next.initialMessages.some((message) => message.id === skillsUpdateMessageId)).toBe(false);

    const changed = await snapshot([brep, gears], earlier);
    expect(pinnedSkillsBlock(changed)).toBe(pinnedSkillsBlock(earlier));
    expect(changed.initialMessages.find((message) => message.id === skillsUpdateMessageId)?.content).toContain(
      '**gears**',
    );
  });

  it('should note a catalog change once: the turn after it carries no note of its own', async () => {
    const first = await snapshot([brep]);
    const second = await snapshot([brep, gears], first);
    const third = await snapshot([brep, gears], first, second);
    expect(second.initialMessages.some((message) => message.id === skillsUpdateMessageId)).toBe(true);
    expect(third.systemPromptBlocks).toEqual(first.systemPromptBlocks);
    expect(third.initialMessages.some((message) => message.id === skillsUpdateMessageId)).toBe(false);
    expect(third.postCompactionMessages.some((message) => message.id === skillsUpdateMessageId)).toBe(false);
  });

  it('should note a reversion to the pinned catalog once', async () => {
    const first = await snapshot([brep]);
    const second = await snapshot([brep, gears], first);
    const third = await snapshot([brep], first, second);
    const fourth = await snapshot([brep], first, second, third);
    const note = third.initialMessages.find((message) => message.id === skillsUpdateMessageId);
    expect(note?.content).toContain('**brep**');
    expect(note?.content).not.toContain('**gears**');
    expect(fourth.initialMessages.some((message) => message.id === skillsUpdateMessageId)).toBe(false);
  });

  it('should carry the catalog of a chat that began without one as a note once, not on every turn', async () => {
    const first = await snapshot(undefined);
    const second = await snapshot([brep], first);
    const third = await snapshot([brep], first, second);
    expect(second.initialMessages.some((message) => message.id === skillsUpdateMessageId)).toBe(true);
    expect(third.initialMessages.some((message) => message.id === skillsUpdateMessageId)).toBe(false);
  });

  it('should pin the catalog in string-prompt form too', async () => {
    const first = await createTurnContextSnapshot({
      chatId: testChatId('chat-1'),
      systemPrompt: 'static',
      clientContext: { skills: [brep] },
    });
    const second = await createTurnContextSnapshot({
      chatId: testChatId('chat-1'),
      systemPrompt: 'static',
      clientContext: { skills: [gears] },
      previousContext: first,
    });
    expect(pinnedSkillsBlock(first)).toContain('**brep**');
    expect(second.systemPrompt).toBe(first.systemPrompt);
    expect(second.initialMessages.find((message) => message.id === skillsUpdateMessageId)?.content).toContain(
      '**gears**',
    );
  });
});

describe('TurnContextSnapshot state note', () => {
  const workspace: UserProviderMessage = {
    id: testMessageId('tau:snapshot-context:run-1'),
    role: 'user',
    content: 'workspace',
  };
  const plan = chatStateMessage({ text: 'plan mode', isDefault: false });
  const defaults = chatStateMessage({ text: 'defaults', isDefault: true });
  const contents = (messages: readonly UserProviderMessage[]): unknown[] => messages.map((message) => message.content);

  it.each([
    {
      when: 'a change the history does not carry',
      note: plan,
      initial: ['workspace', 'plan mode'],
      after: ['workspace', 'plan mode'],
    },
    {
      when: 'a note the history already carries',
      note: plan,
      carried: 'plan mode',
      initial: ['workspace'],
      after: ['workspace', 'plan mode'],
    },
    {
      when: 'a change from another note',
      note: plan,
      carried: 'testing off',
      initial: ['workspace', 'plan mode'],
      after: ['workspace', 'plan mode'],
    },
    {
      when: 'the defaults in a chat that carries no note',
      note: defaults,
      initial: ['workspace'],
      after: ['workspace'],
    },
    {
      when: 'a return to the defaults',
      note: defaults,
      carried: 'plan mode',
      initial: ['workspace', 'defaults'],
      after: ['workspace', 'defaults'],
    },
    {
      when: 'the defaults already said',
      note: defaults,
      carried: 'defaults',
      initial: ['workspace'],
      after: ['workspace'],
    },
  ])('should handle $when', async ({ note, carried, initial, after }) => {
    const context = await createTurnContextSnapshot({
      chatId: testChatId('chat-1'),
      systemPrompt: 'static',
      contextMessages: [note, workspace],
      carriedStateNote: carried,
    });
    /* The note closes the block, next to the person's message, wherever the client put it. */
    expect(contents(context.initialMessages)).toEqual(initial);
    expect(contents(context.postCompactionMessages)).toEqual(after);
  });
});
