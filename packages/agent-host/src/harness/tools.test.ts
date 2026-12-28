import { testMessageId, testToolCallId } from '#test/wire-ids.fixture.js';
import { describe, expect, it, vi } from 'vitest';
import { base64ToUint8Array } from 'uint8array-extras';
import { estimateContextTokens } from '@earendil-works/pi-ai/utils/estimate';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { Api, Model } from '@earendil-works/pi-ai';
import type { HostToolInvocation, ToolRegistry } from '#waist/ports.js';
import { applyHostToolResult, createAgentTools, normalizeToolInput, toPiToolContent } from '#harness/tools.js';
import type { HostToolExecutionDetails } from '#harness/tools.js';
import { MessageIdentities, piMessageToProvider, providerMessageToPi } from '#harness/session-record.js';
import { trimToolResultContext } from '#harness/cad-middleware.js';
import {
  nameScreenshotImages,
  restoreScreenshotImages,
  storeScreenshotImages,
} from '#harness/screenshot-attachments.js';
import type { JsonObject, ProviderMessage } from '#log/event-types.js';
import { storedRunIdSchema } from '#wire/stored-ids.js';
import { interruptIdSchema } from '#wire/ids.js';

describe('ToolInputCompatibility', () => {
  it('heals test_model bracket arrays and rooted project paths before validation', () => {
    expect(
      normalizeToolInput('test_model', {
        'files[0]': '/main.ts',
        'files[1]': './tests/../other.ts',
      }),
    ).toEqual({ files: ['main.ts', 'other.ts'] });
    expect(normalizeToolInput('read_file', { targetFile: '/src/main.ts' })).toEqual({
      targetFile: 'src/main.ts',
    });
  });

  it('leaves canonical collisions unchanged for strict schema validation', () => {
    const input = { files: ['canonical.ts'], 'files[0]': 'alias.ts' };
    expect(normalizeToolInput('test_model', input)).toBe(input);
  });

  it('leaves UNC paths unchanged for strict schema validation', () => {
    const input = { targetFile: '//server/share' };
    expect(normalizeToolInput('read_file', input)).toBe(input);
  });

  it.each(['/../main.ts', String.raw`C:\main.ts`, 'file:///main.ts'])(
    'leaves unsafe path alias %s unchanged',
    (path) => {
      const input = { targetFile: path };
      expect(normalizeToolInput('read_file', input)).toBe(input);
    },
  );

  it('leaves unsupported bracket aliases for strict schema validation', () => {
    const unindexed = { 'files[]': 'main.ts' };
    const leadingZero = { 'files[00]': 'main.ts' };
    expect(normalizeToolInput('test_model', unindexed)).toBe(unindexed);
    expect(normalizeToolInput('test_model', leadingZero)).toBe(leadingZero);
  });
});

