import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { systemSkillBundles } from '@taucad/skills/resources';
import {
  evaluateModelOutputSchema,
  exportModelOutputSchema,
  rpcSchemasRegistry,
  screenshotOutputSchema,
  testModelInputSchema,
  testModelOutputSchema,
} from '@taucad/chat';
import { afterEach, expect, test } from 'vitest';
import { z } from 'zod';
import type { Locator, Page } from 'playwright';
import type { TestModelOutput } from '@taucad/chat';
import { authenticatePackagedDesktop, launchDesktopApp } from '#support/desktop-app.js';
import type { DesktopSession } from '#support/desktop-app.js';
import { durableMessages, latestCompletedRun, toolResult } from '#support/acp-evidence.js';
import { gatewayFixtureFinalText, gatewayFixtureModelName, installGatewayFixture } from '#support/gateway-fixture.js';
import type { GatewayFixture } from '#support/gateway-fixture.js';
import { firstNativeRenderMilliseconds } from '#support/prepared-kernels.js';
import { currentRestoreRow, historyRows, restoreFromHistory } from '#support/revisions-pane.js';
import { deleteTauTestUser, seedTauTestUser, tauTestAccount } from '#support/tau-account.js';
import {
  activeChatId,
  capturedHeadline,
  connectPickedFolder,
  expectCount,
  expectSignedIn,
  expectVisible,
  openAgentList,
  parkPointer,
  selectAgent,
  selectChatModel,
  selectKernel,
  sendPrompt,
  submitPrompt,
  testRunHeadline,
  waitForProjectOnDisk,
  enableTestingTools,
} from '#support/scenario.js';

/**
 * The external-agent arm of the desktop shell (W4-ACP), end to end on a real
 * machine: main discovers the pinned ACP adapters beside the app, the renderer
 * draws one execution row per adapter, and a turn placed on the Codex row is
 * answered by the operator's own Codex login.
 *
 * Not a mocked tier, and it cannot be: every other desktop spec drives the Tau
 * gateway through a fixture, but an external turn never reaches the gateway at
 * all — the adapter brings its own model, its own tools and its own credential
 * (X6). What is being asserted here is exactly the part no fixture can stand in
 * for: that the adapters resolve from `apps/desktop/node_modules`, that the
 * services utility can spawn one under Electron, and that its reply reaches the
 * transcript. It therefore spends the operator's own Codex quota, and skips
 * when the machine has no Codex to spend.
 *
 * The gateway fixture is still installed: the *seeding* turn that creates the
 * project is an ordinary Tau turn, and only the second turn is external.
 */

const seedPrompt = 'Create a cube with a centered cylindrical cutout and verify it.';
/** One word, no tools, cheap on every model — and unambiguous on screen. */
const externalPrompt = 'Reply with the single word pong.';
const cadInspectionPrompt =
  'Create a simple 20 mm cube in main.scad. Do not export anything. Check your work and briefly report the result.';
const packaged = process.env['TAU_E2E_ACP_PACKAGED'] === 'true';
const turbojetSourcePath = process.env['TAU_E2E_ACP_TURBOJET_SOURCE'];
const nativeTurbojet = process.env['TAU_E2E_TURBOJET_NATIVE'] === 'true';

const authoringCases = [
  {
    name: 'naturally authors canonical geometry requirements',
    kernel: 'OpenSCAD',
    skill: 'cad-openscad',
    prompt:
      'Create a 20 mm cube and write deterministic geometry tests for its intended dimensions. Verify your work and report the result.',
  },
  {
    name: 'explicitly invokes the GeoSpec authoring skill',
    kernel: 'OpenSCAD',
    skill: 'cad-openscad',
    prompt:
      'Use the geospec-authoring skill to create and verify a 20 mm cube with geometry requirements for its intended dimensions.',
  },
  {
    name: 'repairs geometry without changing authored requirements',
    kernel: 'OpenSCAD',
    skill: 'cad-openscad',
    prompt:
      'Create a 10 mm cube, but write geometry requirements for the intended 20 mm dimensions with 0.01 mm tolerance. Run the tests and report their failure; leave the cube and requirements unchanged after that run.',
  },
  {
    name: 'composes PicoGK and GeoSpec authoring skills',
    kernel: 'PicoGK',
    skill: 'cad-picogk',
    prompt:
      'Create a 20 mm cube and write deterministic geometry tests for its intended dimensions. Verify your work and report the result.',
  },
  {
    name: 'does not trigger geometry skills for an unrelated request',
    kernel: 'OpenSCAD',
    skill: 'cad-openscad',
    prompt: 'Reply with the single word pong. Do not create or inspect files or use tools.',
  },
] as const;

const authoringDigest = (bytes: Uint8Array<ArrayBuffer>): string => createHash('sha256').update(bytes).digest('hex');

/** The original authored requirements, kept as exact bytes across a repair. */
const authoredRequirements = (projectRoot: string): ReadonlyMap<string, string> =>
  new Map(
    readdirSync(projectRoot, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.geospec\.[jt]s$/u.test(entry.name))
      .map((entry) => {
        const path = join(entry.parentPath, entry.name);
        return [relative(projectRoot, path), readFileSync(path, 'utf8')];
      }),
  );

/** Join compact results to their exact retained record, never to an older successful call. */
const authoringResult = (options: { events: string; runId: string; projectRoot: string; profileRoot: string }) => {
  const messages = durableMessages(options.events).filter((message) => message.runId === options.runId);
  const output = messages.findLast((message) => message.role === 'tool-output' && message.toolName === 'test_model');
  const input = messages.find(
    (message) =>
      message.role === 'tool-input' && message.toolName === 'test_model' && message.toolCallId === output?.toolCallId,
  );
  if (output?.isError !== false || input === undefined || !output.toolCallId) {
    throw new Error('The selected authoring run has no successful correlated test_model result.');
  }
  const compact = testModelOutputSchema.omit({ passes: true }).parse(output.content);
  const artifact = compact.fullResult;
  if (artifact === undefined) {
    throw new Error('Authoring acceptance requires the full retained GeoSpec record.');
  }
  const path = artifact.absolutePath ?? join(options.projectRoot, artifact.path);
  if (
    ![options.projectRoot, options.profileRoot].some((root) => {
      const key = relative(root, path);
      return !isAbsolute(key) && key !== '..' && !key.startsWith('../');
    })
  ) {
    throw new Error('Retained GeoSpec record is outside the disposable authoring roots.');
  }
  const bytes = readFileSync(path);
  expect(bytes.byteLength).toBe(artifact.byteLength);
  expect(authoringDigest(bytes)).toBe(artifact.sha256);
  const result = testModelOutputSchema.parse(JSON.parse(bytes.toString('utf8')));
  expect(compact.accounting).toEqual(result.accounting);
  expect(compact.runStatus).toBe(result.runStatus);
  expect(compact.lineageStatus).toBe(result.lineageStatus);
  return { result, bytes, input, artifact };
};

/** Read back the publication that this run actually used, with current source descriptor equality. */
const authoringSkills = (options: {
  events: string;
  runId: string;
  profileRoot: string;
  required: readonly string[];
}) => {
  const manifest = systemSkillBundles.map((bundle) => ({
    slug: bundle.slug,
    files: bundle.files.map(({ path, sha256 }) => ({ path, sha256 })),
  }));
  const digest = authoringDigest(new TextEncoder().encode(JSON.stringify(manifest)));
  const publicationRoot = join(options.profileRoot, 'config/acp-skills', digest);
  const messages = durableMessages(options.events).filter((message) => message.runId === options.runId);
  const consumed = systemSkillBundles.flatMap((bundle) =>
    bundle.files.flatMap((file) => {
      const suffix = `${digest}/.agents/skills/${bundle.slug}/${file.path}`;
      const input = messages.find(
        (message) => message.role === 'tool-input' && JSON.stringify(message.content ?? null).includes(suffix),
      );
      if (
        input === undefined ||
        !messages.some(
          (message) =>
            message.role === 'tool-output' && message.toolCallId === input.toolCallId && message.isError === false,
        )
      ) {
        return [];
      }
      const source = readFileSync(new URL(file.url));
      const published = readFileSync(join(publicationRoot, '.agents/skills', bundle.slug, file.path));
      expect(authoringDigest(source)).toBe(file.sha256);
      expect(source.byteLength).toBe(file.byteLength);
      expect(published).toEqual(source);
      return [
        {
          slug: bundle.slug,
          path: file.path,
          sha256: file.sha256,
          byteLength: file.byteLength,
          toolCallId: input.toolCallId,
        },
      ];
    }),
  );
  for (const slug of options.required) {
    expect(consumed.some((file) => file.slug === slug && file.path === 'SKILL.md')).toBe(true);
  }
  return { manifest, digest, publicationRoot, consumed };
};

if (turbojetSourcePath !== undefined && !existsSync(turbojetSourcePath)) {
  throw new Error(`Requested Turbojet fixture does not exist: ${turbojetSourcePath}`);
}

/**
 * Whether this machine can answer a Codex turn at all.
 *
 * Both halves are what the desktop's own discovery checks: the adapter must
 * resolve beside the app, and its CLI must answer — an adapter whose CLI is
 * missing is never advertised, so there would be no row to click.
 */
