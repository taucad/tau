/* eslint-disable @typescript-eslint/naming-convention -- Metric names use OTEL dot notation. */
import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { toPrometheusName } from '#prometheus.js';
import { TauMetrics } from '#registry.js';

describe('TauMetrics', () => {
  const metrics = Object.values(TauMetrics);

  it('should define all canonical metrics', () => {
    expect(metrics).toHaveLength(224);
  });

  /* Hosted Remote Storage DA2/OB2: the W14 catalogue's names, exported as the Prometheus series it lists. */
  it('should declare the git edge, admission, lease, hydrate and commit instruments by their catalogue names', () => {
    const exported = Object.fromEntries(
      [
        TauMetrics.syncRefusals,
        TauMetrics.gitAdmissions,
        TauMetrics.gitLeasesActive,
        TauMetrics.gitLeaseReservedBytes,
        TauMetrics.gitDiskFreeBytes,
        TauMetrics.gitHydrateBytes,
        TauMetrics.gitCommitAttempts,
        TauMetrics.gitCommitDuration,
        TauMetrics.gitRepositorySize,
        TauMetrics.gitHotProjectCommitRate,
        TauMetrics.gitHotProjectWriters,
      ].map((metric) => [toPrometheusName(metric.name, metric.type), { type: metric.type, unit: metric.unit }]),
    );
    expect(exported).toEqual({
      tau_sync_refusals_total: { type: 'counter', unit: '{refusal}' },
      tau_git_admissions_total: { type: 'counter', unit: '{admission}' },
      tau_git_leases_active: { type: 'upDownCounter', unit: '{lease}' },
      tau_git_lease_reserved_bytes: { type: 'gauge', unit: 'By' },
      tau_git_disk_free_bytes: { type: 'gauge', unit: 'By' },
      tau_git_hydrate_bytes: { type: 'histogram', unit: 'By' },
      tau_git_commit_attempts_total: { type: 'counter', unit: '{attempt}' },
      tau_git_commit_duration: { type: 'histogram', unit: 's' },
      tau_git_repository_size: { type: 'histogram', unit: 'By' },
      tau_git_hot_project_commit_rate: { type: 'gauge', unit: '{commit}/s' },
      tau_git_hot_project_writers: { type: 'gauge', unit: '{writer}' },
    });
  });

  /* W14 OB3: the storage accounting scheduler's series, exported as the catalogue (N43–N55) lists them. */
  it('should declare the storage accounting instruments by their catalogue names', () => {
    const exported = Object.fromEntries(
      [
        TauMetrics.storageUsageBytes,
        TauMetrics.storageUsageRepositories,
        TauMetrics.gitRepositorySizeDistribution,
        TauMetrics.gitRepositoryCeilingProximity,
        TauMetrics.storageQuotaOwners,
        TauMetrics.databaseConnections,
        TauMetrics.databaseConnectionBudget,
        TauMetrics.r2Requests,
        TauMetrics.r2StoredBytes,
        TauMetrics.r2Objects,
        TauMetrics.r2BandwidthBytes,
        TauMetrics.storageAccountingPasses,
        TauMetrics.storageAccountingLastSuccess,
      ].map((metric) => [toPrometheusName(metric.name, metric.type), { type: metric.type, unit: metric.unit }]),
    );
    expect(exported).toEqual({
      tau_storage_usage_bytes: { type: 'gauge', unit: 'By' },
      tau_storage_usage_repositories: { type: 'gauge', unit: '{repository}' },
      tau_git_repository_size_distribution: {
        type: 'gauge',
        unit: '{repository}',
      },
      tau_git_repository_ceiling_proximity: {
        type: 'gauge',
        unit: '{repository}',
      },
      tau_storage_quota_owners: { type: 'gauge', unit: '{owner}' },
      tau_db_connections: { type: 'gauge', unit: '{connection}' },
      tau_db_connection_budget: { type: 'gauge', unit: '{connection}' },
      tau_r2_requests: { type: 'gauge', unit: '{request}' },
      tau_r2_stored_bytes: { type: 'gauge', unit: 'By' },
      tau_r2_objects: { type: 'gauge', unit: '{object}' },
      tau_r2_bandwidth_bytes: { type: 'gauge', unit: 'By' },
      tau_storage_accounting_passes_total: { type: 'counter', unit: '{pass}' },
      tau_storage_accounting_last_success: { type: 'gauge', unit: 's' },
    });
  });

  /* Database connection audit R4: the client-side pool series the pooler panel and alerts read. */
  it('should declare the client-side pool instruments by the names the pooler rules read', () => {
    const exported = Object.fromEntries(
      [
        TauMetrics.databaseClientConnections,
        TauMetrics.databaseClientConnects,
        TauMetrics.databaseClientRefusals,
        TauMetrics.databasePoolerCapacity,
      ].map((metric) => [toPrometheusName(metric.name, metric.type), metric.type]),
    );
    expect(exported).toEqual({
      tau_db_client_connections: 'upDownCounter',
      tau_db_client_connects_total: 'counter',
      tau_db_client_refusals_total: 'counter',
      tau_db_pooler_capacity: 'gauge',
    });
    expect(TauMetrics.databaseClientConnections.attributes.shape['tau.db.pool'].options).toEqual([
      'request',
      'background',
    ]);
  });

  it('should export the session resolution counter with bounded attributes', () => {
    const metric = TauMetrics.authSessionResolutions;
    expect(toPrometheusName(metric.name, metric.type)).toBe('tau_auth_session_resolutions_total');
    expect(metric.attributes.shape.mode.options).toEqual(['cached', 'authoritative']);
    expect(metric.attributes.shape.credential.options).toEqual(['cookie', 'authorization', 'none']);
    expect(metric.attributes.shape.outcome.options).toEqual(['authenticated', 'unauthenticated', 'error']);
    expect(metric.attributes.shape.coalesced.options).toEqual(['true', 'false']);
  });

  it('should bound the R2 bucket label to roles, so a bucket name never becomes a label value', () => {
    const bucket = TauMetrics.r2StoredBytes.attributes.shape['tau.r2.bucket'];
    expect(bucket.options).toEqual(['public', 'private', 'downloads', 'dependencies', 'other']);
    expect(bucket.safeParse('tau-content-staging').success).toBe(false);
  });

  /* W13 Finding 8 / W14 OB6: the B2 copier's series, exactly as the catalogue and its rules name them. */
  it('should declare the B2 copier and reconciler instruments by their W13 catalogue names', () => {
    const mirror = Object.values(TauMetrics).filter((metric) => metric.name.startsWith('tau.mirror.'));
    expect(
      Object.fromEntries(mirror.map((metric) => [toPrometheusName(metric.name, metric.type), metric.type])),
    ).toEqual({
      tau_mirror_copy_lag_seconds: 'gauge',
      tau_mirror_copy_lag_generations: 'gauge',
      tau_mirror_backlog_repositories: 'gauge',
      tau_mirror_lfs_backlog_objects: 'gauge',
      tau_mirror_copy_delay_seconds: 'histogram',
      tau_mirror_rounds_total: 'counter',
      tau_mirror_objects_copied_total: 'counter',
      tau_mirror_bytes_copied_total: 'counter',
      tau_mirror_copy_failures_total: 'counter',
      tau_mirror_retention_extensions_total: 'counter',
      tau_mirror_retention_min_remaining_seconds: 'gauge',
      tau_mirror_retention_max_ahead_seconds: 'gauge',
      tau_mirror_destination_up: 'gauge',
      tau_mirror_reconcile_last_success_timestamp_seconds: 'gauge',
      tau_mirror_reconcile_missing_objects: 'gauge',
      tau_mirror_reconcile_hidden_versions: 'gauge',
      tau_mirror_destination_stored_bytes: 'gauge',
      tau_mirror_destination_object_versions: 'gauge',
      tau_mirror_drill_runs_total: 'counter',
      tau_mirror_drill_check_failures_total: 'counter',
      tau_mirror_drill_last_success_timestamp_seconds: 'gauge',
      tau_mirror_drill_duration_seconds: 'histogram',
      tau_mirror_drill_verified_bytes_total: 'counter',
    });
    // The copy's series name the destination; the drill's name the environment it read (W13 Finding 8).
    for (const metric of mirror) {
      expect(Object.keys(metric.attributes.shape)).toContain(
        metric.name.startsWith('tau.mirror.drill_') ? 'environment' : 'destination',
      );
    }
    expect(TauMetrics.mirrorDrillRuns.attributes.shape.outcome.options).toEqual(['pass', 'fail']);
    expect(TauMetrics.mirrorRounds.attributes.shape.outcome.options).toEqual([
      'copied',
      'noop',
      'failed',
      'tombstoned',
    ]);
  });

  /* Hosted Remote Storage DW1/DW2 with OB5: the route table, freeze and hold series by their catalogue names. */
  it('should declare the route table and freeze instruments by their catalogue names', () => {
    const exported = Object.fromEntries(
      [
        TauMetrics.gitRouteFrozen,
        TauMetrics.gitRouteFrozenOldest,
        TauMetrics.gitRouteHolds,
        TauMetrics.gitRouteHoldDuration,
        TauMetrics.gitRouteLookupDuration,
        TauMetrics.gitRequestStageDuration,
      ].map((metric) => [toPrometheusName(metric.name, metric.type), { type: metric.type, unit: metric.unit }]),
    );
    expect(exported).toEqual({
      tau_git_route_frozen: { type: 'gauge', unit: '{repository}' },
      tau_git_route_frozen_oldest: { type: 'gauge', unit: 's' },
      tau_git_route_holds_total: { type: 'counter', unit: '{request}' },
      tau_git_route_hold_duration: { type: 'histogram', unit: 's' },
      tau_git_route_lookup_duration: { type: 'histogram', unit: 's' },
      tau_git_request_stage_duration: { type: 'histogram', unit: 's' },
    });
  });

  it('should bound the route labels to enums, never a repository, owner or migration id', () => {
    for (const metric of [TauMetrics.gitRouteFrozen, TauMetrics.gitRouteFrozenOldest]) {
      expect(metric.attributes.safeParse({ 'tau.git.route.scope': 'repository' }).success).toBe(true);
      expect(metric.attributes.safeParse({ 'tau.git.route.scope': 'global' }).success).toBe(true);
      expect(metric.attributes.safeParse({ 'tau.git.route.scope': 'mig_1' }).success).toBe(false);
    }
    for (const metric of [TauMetrics.gitRouteHolds, TauMetrics.gitRouteHoldDuration]) {
      expect(Object.keys(metric.attributes.shape)).toEqual(['outcome']);
      expect(metric.attributes.safeParse({ outcome: 'released' }).success).toBe(true);
      expect(metric.attributes.safeParse({ outcome: 'timed_out' }).success).toBe(true);
      expect(metric.attributes.safeParse({ outcome: 'proj_1' }).success).toBe(false);
    }
    const lookup = (source: string): boolean =>
      TauMetrics.gitRouteLookupDuration.attributes.safeParse({ 'tau.git.route.source': source }).success;
    expect(lookup('cache')).toBe(true);
    expect(lookup('database')).toBe(true);
    expect(lookup('redis')).toBe(false);
    /* A hold is at most about 5 s, so its buckets end there; a lookup is a cache hit or one indexed read. */
    expect(TauMetrics.gitRouteHoldDuration.buckets.at(-1)).toBeGreaterThanOrEqual(5);
    expect(TauMetrics.gitRouteLookupDuration.buckets.at(0)).toBeLessThanOrEqual(0.0001);
  });

  /* Hosted Remote Storage DC2: the pack cache and the router's spill and membership series (W14 OB4 names). */
  it('should declare the pack cache and router instruments under the W14 catalogue names', () => {
    const exported = Object.fromEntries(
      [
        TauMetrics.gitCacheLookups,
        TauMetrics.gitCacheBytes,
        TauMetrics.gitCacheBudgetBytes,
        TauMetrics.gitCacheEvictions,
        TauMetrics.gitCacheEvictedBytes,
        TauMetrics.gitCacheFallbacks,
        TauMetrics.gitSpills,
        TauMetrics.gitMembers,
      ].map((metric) => [toPrometheusName(metric.name, metric.type), { type: metric.type, unit: metric.unit }]),
    );
    expect(exported).toEqual({
      tau_git_cache_lookups_total: { type: 'counter', unit: '{lookup}' },
      tau_git_cache_bytes: { type: 'gauge', unit: 'By' },
      tau_git_cache_budget_bytes: { type: 'gauge', unit: 'By' },
      tau_git_cache_evictions_total: { type: 'counter', unit: '{entry}' },
      tau_git_cache_evicted_bytes_total: { type: 'counter', unit: 'By' },
      tau_git_cache_fallbacks_total: { type: 'counter', unit: '{lease}' },
      tau_git_spills_total: { type: 'counter', unit: '{request}' },
      tau_git_members: { type: 'gauge', unit: '{member}' },
    });
    expect(TauMetrics.gitCacheLookups.attributes.safeParse({ result: 'proj_1' }).success).toBe(false);
    expect(TauMetrics.gitSpills.attributes.safeParse({ reason: 'admission' }).success).toBe(true);
    expect(TauMetrics.gitSpills.attributes.safeParse({ reason: 'start_wait' }).success).toBe(true);
    expect(TauMetrics.gitCacheFallbacks.attributes.safeParse({ reason: 'over_budget' }).success).toBe(true);
  });

  /* Hosted Remote Storage DC1: the grant, forward and receipt series between tau-api and tau-storage. */
  it('should declare the storage grant, forward and receipt instruments with bounded reasons', () => {
    const exported = Object.fromEntries(
      [
        TauMetrics.gitGrantsRejected,
        TauMetrics.gitForwardErrors,
        TauMetrics.gitReceipts,
        TauMetrics.gitSlowBodyAborts,
      ].map((metric) => [toPrometheusName(metric.name, metric.type), { type: metric.type, unit: metric.unit }]),
    );
    expect(exported).toEqual({
      tau_git_grants_rejected_total: { type: 'counter', unit: '{grant}' },
      tau_git_forward_errors_total: { type: 'counter', unit: '{request}' },
      tau_git_receipts_total: { type: 'counter', unit: '{receipt}' },
      tau_git_slow_body_aborts_total: { type: 'counter', unit: '{request}' },
    });
    for (const reason of ['unknown_kid', 'version', 'iat_skew', 'path', 'replay', 'signature']) {
      expect(TauMetrics.gitGrantsRejected.attributes.safeParse({ reason }).success).toBe(true);
    }
    expect(TauMetrics.gitGrantsRejected.attributes.safeParse({ reason: 'proj_1' }).success).toBe(false);
    for (const reason of ['grant_rejected', 'unreachable', 'timeout', 'aborted', 'malformed_response']) {
      expect(TauMetrics.gitForwardErrors.attributes.safeParse({ reason }).success).toBe(true);
    }
    for (const outcome of ['applied', 'duplicate', 'ledger_unavailable', 'manifest_mismatch', 'rejected', 'stale']) {
      expect(TauMetrics.gitReceipts.attributes.safeParse({ outcome }).success).toBe(true);
    }
    expect(TauMetrics.gitReceipts.attributes.safeParse({ outcome: 'rid_1' }).success).toBe(false);
  });

  it('should split retryable refusals out of error as busy on the sync edge', () => {
    expect(
      TauMetrics.syncOperations.attributes.safeParse({
        'tau.sync.operation': 'push',
        outcome: 'busy',
      }).success,
    ).toBe(true);
    expect(
      TauMetrics.syncOperationDuration.attributes.safeParse({
        'tau.sync.operation': 'push',
        outcome: 'busy',
        'tau.git.execution': 'forwarded',
        'tau.git.affinity': 'rendezvous',
      }).success,
    ).toBe(true);
  });

  it('should label sync request latency by where git ran and how tau-storage was chosen, from enums alone', () => {
    const latency = (execution: string, affinity: string): boolean =>
      TauMetrics.syncOperationDuration.attributes.safeParse({
        'tau.sync.operation': 'push',
        outcome: 'ok',
        'tau.git.execution': execution,
        'tau.git.affinity': affinity,
      }).success;
    expect(latency('in_process', 'off')).toBe(true);
    expect(latency('forwarded', 'off')).toBe(true);
    expect(latency('forwarded', 'rendezvous')).toBe(true);
    expect(latency('storage-1', 'off')).toBe(false);
    expect(latency('forwarded', 'member-2')).toBe(false);
    expect(
      TauMetrics.syncOperationDuration.attributes.safeParse({ 'tau.sync.operation': 'push', outcome: 'ok' }).success,
    ).toBe(false);
  });

  it('should resolve the 3–5 s server push band and the 3–30 s client save band', () => {
    expect(TauMetrics.syncOperationDuration.buckets).toEqual([0.05, 0.1, 0.25, 0.5, 1, 2, 3, 4, 5, 10, 30, 60, 120]);
    expect(TauMetrics.syncClientLag.buckets).toEqual([
      0.5, 1, 2, 3, 4, 5, 7.5, 10, 15, 20, 30, 60, 120, 300, 900, 3600,
    ]);
    expect(TauMetrics.syncClientAttemptDuration.buckets).toEqual([
      0.1, 0.25, 0.5, 1, 2, 3, 4, 5, 7.5, 10, 15, 20, 30, 60, 120, 300, 900,
    ]);
  });

  it('should label client attempt durations as the attempt counter does', () => {
    expect(TauMetrics.syncClientAttemptDuration).toMatchObject({
      name: 'tau.sync.client.attempt.duration',
      type: 'histogram',
      unit: 's',
    });
    expect(Object.keys(TauMetrics.syncClientAttemptDuration.attributes.shape)).toEqual(
      Object.keys(TauMetrics.syncClientAttempts.attributes.shape),
    );
    const attempt = (outcome: string): boolean =>
      TauMetrics.syncClientAttemptDuration.attributes.safeParse({
        direction: 'push',
        outcome,
        'agent.placement': 'browser',
      }).success;
    expect(attempt('retry')).toBe(true);
    expect(attempt('proj_1')).toBe(false);
  });

  /* Load-path audit: an open's hydrate, which the pull attempt settles before. */
  it('should label client large-object fetches by placement, cache state and source only', () => {
    expect(TauMetrics.syncClientLfsDuration).toMatchObject({ name: 'tau.sync.client.lfs.duration', unit: 's' });
    expect(TauMetrics.syncClientLfsDuration.buckets).toEqual([0.5, 1, 2, 3, 5, 7.5, 10, 15, 20, 30, 60, 120, 300, 900]);
    expect(
      TauMetrics.syncClientLfsDuration.attributes.safeParse({ 'agent.placement': 'browser', cache: 'cold' }).success,
    ).toBe(true);
    expect(
      TauMetrics.syncClientLfsDuration.attributes.safeParse({ 'agent.placement': 'browser', cache: 'warm' }).success,
    ).toBe(false);
    for (const metric of [TauMetrics.syncClientLfsObjects, TauMetrics.syncClientLfsBytes]) {
      expect(metric.attributes.safeParse({ 'agent.placement': 'desktop', source: 'local' }).success).toBe(true);
      expect(metric.attributes.safeParse({ 'agent.placement': 'desktop', source: 'proj_1' }).success).toBe(false);
    }
  });

  /* A hosted open's worker spans: a closed stage and a closed span name, never a path or id. */
  it('should label worker span totals by stage and span name only', () => {
    expect(TauMetrics.projectOpenSpanDuration).toMatchObject({ name: 'tau.project.open.span.duration', unit: 's' });
    expect(
      TauMetrics.projectOpenSpanDuration.attributes.safeParse({ stage: 'lfs_fetch', span: 'lfs.store' }).success,
    ).toBe(true);
    expect(
      TauMetrics.projectOpenSpanDuration.attributes.safeParse({ stage: 'fully_fetched', span: 'records.project' })
        .success,
    ).toBe(true);
    expect(
      TauMetrics.projectOpenSpanDuration.attributes.safeParse({ stage: 'lfs_fetch', span: 'models/a.step' }).success,
    ).toBe(false);
    expect(TauMetrics.projectOpenSpanDuration.attributes.safeParse({ stage: 'open', span: 'lfs.store' }).success).toBe(
      false,
    );
  });

  /* STO-25: a hosted project's open, by phase and by whether it fetched from the network. */
  it('should label project opens by phase and cache state only', () => {
    expect(TauMetrics.projectOpenDuration).toMatchObject({ name: 'tau.project.open.duration', unit: 's' });
    expect(TauMetrics.projectOpenDuration.buckets).toContain(5);
    expect(TauMetrics.projectOpenDuration.attributes.safeParse({ phase: 'first_view', cache: 'cold' }).success).toBe(
      true,
    );
    expect(TauMetrics.projectOpenDuration.attributes.safeParse({ phase: 'fully_fetched', cache: 'warm' }).success).toBe(
      true,
    );
    expect(
      TauMetrics.projectOpenDuration.attributes.safeParse({ phase: 'model_rendered', cache: 'warm' }).success,
    ).toBe(true);
    expect(TauMetrics.projectOpenDuration.attributes.safeParse({ phase: 'first_view', cache: 'partial' }).success).toBe(
      false,
    );
    expect(TauMetrics.projectOpenDuration.attributes.safeParse({ phase: 'proj_1', cache: 'cold' }).success).toBe(false);
    expect(
      TauMetrics.projectOpenDuration.attributes.safeParse({
        phase: 'fully_fetched',
        cache: 'cold',
        'tau.lfs.transport': 'files',
      }).success,
    ).toBe(true);
    expect(
      TauMetrics.syncClientLfsDuration.attributes.safeParse({
        'agent.placement': 'browser',
        cache: 'cold',
        'tau.lfs.transport': 'files.taucad.dev',
      }).success,
    ).toBe(false);
  });

  it('should bound a refusal to a declared code, never a free-form one', () => {
    const refusal = (code: string): boolean =>
      TauMetrics.syncRefusals.attributes.safeParse({
        'tau.sync.operation': 'push',
        'tau.sync.refusal.code': code,
        'http.response.status_code': 503,
      }).success;
    expect(refusal('GIT_LEASE_OWNER_BUSY')).toBe(true);
    expect(refusal('GIT_PUSH_RACE_LOST')).toBe(true);
    expect(refusal('other')).toBe(true);
    expect(refusal('GIT_SOMETHING_NEW')).toBe(false);
  });

  /* Cloud backup admission D12 (R3-1): hook codes have their own counter, bounded to declared codes. */
  it('should count hook refusals by declared code, first backup and client rules, never a free-form value', () => {
    const hookRefusal = (code: string, firstBackup = 'true', clientRules = 'none'): boolean =>
      TauMetrics.syncHookRefusals.attributes.safeParse({
        'tau.sync.refusal.code': code,
        'tau.sync.first_backup': firstBackup,
        'tau.sync.client_rules': clientRules,
      }).success;
    expect(toPrometheusName(TauMetrics.syncHookRefusals.name, TauMetrics.syncHookRefusals.type)).toBe(
      'tau_sync_hook_refusals_total',
    );
    expect(hookRefusal('GIT_PUSH_FILE_TOO_LARGE')).toBe(true);
    expect(hookRefusal('GIT_PUSH_RECORD_UNREADABLE', 'unknown')).toBe(true);
    expect(hookRefusal('unknown', 'false', 'current')).toBe(true);
    expect(hookRefusal('other', 'true', 'older')).toBe(true);
    expect(hookRefusal('GIT_LEASE_OWNER_BUSY')).toBe(false);
    expect(hookRefusal('GIT_PUSH_FILE_TOO_LARGE', 'yes')).toBe(false);
    expect(hookRefusal('GIT_PUSH_FILE_TOO_LARGE', 'true', '2')).toBe(false);
  });

  it('should label the hot-project gauges by rank alone, never by project or owner', () => {
    for (const metric of [TauMetrics.gitHotProjectCommitRate, TauMetrics.gitHotProjectWriters]) {
      expect(Object.keys(metric.attributes.shape)).toEqual(['rank']);
      expect(metric.attributes.safeParse({ rank: '1' }).success).toBe(true);
      expect(metric.attributes.safeParse({ rank: '10' }).success).toBe(true);
      expect(metric.attributes.safeParse({ rank: '11' }).success).toBe(false);
      expect(metric.attributes.safeParse({ rank: 'proj_123' }).success).toBe(false);
    }
  });

  it('should bound admission, hydrate and commit labels to enums', () => {
    expect(
      TauMetrics.gitAdmissions.attributes.safeParse({
        'tau.git.operation': 'receive_pack',
        outcome: 'owner_busy',
      }).success,
    ).toBe(true);
    expect(
      TauMetrics.gitAdmissions.attributes.safeParse({
        'tau.git.operation': 'receive_pack',
        outcome: 'proj_1',
      }).success,
    ).toBe(false);
    expect(
      TauMetrics.gitHydrateBytes.attributes.safeParse({
        'tau.git.hydrate.source': 'object_store',
      }).success,
    ).toBe(true);
    expect(
      TauMetrics.gitCommitAttempts.attributes.safeParse({
        outcome: 'lost_race',
        'tau.git.commit.kind': 'push',
      }).success,
    ).toBe(true);
    expect(
      TauMetrics.gitCommitDuration.attributes.safeParse({
        'tau.git.commit.phase': 'total',
        'tau.git.commit.kind': 'push',
      }).success,
    ).toBe(true);
    /* Push-latency Task 1: each commitLease phase is a series, and the buckets resolve where commits land. */
    expect(
      ['prepare', 'compaction', 'hash', 'object_puts', 'manifest_write', 'manifest_read'].map(
        (phase) =>
          TauMetrics.gitCommitDuration.attributes.safeParse({
            'tau.git.commit.phase': phase,
            'tau.git.commit.kind': 'push',
          }).success,
      ),
    ).toStrictEqual([true, true, true, true, true, true]);
    expect(TauMetrics.gitCommitDuration.buckets.filter((bound) => bound >= 0.25 && bound <= 5)).toStrictEqual([
      0.25, 0.5, 0.75, 1, 1.5, 2, 2.5, 3, 4, 5,
    ]);
    expect(Object.keys(TauMetrics.gitRepositorySize.attributes.shape)).toEqual([]);
    expect(TauMetrics.gitRepositorySize.buckets.at(0)).toBe(64 * 1024);
    expect(TauMetrics.gitRepositorySize.buckets.at(-1)).toBe(1024 ** 3);
  });

  it('should bound funded-operation telemetry to content-free dimensions', () => {
    expect(
      TauMetrics.billingFundedOperationRecoveries.attributes.safeParse({
        'deployment.environment': 'preview-123',
        'tau.billing.capacity_pool': 'primary',
        'tau.billing.recovery.outcome': 'resolved',
      }).success,
    ).toBe(false);
    expect(
      TauMetrics.billingFundedOperationDenials.attributes.safeParse({
        'deployment.environment': 'prod-us',
        'tau.billing.capacity_pool': 'helper',
        'tau.billing.denial.reason': 'operator_route_paused',
      }).success,
    ).toBe(true);
    expect(
      TauMetrics.billingFundedOperationDenials.attributes.safeParse({
        'deployment.environment': 'prod-us',
        'tau.billing.capacity_pool': 'helper',
        'tau.billing.denial.reason': 'supplier_route_paused',
      }).success,
    ).toBe(false);
    expect(
      TauMetrics.billingFundedOperationTerminals.attributes.safeParse({
        'deployment.environment': 'development',
        'tau.billing.capacity_pool': 'primary',
        'tau.billing.terminal.kind': 'final_usage',
        'tau.billing.terminal.incomplete_reason': 'max_output_tokens',
      }).success,
    ).toBe(true);
    expect(
      TauMetrics.billingFundedOperationTerminals.attributes.safeParse({
        'deployment.environment': 'development',
        'tau.billing.capacity_pool': 'primary',
        'tau.billing.terminal.kind': 'final_usage',
        'tau.billing.terminal.incomplete_reason': 'provider supplied text',
      }).success,
    ).toBe(false);
    expect(
      TauMetrics.billingFundedOperationCurrent.attributes.safeParse({
        'deployment.environment': 'prod-us',
        'tau.billing.capacity_pool': 'primary',
        'tau.billing.pending.state': 'due',
      }).success,
    ).toBe(true);
    expect(
      TauMetrics.billingFundedOperationRecoveryBatchDuration.attributes.safeParse({
        'deployment.environment': 'prod-us',
        'tau.billing.capacity_pool': 'primary',
        'tau.billing.recovery.batch.outcome': 'provider supplied text',
      }).success,
    ).toBe(false);
  });

  it('should meter supplier cost per call with the same model and provider labels as the customer charge', () => {
    expect(TauMetrics.billingSupplierCostPicoUsd).toMatchObject({
      name: 'tau.billing.supplier_cost_picousd',
      unit: '{picousd}',
      type: 'counter',
    });
    expect(Object.keys(TauMetrics.billingSupplierCostPicoUsd.attributes.shape).sort()).toEqual([
      'deployment.environment',
      'gen_ai.provider.name',
      'gen_ai.request.model',
    ]);
    const chargeLabels = Object.keys(TauMetrics.genAiCost.attributes.shape);
    expect(chargeLabels).toEqual(expect.arrayContaining(['gen_ai.request.model', 'gen_ai.provider.name']));
    expect(
      TauMetrics.billingSupplierCostPicoUsd.attributes.safeParse({
        'gen_ai.request.model': 'model-a',
        'gen_ai.provider.name': 'provider-a',
        'deployment.environment': 'preview-123',
      }).success,
    ).toBe(false);
  });

  it('should count unpriced operations by environment, provider, sku and a bounded reason', () => {
    expect(TauMetrics.billingSupplierUnpricedOperations).toMatchObject({
      name: 'tau.billing.supplier_unpriced_operations',
      unit: '{operation}',
      type: 'gauge',
    });
    expect(Object.keys(TauMetrics.billingSupplierUnpricedOperations.attributes.shape).sort()).toEqual([
      'deployment.environment',
      'gen_ai.provider.name',
      'tau.billing.sku',
      'tau.billing.unpriced.reason',
    ]);
    for (const reason of ['missing_rate', 'dimension_mismatch', 'absorbed']) {
      expect(
        TauMetrics.billingSupplierUnpricedOperations.attributes.safeParse({
          'deployment.environment': 'staging',
          'gen_ai.provider.name': 'provider-a',
          'tau.billing.sku': 'model:route-a',
          'tau.billing.unpriced.reason': reason,
        }).success,
      ).toBe(true);
    }
    expect(
      TauMetrics.billingSupplierUnpricedOperations.attributes.safeParse({
        'deployment.environment': 'staging',
        'gen_ai.provider.name': 'provider-a',
        'tau.billing.sku': 'model:route-a',
        'tau.billing.unpriced.reason': 'provider supplied text',
      }).success,
    ).toBe(false);
  });

  it('should report open financial cases and the oldest open case age per kind and a true or false attribution', () => {
    expect(TauMetrics.billingOpenFinancialCases).toMatchObject({
      name: 'tau.billing.open_financial_cases',
      unit: '{case}',
      type: 'gauge',
    });
    expect(TauMetrics.billingOpenFinancialCaseAge).toMatchObject({
      name: 'tau.billing.open_financial_case_age_seconds',
      unit: 's',
      type: 'gauge',
    });
    expect(toPrometheusName(TauMetrics.billingOpenFinancialCases.name, 'gauge')).toBe(
      'tau_billing_open_financial_cases',
    );
    expect(toPrometheusName(TauMetrics.billingOpenFinancialCaseAge.name, 'gauge')).toBe(
      'tau_billing_open_financial_case_age_seconds',
    );
    for (const gauge of [TauMetrics.billingOpenFinancialCases, TauMetrics.billingOpenFinancialCaseAge]) {
      expect(Object.keys(gauge.attributes.shape).sort()).toEqual(['attributed', 'kind']);
      for (const attributed of ['true', 'false']) {
        expect(gauge.attributes.safeParse({ kind: 'missing_local_payment', attributed }).success).toBe(true);
      }
      expect(gauge.attributes.safeParse({ kind: 'missing_local_payment', attributed: 'unknown' }).success).toBe(false);
    }
  });

  it('should report accounts by entitlement lifecycle kind and the oldest waiting one', () => {
    expect(TauMetrics.billingEntitlementLifecycle).toMatchObject({
      name: 'tau.billing.entitlement_lifecycle',
      unit: '{account}',
      type: 'gauge',
    });
    expect(toPrometheusName(TauMetrics.billingEntitlementLifecycleAge.name, 'gauge')).toBe(
      'tau_billing_entitlement_lifecycle_age_seconds',
    );
    expect(
      TauMetrics.billingEntitlementLifecycleAge.attributes.safeParse({
        kind: 'rollover',
      }).success,
    ).toBe(true);
    expect(
      TauMetrics.billingEntitlementLifecycleAge.attributes.safeParse({
        kind: 'active',
      }).success,
    ).toBe(false);
  });

  it("should report Stripe sources in attention and the oldest one's age per source type and parked outcome", () => {
    expect(TauMetrics.billingStripeSourceAttention).toMatchObject({
      name: 'tau.billing.stripe_source_attention',
      unit: '{source}',
      type: 'gauge',
    });
    expect(TauMetrics.billingStripeSourceAttentionAge).toMatchObject({
      name: 'tau.billing.stripe_source_attention_age_seconds',
      unit: 's',
      type: 'gauge',
    });
    expect(toPrometheusName(TauMetrics.billingStripeSourceAttention.name, 'gauge')).toBe(
      'tau_billing_stripe_source_attention',
    );
    expect(toPrometheusName(TauMetrics.billingStripeSourceAttentionAge.name, 'gauge')).toBe(
      'tau_billing_stripe_source_attention_age_seconds',
    );
    for (const gauge of [TauMetrics.billingStripeSourceAttention, TauMetrics.billingStripeSourceAttentionAge]) {
      expect(Object.keys(gauge.attributes.shape).sort()).toEqual(['outcome', 'source_type']);
      for (const outcome of ['waiting', 'attention', 'error']) {
        expect(gauge.attributes.safeParse({ source_type: 'invoice', outcome }).success).toBe(true);
      }
      expect(gauge.attributes.safeParse({ source_type: 'invoice', outcome: 'settled' }).success).toBe(false);
    }
  });

  it('should expose the WebSocket upgrade-rejection counter with a bounded label set', () => {
    expect(TauMetrics.wsUpgradeRejections.name).toBe('ws.upgrade.rejections');
    expect(TauMetrics.wsUpgradeRejections.type).toBe('counter');
    expect(TauMetrics.wsUpgradeRejections.unit).toBe('{connection}');
    expect(
      TauMetrics.wsUpgradeRejections.attributes.safeParse({ 'ws.gateway': 'hosts', reason: 'user-123' }).success,
    ).toBe(false);
    expect(
      TauMetrics.wsDisconnections.attributes.safeParse({ 'ws.gateway': 'hosts', 'ws.close.reason': 'transport close' })
        .success,
    ).toBe(false);
  });

  it('should expose the tool-result offload counter with the canonical OTEL name', () => {
    expect(TauMetrics.chatToolResultOffloaded.name).toBe('chat.tool_result.offloads');
    expect(TauMetrics.chatToolResultOffloaded.type).toBe('counter');
  });

  it('should expose the tool-result media preservation counter with the canonical OTEL name', () => {
    expect(TauMetrics.chatToolResultMediaPreserved.name).toBe('chat.tool_result.media_preservations');
    expect(TauMetrics.chatToolResultMediaPreserved.type).toBe('counter');
    expect(TauMetrics.chatToolResultMediaPreserved.unit).toBe('{preservation}');
  });

  /* R9: the former server-side agent loop's metrics have no emitter on the Pi host. Safeguards and compactions moved to
   * client-reported `tau.agent.*` successors; tool calls are `tau.agent.tool_calls`; the rest had no consumer. */
  it.each([
    'genAiToolInvocations',
    'genAiToolDuration',
    'genAiAgentIterations',
    'genAiAgentSafeguardInterventions',
    'genAiInterruptRecoveryReminders',
    'genAiContextCompactionDecisions',
    'genAiToolInputRepairs',
  ])('should not declare %s, which nothing emits', (key) => {
    expect(Object.keys(TauMetrics)).not.toContain(key);
  });

  it('should declare the client-reported safeguard and compaction successors with bounded labels', () => {
    expect(TauMetrics.agentSafeguardInterventions.name).toBe('tau.agent.safeguard_interventions');
    expect(TauMetrics.agentCompactions.name).toBe('tau.agent.compactions');
    expect(
      TauMetrics.agentSafeguardInterventions.attributes.safeParse({
        'agent.id': 'tau',
        'safeguard.pattern': 'ping_pong',
        'safeguard.action': 'nudge',
      }).success,
    ).toBe(true);
    expect(
      TauMetrics.agentCompactions.attributes.safeParse({
        'agent.id': 'tau',
        'compaction.lane': 'nightly',
        'compaction.tier': 'summarization',
        'compaction.outcome': 'generated',
      }).success,
    ).toBe(false);
  });

  it('should declare the client-reported prefix-break counters with bounded labels', () => {
    expect(TauMetrics.agentPrefixBreaks.name).toBe('tau.agent.prefix_breaks');
    expect(TauMetrics.agentReasoningOmittedBlocks.name).toBe('tau.agent.reasoning_omitted_blocks');
    const labels = {
      'agent.id': 'tau',
      'prefix_break.cause': 'unsanctioned',
      'gen_ai.provider.name': 'anthropic',
      'tau.prompt_cache.outcome': 'miss',
    };
    expect(TauMetrics.agentPrefixBreaks.attributes.safeParse(labels).success).toBe(true);
    expect(
      TauMetrics.agentPrefixBreaks.attributes.safeParse({ ...labels, 'prefix_break.cause': 'cosmic-ray' }).success,
    ).toBe(false);
    expect(
      TauMetrics.agentPrefixBreaks.attributes.safeParse({ ...labels, 'gen_ai.provider.name': 'acme' }).success,
    ).toBe(false);
    expect(
      TauMetrics.agentPrefixBreaks.attributes.safeParse({ ...labels, 'tau.prompt_cache.outcome': 'warm' }).success,
    ).toBe(false);
    expect(
      TauMetrics.agentReasoningOmittedBlocks.attributes.safeParse({ 'agent.id': 'tau', 'prefix_break.cause': 'tools' })
        .success,
    ).toBe(true);
  });

  it('should declare the undelivered-export counter by agent, placement and outcome', () => {
    expect(TauMetrics.agentUndeliveredExports.name).toBe('tau.agent.undelivered_exports');
    expect(TauMetrics.agentUndeliveredExports.type).toBe('counter');
    const labels = { 'agent.id': 'tau', 'agent.placement': 'browser', outcome: 'completed' };
    expect(TauMetrics.agentUndeliveredExports.attributes.safeParse(labels).success).toBe(true);
    expect(
      TauMetrics.agentUndeliveredExports.attributes.safeParse({ ...labels, 'agent.placement': 'moon' }).success,
    ).toBe(false);
  });

  it('should declare the tool-result delivery and admission-phase instruments with bounded labels (B4, C3)', () => {
    expect(TauMetrics.agentToolResults.name).toBe('tau.agent.tool_results');
    expect(TauMetrics.agentToolResultDelay.unit).toBe('s');
    expect(TauMetrics.agentAdmissionDelay.unit).toBe('s');
    const phase = {
      'agent.id': 'tau',
      'agent.placement': 'browser',
      phase: 'host',
      'host.start': 'warm',
      'chat.state': 'unreported',
      'deployment.refetched': 'true',
    };
    expect(TauMetrics.agentAdmissionDelay.attributes.safeParse(phase).success).toBe(true);
    expect(TauMetrics.agentAdmissionDelay.attributes.safeParse({ ...phase, phase: 'model' }).success).toBe(false);
    expect(
      TauMetrics.agentToolResults.attributes.safeParse({
        'agent.id': 'tau',
        'agent.placement': 'browser',
        delivery: 'lost',
      }).success,
    ).toBe(false);
  });

  it('should expose the prompt-section-size histogram with the canonical OTEL name', () => {
    expect(TauMetrics.genAiPromptSectionSize.name).toBe('gen_ai.prompt.section.size');
    expect(TauMetrics.genAiPromptSectionSize.type).toBe('histogram');
    expect(TauMetrics.genAiPromptSectionSize.unit).toBe('By');
    expect(TauMetrics.genAiPromptSectionSize.buckets.length).toBeGreaterThan(0);
  });

  it('should expose context-budget metrics with canonical OTEL names', () => {
    expect(TauMetrics.genAiContextBudgetTokens.name).toBe('gen_ai.context_budget.tokens');
    expect(TauMetrics.genAiContextBudgetTokens.type).toBe('histogram');
  });

  it('should bound agent context labels to the ingest vocabularies', () => {
    expect(
      TauMetrics.agentEvaluations.attributes.safeParse({
        'agent.id': 'tau',
        'kernel.id': 'replicad',
        'evaluation.class': 'api_misuse',
      }).success,
    ).toBe(true);
    expect(
      TauMetrics.agentReferenceLookups.attributes.safeParse({
        'agent.id': 'codex',
        'kernel.id': 'my-kernel',
        'lookup.outcome': 'ok',
      }).success,
    ).toBe(false);
    expect(
      TauMetrics.agentToolCalls.attributes.safeParse({
        'agent.id': 'codex',
        'tool.kind': 'execute',
        'tool.name': 'Bash',
        status: 'completed',
      }).success,
    ).toBe(false);
    expect(TauMetrics.agentTurns.attributes.shape).toHaveProperty(['kernel.id']);
    expect(TauMetrics.agentErrors.attributes.shape).not.toHaveProperty(['kernel.id']);
  });

  /* Tau Agent observability T14: evidence health is counts and bounded codes, never a receipt, trace, project or account. */
  it('should declare the agent-evidence instruments with label sets of enums alone', () => {
    const series = [
      TauMetrics.agentEvidenceAdmissions,
      TauMetrics.agentEvidenceDeliveries,
      TauMetrics.agentEvidenceSuperseded,
      TauMetrics.agentEvidenceBacklogRows,
      TauMetrics.agentEvidenceBacklogHeldBytes,
      TauMetrics.agentEvidenceErasureTraces,
      TauMetrics.agentEvidenceLifecycleRecords,
      TauMetrics.agentEvidencePasses,
      TauMetrics.agentEvidenceScores,
      TauMetrics.agentEvidenceSettlements,
      TauMetrics.agentEvidenceLangfuseUnits,
    ];
    expect(
      Object.fromEntries(series.map((metric) => [toPrometheusName(metric.name, metric.type), metric.type])),
    ).toEqual({
      tau_agent_evidence_admissions_total: 'counter',
      tau_agent_evidence_deliveries_total: 'counter',
      tau_agent_evidence_superseded_receipts_total: 'counter',
      tau_agent_evidence_backlog_rows: 'gauge',
      tau_agent_evidence_backlog_held_bytes: 'gauge',
      tau_agent_evidence_erasure_traces_total: 'counter',
      tau_agent_evidence_lifecycle_records_total: 'counter',
      tau_agent_evidence_passes_total: 'counter',
      tau_agent_evidence_scores_total: 'counter',
      tau_agent_evidence_settlements_total: 'counter',
      tau_agent_evidence_langfuse_units_total: 'counter',
    });
    for (const metric of series) {
      for (const label of Object.values(metric.attributes.shape)) {
        expect(label).toBeInstanceOf(z.ZodEnum);
      }
    }
    expect(
      TauMetrics.agentEvidenceAdmissions.attributes.safeParse({
        'tau.agent_evidence.authority': 'host',
        'tau.agent_evidence.plane': 'content',
        outcome: 'fenced',
      }).success,
    ).toBe(true);
    expect(TauMetrics.agentEvidenceDeliveries.attributes.safeParse({ outcome: 'http-503' }).success).toBe(false);
    /* A generation waits for its settlement, which is merged into it or, after it went, settled late (LW4). */
    expect(TauMetrics.agentEvidenceDeliveries.attributes.safeParse({ outcome: 'held' }).success).toBe(true);
    for (const reason of ['merged', 'late'] as const) {
      expect(TauMetrics.agentEvidenceSuperseded.attributes.safeParse({ reason }).success).toBe(true);
    }
    for (const outcome of ['merged', 'late', 'unsettled'] as const) {
      expect(TauMetrics.agentEvidenceSettlements.attributes.safeParse({ outcome }).success).toBe(true);
    }
    expect(TauMetrics.agentEvidenceSettlements.attributes.safeParse({ outcome: 'sent' }).success).toBe(false);
    /* A score write names its score, whether its config was set, and its outcome; never the trace or the config id (LW7). */
    const score = { 'tau.agent_evidence.score': 'user-rating', 'tau.agent_evidence.score_configured': 'false' };
    expect(TauMetrics.agentEvidenceScores.attributes.safeParse({ ...score, outcome: 'accepted' }).success).toBe(true);
    /* A score without a config id is still written, so nothing is held. */
    expect(TauMetrics.agentEvidenceScores.attributes.safeParse({ ...score, outcome: 'held' }).success).toBe(false);
    expect(
      TauMetrics.agentEvidenceScores.attributes.safeParse({
        ...score,
        'tau.agent_evidence.score': 'reply-quality',
        outcome: 'accepted',
      }).success,
    ).toBe(false);
  });

  /* Langfuse blueprint LW24 (ruling 13): Hobby's 50k units are traces, observations and scores, counted by kind only. */
  it('should count the Langfuse units Tau writes by kind alone', () => {
    const units = TauMetrics.agentEvidenceLangfuseUnits;

    expect(units.attributes.shape.kind.options).toEqual(['trace', 'observation', 'score']);
    expect(Object.keys(units.attributes.shape)).toEqual(['kind']);
    expect(units.unit).toBe('{unit}');
  });

  it('should use lowercase dot-delimited names for all metrics', () => {
    for (const metric of metrics) {
      expect(metric.name).toMatch(/^[a-z][\d._a-z]*$/);
    }
  });

  it('should have non-empty descriptions for all metrics', () => {
    for (const metric of metrics) {
      expect(metric.description.length).toBeGreaterThan(0);
    }
  });

  it('should not use .total suffix on counter names (OTEL semconv violation)', () => {
    const counters = metrics.filter((m) => m.type === 'counter');
    for (const counter of counters) {
      expect(counter.name).not.toMatch(/\.total$/);
    }
  });

  it('should use pluralized names or mass nouns for counters', () => {
    const counters = metrics.filter((m) => m.type === 'counter');
    // `copied`: W13's catalogue fixes `tau_mirror_{objects,bytes}_copied_total` (W14 OB6).
    // `rejected`: the W14 catalogue's `tau_git_grants_rejected_total` (Hosted Remote Storage DC1, OB4).
    // `usage`, `missing`, `attention`, `reuse`, `dropped`, `unavailable`, `partial`: Runtime Observability package §1
    // fixes `tau.runtime.{kernel_usage,facts_missing,job_attention,reuse}` and `tau.telemetry.{client.dropped,
    // spans.dropped,ingest.unavailable,ingest.partial}`; dashboards and named views use those names.
    const validSuffixes =
      /s$|cost$|microusd$|picousd$|flagged$|copied$|rejected$|usage$|missing$|attention$|reuse$|dropped$|unavailable$|partial$/;
    for (const counter of counters) {
      // A `_by_<dimension>` tail names the breakdown, not the counted thing: `operations_by_release`.
      const lastSegment = (counter.name.split('.').at(-1) ?? '').replace(/_by_\w+$/u, '');
      expect(lastSegment).toMatch(validSuffixes);
    }
  });

  it('should provide buckets only for histogram metrics', () => {
    for (const metric of metrics) {
      if (metric.type === 'histogram') {
        expect(metric.buckets).toBeDefined();
        expect(metric.buckets.length).toBeGreaterThan(0);
      } else {
        expect(metric.buckets).toBeUndefined();
      }
    }
  });

  it('should bound the gateway latency and turn-step cache labels and see a cold re-prefill past 10 s', () => {
    expect(TauMetrics.llmTurnStepCacheOutcomes.attributes.shape['tau.turn.gap'].options).toEqual([
      'first_turn',
      'lt_5m',
      '5m_60m',
      'gt_60m',
      'unknown',
    ]);
    expect(
      TauMetrics.llmTurnStepCacheOutcomes.attributes.shape['gen_ai.provider.name'].safeParse('proj_1').success,
    ).toBe(false);
    expect(TauMetrics.llmTurnStepCacheTokens.attributes.shape['gen_ai.token.type'].options).toContain('cache_write_1h');
    expect(TauMetrics.genAiTimeToFirstToken.buckets.at(-1)).toBeGreaterThanOrEqual(60);
    expect(TauMetrics.llmGatewayRequestSize.buckets.at(-1)).toBe(64 * 1024 * 1024);
  });
});
