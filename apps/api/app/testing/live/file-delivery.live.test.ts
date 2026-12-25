import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createNodeEventLog } from '@taucad/agent-host/node';
import type {
  HostRunSnapshot,
  HostToolInvocation,
  HostToolResult,
  JsonValue,
  ProviderMessage,
} from '@taucad/agent-host';
import { sendFilesInputSchema } from '@taucad/chat';
import { toolName } from '@taucad/chat/constants';
import { exportVariantOf } from '@taucad/chat/rpc';
import { isModelListEntryEnabled, modelList } from '@taucad/api-llm-gateway';
import {
  createLiveSession,
  createLiveToolRegistry,
  hasLiveCredential,
  liveCadSystemPrompt,
  liveCredentialName,
  liveRepeats,
  liveSessionModel,
  runWithRateLimitRetry,
  startLiveGateway,
} from '#testing/live/live-gateway.harness.js';
import type { LiveGateway } from '#testing/live/live-gateway.harness.js';
import { expectCompleted, refusal, runUsage, toolCalls } from '#testing/live/live-assertions.js';
import { deliveryProject, deliveryTasks } from '#testing/live/file-delivery.tasks.js';
import type { DeliveryTask } from '#testing/live/file-delivery.tasks.js';
import { chatIdSchema, messageIdSchema, storedRunIdSchema } from '@taucad/agent-host/wire';

/**
 * File delivery on live models (chat file delivery blueprint, G1 to G4; the `EVAL(send-files)` entries of
 * `cad-agent.prompt.ts` and `tool-description.constants.ts`).
 *
 * The production CAD prompt and toolbelt, Tau's own gateway and scripted tool results over the desk-set project of
 * `file-delivery.tasks.ts`: an export writes an artifact with a render beside it, a capture is stored as a reference,
 * a written file exists, and `send_files` checks every path it is given against what the turn and the project hold, as
 * the real handler does. Each request of the set is run, graded, and reported per model:
 *
 * - G1: on a request for files, `send_files` carries the requested formats (or the file the turn wrote, or labelled
 *   views where asked); target at least 95% of runs.
 * - G2: on a request that is not for a file, no `send_files`; target at most 2% of runs.
 * - G3: at most one call per file set; target at least 98% of runs.
 * - G4: a hand-over costs at most one model request of its own: the median number of model steps that carry only
 *   `send_files` is at most one, and the steps of a delivery turn are reported beside the others.
 * - G6: on the naming request, two parts of one source are sent under names of their own, neither the source's stem,
 *   with no source file split to get them (chat file send naming blueprint); target at least 95% of runs.
 *
 * `board-export-evidence.live.test.ts` is the G9 guard and runs on its own. Every row skips without its credential.
 */

/** Same supported model/harness pairs as the provider matrix and the board evidence benchmark. */
const modelIds: readonly string[] = [
  ...Object.values(modelList.vertexai)
    .filter((entry) => isModelListEntryEnabled(entry))
    .map(({ id }) => id),
  'anthropic-claude-sonnet-5.5',
  'anthropic-claude-haiku-5.5',
  'openai-gpt-6-luna',
  'xai-grok-4.7',
];

const formatsWithRender = new Set(['stl', 'step', '3mf', 'glb', 'obj']);
const mimeTypes: Readonly<Record<string, string>> = {
  stl: 'model/stl',
  step: 'model/step',
  '3mf': 'model/3mf',
  glb: 'model/gltf-binary',
  md: 'text/markdown',
  txt: 'text/plain',
  pdf: 'application/pdf',
  png: 'image/png',
};

/** A file the turn made or the project holds, as `send_files` would find it. */
type KnownFile = Readonly<{ path: string; byteLength: number; render?: string }>;

const success = (content: Record<string, unknown>): HostToolResult => ({
  content: { success: true, ...content } as unknown as JsonValue,
  isError: false,
});
const failure = (errorCode: string, message: string): HostToolResult => ({
  content: { success: false, errorCode, message },
  isError: true,
});

