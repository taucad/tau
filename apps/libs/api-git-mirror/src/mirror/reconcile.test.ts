import { describe, expect, it } from 'vitest';
import { repositoryLocator } from '@taucad/api-git-core/store/locator';
import { copyRepository } from '#mirror/copier.js';
import { repositoryKey } from '#mirror/keys.js';
import { day, harness, last, total } from '#mirror/mirror.fixture.js';
import { reconcile } from '#mirror/reconcile.js';
import { testRepositoryId } from '@taucad/api-git-core/testing/project-repository-id.fixture';
import { testUserId } from '@taucad/types/testing/user-id.fixture';

const alice = repositoryLocator({
  ownerId: testUserId('user_alice'),
  projectId: testRepositoryId('proj_one'),
});

const copied = async () => {
  const h = harness();
  const manifest = h.source.push(alice, h.time.now());
  h.ledger.recordGeneration(alice, manifest.generation);
  await copyRepository(h.context, (await h.ledger.candidate(testRepositoryId('proj_one')))!);
  return { h, manifest };
};

describe('reconcile', () => {
  it('should count hide markers, page on them, and never hide or delete anything itself', async () => {
    const { h, manifest } = await copied();
    h.destination.hide(repositoryKey(alice, manifest.packs[0]!.key));

    const result = await reconcile(h.context, 'active');

    expect(result.hidden).toBe(1);
    expect(
      last(h.recorded, 'tau.mirror.reconcile_hidden_versions', {
        destination: 'b2',
      }),
    ).toBe(1);
    expect(h.events).toContainEqual(
      expect.objectContaining({
        event: 'tau_mirror.hidden_versions',
        count: 1,
      }),
    );
    // The hidden pack's locked version is still there and still counts as held.
    expect(result.missing).toStrictEqual({});
    expect([...h.destination.objects.values()].flat().filter((version) => version.hide)).toHaveLength(1);
  });

  it('should count hide markers over the whole bucket on the full pass, with its bytes and versions', async () => {
    const { h, manifest } = await copied();
    h.destination.hide(repositoryKey(alice, manifest.packs[0]!.key));

    const result = await reconcile(h.context, 'full');

    const versions = [...h.destination.objects.values()].flat().filter((version) => !version.hide);
    expect(result).toMatchObject({
      hidden: 1,
      objectVersions: versions.length,
      storedBytes: versions.reduce((sum, version) => sum + version.bytes.byteLength, 0),
    });
    expect(last(h.recorded, 'tau.mirror.destination_object_versions')).toBe(versions.length);
    expect(
      last(h.recorded, 'tau.mirror.reconcile_last_success_timestamp_seconds', {
        scope: 'full',
      }),
    ).toBe(Math.floor(h.time.now().getTime() / 1000));
  });

  it('should restart the lag clock where the store is ahead of the copy (a lost receipt)', async () => {
    const { h } = await copied();
    // A push whose `recordGeneration` never landed: the row still says the copy is current.
    h.source.push(alice, h.time.now());
    expect(h.ledger.row(testRepositoryId('proj_one')).copyPendingSince).toBeUndefined();

    const result = await reconcile(h.context, 'active');

    expect(result.storeAhead).toBe(1);
    expect(h.ledger.row(testRepositoryId('proj_one')).copyPendingSince).toStrictEqual(h.time.now());
    const {
      candidates: [claimed],
    } = await h.ledger.claim({
      limit: 4,
      backfillLimit: 2,
      exclude: new Set(),
    });
    expect(claimed?.projectId).toBe('proj_one');
    const round = await copyRepository(h.context, claimed!);
    expect(round).toMatchObject({ outcome: 'copied', generation: 2 });
  });

  it('should copy retired markers and the packs they name while the primary still holds them', async () => {
    const h = harness();
    const first = h.source.push(alice, h.time.now());
    // Compaction replaces the first pack before the copier ever saw it.
    const second = h.source.push(alice, h.time.now(), { compact: true });
    h.ledger.recordGeneration(alice, second.generation);
    await copyRepository(h.context, (await h.ledger.candidate(testRepositoryId('proj_one')))!);
    const retiredPack = first.packs[0]!.key;
    expect(h.destination.keys()).not.toContain(repositoryKey(alice, retiredPack));
    const markerKey = `retired/${String(h.time.now().getTime())}-${retiredPack.slice('packs/'.length)}`;
    h.source.objects.set(`user_alice/proj_one/${markerKey}`, new Uint8Array(Buffer.from('{}')));

    const result = await reconcile(h.context, 'active');

    expect(result.retiredCopied).toBe(3);
    expect(h.destination.keys()).toEqual(
      expect.arrayContaining([
        repositoryKey(alice, markerKey),
        repositoryKey(alice, retiredPack),
        repositoryKey(alice, `${retiredPack.slice(0, -5)}.idx`),
      ]),
    );
    // Copied once; a second pass finds them by version listing.
    const again = await reconcile(h.context, 'active');
    expect(again.retiredCopied).toBe(0);
  });

  it('should not count a retired pack the primary has already swept as missing', async () => {
    const { h } = await copied();
    h.source.objects.set(
      `user_alice/proj_one/retired/1-pack-${'a'.repeat(40)}-00000000.pack`,
      new Uint8Array(Buffer.from('{}')),
    );

    const result = await reconcile(h.context, 'active');

    expect(result.retiredCopied).toBe(1);
    expect(result.missing).toStrictEqual({});
  });

  it('should count, by kind, what a copied snapshot names and the copy lacks', async () => {
    const { h, manifest } = await copied();
    h.destination.objects.delete(repositoryKey(alice, manifest.packs[0]!.key));

    const result = await reconcile(h.context, 'active');

    expect(result.missing).toStrictEqual({ pack: 1 });
    expect(
      last(h.recorded, 'tau.mirror.reconcile_missing_objects', {
        kind: 'pack',
      }),
    ).toBe(1);
    expect(last(h.recorded, 'tau.mirror.reconcile_missing_objects', { kind: 'idx' })).toBe(0);
  });

  it('should report the furthest lock ahead, so a lock set beyond 30 days by anyone else shows', async () => {
    const { h, manifest } = await copied();

    await reconcile(h.context, 'active');
    expect(last(h.recorded, 'tau.mirror.retention_max_ahead_seconds')).toBe((30 * day) / 1000);

    const key = repositoryKey(alice, manifest.packs[0]!.key);
    const version = h.destination.latest(key)!;
    await h.destination.extendRetention(key, version.versionId, new Date(h.time.now().getTime() + 90 * day));
    await reconcile(h.context, 'active');

    expect(last(h.recorded, 'tau.mirror.retention_max_ahead_seconds')).toBe((90 * day) / 1000);
  });

  it('should count a repository it cannot reconcile and go on with the rest', async () => {
    const { h } = await copied();
    const bob = repositoryLocator({ ownerId: testUserId('user_bob'), projectId: testRepositoryId('proj_two') });
    h.ledger.recordGeneration(bob, h.source.push(bob, h.time.now()).generation);
    await copyRepository(h.context, (await h.ledger.candidate(testRepositoryId('proj_two')))!);
    const read = h.source.readManifest.bind(h.source);
    h.source.readManifest = async (locator) => {
      if (locator.projectId === testRepositoryId('proj_one')) {
        throw Object.assign(new Error('SlowDown'), { $metadata: { httpStatusCode: 503 } });
      }
      return read(locator);
    };

    const result = await reconcile(h.context, 'active');

    expect(result).toMatchObject({ repositories: 1, failed: 1 });
    expect(total(h.recorded, 'tau.mirror.copy_failures', { stage: 'reconcile', reason: 'http_5xx' })).toBe(1);
    expect(h.events).toContainEqual(
      expect.objectContaining({
        event: 'tau_mirror.reconcile_repository_failed',
        projectId: testRepositoryId('proj_one'),
      }),
    );
    expect(h.events).toContainEqual(expect.objectContaining({ event: 'tau_mirror.reconcile', failed: 1 }));
  });

  it('should report a row whose project is not a repository id as a failed repository on every pass', async () => {
    const { h } = await copied();
    h.ledger.addStoredRow('bad/a');
    h.ledger.addStoredRow('bad/b');

    // A page of 2: the first page holds only the two rows set aside, and the cursor still reaches proj_one.
    const first = await reconcile(h.context, 'active', 2);
    const second = await reconcile(h.context, 'active', 2);

    expect(first).toMatchObject({ repositories: 1, failed: 2 });
    expect(second).toMatchObject({ repositories: 1, failed: 2 });
    expect(total(h.recorded, 'tau.mirror.copy_failures', { stage: 'reconcile', reason: 'other' })).toBe(4);
    expect(
      h.events.filter(
        (event) => event['event'] === 'tau_mirror.reconcile_repository_failed' && event['projectId'] === 'bad/a',
      ),
    ).toStrictEqual([
      {
        event: 'tau_mirror.reconcile_repository_failed',
        scope: 'active',
        projectId: 'bad/a',
        reason: 'other',
        error: "projectId 'bad/a' is not a storable identifier",
      },
      expect.objectContaining({ projectId: 'bad/a' }),
    ]);
  });

  it('should leave repositories idle for more than 48 hours to the weekly full pass', async () => {
    const { h } = await copied();
    h.time.advance(3 * day);

    const active = await reconcile(h.context, 'active');
    const full = await reconcile(h.context, 'full');

    expect(active.repositories).toBe(0);
    expect(full.repositories).toBe(1);
  });
});
