import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';
import { queueTarget, shadowTarget } from '#ci-shadow-rows.js';

/*
 * The shadow lane (CI decomposition DC-25, operator ruling Q1 option C, global review rulings 5 and 8; CI flake
 * quarantine blueprint FQ-13; CI flake strategy reset WP6). A suite a project lists in its `test:e2e:shadow` `dependsOn`
 * runs as its own row in `main-e2e.yml` (ring 1), after every push to `main`, set up as an `e2e-queue` row is, and
 * gates nothing: the flake ledger counts its outcome rows against the 100-run bar, and
 * `shadow-row-promotion.yml` proposes its move to `test:e2e:queue`. The ring 1 plan's rows and failures are pinned in
 * `main-end-to-end-workflow.test.ts`; the registry and the count in `ci-shadow-rows.test.ts`.
 */

const root = resolve(import.meta.dirname, '../..');
const read = (path: string): string => readFileSync(resolve(root, path), 'utf8');

type Step = {
  readonly id?: string;
  readonly if?: string;
  readonly name?: string;
  readonly run?: string;
  readonly uses?: string;
  readonly env?: Record<string, string>;
  readonly with?: Record<string, string>;
  readonly 'continue-on-error'?: boolean;
  readonly 'timeout-minutes'?: number;
};
type Job = {
  readonly if?: string;
  readonly name?: string;
  readonly needs?: string | readonly string[];
  readonly outputs?: Record<string, string>;
  readonly steps?: readonly Step[];
  readonly strategy?: { readonly 'fail-fast'?: boolean | string; readonly matrix?: Record<string, unknown> };
  readonly 'continue-on-error'?: boolean;
  readonly 'timeout-minutes'?: number;
};
type Workflow = { readonly jobs: Record<string, Job> };
type Command = string | { readonly command: string; readonly forwardAllArgs?: boolean };
type Target = {
  readonly executor?: string;
  readonly dependsOn?: readonly unknown[];
  readonly metadata?: {
    readonly browsers?: readonly string[];
    readonly shards?: number;
    readonly jobPerDependency?: boolean;
  };
  readonly options?: {
    readonly command?: string;
    readonly commands?: readonly Command[];
    readonly env?: Record<string, string>;
  };
};

const ci = load(read('.github/workflows/ci.yml')) as Workflow;
/** A GitHub Actions `${{ … }}` expression, built so the source holds no template-like string literal. */
const expression = (body: string): string => ['$', '{{ ', body, ' }}'].join('');
const ringOne = load(read('.github/workflows/main-e2e.yml')) as Workflow & {
  readonly on: Record<string, unknown>;
  readonly concurrency?: { readonly group?: string; readonly 'cancel-in-progress'?: boolean };
};
const lane = ringOne.jobs['e2e-shadow'];
const queueLane = ci.jobs['e2e-queue'];
const step = (job: Job | undefined, name: string): Step | undefined => job?.steps?.find((entry) => entry.name === name);

