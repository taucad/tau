---
title: 'RPC & Filesystem Bridge Policy'
description: 'MessagePort bridge architecture for connecting filesystem implementations to kernel workers across thread boundaries. Covers RuntimeFileSystemBase, the opaque RuntimeFileSystem, from* constructors, and Bridge RPC primitives.'
status: active
created: '2026-03-03'
updated: '2026-11-30'
related:
  - docs/policy/typescript-policy.md
  - docs/research/branded-ids-blueprint.md
  - docs/policy/runtime-api-policy.md
  - docs/research/comlink-rpc-practices.md
  - docs/research/fs-bridge-port-migration.md
  - docs/research/runtime-model-load-project-root-regression-v3.md
  - docs/research/runtime-rooted-filesystem-residual-migration.md
---

# RPC & Filesystem Bridge Policy

Internal reference for the MessagePort bridge architecture used to connect filesystem implementations to kernel workers across thread boundaries.

## Rationale

The kernel package needs two distinct communication systems: RuntimeTransport for typed protocol messages (render, export, cancel) and Bridge RPC for generic method calls across MessagePort. Merging them would either over-complicate the bridge or under-type the transport. The three-layer architecture (primitives → constructors → bridge) keeps the interface clean while enabling worker-to-worker filesystem access without main-thread relay.

## Architectural Overview

The kernel package has two distinct communication systems, each purpose-built for its domain:

```
┌─────────────────────────────────────────────────────────────────┐
│ RuntimeTransport                                                 │
│ Typed protocol messages: render, export, cancel, fileChanged    │
│ Discriminated unions, requestId correlation, fire-and-forget    │
│ Implementations: Worker, InProcess, (future: WebSocket, HTTP)   │
├─────────────────────────────────────────────────────────────────┤
│ Bridge RPC                                                      │
│ Generic method calls: { id, method, args } → { id, result }     │
│ Serves any object's methods over MessagePort                    │
│ Always request/response, structured error propagation           │
│ Primary use: filesystem access across thread boundaries         │
└─────────────────────────────────────────────────────────────────┘
```

**Why two systems?** They solve different problems. RuntimeTransport carries complex, typed protocol messages with many fields, fire-and-forget commands, and transport-agnostic design (WebSocket, HTTP, FFI). The Bridge carries simple method calls and is always MessagePort-based, always request/response. Merging them would either over-complicate the bridge or under-type the transport.

## Three-Layer Filesystem Architecture

```
┌───────────────────────────────────────────────────────────────┐
│ Layer 1: RuntimeFileSystemBase (provider primitives)           │
│         + KernelFileSystem (Base + enhanced helpers)           │
│ An internal worker decorator adds canonical helper methods     │
├───────────────────────────────────────────────────────────────┤
│ Layer 2: Constructors (from* factories)                       │
│ Return the opaque RuntimeFileSystem (transport-ready):        │
│ fromNodeFs, fromMemoryFs, fromFsLike,                         │
│ fromBrowserFs, fromFileSystemBridge                           │
├───────────────────────────────────────────────────────────────┤
│ Layer 3: Bridge RPC (MessagePort transport)                   │
│ Serve/consume any object across thread boundaries:            │
│ createBridgeServer, createBridgePort, createBridgeCall        │
│ createBridgeProxy<T>(port) (generic Proxy-based RPC)          │
│ catchMessages(port) (initialization buffering)                │
│ extractTransferables(value) (zero-copy binary transfer)       │
│ exposeFileSystem, createFileSystemBridge (high-level wrappers)│
└───────────────────────────────────────────────────────────────┘
```

### Layer 1: RuntimeFileSystem

The contract interface is split into two types:

**`RuntimeFileSystemBase`** -- the 11 Node.js `fs.promises`-compatible primitives that filesystem backends must implement:

