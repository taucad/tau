import { desktopNativeKernelChannels } from '@taucad/types/desktop-native-kernels';
import type { DesktopNativeKernelBridge } from '@taucad/types/desktop-native-kernels';
import { desktopSandboxChannels } from '@taucad/types/desktop-sandbox';
import type { DesktopSandboxBridge } from '@taucad/types/desktop-sandbox';
import { desktopFieldSamplingChannels } from '@taucad/types/desktop-field-sampling';
import type { DesktopFieldSamplingBridge } from '@taucad/types/desktop-field-sampling';
import { desktopWgslValidationChannels } from '@taucad/types/desktop-wgsl-validation';
import type { DesktopWgslValidationBridge } from '@taucad/types/desktop-wgsl-validation';
import { desktopUpdateChannels } from '@taucad/types/desktop-updates';
import type { DesktopUpdateBridge } from '@taucad/types/desktop-updates';
import type { BrowserBridge, BrowserSnapshot } from '@taucad/types/browser';
import { browserChannels } from '@taucad/types/browser';
import { mock } from 'vitest-mock-extended';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ipcRenderer } from 'electron';
import {
  agentHostRatingChannel,
  bootChannels,
  bootstrapArgumentPrefix,
  directoryGrantChannels,
  recoveryChannels,
  hostHandOffChannel,
  openDirectoryChannel,
  revealPathChannel,
  quitChannels,
  slicersChannels,
  windowFullscreenChannel,
} from '#shared/desktop-bootstrap.js';
import { generatedImageIpcChannel, isQuickLookEnabled } from '#shared/quick-look.js';

const state = vi.hoisted(() => ({
  exposed: new Map<string, unknown>(),
  listeners: new Map<string, Array<(...args: unknown[]) => void>>(),
}));

/* The SDK's preload hooks its IPC up on import (SB11); node_modules is not inlined, so it would load real `electron`. */
vi.mock('@sentry/electron/preload', () => ({}));
vi.mock('electron', () => ({
  contextBridge: {
    exposeInMainWorld: vi.fn((name: string, value: unknown) => {
      state.exposed.set(name, value);
    }),
  },
  ipcRenderer: {
    invoke: vi.fn(),
    send: vi.fn(),
    on: vi.fn((channel: string, listener: (...args: unknown[]) => void) => {
      state.listeners.set(channel, [...(state.listeners.get(channel) ?? []), listener]);
    }),
    off: vi.fn((channel: string, listener: (...args: unknown[]) => void) => {
      state.listeners.set(
        channel,
        (state.listeners.get(channel) ?? []).filter((candidate) => candidate !== listener),
      );
    }),
  },
}));

vi.mock('@taucad/runtime/electron/preload', () => ({
  exposeElectronRuntime: vi.fn(),
  relayElectronPorts: vi.fn(),
}));

type QuitApi = Readonly<{
  isReady(): boolean;
  onNavigate(handler: (route: string) => void): () => void;
  onAsk(handler: (attemptId: string) => void): () => void;
  reportQuiesced(attemptId: string, forced: boolean): void;
}>;

const quitApi = (): QuitApi => {
  const tau = state.exposed.get('tau') as { readonly quit: QuitApi };
  return tau.quit;
};

const askBeforeRendererMounts = (): void => {
  for (const listener of state.listeners.get(quitChannels.ask) ?? []) {
    listener({}, 'attempt-1');
  }
};

beforeEach(async () => {
  state.exposed.clear();
  state.listeners.clear();
  vi.resetModules();
  await import('./preload.js');
});

describe('desktop preload error reporting', () => {
  it('should hook the Sentry renderer IPC up on load', async () => {
    /* Its own load: the hoisted mock's factory runs on the file's first import only, whichever test that is. */
    const hookup = vi.fn();
    vi.doMock('@sentry/electron/preload', () => {
      hookup();
      return {};
    });
    vi.resetModules();
    await import('./preload.js');
    expect(hookup).toHaveBeenCalledOnce();
  });
});