describe('main-e2e.yml shadow rows (ring 1, CI flake strategy reset WP6)', () => {
  it('should run after every push to main and on dispatch, one run in flight, never cancelled', () => {
    expect(Object.keys(ringOne.on).toSorted()).toEqual(['push', 'workflow_dispatch']);
    expect(ringOne.on['push']).toEqual({ branches: ['main'] });
    expect(ringOne.concurrency).toEqual({ group: 'main-e2e', 'cancel-in-progress': false });
  });

  it('should plan one row per shadow suite, under the name the ledger times (ruling 4)', () => {
    expect(ringOne.jobs['plan']?.outputs).toMatchObject({
      'e2e-shadow': expression('steps.plan.outputs.e2e-shadow'),
      'e2e-shadow-suites': expression('steps.plan.outputs.e2e-shadow-suites'),
    });
    expect(lane?.needs).toEqual(['plan']);
    expect(lane?.if).toBe(expression("needs.plan.outputs.e2e-shadow == 'true'"));
    expect(lane?.strategy?.matrix?.['suite']).toBe(expression('fromJSON(needs.plan.outputs.e2e-shadow-suites)'));
    expect(lane?.name).toBe(`Shadow end-to-end (${expression('matrix.suite.label')})`);
    expect(read('scripts/src/ci-shadow-rows.ts')).toContain(String.raw`/^Shadow end-to-end \((\S+) (\S+)\)$/u`);
  });

  it('should leave the merge queue: no shadow job, plan output or selector in ci.yml (WP6)', () => {
    expect(Object.keys(ci.jobs).filter((name) => name.includes('shadow'))).toEqual([]);
    expect(Object.keys(ci.jobs['plan']?.outputs ?? {}).filter((name) => name.includes('shadow'))).toEqual([]);
    const planStep = ci.jobs['plan']?.steps?.find((entry) => entry.id === 'plan');
    expect(planStep?.env?.['LANE_SELECTORS']).not.toContain(shadowTarget);
    expect(planStep?.run).not.toContain('e2e_shadow');
    for (const job of Object.values(ci.jobs)) {
      expect(job.name ?? '').not.toMatch(/^Shadow end-to-end/u);
    }
  });

  it('should fail its row and the run on a red suite, and cancel no sibling', () => {
    expect(lane?.strategy?.['fail-fast']).toBe(false);
    expect(lane?.['continue-on-error']).toBeUndefined();
    expect(step(lane, 'Run the end-to-end suite')?.['continue-on-error']).toBeUndefined();
    expect(step(lane, 'Validate captured chat logs')?.['continue-on-error']).toBeUndefined();
    // Every lane's result reaches the report, which annotates a red one.
    expect(ringOne.jobs['report']?.needs).toEqual(['plan', 'e2e-shadow', 'e2e-main', 'shell', 'windows-unit']);
    expect(ringOne.jobs['report']?.if).toBe(expression('always()'));
  });

  it('should run a row as an e2e-queue row runs its suite, so a promoted suite runs as it ran here', () => {
    const suite = step(lane, 'Run the end-to-end suite');
    const queued = step(queueLane, 'Run the end-to-end suite');
    expect(suite?.run).toBe(queued?.run);
    expect(suite?.env).toEqual(queued?.env);
    expect(suite?.['timeout-minutes']).toBe(queued?.['timeout-minutes']);
    expect(lane?.['timeout-minutes']).toBe(queueLane?.['timeout-minutes']);
    for (const name of [
      'Install Pandoc for reference conversion',
      'Install a software Vulkan driver for native rendering',
      'Select the software Vulkan driver',
      'Prepare API env file',
      'Setup Linux sandbox prerequisites',
      'Check workspace root hygiene',
    ]) {
      expect({ ...step(lane, name), if: undefined }, name).toEqual({ ...step(queueLane, name), if: undefined });
    }
    // Ruling 5: only the suite's own browsers.
    expect(step(lane, 'Install browsers for Vitest Browser (system dependencies)')?.with).toEqual({
      'playwright-browsers': expression('matrix.suite.browsers'),
    });
    expect(Object.entries(step(lane, 'Install browsers for Vitest Browser')?.env ?? {})).toEqual([
      ['BROWSERS', expression('matrix.suite.browsers')],
    ]);
  });

  it('should upload its outcome rows as an e2e-queue row does, under the non-gating shadow prefix', () => {
    const upload = step(lane, 'Upload test outcomes');
    const queued = step(queueLane, 'Upload test outcomes');
    expect(upload?.if).toBe('always()');
    expect(upload?.uses).toBe(queued?.uses);
    expect(upload?.with).toEqual({
      ...queued?.with,
      name: `shadow-test-outcomes-${expression('matrix.suite.slug')}`,
    });
    // The flake ledger reads the shadow rows' prefix beside `test-outcomes-*`, and ingests this workflow's runs.
    const ingest = read('scripts/src/ci-flake-ledger-ingest-cli.ts');
    expect(ingest).toContain("export const artifactPrefix = 'test-outcomes-';");
    expect(ingest).toContain('export const shadowArtifactPrefix = `shadow-');
    expect(ingest).toContain("export const ringOneWorkflow = 'main-e2e.yml';");
    const ledger = read('.github/workflows/flake-ledger.yml');
    expect(ledger).toContain('workflows: [CI, Release desktop to staging, E2E nightly, Main end-to-end]');
    expect(ledger).toContain("github.event.workflow_run.path == '.github/workflows/main-e2e.yml'");
  });
});