```typescript
type RuntimeFileSystemBase = {
  readFile(path: string, encoding: 'utf8'): Promise<string>;
  readFile(path: string): Promise<Uint8Array<ArrayBuffer>>;
  writeFile(path: string, data: Uint8Array<ArrayBuffer> | string): Promise<void>;
  mkdir(path: string, options?: { recursive?: boolean }): Promise<void>;
  readdir(path: string): Promise<string[]>;
  unlink(path: string): Promise<void>;
  rmdir(path: string): Promise<void>;
  rename(oldPath: string, newPath: string): Promise<void>;
  stat(path: string): Promise<FileStat>;
  lstat(path: string): Promise<FileStat>;
  exists(path: string): Promise<boolean>;
};
```

**`KernelFileSystem`** -- extends Base with higher-level helpers that have default implementations built from the primitives:

```typescript
type KernelFileSystem = RuntimeFileSystemBase & {
  readFiles(paths: string[]): Promise<Record<string, Uint8Array<ArrayBuffer>>>;
  readdirContents(dirPath: string): Promise<Record<string, Uint8Array<ArrayBuffer>>>;
  readdirStat(dirPath: string): Promise<FileStatEntry[]>;
  ensureDir(path: string): Promise<void>;
};
```

The runtime worker applies one internal decorator that canonicalizes every primitive path and synthesizes the enhanced methods. It is not a public constructor, and backends cannot override the helpers to bypass that confinement boundary.

**Design decisions:**

- **Type split keeps the interface clean.** Filesystem backends implement the provider primitives (`RuntimeFileSystemBase`). The runtime worker adds helpers for kernel authors, while application consumers handle only the opaque `RuntimeFileSystem` brand.
- **Simplified stat return.** Returns `FileStat = { type: 'file' | 'dir'; size; mtimeMs }` (from `@taucad/types`) instead of a full Node.js `Stats` object. This avoids serialization complexity across MessagePort while providing the metadata kernels actually need. `FileStatEntry` extends `FileStat` with `path` and `name` for directory listing results. `NativeStats` and `toFileStat()` (from `@taucad/types/constants`) handle the conversion from Node.js-style `isDirectory()` methods.
- **`lstat` mirrors `stat`.** Required by `isomorphic-git`. Implementations without symlink support (ZenFS, in-memory) delegate `lstat` to `stat`.
- **`exists` is explicit.** While `stat` + catch achieves the same result, `exists` is a common enough operation that an explicit method reduces boilerplate and improves readability.
- **Enhanced method naming uses fs-style abbreviations.** `readdir` + `Contents` = `readdirContents`, `readdir` + `Stat` = `readdirStat`, `ensure` + `Dir` = `ensureDir`. Consistent with the existing `readdir`, `mkdir` primitives.

### Layer 2: Constructors

Factory functions that create `RuntimeFileSystemBase` from various sources. Each normalizes a different source API into the 11-primitive contract.

| Constructor                            | Source                                 | Use Case                                            |
| -------------------------------------- | -------------------------------------- | --------------------------------------------------- |
| `fromNodeFs(basePath)`                 | Node.js `fs.promises`                  | CLI tools, benchmarks, SSR, tests                   |
| `fromMemoryFs(files?)`                 | In-memory Map                          | Inline code rendering, unit tests                   |
| `fromFsLike(fsLike)`                   | Already-confined `{ promises: ... }`   | BrowserFS, memfs, or another virtual filesystem     |
| `fromBrowserFs(...)`                   | Browser FileSystem APIs                | OPFS or File System Access directory roots          |
| `fromFileSystemBridge(openConnection)` | Fresh rooted bridge connection factory | Browser editor with a dedicated File Manager worker |

All constructors return the opaque {@link RuntimeFileSystem} type — consumers cannot inspect or branch on its internals. The transport plugin reads it through internal helpers in `transport/_internal/` to set up the appropriate channel.

**Naming convention:** All constructors use the `from*` prefix per the library API policy. The name describes _what the source is_, not _what library it comes from_. Each constructor exposes canonical root-relative runtime paths, with `''` representing the supplied filesystem root.

#### `fromNodeFs` vs `fromFsLike`: why both exist

