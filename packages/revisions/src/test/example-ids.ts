/*
 * Well-formed ids for this package's tests (testing policy: a fixture parses its kind, never casts). A tree id is a
 * git object id, so a test names one by a readable seed and gets forty hex digits that stay the same every run.
 */
import { idPrefix } from '@taucad/ids';
import { examplePrefixedId } from '@taucad/ids/testing';
import { legacyRunIdSchema, runIdSchema, turnIdSchema } from '@taucad/project-core/chat-history-id';
import type { LegacyRunId, RunId, TurnId } from '@taucad/project-core/chat-history-id';
import { chatIdSchema } from '@taucad/project-core/chat-id';
import type { ChatId } from '@taucad/project-core/chat-id';
import { checkoutIdSchema, treeIdSchema } from '@taucad/project-core/checkout-id';
import type { CheckoutId, TreeId } from '@taucad/project-core/checkout-id';
import { hostDeviceIdSchema } from '@taucad/project-core/host-device-id';
import type { HostDeviceId } from '@taucad/project-core/host-device-id';
import { placementRequestIdSchema } from '@taucad/project-core/placement-request-id';
import type { PlacementRequestId } from '@taucad/project-core/placement-request-id';
import { projectIdSchema } from '@taucad/project-core/project-id';
import type { ProjectId } from '@taucad/project-core/project-id';
import { publicationIdSchema } from '@taucad/project-core/publication-id';
import type { PublicationId } from '@taucad/project-core/publication-id';
import { recordDeviceIdSchema } from '@taucad/project-core/record-device-id';
import type { RecordDeviceId } from '@taucad/project-core/record-device-id';
import { revisionVersionIdSchema } from '#revision-version-id.js';
import type { RevisionVersionId } from '#revision-version-id.js';

/**
 * A tree id named by `seed`: the seed's bytes in hex, padded to a SHA-1 object id. Two seeds give two ids, up to 20
 * characters of seed.
 *
 * @param seed - A readable name for the tree (`'tree-main-1'`).
 * @returns The tree id.
 */
export const exampleTreeId = (seed: string): TreeId =>
  treeIdSchema.parse(
    [...new TextEncoder().encode(seed)]
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('')
      .padEnd(40, '0')
      .slice(0, 40),
  );

/**
 * A checkout id: `live`, or any other word a test names a linked checkout by (the format is opaque, at most 64
 * letters, digits and `. _ : -`).
 *
 * @param value - The checkout's name in the test (`'checkout-1'`).
 * @returns The checkout id.
 */
export const exampleCheckoutId = (value: string): CheckoutId => checkoutIdSchema.parse(value);

/**
 * A chat id: any word a test names a chat by (the format is opaque, at most 128 letters, digits and `. _ : -`).
 *
 * @param value - The chat's name in the test (`'chat-1'`).
 * @returns The chat id.
 */
export const exampleChatId = (value: string): ChatId => chatIdSchema.parse(value);

/**
 * A turn id: any text a test names a turn by (the format is opaque, 1 to 8192 characters).
 *
 * @param value - The turn's name in the test (`'turn-1'`).
 * @returns The turn id.
 */
export const exampleTurnId = (value: string): TurnId => turnIdSchema.parse(value);

/**
 * A run id named by `seed`: the seed's letters and digits as the body of a `run_` id, padded, so `'run-1'` gives
 * `run_run100000000000000000`. One seed always gives one id, and a run id given as the seed is answered as it is, so a
 * helper that takes a seed also takes the id it made.
 *
 * @param seed - A readable name, such as `'run-1'`: at most 20 letters and digits once punctuation is dropped.
 * @returns The run id.
 */
export const exampleRunId = (seed: string): RunId => {
  const run = runIdSchema.safeParse(seed);
  if (run.success) {
    return run.data;
  }
  const letters = seed.replaceAll(/[^\dA-Za-z]/gu, '');
  return runIdSchema.parse(examplePrefixedId(idPrefix.run, letters.endsWith('0') ? `${letters}z` : letters));
};

/**
 * A legacy run id, as an earlier build wrote one (`req_` and 21 letters or digits, or any 1 to 94 printable ASCII).
 *
 * @param value - The run's stored name (`'req_dEqkkdxpPXcHoK4NPXuTK'`).
 * @returns The legacy run id.
 */
export const exampleLegacyRunId = (value: string): LegacyRunId => legacyRunIdSchema.parse(value);

/**
 * A project id for a test: `proj_` and the seed's letters and digits, padded to the kind's length, so `'project-1'`
 * reads as `proj_project1000000000000`. A seed that already is a project id is kept.
 *
 * @param seed - Up to 21 letters or digits; other characters are dropped.
 * @returns The project id.
 */
export const exampleProjectId = (seed: string): ProjectId => {
  const project = projectIdSchema.safeParse(seed);
  if (project.success) {
    return project.data;
  }
  const letters = seed.replaceAll(/[^\dA-Za-z]/gu, '');
  return projectIdSchema.parse(examplePrefixedId(idPrefix.project, letters.endsWith('0') ? `${letters}z` : letters));
};

/**
 * A record device id named by `seed`: the seed's bytes in hex, padded and laid out as a lower-case UUID. Two seeds of
 * up to 16 characters give two ids. A seed that already is one is kept.
 *
 * @param seed - A readable name for the device (`'device-a'`).
 * @returns The record device id.
 */
export const exampleRecordDeviceId = (seed: string): RecordDeviceId => {
  const device = recordDeviceIdSchema.safeParse(seed);
  if (device.success) {
    return device.data;
  }
  if (seed.length > 16) {
    throw new RangeError(`A record device seed holds at most 16 characters; got ${JSON.stringify(seed)}.`);
  }
  const hex = [...new TextEncoder().encode(seed)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
    .padEnd(32, '0');
  return recordDeviceIdSchema.parse(
    [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-'),
  );
};

/**
 * A host device id: any text a test names a host's device by (the format is opaque, 1 to 512 characters).
 *
 * @param value - The device's name in the test (`'device'`).
 * @returns The host device id.
 */
export const exampleHostDeviceId = (value: string): HostDeviceId => hostDeviceIdSchema.parse(value);

/**
 * A placement request id named by `seed`: `plr_` and the seed's letters and digits, padded, so `'admit:run-1:1'` gives
 * `plr_admitrun110000000000`.
 *
 * @param seed - At most 21 letters and digits once punctuation is dropped.
 * @returns The placement request id.
 */
export const examplePlacementRequestId = (seed: string): PlacementRequestId => {
  const letters = seed.replaceAll(/[^\dA-Za-z]/gu, '');
  return placementRequestIdSchema.parse(
    examplePrefixedId(idPrefix.placementRequest, letters.endsWith('0') ? `${letters}z` : letters),
  );
};

/**
 * A publication id named by `seed`: `pub_` and the seed's letters and digits, padded.
 *
 * @param seed - At most 20 letters and digits once punctuation is dropped.
 * @returns The publication id.
 */
export const examplePublicationId = (seed: string): PublicationId =>
  publicationIdSchema.parse(examplePrefixedId(idPrefix.publication, `${seed.replaceAll(/[^\dA-Za-z]/gu, '')}x`));

/**
 * A version id, whole: 32 lowercase hex digits.
 *
 * @param value - The digits.
 * @returns The version id.
 */
export const exampleRevisionVersionId = (value: string): RevisionVersionId => revisionVersionIdSchema.parse(value);
