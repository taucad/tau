import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LazyKernelOptionsFactory } from '#types/runtime-client.alias.js';
import { routeKeyFixture } from '#machines/route-key.fixture.js';

const projectPython = routeKeyFixture('project-python');
const projectRemote = routeKeyFixture('project-remote');
const projectLocal = routeKeyFixture('project-local');

type MockPlacement = { state: 'local' } | { state: 'connecting' | 'remote'; deviceId: string };

const mocks = vi.hoisted(() => {
  let placement: MockPlacement = { state: 'local' };
  const localFactory: LazyKernelOptionsFactory = vi.fn();
  const remoteFactory: LazyKernelOptionsFactory = vi.fn();
  return {
    get placement(): MockPlacement {
      return placement;
    },
    set placement(value: MockPlacement) {
      placement = value;
    },
    revision: 0,
    computeMode: 'durable',
    computeRevision: 0,
    localFactory,
    remoteFactory,
    localKernelOptions: vi.fn(),
  };
});

vi.mock('#constants/local-kernel-options.js', () => ({
  localKernelOptions: mocks.localKernelOptions,
}));

vi.mock('#constants/remote-kernel-options.js', () => ({
  remoteKernelOptions: mocks.remoteFactory,
}));

vi.mock('@taucad/ui-core/lib/remote-compute-placement', () => ({
  useRemoteComputePlacement: () => mocks.placement,
  useRemoteComputeSelectionRevision: () => mocks.revision,
}));

vi.mock('@taucad/ui-core/lib/compute-reuse-preference', () => ({
  useComputeReuseMode: () => mocks.computeMode,
  useComputeReuseRevision: () => mocks.computeRevision,
}));

const { useProjectKernelOptions } = await import('#hooks/use-project-kernel-options.js');

describe('useProjectKernelOptions', () => {
  beforeEach(() => {
    mocks.placement = { state: 'local' };
    mocks.revision = 0;
    mocks.computeRevision = 0;
    mocks.localKernelOptions.mockReset();
    mocks.localKernelOptions.mockReturnValue(mocks.localFactory);
  });

  it('selects the rooted local factory and native trust requirement', () => {
    const { result } = renderHook(() =>
      useProjectKernelOptions({ projectId: projectPython, nativeKernelId: 'build123d' }),
    );

    expect(mocks.localKernelOptions).toHaveBeenCalledWith(projectPython, 'build123d', 'durable');
    expect(result.current).toEqual({
      kernelOptionsFactory: mocks.localFactory,
      key: 'local:0:0',
      isLocal: true,
    });
  });

  it('selects the remote factory and keeps identity stable across connection phases', () => {
    mocks.placement = { state: 'connecting', deviceId: 'device-7' };
    mocks.revision = 4;
    const { result, rerender } = renderHook(() => useProjectKernelOptions({ projectId: projectRemote }));
    const connectingSelection = result.current;

    expect(connectingSelection).toEqual({
      kernelOptionsFactory: mocks.remoteFactory,
      key: 'device-7:4',
      isLocal: false,
    });

    mocks.placement = { state: 'remote', deviceId: 'device-7' };
    rerender();

    expect(result.current).toBe(connectingSelection);
  });

  it('changes the selection key when the explicit selection revision changes', () => {
    const { result, rerender } = renderHook(() => useProjectKernelOptions({ projectId: projectLocal }));
    expect(result.current.key).toBe('local:0:0');

    mocks.revision = 1;
    rerender();

    expect(result.current.key).toBe('local:0:1');
  });
});
