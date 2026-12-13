import { expect, test } from 'vitest';
import { page as selectors } from 'vitest/browser';
import { base64ToUint8Array } from 'uint8array-extras';
import * as target from '#support/external-target.js';
import type { GatewayScriptTurn } from '#support/agent-host-gateway-script.js';

/**
 * Chat file delivery (chat file delivery blueprint, WP5) on the browser-host tier: a scripted turn exports the seed's
 * model as STL and as a picture, and folds both exports into its activity group; a later turn hands the two files over
 * with `send_files`. The card's format downloads the STL, its part name opens the model in the viewer, its picture
 * opens the chat's carousel, and the carousel's Download saves that picture under its name.
 */

const seedRoute = '/__e2e/project-file-tree';
const composer = '[aria-label="Ask Tau to build anything..."]';
const source = 'public/models/honeycomb.js';
const readyText = 'Ready to export.';
const exportedText = 'The honeycomb is exported.';
const sentText = 'Both files are above.';
const caption = 'Honeycomb panel, ready to print';
const usage = { inputTokens: 12, outputTokens: 6 };

/** Every `tool_result` the provider saw, in order, flattened to its text. */
const toolResults = (requests: readonly unknown[]): readonly string[] => {
  const blocks = requests.flatMap((request) =>
    ((request as { readonly messages?: ReadonlyArray<{ readonly content?: unknown }> }).messages ?? []).flatMap(
      (message) => (Array.isArray(message.content) ? (message.content as ReadonlyArray<Record<string, unknown>>) : []),
    ),
  );
  return blocks
    .filter((block) => block['type'] === 'tool_result')
    .map((block) => {
      const { content } = block;
      return Array.isArray(content)
        ? content.map((part) => (part as { readonly text?: string }).text ?? '').join('')
        : typeof content === 'string'
          ? content
          : '';
    });
};

/** The artifact path one export wrote its file of `format` to, read from the export's result. */
const artifactPathOf = (results: readonly string[], format: string): string => {
  const path = results
    .flatMap((result) =>
      [...result.matchAll(/"artifactPath":"(?<path>[^"]+)"/gu)].map((match) => match.groups!['path']!),
    )
    .find((candidate) => candidate.endsWith(`.${format}`));
  expect(path, `an export wrote a .${format}`).toBeDefined();
  return path!;
};

const sendMessage = async (text: string): Promise<void> => {
  await target.type(composer, text);
  await target.click(selectors.getByCss('button:has(svg.lucide-arrow-up)').last());
};

test('hands exported files over on a card that downloads, opens the model and opens the picture', async () => {
  await target.installAgentHostGatewayFixture([{ text: readyText, usage }]);
  await target.setViewport({ width: 1440, height: 900 });
  await target.navigate(seedRoute);
  await target.expectUrl(/\/w\/[^/]+\/[^/]+/u, 60_000);
  /* Give hydration a moment to restore an open lane: toggling an open, not-yet-rendered lane closes it. */
  try {
    await target.expectVisible(selectors.getByCss(composer), 10_000);
  } catch {
    await target.click(selectors.getByCss('[aria-label="Toggle Chat lane"]'));
    await target.expectVisible(selectors.getByCss(composer), 60_000);
  }
  await target.click(selectors.getByRole('button', { name: /^decline$/iu }), { timeout: 5000 }).catch(() => undefined);
  await sendMessage('Hello.');
  await target.expectVisible(selectors.getByText(readyText, { exact: true }), 120_000);

  /* Export: two exports in one response, both folded into the turn's activity group with no control of their own. */
  const exportTurn: readonly GatewayScriptTurn[] = [
    {
      text: 'Exporting the honeycomb.',
      toolCalls: [
        { name: 'export_model', args: { targetFile: source, to: 'stl' } },
        { name: 'export_model', args: { targetFile: source, to: 'png' } },
      ],
      usage,
    },
    { text: exportedText, usage },
  ];
  await target.installAgentHostGatewayFixture(exportTurn);
  await sendMessage('Export the honeycomb as STL, and a picture of it.');
  await target.expectVisible(selectors.getByText(exportedText, { exact: true }), 180_000);
  const results = toolResults(await target.readAgentHostGatewayRequests());
  const stl = artifactPathOf(results, 'stl');
  const png = artifactPathOf(results, 'png');
  await target.expectCount(selectors.getByRole('button', { name: /^Download honeycomb\./u }), 0);

  /* Send: a later turn hands both files over; the card stands in the answer, outside the fold. */
  const sendTurn: readonly GatewayScriptTurn[] = [
    {
      toolCalls: [{ name: 'send_files', args: { caption, files: [{ path: stl }, { path: png }] } }],
      usage,
    },
    { text: sentText, usage },
  ];
  await target.installAgentHostGatewayFixture(sendTurn);
  await sendMessage('Send them to me.');
  await target.expectVisible(selectors.getByText(sentText, { exact: true }), 120_000);
  expect(toolResults(await target.readAgentHostGatewayRequests()).at(-1)).toContain('honeycomb.stl');
  const card = selectors.getByRole('group', { name: caption, exact: true });
  await target.expectVisible(card, 60_000);
  await target.expectVisible(card.getByRole('button', { name: 'Download all 2 files', exact: true }));
  const pageText = (await target.textContent(card)) ?? '';
  expect(pageText).not.toMatch(/\.tau|artifacts|send_files|export_model/u);

  /* Download: the STL's format saves that file under its own name. */
  const format = card.getByRole('button', { name: /^Download honeycomb\.stl, /u });
  const file = await target.download(format);
  expect(file.suggestedFilename).toBe('honeycomb.stl');
  expect(base64ToUint8Array(file.base64).byteLength).toBeGreaterThan(84);

  /* Open the model: the part's name opens the STL in a viewer of its own. */
  await target.click(card.getByRole('button', { name: 'Open honeycomb.stl in the viewer', exact: true }));
  await target.expectVisible(selectors.getByCss('.dv-tab[aria-label="honeycomb.stl"]'), 60_000);

  /* Open the picture: the chat's carousel, whose Download saves the slide under the delivered name. */
  await target.click(card.getByRole('button', { name: 'Open honeycomb.png', exact: true }));
  await target.expectVisible(selectors.getByRole('button', { name: 'Close image preview' }), 30_000);
  const slide = await target.download(selectors.getByRole('button', { name: 'Download honeycomb.png', exact: true }));
  expect(slide.suggestedFilename).toBe('honeycomb.png');
  expect([...base64ToUint8Array(slide.base64).subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
  await target.click(selectors.getByRole('button', { name: 'Close image preview' }));
  await target.expectHidden(selectors.getByRole('button', { name: 'Close image preview' }));
});
