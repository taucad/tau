/**
 * The node host this page has: the one seam the page reaches a filesystem on real disk through.
 *
 * Two hosts serve the node filesystem protocol to a page, and a page has at most one of them:
 * - **desktop**: the Electron shell, which brokers a `MessagePort` to its services utility and keeps the list of
 *   folders the person granted ({@link desktopBridge});
 * - **origin**: the `tau serve` daemon that served this page, which serves the one folder it was started on over
 *   its same-origin `files` socket and names that folder at `/.well-known/tau-host/workspace`.
 *
 * Code that means "a project on a node host" asks here. Code that means "the desktop shell" (windows, updates,
 * native dialogs, quick look) keeps asking `desktopBridge()`.
 */

import { z } from 'zod';
import { projectIdSchema } from '@taucad/types';
import { desktopBridge } from '#filesystem/desktop-bridge.js';
import { connectNodeHostSocket } from '#filesystem/node-host-socket.js';

/**
 * Script-readable cookie the daemon's SPA shell sets beside its `HttpOnly` session cookie. Its value is the
 * `Host` the shell was requested on: cookies are shared by every port of a host name, so a page takes the marker
 * for its own only when the value is its `location.host`. It carries no secret and admits nothing.
 *
 * @public
 */
export const servedPageMarkerCookieName = 'tau_host_served';

/** Where the daemon names the folder it serves to its own page. @public */
export const servedWorkspacePath = '/.well-known/tau-host/workspace';

/**
 * The folder a daemon serves, as the page's storage model names it: a project is a directory under a storage
 * root, so the root is the served folder's parent and the directory is the folder's own name. Unknown keys are
 * kept out, not refused: a newer daemon may say more.
 */
const servedWorkspaceSchema = z.object({
  v: z.literal(1),
  root: z.string().min(1),
  directory: z.string().min(1),
  projectId: projectIdSchema,
});

/** The served folder: its parent as the node root, its name as the project directory, and its project id. @public */
export type ServedWorkspace = Omit<z.infer<typeof servedWorkspaceSchema>, 'v'>;

/** The folders a node host admits, and what it can do with them. @public */
export type NodeHostDirectories = {
  /** The text of a root's `.tau/workspace.json`, where the host reads it outside the file service. */
  readonly readMarker?: ((path: string) => Promise<string | undefined>) | undefined;
  /** Forget a root without deleting files. Absent where the host, not the person, chose the roots. */
  readonly disconnect?: ((path: string) => Promise<void>) | undefined;
  /**
   * Set where the host, not the person, chose the roots: the folder a daemon was started on. Such a root is a fact
   * of the host and never only of this browser's storage, so it gets its workspace row back whenever it has none.
   */
  readonly hostDeclared?: boolean | undefined;
  /** The node roots the host admits for this page, Home excluded. */
  list(): Promise<readonly string[]>;
  /** Hear a change to that list. A host whose list cannot change never calls back. */
  onChange(listener: () => void): () => void;
};

/** The node host a page has. @public */
export type NodeHost = {
  /** Which host this is; presentation only, never a reason to branch on storage behaviour. */
  readonly kind: 'desktop' | 'origin';
  readonly nodeFs: {
    /** Home's absolute directory, where Home itself is on the node host. Absent where Home is browser storage. */
    readonly homeRoot?: string | undefined;
    /** A fresh port speaking the node filesystem protocol to the host. Called again for every replacement. */
    connect(): Promise<MessagePort>;
  };
  readonly directories?: NodeHostDirectories | undefined;
};

/** What reading the page's environment takes, for tests. @public */
export type ServedPageEnvironment = {
  readonly cookie?: string | undefined;
  readonly host?: string | undefined;
};

/**
 * Whether the daemon behind this page's origin served it and serves its folder to it.
 *
 * Synchronous on purpose: boot decides what the page is before any fetch. The marker is a hint, never an
 * admission: every request it leads to is admitted by the daemon on the session cookie and the `Origin` header.
 *
 * @param environment - Cookie string and host overrides, for tests.
 * @returns Whether the marker cookie names this page's host.
 * @public
 */