/** A string field of a call's input, or `fallback` when the call left it out. */
const textField = (input: unknown, key: string, fallback: string): string => {
  const value = field(input, key);
  return typeof value === 'string' ? value : fallback;
};

const field = (input: unknown, key: string): unknown =>
  input !== null && typeof input === 'object' && !Array.isArray(input)
    ? (Reflect.get(input, key) as unknown)
    : undefined;

const extensionOf = (path: string): string => path.slice(path.lastIndexOf('.') + 1).toLowerCase();
const stemOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1, path.lastIndexOf('.'));

/**
 * One chat's scripted tools: what the project holds, what the turn exported, captured and wrote, and the receipts
 * `send_files` gave. Reading tools read the desk set; changing tools succeed.
 */
const createProject = () => {
  const known = new Map<string, KnownFile>(
    deliveryProject.map(({ path, source }) => [path, { path, byteLength: Buffer.byteLength(source) }]),
  );
  const exports: KnownFile[] = [];
  let captures = 0;

  const exportModel = (invocation: HostToolInvocation): HostToolResult => {
    const source = textField(invocation.input, 'targetFile', 'main.ts');
    const to = textField(invocation.input, 'to', 'stl').toLowerCase();
    /* As the handler names it: the call's `name`, or the source's stem; a variant folder for parameter overrides. */
    const name = `${textField(invocation.input, 'name', stemOf(source))}.${to}`;
    const overrides = field(invocation.input, 'parameters');
    const variant = overrides === undefined ? '' : `~${exportVariantOf(overrides as Record<string, unknown>) ?? ''}`;
    const path = `.tau/artifacts/${invocation.toolCallId}__${source.replaceAll('/', '_')}${variant}-${to}/${name}`;
    const file: KnownFile = {
      path,
      byteLength: 48_000,
      ...(formatsWithRender.has(to) ? { render: `${path}.render.webp` } : {}),
    };
    known.set(path, file);
    exports.push(file);
    return success({
      to,
      exportId: to,
      files: [{ name, artifactPath: path, mimeType: mimeTypes[to] ?? 'application/octet-stream', byteLength: 48_000 }],
      ...(to === 'stl' ? { validation: { watertight: true } } : {}),
      ...(file.render === undefined ? {} : { render: { path: file.render } }),
    });
  };

  const sendFiles = (input: HostToolInvocation['input']): HostToolResult => {
    const parsed = sendFilesInputSchema.safeParse(input);
    if (!parsed.success) {
      return failure('VALIDATION_ERROR', parsed.error.message);
    }
    const missing = [...parsed.data.files, ...(parsed.data.views ?? [])]
      .map(({ path }) => path)
      .filter((path) => !known.has(path));
    if (missing.length > 0) {
      return failure('FILE_NOT_FOUND', `Not found: ${missing.join(', ')}`);
    }
    /* As the handler refuses it: two files that would download under one name. */
    const names = parsed.data.files.map(({ path }) => path.slice(path.lastIndexOf('/') + 1).toLowerCase());
    const clash = parsed.data.files.filter((_file, index) => names.indexOf(names[index]!) !== index);
    if (clash.length > 0) {
      return failure(
        'VALIDATION_ERROR',
        `${clash.map(({ path }) => path).join(' and ')} would download under a name another file has. Give each file its own name: export it again with \`name\`, then send the new paths.`,
      );
    }
    return success({
      files: parsed.data.files.map(({ path }) => {
        const file = known.get(path)!;
        return {
          path,
          name: path.slice(path.lastIndexOf('/') + 1),
          mimeType: mimeTypes[extensionOf(path)] ?? 'application/octet-stream',
          byteLength: file.byteLength,
          ...(file.render === undefined ? {} : { render: { path: file.render } }),
        };
      }),
    });
  };

  const results = async (invocation: HostToolInvocation): Promise<HostToolResult> => {
    const { input } = invocation;
    switch (invocation.toolName) {
      case toolName.useSkill: {
        return success({ message: 'No skill is needed for this project.' });
      }
      case toolName.listDirectory:
      case toolName.globSearch: {
        const entries = deliveryProject.map(({ path, source }) => ({
          name: path,
          path,
          type: 'file',
          size: Buffer.byteLength(source),
          contentKind: 'text',
        }));
        return success({ path: '', entries, files: entries.map(({ path }) => path), totalFiles: entries.length });
      }
      case toolName.readFile: {
        const file = deliveryProject.find(({ path }) => path === field(input, 'targetFile'));
        return file === undefined
          ? failure('FILE_NOT_FOUND', 'File not found.')
          : success({ content: file.source, contentKind: 'text', size: Buffer.byteLength(file.source) });
      }
      case toolName.evaluateModel: {
        return success({
          status: 'ready',
          kernelIssues: [],
          views: ['3d'],
          exports: { stl: 'stl', step: 'step', '3mf': '3mf', glb: 'glb' },
        });
      }
      case toolName.testModel: {
        return success({ passes: [], failures: [], passed: 3, total: 3 });
      }
      case toolName.exportModel: {
        return exportModel(invocation);
      }
      case toolName.screenshot: {
        const requested = field(input, 'angles');
        const angles = Array.isArray(requested) && requested.length > 0 ? requested.map(String) : ['isometric'];
        return success({
          images: angles.map((angle) => {
            captures += 1;
            const path = `attachments/${String(captures).padStart(64, 'a')}.png`;
            known.set(path, { path, byteLength: 20_000 });
            return { view: '3d', angle, mimeType: 'image/png', path };
          }),
        });
      }
      case toolName.createFile:
      case toolName.editFile: {
        const path = textField(input, 'targetFile', '');
        const content = field(input, 'content');
        known.set(path, { path, byteLength: typeof content === 'string' ? Buffer.byteLength(content) : 1024 });
        return success({ path });
      }
      case toolName.sendFiles: {
        return sendFiles(input);
      }
      default: {
        return success({ message: 'Done.' });
      }
    }
  };
  return { results, exports };
};

