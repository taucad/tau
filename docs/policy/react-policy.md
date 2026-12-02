---
title: 'React Policy'
description: 'Component composition, memoization, state management, and hook patterns for keeping React rendering efficient and predictable across Tau UI surfaces.'
status: active
created: '2026-03-19'
updated: '2026-11-29'
related:
  - docs/policy/ui-policy.md
  - docs/policy/rendering-policy.md
  - docs/policy/react-testing-policy.md
  - docs/research/chat-rendering-audit.md
  - docs/policy/xstate-policy.md
  - docs/research/graphics-event-driven-state-charter.md
  - docs/research/phone-open-chat-session-restart.md
---

# React Policy

Internal reference for React component authoring, memoization, state management, and hook patterns in `apps/ui`. Complements [UI Policy](ui-policy.md) (visual rules) and [Rendering Policy](rendering-policy.md) (DOM performance rules).

## Rationale

Tau's UI renders complex, data-driven views — chat streams, file editors, 3D viewports, and CAD tool results. React's reconciliation model makes it easy to introduce unnecessary re-renders that accumulate into visible jank. Without explicit rules, memoization becomes inconsistent, inline allocations defeat `memo()`, and state management patterns drift. This policy establishes the baseline for predictable, efficient React rendering.

## 1. Component Memoization

### 1.1 Wrap Components That Receive Stable Props in `memo()`

If a component receives props that are referentially stable across parent re-renders (strings, numbers, memoized objects), wrap it in `memo()`. This is mandatory for:

- Components rendered inside virtualized lists (Virtuoso `itemContent`)
- Components rendered in `.map()` iterations over stable arrays
- Components with expensive render trees (markdown viewers, code editors, 3D canvases)

**Why**: Without `memo()`, React re-renders the entire subtree on every parent update even when props haven't changed. For lightweight components the cost is negligible; for components with deep trees or expensive computations it causes measurable frame drops.

CORRECT:

```typescript
export const ChatMessageText = memo(function ({ part }: Props): React.JSX.Element {
  return <MarkdownViewerChat>{part.text}</MarkdownViewerChat>;
});
```

INCORRECT:

```typescript
export function ChatMessageText({ part }: Props): React.JSX.Element {
  return <MarkdownViewerChat>{part.text}</MarkdownViewerChat>;
}
```

### 1.2 Do Not Memo Everything

`memo()` has a cost: React must shallow-compare all props on every render. For leaf components with trivial render bodies (a single `<div>` or `<span>`), `memo()` adds overhead without benefit.

| Component type                                | Use `memo()` |
| --------------------------------------------- | ------------ |
| Virtuoso item renderers                       | Always       |
| Components with markdown/code viewers         | Always       |
| Components with derived state or `useMemo`    | Yes          |
| Components with only 1-2 DOM nodes            | No           |
| Components rendered conditionally (rare path) | No           |

## 2. Reference Stability

### 2.1 Never Pass Inline Objects, Arrays, or Functions to Memoized Children

Inline literals create new references on every render, defeating `memo()` on the receiving component. Hoist static values to module scope or wrap dynamic values in `useMemo`/`useCallback`.

**Why**: `memo()` uses `Object.is()` for comparison. A new `{}` on every render is always a different reference.

CORRECT:

```typescript
const staticControls = { code: false, table: false };

function Parent(): React.JSX.Element {
  return <MemoizedChild controls={staticControls} />;
}
```

INCORRECT:

```typescript
function Parent(): React.JSX.Element {
  return <MemoizedChild controls={{ code: false, table: false }} />;
}
```

### 2.2 Wrap Event Handlers in `useCallback`

Event handlers passed as props to memoized children or DOM elements inside memoized components must be wrapped in `useCallback`. Handlers that close over state setters (which are already stable) can use an empty dependency array.

CORRECT:

```typescript
const handleToggle = useCallback((): void => {
  setIsOpen((previous) => !previous);
}, []);
```

INCORRECT:

```typescript
const handleToggle = (): void => {
  setIsOpen((previous) => !previous);
};
```

### 2.3 Use `useMemo` for Derived Data

Computations that derive new data from props or state — sorting, filtering, mapping, transforming — must be wrapped in `useMemo` when the result is either:

- Passed as a prop to a memoized child, or
- Used in a dependency array of another hook