describe('EagerDispatch', () => {
  it('records a thrown tool abort as USER_INTERRUPTED', async () => {
    const controller = new AbortController();
    const registry: ToolRegistry = {
      list: () => [{ name: 'screenshot', description: 'Capture', inputSchema: { type: 'object' } }],
      invoke: async () => {
        controller.abort();
        throw new DOMException('signal is aborted without reason', 'AbortError');
      },
    };
    const [tool] = createAgentTools({ registry, runId: storedRunIdSchema.parse('run-abort') });
    const result = await tool!.execute('call-abort', {}, controller.signal);
    expect(result.details).toMatchObject({
      isError: true,
      content: { errorCode: 'USER_INTERRUPTED', message: 'Interrupted by user.' },
    });
    expect(result.content).toEqual([
      { type: 'text', text: '{"errorCode":"USER_INTERRUPTED","message":"Interrupted by user."}' },
    ]);
  });

  it('preserves a returned tool outcome after the signal aborts', async () => {
    const controller = new AbortController();
    const registry: ToolRegistry = {
      list: () => [{ name: 'edit_file', description: 'Edit', inputSchema: { type: 'object' } }],
      invoke: async () => {
        controller.abort();
        return { content: { errorCode: 'WRITE_FAILED', message: 'Write outcome is known.' }, isError: true };
      },
    };
    const [tool] = createAgentTools({ registry, runId: storedRunIdSchema.parse('run-abort') });
    const result = await tool!.execute('call-write', {}, controller.signal);
    expect(result.details).toMatchObject({
      isError: true,
      content: { errorCode: 'WRITE_FAILED', message: 'Write outcome is known.' },
    });
  });

  it('ports SP-8 T4 by substituting inside AgentTool.execute', async () => {
    const invoke = vi.fn(async () => ({ content: { real: true }, isError: false }));
    const registry: ToolRegistry = {
      list: () => [
        {
          name: 'read_file',
          description: 'Read a file',
          inputSchema: { type: 'object', properties: { targetFile: { type: 'string' } } },
        },
      ],
      invoke,
    };
    const [tool] = createAgentTools({
      registry,
      runId: storedRunIdSchema.parse('run-1'),
      substitute: async () => ({ content: { cached: true }, isError: false }),
    });

    const result = await tool!.execute('call-1', { targetFile: 'main.ts' });

    expect(invoke).not.toHaveBeenCalled();
    expect(result.content).toEqual([{ type: 'text', text: '{"cached":true}' }]);
    expect(result.details).toEqual({ content: { cached: true }, isError: false, substituted: true });
    expect(applyHostToolResult({ result })).toEqual({ isError: false });
  });

  it('forwards the run approval to every registry invocation', async () => {
    const approve = vi.fn<NonNullable<HostToolInvocation['approve']>>(async () => ({
      interruptId: interruptIdSchema.parse('interrupt-1'),
      outcome: 'approved',
    }));
    const seen: Array<HostToolInvocation['approve']> = [];
    const registry: ToolRegistry = {
      list: () => [{ name: 'request_job', description: 'Request a job', inputSchema: { type: 'object' } }],
      invoke: async (invocation) => {
        seen.push(invocation.approve);
        return { content: null, isError: false };
      },
    };
    const [withApproval] = createAgentTools({ registry, runId: storedRunIdSchema.parse('run-approval'), approve });
    const [withoutApproval] = createAgentTools({ registry, runId: storedRunIdSchema.parse('run-approval') });

    await withApproval!.execute('call-1', {});
    await withoutApproval!.execute('call-2', {});

    expect(seen).toEqual([approve, undefined]);
  });

  it('forwards genuine registry progress through Pi tool updates', async () => {
    const update = vi.fn();
    const registry: ToolRegistry = {
      list: () => [{ name: 'render', description: 'Render', inputSchema: { type: 'object' } }],
      invoke: async (invocation) => {
        const onUpdate = Reflect.get(invocation, 'onUpdate') as
          | ((result: { content: string; isError: boolean }) => void)
          | undefined;
        onUpdate?.({ content: 'halfway', isError: false });
        return { content: 'done', isError: false };
      },
    };
    const [tool] = createAgentTools({ registry, runId: storedRunIdSchema.parse('run-progress') });

    await tool!.execute('call-progress', {}, undefined, update);

    expect(update).toHaveBeenCalledWith({
      content: [{ type: 'text', text: 'halfway' }],
      details: { content: 'halfway', isError: false, substituted: false },
    });
  });
});

/**
 * Base64 characters one 1600² lossless webp view encodes to.
 *
 * Taken from the measurement in the FIX-SCREENSHOT addendum: six views were
 * ~165 000 tokens against a 200 000-token window, and pi estimates a text block
 * at one token per four characters.
 */
const base64PerView = 110_000;

const captureBase64 = (view: string): string => `${view}${'A'.repeat(base64PerView - view.length)}`;

/** The shape both placements' `screenshot` returns; only the encoder differs. */
const captureResult = (views: readonly string[]) => ({
  success: true,
  images: views.map((view) => ({ view, dataUrl: `data:image/webp;base64,${captureBase64(view)}` })),
});

const multiAngleViews = ['front', 'back', 'right', 'left', 'top', 'bottom'] as const;