describe('desktop preload quit bridge', () => {
  it('should report renderer readiness only while the quit subscriber is installed', () => {
    expect(quitApi().isReady()).toBe(false);

    const unsubscribe = quitApi().onAsk(vi.fn());
    expect(quitApi().isReady()).toBe(true);

    unsubscribe();
    expect(quitApi().isReady()).toBe(false);
  });

  it('should deliver a quit ask that arrives before the renderer subscribes', () => {
    const handler = vi.fn();

    askBeforeRendererMounts();
    quitApi().onAsk(handler);

    expect(handler).toHaveBeenCalledExactlyOnceWith('attempt-1');
  });
});

describe('desktop machine navigation bridge', () => {
  it('buffers a machine route until the app subscribes and ignores unrelated routes', () => {
    for (const listener of state.listeners.get(quitChannels.navigate) ?? []) {
      listener({}, '/machines/host/machine');
      listener({}, 'https://example.com');
    }
    const handler = vi.fn();
    const unsubscribe = quitApi().onNavigate(handler);
    expect(handler).toHaveBeenCalledExactlyOnceWith('/machines/host/machine');
    unsubscribe();
  });
  it('returns the exact attempt and forced decision to main', () => {
    vi.mocked(ipcRenderer.send).mockClear();
    quitApi().reportQuiesced('attempt-2', true);
    expect(ipcRenderer.send).toHaveBeenCalledExactlyOnceWith(quitChannels.quiesced, 'attempt-2', true);
  });
});

describe('desktop host hand-off bridge', () => {
  it('should buffer a daemon hand-off until the page subscribes, and drop a malformed one', () => {
    for (const listener of state.listeners.get(hostHandOffChannel) ?? []) {
      listener({}, { origin: 'http://127.0.0.1:7180', code: 'one-time-code' });
      listener({}, { origin: 7180 });
    }
    const { hostHandOff } = state.exposed.get('tau') as {
      readonly hostHandOff: {
        onHandOff(handler: (handOff: { readonly origin: string; readonly code: string }) => void): () => void;
      };
    };
    const handler = vi.fn();

    const unsubscribe = hostHandOff.onHandOff(handler);

    expect(handler).toHaveBeenCalledExactlyOnceWith({ origin: 'http://127.0.0.1:7180', code: 'one-time-code' });
    unsubscribe();
  });
});

describe('desktop preload fullscreen snapshot', () => {
  it('should retain early native state, notify subscribers and stop notifications on unsubscribe', () => {
    const { window } = state.exposed.get('tau') as {
      readonly window: { isFullscreen(): boolean; onFullscreenChange(listener: () => void): () => void };
    };
    const emit = (value: unknown): void => {
      for (const listener of state.listeners.get(windowFullscreenChannel) ?? []) {
        listener({}, value);
      }
    };
    expect(window.isFullscreen()).toBe(false);
    emit(true);
    expect(window.isFullscreen()).toBe(true);
    const observed: boolean[] = [];
    const unsubscribe = window.onFullscreenChange(() => {
      observed.push(window.isFullscreen());
    });
    emit(false);
    expect(observed).toEqual([false]);
    unsubscribe();
    emit(true);
    expect(observed).toEqual([false]);
    expect(window.isFullscreen()).toBe(true);
    emit('not a boolean');
    expect(window.isFullscreen()).toBe(true);
  });
});

describe('desktop preload generated image bridge', () => {
  it('should forward the requested path and return its bytes', async () => {
    const response = { path: 'run-1/top.png', bytes: new Uint8Array([1, 2]) };
    vi.mocked(ipcRenderer.invoke).mockReset().mockResolvedValue(response);
    const tau = state.exposed.get('tau') as {
      readonly generatedImages: { read(path: string): Promise<typeof response> };
    };
    await expect(tau.generatedImages.read('/Users/tester/.codex/generated_images/run-1/top.png')).resolves.toEqual(
      response,
    );
    expect(ipcRenderer.invoke).toHaveBeenCalledExactlyOnceWith(
      generatedImageIpcChannel,
      '/Users/tester/.codex/generated_images/run-1/top.png',
    );
  });
});