describe('ui-e2e journey families (DC-25, global review ruling 5)', () => {
  const project = JSON.parse(read('apps/ui-e2e/project.json')) as { readonly targets: Record<string, Target> };
  const { targets } = project;
  const shadow = (targets[shadowTarget]?.dependsOn ?? []) as readonly string[];
  const queued = (targets[queueTarget]?.dependsOn ?? []) as readonly string[];
  // Ring 2 (CI flake strategy reset, WP5): the red and slow rows left the shadow lane for the nightly's list.
  const nightlyRows = (targets['test:e2e:nightly']?.dependsOn ?? []) as readonly string[];
  /** Ring 1's wide set (CI flake strategy reset WP7): suites that left the gate for `main-e2e.yml`. */
  const ringOne = (targets['test:e2e:main']?.dependsOn ?? []) as readonly string[];
  const families = Object.keys(targets).filter((name) => name.startsWith('test:e2e:journey-'));
  const config = read('apps/ui-e2e/vitest.config.ts');
  /** The `include` list of the Vitest browser instance `name` in vitest.config.ts. */
  const instanceFiles = (name: string): readonly string[] => {
    const block = new RegExp(`name: '${name}',\\s*include: \\[([^\\]]*)\\]`, 'u').exec(config)?.[1] ?? '';
    return [...block.matchAll(/'([^']+)'/gu)].map(([, file]) => file ?? '');
  };
  /** A `const <name> = [...]` list of spec files in vitest.config.ts. */
  const listed = (name: string): readonly string[] => {
    const block = new RegExp(`const ${name} = \\[([^\\]]*)\\]`, 'u').exec(config)?.[1] ?? '';
    return [...block.matchAll(/'([^']+)'/gu)].map(([, file]) => file ?? '');
  };
  const specsOf = (name: string): readonly string[] =>
    (targets[name]?.options?.commands ?? [])
      .map((command) => (typeof command === 'string' ? command : command.command))
      .filter((command) => command.startsWith('vitest run '))
      .flatMap((command) => command.split(/\s+/u).filter((word) => /^src\/.+\.spec\.ts$/u.test(word)));

  it('should register every journey family and the service worker suite as a row: shadow, gating, ring 1 or nightly', () => {
    expect(families.length).toBeGreaterThanOrEqual(15);
    // DC-27 adds the browser-host rows after the families (pinned below); #2969 re-admitted chat-isolated-workspace, and
    // #2890 browser-agent-host as three rows.
    const rows = [
      'test:e2e:service-worker',
      ...families,
      'test:e2e:browser-host-chat',
      'test:e2e:browser-host-isolated-workspace',
      'test:e2e:browser-agent-host-1',
      'test:e2e:browser-agent-host-2',
      'test:e2e:browser-agent-host-3',
    ];
    // Ruling 7: one row each, in one list. A promotion (testing policy § 16.6) moves a row from the shadow list to the
    // queue list, so the lists are read from project.json, never pinned here.
    // Each list names a suite once, or the plan would run it as two rows.
    expect(new Set(shadow).size).toBe(shadow.length);
    expect(new Set(queued).size).toBe(queued.length);
    expect(new Set(ringOne).size).toBe(ringOne.length);
    for (const row of rows) {
      expect(
        Number(shadow.includes(row)) +
          Number(queued.includes(row)) +
          Number(ringOne.includes(row)) +
          Number(nightlyRows.includes(row)),
        row,
      ).toBe(1);
    }
    // The shadow list holds these rows and no other, in this order: a promotion removes rows and moves none.
    expect(shadow).toEqual(
      rows.filter((row) => !queued.includes(row) && !ringOne.includes(row) && !nightlyRows.includes(row)),
    );
    expect(targets[shadowTarget]?.executor).toBe('nx:noop');
    expect(targets[queueTarget]?.executor).toBe('nx:noop');
  });

  it('should list each family file once, with no file another tier owns', () => {
    const excluded = new Set([
      ...listed('timingBudgetSpecs'),
      ...listed('hostSpecs'),
      ...listed('liveProviderSpecs'),
      'src/picogk-browser.spec.ts',
      'src/global-setup-preflight.spec.ts',
    ]);
    expect(excluded.size).toBeGreaterThan(15);
    const specs = families.flatMap((family) => specsOf(family).map((spec) => `${family}: ${spec}`));
    for (const entry of specs) {
      const spec = entry.split(': ')[1] ?? '';
      expect(existsSync(resolve(root, 'apps/ui-e2e', spec)), entry).toBe(true);
      expect(excluded.has(spec), entry).toBe(false);
    }
    const files = specs.map((entry) => entry.split(': ')[1]);
    expect(files.length).toBe(new Set(files).size);
  });

  it('should run each family as test:e2e runs its files, one row per family', () => {
    const suite = targets['test:e2e'];
    for (const family of families) {
      const target = targets[family];
      const specs = specsOf(family);
      expect(specs.length, family).toBeGreaterThan(0);
      // The suite's own env fixture and its first command, ui:build under it; no shards, so one row is the suite.
      expect(target?.options?.env, family).toEqual(suite?.options?.env);
      expect(target?.options?.commands?.[0], family).toEqual(suite?.options?.commands?.[0]);
      expect(target?.options?.commands, family).toHaveLength(2);
      expect(target?.metadata?.shards, family).toBeUndefined();
      // The one spec that starts `tau serve` needs the serve build, as test:e2e does.
      expect(target?.dependsOn ?? [], family).toEqual(
        specs.includes('src/external-agent.spec.ts') ? suite?.dependsOn : [],
      );
    }
  });

  it('should run each half of the multi-turn admission vertical as its own family', () => {
    // The whole of chat-multi-turn.spec.ts took 7.5–9.6 min, over the 6.5-min family bound, so it was split in two;
    // both halves in one family would put that row back over the bound.
    const halves = families.flatMap((family) => specsOf(family)).filter((spec) => spec.includes('/chat-multi-turn'));
    expect(halves.toSorted()).toEqual(['src/chat-multi-turn-resume.spec.ts', 'src/chat-multi-turn.spec.ts']);
    for (const half of halves) {
      const owners = families.filter((family) => specsOf(family).includes(half));
      expect(owners, half).toHaveLength(1);
      expect(specsOf(owners[0] ?? ''), half).toEqual([half]);
    }
  });

  it("should install the browsers each family's Vitest instances launch, and no other", () => {
    const firefox = instanceFiles('firefox');
    const webkit = instanceFiles('webkit-smoke');
    expect(firefox).toContain('src/picovoxel-multi.spec.ts');
    expect(webkit).toContain('src/preview.spec.ts');
    for (const family of families) {
      const specs = specsOf(family);
      expect(targets[family]?.metadata?.browsers, family).toEqual([
        'chromium',
        ...(specs.some((spec) => firefox.includes(spec)) ? ['firefox'] : []),
        ...(specs.some((spec) => webkit.includes(spec)) ? ['webkit'] : []),
      ]);
    }
  });
});

