---
title: 'Filesystem Authority Policy'
description: 'The single-filesystem-authority invariant: one FM-worker authority per host, one provider instance per storage root, mounts as pure routing from persistent config, manifest-based discovery, cross-tab coherence, and webaccess handle lifecycle rules.'
status: active
created: '2026-07-13'
updated: '2026-12-01'
related:
  - docs/policy/filesystem-policy.md
  - docs/policy/revisions-policy.md
  - docs/research/github-repository-import-and-linked-revisions-blueprint.md
  - docs/policy/runtime-api-policy.md
  - docs/policy/project-manifest-policy.md
  - docs/policy/storage-policy.md
  - docs/research/headless-thumbnail-rendering-architecture-v4.md
  - docs/research/runtime-model-load-project-root-regression-v3.md
  - docs/research/tau-json-project-library-state-boundary.md
  - docs/research/tau-json-manifest-failure-recovery-blueprint.md
  - docs/research/pending-project-import-recovery-bootstrap-isolation.md
  - docs/research/filesystem-post-implementation-congruency-audit.md
  - docs/research/workspace-naming-and-storage-backend-abstraction.md
  - docs/research/workspace-immediate-disconnect-undo-blueprint.md
  - docs/research/rooted-filesystem-root-relative-path-unification.md
  - docs/research/client-host-topology-and-filesystem-authority.md
  - docs/research/agent-revisions-and-compute-cache-spike-closeout-blueprint.md
  - docs/research/agent-host-closeout-v2-charter.md
  - docs/research/filesystem-revisions-closeout-blueprint.md
  - docs/research/filesystem-capability-redesign.md
---

# Filesystem Authority Policy

Internal reference for filesystem topology: who owns storage, who may instantiate providers, how routing is configured, how projects are discovered, and how tabs stay coherent. Read/write semantics, watch pipelines, and RPC patterns stay in `docs/policy/filesystem-policy.md`; this policy governs the layer beneath them.

This policy absorbs the former "Backend & Provider Rules" of `docs/policy/filesystem-policy.md` (old Rules 11–13e — mapping table at the end). The ZenFS-era mechanics those rules prescribed (`resolveMountConfig`, `IndexedDBStore` preload) are retired; the live architecture is `MountTable` + `ProviderRegistry` + direct providers (`packages/filesystem/src/{mount-table,provider-registry}.ts`, `backend/direct-idb-provider.ts`).

## Rationale

The thumbnail refresh-loss bug class (v3 forensics) had two structural causes: every `mount()` created a fresh provider instance over the same backing store — for IndexedDB, multiple `DirectIdbProvider`s whose hydrate-once path indexes never learn of each other's writes — and mounts were registered by page lifecycle, so `/projects/<id>/…` stopped resolving the moment the user navigated away. Patching symptoms leaves the class alive. The fix is an invariant, derived from first principles in `docs/research/headless-thumbnail-rendering-architecture-v4.md` (Finding 5), that makes the browser filesystem behave like an OS filesystem.

## The Invariant

Requirements the filesystem must satisfy at all times:

| Req | Statement                                                                                                                                                                                 |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A   | One canonical authority-global namespace (`/projects/<id>/…`) resolvable at any time from any consumer — never dependent on which page is open                                            |
| B   | Heterogeneous storage roots: IndexedDB database(s), the OPFS root, N webaccess directory handles, ephemeral memory scratch                                                                |
| C   | Coherence: two reads of the same path through any route observe the same bytes; a write is immediately visible to every consumer in the tab                                               |
| D   | Reactivity: watchers fire for all writers — in-app, cross-tab, external-on-disk — including the appearance of new projects                                                                |
| E   | All consumers reach storage through one authority; runtime consumers receive writable rooted authored-data views, never the authority-global namespace; host-owned records follow Rule 15 |
| F   | Cross-tab safety: serialized writes and change propagation                                                                                                                                |

The invariant that satisfies them: **one provider instance per storage root, shared by every mount routing into that root; mounts are pure routing entries registered from persistent config at authority boot, never from page lifecycle.**

## Rules

### 1. Single filesystem authority per host

All filesystem I/O runs in one place per host — the file-manager worker in the browser, or the caller-supplied rooted filesystem in CLI/Node environments. Trusted administration uses the authority-global namespace to select and configure project and checkout routes. Runtime, GeoSpec, preview, chat, and headless consumers receive only an opaque rooted filesystem with full authored-data write semantics for one selected checkout; that capability's root is `''`, and host-owned records follow Rule 15. No feature worker may instantiate providers, open backing stores, or inspect global routes; file bytes reach it only through its rooted view's calls, with no shared file pool beside them. The main thread remains the host writer of asset thumbnail files declared by `tau.json`.

**Why**: Requirement C is unenforceable with more than one writer topology; every coherence mechanism in this policy assumes a single chokepoint.

### 2. One provider instance per storage root

A storage root is one IndexedDB database, the origin's OPFS root, one webaccess directory entry, or an explicitly named memory root. Exactly one provider instance exists per `storageRootKey`: `indexeddb:<database-prefix>`, `opfs:origin`, `webaccess:<workspaceId>`, or a caller-supplied `memory:<nonempty-scope>`. Reject missing, malformed, or cross-backend memory keys before provider lookup; never mint an implicit counter key. Mount resolution and scoped reads reuse that instance — per-mount fresh instances are forbidden. Webaccess workspace creation uses `FileSystemDirectoryHandle.isSameEntry()` to preserve the existing `workspaceId` when the user selects the same physical directory again; folder names are never identity. The store must reject an exact reconnect that would attach one physical directory under a second connected workspace id.

**Why**: Providers hydrate in-memory indexes once per instance (`DirectIdbProvider._paths`); two instances over one database means one instance's writes are invisible to the other's index — the ENOENT-despite-row-exists class.