**Why**: Without `useMemo`, derived data is recomputed on every render and produces new references that cascade through the dependency graph.

CORRECT:

```typescript
const sortedEntries = useMemo(() => [...entries].sort((a, b) => a.name.localeCompare(b.name)), [entries]);
```

INCORRECT:

```typescript
const sortedEntries = [...entries].sort((a, b) => a.name.localeCompare(b.name));
```

## 3. State Management

### 3.1 Derive, Don't Duplicate

If a value can be computed from existing state or props, compute it. Do not store it in separate state. Duplicated state leads to synchronization bugs and unnecessary re-renders from extra `setState` calls.

**Why**: Two `useState` hooks that must stay in sync require coordinated updates. A `useMemo` derivation is always consistent.

CORRECT:

```typescript
const isCollapsed = rows.length > threshold || characterCount > charThreshold;
```

INCORRECT:

```typescript
const [isCollapsed, setIsCollapsed] = useState(false);

useEffect(() => {
  setIsCollapsed(rows.length > threshold || characterCount > charThreshold);
}, [rows, characterCount]);
```

### 3.2 Use Selector Functions for Store Subscriptions

When subscribing to external stores (XState, Zustand, custom stores), use selector functions that extract only the needed slice. Return primitive values or referentially stable objects when possible.

**Why**: A selector that returns a new object on every store update causes the subscribing component to re-render even when the relevant data hasn't changed.

CORRECT:

```typescript
const isStreaming = useChatSelector((state) => state.status === 'streaming');
```

INCORRECT:

```typescript
const { status, messages, drafts } = useChatSelector((state) => ({
  status: state.status,
  messages: state.messages,
  drafts: state.drafts,
}));
```

### 3.3 Colocate State With Its Consumer

State should live in the closest common ancestor of the components that read or write it. Do not lift state to a provider or context unless 3+ distant components need it.

**Why**: Lifting state too high causes unnecessary re-renders of intermediate components that don't use the state.

### 3.4 Keep an External Resource's Identity in State, Not the Resource

A hook that holds a resource an external store owns (a session, an actor, a lease) keeps its identity in React state and resolves the live object from the store. When it re-acquires the resource, it serves the store's live object at once, not the one its state kept.

**Why**: Hidden content (a Suspense boundary that suspends again, `<Activity mode="hidden">`) keeps its state but runs its effect cleanups, so a released resource can be disposed by its store while the state still holds it.

CORRECT:

```typescript
const live = store.get(acquired.chatId);
if (live !== acquired.session) {
  publish(live);
}
```

INCORRECT:

```typescript
// After a hide, `acquired.session` may be one the store has disposed.
return acquired.session;
```

`useChatSession` publishes the store's live session at once when it re-acquires a chat and asserts in development that the session it serves is the store's; `use-chat-session.test.tsx` checks it across a hide and show.

## 4. Component Composition

### 4.1 Extract Part Renderers From Switch Statements

When a component maps an array of typed parts to different renderers via a switch statement, extract each case into a named component. This enables per-part memoization and keeps the parent lean.

CORRECT:

```typescript
const ChatMessagePart = memo(function ({ part, index }: Props): React.JSX.Element | null {
  switch (part.type) {
    case 'text':
      return <ChatMessageText part={part} />;
    case 'reasoning':
      return <ChatMessageReasoning part={part} hasContent={hasPartsAfter} />;
    default:
      return null;
  }
});
```

### 4.2 Use `When` for Conditional Rendering

Use the `When` component for conditional rendering of subtrees that should not exist in the component tree when the condition is false. Do not use `&&` for complex subtrees (risk of rendering `0` or `""` for falsy non-boolean values).

CORRECT:

```typescript
<When shouldRender={isUser}>
  <ChatTextarea mode='edit' onSubmit={handleSubmit} />
</When>
```

INCORRECT:

```typescript
{count && <ExpensiveComponent />}
```

### 4.3 Prefer Composition Over Prop Drilling

When a component needs to pass data through 3+ levels, use composition (children/render props) or React context. Do not pass individual props through intermediate components that don't use them.

## 5. Hook Patterns

### 5.1 Stable Dependencies in `useEffect`

Effect dependencies must be referentially stable. If an effect depends on a function, that function must be wrapped in `useCallback`. If it depends on an object, that object must be wrapped in `useMemo`. Unstable dependencies cause the effect to re-run on every render.

