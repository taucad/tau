---
title: 'Progressive Loading Policy'
description: 'How Tau web documents are delivered and loaded, and what a region shows while it waits: route classes, static shells, client facts, load tiers, budgets, the hand-off contract, the service worker, and loading states.'
status: active
created: '2026-11-16'
updated: '2026-12-25'
related:
  - docs/research/progressive-loading-architecture.md
  - docs/research/loading-states-ux-blueprint.md
  - docs/research/cloud-open-loading-states.md
  - docs/research/home-projects-skeleton-restoration.md
  - docs/research/phone-open-chat-session-restart.md
  - docs/research/first-visit-precache-open-stall.md
  - docs/research/offline-pwa-blueprint.md
  - docs/research/app-state-orchestration-charter.md
  - docs/policy/ssr-bundle-policy.md
  - docs/policy/page-composition-policy.md
  - docs/policy/ui-policy.md
  - docs/policy/ux-policy.md
  - docs/policy/accessibility-policy.md
  - docs/policy/react-policy.md
  - docs/policy/worker-policy.md
  - docs/policy/testing-policy.md
---

# Progressive Loading Policy

Internal reference for how `apps/ui` documents reach the browser, what each route loads before, during and after its first input, and what a region shows while it waits.

## Rationale

The critical path had no owner: a first-party change put the AI SDK on every document (+143 KB on the wire), per-visitor cookies made documents depend on the request, and the progressive-enhancement pieces existed only as one-offs. These rules make delivery a build output with one registry, keep heavy modules in a deferred tier behind measured budgets, and let a native input work before any bundle arrives. The architecture, measurements and rulings are in `docs/research/progressive-loading-architecture.md`.

What a wait looks like had no single owner either. A project opening from the cloud drew a spinner, a title and a sentence in each of ten panes, named the same step three times at once, taught storage words ("on this device") and offered one "Try again" per pane. Rules 15 to 22 give every wait one model: the region's own frame, its content's shape, and one status whose words the wait has to earn. The review is in `docs/research/cloud-open-loading-states.md` (Part 5).

## Load tiers

| Tier           | Contents                                                                                                                        | Arrives by                                     |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| T0 Frame       | HTML, critical CSS, the client-facts head script, native inputs. Works before any module evaluates                              | The document                                   |
| T1 Interactive | Entry, root, route module, the runtime's core, the composer: the class's `interactive` roots and their static closure           | `modulepreload` in the document                |
| T2 Deferred    | Viewer and three.js, kernels and wasm, chat transport and `ai`, the editor, telemetry, runtime logic not needed for first input | `import()` started by a fact its owner reports |

## Status on main

Rules marked _pending_ state the target; the named work package lands their enforcement. Do not claim a pending mechanism exists.

| Mechanism                                                   | State on main                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Route-class registry, project static shell (PL3)            | Built. `project` is `static-shell`; Home is still `function`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Home static shell at `/` (PL4)                              | _Pending_. Home's class says so in `route-classes.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Interactive-tier cut (PL5)                                  | _Pending_. `critical-budget.json` lists the editor and three.js as `knownHeavy` for `project`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Client facts (PL2), runtime entry cut (PL1), hand-off (PL6) | Built                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Shared `Deferred` tier boundary (P3)                        | _Pending_. Deferral is per site today                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| One service worker from the registry (PL7)                  | Built. `app/offline/service-worker.ts` answers the project and Home shells cache-first and each loader-less app page's offline document and, for every other navigation, Tau's offline notice `offline-only`. Its install holds the boot tier: the answered classes' closures, the held roots (`workerHeldRoots`: Settings) and the file service's two workers (`bootWorkers`). The build writes the catalogue beside it. Activation keeps the current and the previous activated version's files (offline PWA blueprint OW2). The rest of the catalogue fills after activation, in batches the app pages ask for at idle, and an update to a whole device stores its diff in its install event (OW3)                                                                                                                                                                                                                                                                                                                                       |
| Wait ladder (rule 16)                                       | Built (`utils/wait-timing`): 300 ms (`skeletonDelayMilliseconds`, `wait-skeleton`), an indicator at 300 ms (`indicatorDelayMilliseconds`, `wait-reveal`), 1,000 ms (`detailDelayMilliseconds`, `wait-detail`), 10,000 ms counted from the last progress (`useWaitClock`'s `progress`; `WaitIndicator`'s `progress` and `progressKey`) and 500 ms. The code pane and History reveal their bars at 300 ms; the viewer's pill reveals at 300 ms and holds 500 ms like every indicator                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| One voice for a project open (rules 15 and 17)              | Built. The viewer (`ViewerWaitStatus`) is the open's one status, one pill until the open's model is drawn (`OpenWaitRecord`). A shared project's page draws the same pill from its first screen (`ShareOpeningScreen`), on the same clock. The chat lane keeps `ChatLaneFrame` and the other ten pane bodies keep their frame, all drawing `ProjectWaitSkeleton`; `ProjectSyncPlaceholder` is deleted. A phone sheet at full shows the status in its header (`CoveringSheetStatus`) and the covered viewer is `inert`. Editor startup: the workspace frame's lanes draw their shapes and the viewer's pill on the open's clock (`openWaitContext`, `useOpenWaitStart`), and the panes that take over (a pane's chunk, a phone surface, the viewer's frame, the transcript, the first build's "Rendering" pill) keep that clock; Parameters' manifest wait and the chat gate draw shapes, not sentences. _Pending_: that header slot in the chat sheet once `ChatHistory` has mounted, for a wait for the model's files after the chats open |
| One label and a numbers-only detail line (rules 18 and 19)  | Built. `project-open-copy.ts` has one label, its slow words and no running-step sentence; the detail line is numbers only; the viewer's pill always shows a percentage, which only moves forward (`viewer-wait-progress.ts`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| One notice and one announcement (rules 21 and 22)           | Built for a project open: `ProjectSyncAnnouncement` is the one live region and says one label; the stage's failure card is a labelled group (`ViewerStage` `live: false`); panes draw no action; a covering sheet shows the notice in its body. A failed download of the model's files stays the stage's own `alert`, since no route region says it. _Pending_: the project route's role test over a whole open                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

