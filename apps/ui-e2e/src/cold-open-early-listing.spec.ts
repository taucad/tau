import { describe, expect, test } from 'vitest';
import { page as selectors } from 'vitest/browser';
import * as target from '#support/external-target.js';
import type {
  CloudRepositoryEvent,
  CloudRepositoryRequest,
  CloudRepositoryServed,
  RevisionFrame,
} from '#support/cloud-stand-ins.js';
import {
  cloudDefectRow,
  cloudRepositoryCommands,
  cloudStandInCommands,
  cloudStandInOwner,
  cloudStandInProject,
  readRevisionFrames,
  recordRevisionFrames,
} from '#support/cloud-stand-ins.js';

/**
 * WP10 (STO-25, stage E0): a browser-level test that a cold open of a Tau Cloud project lists early.
 *
 * A signed-in owner opens the cloud-build tier's stand-in project from the library on a device that has never held it.
 * The far side is the tier's stand-in API (`#support/cloud-stand-ins.js`) and the project's Tau Cloud repository
 * (`#support/cloud-repository-stand-in.ts`): real git behind `git http-backend` for `info/refs` and `upload-pack`,
 * and the hosted catalogue answering 404, so the open goes over smart HTTP after asking for it. Everything between is
 * the product's own code.
 *
 * Every assertion orders events, never times: the request events Node saw in order (a request reaching the route, the
 * browser reporting its response finished), and the revision frames the page posted and received in order (its
 * `connectRemote`, each status projection from the worker). The one deadline below only turns a cold open that never
 * reaches its end into a typed failure. The one number measured (E4a's catalogue gap) is taken between two events the
 * order has already placed, and is reported, not asserted.
 *
 * The WP10 row is today's behaviour and passes. The E4a rows are the exits stage E4a turns on (unified design,
 * revision 8). The catalogue gap is report-only: it is written to the artifact and annotated, and E4a turns it into
 * the assertion `≤ 30 ms` (today 45 to 233 ms locally, too close to the bound on a faster host to stand as an
 * expected failure). "Never filled before the connect" already holds in this browser cold open, so its row is plain
 * and guards it.
 */

const cloud = cloudStandInCommands(target.commands);
const repository = cloudRepositoryCommands(target.commands);
/** Only the cloud-build tier sets this; elsewhere no stand-in API is served. */
const cloudLoadTier = await cloud.uiIsCloudLoadTier();

const wide = { width: 1440, height: 900 } as const;
/** A cold open that has not ended by then fails, typed. A deadline, never a reading. Milliseconds. */
const openDeadline = 120_000;
/** E4a's exit: `info/refs` end → catalogue start, at most; E4a asserts it. Report-only until then. Milliseconds. */
const catalogueAfterListing = 30;
/** The readings that end a cold open's tree write: the tree is whole. */
const settledReadings = ['materialized', 'filled'];

/** One cold open, as the page and the far side recorded it. */
type ColdOpen = {
  readonly served: CloudRepositoryServed;
  readonly events: readonly CloudRepositoryEvent[];
  readonly frames: readonly RevisionFrame[];
};

/** A row's own setup failed: not the gate, so it fails the row whatever `expectedFailure` says. */
const precondition = (condition: boolean, message: string): void => {
  if (!condition) {
    throw new Error(message);
  }
};

/**
 * Open the stand-in project from the library on a fresh device, and wait for its tree write to end.
 *
 * @param name - The artifact's name.
 * @returns What the open recorded.
 */
const coldOpen = async (name: string): Promise<ColdOpen> => {
  await target.setViewport(wide);
  await cloud.uiInstallCloudStandIns();
  const served = await repository.uiServeCloudStandInRepository();
  await target.addInitScript(recordRevisionFrames);
  await target.navigate('/projects');
  await target.waitFor((owner) => document.body.textContent.includes(owner), cloudStandInOwner.name, {
    timeout: 60_000,
  });
  /* By keyboard: the card's stretched Open button sits under its preview's own controls. */
  await target.press(selectors.getByRole('button', { name: `Open ${cloudStandInProject.name}` }), 'Enter');
  /* The end: a status naming the Tau remote whose tree write has ended. The deadline only types a hang. */
  let hang: unknown;
  await target
    .waitFor(
      (settled) =>
        (globalThis as typeof globalThis & { __TAU_REVISION_FRAMES__: RevisionFrame[] }).__TAU_REVISION_FRAMES__.some(
          (frame) =>
            frame.kind === 'status' &&
            frame.remoteKind === 'tau' &&
            frame.headRevisionId !== undefined &&
            settled.includes(frame.readiness ?? ''),
        ),
      settledReadings,
      { timeout: openDeadline },
    )
    .catch((error: unknown) => {
      hang = error;
    });
  const frames = await target.evaluate(readRevisionFrames);
  const { events, unanswered } = await repository.uiReadCloudRepositoryRecord();
  /* Report-only: where the page is, what it said, and its own first view mark (E0's open marks). */
  const page = await target.evaluate(() => ({
    url: location.href,
    toasts: [...document.querySelectorAll('[data-sonner-toast]')].map((node) => node.textContent.trim()),
    firstView: performance.getEntriesByName('tau.load.first.view', 'measure').map((entry) => ({
      start: Math.round(entry.startTime),
      duration: Math.round(entry.duration),
    })),
  }));
  await target.writeArtifact(
    `cold-open-early-listing/${name}.json`,
    `${JSON.stringify({ page, served, events, unanswered, frames }, null, 2)}\n`,
  );
  if (hang !== undefined) {
    const last = frames.findLast((frame) => frame.kind === 'status');
    throw new Error(
      `The cold open did not end (deadline ${String(openDeadline)} ms): last status ${JSON.stringify(last)}, ` +
        `page ${JSON.stringify(page)}`,
      { cause: hang },
    );
  }
  return { served, events, frames };
};