### 5.2 Avoid Effects for Derived State

Do not use `useEffect` to synchronize state. If a value depends on props or other state, compute it inline or with `useMemo`. Effects for derived state introduce an extra render cycle and can cause flickering.

**Why**: `useEffect` runs after render. Setting state inside it causes a second render. `useMemo` computes during render, producing the correct value in a single pass.

### 5.3 Use `requestAnimationFrame` for DOM Measurements

Outside the graphics scope (5.5), when an effect needs to read or write DOM properties (scroll position, element dimensions), wrap the operation in `requestAnimationFrame`. This ensures the browser has completed layout before the measurement and avoids forcing synchronous layout.

CORRECT:

```typescript
useEffect(() => {
  requestAnimationFrame(() => {
    container.scrollTo({ top: container.scrollHeight, behavior: 'smooth' });
  });
}, [content]);
```

INCORRECT:

```typescript
useEffect(() => {
  container.scrollTo({ top: container.scrollHeight, behavior: 'smooth' });
}, [content]);
```

### 5.4 Never Use a Dependency Array as a Change Signal

A dependency array controls when React re-runs a hook; it does not carry external-store state into the callback. Read every listed dependency in the callback. Carry an external change through React state or context, or subscribe with `useSyncExternalStore` or a store selector whose snapshot changes with the external value.

**Why**: Mutating an object outside React and listing one of its properties cannot schedule a render, while listing an unread value creates a misleading second source of change detection.

CORRECT:

```typescript
const revision = useSyncExternalStore(store.subscribe, store.getSnapshot);
const label = useMemo(() => describeRevision(revision), [revision]);
```

INCORRECT:

```typescript
const label = useMemo(() => describeRevision(store.current), [store.current.revisionId]);
```

This rule is checked by `apps/ui/app/dependency-signal.policy.node.test.ts` for supported React hook dependency expressions.

### 5.5 Graphics: Effects Never Send, Subscribe or Time

In the graphics scope, a React effect never sends an actor event, subscribes to an actor, store or emitter, or starts a timer (`setTimeout`, `setInterval`, `requestAnimationFrame`). A component never reads an actor snapshot during render or in an effect. The debts below are the exceptions found so far. React renders from selectors and reports what the person did from event handlers. Everything that runs over time is an actor's: its `after` delays, its callback logic and its children (graphics event-driven state charter, D4 and I10).

The graphics scope is `packages/viewer`, `packages/camera` and `packages/three`, plus the `apps/ui` rows the charter inventory names: `workbench-records/`, `machines/project.machine.ts` and `workbench-layout-controller.ts` (`view-settings-sync-host.tsx` was deleted when the project runtime took its flush). The app state scope keeps the same rule in `apps/ui/app` (app state orchestration charter D15, I16): the scoped files that owned project and session orchestration, the project library and workbench layout, every module and machine that programme created or rewrote, and the whole of `runtime/` and `workbench-records/`. `routes/w.$workspace.$project/project-route-notices.tsx` is outside it and keeps a ceiling line of 1. Both scopes are held at zero, and the list is in the project's `react-event-layer.policy.node.test.ts`. The rest of the UI keeps the same rule as a ratchet (D17): each file's count may only go down until its own capability charter moves it.

**Why**: An effect runs after a commit that React may discard, repeat or reorder. An effect that sends or subscribes makes React's render schedule part of the actor's protocol, and the orbit snap-back (taucad/tau#1602) was two such effects racing. An actor owns its own timing and its own subscriptions, so the protocol can be tested and model-checked without React.

Three sanctioned shapes stand in for those effects:

- **Hand a host element to an actor with a ref callback.** The ref callback sends an attach event with the element, or an adapter built around it, and a detach event when React passes `null`. It owns no listener, timer or teardown: the actor (callback logic spawned by graphics) owns those. `sectionInputAttached` and `viewportGizmoAttached` are this pattern at its simplest. A renderer root that R3F hands over in `onCreated` goes the same way: the canvas sends `hostCreated` and `controlsAttached` from there. Its surface's ref callback sends them again when a Suspense boundary re-attaches the surface, reading the canvas phase through a `select*` reader and reporting a lost context as `contextLost`.
- **Read at the moment of an event through a narrow `select*` reader.** A handler, a frame loop or a ref callback that needs an actor's current value calls a module-level `select*` function that takes the actor and returns only what the event needs, such as `selectCameraViewDirection`. It never subscribes, and nothing keeps the value, except that a ref callback may carry what it read at detach to its next attach (the canvas surface's phase). The counter cannot tell a narrow reader from a broad one, so review checks it.
- **Report what happened from the handler.** A click, a key or a pointer gesture is sent from its handler, never mirrored into state for an effect to send later.