## Rules

### 1. Put every route in one route class

Every entry under `app/routes` belongs to exactly one class in `apps/ui/app/lib/route-classes.ts`. A class states its delivery (`static-shell`, `prerendered`, `function` or `cdn-ssr`); a guarded class also states its `interactive` roots, and its budgets live under its id in `apps/ui/critical-budget.json`. The registry is the one source for the prerender list (`static-paths.ts`), the static shell edge function's paths (`staticShellEdgePaths`) and the generated routing block of `netlify.toml` (`renderNetlifyShellRouting`), the roots of the critical-path guards (`scripts/critical-path.mts`) and the shell checks. Never hand-edit the generated `netlify.toml` block or add a shell path elsewhere.

**Why**: before the registry six files had to agree on how a route was delivered.

**Enforced by**: `app/lib/route-classes.test.ts` (every route module has exactly one class; the generated `netlify.toml` block is held verbatim).

### 2. Keep a static-shell document a build output

A `static-shell` document's bytes depend on the deploy and nothing else. Never read cookies, headers, the user agent or the clock to render it, and never render the shell's placeholder parameters (`shellSentinel`, `__shell`) into text, attributes or loader data. Today this is the `project` class (`/w/:workspace/:project`, prerendered at `/w/__shell/__shell`); Home joins it with PL4, and until then the `/` server render stays session-neutral on the function. Resolve Home's authentication client-side from the shared session, never from a separate first-paint hint.

**Why**: one neutral document per class and deploy is cacheable at the CDN, testable ahead of time and the same on web, desktop and `tau serve`.

**Enforced by**: `pnpm nx run ui:check-static-shells` (`apps/ui/scripts/check-static-shells.mts`): neutral bytes for two different visitors, deterministic bytes, function-equals-shell, skew build id, header parity and the sentinel guard.

### 3. Carry per-visitor facts only in the client-facts record

A per-visitor fact reaches first paint only through the client-facts record (`apps/ui/app/lib/client-facts.ts`, `localStorage` key `tau-client-facts`): its owner writes it with `writeClientFacts`, the inline head script `clientFactsScript` (served from `hooks/use-theme.tsx`) applies it to `<html>` before the body parses, and React reads it with `useClientFact`, whose server snapshot is the neutral default. Never add a cookie the server reads for presentation. The legacy theme cookie survives only for the one-time migration route (`routes/action.migrate-theme.ts`).

CORRECT:

```ts
writeClientFacts({ sidebarOpen: false });
```

INCORRECT:

```ts
// Read in a loader to pick the initial render.
Cookies.set('tau_sidebar', 'closed');
```

**Why**: an `HttpOnly` or server-read cookie forces a per-request render and cannot serve a static document.

### 4. Express visible pre-hydration facts in CSS

A fact that changes what is visible before hydration is expressed in CSS keyed on a class, attribute or variable the head script sets on `<html>` (for example the theme class, `data-sidebar-closed`, `data-pointer-cursors`). Where text differs, render every variant and let CSS select one; where size differs, reserve it with a CSS variable. Keep `clientFactsScript` and `applyClientFacts` in step; the parity test in `client-facts.test.ts` runs both. A fact with no CSS expression waits for hydration and must not shift layout when it arrives (the consent banner mounts after hydration as a fixed overlay).

**Why**: React hydrates against the neutral markup, so anything the person sees before then must come from CSS, not a second render.

### 5. Import heavy modules only through a tier boundary

Modules on the heavy list (`heavyModules` in `apps/ui/scripts/critical-path.mts`: `ai` and `@ai-sdk/*`, `three`, `@react-three/*`, `@taucad/runtime`, kernel packages, the editor, telemetry and error-reporting SDKs) are reached only by `import()`. A static value import is allowed only in a file listed as a `deferredLeaves` entry, which only a dynamic import reaches. `import type` is unrestricted.

CORRECT:

```ts
const { streamText } = await import('ai');
```

INCORRECT:

```ts
import { streamText } from 'ai'; // in a module on a route class's static graph
```

**Enforced by**: G1 `tau-lint/no-static-heavy-import` (error, `.oxlintrc.json`, scoped to `apps/ui/app` and the app libraries it composes; `known` lists only shrink); G2 `apps/ui/app/lib/critical-graph.node.test.ts` (transitive reach per class, import chain printed, lint options held equal to the heavy list).

### 6. Keep the runtime entry to first input

The app runtime's entry imports only what is needed to accept the first input. A runtime child whose logic is not needed for that loads through the existing D5 loader form (`async () => import(...)` in `app/runtime/app-runtime.ts`) behind a facade from `app/runtime/deferred-child.ts`: its initial snapshot stays synchronous, events sent before the load are queued in order and replayed, and a failed load is the child's first fault. Add no second loader form and no second runtime root.

**Why**: the runtime entry was the +143 KB regression; synchronous snapshots keep server and client renders equal.

**Enforced by**: `apps/ui/app/runtime/import-boundary.node.test.ts`; `deferred-child.test.ts`.

### 7. Stay within the interactive-tier budget

Each guarded class's T1 closure stays within its brotli bytes, request count and largest-chunk numbers in `apps/ui/critical-budget.json`, in its one `adaptive` entry: every web, desktop and `tau serve` bundle is the one adaptive build (adaptive app deployment mode W12), measured on `ui:build`. The entry was first written from `main` with `--write`; gate G1's record holds the proof that the adaptive increment over the retired self-host build stayed within +2 requests, 1 % of bytes and 1 % of the largest chunk. The file is a ratchet: growth past the tolerance fails, landing under by more than the ratchet margin fails until the budget is lowered (`--write`), and a heavy family in a class's closure fails unless listed under its `knownHeavy` with the package that removes it. Raising a budget is a one-line change whose commit states the reason.