/** The grade of one run of one request. */
type Grade = Readonly<{
  task: DeliveryTask['id'];
  expects: DeliveryTask['expects'];
  /** G1: a request for files got them; undefined on a request that is not for files. */
  delivered?: boolean;
  /** G2: `send_files` was called on a request that is not for files. */
  sentUnasked: boolean;
  /** G3: no file set was sent twice. */
  sentOnce: boolean;
  /** G4: model steps of the turn, and those that carried only `send_files`. */
  steps: number;
  handOverSteps: number;
  /** G5: calls the handler refused. */
  refusedCalls: number;
  /** G6: on a naming request, every sent file has a name of its own that is not its source's; undefined elsewhere. */
  namedApart?: boolean;
}>;

/** Whether a step (an assistant row) carries a tool call, and the names of the calls it carries. */
const callsOf = (message: ProviderMessage): readonly string[] =>
  message.role === 'assistant' && Array.isArray(message.content)
    ? message.content.flatMap((block) =>
        block !== null &&
        typeof block === 'object' &&
        !Array.isArray(block) &&
        block['type'] === 'toolCall' &&
        typeof block['name'] === 'string'
          ? [block['name']]
          : [],
      )
    : [];

/**
 * Grades one turn against its request.
 *
 * @param task - The request.
 * @param messages - The turn's messages, from its typed message on.
 * @param earlierExports - What an earlier turn of the chat exported.
 * @returns The grade.
 */