Three reads during render predate this rule and are recorded debts, because the counter cannot see a read behind a module-level reader:

- `packages/viewer/src/graphics/three/three-context.tsx` decides once, in a `useState` initializer when the view mounts, whether the WebGL context budget admits its surface (`selectAdmitsViewerSurface`). The admission belongs to the WebGL context actor.
- `packages/viewer/src/hooks/use-graphics.tsx` sends the seeded entry's identity as `entryChanged` while the provider renders (`deliverSeedEntry`, charter G6b), where the framing record is latched.
- `packages/viewer/src/hooks/use-graphics.tsx` builds the view's presentation while the provider renders (`createViewPresentation`, in the `useState` initializer and again for a new graphics actor): it reads the view's camera child (`selectViewCamera`), and the Three camera rig it builds reads the camera's snapshot once.

Effects and handlers that read, subscribe or time through a helper the counter cannot see are recorded debts too. The counter cannot find these. For the graphics scope this list holds what review found by G12 and is not complete; a reviewer adds any other they find. For the `apps/ui` app state scope it holds every built-in hook call and ref attribute in the zero scope's files, fixtures included, that subscribes, sends, commands an actor or store, creates a reporter or ties a lifetime through a helper, from a syntax-tree sweep of those files on 2026-11-27, plus the render-time calls review found. Each is debt, not a boundary. The sweep does not follow custom hooks defined outside the zero scope: a zero-scope call to one is an unswept channel, owned by whoever retires that hook. Known instances, in `routes/w.$workspace.$project/` unless named: `project-live-sessions.tsx` 157 calls `useTauCloudIntentConnection` (`hooks/use-cloud-projects.ts` 887), 250 calls `hooks/use-focused-chat-read-state.ts` (43, 55) and 86 calls `usePublishCloudProjectPreview` (`@taucad/publish-ui`'s `hooks/use-publish-cloud-project-preview.ts` 105 to 168); `workbench-checkout-root.tsx` 22 calls `chat-revisions-pin.ts` (71); `chat-workbench-dockview.tsx` 401 calls `@taucad/revisions-ui`'s `lib/revision-pane-requests.ts` (27) and 1600 calls `@taucad/files-ui`'s `hooks/use-file-content.ts` (92); `workspace-frame.tsx` 252 calls `components/hand-off/hand-off-store.ts` (337).