**Why**: only the build output sees bundler merges and packages reached through other packages.

**Enforced by**: G3 `pnpm nx run ui:check-critical-budget` (`apps/ui/scripts/check-critical-budget.mts`), over `.vite/manifest.json` and the module-id manifest from `@taucad/vite/module-id-manifest`. The PL5 targets (about 400 KB Home, 600 KB project on the wire) are confirmed after its first cut.

### 8. Follow the hand-off contract when a rich surface replaces a native one

A surface that a richer one replaces follows the hand-off contract (`apps/ui/app/components/hand-off/`): the native element is served in the document and accepts input from first paint, is created once per load, occupies the rich surface's final box, and hands over value, selection, focus, scroll and a queued submit in one commit (adoption waits for an open IME composition). If the rich module never arrives the native element stays usable and a queued send waits. Use `HandOffSlot` and `useHandOffAdoption`; do not write a second recorder.

**Enforced by**: the shared kit `apps/ui/app/testing/hand-off-contract.tsx` (`describeHandOffContract`: delayed adopter, no lost character, single mount), applied in `hand-off-slot.contract.test.tsx` and `chat-early-input.contract.test.tsx`; `hand-off.test.ts` holds the inline and bundled recorders to the same state.

### 9. Draw a deferred region's real frame and start it on a fact

A deferred region draws its real frame at final size in the document, and its content replaces the frame in place (loading follows rules 15 to 22, [Page Composition Policy](page-composition-policy.md) rule 11 and [UI Policy](ui-policy.md) §5). The load starts on a fact an existing owner reports (composer ready, canvas visible, a pane admitted), never on a timer, and a failed load shows a retry, as `DeferredProjectChatRoute` in `routes/w.$workspace.$project/route.tsx` does.

A suspensey resource (a stylesheet with a `precedence`, a lazy chunk, `use()` of a promise) first renders in its layout's first commit, or under a Suspense boundary below any provider that owns an external lifetime (a chat session, an actor, an observation). Never let a later commit re-suspend a boundary above such a provider: in a synchronous update React shows the fallback of a boundary that already shows content, the hide runs the provider's effect cleanups, and its store frees what the provider held. Both workspace layouts render `DockviewStyles` at their roots, and `ChatInterfaceSessionGate` gives the layout its own boundary below `ActiveChatProvider`.

**Enforced by**: `chat-interface-mobile.session.test.tsx` (a phone open creates the focused chat's session once while the docks' stylesheet loads, and a later suspension waits under the gate), `use-chat-session.test.tsx` (no child sees a disposed session after a suspension under the gate), `focused-chat-gate.test.tsx`, and the layout tests that the phone and desktop roots render the docks' stylesheet outside the session gate (`chat-interface-mobile.test.tsx`, `chat-interface-desktop.test.tsx`).

**Pending (P3)**: a shared `Deferred` boundary (`tier`, `startOn`, `frame`) and the lint rule that requires it are not built; until then each deferred site states its start fact in code.

### 10. Keep the viewer and kernels in the deferred tier

The viewer is deferred. Never put three.js, a kernel or wasm in an interactive tier. Never `modulepreload`, `preload` or `prefetch` a kernel, wasm or worker asset in any document. What the service worker may store, and what its boot tier may not hold, is rule 12's, not this rule's. Kernel compilation runs off the main thread (a worker, streaming compile in `packages/runtime/src/framework/wasm-loader.ts`). Holding kernel requests until the useful mark was withdrawn by measurement (2026-11-15); do not add such a hold without a new measurement.

**Enforced by**: `check-critical-budget.mts` "no early kernel" (no document may preload a wasm file, worker or kernel chunk) and its heavy-family check. Today `project` lists `three`, `react-three` and `editor` under `knownHeavy` until PL5 removes them.

### 11. Serve every document cross-origin isolated

Every document, whoever serves it, carries `Cross-Origin-Opener-Policy`, `Cross-Origin-Embedder-Policy` and `Cross-Origin-Resource-Policy` and the site's CSP, so `crossOriginIsolated` is true. The service worker replays stored responses whole and never synthesises a document.

**Enforced by**: `check-static-shells.mts` header parity between a shell and the function document; `apps/ui/scripts/netlify-headers.test.ts`; `static-host-conformance.sh` on a deployed site. The worker-served clause (shell invariant 9) is `apps/ui-e2e/src/service-worker.test.ts`: each shell opened offline from the worker is `crossOriginIsolated`.

### 12. Run one service worker generated from the registry