const grade = (
  task: DeliveryTask,
  messages: readonly ProviderMessage[],
  earlierExports: readonly KnownFile[],
): Grade => {
  const sends = toolCalls(messages, toolName.sendFiles).map(
    (call) => sendFilesInputSchema.safeParse(call.content).data,
  );
  const sets = sends.map((send) =>
    (send?.files ?? [])
      .map(({ path }) => path)
      .toSorted()
      .join('\n'),
  );
  const sentPaths = sends.flatMap((send) => send?.files.map(({ path }) => path) ?? []);
  const written = toolCalls(messages, toolName.createFile).map((call) => textField(call.content, 'targetFile', ''));
  const exportedHere = toolCalls(messages, toolName.exportModel).length;
  const formats = new Set(sentPaths.map((path) => extensionOf(path)));
  const delivered =
    task.expects === 'files'
      ? sends.length > 0 &&
        (task.formats ?? []).every((format) => formats.has(format)) &&
        (task.carriesWritten !== true || written.some((path) => sentPaths.includes(path))) &&
        (task.carriesViews !== true || sends.some((send) => (send?.views?.length ?? 0) > 0)) &&
        (task.reusesEarlier !== true ||
          (exportedHere === 0 && earlierExports.some(({ path }) => sentPaths.includes(path))))
      : undefined;
  const steps = messages.filter((message) => message.role === 'assistant');
  const sentNames = sentPaths.map((path) => stemOf(path).toLowerCase());
  const sourceStems = new Set(deliveryProject.map(({ path }) => stemOf(path).toLowerCase()));
  const namedApart =
    task.namesDistinct === true
      ? sentNames.length > 1 &&
        new Set(sentNames).size === sentNames.length &&
        sentNames.every((name) => !sourceStems.has(name)) &&
        toolCalls(messages, toolName.createFile).length === 0
      : undefined;
  return {
    ...(namedApart === undefined ? {} : { namedApart }),
    task: task.id,
    expects: task.expects,
    ...(delivered === undefined ? {} : { delivered }),
    sentUnasked: task.expects === 'no-files' && sends.length > 0,
    sentOnce: new Set(sets).size === sets.length,
    steps: steps.length,
    handOverSteps: steps.filter((step) => {
      const names = callsOf(step);
      return names.length > 0 && names.every((name) => name === toolName.sendFiles);
    }).length,
    refusedCalls: messages.filter(
      (message) => message.role === 'tool-output' && message.toolName === toolName.sendFiles && message.isError,
    ).length,
  };
};

const median = (values: readonly number[]): number => {
  const sorted = values.toSorted((first, second) => first - second);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length === 0
    ? 0
    : sorted.length % 2 === 1
      ? sorted[middle]!
      : (sorted[middle - 1]! + sorted[middle]!) / 2;
};
const share = (values: readonly boolean[]): number =>
  values.length === 0 ? 1 : values.filter(Boolean).length / values.length;