/** Characters one reference line may add: `\n<angle>: attachments/<64 hex>.webp`, about 45 tokens. */
const referenceLineBudget = 90;

const captureRegistry = (views: readonly string[]): ToolRegistry => ({
  list: () => [
    {
      name: 'screenshot',
      description: 'Capture the rendered model',
      inputSchema: { type: 'object', properties: { targetFile: { type: 'string' } } },
    },
  ],
  invoke: async () => ({ content: captureResult(views), isError: false }),
});

/** The reference a capture is stored under: `attachments/<sha256 of its bytes>.webp`. */
const referenceOf = async (view: string): Promise<string> => {
  const bytes = base64ToUint8Array(captureBase64(view));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return `attachments/${Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('')}.webp`;
};

/** The result as the model's copy holds it: each capture named by its reference. */
const namedCaptureResult = async (views: readonly string[]) => ({
  success: true,
  images: await Promise.all(
    views.map(async (view) => ({
      view,
      dataUrl: `data:image/webp;base64,${captureBase64(view)}`,
      path: await referenceOf(view),
    })),
  ),
});

const captureToolResult = async (views: readonly string[]): Promise<AgentMessage> => {
  const [tool] = createAgentTools({ registry: captureRegistry(views), runId: storedRunIdSchema.parse('run-capture') });
  const result = await tool!.execute('call-capture', { targetFile: 'main.scad', angles: [...views] });
  // Restated rather than read off `AgentToolResult`, whose `details` is `any`.
  const details: HostToolExecutionDetails = {
    content: await namedCaptureResult(views),
    isError: false,
    substituted: false,
  };
  expect(result.details).toEqual(details);
  return {
    role: 'toolResult',
    toolCallId: 'call-capture',
    toolName: 'screenshot',
    content: result.content,
    details,
    isError: false,
    timestamp: 0,
  };
};

const textOf = (message: AgentMessage): string =>
  message.role === 'toolResult'
    ? message.content.map((block) => (block.type === 'text' ? block.text : '')).join('')
    : '';

const piModel: Model<Api> = {
  id: 'capture-model',
  name: 'capture-model',
  api: 'anthropic-messages',
  provider: 'anthropic',
  baseUrl: '',
  reasoning: true,
  input: ['text', 'image'],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 200_000,
  maxTokens: 8192,
};