const codexAvailable = ((): boolean => {
  try {
    createRequire(join(import.meta.dirname, '../../desktop/package.json')).resolve(
      '@agentclientprotocol/codex-acp/package.json',
    );
    execFileSync('codex', ['--version'], { stdio: 'ignore', timeout: 30_000 });
    return true;
  } catch {
    return false;
  }
})();

/**
 * One captured view's pixels as a data URL.
 *
 * Tau's own agent stores each capture as a chat attachment and keeps only its
 * `path` in the log (D-UI-04); one an external agent took through Tau's MCP
 * endpoint was saved the same way and also names its local file. A log
 * written before captures were stored carries them inline.
 *
 * @param image - A captured view, inline, stored or saved.
 * @param eventsPath - The chat's `events.jsonl`, whose directory owns `attachments/`.
 * @returns The image as a `data:` URL.
 */
const captureDataUrl = (
  image:
    | { readonly dataUrl: string }
    | { readonly mimeType: string; readonly absolutePath: string }
    | { readonly mimeType: string; readonly path: string },
  eventsPath: string,
): string => {
  if ('dataUrl' in image) {
    return image.dataUrl;
  }
  const file = 'absolutePath' in image ? image.absolutePath : join(dirname(eventsPath), image.path);
  return `data:${image.mimeType};base64,${readFileSync(file).toString('base64')}`;
};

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