These serve different environments with different constraints:

- **`fromNodeFs(basePath)`** accepts a host filesystem directory and maps root-relative runtime paths into it. It handles `require('node:fs/promises')` internally via dynamic require, preventing bundlers from including Node.js builtins in browser projects, and uses native path resolution plus realpath checks for lexical and symlink containment. The host `basePath` is not exposed to runtime plugins.

- **`fromFsLike(fsLike)`** accepts an already-rooted/confined object with a `promises` namespace matching the `FsLike` shape. Calls use runtime paths within that supplied object. It normalizes return types and runtime paths but does not claim to sandbox an authority-global host filesystem. Use `fromNodeFs(hostRoot)` for raw Node.js access.

They cannot be collapsed because `fromNodeFs` supplies Node-specific lexical and symlink containment, while `fromFsLike` accepts a caller-owned filesystem implementation.

### Layer 3: Bridge RPC

Generic MessagePort-based RPC primitives for serving any object's methods across thread boundaries.

#### Protocol

```
Client                          Server
  │                               │
  │  { id: 1, method, args }  ──► │  dispatch handlers[method](...args)
  │                               │
  │  ◄── { id: 1, result }       │  success
  │  ◄── { id: 1, error }        │  failure (BridgeError)
```

Every request carries a monotonically increasing `id`. The server dispatches by method name, calls the function, and responds with `{ id, result }` or `{ id, error }`. Errors are serialized as `BridgeError` objects preserving name, stack, errno code, and metadata.

The channel hello carries immutable filesystem capabilities for a binding. Long-lived watch registration uses one internal ready frame emitted only after the host returns its unsubscribe handle; one multi-path request therefore has one acknowledgement. Public `watch()` and watch-event shapes remain transport-agnostic.

#### Primitives

| Function                                   | Level | Purpose                                                                                                                                        |
| ------------------------------------------ | ----- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `createBridgeServer(handlers, port)`       | Low   | Serve an object's methods over an RPC **`Port`** (wrap bare `MessagePort`s with **`wrapMessagePort`**)                                         |
| `createBridgePort(handlers)`               | Low   | Convenience: **`createBridgeServer`** + **`MessageChannel`**. Returns **`BridgePort`** (raw **`MessagePort`**) for transfer                    |
| `createBridgeCall(port)`                   | Low   | Generic RPC client: **`{ call, dispose }`** (requires **`Port`**, not a bare **`MessagePort`**)                                                |
| `createBridgeProxy<T>(port)`               | Low   | Generic **`Proxy`**-based RPC client (**`Port`**-backed wire)                                                                                  |
| `catchMessages(port)`                      | Low   | Buffer incoming messages during initialization, replay on demand                                                                               |
| `extractTransferables(value)`              | Low   | Walk nested values and collect **`ArrayBuffer`** transferables (de-duplicated)                                                                 |
| `exposeFileSystem(handlers, options?)`     | High  | Worker-side: listen for incoming bridge ports                                                                                                  |
| `createFileSystemBridge(worker, options?)` | High  | Client isolate: **`MessageChannel`** + transfer to FS worker — returns **`FileSystemBridge`** (wrapped **`Port`** for **`createBridgeProxy`**) |

See **`docs/research/filesystem-bridge-runtime-inversion-blueprint.md`** for why generic object bridge primitives live under **`@taucad/rpc/bridge`**, filesystem-specific bridge helpers live under **`@taucad/fs-bridge`**, and runtime consumes a fresh scoped filesystem bridge connection via **`fromFileSystemBridge(() => connection)`**.

**Naming split:** Generic bridge primitives use the `Bridge` prefix. Filesystem-typed functions use the `FileSystem` prefix. This distinction is intentional: `createBridgeServer` serves _any_ object (generic `<T extends Record<string, unknown>>`), while `createBridgeProxy<RuntimeFileSystemBase>` returns a typed filesystem proxy.

#### High-Level Wrappers: expose/bridge pair