export const isServedPage = (environment: ServedPageEnvironment = {}): boolean => {
  const scope = globalThis as { document?: { cookie?: string }; location?: { host?: string } };
  let cookie: string | undefined;
  try {
    cookie = environment.cookie ?? scope.document?.cookie;
  } catch {
    // A sandboxed document refuses the read; it was not served by a daemon it can reach.
    return false;
  }
  const host = environment.host ?? scope.location?.host;
  if (cookie === undefined || host === undefined || host === '') {
    return false;
  }
  return cookie.split(';').some((pair) => {
    const separator = pair.indexOf('=');
    if (separator === -1 || pair.slice(0, separator).trim() !== servedPageMarkerCookieName) {
      return false;
    }
    const value = pair.slice(separator + 1).trim();
    try {
      return value === host || decodeURIComponent(value) === host;
    } catch {
      return false;
    }
  });
};

let workspaceAsk: Promise<ServedWorkspace | undefined> | undefined;

/**
 * The folder the daemon that served this page serves, or `undefined` on any other page.
 *
 * Asked once and kept for the page's life: a daemon serves one folder from start to stop. A failed ask is not
 * kept, so the next caller asks again.
 *
 * @param options - `fetch` and environment overrides, for tests.
 * @returns The served folder.
 * @public
 */
export const servedWorkspace = async (
  options: {
    readonly fetch?: typeof globalThis.fetch | undefined;
    readonly environment?: ServedPageEnvironment | undefined;
  } = {},
): Promise<ServedWorkspace | undefined> => {
  if (!isServedPage(options.environment)) {
    return undefined;
  }
  if (workspaceAsk !== undefined) {
    return workspaceAsk;
  }
  const asking = (async (): Promise<ServedWorkspace | undefined> => {
    const response = await (options.fetch ?? globalThis.fetch)(servedWorkspacePath, {
      headers: { accept: 'application/json' },
      cache: 'no-store',
      credentials: 'same-origin',
    });
    if (!response.ok) {
      throw new Error(`The Tau host did not name its folder (${String(response.status)}).`);
    }
    const { root, directory, projectId } = servedWorkspaceSchema.parse(await response.json());
    return { root, directory, projectId };
  })();
  workspaceAsk = asking;
  try {
    return await asking;
  } catch (error) {
    if (workspaceAsk === asking) {
      workspaceAsk = undefined;
    }
    throw error;
  }
};

/** Test-only: forget the served folder this page was told. @internal */
export const resetServedWorkspace = (): void => {
  workspaceAsk = undefined;
};

/** The origin daemon as a node host. The picker, disconnect and the marker read are the shell's and are absent. */
const originNodeHost: NodeHost = {
  kind: 'origin',
  nodeFs: {
    connect: async () => connectNodeHostSocket(),
  },
  directories: {
    hostDeclared: true,
    list: async () => {
      try {
        const workspace = await servedWorkspace();
        return workspace === undefined ? [] : [workspace.root];
      } catch (error) {
        /* Home is in this browser and must open without the daemon's answer; the folder reads as not connected
         * until the next ask. */
        console.warn('[nodeHost] the Tau host did not name its folder', error);
        return [];
      }
    },
    onChange: () => (): void => undefined,
  },
};

/**
 * The node host this page has, or `undefined` on a page with none (the hosted web app).
 *
 * @param environment - Cookie string and host overrides, for tests.
 * @returns Desktop's when the shell is present, the origin daemon's when its marker cookie is.
 * @public
 */
export const nodeHost = (environment?: ServedPageEnvironment): NodeHost | undefined => {
  const bridge = desktopBridge();
  if (bridge) {
    return { kind: 'desktop', nodeFs: bridge.nodeFs, directories: bridge.directories };
  }
  return isServedPage(environment) ? originNodeHost : undefined;
};