describe('CaptureToolResults', () => {
  it('gives the model image blocks and a short summary instead of inlined base64', async () => {
    const message = await captureToolResult(multiAngleViews);
    if (message.role !== 'toolResult') {
      throw new TypeError('The capture must produce a tool result.');
    }

    expect(message.content).toHaveLength(multiAngleViews.length + 1);
    expect(message.content[0]).toMatchObject({ type: 'text' });
    expect(message.content.slice(1)).toEqual(
      multiAngleViews.map((view) => ({ type: 'image', mimeType: 'image/webp', data: captureBase64(view) })),
    );
    // The whole point: no text block may carry a payload; each image adds only its reference line (WP6).
    expect(textOf(message).length).toBeLessThan(500 + referenceLineBudget * multiAngleViews.length);
  });

  it('keeps a capture inside pi and compaction accounting at the image-block estimate', async () => {
    const single = await captureToolResult(['isometric']);
    const multi = await captureToolResult(multiAngleViews);
    const asText = (views: readonly string[]): AgentMessage => ({
      role: 'toolResult',
      toolCallId: 'call-capture',
      toolName: 'screenshot',
      content: [{ type: 'text', text: JSON.stringify(captureResult(views)) }],
      isError: false,
      timestamp: 0,
    });

    // The defect's own measurement, for the record: stringified, six views are
    // most of a 200 000-token window; as image blocks Pi estimates about 1372 tokens each (4800 / 3.5).
    expect(estimateContextTokens([asText(multiAngleViews)]).tokens).toBeGreaterThan(160_000);
    expect(estimateContextTokens([single]).tokens).toBeLessThan(1600);
    expect(estimateContextTokens([multi]).tokens).toBeLessThan(9000);
  });

  it('records the durable row as the structured capture, never as base64 text', async () => {
    const identities = new MessageIdentities(() => 'message-1');
    const message = await captureToolResult(multiAngleViews);

    const durable = piMessageToProvider(message, identities);

    expect(durable).toMatchObject({ role: 'tool-output', toolName: 'screenshot', isError: false });
    // The transcript's only source of pixels stays structured JSON — one
    // `dataUrl` per view, and no second copy anywhere in the row.
    expect(durable.content).toEqual(await namedCaptureResult(multiAngleViews));
    const serialized = JSON.stringify(durable);
    for (const view of multiAngleViews) {
      expect(serialized.split(captureBase64(view))).toHaveLength(2);
    }
  });

  it('rehydrates a durable capture back into image blocks', async () => {
    const identities = new MessageIdentities(() => 'message-1');
    const durable = piMessageToProvider(await captureToolResult(multiAngleViews), identities);
    if (durable.role !== 'tool-output') {
      throw new TypeError('The capture must record a tool-output row.');
    }

    const hydrated = providerMessageToPi(durable, piModel, identities);

    expect(hydrated.role === 'toolResult' && hydrated.content.filter((block) => block.type === 'image')).toHaveLength(
      multiAngleViews.length,
    );
    expect(textOf(hydrated).length).toBeLessThan(500 + referenceLineBudget * multiAngleViews.length);
  });

  it('sends the image blocks over the wire the transport rebuilds from the durable row', async () => {
    const identities = new MessageIdentities(() => 'message-1');
    const trimmed = trimToolResultContext([await captureToolResult(multiAngleViews)]);

    // What `createTransportStreamFunction` puts on the wire, then what pi's
    // codec is handed at the far end (`piContextFor`).
    const onWire = piMessageToProvider(trimmed[0]!, identities);
    if (onWire.role !== 'tool-output') {
      throw new TypeError('The capture must record a tool-output row.');
    }
    const forProvider = providerMessageToPi(onWire, piModel, identities);

    expect(
      forProvider.role === 'toolResult' && forProvider.content.filter((block) => block.type === 'image'),
    ).toHaveLength(multiAngleViews.length);
  });

  it('should tell the model in its summary what the images leave out', () => {
    const message = 'Section cutaways narrower than 180° are not shown in captures.';

    const [summary] = toPiToolContent({ ...captureResult(['isometric']), message });

    expect(summary?.type === 'text' && summary.text).toContain(`Captured 1 screenshot(s). ${message} You are now`);
  });

  it('should name each capture by a reference the model can pass to send_files, one line per image', async () => {
    const message = await captureToolResult(['front', 'top']);

    const text = textOf(message);
    expect(text).toContain(`\nfront: ${await referenceOf('front')}`);
    expect(text).toContain(`\ntop: ${await referenceOf('top')}`);
    expect(text.match(/attachments\/[\da-f]{64}\.webp/gu)).toHaveLength(2);
  });

  it('should show the model the same copy live and rebuilt from the stored row, so the prefix holds', async () => {
    const live = await captureToolResult(['front', 'top']);
    const written = new Map<string, Uint8Array<ArrayBuffer>>();
    const durable = piMessageToProvider(live, new MessageIdentities(() => 'message-1'));
    const stored = await storeScreenshotImages(durable, async (path, bytes) => {
      written.set(path, bytes);
    });
    const restored = await restoreScreenshotImages(stored, async (path) => written.get(path), []);
    if (restored.role !== 'tool-output' || live.role !== 'toolResult') {
      throw new TypeError('The capture must record a tool-output row.');
    }

    expect([...written.keys()]).toStrictEqual([await referenceOf('front'), await referenceOf('top')]);
    expect(toPiToolContent(restored.content)).toStrictEqual(live.content);
  });

  it('should store the card picture beside its capture and never give it to the model', async () => {
    const card = `card${'B'.repeat(4096)}`;
    const registry: ToolRegistry = {
      ...captureRegistry(['front']),
      invoke: async () => ({
        content: {
          success: true,
          images: [
            {
              view: 'default',
              angle: 'front',
              dataUrl: `data:image/webp;base64,${captureBase64('front')}`,
              cardPicture: { dataUrl: `data:image/webp;base64,${card}` },
            },
          ],
        },
        isError: false,
      }),
    };
    const [tool] = createAgentTools({ registry, runId: storedRunIdSchema.parse('run-card') });
    const result = await tool!.execute('call-card', { targetFile: 'main.scad', angles: ['front'] });

    // Live: the model reads the capture and its reference, not the card picture.
    expect(result.content.filter((block) => block.type === 'image')).toHaveLength(1);
    expect(JSON.stringify(result.content)).not.toContain(card);

    const written = new Map<string, Uint8Array<ArrayBuffer>>();
    const message: ProviderMessage = {
      id: testMessageId('tool-output-card'),
      role: 'tool-output',
      toolCallId: testToolCallId('call-card'),
      toolName: 'screenshot',
      content: result.details.content,
      isError: false,
    };
    const stored = await storeScreenshotImages(message, async (path, bytes) => {
      written.set(path, bytes);
    });
    const [image] = (stored.content as { images: JsonObject[] }).images;
    const cardPath = (image!['cardPicture'] as { path: string }).path;

    expect(image).toMatchObject({ angle: 'front', path: await referenceOf('front'), cardPicture: { path: cardPath } });
    expect(cardPath).toMatch(/^attachments\/[\da-f]{64}\.webp$/u);
    expect(written.has(cardPath)).toBe(true);
    expect(JSON.stringify(stored)).not.toContain(card);

    const restored = await restoreScreenshotImages(stored, async (path) => written.get(path), []);
    expect(JSON.stringify(restored)).not.toContain(cardPath);
    expect(JSON.stringify(toPiToolContent(restored.content))).not.toContain(cardPath);
  });

  it('should name no reference for a JPEG machine camera still, which send_files does not take', async () => {
    const [summary] = toPiToolContent(
      (await nameScreenshotImages({
        machineId: 'printer-1',
        images: [{ view: 'printer-1', dataUrl: 'data:image/jpeg;base64,/9j/4AAQSkY=' }],
      })) as JsonObject,
    );

    expect(summary?.type === 'text' && summary.text).not.toContain('attachments/');
  });

  it('should keep a capture whose write failed inline under the reference already shown, and drop its card picture', async () => {
    const message: ProviderMessage = {
      id: testMessageId('tool-output-failed'),
      role: 'tool-output',
      toolCallId: testToolCallId('call-failed'),
      toolName: 'screenshot',
      content: {
        images: [
          {
            view: 'default',
            angle: 'front',
            dataUrl: `data:image/webp;base64,${captureBase64('front')}`,
            path: await referenceOf('front'),
            cardPicture: { dataUrl: `data:image/webp;base64,${captureBase64('card')}` },
          },
        ],
      },
      isError: false,
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const stored = await storeScreenshotImages(message, async () => {
      throw new Error('disk full');
    });

    expect((stored.content as { images: JsonObject[] }).images).toStrictEqual([
      {
        view: 'default',
        angle: 'front',
        dataUrl: `data:image/webp;base64,${captureBase64('front')}`,
        path: await referenceOf('front'),
      },
    ]);
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  it('leaves non-capture tool results as JSON text', async () => {
    const registry: ToolRegistry = {
      list: () => [{ name: 'evaluate_model', description: 'Render', inputSchema: { type: 'object' } }],
      invoke: async () => ({ content: { success: true, status: 'ready' }, isError: false }),
    };
    const [tool] = createAgentTools({ registry, runId: storedRunIdSchema.parse('run-1') });

    const result = await tool!.execute('call-1', { targetFile: 'main.scad' });

    expect(result.content).toEqual([{ type: 'text', text: '{"success":true,"status":"ready"}' }]);
    expect(toPiToolContent({ images: 'not an array' })).toEqual([{ type: 'text', text: '{"images":"not an array"}' }]);
  });
});