`exposeFileSystem` and `createFileSystemBridge` form a matched pair for zero-config worker setup:

```typescript
// Worker side (file-manager.worker.ts):
exposeFileSystem(fileManager);

// Kernel worker:
import { defineRuntime } from '@taucad/runtime/worker';
import { replicad } from '@taucad/replicad';

export const runtime = defineRuntime({ plugins: [replicad()] });
createRuntimeWorker({ runtime });

// Main thread (app shell):
import type { runtime } from './kernel-worker';

const client = createRuntimeClient<typeof runtime>({
  transport: webWorkerTransport({
    createWorker,
    fileSystem: fromFileSystemBridge(() => openFileSystemBridge(fileManagerWorker, { root: '/projects/widget' })),
  }),
});
await client.connect();
```

The transport creates the FS bridge `MessagePort` internally; the worker-hosted filesystem and the kernel worker communicate without the app passing a raw `MessagePort` anywhere on the public API.

## Connection Modes

`RuntimeClient.connect()` takes **no arguments**. The opaque filesystem and transport-owned signalling/memory concerns are closed over by the {@link TransportPlugin} the consumer hands to `createRuntimeClient({ transport })`.

```typescript
import type { runtime } from './kernel-worker';

const client = createRuntimeClient<typeof runtime>({
  transport: webWorkerTransport({
    createWorker,
    fileSystem: fromMemoryFs(files), // or fromNodeFs / fromBrowserFs / fromFileSystemBridge
  }),
});
await client.connect();
```

### Inline and worker-hosted `fileSystem`

The transport's **`fileSystem`** option accepts the opaque `RuntimeFileSystem` returned by any `from*` factory. Inline factories (`fromMemoryFs`, `fromNodeFs`, `fromFsLike`, `fromBrowserFs`) are bridged internally. `fromFileSystemBridge(openConnection)` opens a fresh scoped connection per binding or initialize retry. Cross-process kernel hosts construct their filesystem binding at the trusted host composition boundary.

| Factory                                                        | When to use                                                             |
| -------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `fromMemoryFs` / `fromNodeFs` / `fromFsLike` / `fromBrowserFs` | Same-thread or single-process filesystem source                         |
| `fromFileSystemBridge(openConnection)`                         | Browser/editor host opening a fresh rooted filesystem bridge connection |
| Named host factories                                           | Cross-process kernel host that owns the real filesystem                 |

## Subpath Export Structure

```
@taucad/runtime              → fromMemoryFs, fromFsLike, fromFileSystemBridge
@taucad/runtime/filesystem   → opaque RuntimeFileSystem type + same factories
@taucad/runtime/filesystem/node    → fromNodeFs
@taucad/runtime/filesystem/browser → fromBrowserFs
@taucad/runtime/transport    → defineRuntimeTransport, inProcessTransport, webWorkerTransport, nodeWorkerTransport
                               (the only place that needs a transport author touchpoint)
```

The main entry exports constructors because they're the most common consumer need. The `/filesystem` subpath exports bridge primitives for app integrators who need custom worker topologies.

## ZenFS Decoupling

The runtime package must be completely decoupled from ZenFS. The package provides a `node:fs`-compatible interface (`RuntimeFileSystem`) and constructors that normalize various fs implementations into that interface. No ZenFS types, imports, or naming should appear in the public API.

**Current state:** Completed. `fromZenFS` and `ZenFSLike` were replaced by `fromFsLike` and `FsLike`. The function accepts _any_ object with a `promises` namespace. The dead `fromProxy` code from the Comlink era has been removed.

**Exception:** Test utilities (`kernel-testing.utils.ts`) may import ZenFS directly as a concrete implementation for testing. This is acceptable because test utilities are not consumer-facing API.

**Rationale:** A developer using a browser filesystem such as BrowserFS, memfs, or lightning-fs can pass it to `fromFsLike()` without library-specific naming.

## Architectural Invariants

