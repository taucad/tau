// @vitest-environment jsdom
/* eslint-disable @typescript-eslint/naming-convention -- `version_whole` is a Sentry tag name, filtered on by operators. */
import { describe, expect, it, vi } from 'vitest';
import { readCodeLoadWorkerTags, readCodeLoadWorkerTagsNow } from '#offline/code-load-tags.js';
import type { WorkerContainer } from '#offline/code-load-tags.js';
import { versionStateMessageType } from '#offline/pwa-messages.js';

/** A controlling worker that answers the question on its port, as `service-worker.ts` does, or never. */
const controlledBy = (answer: ((port: MessagePort) => void) | undefined): WorkerContainer => ({
  controller: {
    postMessage: vi.fn((message: unknown, transfer: Transferable[]) => {
      expect(message).toStrictEqual({ type: versionStateMessageType });
      answer?.(transfer[0] as MessagePort);
    }),
  },
});

describe('the service worker tags on a code-load failure (R7)', () => {
  it('should tag a page no worker controls as uncontrolled, its version unknown, asking nothing', async () => {
    const container: WorkerContainer = { controller: null };

    await expect(readCodeLoadWorkerTags({ container })).resolves.toStrictEqual({
      controlled: 'false',
      version_whole: 'unknown',
    });
  });

  it.each([
    [true, 'true'],
    [false, 'false'],
  ] as const)('should tag a controlled page with the worker’s answer, whole %s', async (whole, tag) => {
    const container = controlledBy((port) => {
      port.postMessage({ type: versionStateMessageType, whole });
    });

    await expect(readCodeLoadWorkerTags({ container })).resolves.toStrictEqual({
      controlled: 'true',
      version_whole: tag,
    });
  });

  it('should say unknown when the worker does not answer within the wait', async () => {
    const container = controlledBy(undefined);

    await expect(readCodeLoadWorkerTags({ container, wait: 20 })).resolves.toStrictEqual({
      controlled: 'true',
      version_whole: 'unknown',
    });
  });

  it('should say unknown for an answer that is not the worker’s', async () => {
    const container = controlledBy((port) => {
      port.postMessage({ type: versionStateMessageType, whole: 'yes' });
    });

    await expect(readCodeLoadWorkerTags({ container })).resolves.toStrictEqual({
      controlled: 'true',
      version_whole: 'unknown',
    });
  });

  it('should tag without asking when the report cannot wait', () => {
    const container = controlledBy(undefined);

    expect(readCodeLoadWorkerTagsNow(container)).toStrictEqual({ controlled: 'true', version_whole: 'unknown' });
    expect(container.controller?.postMessage).not.toHaveBeenCalled();
  });
});