describe('viewer shadow rows (DC-26)', () => {
  const { targets } = JSON.parse(read('packages/viewer/project.json')) as { readonly targets: Record<string, Target> };
  const suites = (targets['test:e2e']?.dependsOn ?? []) as readonly string[];
  const shadow = (targets[shadowTarget]?.dependsOn ?? []) as readonly string[];
  const queued = (targets[queueTarget]?.dependsOn ?? []) as readonly string[];
  const nightly = (targets['test:e2e:nightly']?.dependsOn ?? []) as readonly string[];

  it('should register every task of test:e2e as a row, each a shadow row, a gating one or a ring 2 one', () => {
    expect(suites.length).toBeGreaterThanOrEqual(4);
    expect(new Set(shadow).size).toBe(shadow.length);
    for (const suite of suites) {
      expect(
        Number(shadow.includes(suite)) + Number(queued.includes(suite)) + Number(nightly.includes(suite)),
        suite,
      ).toBe(1);
    }
    // The shadow list holds test:e2e's tasks and no other, in its order: a promotion or a move to ring 2 removes rows
    // and moves none.
    expect(shadow).toEqual(suites.filter((suite) => !queued.includes(suite) && !nightly.includes(suite)));
    // The two rows that went red in ring 1 (dispatch 48272637397) run in the nightly, each as its own job.
    expect(nightly).toEqual(['test:e2e:viewer-resize', 'test:e2e:post-processing-antialias']);
    expect(targets['test:e2e:nightly']?.metadata?.jobPerDependency).toBe(true);
    expect(targets[shadowTarget]?.executor).toBe('nx:noop');
    // The real-GPU rows run on a GPU host (e2e-gpu-smoke.yml), never in a software row.
    expect(shadow).not.toContain('test:e2e:webgpu');
  });

  it('should run each row unsharded on the Chromium its Vitest config launches, and no other browser', () => {
    for (const suite of suites) {
      const target = targets[suite];
      expect(target?.metadata?.shards, suite).toBeUndefined();
      expect(target?.metadata?.browsers, suite).toEqual(['chromium']);
      const config = /--config (\S+)/u.exec(target?.options?.command ?? '')?.[1] ?? '';
      expect(config, suite).toMatch(/\.vitest\.browser\.config\.ts$/u);
      const source = read(`packages/viewer/${config}`);
      // A config that extends another (post-processing-antialias, the viewer-resize harness) launches its instances.
      const instances = /instances: (\[[^\]]*\])/u.exec(source)?.[1];
      const base = /^import \w+ from '\.\/([\w.-]+)\.js';$/mu.exec(source)?.[1];
      const launched =
        instances ?? /instances: (\[[^\]]*\])/u.exec(read(`packages/viewer/${dirname(config)}/${base}.ts`))?.[1];
      expect(launched, suite).toMatch(/^\[\{ browser: 'chromium'(?:, [^}]*)? \}\]$/u);
    }
  });
});