/** The index of the first event of `request` in `phase`, or -1. */
const firstEvent = (open: ColdOpen, request: CloudRepositoryRequest, phase: CloudRepositoryEvent['phase']): number =>
  open.events.findIndex((event) => event.request === request && event.phase === phase);

describe.runIf(cloudLoadTier)('cloud-build tier: early listing (WP10)', () => {
  test('WP10: a cold open connects with the Tau remote URL, and info/refs ends before the catalogue is asked for', async () => {
    const open = await coldOpen('wp10-today');
    const connects = open.frames.filter((frame) => frame.kind === 'connectRemote');
    expect(
      connects.map((frame) => ({ remoteKind: frame.remoteKind, url: frame.url })),
      'the page connects the Tau remote once, naming its URL',
    ).toEqual([{ remoteKind: 'tau', url: open.served.remoteUrl }]);
    const listingStart = firstEvent(open, 'info-refs', 'start');
    const listingEnd = firstEvent(open, 'info-refs', 'end');
    const catalogueStart = firstEvent(open, 'catalogue', 'start');
    const order = JSON.stringify(open.events.map((event) => `${event.request}:${event.phase}`));
    expect(listingStart, `info/refs was asked for (${order})`).toBeGreaterThanOrEqual(0);
    expect(catalogueStart, `the catalogue was asked for (${order})`).toBeGreaterThanOrEqual(0);
    expect(listingEnd, 'info/refs finished').toBeGreaterThanOrEqual(0);
    /* The catalogue is asked for only once the store exists, so info/refs ends while the store work is still owed
         its fetch. An ordering guard only: it does not tell today from WP10's red-first commit 796a2547, which listed
         in `validate`, after the store work but still before the catalogue, since no event this harness sees marks the
         store work's end. E4a's WP5 brings a store-ready mark; this row then gains the split from 796a2547 (info/refs
         starts before that mark). No clock and no worker change stand in for it. */
    expect(listingEnd, `info/refs ended before the catalogue was asked for (${order})`).toBeLessThan(catalogueStart);
    expect(listingStart).toBeLessThan(listingEnd);
  });

  test(`E4a report-only: records the info/refs end → catalogue start gap on a cold open`, async ({ annotate }) => {
    const open = await coldOpen('e4a-catalogue-gap');
    const listingEnd = firstEvent(open, 'info-refs', 'end');
    const catalogueStart = firstEvent(open, 'catalogue', 'start');
    expect(
      listingEnd !== -1 && catalogueStart > listingEnd,
      'E4a: info/refs ended before the catalogue was asked for',
    ).toBe(true);
    const gap = Math.round(open.events[catalogueStart]!.at - open.events[listingEnd]!.at);
    /* Report-only: E4a turns this into `expect(gap).toBeLessThanOrEqual(catalogueAfterListing)`. */
    await target.writeArtifact(
      'cold-open-early-listing/e4a-catalogue-gap-reading.json',
      `${JSON.stringify({ gapMilliseconds: gap, exitMilliseconds: catalogueAfterListing }, null, 2)}\n`,
    );
    await annotate(
      `E4a report-only: info/refs end → catalogue start ${String(gap)} ms (exit ≤ ${String(catalogueAfterListing)} ms)`,
      'notice',
    );
  });

  cloudDefectRow(
    {
      api: test,
      /* Holds today: in nine browser cold opens (3 runs × 3 rows) the first reading was `connected` and the page's
         connect went before any other, because the open is started ahead of the route (SP6). The worker can still
         publish `filled` for `::local` if its registry settles before the connect arrives (hot-path review item 8);
         WP5 in E4a removes that window. Kept as a plain row so a regression fails here. */
      expectedFailure: false,
      title: 'E4a: never reads filled on a cold open before the status names the Tau remote',
    },
    async (defect) => {
      const open = await coldOpen('e4a-filled-before-connect');
      const connect = open.frames.findIndex((frame) => frame.kind === 'connectRemote');
      const named = open.frames.findIndex((frame) => frame.kind === 'status' && frame.remoteKind === 'tau');
      precondition(connect !== -1 && named > connect, 'E4a: the page never connected the Tau remote before its status');
      /* Every reading the worker published before its status named the Tau remote: the open's pre-connect readings. */
      const before = open.frames
        .slice(0, named)
        .flatMap((frame) => (frame.kind === 'status' ? [`${frame.remoteKind ?? '?'}:${frame.readiness ?? '?'}`] : []));
      await defect(() => {
        expect(
          before.filter((reading) => reading.endsWith(':filled')),
          `E4a: filled read before the status named the Tau remote (readings ${JSON.stringify(before)})`,
        ).toEqual([]);
      });
    },
  );
});