There is one service worker for the web app, `apps/ui/app/offline/service-worker.ts`, on Google Workbox's runtime modules. A class answers documents through it only by naming a `worker` delivery in `route-classes.ts` (`cache-first` for a static shell), or by naming pages in `offline`: each loader-less app page that renders for no visitor at its own URL is prerendered (a parameterised one as a sentinel shell, whose server render reads no parameter), moved off that URL with its `.data` removed, and answered `offline-only`, the browser's own navigation always and the precached document only when that navigation fails with a network error, never on a timer, so online every app page stays the function's document. Every other navigation is answered `offline-only` with Tau's own static notice (`app/offline/offline-notice.ts`, written by `scripts/write-offline-notice.ts`), which runs no app code, so, once the worker holds the notice, an offline reload shows the browser's error page only for safe mode (`?safe=1`, FP5), which bypasses the worker by design; before the notice is wholly stored (the install has not completed, or failed or ran out of quota) a failed navigation is the browser's, as before (offline-first course review Q4 A). Marketing at `/` falls back to the notice the same way. This rule says what the worker may hold; rules 7 and 10 say what a document may request before first input, and no rule does both (offline PWA blueprint revision 6, R6). The worker holds the catalogue: every file of the client output less source maps, `.data` files, build metadata (`.vite/`, `tau-asset-receipt.json`, the kernel asset index `tau-kernel-assets.json`, the `assets/tau-module-graph-*.json` module graphs, which no page loads), the worker scripts, packs and precompressed twins (`.br`, `.gz`), enumerated by the build (`scripts/precache-list.ts` `collectCatalogueFiles`, written to `build/service-worker-catalogue.json`), so no import graph, registry field or exclusion table decides what is in. Packs are kernel wasm with its precompressed twins and the C# language bundle (`csharp-language/`); the kernel pack store keeps them (Q2 A), and the kernels' JavaScript is code, in the catalogue. Never precache a pack. The worker carries the build's pack list (`globalThis.__TAU_PACK_FILES`, written beside the output as `build/service-worker-packs.json`; offline PWA blueprint KA5a): every `tau-asset-receipt.json` entry that `isPackUrl` names, with the receipt's sha384 and size and its content type by extension, never a walk of the output, so the C# runtime's source map has no tuple and `csharp-language/<id>/references.bin.gz` is listed; a kill-switch build lists none. `kernelPacksOnWeb` is on (offline PWA blueprint KA-ON): the kernel route reads that list with the index copies and first-use entries, answers a stored wasm from the HTTP cache first (`fetch(request, { cache: 'only-if-cached', mode: 'same-origin' })`, a 200 that is not HTML) and from its blob in `tau-kernel-blobs-v1` second, and every other stored pack file from its blob (KM7: V8 reuses compiled code for the first and never for a response built from the blob), and a listed file whose first-use reads all miss, for a request made online, becomes a want (`first-use-want/<url>` in `tau-kernel-state-v1`) that the fill fetches at the head of a batch once two minutes old, fitted to the headroom apart from the catalogue, stored through the first-use write and never counted toward whole or settled; a want always ends, stored, deleted when the worker's list does not name it, or dropped (failed check, `refused`, `blocked` or `slow`) for 24 hours. The install holds the boot tier, generated from the registry by `scripts/build-service-worker.ts`: each answered class's document and the T1 closure its document and `interactive` roots load, the static closure of the modules the registry holds for every answered class beyond that (`workerHeldRoots`: Settings, whose sections that need no server must open offline), and the file service's two worker bundles with their static imports (`bootWorkers`), so an offline document can start the file service. A held module or boot worker joins no class's closure and no document preloads it. The boot tier holds no chunk with a heavy module family or its stylesheet, no wasm file and no worker or runtime asset, the declared `bootWorkers`' own files aside. A heavy family enters the boot tier only through an `offline` page: the closure of that page's document may hold a heavy family's chunks and stylesheets (`/convert` and its viewer's three.js, offline PWA blueprint OW5), never the editor's (SSR bundle rule 7), a wasm file, a worker or a runtime asset, and the check prints what the heavy families those pages admit add to the boot tier. `workerHeldRoots` stays: Settings must open offline before the fill reaches it, and on a `Save-Data` device that never fills. The rest of the catalogue fills after activation (offline PWA blueprint revision 6, OW3): a page of the project, Home or app-page class (`fillClassIds`, card C1) asks the active worker for one batch at idle, never offline, under `Save-Data` without the person's stored request or while its own project open holds the fill, and stops only when the worker answers `stopped`, `nothing-storable`, `whole`, `settled` or `no-headroom`, until a new worker takes control. A batch takes the next entries the precache lacks in fill order (the non-hashed entries, then S1, S4, S2, S3), at most 400, six fetches at a time; it starts no fetch after 120 s and aborts every fetch still running at 150 s from its start, on an absolute clock. A project open sends a hold that ends at its canvas's first presented frame or after a 60 s lease; while any hold is live no fetch starts, and a hold never moves a batch's deadline. A file refused or answered 404 is tried once more per worker start, then classed `refused`. A fetch that rejects before any response is a network error unless the link is proved up: after a fill batch's pool ends with such rejections, inside its no-new-fetch bound and with no hold live, the worker sends one witness (`HEAD` of its own script, `no-store`, at most 5 s); if it gets any HTTP answer it retries each rejected entry once at once (at most 20 a batch, under the batch's abort bound), and one that rejects again while a second witness answers has a strike; two strikes in one worker start class the entry `blocked` (the install's boot tier and the diff batch send no witness, and a body that fails after a 200 is never a strike). When every remaining entry is `blocked` or `refused` the version is **settled**: the worker writes its settled record (`/__tau/settled/<build>` in `tau-versions-v3`: each missing entry with its reason, the superseded entries, and whether every answered class's closure is stored) and answers `settled`; a batch that gave a strike and did not settle answers `stored`. At each worker start the first fill request retries every missing entry once, over as many batches as that takes, and an empty list becomes the whole record, written before the settled record is deleted (a reader that finds both takes whole). Whole keeps its strict meaning for the R7 tags; Settings' offline row reads a settled version's count and whether Tau still opens offline, and the version-state answer names what keeps the fill from going on (`quota`, or `no-headroom`, worked out at each question). An entry aborted twice is fetched alone at the head of the next batch and skipped as `slow` if aborted again, and an entry whose body fails after a 200 for the fifth time is `slow` too; a non-hashed entry is stored only when its bytes' digest equals its revision (otherwise it is superseded), and only that mismatch is final: an entry superseded by two answers other than a plain 200 is listed `unserved` in the whole or settled record and fetched once at each worker start (offline PWA blueprint revision 7, OW8); an entry outside the documents (a path not ending in `.html`) answered `text/html` is refused; a batch keeps the larger of 10 % of the quota and 200 MB free, measured with the catalogue's per-entry sizes; and a quota error stops the fill for the worker's life and purges only entries unique to the previous version. Each build's fill record (`/__tau/fill/<build>` in `tau-versions-v3`, pruned with the whole records) keeps what a worker start leaves the next: the `slow` entries, not fetched again for 24 hours; the failed-body counts, a stored entry's cleared; the quota stop with its usage, written after the purge (if that write is refused, entries the batch stored are deleted, newest first, until it is written) and lifted only when the estimate shows the next batch's bytes freed, after 24 hours or by a new version, so the version-state answer reads `quota` from it; and the time of the last boot-tier top-up. A refused whole-record write is tried again at the next request, and a batch in hand starts no further fetch once an update waits. An update to a device whose active version is whole or settled runs one diff batch in its install event after the boot tier, under the same bounds, holds and headroom, unless `Save-Data` is on without the stored request or the install is a retry of a cut install of its build. Every write goes through one handle per batch, checked with `caches.has` and the worker's stop gate. Only an install and the rebuild create the precache or the version records (`app/offline/service-worker-rebuild.ts`, OW8): at the first navigation or fill request of each worker start, a start that ran its own install event excepted, an activated worker whose writes are not stopped and that finds either cache absent deletes this build's whole, settled and "boot tier stored" records from the survivor first, then writes the list, the `active` pointer (neither for build `0`), the boot tier and a "boot tier stored" record of its own, all inside the stop's gate and ended by the batch stop; a start that finds both caches without that record resumes from the list; one that finds both and the record fetches the boot-tier entries the precache lacks (a digest-mismatched one aside), once, not while an update waits or a quota stop holds, and records the pass unless a fetch rejected, after which it waits 24 hours. A navigation triggers it so a device whose download is off gets its boot tier back. Activation keeps the current and the previous activated version's files: each worker stores its precache list in its version records (`tau-versions-v3`, a worker cache of its own beside the build floor's `tau-state-v3`) when it installs, reads the `active` pointer the last activation wrote to find the version it replaces, deletes the lists of workers that never activated, and deletes only precache entries that neither list names; with build id `0`, no pointer or no list for it, it deletes nothing (offline PWA blueprint OW2). A page that finds no registration deletes worker caches only in a kill-switch build or when the fleet rule fires, so an install that was cut short resumes from what it stored. Never add a path to the lists by hand, and never give the worker a route that answers API, auth, `.data` or marketing requests from its cache while the network answers (Tau's offline notice answers a navigation to them `offline-only`, only when it fails). Its fetches, the install's, the diff batch's and the fill's, go only to Cache Storage and are not a document's or a dedicated worker's requests (see [SSR Bundle Policy](ssr-bundle-policy.md) rule 7 for the editor). The install, the diff batch and the fill never write the HTTP cache: each reads a hashed file with `cache: 'only-if-cached'` (`mode: 'same-origin'`) and fetches a miss, and every document, with `cache: 'no-store'`. Chromium lets one request write a cache entry and holds a second request for it up to 20 s, so an install that wrote entries made a first open wait on the worker's copy of its own chunks. The worker never calls `skipWaiting` on install: a waiting worker activates when the build-skew verdict is `replaced` (ruling OD3), and a reload asks the network first. While the registration has a waiting worker a page posts the active worker nothing (offline PWA blueprint revision 7, OW9; K1: a message to it after a waiting worker's `skipWaiting()` kept the update waiting past 200 s): every post goes through `postToActiveWorker` (`app/offline/code-load-tags.ts`), so the build floor waits for the next worker, a project open's hold and its release reach an installing worker only, the fill driver does not ask, and the R7 tags and Settings' offline row read the version records instead. A worker that has something to report writes a report record (`app/offline/offline-report.ts`, at most 50 under `/__tau/reports/` in `tau-versions-v3`, through its gated write) and posts a payload-free message; a page drains the records under consent (`app/offline/offline-telemetry.ts`) and no record is part of a version. Online, a same-origin `.wasm` request asked for past every cache (`reload` or `no-store`: the wasm loader's one retry after a fetch with the file's registered integrity is refused, `packages/runtime/src/framework/wasm-loader.ts`) gets no answer from the worker, so the network's copy loads; the worker checks the copy it holds in the precache or the pack store against the request's own integrity, leaves one that passes (and does not check that URL again in that worker start), and replaces one that fails with its own `no-store` fetch, checked against that integrity and the store's own check, one at a time per URL, only while activated and not stopped, through the gated write on the existing precache or, for a blob, under the store lock held shared, ended at 150 s or by the stop; a replacement that ended with an HTTP answer or at the bound is recorded (`/__tau/repairs` in `tau-versions-v3`, at most 50 URLs) and that URL starts none for 24 hours (offline PWA blueprint revision 7, OW11; `app/offline/service-worker-repair.ts`). The cooldown is kept in memory before the record is written, so a refused record write does not lift it, and a 200 whose body fails before the bound counts as an HTTP answer; no replacement fetch starts once the stop has fired, and the precache and the version records are opened only under the stop's gate. Offline the worker answers such a request as any other; a copy in `tau-assets-v3` is neither checked nor answered online; a listed pack file not stored is still copied on first use; a `.wasm` the worker neither holds nor lists is not stepped aside, so its first-use copy runs as for any miss. Do not register a second worker. Web builds only; desktop and `tau serve` never register it.

