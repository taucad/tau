import { describe, expect, it, vi } from 'vitest';
import { createWorkspaceTelemetry, workspaceEventName } from '#utils/workspace-telemetry.utils.js';
import type { WorkspaceAnalytics, WorkspaceTelemetry } from '#utils/workspace-telemetry.utils.js';
import { exampleId } from '@taucad/ids/testing';
import { workspaceIdSchema } from '@taucad/project-core/workspace-id';
import { operationIdSchema } from '@taucad/project-core/operation-id';

const workspaceAbc = exampleId(workspaceIdSchema, 'wsp_abc');
const workspaceXyz = exampleId(workspaceIdSchema, 'wsp_xyz');
const workspaceOld = exampleId(workspaceIdSchema, 'wsp_old');
const workspaceNew = exampleId(workspaceIdSchema, 'wsp_new');
const operationAbc = exampleId(operationIdSchema, 'req_abc');
const workspaceX = exampleId(workspaceIdSchema, 'wsp_X');
const workspaceLowerX = exampleId(workspaceIdSchema, 'wsp_x');

const buildWorkspaceTelemetry = (analytics: WorkspaceAnalytics): WorkspaceTelemetry =>
  createWorkspaceTelemetry({ analytics, reportFailure: vi.fn() });

const makeAnalyticsStub = () => {
  const capture = vi.fn();
  return {
    analytics: { capture } satisfies WorkspaceAnalytics,
    capture,
  };
};

describe('createWorkspaceTelemetry', () => {
  it('emits workspace.created with the workspace identity', () => {
    const { analytics, capture } = makeAnalyticsStub();
    const telemetry = buildWorkspaceTelemetry(analytics);

    telemetry.workspaceCreated({ workspaceId: workspaceAbc });

    expect(capture).toHaveBeenCalledWith(workspaceEventName.created, {
      workspaceId: workspaceAbc,
    });
  });

  it('emits workspace.connected', () => {
    const { analytics, capture } = makeAnalyticsStub();
    buildWorkspaceTelemetry(analytics).workspaceConnected({ workspaceId: workspaceXyz });
    expect(capture).toHaveBeenCalledWith(workspaceEventName.connected, { workspaceId: workspaceXyz });
  });

  it('emits workspace.swap with previous + next ids', () => {
    const { analytics, capture } = makeAnalyticsStub();
    buildWorkspaceTelemetry(analytics).workspaceSwap({
      previousWorkspaceId: workspaceOld,
      nextWorkspaceId: workspaceNew,
    });
    expect(capture).toHaveBeenCalledWith(workspaceEventName.swap, {
      previousWorkspaceId: workspaceOld,
      nextWorkspaceId: workspaceNew,
    });
  });

  it('emits workspace.open_failed with reason', () => {
    const { analytics, capture } = makeAnalyticsStub();
    buildWorkspaceTelemetry(analytics).workspaceOpenFailed({
      workspaceId: workspaceAbc,
      reason: 'permission',
    });
    expect(capture).toHaveBeenCalledWith(workspaceEventName.openFailed, {
      workspaceId: workspaceAbc,
      reason: 'permission',
    });
  });

  it('emits project.create.webaccess_blocked with reason', () => {
    const { analytics, capture } = makeAnalyticsStub();
    buildWorkspaceTelemetry(analytics).projectCreateWebaccessBlocked({ reason: 'missing' });
    expect(capture).toHaveBeenCalledWith(workspaceEventName.projectCreateWebaccessBlocked, {
      reason: 'missing',
    });
  });

  it('emits workspace.permission_revoked', () => {
    const { analytics, capture } = makeAnalyticsStub();
    buildWorkspaceTelemetry(analytics).workspacePermissionRevoked({ workspaceId: workspaceAbc });
    expect(capture).toHaveBeenCalledWith(workspaceEventName.permissionRevoked, {
      workspaceId: workspaceAbc,
    });
  });

  it('emits a content-free workspace.external_poll aggregate', () => {
    const { analytics, capture } = makeAnalyticsStub();
    buildWorkspaceTelemetry(analytics).workspaceExternalPoll({
      count: 30,
      successes: 29,
      failures: 1,
      visible: 24,
      hidden: 6,
      p50: 4,
      p95: 9,
    });
    expect(capture).toHaveBeenCalledWith(workspaceEventName.externalPoll, {
      count: 30,
      successes: 29,
      failures: 1,
      visible: 24,
      hidden: 6,
      p50: 4,
      p95: 9,
    });
  });

  it('emits a path-free workspace connection trace', () => {
    const { analytics, capture } = makeAnalyticsStub();
    const trace = {
      operationId: operationAbc,
      workspaceId: workspaceAbc,
      outcome: 'ready',
      totalMs: 480,
      registeringDuration: 40,
      mountingDuration: 20,
      catalogDuration: 400,
      publishingDuration: 20,
      candidateCount: 106,
      projectCount: 104,
      conflictCount: 2,
    };

    buildWorkspaceTelemetry(analytics).workspaceConnection({ ...trace, outcome: 'ready' });

    expect(capture).toHaveBeenCalledWith(workspaceEventName.connection, trace);
  });
  // Audit Finding 10: explicit `unmount` is a fire-and-forget operation —
  // when it rejects (e.g. the worker crashed mid-call) the failure must still
  // surface as telemetry so we can track silent unmount loss in production.
  it('emits workspace.unmount_failed with prefix + reason', () => {
    const { analytics, capture } = makeAnalyticsStub();
    buildWorkspaceTelemetry(analytics).workspaceUnmountFailed({
      workspaceId: workspaceX,
      prefix: '/projects/proj_X',
      reason: 'dispose-failed',
    });
    expect(capture).toHaveBeenCalledWith(workspaceEventName.unmountFailed, {
      workspaceId: workspaceX,
      prefix: '/projects/proj_X',
      reason: 'dispose-failed',
    });
  });

  it('does not throw when analytics lacks capture (noop stub)', () => {
    const noopAnalytics: WorkspaceAnalytics = {};
    const telemetry = buildWorkspaceTelemetry(noopAnalytics);
    expect(() => {
      telemetry.workspaceCreated({ workspaceId: workspaceLowerX });
      telemetry.workspaceOpenFailed({ workspaceId: undefined, reason: 'unsupported' });
      telemetry.workspaceExternalPoll({
        count: 1,
        successes: 1,
        failures: 0,
        visible: 1,
        hidden: 0,
        p50: 2,
        p95: 2,
      });
    }).not.toThrow();
  });

  it('reports the error an open or unmount failure threw through the injected reporter', () => {
    const reportFailure = vi.fn();
    const telemetry = createWorkspaceTelemetry({ analytics: {}, reportFailure });
    const openError = new Error('open');
    const unmountError = new Error('unmount');

    telemetry.workspaceOpenFailed({ workspaceId: workspaceAbc, reason: 'permission', error: openError });
    telemetry.workspaceUnmountFailed({
      workspaceId: undefined,
      prefix: '/p',
      reason: 'dispose-failed',
      error: unmountError,
    });

    expect(reportFailure.mock.calls).toStrictEqual([
      [openError, { tags: { code: 'permission', subject: 'workspace', operation: 'open' } }],
      [unmountError, { tags: { code: 'dispose-failed', subject: 'workspace', operation: 'unmount' } }],
    ]);
  });

  it('reports nothing when a failure threw no error', () => {
    const reportFailure = vi.fn();
    createWorkspaceTelemetry({ analytics: {}, reportFailure }).workspaceOpenFailed({
      workspaceId: undefined,
      reason: 'missing',
    });

    expect(reportFailure).not.toHaveBeenCalled();
  });
});
