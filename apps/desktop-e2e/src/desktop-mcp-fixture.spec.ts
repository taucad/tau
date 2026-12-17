import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { launchDesktopApp } from '#support/desktop-app.js';
import type { DesktopSession } from '#support/desktop-app.js';
import { installGatewayFixture } from '#support/gateway-fixture.js';
import type { GatewayFixture } from '#support/gateway-fixture.js';
import { deleteTauTestUser, seedTauTestUser, tauTestAccount } from '#support/tau-account.js';
import {
  activeChatId,
  connectPickedFolder,
  expectSignedIn,
  expectVisible,
  openAgentList,
  selectAgent,
  selectKernel,
  submitPrompt,
  testRunHeadline,
  enableTestingTools,
} from '#support/scenario.js';

/**
 * The desktop's own MCP endpoint (V7), on a deterministic tier.
 *
 * `desktop-chat-acp.spec.ts` proves the *real* adapters resolve and answer, and
 * spends the operator's Codex quota to do it. This one proves the half no
 * vendor CLI is needed for and no unit test can reach: that the services
 * utility — an Electron `utilityProcess`, not a plain Node daemon — binds a
 * loopback HTTP listener inside the `agentHost` concern, and that an agent
 * child spawned by that utility reaches it with a real MCP request whose result
 * lands in the durable log.
 *
 * The agent is the repository's fake ACP adapter, admitted through
 * `TAU_ACP_ADAPTER_OVERRIDE` — which `discoverAcpAgents` honours only under
 * `NODE_ENV=test`, so nothing here can arm a shipped app. `skill-names` proves
 * that the same utility exposed packaged Tau skills through the adapter's native
 * root, and `mcp` makes it call `test_model` through the `tau` server it was
 * handed; `mcp-screenshot` adds a `screenshot`, which the endpoint saves as a
 * chat attachment under the project root the utility mounted it with. A second turn exercises the desktop approval UI and exact ACP option
 * round trip without pretending Tau owns the downstream standing-grant store.
 */

const externalPrompt = 'updates noask skill-names mcp-screenshot';

const workspaceRoot = resolve(import.meta.dirname, '../../..');
const fakeAcpAgent = join(workspaceRoot, 'packages/host/src/acp/fixtures/fake-agent.ts');

let session: DesktopSession | undefined;
let fixture: GatewayFixture | undefined;
let seededEmail: string | undefined;

afterEach(async () => {
  await session?.close();
  session = undefined;
  await fixture?.close();
  fixture = undefined;
  if (seededEmail) {
    await deleteTauTestUser(seededEmail);
    seededEmail = undefined;
  }
});