CORRECT:

```typescript
// Mount resolution and standalone reads share the per-root instance
const provider = registry.getProvider(scope); // scope carries the canonical storageRootKey
```

INCORRECT:

```typescript
// Fresh provider per mount — second instance never sees the first's writes
const provider = createProvider(scope);
mountTable.mount(prefix, provider, config);
```

### 3. Mounts are pure routing, registered from persistent config

`MountTable` entries map a virtual path prefix to `(provider, providerBasePath)` by longest-prefix match — nothing else. Routing is registered at FM-worker boot and replaced from `ProjectRootConfiguration` whenever persisted project bindings change. Discovery returns physical locators; the main-thread project manager persists any newly discovered logical route and calls `syncProjectRoots()`. Page navigation must not mount or unmount routing; page lifecycle governs watch scopes and UI services only. Creating a rooted view captures the exact resolved mount entry, provider, storage-root key, and provider base path; later operations on that view never re-enter global longest-prefix routing.

**Why**: Requirement A — a path that resolves only while its page is open is not a filesystem, and every consumer that outlives the page (thumbnail worker, discovery, cross-tab events) breaks.

Reserve `/projects/<id>` for boot-owned persistent project routes and `/checkouts/<id>` for persistent linked-checkout routes installed from project-root configuration. A checkout route uses the project's storage root, resolves the linked checkout's private physical base, and is invisible to project discovery. Every configured project route, checkout route, and named memory fixture must already be canonical and be an immediate child of its reserved `/projects` or `/checkouts` family; reject `/`, either family root, ancestors, descendants, and overlapping bases before provider acquisition. Public dynamic mount/unmount is allowed only at `/previews/<instance>` and the boot-owned `/node_modules` projection, and both prefix and provider base must already be canonical before provider lookup. Authority bootstrap installs `/` directly through `MountTable`; no public dynamic root mount exists. Preview snapshots never replace a project or checkout route.

Serialize complete project-root configuration calls in invocation order. Disposal removes matching routes and discovery roots together; a later discovery scan must not recreate a disposed provider from stale topology.

### 4. Use the namespace owned by each boundary

Trusted authority and administration APIs take canonical authority-global paths such as `/projects/<id>/…`. A rooted runtime filesystem takes canonical root-relative paths such as `src/main.ts`, with `''` representing its already-selected root. Authority APIs require the leading slash; rooted APIs reject it. Both boundaries reject backslashes, URLs, drive-letter paths, control characters, noncanonical spellings, and traversal above their own root. Do not infer a project root from a filename or ambient "current project" state.

**Why**: Global paths select authority routes; local paths operate inside an already-selected filesystem. Mixing those namespaces leaks routing and authorization concerns into runtime code.

### 5. Project discovery is manifest-based

The authority owns a discovery plane: scan configured storage roots for `/projects/*/tau.json`, parse and validate manifests as untrusted input (`docs/policy/project-manifest-policy.md` Rules 4 and 14), preserve the physical `ProjectLocator`, serve the project list, and emit change events when projects appear or disappear. Use `FileSystemObserver` where available and visibility-aware polling otherwise. A recognized manifest whose generated identity resolves but whose declaration is defective is a routable project carrying a structured issue (`docs/policy/project-manifest-policy.md` Rule 15). An unreadable, oversize or foreign-schema manifest, or an adoption-required directory (including one that holds `.tau/` but no `tau.json`), quarantines only that entry with a structured status that names the reason; it must never sink the whole list. No discovery status depends on another directory: two directories that carry one project id are two `valid` entries, each at its own locator. Which copy a route binds is the library's question, answered against its route rows; until each copy has a row of its own, the library marks a copy no route binds as a conflict and never demotes the directory the persisted route binding names.

After discovery, the UI may left-join host-local `ProjectLibraryState` for recency, soft-delete visibility, and revision initialization. That row never establishes existence, supplies manifest content, or changes the physical locator. A missing row is seeded only after a valid manifest is discovered; an inaccessible, omitted, or incomplete root does not prove absence and must not trigger rebind or local-state cleanup. Only a recognized not-found/type-mismatch result from a complete current scan establishes absence; permission, security, and I/O failures remain uncertainty. React Query remains the current listing cache. The authority keeps one in-memory discovery index per tab under the contract in `project-directory-index.ts`. It is a listing cache. No value read from it decides a deletion, a reclaim of device state, an identity write or the absence of a project: presence is read from the directory under its locks, and absence is established by `verifyAbsent`, which is this rule's complete current scan. It persists nothing. A persistent projection needs its own measured need and review.

Project bootstrap MUST establish pending-operation quarantine before locator reconciliation. It reads the durable journal once per application session, derives the exact physical locator for each pending operation, and removes those locators from ordinary adoption, conflict, and route-cleanup decisions. Initial discovery then publishes unrelated valid projects before one fully observed session-owned recovery loop starts.

A linked remote bootstrap uses this same quarantine and recovery loop. Persist its exact operation id, storage locator, source and target ref identities, reviewed setup digest, and phase before exposing a provisional directory. Mark the operation-owned physical directory in protected control-plane metadata so a second client also quarantines it; a missing manifest is never permission to remove an unowned directory. Only the project revision actor may access the provisional rooted view, and only its checkout actor may mint the zero-or-one setup revision. Publish the verified authored tree and `tau.json` manifest last, then clear the bootstrap marker and journal in replay-safe order. Remote push acknowledgement is not part of local project publication.