describe('desktop preload agent-host rating', () => {
  /* LW8: a rating made in the desktop app goes to main, which relays it to the services utility's project host. */
  /* W8b: main's answer, the desktop host's, reaches the page (chat reconnect D11). */
  it('should send the account’s rating of a run to main on its own channel and hand back main’s answer', async () => {
    vi.mocked(ipcRenderer.invoke).mockReset().mockResolvedValueOnce('held');
    const tau = state.exposed.get('tau') as {
      readonly agentHost: { rated(rating: Readonly<Record<string, unknown>>): Promise<unknown> };
    };
    const rating = { projectId: 'proj_a', chatId: 'chat-1', runId: 'run-1', value: 'negative', at: 1 };

    await expect(tau.agentHost.rated(rating)).resolves.toBe('held');

    expect(ipcRenderer.invoke).toHaveBeenCalledExactlyOnceWith(agentHostRatingChannel, rating);
  });
});

describe('desktop preload Bambu Studio bridge', () => {
  type BambuStudioApi = Readonly<
    Record<'status' | 'catalog' | 'resolveSelection' | 'settings', (input?: unknown) => Promise<unknown>>
  >;

  const bambuStudio = (): BambuStudioApi =>
    (state.exposed.get('tau') as { readonly slicers: { readonly bambuStudio: BambuStudioApi } }).slicers.bambuStudio;

  it('should send each Bambu Studio call on its own channel with the renderer input', async () => {
    vi.mocked(ipcRenderer.invoke).mockClear();
    vi.mocked(ipcRenderer.invoke).mockResolvedValue({ ok: true, value: 'answer' });
    const hints = { model: 'X1C', materials: [] };

    await expect(bambuStudio().resolveSelection({ hints })).resolves.toEqual({ ok: true, value: 'answer' });
    await bambuStudio().status();
    await bambuStudio().catalog({ model: 'X1C' });
    await bambuStudio().settings({ printer: 'p', process: 'q', filaments: [] });

    expect(vi.mocked(ipcRenderer.invoke).mock.calls).toEqual([
      [slicersChannels.bambuStudio.resolveSelection, { hints }],
      [slicersChannels.bambuStudio.status],
      [slicersChannels.bambuStudio.catalog, { model: 'X1C' }],
      [slicersChannels.bambuStudio.settings, { printer: 'p', process: 'q', filaments: [] }],
    ]);
  });
});

describe('desktop preload Quick Look bridge', () => {
  it('should expose tau.quickLook only while the Quick Look flag is on', () => {
    const tau = state.exposed.get('tau') as Readonly<Record<string, unknown>>;

    expect('quickLook' in tau).toBe(isQuickLookEnabled());
  });
});

describe('native directory access', () => {
  it('should advertise the native file manager and forward the selected directory', async () => {
    const tau = state.exposed.get('tau') as {
      directories: {
        openLabel: string;
        openIcon: string;
        revealLabel: string;
        open(path: string): Promise<void>;
        reveal(path: string): Promise<void>;
      };
    };
    expect(tau.directories.openLabel).toBe(
      process.platform === 'darwin'
        ? 'Open in Finder'
        : process.platform === 'win32'
          ? 'Open in File Explorer'
          : 'Open in file manager',
    );
    expect(tau.directories.openIcon).toBe(
      process.platform === 'darwin' ? 'finder' : process.platform === 'win32' ? 'file-explorer' : 'folder',
    );
    await tau.directories.open('/picked/Project');
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(openDirectoryChannel, '/picked/Project');
    expect(tau.directories.revealLabel).toBe(
      process.platform === 'darwin'
        ? 'Reveal in Finder'
        : process.platform === 'win32'
          ? 'Reveal in File Explorer'
          : 'Reveal in file manager',
    );
    await tau.directories.reveal('/picked/Project/main.ts');
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(revealPathChannel, '/picked/Project/main.ts');
  });
});

