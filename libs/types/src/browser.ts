import { z } from 'zod';
import { browserDownloadIdSchema, browserPaneLeaseIdSchema, browserPaneTabIdSchema } from '#browser-pane-ids.js';
import type { BrowserDownloadId, BrowserPaneTabId } from '#browser-pane-ids.js';

/** Browser IPC channel names; only the trusted desktop preload exposes them. @public */
export const browserChannels = { command: 'tau:browser:command', state: 'tau:browser:state' } as const;

/** Device-local browsing preferences, never part of project records. @public */
export const browserSettingsSchema = z.strictObject({
  searchEngine: z.enum(['duckduckgo', 'google', 'bing']).default('duckduckgo'),
  rememberHistory: z.boolean().default(true),
  defaultZoom: z.number().min(0.5).max(2).default(1),
});
/** Browser preference values. @public */
export type BrowserSettings = z.output<typeof browserSettingsSchema>;

/** Finite validated operations; no arbitrary channel, script, path or session selection. @public */
export const browserCommandSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('snapshot') }),
  z.strictObject({ kind: z.literal('new-tab'), input: z.string().max(8192).optional() }),
  z.strictObject({ kind: z.literal('select-tab'), tabId: browserPaneTabIdSchema }),
  z.strictObject({ kind: z.literal('close-tab'), tabId: browserPaneTabIdSchema }),
  z.strictObject({ kind: z.literal('capture-preview'), tabId: browserPaneTabIdSchema }),
  z.strictObject({ kind: z.literal('navigate'), tabId: browserPaneTabIdSchema, input: z.string().min(1).max(8192) }),
  z.strictObject({
    kind: z.literal('action'),
    tabId: browserPaneTabIdSchema,
    action: z.enum(['back', 'forward', 'reload', 'stop', 'print', 'screenshot', 'external', 'devtools']),
  }),
  z.strictObject({ kind: z.literal('zoom'), tabId: browserPaneTabIdSchema, factor: z.number().min(0.25).max(3) }),
  z.strictObject({
    kind: z.literal('find'),
    tabId: browserPaneTabIdSchema,
    text: z.string().max(1000),
    forward: z.boolean().default(true),
    next: z.boolean().default(false),
  }),
  z.strictObject({
    kind: z.literal('viewport'),
    tabId: browserPaneTabIdSchema,
    leaseId: browserPaneLeaseIdSchema,
    visible: z.boolean(),
    x: z.number().min(0).max(100_000),
    y: z.number().min(0).max(100_000),
    width: z.number().min(0).max(100_000),
    height: z.number().min(0).max(100_000),
  }),
  z.strictObject({ kind: z.literal('detach'), leaseId: browserPaneLeaseIdSchema }),
  z.strictObject({ kind: z.literal('settings'), settings: browserSettingsSchema }),
  z.strictObject({ kind: z.literal('clear-data'), scope: z.enum(['history', 'all']) }),
  z.strictObject({ kind: z.literal('cancel-download'), downloadId: browserDownloadIdSchema }),
]);
/** A typed request across the trusted preload boundary. @public */
export type BrowserCommand = z.input<typeof browserCommandSchema>;
/** Display state for one untrusted page. @public */
export type BrowserTab = {
  id: BrowserPaneTabId;
  title: string;
  url: string;
  isLoading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  zoom: number;
  error?: string;
  matches?: { active: number; total: number };
};
/** A bounded device-local history item. @public */
export type BrowserHistoryEntry = { url: string; title: string; visitedAt: number };
/** Download metadata excludes local filesystem paths. @public */
export type BrowserDownload = {
  id: BrowserDownloadId;
  name: string;
  received: number;
  total: number;
  state: 'progressing' | 'completed' | 'cancelled' | 'interrupted';
};
/** Snapshot sent exclusively to the owning trusted app window. @public */
export type BrowserSnapshot = {
  tabs: BrowserTab[];
  activeTabId?: BrowserPaneTabId;
  settings: BrowserSettings;
  history: BrowserHistoryEntry[];
  downloads: BrowserDownload[];
  /** Transient capture response only; never persisted or broadcast. */
  preview?: { tabId: BrowserPaneTabId; url: string; dataUrl: string };
};
/** Browser bridge installed only in Tau's trusted renderer. @public */
export type BrowserBridge = {
  command(command: BrowserCommand): Promise<BrowserSnapshot>;
  subscribe(listener: (snapshot: BrowserSnapshot) => void): () => void;
};