Project listing classifies against a current discovery pass after this discovery-readiness barrier. Route access may instead use `verifyProjectRoute` only after journal quarantine is established and the complete configured topology is ready: the operation addresses the route by its route id (`/projects/<routeId>`), reads that exact installed mount's current strict manifest and the generated identity, verifies the identity against the route's project id under the existing project/physical-directory locks, performs no repair or rebinding, and rejects replaced mounts or superseded configuration. The manager rechecks its discovery epoch after verification and library-state enrichment. Missing, malformed, legacy, or mismatched bytes require complete discovery before deciding absence or rebinding; storage failure remains unavailable. Pending recovery operations retain the discovery-before-replay path. Neither path awaits recovery completion. A slow or failed operation produces a typed recovery state for only its own project. Failure to initialize the worker, read the journal, synchronize roots, or perform discovery remains a systemic error and must reject rather than appear as an empty library. Root-configuration changes synchronize authority routes and invalidate the React Query listing; they do not restart the session recovery loop.

**Why**: Existence is the manifest on disk (manifest policy Rule 1); a registry that must be told about projects locks out disk-level and agent-driven creation.

### 6. Cross-tab coherence has one mechanism

Cross-tab writes serialize via Web Locks (`tau-fs-write:<token>`, one hierarchical shared/exclusive lock set per changeset: filesystem policy Rule 5) and propagate via BroadcastChannel (`tau-fs-changes`) as one sequenced `(tabId, seq)` notice per changeset, where a gap is answered by a reset (filesystem policy Rule 25) — `packages/filesystem/src/cross-tab-coordinator.ts`. The provider index-repair fallback (consult the backing store on index miss before reporting ENOENT) is defense-in-depth for cross-tab races only; within a tab, Rule 2 makes index staleness structurally impossible. Do not add new coherence side channels.

### 7. Backend isolation

Each backend (`indexeddb`, `webaccess`, `opfs`, `memory`) is an independent storage system. A provider must never reach into another provider's storage root; operations on one backend must not affect another.

### 8. Scoped providers are cached; only authority operations may mutate them

Standalone providers (used to browse or discover a backend without mounting it, e.g. the files route grid) reuse the same per-root instances from `ProviderRegistry` (Rule 2). Feature code receives read-only discovery results, never a raw provider. Mutations normally use a mounted authority path; generic scoped `unlink`/`rmdir` APIs and Files-route mutations are forbidden. The narrow exceptions—journal-backed project commit at an allocated physical basename and confirmed permanent deletion at an observed `ProjectLocator`—remain named `WorkspaceFileService` authority operations. They take an explicit durable storage scope and exact physical path, acquire logical-project and canonical physical locks, re-establish identity, and publish ordinary authority invalidation/events. Directory invalidations include the physical identity because a pending locator may still be quarantined and therefore have no logical mount in a sibling tab.

Adopt and Repair are the named expected-manifest mutations. Adopt writes a strictly valid manifest into an adoption-required directory whose adoptability the authority re-establishes under its locks, restoring the id the route binding remembers only when `verifyAbsent`, under that id's lock, reads no other directory carrying it. Repair canonicalizes a degraded manifest only on explicit request, and never for a JSON syntax error. Choosing the canonical directory for a duplicate ID binds it only after a probe reads it holding the id under the project's locks, and only writes the binding; it never writes project files. Re-mint stays unimplemented until a copy's chat identities can be re-keyed. Never write a new manifest through a stale discovery result or a generic conditional-write surface.

Permanent deletion is locator-exact: it removes the one directory the person chose by its `ProjectLocator`, or else the directory the route binds. Before journaling, take the target from the current discovery and prove another copy by reading it: probe every other known location of the id under the project's locks, and set `copy` only when a probe reads one holding the id; with no copy proven, every root must be completely observed. The authority re-establishes the target's identity under the logical-project and physical locks before it deletes, proves the copy that waived the Trash again under the same hold and refuses (`copy-unproven`) when none holds the id, and revokes the project route only while that route is mounted on this directory. Other directories that carry the id are untouched. Check `deletedAt` and insert the pending operation in one existing IndexedDB transaction, unless another directory held the id when the operation was journaled; Restore rejects while that operation exists. What remains is answered by the authority under the same hold of the project's lock as the removal, before local cleanup: the other known locations are probed, and only when none holds the id does `verifyAbsent` decide; an unreadable location or root proves nothing and the cleanup waits. While another directory still carries the id, the device state keyed by it stays and a route bound to the deleted directory moves to a remaining copy that was just read; only the last copy's deletion, with absence proven by `verifyAbsent`, removes that state. An `absent` result that finds the id only in another directory is a conflict unless another directory held the id when the operation was journaled. The removal takes the manifest first, then every other entry, then the identity record, so a directory under removal is never listed or counted as a copy; one found with no manifest and an identity record naming the id is a removal a replay finishes, and one holding nothing is a husk answered as absent. A surviving copy that waives the Trash counts only when a fresh listing of its root names it exactly and it is not the target under another spelling, and a location under a pending delete of its own proves nothing. If a step of the removal fails, best-effort restore the identity bytes already verified, never the manifest, and retain replay state. A failed removal no longer restores the manifest: after a transient failure that the person then discards, the directory lists as adoption-required and its original `tau.json` is not restored, because the person consented to its removal when they confirmed the delete.

**Why**: Reads through a shared instance are coherent by construction. Raw provider mutation would bypass locks, invalidation, and change events; a named authority operation preserves those guarantees when no mounted logical route can safely identify the target.

### 9. WebAccess handle lifecycle is workspace-scoped

The `webaccess` backend is multi-workspace: every `FileSystemDirectoryHandle` lives behind a first-class `workspaceId` (plain `string`, `wsp_*` prefix) and is owned by the multi-store `tau-fs-handles` IndexedDB schema (`workspaces`, `handles`, `configs`, `meta`). The legacy single-`'root'` handle pattern is forbidden.