describe('desktop browser bridge', () => {
  it('should expose a finite command API and strip Electron events from subscriptions', async () => {
    const bridge = state.exposed.get('tauBrowser') as BrowserBridge;
    expect(Object.keys(bridge).sort()).toEqual(['command', 'subscribe']);
    const snapshot: BrowserSnapshot = {
      tabs: [],
      settings: { searchEngine: 'duckduckgo', rememberHistory: true, defaultZoom: 1 },
      history: [],
      downloads: [],
    };
    vi.mocked(ipcRenderer.invoke).mockReset().mockResolvedValue(snapshot);
    await expect(bridge.command({ kind: 'snapshot' })).resolves.toEqual(snapshot);
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(browserChannels.command, { kind: 'snapshot' });
    const listener = vi.fn();
    const unsubscribe = bridge.subscribe(listener);
    const registration = vi
      .mocked(ipcRenderer.on)
      .mock.calls.findLast(([channel]) => channel === browserChannels.state)!;
    registration[1](mock<Electron.IpcRendererEvent>(), snapshot);
    expect(listener).toHaveBeenCalledExactlyOnceWith(snapshot);
    unsubscribe();
    expect(ipcRenderer.off).toHaveBeenCalledWith(browserChannels.state, registration[1]);
  });
});

describe('desktop update preload bridge', () => {
  it('should expose only fixed update actions and remove the state listener on unsubscribe', async () => {
    const { updates } = state.exposed.get('tau') as { readonly updates: DesktopUpdateBridge };
    const receive = vi.fn();
    const unsubscribe = updates.subscribe(receive);
    const snapshot = { revision: 2, phase: 'ready' };
    state.listeners.get(desktopUpdateChannels.changed)?.[0]?.({}, snapshot);
    expect(receive).toHaveBeenCalledWith(snapshot);
    await updates.snapshot();
    await updates.check();
    await updates.install();
    await updates.download();
    for (const channel of [
      desktopUpdateChannels.snapshot,
      desktopUpdateChannels.check,
      desktopUpdateChannels.install,
      desktopUpdateChannels.download,
    ]) {
      expect(ipcRenderer.invoke).toHaveBeenCalledWith(channel);
    }
    unsubscribe();
    expect(state.listeners.get(desktopUpdateChannels.changed)).toEqual([]);
  });
});

describe('desktop folder grants', () => {
  it('should relay listing and disconnect, and unsubscribe from cross-window changes', async () => {
    const { directories } = state.exposed.get('tau') as {
      directories: {
        list(): Promise<readonly string[]>;
        disconnect(path: string): Promise<void>;
        onChange(handler: () => void): () => void;
      };
    };
    vi.mocked(ipcRenderer.invoke).mockResolvedValueOnce(['/Downloads']);
    expect(await directories.list()).toEqual(['/Downloads']);
    expect(ipcRenderer.invoke).toHaveBeenLastCalledWith(directoryGrantChannels.list);
    await directories.disconnect('/Downloads');
    expect(ipcRenderer.invoke).toHaveBeenLastCalledWith(directoryGrantChannels.disconnect, '/Downloads');
    vi.mocked(ipcRenderer.invoke).mockResolvedValueOnce('Close projects in this folder.');
    await expect(directories.disconnect('/Downloads')).rejects.toThrow('Close projects in this folder.');
    const changed = vi.fn();
    const unsubscribe = directories.onChange(changed);
    for (const listener of state.listeners.get(directoryGrantChannels.changed) ?? []) {
      listener({});
    }
    expect(changed).toHaveBeenCalledOnce();
    unsubscribe();
    expect(state.listeners.get(directoryGrantChannels.changed)).toEqual([]);
  });
});

describe('desktop native kernel preload bridge', () => {
  it('should name only the kernel to main and remove the progress listener on unsubscribe', async () => {
    const { nativeKernels } = state.exposed.get('tau') as { readonly nativeKernels: DesktopNativeKernelBridge };
    const receive = vi.fn();
    const unsubscribe = nativeKernels.subscribe(receive);
    const progress = { kernel: 'build123d', progress: 10, total: 100, message: 'download python (1/40)' };
    state.listeners.get(desktopNativeKernelChannels.progress)?.[0]?.({}, progress);
    expect(receive).toHaveBeenCalledWith(progress);
    await nativeKernels.prepare('build123d');
    await nativeKernels.cancel('build123d');
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(desktopNativeKernelChannels.prepare, 'build123d');
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(desktopNativeKernelChannels.cancel, 'build123d');
    unsubscribe();
    expect(state.listeners.get(desktopNativeKernelChannels.progress)).toEqual([]);
  });
});