- `packages/viewer/src/graphics/three/react/measure-tool.tsx` subscribes to matcap loads from an effect.
- `packages/viewer/src/parameters/parameters-number.tsx` subscribes to the commit's drafts (`subscribeDrafts`) from an effect.
- `packages/viewer/src/graphics/three/render-fps-overlay.tsx` starts its render-loop observer's timers from an effect.
- `packages/viewer/src/hooks/use-graphics.tsx` (`useCameraRetarget`) reads the camera's snapshot and registers a camera consumer from a layout effect; both post-processing paths use it.
- `packages/viewer/src/graphics/three/post-processing-webgpu.tsx` schedules camera preparation (`scheduleCameraPreparation`: DOM listeners and a re-armed timeout) from a layout effect.
- `packages/viewer/src/graphics/three/react/use-model-gpu-pick.ts` creates a picker whose landing schedules an animation frame from an effect.
- `packages/viewer/src/hooks/use-viewer-shortcuts.ts` opens a subscription from a key handler (`watchShortcutWrite`) and keeps it until graphics shows the written value.
- In `apps/ui`, `hooks/chat-session-store.fixture.tsx`: line 40: a `useState` initializer builds a `ChatSessionStore` (an actor-owning store) in render; line 50: calls `store.setDependencies` during render (found by review: a render-time call, not a hook, which the AST pass does not list).
- In `apps/ui`, `hooks/use-file-manager.tsx`: line 860: retains and renews the file manager lease from an effect (ties a lifetime); line 1044: subscribes to the worker change channel through `observeHomeProjectSaves`; line 1104: reports workspace open failures to telemetry from an effect; line 1168: re-brokers the bridge opener with the `lastBridgeOpener` ref from an effect; line 1202: builds `machineSettings`, which owns a bridge proxy connection with a disposable lifetime, in render; line 1227: disposes `machineSettings` from an effect cleanup (ties a lifetime); line 1256: creates the record connection owner (`recordConnectionsOf`) in render; line 1260: takes a connection owner for the opener (`connections.ownerFor`) in render; line 1265: installs the rooted connections from a layout effect; line 1271: attaches the connections' dispose to the lease owner from a layout effect; line 1290: opens the working-copy client through `connections.ownerFor` in render; line 1543: calls `activateRootSync` from a layout effect.
- In `apps/ui`, `hooks/use-flush-on-close.tsx`: line 37: a `useState` initializer creates a detached unload sequencer (`createUnloadSequencer`) when no runtime is mounted.
- In `apps/ui`, `hooks/use-revision-status.ts`: line 110: opens or reuses the project's worker revision client (`getRevisionClient`) in render.
- In `apps/ui`, `routes/w.$workspace.$project/chat-viewer-dockview.tsx`: line 168: a ref callback from `useTourAnchor` registers the element in the tour anchor registry; line 418: reads the project's viewer source files (`listViewerSourceFiles`) from an effect; line 820: sets the adapter facts into its port from a layout effect; line 873: hands the Dockview API to the owner (`onApiChange`) from an effect; lines 953, 969 and 988: subscribes to Dockview panel and drag events from an effect; line 1078: hands the file actions to the owner (`onFileActionsChange`) from an effect; line 1103: the dock ref callback (`useViewerDockRef`, lines 763 to 766) sends `dockReady`, `attach` and `dockReleased` to the layout actors.
- In `apps/ui`, `routes/w.$workspace.$project/chat-workbench-dockview.tsx`: lines 960 and 1085: a ref callback from `useTourAnchor` registers the element in the tour anchor registry; line 1614: reports a fresh read settled (`freshSettled`) from an effect; line 1693: flushes the pane's save (`flushPaneSave`) when hidden and on unmount; line 1842: writes the pane's parameters into Dockview (`panelApi.updateParameters`) from an effect; line 2021: listens for the window's `blur` to cancel a files-width drag from an effect; line 2168: hands the Dockview API to the owner (`onApiChange`) from an effect; lines 2221 and 2240: subscribes to Dockview drag events from an effect; line 2280: seeds the workbench from state (`seedWorkbenchFromState`) from an effect; line 2287: removes the debug panels from Dockview in the shared profile from an effect; line 2308: subscribes to `onDidAddPanel` to retitle History from an effect; line 2378: the dock ref callback (`handOver`, lines 2202 to 2207) sends `dockReady`, `attach` and `dockReleased` to the layout actors.
- In `apps/ui`, `routes/w.$workspace.$project/project-live-sessions.tsx`: lines 73 and 80: commands a manifest re-read (`retryManifestObservation`) from an effect; line 98: subscribes to the worker change channel from an effect.
- In `apps/ui`, `routes/w.$workspace.$project/project-route-intent.tsx`: lines 120 and 241: boundary 1's own route-command direction, outside its one counted site: line 120 binds the route sink into focus (`bindings.bindRoute`) from an effect, and line 241 replays a held route command (a `navigate` replace, or the `tauCloudIntent` publish for the one-time marker) from a layout effect.
- In `apps/ui`, `routes/w.$workspace.$project/project-sync-placeholder.tsx`: line 190: creates the model wait reporter (`createModelWaitReporter`) from an effect and disposes it; line 206: reports to it (`reporter.observe`) from an effect; line 244: tells the revision client the first view showed (`firstViewShown`) from an effect.
- In `apps/ui`, `routes/w.$workspace.$project/workbench-record-host.tsx`: line 57: sends `setFiles` into the project runtime's layout child from a layout effect; predates A10, accepted debt, not a boundary.
- In `apps/ui`, `runtime/app-runtime-provider.tsx`: line 53: subscribes to `rootFiles` through `followHomeReady` (lines 53 to 58); the boundary-2 file's accepted second effect.
- In `apps/ui`, `workbench-records/record-issues.ts`: lines 160 and 163: publish into the record issues module store from effects.