describe('desktop-e2e and ui-e2e browser-host shadow rows (DC-27)', () => {
  const desktop = (JSON.parse(read('apps/desktop-e2e/project.json')) as { readonly targets: Record<string, Target> })
    .targets;
  const ui = (JSON.parse(read('apps/ui-e2e/project.json')) as { readonly targets: Record<string, Target> }).targets;
  /** The spec files a target's vitest commands name. */
  const specsOf = (target: Target | undefined): readonly string[] =>
    (target?.options?.commands ?? [])
      .map((command) => (typeof command === 'string' ? command : command.command))
      .filter((command) => /(?:^|\/)vitest run /u.test(command))
      .flatMap((command) => command.split(/\s+/u).filter((word) => /^src\/.+\.spec\.ts$/u.test(word)));
  /** The project family runs as three rows split by spec family (held by ruling 4 as one row, test:e2e:project). */
  const families = [
    'test:e2e:onboarding',
    'test:e2e:chat',
    'test:e2e:project-recovery',
    'test:e2e:project-quit',
    'test:e2e:project-workbench',
  ];
  /**
   * The rows of two-client.spec.ts, split by its top-level describe blocks (re-admitted after #2285): each row's
   * blocks, in file order.
   */
  const twoClientFile = 'src/two-client.spec.ts';
  const twoClientRows: Record<string, readonly string[]> = {
    'test:e2e:two-client-live': [
      'one account, two clients',
      'live and automatic',
      'a git remote',
      'backup by default and one library',
    ],
    'test:e2e:two-client-continue': [
      'close and continue',
      'chat attachments across two clients',
      'a terminal as the third client',
    ],
    // Re-admitted after #3068 and #3072; about 4.5 min of specs, so joining either row above would put it over the bound.
    'test:e2e:two-client-browser': ['one account, two clients', 'a project on the browser client'],
  };
  /** The block that opens the suite's shared desktop and browser clients; it leads every row whose blocks use them. */
  const twoClientSignIn = 'one account, two clients';
  /** The two-client blocks held out while red, with their owner issues. None is left: #3068 and #3072 closed. */
  const twoClientHeldOut: Record<string, string> = {};
  const browserAgentHostFile = 'src/browser-agent-host.spec.ts';
  /**
   * The rows of browser-agent-host.spec.ts, split by its top-level describe blocks (re-admitted by #2890's fix):
   * each row's blocks, in file order, a `describe.each` block once per backend. About 4 min of specs each in e2e-nightly
   * 45629468788, where the whole file took 713 s.
   */
  const browserAgentHostRows: Record<string, readonly string[]> = {
    'test:e2e:browser-agent-host-1': ['live reasoning and activity', 'webaccess browser agent host'],
    'test:e2e:browser-agent-host-2': ['opfs browser agent host', 'durable log reattach after a reload'],
    'test:e2e:browser-agent-host-3': [
      'indexeddb browser agent host',
      'storage ladder',
      'seeded first turn',
      'branch revision mode',
      'a second page of a running chat',
    ],
  };
  /** The browser-agent-host blocks held out while red, with their owner issues. None is left since #2890's fix. */
  const browserAgentHostHeldOut: Record<string, string> = {};
  /** The `-t` pattern of a row's vitest command. */
  const namePatternOf = (target: Target | undefined): string | undefined =>
    (target?.options?.commands ?? [])
      .map((command) => (typeof command === 'string' ? command : command.command))
      .map((command) => / -t '([^']+)'$/u.exec(command)?.[1])
      .find((pattern) => pattern !== undefined);
  /**
   * The desktop-e2e test:e2e files held out while red, with their owner issues. None is left: #2891 and #2754 re-admitted
   * the last ones.
   */
  const heldOut: Record<string, string> = {};
  /** Files over a family's bound on their own, each its own row with the file alone (re-admitted after #2754). */
  const ownRows: Record<string, string> = {
    'test:e2e:print': 'src/desktop-print-dry-run.spec.ts',
    'test:e2e:sync-refusals': 'src/sync-refusals.spec.ts',
    'test:e2e:reattach': 'src/desktop-chat-reattach.spec.ts',
    // Two desktop clients on one shared folder (project identity W11) launch two Electron apps, which no family does.
    'test:e2e:shared-folder': 'src/two-client-shared-folder.spec.ts',
  };

  it('should register the desktop rows as shadow, gating or nightly rows, the first two selected by the desktop lane', () => {
    type Laned = Target & { readonly metadata?: { readonly lane?: string } };
    const shadowRows = desktop[shadowTarget] as Laned | undefined;
    const queueRows = desktop[queueTarget] as Laned | undefined;
    const rows = [...families, ...Object.keys(twoClientRows), ...Object.keys(ownRows)];
    const shadowList = (shadowRows?.dependsOn ?? []) as readonly string[];
    const queueList = (queueRows?.dependsOn ?? []) as readonly string[];
    // Ring 2 (WP5): the red and slow rows left the shadow lane for the nightly's list.
    const nightlyList = (desktop['test:e2e:nightly']?.dependsOn ?? []) as readonly string[];
    expect(shadowRows?.executor).toBe('nx:noop');
    // Ruling 7: one row each, in one list; a promotion moves a row to test:e2e:queue, which it creates the first time.
    expect(new Set(shadowList).size).toBe(shadowList.length);
    expect(new Set(queueList).size).toBe(queueList.length);
    for (const row of rows) {
      expect(
        Number(shadowList.includes(row)) + Number(queueList.includes(row)) + Number(nightlyList.includes(row)),
        row,
      ).toBe(1);
    }
    expect(shadowList).toEqual(rows.filter((row) => !queueList.includes(row) && !nightlyList.includes(row)));
    expect(nightlyList.filter((row) => !rows.includes(row))).toEqual([]);
    expect(queueList.filter((row) => !rows.includes(row))).toEqual([]);
    expect(shadowRows?.metadata?.lane).toBe('desktop');
    // DC-27: the desktop rows are queue rows selected by tag:ci:desktop, so a gating row keeps the lane its shadow row
    // ran in (ci.yml narrows test:e2e:queue by metadata.lane). No queue target yet is fine.
    expect(queueRows === undefined ? 'desktop' : queueRows.metadata?.lane).toBe('desktop');
    expect(queueRows === undefined ? 'nx:noop' : queueRows.executor).toBe('nx:noop');
    // The lane exists and selects the tag:ci:desktop projects.
    const planStep = ci.jobs['plan']?.steps?.find((entry) => entry.id === 'plan');
    const selectors = JSON.parse(planStep?.env?.['LANE_SELECTORS'] ?? '{}') as Record<string, unknown>;
    expect(selectors['desktop']).toEqual({ tags: ['ci:desktop'] });
  });

  it('should split test:e2e into families, the two-client rows and held-out files that together are every file it runs, once', () => {
    const whole = specsOf(desktop['test:e2e']);
    const split = [...families, ...Object.keys(ownRows)].flatMap((family) => specsOf(desktop[family]));
    expect(split.length).toBe(new Set(split).size);
    for (const spec of split) {
      expect(whole, spec).toContain(spec);
    }
    // Two-client, its shared-folder suite and sync-refusals keep their own operator target, test:e2e:two-client.
    expect(specsOf(desktop['test:e2e:two-client'])).toEqual([
      'src/two-client.spec.ts',
      'src/two-client-shared-folder.spec.ts',
      'src/sync-refusals.spec.ts',
    ]);
    for (const [name, file] of Object.entries(ownRows)) {
      expect(specsOf(desktop[name]), name).toEqual([file]);
    }
    const familyFiles = families.flatMap((family) => specsOf(desktop[family]));
    const rowFiles = Object.values(ownRows);
    expect(familyFiles.filter((spec) => spec in heldOut || spec === twoClientFile || rowFiles.includes(spec))).toEqual(
      [],
    );
    expect([...familyFiles, ...rowFiles, twoClientFile, ...Object.keys(heldOut)].toSorted()).toEqual(
      [...whole].toSorted(),
    );
  });

  it('should split two-client into rows by its top-level describe blocks, each block in one row besides the shared sign-in', () => {
    // About 7 min of passing specs in one file, over the 6.5-min row bound (e2e-nightly 46302771008).
    const blocks = [...read(`apps/desktop-e2e/${twoClientFile}`).matchAll(/^describe\('([^']+)'/gmu)].map(
      (match) => match[1] ?? '',
    );
    // Every block but the sign-in runs in exactly one row; the sign-in runs again in each row that uses its clients.
    const rowBlocks = Object.values(twoClientRows)
      .flat()
      .filter((block) => block !== twoClientSignIn);
    expect(rowBlocks.length).toBe(new Set(rowBlocks).size);
    expect([twoClientSignIn, ...rowBlocks, ...Object.keys(twoClientHeldOut)].toSorted()).toEqual(
      [...blocks].toSorted(),
    );
    for (const [name, selected] of Object.entries(twoClientRows)) {
      expect(specsOf(desktop[name]), name).toEqual([twoClientFile]);
      const pattern = new RegExp(namePatternOf(desktop[name]) ?? '(?!)', 'u');
      // Vitest matches -t against "<describe> > <test>", and runs no hook of a block it selects nothing from.
      for (const block of blocks) {
        expect(pattern.test(`${block} > should run`), `${name}: ${block}`).toBe(selected.includes(block));
      }
    }
    // The shared desktop and browser clients are opened by the sign-in block; the blocks that use them share its row.
    expect(twoClientRows['test:e2e:two-client-live']?.[0]).toBe(twoClientSignIn);
    expect(twoClientRows['test:e2e:two-client-browser']?.[0]).toBe(twoClientSignIn);
    expect(twoClientRows['test:e2e:two-client-continue']).not.toContain(twoClientSignIn);
  });

  it('should name every held-out file and block, with its owner issues, in testing policy § 16.6', () => {
    const policy = read('docs/policy/testing-policy.md');
    const section = policy.slice(policy.indexOf('### 16.6 Probation and Rings'), policy.indexOf('### 16.7'));
    expect(section.length).toBeGreaterThan(0);
    const heldOutEverywhere: Record<string, string> = {
      ...Object.fromEntries(
        Object.entries(heldOut).map(([file, issue]) => [
          file.replace(/^src\//u, '').replace(/\.spec\.ts$/u, ''),
          issue,
        ]),
      ),
      ...twoClientHeldOut,
      ...browserAgentHostHeldOut,
    };
    for (const [name, issues] of Object.entries(heldOutEverywhere)) {
      const row = section.split('\n').find((line) => line.startsWith('|') && line.includes(name));
      expect(row, name).toBeDefined();
      for (const issue of issues.split(', ')) {
        expect(row, `${name}: ${issue}`).toContain(issue);
      }
    }
  });

  it('should run each desktop row as test:e2e runs its files', () => {
    const suite = desktop['test:e2e'];
    for (const name of [...families, ...Object.keys(twoClientRows), ...Object.keys(ownRows)]) {
      const target = desktop[name];
      expect(target?.dependsOn, name).toEqual(suite?.dependsOn);
      expect(target?.options?.env, name).toEqual(suite?.options?.env);
      expect(target?.options?.commands?.slice(0, 2), name).toEqual(suite?.options?.commands?.slice(0, 2));
      expect(target?.options?.commands, name).toHaveLength(3);
      expect(target?.metadata?.shards, name).toBeUndefined();
      // Electron needs Chromium's system libraries; no desktop file launches Firefox or WebKit.
      expect(target?.metadata?.browsers, name).toEqual(['chromium']);
    }
  });

  const browserHost = ui['test:e2e:browser-host'];
  const browserHostRow = ui['test:e2e:browser-host-chat'];
  /** The command strings of a target, in order. */
  const commandsOf = (target: Target | undefined): readonly string[] =>
    (target?.options?.commands ?? []).map((command) => (typeof command === 'string' ? command : command.command));

  const isolatedWorkspaceRow = ui['test:e2e:browser-host-isolated-workspace'];
  const browserHostRows = {
    'test:e2e:browser-host-chat': browserHostRow,
    'test:e2e:browser-host-isolated-workspace': isolatedWorkspaceRow,
    ...Object.fromEntries(Object.keys(browserAgentHostRows).map((name) => [name, ui[name]])),
  };

  it('should run each browser-host row under the env and first command of test:e2e:browser-host', () => {
    for (const [name, row] of Object.entries(browserHostRows)) {
      expect(row?.options?.env, name).toEqual(browserHost?.options?.env);
      expect(commandsOf(row)[0], name).toEqual(commandsOf(browserHost)[0]);
      expect(commandsOf(row), name).toHaveLength(2);
      expect(commandsOf(row)[1], name).toContain('--project chromium');
      expect(row?.metadata?.browsers, name).toEqual(['chromium']);
      expect(row?.metadata?.shards, name).toBeUndefined();
    }
  });

  it('should take only the files test:e2e:browser-host runs on Chromium alone, none of the red ones', () => {
    const [, chromium = '', ...others] = commandsOf(browserHost);
    expect(chromium).toContain('--project chromium');
    const files = specsOf(browserHostRow);
    expect(files).toEqual([
      'src/chat-questions.spec.ts',
      'src/chat-todo-list.spec.ts',
      'src/chat-file-delivery.spec.ts',
    ]);
    // Each is in the Chromium command and in neither the Firefox nor the WebKit one, so the row's one command is all.
    expect(files.filter((file) => !chromium.includes(file))).toEqual([]);
    expect(others.filter((command) => files.some((file) => command.includes(file)))).toEqual([]);
  });

  it('should run chat-isolated-workspace as its own row, alone, on the Chromium instance test:e2e:browser-host gives it', () => {
    // 4–5 min of specs on Chromium (#2969): with browser-host-chat in one row it would be about 10 min, over the bound.
    const [, chromium = ''] = commandsOf(browserHost);
    expect(specsOf(isolatedWorkspaceRow)).toEqual(['src/chat-isolated-workspace.spec.ts']);
    expect(chromium).toContain('src/chat-isolated-workspace.spec.ts');
    // Each browser-host file but browser-agent-host has one row, and every file test:e2e:browser-host runs has a row.
    const fileRows = [browserHostRow, isolatedWorkspaceRow].flatMap((row) => specsOf(row));
    expect(fileRows.length).toBe(new Set(fileRows).size);
    expect(fileRows).not.toContain(browserAgentHostFile);
    const rowFiles = new Set(Object.values(browserHostRows).flatMap((row) => specsOf(row)));
    expect([...new Set(specsOf(browserHost))].filter((file) => !rowFiles.has(file))).toEqual([]);
  });

  it('should split browser-agent-host into rows by its top-level describe blocks, each block in exactly one row', () => {
    // 9.7 to 14 min of passing specs on Chromium alone, over the 6.5-min row bound (#2890).
    const source = read(`apps/ui-e2e/${browserAgentHostFile}`);
    const each = /^describe\.each\(\[([^\]]*)\][^)]*\)\('\$backend ([^']+)'/mu.exec(source);
    const backends = [...(each?.[1] ?? '').matchAll(/backend: '([^']+)'/gu)].map((match) => match[1] ?? '');
    expect(backends).toEqual(['opfs', 'indexeddb', 'webaccess']);
    const eachTitle = each?.[2] ?? '';
    const blocks = [
      ...[...source.matchAll(/^describe\('([^']+)'/gmu)].map((match) => match[1] ?? ''),
      ...backends.map((backend) => `${backend} ${eachTitle}`),
    ];
    /** A `describe.each` block as Vitest may print it, with its backend quoted. */
    const quotedBlocks = new Map(backends.map((backend) => [`${backend} ${eachTitle}`, `'${backend}' ${eachTitle}`]));
    // No test sits outside a block, or no row could select it.
    expect(source).not.toMatch(/^(?:test|it|streamingFadeTest)\(/mu);
    const rowBlocks = Object.values(browserAgentHostRows).flat();
    expect(rowBlocks.length).toBe(new Set(rowBlocks).size);
    expect([...rowBlocks, ...Object.keys(browserAgentHostHeldOut)].toSorted()).toEqual([...blocks].toSorted());
    const [, chromium = ''] = commandsOf(browserHost);
    expect(chromium).toContain(browserAgentHostFile);
    for (const [name, selected] of Object.entries(browserAgentHostRows)) {
      expect(specsOf(ui[name]), name).toEqual([browserAgentHostFile]);
      const pattern = new RegExp(namePatternOf(ui[name]) ?? '(?!)', 'u');
      // Vitest matches -t against "<describe> > <test>"; a `describe.each` title may quote its backend.
      for (const block of blocks) {
        const quoted = quotedBlocks.get(block) ?? block;
        expect(pattern.test(`${block} > should run`), `${name}: ${block}`).toBe(selected.includes(block));
        expect(pattern.test(`${quoted} > should run`), `${name}: ${quoted}`).toBe(selected.includes(block));
      }
    }
  });

  it('should keep the desktop diagnostics of a shadow row, as the nightly does', () => {
    const upload = step(lane, 'Upload Vitest Browser diagnostics');
    expect(upload?.with?.['path']).toContain('out/test-results/desktop-e2e');
  });
});