describe('desktop sandbox preload bridge (Windows sandbox target state, W3)', () => {
  it("should run Set up Tau's sandbox over its one fixed route, with no argument from the page", async () => {
    const { sandbox } = state.exposed.get('tau') as { readonly sandbox: DesktopSandboxBridge };
    vi.mocked(ipcRenderer.invoke).mockClear();
    await sandbox.setUp();
    expect(vi.mocked(ipcRenderer.invoke).mock.calls).toEqual([[desktopSandboxChannels.setUp]]);
  });
});

describe('desktop WGSL validation preload bridge (FLD-3)', () => {
  const request = (payload: unknown): void => {
    for (const listener of state.listeners.get(desktopWgslValidationChannels.request) ?? []) {
      listener({}, payload);
    }
  };

  it("should offer to serve, answer each request with the page's compiler and stop on unsubscribe", async () => {
    const { wgslValidation } = state.exposed.get('tau') as { readonly wgslValidation: DesktopWgslValidationBridge };
    vi.mocked(ipcRenderer.send).mockClear();
    const messages = [{ type: 'error', message: 'bad', lineNum: 1, linePos: 2 }] as const;
    const compile = vi.fn(async (code: string) =>
      code === 'throw' ? Promise.reject(new Error('no adapter')) : { messages },
    );
    const stop = wgslValidation.serve(compile);

    expect(vi.mocked(ipcRenderer.send).mock.calls).toEqual([[desktopWgslValidationChannels.serve]]);
    request({ requestId: 3, code: 'fn f() {}' });
    request({ requestId: 4, code: 'throw' });
    request({ requestId: 'x', code: 'ignored' });
    await vi.waitFor(() => {
      expect(vi.mocked(ipcRenderer.send).mock.calls.slice(1)).toEqual([
        [desktopWgslValidationChannels.answer, { requestId: 3, answer: { messages } }],
        [desktopWgslValidationChannels.answer, { requestId: 4, answer: { unavailable: 'no adapter' } }],
      ]);
    });
    expect(compile).toHaveBeenCalledTimes(2);

    stop();
    request({ requestId: 5, code: 'after' });
    expect(compile).toHaveBeenCalledTimes(2);
    expect(vi.mocked(ipcRenderer.send)).toHaveBeenLastCalledWith(desktopWgslValidationChannels.stop);
  });
});

describe('desktop field sampling preload bridge (FLD-5)', () => {
  it("should offer to serve, relay each utility's channel into the page and stop on unsubscribe", async () => {
    const { relayElectronPorts } = await import('@taucad/runtime/electron/preload');
    const { fieldSampling } = state.exposed.get('tau') as { readonly fieldSampling: DesktopFieldSamplingBridge };
    vi.mocked(ipcRenderer.send).mockClear();

    const stop = fieldSampling.serve();
    expect(vi.mocked(ipcRenderer.send).mock.calls).toEqual([[desktopFieldSamplingChannels.serve]]);
    stop();
    expect(vi.mocked(ipcRenderer.send)).toHaveBeenLastCalledWith(desktopFieldSamplingChannels.stop);
    // The channels are ports, which cannot cross `contextBridge`: they take the relay every Electron port takes.
    expect(vi.mocked(relayElectronPorts)).toHaveBeenCalledWith(desktopFieldSamplingChannels.port);
  });
});