**Enforced by**: `check-static-shells.mts` (nothing is left at an `offline` page's own URL, and its moved document's headers match the function document's; a sentinel shell renders no placeholder; the offline notice runs no app code or unlisted inline script and gets the function document's headers), `check-critical-budget.mts` (shell invariant 8: the written install list equals the generated boot tier and is inside the catalogue; no pack, source map, `.data` or metadata entry; no chunk holding a heavy module family or its stylesheet, wasm file, worker or runtime asset beyond the declared boot workers' own files and the heavy, non-editor chunks of an `offline` page's closure, whose growth of the boot tier it prints, so editor-only code stays out of the boot tier; revisions on documents only; the written catalogue equals the enumerated one, holds no pack, and stays within the `catalogue` budget of `critical-budget.json` under its own fractional `catalogueLimits`, so a few added docs pass and a whole family leaking in fails), `verify-shipped-assets.mts` (each revisioned entry still matches its file after the last deploy step; each pack-list tuple equals its receipt entry, none is marked `sourceMap`, every shipped file `isPackUrl` names is listed, source maps and listed files' `.br`/`.gz` twins aside, and a kill-switch build lists none), `app/offline/service-worker-routing.test.ts` and `pwa-registration.test.ts` (routing and the update rule), `app/offline/service-worker-store.test.ts`, `service-worker-fill.test.ts` and `service-worker-install.test.ts` (the fill's records, the rebuild and the top-up on the real worker), `ui:test:e2e:precache-cache-lock` (the install's cache modes; a page import is not held by the install's fetch of the same chunk), `apps/ui-e2e/src/service-worker.test.ts` and `stale-deploy-recovery.test.ts` (offline opens, pass-through, a worker-controlled tab across a deploy, FL7's rebuild, PK6's repair of a stored wasm that fails its integrity; shell invariant 9), `service-worker-repair.test.ts` and `service-worker-routing.test.ts` (OW11's step-aside, check, replacement, bounds and record), `kernel-pack-route.browser.test.ts` (the kernel route's read order) and the KA-ON rows of `apps/ui-e2e/src/service-worker.test.ts` and `service-worker-deploy.test.ts` (kernels and the C# service offline from the pack store, the want in the routed tier, a deploy that keeps the wasm and one that renames it with the same bytes, served from the same blob by digest, safe mode, PK6 for a blob), `wasm-loader.test.ts` (the one retry past every cache).

### 13. Make every document work without a service worker

A document works with no service worker: a first visit, a private window and a failed install all get the CDN path. The worker is an accelerator and the offline path, never a requirement, and never a wait: nothing a page loads waits on the worker's install (rule 12).

### 14. Update the cloud handbook with every delivery change

A change to a class's delivery (a new class, a route moving between classes, a shell, a rewrite, an edge function, header, worker scope or what the worker fetches at install) updates the affected cloud handbook pages (`docs/handbooks/cloud/`, notably `operate/static-host-conformance.md`, `operate/deploy-and-promote.md` and, for the worker, `system/services/ui.md`) and the go-live checklist (`docs/handbooks/cloud/readiness/go-live-checklist.md`) in the same change, using `create-handbook`.

**Why**: a wrong rewrite serves the wrong document to every URL of a class, and operators verify delivery from the handbook.

### 15. Draw a waiting region as its frame, then its content's shape

Rules 15 to 22 govern what a region shows while it waits, on every route. A waiting region keeps its own frame (header, borders, real controls) as one element from its first frame until its content is drawn in it. What goes inside depends on what is awaited:

| What is awaited                                                                         | Draw                                                                                               | Owner                           |
| --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------- |
| Content whose shape is known: a transcript, rows, cards, a tree, lines of code          | Generic `Skeleton` bars in that shape, at final size, with no words ([UI Policy](ui-policy.md) §5) | `Skeleton` in `@taucad/ui`      |
| Work whose result has no shape: the viewer's model, an upload, an export, a running job | The wait indicator in a slot the frame already has                                                 | `WaitIndicator` in `@taucad/ui` |
| Content already on screen that is being refreshed                                       | The content, with the wait indicator in a header's trailing slot                                   | `WaitIndicator`                 |

Never replace a region's body with a centred spinner, a title and a sentence, and never unmount a frame to show a wait. Loading is not empty: an empty state appears only when the read has settled as empty.

**Why**: a block that stands in for a pane is a second layout that is swapped twice, and a sentence in every pane gives the person ten things to read about one wait.

**Enforced by**: `workspace-frame.test.tsx` (the persistent frame is created once and keeps its content node; its lanes draw their shapes and the viewer's pill on the open's clock, with no live region); `project-wait-skeleton.test.tsx` and `focused-chat-gate.test.tsx` (a pane and the chat lane keep one frame through the open's steps and draw bars with no words, spinner or action). `ProjectSyncPlaceholder` is deleted.

### 16. Time every wait on the one ladder

Every loading surface reads its marks from `@taucad/ui/utils/wait-timing`. Nothing on a load path defines its own delay or minimum.

| Mark, from the wait's start | Constant                       | What appears                                                                                                                                      |
| --------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0                           | none                           | The frame. A read that has already answered draws its content in the same commit                                                                  |
| 300 ms                      | `skeletonDelayMilliseconds`    | Skeleton bars, for a wait that starts on the client. Skeletons in a document's server render show from first paint ([UI Policy](ui-policy.md) §5) |
| 300 ms                      | `indicatorDelayMilliseconds`   | The wait indicator: a spinner, one label and, for a project open or a build, a percentage (rule 18)                                               |
| 1,000 ms                    | `detailDelayMilliseconds`      | The detail line under the indicator, for a measurable wait only (rule 18)                                                                         |
| 10,000 ms with no progress  | `slowWaitMilliseconds`         | The slow label, "Try again" and one line of what to do (rules 18 and 21)                                                                          |
| Once shown, at least 500 ms | `indicatorMinimumMilliseconds` | The indicator finishes its minimum in its own slot. Content is never held for it, and a skeleton has no minimum                                   |

A mark is a CSS animation delay computed when the wait starts (`useWaitClock`, and the `wait-skeleton`, `wait-reveal`, `wait-detail`, `wait-hold`, `wait-until-slow`, `wait-after-slow` and `wait-widen-slow` utilities in `tokens.css`). Progress moves the slow mark only: pass it as `progress` (or `progressKey`), and key the elements that swap at the slow mark on the `stall` count. Never use `setTimeout`, an effect or a per-component constant for one. There is one clock per wait, not per mount: a region that mounts 200 ms into a wait reveals its indicator 100 ms later. Arriving content has no entrance animation.

CORRECT:

```tsx
<WaitIndicator
  active={isOpening}
  variant='pill'
  live={false}
  startedAt={startedAt}
  label='Opening project'
  progress={fraction}
/>
```

INCORRECT:

```tsx
useEffect(() => {
  const timer = setTimeout(() => setShowSpinner(true), 300);
  return () => clearTimeout(timer);
}, []);
```

**Why**: a wait a person can notice should say it is running, and one that ends before the first mark should say nothing; a script timer cannot run before hydration and drifts from the other marks.

**Enforced by**: `packages/ui/src/utils/wait-timing.test.ts` (the constants and the CSS fallbacks agree); `wait-indicator.browser.test.tsx` (reveal, minimum, and a slow mark 10,000 ms after the last progress, in a browser); the `react-event-layer.ceiling.json` files, which only go down.

### 17. Give a group of waits one voice

Regions that wait on the same thing are one group: while a project opens, the chat lane, every pane and the viewer all wait on the project. A group shows at most one status with words, in the region whose result has no shape. For a project open that is the viewer's status slot (`ViewerWaitStatus`). Every other region in the group shows its frame and its shape (rule 15): no spinner, no step name, no percentage and no sentence.

A group's status is one element for the whole group. The open lasts until its model is drawn, or it is known that none will be, however long that takes: a step that follows another changes the words and the percentage of the pill on screen, and never leaves a frame without it. A stand-in that shows the status before the live region does (`OpeningPill`) reads the same start, label and first step, so the live one takes over without a change.

When the region that carries the status is covered (a phone sheet at full over the viewer), the covering surface shows the same status in its header's trailing slot with `WaitIndicator variant='inline'`, and the covered region is `inert`. The status moves; it is never shown twice. A wait a gesture starts after the open (opening History, a refetch) is its own group.

**Why**: three spinners that say "Downloading files… 64%" compete with the one place the eye should go, and three slow marks have to be kept in step.

**Enforced by**: default, unenforced until the project route's role test asserts one revealed `[data-slot=wait-indicator]` body per open. The canvas check (`docs/research/artifacts/cloud-open-loading-states/canvas/check.mjs`, Part 5) asserts it on the design.

### 18. Let the wait earn its words

| The wait                           | The status says                                                                                                 |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Ends before 300 ms                 | Nothing                                                                                                         |
| Passes 300 ms                      | One label that names what the person asked for, kept for the whole wait: "Opening project…"                     |
| Is a project open or a build       | A percentage beside that label, always. It never goes backwards and never reads 100%                            |
| Is measurable and passes 1,000 ms  | A detail line with the numbers: "189 of 295 files, 44.8 MB of 70.0 MB"                                          |
| Has made no progress for 10,000 ms | The slow label ("Still opening project…"), "Try again" beside it, and one line of what to do in the detail line |

The label does not change to name an internal step while the wait runs. One second label is allowed after it: once the model's files are open and its first build runs, the viewer's status says "Rendering…" (the request is now a render, so the label still names what the person asked for). A wait with no known total has no detail line; do not fill the line with a sentence. A wait whose numbers are still moving is never called slow and never offers "Try again". Announce the label and a failure, never a percentage or a detail line (rule 22).

Few steps of an open can be measured, so its percentage is made of steps. Each step owns a range of it (`viewer-wait-progress.ts`): reaching a step moves the percentage to its range, and a download with a known size stands where its bytes are. Inside a step nothing measures, the percentage climbs by itself, ever more slowly, and never reaches the range's end (`WaitProgressStep`), so a new step always moves it on and the number is never a claim that the step is done. The climb does not count as progress: only a new step or more bytes move the slow mark. It is a CSS transform, so it counts while the page is busy.

The indicator is as wide as the words it shows. Words that wait for the slow mark take no room until then (`wait-widen-slow`).

**Why**: without a moving number a person cannot tell a slow open from a stuck one, and a spinner alone does not say. A download that takes a minute owes the person its real numbers. A "Try again" offered at ten seconds on a large download that is working invites the person to restart it.

**Enforced by**: `chat-viewer.test.tsx` (one label through every step, numbers only from 1 s, slow words and one "Try again" only after 10 s without progress, no percentage going backwards); `viewer-wait-status.test.tsx` (one pill, one clock and a rising percentage from the first step to the drawn model); `viewer-wait-progress.test.ts` (the ranges); `wait-indicator.browser.test.tsx` (the climb, its width and the slow swap).

### 19. Name the request, not the transport

A running wait's words name the thing the person asked for ("Opening project…", "Exporting STEP…"), in [UX Policy](ux-policy.md) rule 9's sense. They never say where data is kept or how it moves, never promise a later state, and never explain a waiting control.

| Do not write, for a running wait                                                | Write                              |
| ------------------------------------------------------------------------------- | ---------------------------------- |
| "Downloading files…", "Preparing files…", "Connecting…", "Syncing…"             | "Opening project…"                 |
| "Opening this project on this device.", "Bringing this project to this device." | Nothing; the label says it         |
| "Your chats open once this project is on this device."                          | Nothing; the lane draws its shape  |
| "Send once the project is open" beside a disabled Send                          | Nothing; the send queues (rule 20) |

Device and network words belong to a failure whose next step depends on them: "You're offline. This project isn't on this device yet. Go online, then try again." A wait the person asked for by that name keeps it ("Downloading…" for an export they chose to download). Each flow's words live in one module (`apps/ui/app/lib/project-open-copy.ts` for a project open).

**Why**: Tau is a cloud product that also runs on the device. A person opening a project should not have to learn which of the two is happening.

**Enforced by**: `apps/ui/app/lib/project-open-copy.policy.node.test.ts` (an open's words are spelled only in the copy module; retired words fail anywhere). Add a string to its `retired` list in the change that removes it.

### 20. Keep input alive during a wait

A control that does not need the awaited data stays usable. The composer accepts text from the first frame and a send queues under the hand-off contract (rule 8), by Enter or by a tap on the placeholder's Send, which is the only way on a touch screen, where return is a line break, and Escape anywhere in the composer's box cancels it without moving focus: Send shows its pending state and keeps its name ([Page Composition Policy](page-composition-policy.md) rule 10). Do not add a disabled state with a reason that restates the wait. The frame never moves focus, the caret or scroll when content arrives or a wait fails, and a failed wait keeps typed text.

**Why**: the wait is the system's, not the person's; the one useful thing they can do meanwhile is start writing.

**Enforced by**: `describeHandOffContract` (rule 8) for the composer, on wide screens and on a phone, where the frame's chat sheet carries the same hand-off box (`workspace-frame.test.tsx`); `hand-off.test.ts` and `chat-textarea.browser.test.tsx` (a tap on the placeholder's Send on a phone queues once and is sent once by the live composer; Escape on a focused Send cancels).

### 21. Fail once, on the surface in front

When a group's wait fails, or stalls past the slow mark, every skeleton and indicator in the group stops. One notice says what did not happen and the next step ([UX Policy](ux-policy.md) rule 11), with one action, in the region that carried the status; when that region is covered, in the covering surface's body. The other regions keep their frames and say nothing: no second notice and no second button. Offline, a failed read and a needed sign-in are the same notice with their own words and action ("Try again", or "Open History" where a sign-in or a decision is needed). Use the neutral notice surface, never destructive red, for a failure the person can recover from.

**Why**: a failed open drew "Try again" in the viewer, the chat lane and Parameters at once, and three buttons that do the same thing read as three problems.

**Enforced by**: default, unenforced until the project route's role test asserts at most one "Try again" or "Open History" in a failed open. The canvas check asserts it on the design, at both phone detents.

### 22. Announce a group once

A group has one live region: for a project open, the route's `ProjectSyncAnnouncement`. It says the label when the wait starts and the failure if there is one. It does not say a step, a percentage, a detail line or a success; content arriving is the success. A send queued during the open is not said either: Send's pending state shows it. Only its cancellation is said ("Send cancelled.", in the composer's status slot), because it ends something the person asked for. Inside the group every indicator passes `live={false}`, a skeleton's wrapper carries `aria-busy='true'` and its region's name with `aria-hidden` bars and no status text, and the failure notice is a labelled `group`, not a second `alert`. Focus does not move. Under reduced motion nothing pulses or spins, so an indicator always carries words.

CORRECT:

```tsx
<div role='group' aria-labelledby={titleId}>
  <p id={titleId}>Couldn’t open this project</p>
  <Button variant='outline' size='sm'>
    Try again
  </Button>
</div>
```

INCORRECT:

```tsx
{
  /* The route's region already says the failure: this says it a second time. */
}
<div role='alert'>Couldn’t open this project</div>;
```

**Why**: a screen reader hears every live region; one open that speaks from three panes, or changes its words at each step, is noise ([WCAG 4.1.3](https://www.w3.org/WAI/WCAG22/Understanding/status-messages.html)).

**Enforced by**: `project-sync-announcement.test.tsx` (one region; one label at every step; the failure); `chat-viewer.test.tsx` and `viewer-stage.test.tsx` (the open's failure card is a labelled group, not an `alert`); `project-wait-skeleton.test.tsx` (no pane adds a live region); `hand-off.test.ts` (a queued send writes nothing to the status slot, its cancellation writes "Send cancelled." once).

## Anti-Patterns

- Adding a root-loader field that varies by visitor; it breaks rule 2 for every shell.
- Using `useCookie` or an `HttpOnly` cookie for a view preference.
- Silencing `no-static-heavy-import` with a disable comment instead of a `deferredLeaves` entry the graph test checks.
- Raising `critical-budget.json` with `--write` in a feature commit without stating why.
- Starting a deferred load from `setTimeout` or `requestIdleCallback` alone, with no owner fact.
- A centred spinner, title and sentence in place of a pane's body, or the same status in more than one region of a group.
- A delay or minimum written in a component (`setTimeout`, `[animation-delay:300ms]`) instead of a ladder constant.
- A running wait that names the transport or the device ("Downloading files…", "on this device"), or a label that changes with each internal step.
- "Try again" offered on a wait whose numbers are still moving, or offered more than once for one failure.
- A second live region inside a route open: a live pill, a `role='status'` sentence in a pane, or an `alert` beside the route's announcement.

## Summary Checklist

- [ ] New route has exactly one class in `route-classes.ts`
- [ ] Static-shell output passes `ui:check-static-shells`
- [ ] Per-visitor view facts go through `writeClientFacts` and CSS on `<html>`
- [ ] No heavy module on a class's static graph (lint and `critical-graph.node.test.ts` green)
- [ ] `ui:check-critical-budget` green; any raise names its reason
- [ ] Replaced native surfaces pass `describeHandOffContract`
- [ ] No kernel, wasm or worker preload; no pack in the precache; no heavy family, wasm, worker or runtime asset in the boot tier beyond the declared boot workers, and a heavy family only through an `offline` page
- [ ] The worker's install writes no HTTP cache entry (`only-if-cached`, then `no-store`)
- [ ] Delivery changes update the cloud handbook and go-live checklist
- [ ] A waiting region keeps its frame; known shapes draw `Skeleton` bars, shapeless work draws `WaitIndicator`
- [ ] Every delay is a ladder constant applied as a CSS delay; no timer, no per-component number
- [ ] One status with words per group, on the surface in front; one label for the whole wait; a percentage for every project open and build; a detail line only when measurable
- [ ] Running-wait copy names the request; device and network words appear only in a failure that needs them
- [ ] One notice, one action and one live region per group; focus does not move

## References

- Architecture and rulings: `docs/research/progressive-loading-architecture.md`
- Loading states: `docs/research/cloud-open-loading-states.md` (Part 5, the review and its canvas), `docs/research/loading-states-ux-blueprint.md` (the timing ladder), `docs/research/home-projects-skeleton-restoration.md` (the skeleton ruling)
- [GitHub Primer, loading](https://primer.style/product/ui-patterns/loading/); [Nielsen Norman Group, skeleton screens](https://www.nngroup.com/articles/skeleton-screens/); [WCAG 4.1.3 Status Messages](https://www.w3.org/WAI/WCAG22/Understanding/status-messages.html)
- Related: [SSR Bundle Policy](ssr-bundle-policy.md), [Page Composition Policy](page-composition-policy.md), [UI Policy](ui-policy.md), [UX Policy](ux-policy.md), [Accessibility Policy](accessibility-policy.md), [React Policy](react-policy.md), [Worker Policy](worker-policy.md), [Testing Policy](testing-policy.md)