describe('the rows held by ruling 4 at their bar, split by spec family', () => {
  /*
   * Global review ruling 4 holds a row whose p90 end is over +14 min or whose p90 job is over 12 min. Three rows had
   * passed 100 straight runs and were held on their end (ledger `timings`, 70 green merge-group runs): each is split
   * by spec family into rows of its files, every file in exactly one, and its name is retired so the new rows start
   * their count afresh. The comments give each new row's spec time: the median and p90 Vitest duration of its files in
   * the old row's 22 green merge-group runs on 11-30.
   */
  const targetsOf = (file: string): Record<string, Target> =>
    (JSON.parse(read(file)) as { readonly targets: Record<string, Target> }).targets;
  const specsOf = (target: Target | undefined): readonly string[] =>
    (target?.options?.commands ?? [])
      .map((command) => (typeof command === 'string' ? command : command.command))
      .filter((command) => /(?:^|\/)vitest run /u.test(command))
      .flatMap((command) => command.split(/\s+/u).filter((word) => /^src\/.+\.spec\.ts$/u.test(word)));
  const splits = [
    {
      file: 'apps/desktop-e2e/project.json',
      // Held at p90 end +15.1 min, p90 job 9.4 min; #3111 added desktop-share-link-copy.
      retired: 'test:e2e:project',
      rows: {
        // 1.9 min (p90 2.0).
        'test:e2e:project-recovery': ['src/desktop-missing-folder-recovery.spec.ts'],
        // 1.5 min (p90 1.5).
        'test:e2e:project-quit': ['src/desktop-record-recovery.spec.ts', 'src/desktop-quit-hold.spec.ts'],
        // 1.4 min (p90 1.6).
        'test:e2e:project-workbench': [
          'src/desktop-arrange-workbench.spec.ts',
          'src/desktop-kernel-freshness.spec.ts',
          'src/desktop-revision-author.spec.ts',
          'src/desktop-share-link-copy.spec.ts',
        ],
      },
    },
    {
      file: 'apps/ui-e2e/project.json',
      // Held at p90 end +15.1 min, p90 job 9.1 min.
      retired: 'test:e2e:journey-project-1',
      rows: {
        // 3.5 min (p90 4.4).
        'test:e2e:journey-project-5': ['src/app-state-orchestration.spec.ts'],
        // 1.6 min (p90 2.0).
        'test:e2e:journey-project-6': [
          'src/share-pane.spec.ts',
          'src/language-service-laziness.spec.ts',
          'src/project-open-first-paint.spec.ts',
        ],
      },
    },
    {
      file: 'apps/ui-e2e/project.json',
      // Held at p90 end +15.3 min, p90 job 9.0 min.
      retired: 'test:e2e:journey-viewer-4',
      rows: {
        // 3.0 min (p90 3.8).
        'test:e2e:journey-viewer-7': [
          'src/section-view-orbit-performance-diagnostics.spec.ts',
          'src/involute-gear-section-view.spec.ts',
        ],
        // 1.9 min (p90 2.4).
        'test:e2e:journey-viewer-8': [
          'src/viewer-ar.spec.ts',
          'src/telemetry-pane.spec.ts',
          'src/picovoxel-multi.spec.ts',
        ],
      },
    },
  ] as const;

  it('should retire each held row and run its files in the rows of its split, each file in exactly one', () => {
    for (const { file, retired, rows } of splits) {
      const targets = targetsOf(file);
      expect(Object.keys(targets), retired).not.toContain(retired);
      for (const [name, files] of Object.entries(rows)) {
        expect(specsOf(targets[name]), name).toEqual(files);
      }
      const files = Object.values(rows).flat();
      expect(files.length, retired).toBe(new Set(files).size);
      // Each new row is a shadow, gating, ring 1 or nightly (ring 2) one; the family tests above keep each file in one row.
      const listed = [
        targets[shadowTarget],
        targets[queueTarget],
        targets['test:e2e:main'],
        targets['test:e2e:nightly'],
      ].flatMap((row) => (row?.dependsOn ?? []).filter((entry): entry is string => typeof entry === 'string'));
      expect(listed, retired).not.toContain(retired);
      for (const name of Object.keys(rows)) {
        expect(
          listed.filter((row) => row === name),
          name,
        ).toHaveLength(1);
      }
    }
  });

  it('should name no retired row in the workflows that list suites by target', () => {
    for (const workflow of ['ci.yml', 'e2e-nightly.yml', 'release-gate.yml']) {
      const text = read(`.github/workflows/${workflow}`);
      for (const { retired } of splits) {
        expect(text, `${workflow}: ${retired}`).not.toMatch(new RegExp(`${retired}(?![-\\w])`, 'u'));
      }
    }
  });
});
