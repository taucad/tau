import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createNodeEventLog } from '@taucad/agent-host/node';
import type { HostRunSnapshot } from '@taucad/agent-host';
import { tauMcpKernelProfile } from '@taucad/chat/prompts';
import {
  createLiveSession,
  hasLiveCredential,
  liveCadSystemPrompt,
  liveCredentialName,
  liveRepeats,
  liveSessionModel,
  runWithRateLimitRetry,
  startLiveGateway,
} from '#testing/live/live-gateway.harness.js';
import type { LiveGateway } from '#testing/live/live-gateway.harness.js';
import { expectCompleted, finalText, runUsage, toolCalls } from '#testing/live/live-assertions.js';
import { createL2Project, createL2ToolRegistry, startTauMcp } from '#testing/live/kernel-routing-l2.js';
import { hobbyistChats } from '#testing/live/prose-hobbyist.tasks.js';
import type { HobbyistChat } from '#testing/live/prose-hobbyist.tasks.js';
import { chatIdSchema, messageIdSchema, storedRunIdSchema } from '@taucad/agent-host/wire';

/**
 * The hobbyist arm of the prose evaluation (agent prose policy rule 17): each chat of the hobbyist set runs on the
 * host tool registry `tau mcp` builds, with the production CAD prompt, and its event log is kept for the detectors. A chat's later prompts are later turns of the same session and the same log.
 *
 * Nothing about the prose is gated here: a run passes when every turn completes. The rates come from
 * `apps/api/scripts/prose-metrics.py` and `silence-metrics.py` over `TAU_LIVE_LOG_DIR`, one folder per run, such as
 * `TAU_LIVE_LOG_DIR=/tmp/prose/opus-r1`. The line `[prose-hobbyist] metric` carries each chat's turns, spend and the
 * size of its last reply.
 */

/** The catalog row under test; `TAU_LIVE_MODEL` picks another, such as `google-gemini-4-hydrogen`. */
const modelId = process.env['TAU_LIVE_MODEL'] ?? 'anthropic-claude-opus-5.5';

/** A folder to keep each chat's event log in (`TAU_LIVE_LOG_DIR`), for the detectors; unset, they are deleted. */
const keptLogs = process.env['TAU_LIVE_LOG_DIR'];

/** A fresh project for one chat, holding the files the chat starts with. */
const createHobbyistProject = async (chat: HobbyistChat): Promise<string> => {
  const root = await createL2Project(chat);
  await Promise.all(
    (chat.files ?? []).map(async (file) => {
      await mkdir(dirname(join(root, file.path)), { recursive: true });
      await writeFile(join(root, file.path), file.source, 'utf8');
    }),
  );
  return root;
};

describe.skipIf(!hasLiveCredential(modelId))(
  `hobbyist prose set on ${modelId} (set ${liveCredentialName(modelId)} in apps/api/.env to run)`,
  { repeats: liveRepeats },
  () => {
    let gateway: LiveGateway;
    let logs: string;
    let attempt = 0;

    beforeAll(async () => {
      gateway = await startLiveGateway();
      logs = keptLogs ?? (await mkdtemp(join(tmpdir(), 'tau-api-live-prose-hobbyist-')));
    });

    afterAll(async () => {
      await gateway.close();
      if (keptLogs === undefined) {
        await rm(logs, { recursive: true, force: true });
      }
    });

    /** One attempt at a chat: its own project, `tau mcp`, session and log, so a retried chat starts clean. */
    const runChat = async (chat: HobbyistChat): Promise<HostRunSnapshot> => {
      attempt++;
      const chatId = `${chat.id}-${Date.now().toString(36)}-${String(attempt)}`;
      const projectRoot = await createHobbyistProject(chat);
      const mcp = await startTauMcp(projectRoot);
      try {
        const { registry } = await createL2ToolRegistry({ projectRoot, mcp });
        const session = await createLiveSession({
          gateway,
          chatId: chatIdSchema.parse(chatId),
          runId: storedRunIdSchema.parse(`${chatId}-run-1`),
          leaderEpoch: `${chatId}-epoch-1`,
          systemPrompt: liveCadSystemPrompt({
            kernel: 'auto',
            kernelProfile: tauMcpKernelProfile,
            chatId,
            modelId,
            testingEnabled: true,
          }),
          model: liveSessionModel(modelId),
          toolRegistry: registry,
          eventLog: await createNodeEventLog({ filePath: join(logs, chatId, 'events.jsonl'), access: 'write' }),
        });
        try {
          for (const [index, turn] of chat.turns.entries()) {
            // oxlint-disable-next-line no-await-in-loop -- a chat's turns are sent in order, each after the last ends
            await session.prompt({
              id: messageIdSchema.parse(`${chatId}-user-${String(index + 1)}`),
              role: 'user',
              content: turn.prompt,
            });
            // oxlint-disable-next-line no-await-in-loop -- a turn that did not complete ends the chat
            const snapshot = await session.snapshot();
            if (snapshot.state !== 'completed') {
              return snapshot;
            }
          }
          return await session.snapshot();
        } finally {
          await session.close();
        }
      } finally {
        await mcp.close();
        await rm(projectRoot, { recursive: true, force: true });
      }
    };

    it.each(hobbyistChats.map((chat) => [chat.id, chat] as const))('runs %s to its last turn', async (_id, chat) => {
      const started = performance.now();
      const snapshot = await runWithRateLimitRetry(async () => runChat(chat));
      const lastReply = snapshot.state === 'completed' ? finalText(snapshot) : '';
      console.log(
        `[prose-hobbyist] metric ${JSON.stringify({
          chat: chat.id,
          turns: chat.turns.map(({ id }) => id),
          modelId,
          effort: liveSessionModel(modelId).reasoning?.effort,
          wallTime: Math.round(performance.now() - started),
          state: snapshot.state,
          lastReplyCharacters: lastReply.length,
          tools: toolCalls(snapshot.messages).map((call) => call.toolName),
          ...runUsage(snapshot),
        })}`,
      );

      expectCompleted(snapshot);
      expect(lastReply.trim(), 'the last turn ends on words').not.toBe('');
    });
  },
);