A boundary where React context or a prop is the only source of a value may send that value as one event from one effect. In a project held at zero it is a named exception, never a ceiling line. Each one names its boundary in a comment and is listed with its reason in its project's `react-event-layer.policy.node.test.ts`. The reason names the boundary's one external source, such as a context, a prop or the router's commit. A value with a second source is not a boundary, and a new boundary needs a ruling. `packages/viewer` is held at zero with these exceptions, and its ceiling manifest is empty:

| File                                                | Boundary                                                                                                    | Ruling                             |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| `packages/viewer/src/model-viewer.tsx`              | The standalone viewer's artifact prop sent as `updateArtifact` or `clearArtifact`                           | Inventory C10, 2026-11-12          |
| `packages/viewer/src/hooks/use-graphics.tsx`        | The viewer environment's theme, accent and contrast, from React context, sent as `viewerEnvironmentChanged` | G8, 2026-11-12                     |
| `packages/viewer/src/parameters/use-field-edits.ts` | A parameter field's authority prop sent as `observed`                                                       | Programme control, G12, 2026-11-12 |

`apps/ui/app` holds the app state scope at zero counted sites with two named boundaries (app state orchestration charter D15): the event layer counts zero in its files outside them, and the ownership ratchet counts zero apart from the start and the three timer lines named below. Effects that orchestrate through a helper the counter cannot see stay, as recorded debts in the list above. A third boundary needs a ruling:

- **The committed route.** `routes/w.$workspace.$project/project-route-intent.tsx` reports each route the router commits to the focus actor, from one effect, listed at its one site. The router's commit is its only source. Its other direction is the route commands focus sends (`chatShown`, the focused chat, and `cloudOpenTaken`, the one-time marker). They run in the sink the file binds: the router, plus the `tauCloudIntent` latch for the marker. A command that arrives while the router is moving (loading, submitting, or its live location not yet the committed one) is held and replayed from a layout effect in the same file once it settles, which the counter cannot see through the sink.
- **The start after hydration.** `runtime/app-runtime-provider.tsx` starts the app's one runtime from a layout effect once the page has hydrated, so the server HTML and the first client render read the same unstarted snapshots ([XState policy](xstate-policy.md), App state contract). A start is not a counted site, so it is not in the policy test. The app state ownership ratchet (`apps/ui/app/app-state-ownership.ratchet.node.test.ts`) holds it as its one start; its three other lines are timers: Home's file service start deadline in `runtime/file-manager-host.ts` (page time, #2422), the GitHub credential lease's re-mint wait in `@taucad/revisions-ui`, and three `setTimeout`s in `workbench-records/record-health.ts` (#1767): the failed-read retry backoff, the slow-write "unconfirmed" notice and `confirmFlush`'s close-time flush deadline, the last two lines I15 debt ([XState policy](xstate-policy.md), App state contract).

The counter misses actor ownership and time: `useActorRef`, `createActor`, `.start()`, a store mount, `queueMicrotask`, a `waitFor` timeout and a `useFlushOnClose` registration. In the app state scope the ownership ratchet counts these per file, and its counts must equal their lines and only go down: actor creation and starts, store mounts and `useFlushOnClose` registrations in its `components` set, and timers in both sets. A module may create and start an actor. The GitHub credential lease's re-mint wait, a module `setTimeout` in `@taucad/revisions-ui`, is counted and recorded as I15 debt ([XState policy](xstate-policy.md), App state contract); `awaitFileManager`, which `hooks/use-file-manager.tsx` calls, is a bounded wait that stops on its own.

An instrument is the other kind of named exception: a debug probe, an e2e bridge or a profiling route that observes the app rather than runs it. It is held at zero and listed at its exact count with a reason that starts `instrument:`, so a new probe is a deliberate one-line edit. `apps/ui/app` lists three: `components/geometry/debug/section-view-test-bridge.tsx`, `routes/[__e2e].onshape-render-profile/route.tsx` and `chat-clients/debug-probes.tsx` (app state orchestration charter, D15).

CORRECT (simplified from `section-handles.tsx`):

```typescript
const attachInput = useCallback<RefCallback<THREE.Group>>(
  (group) => {
    graphics.send(
      group
        ? { type: 'sectionInputAttached', inputId, adapter: createSectionInputAdapter({ group, graphics }) }
        : { type: 'sectionInputDetached', inputId },
    );
  },
  [graphics, inputId],
);
```

INCORRECT:

```typescript
useEffect(() => {
  const subscription = graphicsRef.on('viewFitRequested', resetPanzoom);
  return () => subscription.unsubscribe();
}, [graphicsRef]);
```

This rule is checked by the `react-event-layer.policy.node.test.ts` in each project, through `@taucad/oxlint/react-event-layer`. The counter is lexical: it counts an effect whose callback calls `.send`, `.subscribe`, `.on`, `send`, `subscribe` or a timer, and a `getSnapshot()` call written inside a component or hook. A call hidden behind a helper declared elsewhere, of any name, is not seen, so a reviewer checks for one. A ceiling line whose file no longer exists fails the check: delete it, or carry it to the file's new path. A project that adds the test names the `reactEventLayer` named input in its `test` and `typecheck` inputs in `project.json`, so an edit to the counter reruns only the projects that run it (`scripts/src/nx-cache-inputs.test.ts` checks both).

## 6. Keys

### 6.1 Use Stable, Unique Identifiers as Keys

Keys in `.map()` iterations must be stable, unique identifiers — IDs from the data model, not array indices. Index keys are acceptable only when the list is static (no reordering, insertion, or deletion).

**Why**: Index keys cause React to reuse DOM nodes incorrectly when items are reordered, leading to stale state in child components.

### 6.2 Never Use Composite Index Keys

Do not construct keys from a combination of the item and its index (`${item.id}-${index}`). If the ID alone is not unique, the data model has a bug — fix the data, not the key.

## Anti-Patterns

- `memo()` on every component regardless of cost (adds comparison overhead without benefit)
- Inline arrow functions as props to memoized children (`onClick={() => ...}`)
- Inline object literals as props (`style={{}}`, `controls={{}}`) to memoized children
- `useEffect` to derive state from props (`useEffect(() => setState(compute(props)), [props])`)
- Treating a hook dependency array as notification that an external mutable value changed
- Listing a hook dependency that the callback never reads
- Destructuring store selectors into multiple fields (creates a new object reference)
- Serving an external store's resource from React state after a hide, instead of the store's live one
- `useMemo` or `useCallback` with no dependencies (`[]`) on values that never change — hoist to module scope instead
- Passing `children` through `memo()` boundaries without verifying children stability
- In the graphics scope, an effect that sends, subscribes or starts a timer, or a render-time `getSnapshot()` read
- Hiding a send or subscription in a helper so the lexical counter cannot see it

## Summary Checklist

- [ ] Components in virtualized lists and `.map()` iterations are wrapped in `memo()`
- [ ] No inline objects, arrays, or functions passed to memoized children
- [ ] Event handlers use `useCallback` when passed as props
- [ ] Derived data uses `useMemo`, not `useEffect` + `useState`
- [ ] Store selectors return primitive values or stable references
- [ ] Keys are stable unique identifiers, not array indices
- [ ] DOM measurements in effects use `requestAnimationFrame`
- [ ] External-store changes arrive through state, context, `useSyncExternalStore`, or a selector snapshot
- [ ] Every listed hook dependency is read by its callback
- [ ] State is colocated with its closest consumer
- [ ] A hook holding an external store's resource resolves the live object from the store after it re-acquires
- [ ] In the graphics scope, no effect sends, subscribes or times; host elements reach actors by ref callback; reads at an event go through a `select*` reader

## References

- [UI Policy](ui-policy.md) — Visual design rules, component composition with `cn()`/`cva`
- [Rendering Policy](rendering-policy.md) — Virtualization thresholds, content budgets, scroll management
- [React Testing Policy](react-testing-policy.md) — Testing hooks and components
- Enforcement: `apps/ui/app/dependency-signal.policy.node.test.ts` — P66 hook dependency AST check
- Enforcement: `*/react-event-layer.policy.node.test.ts` with `@taucad/oxlint/react-event-layer` — the graphics zero and the UI ratchet (5.5)
- Research: `docs/research/graphics-event-driven-state-charter.md` — D4, D17 and I10
- Research: `docs/research/chat-rendering-audit.md` — Audit findings that informed these rules