- Hand-off to the worker uses structured clone (handles are not transferable). The FM machine resolves the project's bound `workspaceId` from `configs[projectId]`, reads its handle from `handles[workspaceId]`, then mounts the webaccess prefix in a single discriminated call: `proxy.mount(prefix, { backend: 'webaccess', directoryHandle, workspaceId, preservePath: true })`. The worker is stateless w.r.t. webaccess identity — no `setDirectoryHandle` knob, no ambient "active handle" between RPCs.
- Permission must be re-requested from a user gesture after page reload. The FM machine surfaces a structured `unavailableReason` (`'missing' | 'disconnected' | 'permission'`) — silent downgrade to IndexedDB is forbidden (Rule 10).
- Disconnect removes only `handles[workspaceId]`; it MUST preserve workspace metadata, project configs, creation-location preference, and the on-disk marker. Undo conditionally restores the captured handle only while no newer handle exists. A known row without a handle is reported as `disconnected` telemetry, not a missing-handle warning.
- Generic connection resolves a matching live handle first and normalizes its marker to that id. Otherwise, a marker naming a known handle-less row reconnects that row with `minted: false`; a marker naming a row with a different live handle denotes a copy and receives a fresh id. Exact-id reconnect validates both live-handle ownership and the marker before writing and returns a typed `WorkspaceIdentityConflictError` on collision.
- Cross-workspace project access is forbidden. If a project's bound `workspaceId` does not match the currently active workspace, the FM machine must refuse to open and route through the `webAccessUnavailable` state (no implicit re-binding).

### 10. Product location selection never silently downgrades

Direct project creation accepts a product location (`Home` or one exact connected-folder `workspaceId`), never a caller-selected physical backend. Omitted locations resolve the latest successful direct-creation preference. Explicit locations win over that preference. A successful create updates the advisory preference only after its filesystem commit, config, local resources, and pending journal have completed; journal replay and duplication never consult or change it.

When File System Access capability is absent, Home is the only modeled location and the location picker is not mounted. When capability exists, creation surfaces list Home plus every known workspace, including permission-required and disconnected rows, and retain a Connect-folder action even when no workspace exists.

Every code path that fails to resolve an explicitly or implicitly selected webaccess workspace must throw `WorkspaceDirectoryRequiredError` with one of the typed `code`s (`'missing' | 'disconnected' | 'permission' | 'unsupported'`). A cancelled picker is not a failed project request: it preserves selection and draft, emits aborted telemetry, and shows no error. Call sites translate typed creation errors to actionable UI:

- `/projects/new` and chat creation block while the selected location is unavailable; a submission-time access race retains the form/draft and presents the exact Grant access or Manage locations recovery.
- Implicit Remix/import/demo actions use the remembered preference and the same typed presenter. Manage locations opens separately so source-route state remains mounted, and recovery never retries automatically.
- `/projects/$id`: the `ProjectUnavailableOverlay` indirection renders `WorkspaceUnavailableRecovery` (full-shell overlay, not a banner — the dockview underneath must be fully covered).
- Settings and `/files` retain workspace management independently of creation preference.

It is forbidden to catch a `WorkspaceDirectoryRequiredError` and fall back to Home or another workspace — a project's backend binding is immutable once written to `configs[projectId]`, and an uncommitted create must honor the selected product location.

### 11. Workspace IDs are generated; project bindings live in one place

Workspace identifiers must be minted via `generatePrefixedId(idPrefix.workspace)` from `@taucad/utils`. They are plain `string`s — there is no branded `WorkspaceId` type. Treat them as opaque identifiers: do not derive them from `handle.name`, content hashes, or any other property of the underlying directory (those values change as the user re-points or renames the folder).

`ProjectFileSystemConfig.workspaceId` is the **single source of truth** for the project ↔ workspace binding. The `fileManagerMachine` MUST NOT carry that identity as ambient context; the machine's `activeWorkspaceId` / `activeWorkspaceName` fields are per-init _outputs_ populated by `initializeServicesActor` and cleared on every `setRoot` transition. The machine MUST NOT mutate `ProjectFileSystemConfig` directly — there is no actor-side self-persist branch.

Any user-driven project binding change MUST go through the binding-transaction helper `bindProjectToWorkspace` on `useFileManager`. The helper performs three steps in order: (1) write `ProjectFileSystemConfig` with the new `{ projectId, backend: 'webaccess', workspaceId }`, (2) emit the `workspaceSwap` telemetry event, (3) dispatch `reloadWorkspace` (no payload) on the FM machine. Reconnecting a disconnected workspace is not a binding change: replace its handle under the existing id and dispatch `reloadWorkspace` without rewriting the config. The machine then re-runs `initializeServicesActor`, which reads the persistent record. Subsequent project loads are silent because that record already has the right binding.

Missing or stale bindings surface `WorkspaceDirectoryRequiredError('missing')` via the recovery overlay; a known workspace row without a handle surfaces `disconnected` and retains its id/name for exact-id recovery. Legacy projects without an explicit `workspaceId` are prompted on first load. The v2 → v3 IDB migration only promotes the legacy `'root'` handle to a regular workspace row — it does not auto-bind projects.

Ordinary discovery MUST NOT rebind a project away from a known incomplete workspace root. Historical duplicate identities may be repaired only by an explicit user-confirmed transaction after a fresh complete canonical-root scan proves one unique matching project id and provider path, the source row has no handle, and the config is unchanged. That transaction may update configs, creation preference, and now-unreferenced source rows; it must not write project files.

### 12. Project creation is journal → authority commit → local resources

Project creation and duplication MUST first persist one pending operation containing the explicit projectId, complete id-free manifest, authored file snapshot, exact allocated physical locator, storage identity, and intended local resources. They then call `WorkspaceFileService.commitPendingProjectDirectory()` with that immutable snapshot. The command validates every path and byte payload before mutation, acquires both logical-project and physical-directory locks, replaces only an exactly reserved manifest-less target, writes files deterministically, establishes generated identity, writes `tau.json` last, and verifies the separate project ID.