describe('desktop boot and troubleshooting bridge (T-R12.9)', () => {
  type BootApi = Readonly<{ report(stage: unknown): void }>;
  type TroubleshootingApi = Readonly<{
    showLogs(): Promise<void>;
    open(): Promise<void>;
    restartInSafeMode(): Promise<void>;
    restartNormally(): Promise<void>;
    copyDiagnostics(): Promise<void>;
  }>;
  type ExposedTau = {
    readonly boot: BootApi;
    readonly troubleshooting: TroubleshootingApi;
    readonly safeMode?: unknown;
  };
  const tau = (): ExposedTau => state.exposed.get('tau') as ExposedTau;

  it('should expose tau.boot.report and send only the two stage names on tau:boot:stage', () => {
    vi.mocked(ipcRenderer.send).mockClear();
    tau().boot.report('shell-mounted');
    tau().boot.report('home-ready');
    tau().boot.report('main-started');
    tau().boot.report({ stage: 'home-ready' });
    expect(vi.mocked(ipcRenderer.send).mock.calls).toEqual([
      [bootChannels.stage, 'shell-mounted'],
      [bootChannels.stage, 'home-ready'],
    ]);
    expect(bootChannels.stage).toBe('tau:boot:stage');
  });

  it('should send each troubleshooting call as a fixed recovery action', async () => {
    vi.mocked(ipcRenderer.invoke).mockClear();
    await tau().troubleshooting.showLogs();
    await tau().troubleshooting.open();
    await tau().troubleshooting.restartInSafeMode();
    await tau().troubleshooting.restartNormally();
    await tau().troubleshooting.copyDiagnostics();
    expect(vi.mocked(ipcRenderer.invoke).mock.calls).toEqual([
      [recoveryChannels.action, { type: 'show-logs' }],
      [recoveryChannels.action, { type: 'open-recovery-window' }],
      [recoveryChannels.action, { type: 'restart', mode: 'safe' }],
      [recoveryChannels.action, { type: 'restart', mode: 'normal' }],
      [recoveryChannels.action, { type: 'copy-diagnostics' }],
    ]);
  });

  /* WP9 (R7, D3): Reset local database records the local-database reset, then restarts so main applies it. */
  it('should reset the local database as a fixed reset request followed by a normal restart', async () => {
    vi.mocked(ipcRenderer.invoke).mockClear();
    const { troubleshooting } = state.exposed.get('tau') as {
      readonly troubleshooting: Readonly<{ resetLocalDatabase(): Promise<void> }>;
    };
    await troubleshooting.resetLocalDatabase();
    expect(vi.mocked(ipcRenderer.invoke).mock.calls).toEqual([
      [recoveryChannels.action, { type: 'reset', store: 'local-database' }],
      [recoveryChannels.action, { type: 'restart', mode: 'normal' }],
    ]);
  });

  /* WP9 (R7, T-B5.8): the marker of a granted folder, read by main, so a reset database adopts the folder's id. */
  it("should read a granted folder's marker through main and answer undefined for anything but text", async () => {
    const { directories } = state.exposed.get('tau') as {
      readonly directories: Readonly<{ readMarker(path: string): Promise<string | undefined> }>;
    };
    vi.mocked(ipcRenderer.invoke).mockResolvedValueOnce('{"workspaceId":"wsp_x"}');
    await expect(directories.readMarker('/picked/Project')).resolves.toBe('{"workspaceId":"wsp_x"}');
    expect(ipcRenderer.invoke).toHaveBeenLastCalledWith(directoryGrantChannels.marker, '/picked/Project');
    vi.mocked(ipcRenderer.invoke).mockResolvedValueOnce(42);
    await expect(directories.readMarker('/picked/Project')).resolves.toBeUndefined();
  });

  it('should carry safe mode from the bootstrap argument and leave it absent in a normal launch', async () => {
    expect(tau().safeMode).toBeUndefined();
    const { argv } = process;
    process.argv = [
      ...argv,
      `${bootstrapArgumentPrefix}${JSON.stringify({ env: {}, homeRoot: '/home', safeMode: { reason: 'unhealthy-launches' } })}`,
    ];
    try {
      state.exposed.clear();
      vi.resetModules();
      await import('./preload.js');
    } finally {
      process.argv = argv;
    }
    expect(tau().safeMode).toEqual({ reason: 'unhealthy-launches' });
  });
});