1. **KernelFileSystem is the only filesystem dependency in runtime execution.** Kernels, bundlers, and middleware never see MessagePort, Bridge, project ids, or constructor details. Application consumers supply the opaque `RuntimeFileSystem`; runtime execution receives the enhanced local filesystem via `KernelRuntime.fileSystem`.

2. **Bridge primitives are generic.** `createBridgeServer<T>`, `createBridgePort<T>`, `createBridgeCall`, and `createBridgeProxy<T>` work with any object, not just filesystems. This enables the app to serve a `FileManager` (which has methods beyond `RuntimeFileSystem`) through the same bridge infrastructure. `createBridgeProxy<T>(port)` eliminates the need for hand-written per-method stubs by using JavaScript's `Proxy` to auto-dispatch.

3. **Constructors normalize, not extend.** Each `from*` function converts a source API to exactly the `RuntimeFileSystemBase` interface -- the 11 primitives, no extra methods, no source-specific behavior leaking through.

4. **Owned binary transfer.** `extractTransferables` scans values for `ArrayBuffer` instances and includes them in the `postMessage` transfer list. A filesystem bridge clones borrowed provider/cache read results first, then transfers the boundary-owned copy; generic RPC handlers may transfer a buffer directly only when they own it and no retained state references it.

5. **Initialization safety.** `catchMessages(port)` buffers incoming messages until the server is ready, then replays them. This prevents lost requests during worker initialization.

6. **One serialization point per browser tab.** In the browser, all filesystem mutations flow through a single file-manager worker with a serialization queue. The bridge primitives enable multiple consumers (kernel workers, git, main thread) to connect to this single worker. This prevents the ZenFS TOCTOU race condition documented in `zen-fs/core#256`.

7. **Errors propagate with full context.** `BridgeError` preserves the worker-side error's name, stack trace, errno code, and metadata. The consumer-side proxy reconstructs a proper `Error` object, so `catch` blocks and error boundaries work naturally.

8. **Wire ids are kinds.** A wire schema's id fields use the owner's id schema ([TypeScript policy § 14](typescript-policy.md)). Inputs stay `string` (`z.input`); a validated handler receives the kind. Correlation ids (request, command, run, operation) have their own kinds even when their formats coincide, and a receiver never checks a correlation id's prefix. Enforced by `tau-lint/branded-id-field`.

## Naming Rationale

### Why `createBridgeServer` not `createFileSystemServer`

The function is generic (`<T extends Record<string, unknown>>`), not `RuntimeFileSystem`. Naming it `createFileSystemServer` would be misleading when it's used to serve a `FileManager` with 20+ methods. The name should describe what the function does, not just its most common use case (library API policy Section 5: "Describe the action, not the architecture").

### Why `exposeFileSystem` keeps the `FileSystem` prefix

`exposeFileSystem` is the worker-side counterpart to `createFileSystemBridge`. Together they form a named pair. While `exposeFileSystem` is generic (`<T extends Record<string, unknown>>`), its documented purpose and primary use case is filesystem exposure. The pair naming provides better discoverability than generic alternatives like `exposeBridgeService`.

## Open Questions

### Where do filesystem bridge helpers live?

```
@taucad/rpc/bridge  → generic object-over-MessagePort primitives
@taucad/fs-bridge   → filesystem-specific bridge adapters
@taucad/filesystem  → pure filesystem domain types/providers
@taucad/runtime     → consumes RuntimeFileSystem handles
```

Generic bridge primitives must not import filesystem or runtime code. Core filesystem must not import RPC or runtime code. `@taucad/fs-bridge` is the adapter package allowed to depend on both `@taucad/filesystem` and `@taucad/rpc/bridge`.

### Should `fromFsLike` accept Node.js `fs` directly?

Node.js `fs` has a `.promises` namespace matching `FsLike`, but raw `fs` is not already confined. Use `fromNodeFs(basePath)` for runtime execution because it adds OS-aware lexical containment and symlink-escape checks. Keep `fromFsLike` for browser/polyfill filesystems whose reachability is already defined by the supplied implementation.