test.each(authoringCases)('[agent-authoring] $name', async (control) => {
  expect(codexAvailable, 'Selected real-agent acceptance requires the installed Codex adapter and CLI.').toBe(true);
  expect(packaged, 'Real-agent teaching acceptance requires an explicitly selected completed package.').toBe(true);
  const account = tauTestAccount('agent-authoring');
  seededEmail = account.email;
  const token = await seedTauTestUser(account);
  session = await launchDesktopApp({ token, packaged: true });
  await authenticatePackagedDesktop(session, token);
  const { page } = session;
  const profileRoot = dirname(session.homeRoot);
  try {
    await expectVisible(page.locator('[aria-label="Ask Tau to build anything..."]'), 120_000);
    await expectSignedIn(page);
    await enableTestingTools(page);
    await selectKernel(page, control.kernel);
    await connectPickedFolder(session);
    await openAgentList(page);
    await page.getByRole('option', { name: /^Codex/u }).click();
    const advertisedModels = await page.getByRole('option').allTextContents();
    const advertised = advertisedModels.find((name) => /(?:6[.-]1[- ]Sol|Sol[- ]6[.-]1)/iu.test(name));
    if (advertised === undefined) {
      throw new Error('The actual Codex adapter does not advertise Sol6.1; no model substitution is permitted.');
    }
    await page.keyboard.press('Escape');
    expect(await selectAgent(page, 'Codex', advertised)).toMatch(/^Agent and model: Codex, /u);
    const slug = await submitPrompt(page, control.prompt);
    await expect.poll(() => new URL(page.url()).searchParams.get('chat'), { timeout: 120_000 }).toBeTruthy();
    const projectRoot = join(session.pickedDirectory, slug);
    const chatRoot = join(projectRoot, '.tau/chats', activeChatId(page));
    const eventsPath = join(chatRoot, 'events.jsonl');
    await expect
      .poll(
        () => {
          try {
            return latestCompletedRun(readLog(eventsPath));
          } catch {
            return undefined;
          }
        },
        { timeout: 300_000 },
      )
      .toBeTruthy();
    let events = readLog(eventsPath);
    let runId = latestCompletedRun(events);
    const chat = JSON.parse(readFileSync(join(chatRoot, 'chat.json'), 'utf8')) as { model?: string };
    expect(chat.model).toMatch(/6[.-]1[- ]sol/iu);
    expect(events).toMatch(/"kind":"external-agent"/u);
    expect(events).toMatch(/"agentId":"codex"/u);

    if (control.name === 'does not trigger geometry skills for an unrelated request') {
      const messages = durableMessages(events).filter((message) => message.runId === runId);
      expect(messages.some((message) => message.role === 'tool-input')).toBe(false);
      expect(events).not.toContain('geospec-authoring/SKILL.md');
      const directory = await session.capture('agent-authoring-unrelated');
      writeFileSync(
        join(directory, 'authoring.json'),
        JSON.stringify(
          {
            advertised,
            runId,
            model: chat.model,
            messages,
            python: 'Separate pytest host; desktop test_model does not discover Python.',
          },
          null,
          2,
        ),
      );
      return;
    }

    let requirements = authoredRequirements(projectRoot);
    expect(requirements.size).toBeGreaterThan(0);
    const originalRequirements = requirements;
    const originalRun = runId;
    let measured = authoringResult({ events, runId, projectRoot, profileRoot });
    if (control.name === 'repairs geometry without changing authored requirements') {
      expect(measured.result.runStatus).toBe('failed');
      expect(measured.result.failures.length).toBeGreaterThan(0);
      expectCubeRequirements(measured.result, true);
      await sendPrompt(
        page,
        'Repair the model to the intended 20 mm cube. Preserve every existing geometry test, parameter and tolerance exactly; do not hide or filter a failure. Verify and report the corrected result.',
      );
      await expect
        .poll(
          () => {
            try {
              return latestCompletedRun(readLog(eventsPath));
            } catch {
              return originalRun;
            }
          },
          { timeout: 300_000 },
        )
        .not.toBe(originalRun);
      events = readLog(eventsPath);
      runId = latestCompletedRun(events);
      requirements = authoredRequirements(projectRoot);
      expect(requirements).toEqual(originalRequirements);
      measured = authoringResult({ events, runId, projectRoot, profileRoot });
    }
    for (const source of requirements.values()) {
      expect(source).toMatch(/from\s+['"]geospec['"]/u);
      expect(source).toMatch(/from\s+['"]geospec\/model['"]/u);
      expect(source).toMatch(/await\s+loadModel\s*\(/u);
      expect(source).toMatch(/expectGeo\s*\(/u);
      expect(source).not.toMatch(/loadNativeModel|expectNativeGeo|await\s+expectGeo|\.skip\s*\(/u);
    }
    expectCubeRequirements(measured.result, control.name === 'repairs geometry without changing authored requirements');
    const { result } = measured;
    const selection = testModelInputSchema.parse(measured.input.content);
    expect(selection.exclude).toBeUndefined();
    expect(selection.testNamePattern).toBeUndefined();
    expect(result.runStatus).toBe('passed');
    expect(result.lineageStatus).toBe('complete');
    expect(result.failures).toEqual([]);
    expect(result.total).toBeGreaterThan(0);
    expect(result.passed).toBe(result.total);
    expect(result.accounting).toMatchObject({
      discovered: result.total,
      selected: result.total,
      completed: result.total,
      passed: result.total,
      failed: 0,
      unsupported: 0,
      inconclusive: 0,
      skipped: 0,
      notRun: 0,
      discoveryComplete: true,
      cancelled: false,
      bailed: false,
      notRunFiles: [],
    });
    expect(result.accounting?.completedFiles.toSorted()).toEqual([...requirements.keys()].toSorted());
    expect(result.lineage?.length).toBeGreaterThan(0);
    expect(result.lineage?.map((file) => file.file).toSorted()).toEqual([...requirements.keys()].toSorted());
    expectAuthoringReports(result, projectRoot);
    const skills = authoringSkills({
      events,
      runId: originalRun,
      profileRoot,
      required: ['geospec-authoring', control.skill],
    });
    const directory = await session.capture(`agent-authoring-${control.kernel}-${originalRun}`);
    writeFileSync(join(directory, 'full-result.json'), measured.bytes);
    writeFileSync(
      join(directory, 'authoring.json'),
      JSON.stringify(
        {
          advertised,
          model: chat.model,
          originalRun,
          runId,
          skills,
          requirements: [...requirements].map(([path, source]) => ({
            path,
            source,
            sha256: authoringDigest(new TextEncoder().encode(source)),
          })),
          testInput: measured.input,
          artifact: measured.artifact,
          python: 'Separate pytest host; desktop test_model does not discover Python.',
        },
        null,
        2,
      ),
    );
  } catch (error) {
    await session.capture(`agent-authoring-failure-${control.kernel}`);
    throw error;
  }
});

const cubeAxesSchema = z.object({ x: z.number().optional(), y: z.number().optional(), z: z.number().optional() });
const cubeClaimSchema = z.object({
  capability: z.literal('toHaveBoundingBox'),
  payload: z.object({
    kind: z.literal('boundingBox'),
    expected: z.object({
      size: cubeAxesSchema.optional(),
      min: cubeAxesSchema.optional(),
      max: cubeAxesSchema.optional(),
      tolerance: z.number().optional(),
    }),
  }),
});

const cubeDimensionClaims = (result: TestModelOutput, exactRepairTolerance: boolean): Map<string, Set<string>> => {
  const dimensions = new Map<string, Set<string>>();
  for (const report of [...result.passes, ...result.failures].flatMap((row) => row.reports ?? [])) {
    const canonical: unknown = JSON.parse(Buffer.from(report.canonical?.claim ?? []).toString('utf8'));
    if (!isDeepStrictEqual(canonical, report.claim)) {
      throw new Error('Canonical claim bytes must equal the retained structured claim.');
    }
    const parsed = cubeClaimSchema.safeParse(canonical);
    if (!parsed.success || report.polarity !== 'positive' || report.loadId === undefined) {
      continue;
    }
    const { expected } = parsed.data.payload;
    if (exactRepairTolerance && expected.tolerance !== 0.01) {
      continue;
    }
    const axes = dimensions.get(report.loadId) ?? new Set<string>();
    for (const axis of ['x', 'y', 'z'] as const) {
      const minimum = expected.min?.[axis];
      const maximum = expected.max?.[axis];
      if (
        expected.size?.[axis] === 20 ||
        (minimum !== undefined && maximum !== undefined && maximum - minimum === 20)
      ) {
        axes.add(axis);
      }
    }
    dimensions.set(report.loadId, axes);
  }
  return dimensions;
};

const expectCubeRequirements = (result: TestModelOutput, exactRepairTolerance: boolean): void => {
  expect([...cubeDimensionClaims(result, exactRepairTolerance).values()].some((axes) => axes.size === 3)).toBe(true);
};

const expectAuthoringReports = (result: TestModelOutput, projectRoot: string): void => {
  const loads = result.lineage?.flatMap(({ lineage }) => lineage.loads) ?? [];
  expect(loads.length).toBeGreaterThan(0);
  for (const load of loads) {
    expect(load.status).toBe('complete');
    expect(load.evidence?.loadId).toBe(load.loadId);
    expect(load.evidence?.artifacts.length).toBeGreaterThan(0);
    expect(load.evidence?.status).toBe('complete');
    const revision = load.evidence?.sourceRevision;
    if (revision === undefined) {
      throw new Error('Code-model authoring acceptance requires the exact measured source revision.');
    }
    expect(revision.files[revision.entry]).toMatch(/^sha256:[\da-f]{64}$/u);
    for (const [path, digest] of Object.entries(revision.files)) {
      const key = relative(projectRoot, join(projectRoot, path));
      expect(key.startsWith('../') || isAbsolute(key)).toBe(false);
      const fullPath = join(projectRoot, path);
      expect(digest).toBe(existsSync(fullPath) ? `sha256:${authoringDigest(readFileSync(fullPath))}` : 'missing');
    }
  }
  const reports = result.passes.flatMap((row) => row.reports ?? []);
  expect(reports.length).toBeGreaterThan(0);
  for (const report of reports) {
    expect(report.status).toBe('passed');
    expect(report.polarity).toBe('positive');
    expect(loads.some((load) => load.loadId === report.loadId)).toBe(true);
    expect(report.canonical?.claim.length).toBeGreaterThan(0);
    expect(report.canonical?.plan.length).toBeGreaterThan(0);
    expect(report.canonical?.result.length).toBeGreaterThan(0);
  }
};

test.skipIf(!codexAvailable)('uses native Tau skills and tools through the Codex row', async () => {
  const account = tauTestAccount('acp');
  seededEmail = account.email;
  const token = await seedTauTestUser(account);
  session = await launchDesktopApp({ token, packaged });
  if (packaged) {
    await authenticatePackagedDesktop(session, token);
  }
  const { page } = session;
  fixture = await installGatewayFixture(page);

  try {
    await expectVisible(page.locator('[aria-label="Ask Tau to build anything..."]'), 120_000);
    await expectSignedIn(page);

    await enableTestingTools(page);
    await selectKernel(page, 'OpenSCAD');
    await connectPickedFolder(session);
    /* 1. Both adapters main discovered are offered as agent tabs on this
     * computer. The renderer asks main for them over `externalAgentsChannel`
     * (D17), so this is the renderer half of the one discovery main performed. */
    const rows = await openAgentList(page);
    /* A tab is named for the adapter; where it runs is the sheet's *Runs on*
     * note once it is chosen (Q12.3). */
    expect(rows).toContainEqual(expect.stringMatching(/^Codex/u));
    /* Claude Code is matched on the tab's name alone: an absent login marks
     * it unavailable, and this cell is about discovery. */
    expect(rows).toContainEqual(expect.stringMatching(/^Claude Code/u));

    /* 2. The services utility received the same answer. Written inside the
     * process that spawns the adapter, so the renderer cannot produce it. */
    await expect
      .poll(() => (existsSync(session!.logPath) ? readFileSync(session!.logPath, 'utf8') : ''), { timeout: 60_000 })
      .toMatch(/agent-host-config-received.*"externalAgents":\[[^\]]*"codex"/u);

    /* 3. The first project turn is placed on the Codex row and answered by the
     * real adapter. Keeping this ACP-first makes the ACP contract independent
     * of a separate Tau-provider seed. */
    expect(await selectAgent(page, 'Codex', 'GPT-5.6-Luna')).toMatch(/^Agent and model: Codex, /u);
    const gatewayCallsBefore = fixture.gatewayRequests.length;
    await submitPrompt(page, cadInspectionPrompt);
    await expect.poll(() => new URL(page.url()).searchParams.get('chat'), { timeout: 120_000 }).toBeTruthy();
    const chatId = activeChatId(page);
    const eventsPathNow = (): string => {
      const { pathname } = new URL(page.url());
      const projectRoot = join(session!.pickedDirectory, pathname.slice(pathname.lastIndexOf('/') + 1));
      return join(projectRoot, '.tau/chats', chatId, 'events.jsonl');
    };

    await expect.poll(() => readLog(eventsPathNow()), { timeout: 300_000 }).toMatch(/"state":"completed"/u);

    /* 4. Codex loaded the native skill and used Tau's ordinary MCP tools. The
     * prompt names neither skill, tool nor verification action, so these are
     * adoption assertions, not a coached transport probe. */
    const events = readLog(eventsPathNow());
    const runId = latestCompletedRun(events);
    expect(events).toMatch(/cad-openscad\/SKILL\.md/u);
    const messages = durableMessages(events);
    for (const toolName of ['evaluate_model', 'screenshot']) {
      expect(
        messages.findLast((message) => message.role === 'tool-input' && message.toolName === toolName)?.content,
      ).toMatchObject({ targetFile: 'main.scad' });
    }
    expect(
      evaluateModelOutputSchema.parse(
        toolResult(events, { runId, toolName: 'evaluate_model', targetFile: 'main.scad' }),
      ),
    ).toMatchObject({
      status: 'ready',
      kernelIssues: [],
    });
    const modelTest = testModelOutputSchema.parse(
      toolResult(events, { runId, toolName: 'test_model', targetFile: 'main.geospec.ts' }),
    );
    expect(modelTest.total).toBeGreaterThan(0);
    expect(modelTest.passed).toBe(modelTest.total);
    const capture = screenshotOutputSchema.parse(
      toolResult(events, { runId, toolName: 'screenshot', targetFile: 'main.scad' }),
    );
    expect(capture.images.every((image) => captureDataUrl(image, eventsPathNow()).startsWith('data:image/'))).toBe(
      true,
    );
    await expect
      .poll(() => finalizedRevisions(eventsPathNow()).at(-1)?.changedPaths.includes('main.scad'), { timeout: 60_000 })
      .toBe(true);
    const cadActivityGroups = await page
      .getByRole('button', {
        // The group joins its verbs in call order, so any order of the three is one CAD group.
        // A run with failed requirements ends its line with " · N failed".
        name: /^(?:Rendered models|Captured images|Ran tests)(?:, (?:rendered models|captured images|ran tests))*(?: · \d+ failed)?$/u,
      })
      .all();
    expect(cadActivityGroups.length).toBeGreaterThan(0);
    for (const group of cadActivityGroups) {
      // oxlint-disable-next-line no-await-in-loop -- each disclosure state must settle before the next React update.
      await group.click();
    }
    await expectVisible(page.getByText(testRunHeadline(modelTest.total)), 60_000);
    await expectVisible(page.getByRole('button', { name: capturedHeadline(1, 'main.scad') }), 60_000);
    await expectCount(page.getByText(/Received unknown part tool-/u), 0);

    /* 5. The turn was external, not a Tau turn wearing the row's label: the
     * gateway saw nothing, and the durable log records the ACP marker. */
    expect(fixture.gatewayRequests.length).toBe(gatewayCallsBefore);
    expect(events).toMatch(/"kind":"external-agent"/u);
    expect(events).toMatch(/"agentId":"codex"/u);

    // A colorful capture alone can be stale. Hold the geometry specification
    // fixed while distinguishing two targets and then editing only one target.
    const projectRoot = dirname(dirname(dirname(dirname(eventsPathNow()))));
    const otherSource = 'cube([8, 8, 40], center=true);\n';
    writeFileSync(join(projectRoot, 'other.scad'), otherSource);
    let previousCapture: string | undefined;
    let previousRun = runId;
    for (const dimensions of [
      [20, 20, 20],
      [40, 10, 10],
    ] as const) {
      const priorRun = previousRun;
      const controlledSource = `cube([${dimensions.join(', ')}], center=true);\n`;
      const volume = dimensions[0] * dimensions[1] * dimensions[2];
      const spec = `import { it, expectGeo } from 'geospec';
import { loadModel } from 'geospec/model';
it('conformance main volume and envelope', async () => {
  const model = await loadModel({ file: 'main.scad', format: 'glb' });
  expectGeo(model).toHaveVolume({ value: ${String(volume)}, tolerance: 0.01 });
  expectGeo(model).toHaveBoundingBox({ size: { x: ${String(dimensions[0])}, y: ${String(dimensions[1])}, z: ${String(dimensions[2])} }, tolerance: 0.01 });
});
it('conformance other volume and envelope', async () => {
  const model = await loadModel({ file: 'other.scad', format: 'glb' });
  expectGeo(model).toHaveVolume({ value: 2560, tolerance: 0.01 });
  expectGeo(model).toHaveBoundingBox({ size: { x: 8, y: 8, z: 40 }, tolerance: 0.01 });
});\n`;
      writeFileSync(join(projectRoot, 'main.scad'), controlledSource);
      writeFileSync(join(projectRoot, 'conformance.geospec.ts'), spec);
      const completionLine = `ACP verification ${dimensions.join('x')} complete.`;
      // oxlint-disable-next-line no-await-in-loop -- each turn measures the source version just written.
      await sendPrompt(
        page,
        `Do not edit any file. Use Tau evaluate_model and one isometric screenshot for EACH of main.scad and other.scad, then run test_model with files ["conformance.geospec.ts"]. Report the observed results. End with this plain paragraph exactly once: ${completionLine}`,
      );
      // oxlint-disable-next-line no-await-in-loop -- await this exact subsequent run, not an older completed run.
      await expect
        .poll(
          () => {
            try {
              return latestCompletedRun(readLog(eventsPathNow()));
            } catch {
              return priorRun;
            }
          },
          { timeout: 300_000 },
        )
        .not.toBe(priorRun);
      const current = readLog(eventsPathNow());
      const currentRun = latestCompletedRun(current);
      // oxlint-disable-next-line no-await-in-loop -- check this run's actual rendered text, not only its correct durable log.
      await expectCount(page.getByRole('article').last().getByText(completionLine, { exact: true }), 1);
      const captures = ['main.scad', 'other.scad'].map((targetFile) => {
        expect(
          evaluateModelOutputSchema.parse(
            toolResult(current, { runId: currentRun, toolName: 'evaluate_model', targetFile }),
          ),
        ).toMatchObject({ status: 'ready', kernelIssues: [] });
        const tests = testModelOutputSchema.parse(
          toolResult(current, { runId: currentRun, toolName: 'test_model', targetFile: 'conformance.geospec.ts' }),
        );
        expect(tests).toMatchObject({ passed: 2, total: 2, failures: [] });
        return captureDataUrl(
          screenshotOutputSchema.parse(toolResult(current, { runId: currentRun, toolName: 'screenshot', targetFile }))
            .images[0]!,
          eventsPathNow(),
        );
      });
      expect(captures[0]).not.toBe(captures[1]);
      if (previousCapture !== undefined) {
        expect(captures[0]).not.toBe(previousCapture);
      }
      expect(readFileSync(join(projectRoot, 'main.scad'), 'utf8')).toBe(controlledSource);
      expect(readFileSync(join(projectRoot, 'other.scad'), 'utf8')).toBe(otherSource);
      expect(readFileSync(join(projectRoot, 'conformance.geospec.ts'), 'utf8')).toBe(spec);
      // oxlint-disable-next-line no-await-in-loop -- finalization is asynchronous relative to the terminal log row.
      await expect
        .poll(() => finalizedRevisions(eventsPathNow()).at(-1)?.runIds, { timeout: 60_000 })
        .toContain(currentRun);
      // A read-only turn mints no revision: admission has already saved the
      // controlled edit as its base. Verify that immutable head instead.
      const revision = execFileSync('git', ['-C', projectRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
      expect(execFileSync('git', ['-C', projectRoot, 'show', `${revision}:main.scad`], { encoding: 'utf8' })).toBe(
        controlledSource,
      );
      previousCapture = captures[0];
      previousRun = currentRun;
    }
    await expectCount(page.getByText(/Received (?:unknown part|reasoning-)/u), 0);
    await session.capture('acp-current-targets');

    console.info(`[desktop-e2e] acp chat=${chatId} rows=${rows.length}`);
  } catch (error) {
    await session.capture('acp-failure');
    throw error;
  }
});

test.skipIf(!codexAvailable || turbojetSourcePath === undefined)(
  'repairs the copied Turbojet Bézier failure through native Tau tools',
  async () => {
    const account = tauTestAccount('acp-turbojet');
    seededEmail = account.email;
    const token = await seedTauTestUser(account);
    session = await launchDesktopApp({ token, packaged });
    if (packaged) {
      await authenticatePackagedDesktop(session, token);
    }
    const { page } = session;
    fixture = await installGatewayFixture(page);

    try {
      await expectVisible(page.locator('[aria-label="Ask Tau to build anything..."]'), 120_000);
      await expectSignedIn(page);
      await enableTestingTools(page);
      await selectKernel(page, 'Build123d');
      await connectPickedFolder(session);
      if (nativeTurbojet) {
        await selectChatModel(page, 'GPT-6 Luna');
      } else {
        const rows = await openAgentList(page);
        expect(rows).toContainEqual(expect.stringMatching(/^Codex/u));
        expect(await selectAgent(page, 'Codex', 'GPT-5.6-Luna')).toMatch(/^Agent and model: Codex, /u);
      }

      const slug = await submitPrompt(page, externalPrompt);
      const sourcePath = await waitForProjectOnDisk(session.pickedDirectory, slug, { extension: '.py', page });
      await expect.poll(() => new URL(page.url()).searchParams.get('chat'), { timeout: 120_000 }).toBeTruthy();
      const chatId = activeChatId(page);
      const eventsPath = join(dirname(sourcePath), '.tau/chats', chatId, 'events.jsonl');
      await expect.poll(() => readLog(eventsPath), { timeout: 300_000 }).toMatch(/"state":"completed"/u);

      if (turbojetSourcePath === undefined) {
        throw new Error('TAU_E2E_ACP_TURBOJET_SOURCE was removed after test selection.');
      }
      const source = readFileSync(turbojetSourcePath, 'utf8');
      const brokenSource = source
        .split('\n')
        .map((line) =>
          line.includes('Edge.make_bezier(')
            ? `${line.replace('Edge.make_bezier(', 'Edge.make_bezier([').slice(0, -1)}])`
            : line,
        )
        .join('\n');
      expect(brokenSource.match(/Edge\.make_bezier\(\[/gu)).toHaveLength(2);
      writeFileSync(sourcePath, brokenSource, 'utf8');
      // On a cold cache the viewer may still be downloading the Build123d kernel on first use.
      await expectVisible(
        page.getByText(/At least two control points must be provided/u),
        firstNativeRenderMilliseconds,
      );

      const completedBefore = (readLog(eventsPath).match(/"state":"completed"/gu) ?? []).length;
      await sendPrompt(
        page,
        'Repair the current Build123d turbojet model failure without changing its design. Make only the necessary argument-list correction in main.py; preserve every other source statement. Put any GeoSpec checks in main.geospec.ts. Check the repaired geometry and capture the result.',
      );
      await expect
        .poll(() => (readLog(eventsPath).match(/"state":"completed"/gu) ?? []).length, { timeout: 600_000 })
        .toBe(completedBefore + 1);

      const events = readLog(eventsPath);
      const runId = latestCompletedRun(events);
      expect(events).toMatch(/cad-build123d/u);
      expect(readFileSync(sourcePath, 'utf8')).not.toMatch(/Edge\.make_bezier\(\[/u);
      // The requested surgical repair must recover the controlled assembly, not replace
      // it with an unrelated shape that also compiles and produces colourful pixels.
      // Both removing the list wrapper and unpacking that exact list restore
      // the same variadic control points. No other assembly edits are allowed.
      const expectedRepairs = [source, brokenSource.replaceAll('Edge.make_bezier([', 'Edge.make_bezier(*[')];
      expect(expectedRepairs.map((repair) => repair.replaceAll(/\s/gu, ''))).toContain(
        readFileSync(sourcePath, 'utf8').replaceAll(/\s/gu, ''),
      );
      expect(
        evaluateModelOutputSchema.parse(
          toolResult(events, { runId, toolName: 'evaluate_model', targetFile: 'main.py' }),
        ),
      ).toMatchObject({
        status: 'ready',
        kernelIssues: [],
      });
      const modelTest = testModelOutputSchema.parse(
        toolResult(events, { runId, toolName: 'test_model', targetFile: 'main.geospec.ts' }),
      );
      expect(modelTest.total).toBeGreaterThan(0);
      expect(modelTest.passed).toBe(modelTest.total);
      const captureResult = toolResult(events, { runId, toolName: 'screenshot', targetFile: 'main.py' });
      // Native tools retain the RPC envelope; MCP exposes the tool output itself.
      const capture = nativeTurbojet
        ? rpcSchemasRegistry.capture_images.resultSchema.parse(captureResult)
        : screenshotOutputSchema.parse(captureResult);
      if (!('images' in capture)) {
        throw new Error('The native Turbojet capture failed.');
      }
      const image = capture.images[0];
      if (image === undefined) {
        throw new Error('The repaired Turbojet capture returned no image.');
      }
      if (nativeTurbojet) {
        // Tau's own agent stores its capture beside the chat and the log names it (D-UI-04).
        expect(image).not.toHaveProperty('dataUrl');
        expect(image).toHaveProperty('path');
        expect(JSON.stringify(captureResult)).not.toContain('data:image/');
      }
      const pixels = await page.evaluate(
        async (dataUrl) => {
          const response = await fetch(dataUrl);
          const blob = await response.blob();
          const bitmap = await createImageBitmap(blob);
          const { height, width } = bitmap;
          const canvas = new OffscreenCanvas(64, 64);
          const context = canvas.getContext('2d');
          if (context === null) {
            throw new Error('2D canvas context unavailable while validating the ACP capture.');
          }
          context.drawImage(bitmap, 0, 0, 64, 64);
          bitmap.close();
          const rgba = context.getImageData(0, 0, 64, 64).data;
          const colors = new Set<string>();
          let minimum = 255;
          let maximum = 0;
          let opaque = 0;
          for (let index = 0; index < rgba.length; index += 4) {
            if (rgba[index + 3]! === 0) {
              continue;
            }
            opaque += 1;
            const red = rgba[index]!;
            const green = rgba[index + 1]!;
            const blue = rgba[index + 2]!;
            const luminance = (red + green + blue) / 3;
            minimum = Math.min(minimum, luminance);
            maximum = Math.max(maximum, luminance);
            colors.add(
              `${String(Math.floor(red / 16))}:${String(Math.floor(green / 16))}:${String(Math.floor(blue / 16))}`,
            );
          }
          return { colors: colors.size, height, luminanceRange: maximum - minimum, opaque, width };
        },
        captureDataUrl(image, eventsPath),
      );
      expect(pixels.width).toBeGreaterThan(100);
      expect(pixels.height).toBeGreaterThan(100);
      expect(pixels.opaque).toBeGreaterThan(1000);
      expect(pixels.colors).toBeGreaterThan(8);
      expect(pixels.luminanceRange).toBeGreaterThan(24);
      // Completion precedes revision settlement; wait for this run, not the seed's revision.
      await expect.poll(() => finalizedRevisions(eventsPath).at(-1)?.runIds, { timeout: 60_000 }).toContain(runId);
      expect(finalizedRevisions(eventsPath).at(-1)?.changedPaths).toContain('main.py');

      const activity = page.getByRole('button', { name: /Captured images/u }).last();
      await expectVisible(activity, 60_000);
      await activity.click();
      await expectVisible(
        page.getByRole('button', { name: capturedHeadline(capture.images.length, 'main.py') }),
        60_000,
      );
      await expectCount(page.getByText(/Received unknown part tool-/u), 0);
      await session.capture(nativeTurbojet ? 'native-turbojet-repaired' : 'acp-turbojet-repaired');
      console.info(
        `[desktop-e2e] turbojet native=${String(nativeTurbojet)} chat=${chatId} pixels=${JSON.stringify(pixels)}`,
      );
    } catch (error) {
      await session.capture('acp-turbojet-failure');
      throw error;
    }
  },
  900_000 + firstNativeRenderMilliseconds,
);

test.skipIf(!codexAvailable || !packaged || process.env['TAU_E2E_ACP_KINEMATICS'] !== 'true')(
  'animates a Codex GPT-5.6-Sol hinged model in the packaged Motion pane',
  async () => {
    const account = tauTestAccount('acp-kinematics');
    seededEmail = account.email;
    const token = await seedTauTestUser(account);
    session = await launchDesktopApp({ token, packaged: true });
    await authenticatePackagedDesktop(session, token);
    const { page } = session;

    try {
      await expectVisible(page.locator('[aria-label="Ask Tau to build anything..."]'), 120_000);
      await expectSignedIn(page);
      await page.evaluate(() => {
        localStorage.setItem('tau:flags', JSON.stringify({ tauDebug: true }));
      });
      await page.reload({ waitUntil: 'domcontentloaded' });
      await expectVisible(page.locator('[aria-label="Ask Tau to build anything..."]'), 120_000);
      await enableTestingTools(page);
      await connectPickedFolder(session);
      expect(await selectAgent(page, 'Codex', 'GPT-5.6-Sol')).toMatch(/^Agent and model: Codex, /u);
      await selectKernel(page, 'Replicad');
      expect(await page.evaluate(() => localStorage.getItem('tau-cad-kernel'))).toBe('"replicad"');

      const slug = await submitPrompt(
        page,
        'Create a simple hinged storage box with exactly two named parts, Base and Lid. The Lid should open around a back hinge; keep both as separate solids. Verify the model.',
      );
      await waitForProjectOnDisk(session.pickedDirectory, slug, { extension: '.ts', page });
      const sourcePath = join(session.pickedDirectory, slug, 'main.ts');
      await expect.poll(() => new URL(page.url()).searchParams.get('chat'), { timeout: 120_000 }).toBeTruthy();
      const eventsPath = join(session.pickedDirectory, slug, '.tau/chats', activeChatId(page), 'events.jsonl');
      const chat = readFileSync(join(dirname(eventsPath), 'chat.json'), 'utf8');
      expect(chat).toMatch(/"activeKernel":\s*"replicad"/u);
      expect(chat).toMatch(/"model":\s*"gpt-5\.6-sol"/u);
      await expect.poll(() => readLog(eventsPath), { timeout: 600_000 }).toMatch(/"state":"completed"/u);
      const events = readLog(eventsPath);
      expect(events).toMatch(/cad-replicad\/SKILL\.md/u);
      expect(events).toContain('kinematics-reference.md');
      expect(readFileSync(sourcePath, 'utf8')).toMatch(/export\s+(?:async\s+)?(?:function|const)\s+mechanism\b/u);

      await page.keyboard.press('Control+m');
      await expectVisible(page.getByTestId('motion-pane'), 60_000);
      await expect.poll(async () => page.locator('[data-testid^="motion-dof-"]').count(), { timeout: 60_000 }).toBe(1);
      const state = async () =>
        page.evaluate(() =>
          (
            globalThis as typeof globalThis & {
              __TAU_MOTION_TEST__?: {
                getState(unitId: string): { revision: number; coordinates: Record<string, number> } | undefined;
              };
            }
          ).__TAU_MOTION_TEST__?.getState('file:main.ts'),
        );
      const lidMatrix = async () =>
        page.evaluate(() =>
          (
            globalThis as typeof globalThis & {
              __TAU_MOTION_TEST__?: {
                getComponentWorldMatrix(unitId: string, componentId: string): number[] | undefined;
              };
            }
          ).__TAU_MOTION_TEST__?.getComponentWorldMatrix('file:main.ts', 'component:lid'),
        );
      await expect.poll(state, { timeout: 60_000 }).toBeDefined();
      const before = await state();
      const baseMatrix = await lidMatrix();
      expect(baseMatrix).toBeDefined();

      await page.getByRole('button', { name: /^Animation:/u }).click();
      const clips = page.getByRole('option');
      await expect.poll(async () => clips.count()).toBeGreaterThan(1);
      await clips.first().click();
      if ((await page.getByTestId('motion-play').count()) > 0) {
        await page.getByTestId('motion-play').click();
      }
      await expect
        .poll(
          async () => {
            const current = await state();
            return current?.revision ?? 0;
          },
          { timeout: 30_000 },
        )
        .toBeGreaterThan(before?.revision ?? 0);
      await expect
        .poll(
          async () => {
            const posed = await lidMatrix();
            return posed && baseMatrix
              ? Math.max(...posed.map((value, index) => Math.abs(value - baseMatrix[index]!)))
              : 0;
          },
          { timeout: 30_000 },
        )
        .toBeGreaterThan(1e-5);
      await session.capture('acp-kinematics-sol-playback');
    } catch (error) {
      await session.capture('acp-kinematics-sol-failure');
      throw error;
    }
  },
  900_000,
);

/**
 * The operator's actual flow, and the one turn the spec above cannot reach:
 * Codex is picked on the **home hero**, and the very first turn of the new
 * project is the seeded one.
 *
 * That turn is the app's only bodyless dispatch — `loadChatActor` consumes
 * `Chat.startupRequest` and dispatches it before the chat row's
 * `activeExecution` has hydrated into the React tree — so it is the only place
 * a selection can be honoured everywhere durable and still be discarded on the
 * wire. It ran as Tau-on-the-daemon at the cookie model until the consumed
 * row's execution was threaded onto the dispatch itself.
 */
test.skipIf(!codexAvailable)(
  'answers the seeded first turn through the Codex row picked on the home hero',
  async () => {
    const account = tauTestAccount('acp-seeded');
    seededEmail = account.email;
    const token = await seedTauTestUser(account);
    session = await launchDesktopApp({ token, packaged });
    if (packaged) {
      await authenticatePackagedDesktop(session, token);
    }
    const { page } = session;
    /* Only the project-name turn reaches the gateway on this leg; the CAD turn
     * is external and never does. The fixture is still what funds that name. */
    fixture = await installGatewayFixture(page);

    try {
      await expectVisible(page.locator('[aria-label="Ask Tau to build anything..."]'), 120_000);
      await expectSignedIn(page);

      await enableTestingTools(page);
      await selectKernel(page, 'OpenSCAD');
      await connectPickedFolder(session);

      /* Picked *before* the first submit: the home hero is session-backed, so the
       * choice lands in the Home composer record and the new project's chat row is
       * created carrying it. */
      const rows = await openAgentList(page);
      expect(rows).toContainEqual(expect.stringMatching(/^Codex/u));
      expect(await selectAgent(page, 'Codex', 'GPT-5.6-Luna')).toMatch(/^Agent and model: Codex, /u);

      await submitPrompt(page, externalPrompt);

      /* A home-hero submit routes to `/w/<workspace>/new-project` with no `chat`
       * param, and both the slug and the directory on disk are renamed when the
       * name generator answers — so the log path is re-derived from the live URL
       * on every poll rather than captured once. */
      await expect.poll(() => new URL(page.url()).searchParams.get('chat'), { timeout: 120_000 }).toBeTruthy();
      const chatId = activeChatId(page);
      const eventsPathNow = (): string => {
        const { pathname } = new URL(page.url());
        return join(session!.pickedDirectory, pathname.slice(pathname.lastIndexOf('/') + 1), '.tau/chats', chatId);
      };
      const durableLog = (): string => {
        const path = join(eventsPathNow(), 'events.jsonl');
        return existsSync(path) ? readFileSync(path, 'utf8') : '';
      };

      /* Settlement is read from the durable log the daemon wrote, not from the
       * transcript: a partially rendered reply must not pass for a finished turn.
       * The seeded turn ran on Codex, not on a Tau host wearing the chip's label. */
      await expect.poll(durableLog, { timeout: 300_000 }).toMatch(/"state":"completed"/u);
      const events = durableLog();
      expect(events).toMatch(/"kind":"external-agent"/u);
      expect(events).toMatch(/"agentId":"codex"/u);
      await expectVisible(page.getByText(/^\s*pong[\s.!]*$/iu).first(), 60_000);

      console.info(`[desktop-e2e] acp seeded chat=${chatId} log=${eventsPathNow()}`);
    } catch (error) {
      await session.capture('acp-seeded-failure');
      throw error;
    }
  },
);

/** The candidate turn's instruction: one deterministic, cheap edit to the seeded model. */
const candidatePrompt =
  "Add the exact line `// candidate` as the very first line of main.scad. Change nothing else in the file and edit no other file. Then use Tau's evaluate_model, test_model, and screenshot tools against this checkout and briefly report their results.";

/** The one line the candidate turn is asked to prepend. */
const candidateMarker = '// candidate';

/** One chat's durable log as text, empty until the appender has created it. */
const readLog = (logPath: string): string => (existsSync(logPath) ? readFileSync(logPath, 'utf8') : '');

/**
 * One `turn.finalized` record as the durable log carries it (north star S9, W5).
 *
 * One schema on every host: the same object the browser worker emits on its
 * revision port is the record this Node host appends to the chat's own log.
 */
type FinalizedTurn = {
  readonly turnId: string;
  readonly runId: string;
  readonly revisionId?: string;
  readonly treeId?: string;
  readonly branch?: string;
  readonly changedPaths: readonly string[];
  readonly runIds: readonly string[];
};

/**
 * Every turn one chat's durable log has settled, in order.
 *
 * Parsed rather than pattern-matched because the *identity* is the evidence
 * this cell owes: the revision ids in order, and the branch each landed on.
 *
 * @param logPath - The chat's `events.jsonl`.
 * @returns The settled turns, oldest first.
 */
const finalizedRevisions = (logPath: string): readonly FinalizedTurn[] =>
  (existsSync(logPath) ? readFileSync(logPath, 'utf8') : '').split('\n').flatMap((line) => {
    if (line.trim().length === 0) {
      return [];
    }
    try {
      const event = JSON.parse(line) as { readonly type?: string };
      // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- the discriminant is checked.
      return event.type === 'turn.finalized' ? [event as unknown as FinalizedTurn] : [];
    } catch {
      /* An appender flushing its last line mid-read is the next poll's problem. */
      return [];
    }
  });

/** The Branches porcelain's own section, and one branch's row inside it. */
const branchesSection = (page: Page): Locator => page.getByRole('list', { name: 'Branches' });
/* Matched on the row's *name*, not on its text: every row also carries a diff
 * line naming the branch it is compared against ("1 file differs from main"),
 * so `hasText` alone matched both rows. */
const branchRow = (page: Page, branchName: string): Locator =>
  branchesSection(page)
    .locator('li')
    .filter({ has: page.getByText(branchName, { exact: true }) });

const openRevisionHistory = async (page: Page): Promise<void> => {
  await parkPointer(page);
  await page
    .getByRole('button', { name: /Search/u })
    .first()
    .click();
  await page.getByPlaceholder('Search projects, chats, and actions…').fill('Open revision history');
  await page.getByText('Open revision history', { exact: true }).first().click();
};

/**
 * Put the chat in focus on a branch's checkout, from that branch's row: the
 * composer offers no branch (C3), so the Revisions pane is where a chat chooses.
 */
const useBranchInChat = async (page: Page, branchName: string): Promise<void> => {
  await branchRow(page, branchName)
    .getByRole('button', { name: `Actions for ${branchName}`, exact: true })
    .click();
  await page.getByRole('menuitem', { name: `Use ${branchName} in this chat`, exact: true }).click();
};

const expectCurrentBranch = async (page: Page, branchName: string): Promise<void> => {
  await expect
    .poll(async () => branchRow(page, branchName).getAttribute('aria-current'), { timeout: 60_000 })
    .toBe('true');
};

/**
 * G-REV-EXT live in candidate mode (J-E), and the populated look G-REV-PORCELAIN
 * owes — one project, one Tau turn in the live folder, one Codex turn in a
 * checkout of its own, and the four branch verbs over what they published.
 *
 * The two turns are on **two chats** on purpose: a direct turn records onto the
 * trunk the live tree tracks (`main`) and a candidate onto the named linked
 * checkout (`isolated-run`), so two chats is the smallest shape in which
 * switch, merge and discard exist at all.
 *
 * Isolation is sampled rather than inferred: the live `main.scad` stays
 * byte-identical to the seed while the candidate runs and after it settles;
 * only an explicit Switch or Merge moves those bytes into the project folder.
 */
test.skipIf(!codexAvailable)(
  'switches Tau to a Codex candidate and back while driving branch revision verbs',
  async () => {
    const account = tauTestAccount('acp-rev');
    seededEmail = account.email;
    const token = await seedTauTestUser(account);
    session = await launchDesktopApp({ token, packaged });
    if (packaged) {
      await authenticatePackagedDesktop(session, token);
    }
    const { page } = session;
    /* The shell opens filling the display work area
     * (`apps/desktop/src/main/main.ts`); on a 1440 px wide area the project
     * route's composer is narrow enough that its right-hand
     * action group sits *over* the left group's last controls — the revision
     * selector included, which is the one control this spec has to click.
     * Maximizing does not clear it (the chat pane still opens at its Allotment
     * minimum); the sash drag below is what makes the control hittable
     * (lane 9-je-live finding 1). Maximized is still the operator's real state. */
    await session.application.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.maximize();
    });
    fixture = await installGatewayFixture(page);

    try {
      await expectVisible(page.locator('[aria-label="Ask Tau to build anything..."]'), 120_000);
      await expectSignedIn(page);

      await enableTestingTools(page);
      await selectKernel(page, 'OpenSCAD');
      await connectPickedFolder(session);
      await selectChatModel(page, gatewayFixtureModelName);

      /* 1–2. The Tau turn, in the default `direct` mode: it creates the project,
       * its first chat, and the first revision every later step names. */
      const slug = await submitPrompt(page, seedPrompt);
      await waitForProjectOnDisk(session.pickedDirectory, slug, { extension: '.scad', page });
      const directChatId = activeChatId(page);
      /* Re-derived on every read: the slug and the directory are both renamed
       * when the project-name generator answers. */
      const projectRoot = (): string => {
        const { pathname } = new URL(page.url());
        return join(session!.pickedDirectory, pathname.slice(pathname.lastIndexOf('/') + 1));
      };
      const logOf = (chatId: string): string => join(projectRoot(), '.tau/chats', chatId, 'events.jsonl');
      const liveSource = (): string => {
        const path = join(projectRoot(), 'main.scad');
        return existsSync(path) ? readFileSync(path, 'utf8') : '(main.scad is missing)';
      };

      await expect.poll(() => finalizedRevisions(logOf(directChatId)).length, { timeout: 300_000 }).toBeGreaterThan(0);
      const directRevision = finalizedRevisions(logOf(directChatId))[0]!;
      /* The durable settlement is written before the worker's projection has
       * necessarily published the new head. A branch created in that window is
       * correctly refused as unborn because no base revision is visible yet.
       * Synchronize on the user-visible head instead of racing that projection. */
      await expectVisible(
        page.getByRole('button', { name: /^Open History\. You are on main\. (?!Nothing saved yet|Setting up)/u }),
        60_000,
      );
      const seededSource = liveSource();
      expect(seededSource).toContain('difference()');
      /* A direct turn records onto the trunk the live tree tracks, and creates
       * it on a project's first turn (operator decisions 2026-09-09, Q11). */
      expect(directRevision.branch).toBe('main');

      /* 3. A second chat gets a named branch and linked checkout. Created before
       * anything is spent: a failure here costs no quota. */
      await parkPointer(page);
      // Sidebar row actions render only while the row is hovered or focused.
      await page.locator('[data-slot="project-trigger"]').first().hover();
      await page
        .getByRole('button', { name: /^New chat in /u })
        .first()
        .click();
      await expect.poll(() => new URL(page.url()).searchParams.get('chat'), { timeout: 60_000 }).not.toBe(directChatId);
      const candidateChatId = activeChatId(page);
      const candidateBranch = 'isolated-run';

      /* The Codex tab, then the branch: placement is the Revisions pane's, so it
       * is the same verb a Tau turn uses. */
      const rows = await openAgentList(page);
      expect(rows).toContainEqual(expect.stringMatching(/^Codex/u));
      expect(await selectAgent(page, 'Codex', 'GPT-5.6-Luna')).toMatch(/^Agent and model: Codex, /u);
      /* The composer offers no branch (C3): the Revisions pane makes it by name,
         and its row places this chat there. The candidate revision's branch,
         below, is what proves the placement held. */
      await openRevisionHistory(page);
      await page.getByRole('button', { name: 'New branch', exact: true }).first().click();
      await page.getByLabel('Branch name').fill(candidateBranch);
      await page.getByRole('button', { name: 'Create branch', exact: true }).click();
      await expectVisible(branchRow(page, candidateBranch), 60_000);
      await useBranchInChat(page, candidateBranch);

      /* 4. The isolation claim, sampled rather than inferred. */
      const samples: Array<{ readonly live: string; readonly settled: boolean }> = [];
      const sampler = setInterval(() => {
        const live = liveSource();
        samples.push({ live, settled: readLog(logOf(candidateChatId)).includes('"state":"completed"') });
      }, 200);
      const gatewayCallsBefore = fixture.gatewayRequests.length;
      try {
        await sendPrompt(page, candidatePrompt);
        await expect.poll(() => readLog(logOf(candidateChatId)), { timeout: 300_000 }).toMatch(/"state":"completed"/u);
      } finally {
        clearInterval(sampler);
      }
      const leaked = samples.filter((sample) => !sample.settled && sample.live !== seededSource);
      expect(samples.length, 'the candidate turn was never sampled').toBeGreaterThan(0);
      expect(
        leaked.length,
        `the live main.scad changed in ${String(leaked.length)} of ${String(samples.length)} mid-turn samples`,
      ).toBe(0);

      /* The turn really was external, really was a candidate, and really landed
       * on the candidate lane's own branch. */
      const candidateEvents = readLog(logOf(candidateChatId));
      /* The three facts on one envelope, not three matches anywhere in the log
       * (9-review N3). */
      const envelope = candidateEvents
        .split('\n')
        .filter((line) => line.includes('"message.envelope-replaced"'))
        .map((line) => JSON.parse(line) as { replacement?: { metadata?: { tauInternal?: Record<string, unknown> } } })
        .map((event) => event.replacement?.metadata?.tauInternal)
        .find((marker) => marker !== undefined);
      expect(envelope).toMatchObject({ kind: 'external-agent', agentId: 'codex', mode: 'candidate' });
      for (const toolName of ['evaluate_model', 'test_model', 'screenshot']) {
        expect(candidateEvents).toMatch(new RegExp(`"role":"tool-output"[^\\n]*"toolName":"${toolName}"`, 'u'));
      }
      expect(candidateEvents).not.toMatch(/Main refused the desktop runtime-port request/u);
      expect(fixture.gatewayRequests.length, 'an external turn must not reach the Tau gateway').toBe(
        gatewayCallsBefore,
      );
      await expect
        .poll(() => finalizedRevisions(logOf(candidateChatId)).length, { timeout: 120_000 })
        .toBeGreaterThan(0);
      const candidateRevision = finalizedRevisions(logOf(candidateChatId)).at(-1)!;
      expect(candidateRevision.branch).toBe(candidateBranch);
      expect(candidateRevision.changedPaths).toContain('main.scad');
      const candidateRevisionId = candidateRevision.revisionId;
      if (candidateRevisionId === undefined) {
        throw new Error('Candidate turn finalized without a revision ID.');
      }
      const checkoutMetadata = readdirSync(join(projectRoot(), '.git/worktrees'))[0]!;
      const candidateRoot = dirname(
        readFileSync(join(projectRoot(), '.git/worktrees', checkoutMetadata, 'gitdir'), 'utf8').trim(),
      );
      const candidateSource = readFileSync(join(candidateRoot, 'main.scad'), 'utf8');
      expect(candidateSource, 'the candidate turn wrote nothing to distinguish it from the seed').not.toBe(
        seededSource,
      );

      /* 5. The porcelain. */
      await parkPointer(page);
      await openRevisionHistory(page);
      await expectVisible(branchesSection(page), 60_000);
      // oxlint-disable-next-line unicorn/prefer-dom-node-text-content -- `innerText` keeps the line breaks this evidence is read by.
      const listedText = await branchesSection(page).innerText();
      const listed = listedText.trim();
      expect(listed).toContain(candidateBranch);
      expect(listed).toContain(directRevision.branch ?? 'main');
      await session.capture('rev-branches-list');

      /* 6. Re-root between the live and linked checkouts without copying either
       * tree over the other. */
      // Selecting a chat checkout does not move the independently browsed workbench.
      await expectCurrentBranch(page, 'main');
      /* The chat's marker is one line whose View opens the entry in History (C5): no menu in the chat. */
      await expectVisible(page.getByRole('button', { name: 'View', exact: true }).last(), 60_000);
      expect(liveSource()).toBe(seededSource);

      await branchRow(page, candidateBranch)
        .getByRole('button', { name: `Switch to ${candidateBranch}`, exact: true })
        .click();
      await expectCurrentBranch(page, candidateBranch);
      expect(liveSource()).toBe(seededSource);
      expect(candidateSource).toContain(candidateMarker);
      await session.capture('rev-branches-after-switch');

      /* Back onto the trunk, the same verb in the other direction. */
      await branchRow(page, 'main').getByRole('button', { name: 'Switch to main', exact: true }).click();
      await expect.poll(liveSource, { timeout: 120_000 }).toBe(seededSource);
      await expectCurrentBranch(page, 'main');

      /* Merge the candidate into the trunk from their shared base. */
      const revisionStatusButton = page.getByRole('button', { name: /^Open History\./u }).first();
      const beforeMerge = await revisionStatusButton.getAttribute('aria-label');
      await branchRow(page, candidateBranch)
        .getByRole('button', { name: `Actions for ${candidateBranch}`, exact: true })
        .click();
      await page.getByRole('menuitem', { name: `Merge ${candidateBranch} into main`, exact: true }).click();
      await expectVisible(page.getByText(`Merged ${candidateBranch}`, { exact: true }), 120_000);
      await expect
        .poll(async () => revisionStatusButton.getAttribute('aria-label'), { timeout: 120_000 })
        .not.toBe(beforeMerge);
      const mergeResult = `Merged ${candidateBranch} into main`;
      /* And the live tree follows the head reference: the merge lands in the
       * project folder without a second checkout. */
      await expect.poll(liveSource, { timeout: 120_000 }).toContain(candidateMarker);
      await session.capture('rev-branches-after-merge');

      /* Discard the candidate's checkout and ref. The revisions it reached
       * stay in the store; only the independent branch and worktree go. */
      await branchRow(page, candidateBranch)
        .getByRole('button', { name: `Actions for ${candidateBranch}`, exact: true })
        .click();
      await page.getByRole('menuitem', { name: `Discard branch changes from ${candidateBranch}`, exact: true }).click();
      await expectCount(branchRow(page, candidateBranch), 0, 60_000);
      await session.capture('rev-branches-after-discard');

      /* Discard does not silently transfer a chat's write authority to main:
       * main's row still offers to take the chat, and the person moves it. */
      await useBranchInChat(page, 'main');

      /* Switch the same chat back to Tau after the ACP turn. The provider
       * fixture proves the next turn used Tau's gateway, while the durable
       * settlement proves the chat and revision loop continued normally. */
      const completedBeforeNativeReturn = (candidateEvents.match(/"state":"completed"/gu) ?? []).length;
      const finalizedBeforeNativeReturn = finalizedRevisions(logOf(candidateChatId)).length;
      const gatewayCallsBeforeNativeReturn = fixture.gatewayRequests.length;
      await selectChatModel(page, gatewayFixtureModelName);
      /* Tau's trigger names the model alone; an external agent's leads with the agent. */
      await expectVisible(
        page.getByRole('button', { name: `Agent and model: ${gatewayFixtureModelName}`, exact: false }),
        30_000,
      );
      await expectCount(page.getByRole('button', { name: /^Agent and model: Codex/u }), 0);
      await sendPrompt(page, 'Continue this chat with Tau.');
      await expect
        .poll(() => (readLog(logOf(candidateChatId)).match(/"state":"completed"/gu) ?? []).length, {
          timeout: 180_000,
        })
        .toBe(completedBeforeNativeReturn + 1);
      expect(fixture.gatewayRequests.length).toBeGreaterThan(gatewayCallsBeforeNativeReturn);
      await expectVisible(page.getByText(gatewayFixtureFinalText, { exact: true }).last(), 60_000);
      await expect
        .poll(() => finalizedRevisions(logOf(candidateChatId)).length, { timeout: 120_000 })
        .toBe(finalizedBeforeNativeReturn + 1);
      expect(finalizedRevisions(logOf(candidateChatId)).at(-1)?.branch).toBe('main');

      /* Restore to the direct turn's entry through the History pane (the candidate
       * chat holds no card for it): the second-oldest row opens, its *Restore …*
       * restores it, and the live folder is the seed again. */
      await openRevisionHistory(page);
      const entryRows = historyRows(page);
      await restoreFromHistory(page, entryRows.nth((await entryRows.count()) - 2), currentRestoreRow(page));
      await expect.poll(liveSource, { timeout: 120_000 }).toBe(seededSource);
      await session.capture('rev-branches-after-restore');

      console.info(
        `[desktop-e2e] j-e ${JSON.stringify({
          project: projectRoot(),
          directChatId,
          candidateChatId,
          revisionsInOrder: [directRevision, candidateRevision].map((revision) => ({
            turnId: revision.turnId,
            revisionId: revision.revisionId,
            treeId: revision.treeId,
            branch: revision.branch,
            changedPaths: revision.changedPaths,
            runIds: revision.runIds,
          })),
          candidateBranch,
          mergeResult,
          midTurnSamples: samples.length,
          midTurnLeaks: leaked.length,
          branchesListed: listed,
        })}`,
      );
    } catch (error) {
      await session.capture('acp-revision-failure');
      throw error;
    }
  },
  900_000,
);

/**
 * W15: an image and a PDF reach the external agent as content blocks (D23).
 *
 * An ACP turn never touches the gateway, so the only place the bytes can be
 * observed from here is the agent's own answer: the two numbers live *only*
 * inside `bracket-spec.pdf`, and the dark bore lives *only* inside the photo.
 * The durable rows are checked beside it — a chat that inlined base64 instead of
 * writing `file-ref` rows would still answer, and would still be wrong.
 */
test.skipIf(!codexAvailable)(
  'hands an image and a PDF to the external agent as content blocks',
  async () => {
    const account = tauTestAccount('acp-attachments');
    seededEmail = account.email;
    const token = await seedTauTestUser(account);
    session = await launchDesktopApp({ token, packaged });
    if (packaged) {
      await authenticatePackagedDesktop(session, token);
    }
    const { page } = session;
    fixture = await installGatewayFixture(page);
    const fixturesRoot = join(import.meta.dirname, '../fixtures');
    const attachmentPrompt =
      'Two files are attached: a specification and a photo. ' +
      'Do not create or edit any file. Reply with exactly one line: ' +
      'HOLE=<hole diameter in mm from the specification> PLATE=<plate thickness in mm from the specification> ' +
      'DARK=<yes if the photo shows a dark circular bore, otherwise no>';

    try {
      await expectVisible(page.locator('[aria-label="Ask Tau to build anything..."]'), 120_000);
      await expectSignedIn(page);
      await enableTestingTools(page);
      await selectKernel(page, 'OpenSCAD');
      await connectPickedFolder(session);

      /* The model row is picked first: the model picker exists only while the
       * execution is Tau, and its catalog row is what gates the composer's
       * attachment picker (D20). */
      await selectChatModel(page, gatewayFixtureModelName);
      const slug = await submitPrompt(page, seedPrompt);
      await waitForProjectOnDisk(session.pickedDirectory, slug, { extension: '.scad', page });

      const rows = await openAgentList(page);
      expect(rows).toContainEqual(expect.stringMatching(/^Codex/u));
      await selectAgent(page, 'Codex', 'GPT-5.6-Luna');

      await page
        .locator('input[type="file"][accept*="application/pdf"]')
        .first()
        .setInputFiles([join(fixturesRoot, 'bracket-photo.jpg'), join(fixturesRoot, 'bracket-spec.pdf')]);
      await expectVisible(page.getByText(/^PDF · /u).first(), 60_000);
      await expectVisible(page.getByRole('button', { name: 'Open uploaded image 1' }), 60_000);

      const chatId = activeChatId(page);
      const logPath = join(session.pickedDirectory, slug, '.tau/chats', chatId, 'events.jsonl');
      await sendPrompt(page, attachmentPrompt);

      /* The prompt itself carries `HOLE=`, and so does the assistant-role ACP session row, whose
       * title Codex sets to the first prompt. Only an assistant text row is the answer. */
      const assistantAnswer = (log: string): string | undefined =>
        log
          .split('\n')
          .findLast(
            (line) => line.includes('"role":"assistant"') && line.includes('HOLE=') && !line.includes('"acp-session"'),
          );
      await expect
        .poll(() => (existsSync(logPath) ? assistantAnswer(readFileSync(logPath, 'utf8')) : undefined), {
          timeout: 600_000,
        })
        .toBeDefined();
      const events = readFileSync(logPath, 'utf8');
      /* Durable rows stay by reference on every path, external included (D14). */
      expect(events).toContain('"file-ref"');
      expect(events).not.toContain('"data":"/9j/');
      const answer = assistantAnswer(events) ?? '';
      expect(answer, 'the agent did not read the specification PDF').toMatch(/HOLE\s*=\s*(?:\\?")?7\.3/u);
      expect(answer, 'the agent did not read the specification PDF').toMatch(/PLATE\s*=\s*(?:\\?")?4\.5/u);
      expect(answer, 'the agent did not receive the image').toMatch(/DARK\s*=\s*(?:\\?")?yes/iu);
      console.info(`[desktop-e2e] acp attachment answer: ${answer.slice(0, 200)}`);
    } catch (error) {
      await session.capture('acp-attachments-failure');
      throw error;
    }
  },
  900_000,
);

/**
 * G8 (chat file delivery blueprint): an external agent sees `send_files` only through its description, and may never
 * call it. Its export is then a row of the turn's activity group like any other (R5), with no control beside it, and
 * the opened row's one quiet Download saves the file the export wrote (R6), so the person still gets it.
 */
test.skipIf(!codexAvailable)(
  'folds an external agent’s export it never handed over, and its opened row downloads the file',
  async () => {
    const account = tauTestAccount('acp-export-fold');
    seededEmail = account.email;
    const token = await seedTauTestUser(account);
    session = await launchDesktopApp({ token, packaged });
    if (packaged) {
      await authenticatePackagedDesktop(session, token);
    }
    const { page } = session;
    fixture = await installGatewayFixture(page);
    const exportPrompt =
      'Export main.scad as STL with the Tau export_model tool, then reply with the single word done. ' +
      'Do not edit any file, and do not send the file to me.';

    try {
      await expectVisible(page.locator('[aria-label="Ask Tau to build anything..."]'), 120_000);
      await expectSignedIn(page);
      await enableTestingTools(page);
      await selectKernel(page, 'OpenSCAD');
      await connectPickedFolder(session);
      await selectChatModel(page, gatewayFixtureModelName);
      const slug = await submitPrompt(page, seedPrompt);
      await waitForProjectOnDisk(session.pickedDirectory, slug, { extension: '.scad', page });

      expect(await selectAgent(page, 'Codex', 'GPT-5.6-Luna')).toMatch(/^Agent and model: Codex, /u);
      const projectRoot = join(session.pickedDirectory, slug);
      const eventsPath = join(projectRoot, '.tau/chats', activeChatId(page), 'events.jsonl');
      const completedRun = (): string | undefined => {
        try {
          return latestCompletedRun(readLog(eventsPath));
        } catch {
          return undefined;
        }
      };
      await expect.poll(completedRun, { timeout: 300_000 }).toBeTruthy();
      const priorRun = completedRun();
      await sendPrompt(page, exportPrompt);
      await expect.poll(() => completedRun() ?? priorRun, { timeout: 600_000 }).not.toBe(priorRun);

      /* The run was external, exported once and handed nothing over. */
      const events = readLog(eventsPath);
      const runId = latestCompletedRun(events);
      expect(events).toMatch(/"agentId":"codex"/u);
      const exported = exportModelOutputSchema.parse(
        toolResult(events, { runId, toolName: 'export_model', targetFile: 'main.scad' }),
      );
      const [file] = exported.files;
      expect(file?.name).toBe('main.stl');
      const inputs = durableMessages(events).filter(
        (message) => message.runId === runId && message.role === 'tool-input',
      );
      expect(inputs.some((message) => message.toolName === 'send_files')).toBe(false);

      /* The export folds: no card, and no control anywhere until its row is opened. */
      const answer = page.getByRole('article').last();
      await expectCount(answer.locator('[data-slot="delivery-card"]'), 0);
      const download = answer.getByRole('button', { name: 'Download main.stl', exact: true });
      await expectCount(download, 0);
      const fold = answer.getByRole('button', { name: /^Worked for/u });
      if ((await fold.count()) > 0 && (await fold.first().getAttribute('aria-expanded')) === 'false') {
        await fold.first().click();
      }
      const group = answer.getByRole('button', { name: /(?:^|, )(?:E|e)xported models/u }).first();
      await expectVisible(group, 60_000);
      if ((await group.getAttribute('aria-expanded')) === 'false') {
        await group.click();
      }
      await answer.getByRole('button', { name: /^Exported main\.stl/u }).click();

      /* Opened, the row's one Download saves the bytes the export wrote. */
      await expectCount(download, 1);
      const [saved] = await Promise.all([page.waitForEvent('download'), download.click()]);
      expect(saved.suggestedFilename()).toBe('main.stl');
      const savedPath = await saved.path();
      expect(readFileSync(savedPath)).toEqual(readFileSync(join(projectRoot, file!.artifactPath)));
      await session.capture('acp-export-fold');
    } catch (error) {
      await session.capture('acp-export-fold-failure');
      throw error;
    }
  },
  900_000,
);