test('serves the utility MCP endpoint to an agent it spawned', async () => {
  const account = tauTestAccount('mcp');
  seededEmail = account.email;
  const token = await seedTauTestUser(account);
  session = await launchDesktopApp({
    token,
    /* Last spread in `launchDesktopApp`, so this deliberately replaces the
     * suite's own `NODE_ENV=production`: the override is refused otherwise. */
    // eslint-disable-next-line @typescript-eslint/naming-convention -- environment variables keep their wire names.
    env: { NODE_ENV: 'test', TAU_ACP_ADAPTER_OVERRIDE: `${fakeAcpAgent}:codex` },
  });
  const { page } = session;
  fixture = await installGatewayFixture(page);

  try {
    await expectVisible(page.locator('[aria-label="Ask Tau to build anything..."]'), 120_000);
    await expectSignedIn(page);

    await enableTestingTools(page);
    await selectKernel(page, 'OpenSCAD');
    await connectPickedFolder(session);
    const rows = await openAgentList(page);
    expect(rows).toContainEqual(expect.stringMatching(/^Codex/u));
    expect(await selectAgent(page, 'Codex')).toMatch(/^Agent and model: Codex, /u);

    /* Run the first project turn through the fake ACP adapter. This fixture
     * tests the desktop utility boundary, so it must not depend on a separate
     * Tau-provider seed succeeding before the ACP path can start. */
    const gatewayCallsBefore = fixture.gatewayRequests.length;
    await submitPrompt(page, externalPrompt);
    await expect.poll(() => new URL(page.url()).searchParams.get('chat'), { timeout: 120_000 }).toBeTruthy();
    const chatId = activeChatId(page);
    const projectRootNow = (): string => {
      const { pathname } = new URL(page.url());
      return join(session!.pickedDirectory, pathname.slice(pathname.lastIndexOf('/') + 1));
    };

    /* 1. The Electron utility bound a loopback listener — the runtime claim the
     * charter names as unverified. Written by the utility process itself. */
    await expect
      .poll(() => (existsSync(session!.logPath) ? readFileSync(session!.logPath, 'utf8') : ''), { timeout: 300_000 })
      .toMatch(/services\.mcp-listening.*"origin":"http:\/\/127\.0\.0\.1:\d+"/u);

    /* 2. The agent child reached it, and the request was answered by *this*
     * utility's tool registry: the durable log carries GeoSpec's own structured
     * verdict, which only the host runner behind the endpoint can produce. (The
     * verdict is `missing_geospec_file` because the project tree this turn
     * ran in holds the seeded `.scad` and no spec — a real answer, and the one
     * thing an unreachable endpoint could never return.) */
    const eventsPathNow = (): string => join(projectRootNow(), '.tau/chats', chatId, 'events.jsonl');
    await expect
      .poll(() => (existsSync(eventsPathNow()) ? readFileSync(eventsPathNow(), 'utf8') : ''), { timeout: 300_000 })
      .toMatch(/"role":"tool-output","toolCallId":"[^"]+","toolName":"test_model"/u);
    const eventsPath = eventsPathNow();
    const evidence = readFileSync(eventsPath, 'utf8')
      .split('\n')
      .findLast((line) => line.includes('"role":"tool-output"') && line.includes('"toolName":"test_model"'));
    /* The verdict carries more than failures and total since 7409bf77af and
     * fde22afb4e (runStatus, lineageStatus, tests) and 1f7b734a0f (projectRoot),
     * so `total` is no longer its last key. */
    expect(evidence).toMatch(/"content":\{"failures":.*"total":\d+,"runStatus":"[a-z-]+"/u);
    expect(evidence).toMatch(/"agentId":"codex"/u);
    /* The capture left the MCP payload as a file of this chat: an endpoint
     * mounted without its project root threw a Node `path` TypeError here
     * after the renderer had already answered. */
    await expect
      .poll(() => readFileSync(eventsPath, 'utf8'), { timeout: 300_000 })
      .toMatch(/"role":"tool-output","toolCallId":"[^"]+","toolName":"screenshot"/u);
    const capture = readFileSync(eventsPath, 'utf8')
      .split('\n')
      .findLast((line) => line.includes('"role":"tool-output"') && line.includes('"toolName":"screenshot"'));
    expect(capture).not.toMatch(/"isError":true/u);
    const attachment = /attachments\/[\da-f]{64}\.(?:png|webp)/u.exec(capture ?? '')?.[0];
    expect(attachment, capture).toBeDefined();
    expect(existsSync(join(projectRootNow(), '.tau/chats', chatId, attachment!))).toBe(true);
    const durableLog = readFileSync(eventsPath, 'utf8');
    expect(durableLog).toMatch(/native-skill-names:.*cad-openscad/u);
    expect(durableLog).toMatch(/"name":"\$cad-openscad"/u);

    /* 3. The normalized ACP call uses the same native CAD card as a Tau turn,
     * instead of the generic external-tool disclosure. Since #2860 a finished
     * turn rests folded behind its "Worked for …" line, and this turn's thought
     * and test card are both inside it: they are unmounted the moment the run
     * records its end. So the turn settles first, then its fold is opened. */
    await expect.poll(() => readFileSync(eventsPath, 'utf8'), { timeout: 60_000 }).toContain('"state":"completed"');
    const worked = page.getByRole('button', { name: /^Worked\b/u }).last();
    await expectVisible(worked, 60_000);
    await worked.click();
    await expectVisible(page.getByRole('region', { name: 'Working narrative' }).last(), 60_000);
    const thought = page.getByRole('button', { name: 'Thought briefly' }).last();
    await expectVisible(thought, 60_000);
    await thought.click();
    /* The expanded body is a region, not a second toggle: df777801e made the
     * trigger the only reasoning toggle, so `Collapse thought` and
     * click-body-to-collapse (with its focus return) no longer exist. The body
     * is `role='region'` named `${label} details` in
     * `chat-message-reasoning.tsx`. */
    await expectVisible(page.getByRole('region', { name: 'Thought briefly details' }).last(), 60_000);
    const thoughtSummary = page.getByText('Confirming test completion and readiness', { exact: true });
    await expectVisible(thoughtSummary, 60_000);
    expect(await thoughtSummary.evaluate((element) => getComputedStyle(element).fontStyle)).toBe('italic');
    expect(await thoughtSummary.evaluate((element) => getComputedStyle(element).fontWeight)).toBe('400');

    const testActivity = page.getByRole('button', { name: /(?:^|, )ran tests$/iu }).last();
    await expectVisible(testActivity, 60_000);
    await testActivity.click();
    /* The card counts the requirements GeoSpec selected (`total`). Since
     * 7409bf77af that is the runner's selected tests, not the failure rows, so
     * `missing_geospec_file` alone is 0 requirements, which the card reads as "No tests ran". */
    expect(evidence).toMatch(/"failures":\[\{"id":"missing_geospec_file"/u);
    expect(evidence).toMatch(/"total":0,/u);
    await expectVisible(page.getByText(testRunHeadline(0)), 60_000);

    /* 4. The real desktop banner returns the exact standing option the user
     * chose. The fixture echoes that id from the ACP response, while the durable
     * interrupt proves the UI did not merely dismiss itself locally. */
    for (const [name, optionId] of [
      ['Allow', 'allow'],
      ['Allow for this session', 'allow-session'],
      ['Always allow', 'allow-always'],
    ]) {
      const priorLog = readFileSync(eventsPath, 'utf8');
      // oxlint-disable-next-line no-await-in-loop -- each choice resolves a separate real ACP permission request.
      await submitPrompt(page, 'approval round trip');
      // oxlint-disable-next-line no-await-in-loop -- wait for this request before selecting its exact offered option.
      await expectVisible(page.getByRole('region', { name: 'Approval required' }), 60_000);
      // oxlint-disable-next-line no-await-in-loop -- user choices are ordered turns.
      await page.getByRole('button', { name, exact: true }).click();
      // oxlint-disable-next-line no-await-in-loop -- the durable outcome must belong to this turn.
      await expect
        .poll(() => readFileSync(eventsPath, 'utf8').slice(priorLog.length), { timeout: 60_000 })
        .toMatch(new RegExp(`"phase":"resolved".*"optionId":"${optionId}"`, 'u'));
      // oxlint-disable-next-line no-await-in-loop -- adapter echo proves the selected option crossed the wire.
      await expect
        .poll(() => readFileSync(eventsPath, 'utf8').slice(priorLog.length), { timeout: 60_000 })
        .toMatch(new RegExp(`"role":"tool-output".*"optionId":"${optionId}"`, 'u'));
      // oxlint-disable-next-line no-await-in-loop -- settle the current banner before starting the next turn.
      await expect.poll(async () => page.getByRole('region', { name: 'Approval required' }).count()).toBe(0);
      // oxlint-disable-next-line no-await-in-loop -- a resolved tool is not yet a settled turn.
      await expect
        .poll(() => readFileSync(eventsPath, 'utf8').slice(priorLog.length), { timeout: 60_000 })
        .toContain('"state":"completed"');
    }

    /* 5. Still an external turn: the gateway saw nothing. */
    expect(fixture.gatewayRequests.length).toBe(gatewayCallsBefore);

    console.info(`[desktop-e2e] mcp chat=${chatId} project=${projectRootNow()}`);
  } catch (error) {
    await session.capture('mcp-fixture-failure');
    throw error;
  }
});