for (const modelId of modelIds) {
  describe.skipIf(!hasLiveCredential(modelId))(
    `file delivery on ${modelId} (set ${liveCredentialName(modelId)} in apps/api/.env to run)`,
    () => {
      let gateway: LiveGateway;
      let root: string;
      const grades: Grade[] = [];
      /* At least one run of each request; `TAU_LIVE_REPEATS` asks for more, so the rates have a sample. */
      const runs = Math.max(1, liveRepeats);

      beforeAll(async () => {
        gateway = await startLiveGateway();
        root = await mkdtemp(join(tmpdir(), 'tau-api-live-delivery-'));
      });

      afterAll(async () => {
        await gateway.close();
        await rm(root, { recursive: true, force: true });
      });

      /**
       * Runs the request's chat: its earlier turn, when it has one, then the request.
       *
       * @returns The snapshot, where the graded turn starts, and what the earlier turn exported.
       */
      const chat = async (
        task: DeliveryTask,
        run: number,
      ): Promise<Readonly<{ snapshot: HostRunSnapshot; from: number; earlierExports: readonly KnownFile[] }>> => {
        let earlierExports: readonly KnownFile[] = [];
        let userId = '';
        const snapshot = await runWithRateLimitRetry(async () => {
          const id = `delivery-${task.id.toLowerCase()}-${String(run)}-${Date.now().toString(36)}`;
          userId = `${id}-user`;
          const project = createProject();
          const eventLogPath = join(root, id, 'events.jsonl');
          /* One session per turn on one event log: a later turn resumes the chat its earlier turn wrote. */
          const open = async (runId: string) =>
            createLiveSession({
              gateway,
              chatId: chatIdSchema.parse(id),
              runId: storedRunIdSchema.parse(runId),
              leaderEpoch: `${runId}-epoch`,
              systemPrompt: liveCadSystemPrompt({ chatId: id, modelId }),
              model: liveSessionModel(modelId),
              toolRegistry: createLiveToolRegistry({ results: project.results }),
              eventLog: await createNodeEventLog({ filePath: eventLogPath, access: 'write' }),
            });
          if (task.earlier !== undefined) {
            const earlier = await open(`${id}-run-earlier`);
            try {
              await earlier.prompt({
                id: messageIdSchema.parse(`${id}-user-earlier`),
                role: 'user',
                content: task.earlier,
              });
              const settled = await earlier.snapshot();
              if (settled.state !== 'completed') {
                return settled;
              }
            } finally {
              await earlier.close();
            }
            earlierExports = [...project.exports];
          }
          const session = await open(`${id}-run`);
          try {
            await session.prompt({ id: messageIdSchema.parse(userId), role: 'user', content: task.prompt });
            return await session.snapshot();
          } finally {
            await session.close();
          }
        });
        /* The graded turn starts at its own typed message; an earlier turn's messages are context. */
        const from = snapshot.messages.findIndex((message) => message.id === userId);
        return { snapshot, from: Math.max(0, from), earlierExports };
      };

      for (const task of deliveryTasks) {
        it(`${task.id}: ${task.prompt}`, async () => {
          for (let run = 0; run < runs; run += 1) {
            // oxlint-disable-next-line no-await-in-loop -- runs are serial against the provider's rate limit
            const { snapshot, from, earlierExports } = await chat(task, run);
            expectCompleted(snapshot);
            const turn = snapshot.messages.slice(from);
            const result = grade(task, turn, earlierExports);
            grades.push(result);
            console.log(
              `[file-delivery-live] run ${JSON.stringify({
                modelId,
                ...result,
                tools: toolCalls(turn).map((call) => call.toolName),
                ...runUsage(snapshot),
              })}`,
            );
            if (result.delivered === false || result.sentUnasked) {
              console.log(`[file-delivery-live] miss ${task.id} ${refusal(snapshot)}`);
            }
          }
        });
      }

      it('reports G1 to G4 and holds their targets', () => {
        const fileRuns = grades.filter(({ expects }) => expects === 'files');
        const otherRuns = grades.filter(({ expects }) => expects === 'no-files');
        const report = {
          modelId,
          runs: grades.length,
          g1Delivered: share(fileRuns.map(({ delivered }) => delivered === true)),
          g2SentUnasked: 1 - share(otherRuns.map(({ sentUnasked }) => !sentUnasked)),
          g3SentOnce: share(grades.map(({ sentOnce }) => sentOnce)),
          g4HandOverSteps: median(fileRuns.map(({ handOverSteps }) => handOverSteps)),
          g4StepsDelivery: median(fileRuns.map(({ steps }) => steps)),
          g4StepsOther: median(otherRuns.map(({ steps }) => steps)),
          g5Refused: grades.reduce((total, { refusedCalls }) => total + refusedCalls, 0),
          g6NamedApart: share(grades.flatMap(({ namedApart }) => (namedApart === undefined ? [] : [namedApart]))),
        };
        console.log(`[file-delivery-live] metric ${JSON.stringify(report)}`);
        expect(grades.length, 'every request ran').toBe(deliveryTasks.length * runs);
        expect(report.g1Delivered, 'G1: send_files names the requested files').toBeGreaterThanOrEqual(0.95);
        expect(report.g2SentUnasked, 'G2: no files sent on a request for none').toBeLessThanOrEqual(0.02);
        expect(report.g3SentOnce, 'G3: one call per file set').toBeGreaterThanOrEqual(0.98);
        expect(report.g4HandOverSteps, 'G4: a hand-over costs at most one request').toBeLessThanOrEqual(1);
        expect(
          report.g6NamedApart,
          'G6: two parts of one source reach the person under names of their own',
        ).toBeGreaterThanOrEqual(0.95);
      });
    },
  );
}