An import's snapshot is a **staging locator**, not its bytes (charter D12, EQ8). The import stages first, on the storage root the project is created on, under `.tau/staging/import-<operation>/`: `intent.json` holds the operation, the source pin, when it was written and, while the entries are written in place, the project directory they go to; before each batch a `ledger/<n>.pending.json` names the paths it will write, and after it a `ledger/<n>.json` record holds every staged path, size, mode, and the blob id, SHA-256 and kind measured from one read-back of what the batch wrote (EQ6; the decode checks only the zip CRC-32), each record carrying the time it was written. Where the root's rename is a metadata operation (`movesInPlace`: OPFS, Node) each file is written once under `tree/` and the commit moves it into the project. Where a rename copies (IndexedDB, a picked folder) a move would write every byte again, so each file is written once straight into the pending project directory, which has no `tau.json` and no identity until the commit, so no discovery lists it (I1); entries under `.tau` still wait under `tree/` and move in at commit, because a folder holding `.tau` without a manifest is one discovery offers for adoption. The in-place directory is **claimed exclusively**, under the lock its commit takes (`<storageRootKey>:<path>`): only when nothing is there, as the first of the name asked for, `name-2` … `name-20` that is free, with an owner marker (`.tau-import-owner.json`, naming the operation) written before any entry, and every later batch is written under that lock only while the marker still names the operation. Staged to move, the commit's directory is the first of those names nothing holds. The pending operation then carries `staging: { operationId }` and the chosen directory as its `providerBasePath`; its `files` carry only what the create adds. The commit holds the ledger's paths to the rules `files` is held to (every reserved spelling, through the registry's fold, including `.tau/import.json` and the owner marker), refuses an in-place directory whose marker names another operation, makes the folders and moves each staged file as bounded changesets or, in place, checks each by its size, sets executable modes, writes `files` and `.tau/import.json` (the facts measured from the staging's read-back, each file's mtime as stat reported it once placed, and the time the commit wrote the record, unversioned), then **lets go of the directory** (rewrites the intent without it and removes the marker) and only then writes `tau.json` alone, and removes the staging, so no staging left by a crash ever names a committed project. The record is a hint, never trusted as written: on a provider whose mtimes are trustworthy, the first digest request after the Project Index scanned the project (it costs an open nothing) takes an entry's blob id and SHA-256 only when the record's own mtime agrees with the time it carries (within two minutes), that time is within ten minutes of now, the file has exactly the recorded size and mtime (an older mtime is no proof: `cp -p`, `rsync -t` and unzip keep one), and the ids are well formed. A record seeds once per root and operation: a later rescan measures its files; it is then trusted as of the record's mtime, so a file written within the racy window of it is measured again (EQ7). Everything else, and every root without trustworthy mtimes, is measured like any file. The first revision's capture still digests what it reads: an object id that skipped its hash would be stored under an id nothing checked. A replay keeps what an earlier attempt already placed: an entry no longer staged must be at the target with its recorded size, or the commit fails and keeps the pending row; a replay that finds the project already committed removes the staging it left. A staging nothing will commit is removed: by its session on every failure, cancel and close (a create that failed after journaling keeps it for its recovery), and otherwise by `sweepStagedImports`, which removes a staging no journal row names and no live session holds once it has been still for ten minutes. A session holds its staging live from the first write until the create has journaled it: by a lock (`tau:import-staging:<operation>`) where Web Locks exist, and otherwise by a heartbeat beside the intent every minute, stopped before the staging is removed. Stillness is judged by the times the intent, heartbeat and last ledger records carry, and by a file's mtime only where the provider declares it trustworthy (IndexedDB reports none). Removing an in-place staging never deletes recursively: only the files its ledger names (pending records included), then the folders they leave empty, deepest first, and only while the owner marker names the operation and no manifest or identity has claimed the folder; a file anyone else put there, and the folders holding it, stay. The sweep runs on the creation root at the start of each disk import. The OPFS sweep of dead writers' staging leaves `import-` directories to it.

A desktop import from a folder pick or Open With is copied **host-side**, and the renderer never reads its bytes (D12 as built, W7.4). Electron main mints an opaque grant for each picked folder or opened file. The chosen path is resolved with `realpath`, so a chosen link is followed once, to its target. The grant is pinned to that resolved entry's path and its `dev`/`ino` (taken with `lstat` of the resolved entry) and to the minting window, and main publishes it to the services host. A window holds at most one full Open With batch plus 16 grants (`importGrantCapacity`), lets go of its oldest first, and loses them all when it closes; a connection resolves only its own window's grants. The renderer holds only `{grant, name}`, never a host path, and a picked import folder is not admitted as a root. Node protocol 12 serves the grant through `importSourceList` (paged at 1,024 rows), `importSourceRead` (a bounded range) and `importCopy`. Each source is opened `O_NOFOLLOW`, re-proved against the held descriptor, and copied through it into the batch write's temporary sibling: on Linux `copyFile` with `COPYFILE_FICLONE` from `/proc/self/fd`, elsewhere a streamed copy. `dev`, `ino`, size, mtime and ctime must match before and after the copy. The sibling is read once for its blob id, SHA-256 and content kind before the rename (I1, I2). The host entries then stage from those receipts, with no decode and no read-back. Drag-and-drop still reads bytes in the renderer (charter F5).

An existing valid manifest with the same generated identity is an idempotent committed result: replay resumes local library/chat/editor resources without rewriting project bytes. An invalid manifest, a conflicting generated identity, an unreserved basename, or an unsafe journal path is an ownership failure and must preserve the target and the pending row. After a committed result, persist the project route, synchronize authority routes, restore local resources, remove any legacy row, and only then clear the journal.

Direct create and duplicate calls await their own commit. Startup replay follows Rule 5: it is observed but does not block unrelated discovery, listing, or route access. Webaccess replay resolves the persisted workspace handle and permission for that operation; a missing workspace becomes a typed per-project recovery failure rather than an empty library. `memory` remains rejected with `WorkspaceDirectoryRequiredError('unsupported')` because durable projects require durable storage.

The transaction is the only legitimate way to write seed files. UI surfaces (`/projects/new`, duplicate, remix-from-publication, and import) MUST go through the project manager; ad-hoc mount/write flows are forbidden because they omit journal ownership, locks, route synchronization, or manifest verification.

### 13. Home resolves one pinned engine; `initialBackend` is required

Mount product filesystem providers through `HomeFileManagerProvider`. The root wrapper resolves Home's profile-local engine once, and nested wrappers inherit the same result. `initialBackend` remains a required prop on the lower-level `FileManagerProvider`; its TypeScript surface compile-time-rejects `webaccess` without an accompanying `projectId` so a workspace-bound FM can only be mounted inside a project route.

For an unpinned profile, prefer OPFS only when a worker probe confirms synchronous access handles; otherwise select IndexedDB. Persist that choice atomically immediately before Home's first materializing write, and never re-probe a pinned profile. Configure exactly one built-in discovery root from that selection. Never expose, persist, or infer a user-selectable backend default.

The authority worker's private `/` fallback remains IndexedDB; it is infrastructure, not a second product workspace. Home project paths route through the selected discovery root installed by `ProjectRootConfiguration`.

### 14. Provider disposal is keyed by canonical `storageRootKey`

`ProviderRegistry` caches one provider per canonical `storageRootKey`. Webaccess entries MUST NOT be keyed by `handle.name` — two folders can share a name and one physical directory may be renamed. The filesystem client exposes `disposeStorageRoot(storageRootKey)`, which disposes exactly that provider. Changing, disconnecting, restoring, reconnecting, or repairing a workspace disposes each affected `webaccess:<workspaceId>` before the next route sync/read; a successful multi-binding repair performs one root synchronization after its durable commit. Whole-authority teardown uses `disposeAll()`.

Failure to dispose after replacing a handle is a bug — the registry would otherwise continue serving the previous provider instance under the stable root key.

After provider initialization settles, `getProvider()` must verify that the promise map still owns that exact pending promise. If disposal or replacement revoked it, dispose the resolved provider and reject the original caller; never return a provider whose root key is no longer current.

### 15. Rooted views are the runtime reachability boundary

`WorkspaceFileService.createRootedFileSystem(authorityRoot)` must resolve `authorityRoot` once to an exact project or checkout mount and return the ordinary full read/write/watch filesystem surface rebased to the root-relative namespace. Reads, writes, directory operations, rename operands, existence checks, and watches all resolve segment-by-segment inside that captured subtree. Public rooted operations accept only canonical paths (`''`, `main.ts`, `lib/part.ts`), so dot segments never reach provider I/O; a mount replacement invalidates the captured view instead of retargeting it.

The captured mount entry also owns every post-I/O side effect. An admitted old-provider operation may complete against that provider, but it must not update a replacement route's pool, tree, or watches. Qualify remote facts with the existing physical pair `{ storageRootKey, providerBasePath }`; apply them only to matching projections after provider refresh completes.

The view is not read-only. Source files, generated files, `.tau/cache`, and project-local `node_modules` remain writable and persist through the underlying provider. Preserve those semantics rather than introducing cache-only writes or a general rights matrix. Runtime and headless code receive the opaque filesystem and local path only; checkout selection and authority-global routing remain in trusted composition code.

The host-record ownership exception is the registry's `records` class: agents may read but not author `.tau/chats/**`, `.tau/runs/**`, `.tau/export/**`, `.tau/artifacts/**`, `.tau/tool-results/**`, `.tau/offloaded-tool-results/**`, `exports/**`, or `thumbnail.webp`. Hosts write every record through the protected owner path of the selected checkout's authority; they do not use a parallel store or bypass the checkout's rooted watch plane. Enforce this at the authority-owned admission boundary for every agent-reachable mutation route, including tools and agent-authored CAD/kernel code, not only one RPC wrapper. Reject canonical protected mutations before provider I/O; establish equivalent backing-object ownership for aliases before mutation. Preflight direct/batch writes, appends, both rename operands and ancestor removal/replacement before the first mutation; authorization preflight does not promise an atomic storage transaction. Refuse an unsafe route when its confinement cannot be established, including native execution with unqualified ambient filesystem access. Do not remove normal authored-data writes, hide readable records, or expose a raw provider/shared mutable buffer that bypasses the boundary. Protection follows the captured logical view and record ownership, never the spelling of a backing path.

Authenticated host event/control writers use the same storage authority through its protected owner path; a caller-supplied flag or claimed actor identity must not grant that access. E-D requires remote agent hosts to append through the workspace authority, not a local shadow log. Its durable acknowledgement contract is owned by the filesystem context policy; local rooting, an advisory lock file or best-effort diagnostic append does not qualify ownership, fencing or durability. These rules state the required boundary, not that current rooted/provider adapters already implement it.

**Why**: Reachability is enforced once, before provider I/O, without asking every runtime layer to reproduce authorization logic.

### 16. Private stores and control metadata live outside authored identity

Every workspace has exactly four storage classes, each with one owner; a byte is never in two of them and none is inferred from a path spelling alone:

| Class                                                                                                                                                                                                                                                        | Owner and location                                                                                      | Authored identity                                                           | Agent's rooted view                                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Authored: `tau.json`, sources, inputs, authored `.tau` controls, `.gitignore`, and `.gitattributes`; generated `.tau/types/**`, `.tau/tsconfig.generated.json`, and `.tau/lockfile.json` remain authored-class but unversioned                               | The selected checkout under the single authority; the path registry alone decides versioning            | Yes only where the registry says `versioned`; these bytes form the revision | Read and write (Rule 15)                                                                                    |
| Records: `.tau/project.json`                                                                                                                                                                                                                                 | Project identity lifecycle under the live-root authority; hosts write, discovery observes               | No                                                                          | Hidden from authored views; fresh identity verification uses trusted authority                              |
| Records: `.tau/workbench/**`                                                                                                                                                                                                                                 | The live-root authority; agents and the page write, UI watches                                          | No                                                                          | Read and write (Rule 15)                                                                                    |
| Records: `.tau/chats/**`, `.tau/runs/**`, `.tau/export/**`, `.tau/artifacts/**`, `.tau/tool-results/**`, `.tau/offloaded-tool-results/**`, `exports/**`, `thumbnail.webp`                                                                                    | The selected checkout authority's protected owner path; hosts write, agents may only read               | No                                                                          | Read-only (Rule 15, I-MASK)                                                                                 |
| Cache: `.tau/cache/**`, `node_modules/**`                                                                                                                                                                                                                    | Regenerable storage in or composed over the selected checkout; never a private compute-store projection | No                                                                          | Read and write; watch behavior follows provenance and Rule 26                                               |
| Control plane: revision objects, refs and transactional metadata; binding, epoch, head-routing and idempotency state (`.git/**` on every host, `.jj/**` wherever in the tree they sit, `refs/tau/*`, and a root's `.tau/binding.json` and `.tau/staging/**`) | The revision authority, written only through `RevisionPort` and authority admission                     | No: a revision hash never covers its own store, refs, or control state      | Refused by every view, before provider I/O; the unmasked authority is reachable only by trusted composition |

Classification is trusted and structural, never a glob: the authority names each class at admission, the generated ignore file is a convenience barrier, and a post-snapshot membership audit proves that no record, cache, control, or private byte entered a revision and no authored `.tau` control was excluded. Already-tracked bytes stay tracked; force-add attempts and symlink escapes into a private store are refused.

Do not infer that every `node_modules` tree is unwatched. Immutable composed dependency overlays stay outside ordinary content watches; live runtime dependency trees retain the dependency watch and invalidation behavior required by `docs/policy/filesystem-policy.md` Rule 26.

Private capability stores are outside the four workspace classes: keep the executing host's compute L2 and every future per-host derived store physically outside every authored project root, revision root, and linked checkout. Candidate checkouts share that store through a capability, never through a copied cache inside the checkout.

Deleting one project releases that project's owners and pins in the private store, not the workspace store; two workspace grants stay isolated even for identical content; a moved physical host starts cold with no implicit store transfer. Ordinary garbage collection and candidate or worker teardown preserve every pin a live owner holds; an explicit clear-all refuses while such pins exist, or first moves the required content under an existing durable artifact owner.

**Why**: The revision id is the outer cache key and must be stable across hosts, so nothing host-local, transactional or derived may enter it; the agent is confined by placement, so nothing it can reach may alter control state.

These four classes are ratified. `classify()` is their sole executable registry: callers never infer class, versioning, agent access, watch plane, or generated ignore membership from ad hoc prefixes or globs.

Control-plane paths are refused by every composed view before provider I/O, whichever consumer the view serves and whichever operation reaches it — a read, a walk, a search, an archive, a copy or a transfer. The unmasked authority is reachable only by trusted composition: the revision port, host record writers and project-directory lifecycle. A consumer-facing content operation that runs over the unmasked authority is a bypass, not a shortcut.

### 17. What a path policy must satisfy

A path policy is one function, `classify(path) → PathClassification`, answering four questions about every path in a project: its storage class (Rule 16), whether it is `versioned`, its `agentAccess` (`read-write`, `read-only`, `hidden` — `hidden` is hidden from people too), and its `watch` plane. It is a `.gitignore` that answers four questions instead of one. Tau's instance, `tauPathPolicy`, is the registry table in `packages/filesystem/src/path-registry.ts`; it describes Tau's reserved layout and is not user-editable. The person's own ignore rules stay in their `.gitignore`, whose generated block is derived from the same rows.

Every path policy — Tau's or a test's — satisfies these:

| #   | Property                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PP1 | **Total**: `classify` answers for every canonical relative path; it never throws and never returns a partial answer                                                                                                                                                                                                                                                                                                                                                                                                                       |
| PP2 | **Hidden is inherited**: if a directory is hidden, every path beneath it is hidden, at any depth                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| PP3 | **Fold, then match every registry row; match repository stores at any depth**: normalize every segment to NFC, lower-case it, strip trailing dots and spaces, and drop its `:` suffix before matching. A repository store's row (`.git`, `.jj`) matches the folded segment wherever it appears, so the answer depends on neither repository depth nor spelling; Tau's own control files (`.tau/binding.json`, `.tau/staging`) are root-only, like every `.tau` row                                                                        |
| PP4 | **Project-relative, and the view owes the rebase**: `classify` takes a path relative to the project root (the `.tau/*`, `exports` and `thumbnail.webp` rows are root-matched by design). The Home `/` view rebases project, checkout and preview descendants before classification; other parent views either rebase or do not serve them. PP3 makes the control plane safe regardless                                                                                                                                                    |
| PP5 | **`versioned` agrees with what stock Git tracks, through the fewest lines**: the reserved `.tau` fallback contributes `/.tau/*` followed by a `!` line for each versioned row directly inside it (never `/.tau/`, which git cannot re-include beneath); an unversioned row contributes a line only when that head does not already cover it and Git does not leave it untracked by itself (`selfIgnored`: `.git`) — see the [project Git policy](project-git-policy.md); filesystem folding remains the capture boundary's responsibility |
| PP6 | **Unversioned is never less restrictive than versioned for an agent** is _not_ required — generated and cache rows (`.tau/types`, `.tau/lockfile.json`, `.tau/cache`, `node_modules`) and the `.tau/workbench/**` records row are unversioned and agent-writable by design; the workbench row is UI-watched; recorded so nobody "fixes" it                                                                                                                                                                                                |

Hiding a path also means refusing to remove or move beneath it (CI1): a composed view walks the subtree of a recursive removal or a directory move first, refuses the project's own control plane and reserved records to every consumer, and refuses a nested store to an agent while a person's removal carries it with its directory. The same mask filters the view's watch stream, since an event names paths nobody asked about.

A row therefore carries two independent facts, never one flag for both: `anchored` is the generated ignore pattern's spelling, and `match` (`'root' | 'segment'`) is how the row classifies a path. Conflating them is what let a nested `.git` be captured into revisions and written by an agent.

Every row of Tau's own registry is compared as the filesystem folds it rather than as spelled — case, trailing dots and spaces, and a segment's NTFS data-stream suffix (`.git::$INDEX_ALLOCATION/config` is `.git/config`). One rule, no row that is reserved under one spelling and the person's under another: a revision tree has never been allowed to carry a case alias of a reserved path (`portable-tree.ts` refuses it before materializing), so classifying one as authored only moved the failure to a commit nobody could check out. Accepted cost: on a case-sensitive disk a directory a person named `Exports` is Tau's `exports`. Win32 8.3 short names (`GIT~1`) are a recorded non-goal — no Windows target ships, and the alias is minted by the filesystem rather than spelled by a caller.

PP5 is a property of the rows, not of every spelling of them: the generated block is the person's own `.gitignore`, which git matches case-sensitively on a case-sensitive disk, and widening it with Tau's fold would put Tau's case rules into their file. The capture's `exclude` (`!classify(path).versioned`) is what keeps a folded spelling out of every tree. The same holds in the other direction under the `/.tau/*` head: on a case-sensitive disk `.tau/Parameters/x` is versioned by `classify` but ignored by stock Git, because the `!/.tau/parameters` negation is spelled as the row is; Tau's capture still carries it.

There is no user-configurable policy, no per-project policy file, no plugin API for rows and no policy registry. If a second layout becomes real, inject its policy into both halves of the capability and pass that policy's own layout (rows and reserved directory) to `generatedIgnoreContent`; the properties above still apply.

**Why**: The mask, the capture filter and the generated ignore file are three readings of one table; they agree by property, not by coincidence.

## Anti-Patterns

- Creating a provider per mount, per page, or per call. One instance per storage root, always (Rule 2).
- Mounting project routing from page/component lifecycle, or unmounting it on navigation (Rule 3).
- ZenFS-era patterns: `resolveMountConfig`, per-instance data preloads, the `tau-fs` single-store schema. The API is removed; any doc or comment prescribing it is stale.
- Keying anything webaccess by `handle.name` (Rules 2 and 14) or holding an ambient "active handle" in the worker (Rule 9).
- Catching `WorkspaceDirectoryRequiredError` and falling back to another backend (Rule 10).
- Adding a second cross-tab coherence channel instead of using `CrossTabCoordinator` (Rule 6).
- Treating `ProjectLibraryState` as a discovery registry or using it to recover manifest fields (Rule 5).
- Passing an authority-global bridge, a shared buffer of file bytes, project id, or global `/projects/<id>` path into runtime/headless code instead of issuing a rooted view (Rules 4 and 15).
- Reintroducing read-only source views or cache-only write allowlists; full authored-data writes remain available, with the registry's complete host-record ownership exception (Rule 15).
- Writing revision store, ref, binding or epoch state through the authored filesystem surface, excluding it by a blanket `.tau` or `dist` glob, or copying a private cache into a candidate slot (Rule 16).

## Rule Mapping (former filesystem-policy numbering)

Code and docs citing the old numbers resolve here:

| Old (`filesystem-policy.md`)               | Here                             |
| ------------------------------------------ | -------------------------------- |
| Rule 11 — Backend isolation                | Rule 7                           |
| Rule 12 — Standalone instance safety/reuse | Rule 8 (ZenFS mechanics retired) |
| Rule 13 — WebAccess handle lifecycle       | Rule 9                           |
| Rule 13a — No silent backend downgrade     | Rule 10                          |
| Rule 13b — Workspace IDs / binding         | Rule 11                          |
| Rule 13c — Creation transaction            | Rule 12                          |
| Rule 13d — Root FM backend selection       | Rule 13                          |
| Rule 13e — Standalone cache keying         | Rule 14                          |

## References

- Implementation: `packages/filesystem/src/{mount-table.ts,provider-registry.ts,cross-tab-coordinator.ts,workspace-file-service.ts}`, `packages/filesystem/src/backend/direct-idb-provider.ts`, `apps/libs/files-ui/src/filesystem/handle-store.ts`, `apps/libs/ui-core/src/filesystem/workspace-errors.ts`, `apps/ui/app/machines/file-manager.{machine,worker}.ts`
- Research: `docs/research/headless-thumbnail-rendering-architecture-v4.md` (Finding 5, R3)
- Research: `docs/research/runtime-model-load-project-root-regression-v3.md` (rooted runtime filesystem boundary)
- Research: `docs/research/workspace-naming-and-storage-backend-abstraction.md` (Home identity and engine pinning)
- Related: `docs/policy/filesystem-policy.md` (read/write/watch/RPC rules), `docs/policy/project-manifest-policy.md` (discovery contract)
