---
title: 'Testing Policy'
description: 'Writing high-quality tests across the Tau monorepo. Assert observable behavior, error assertions, resource cleanup, mock factories, and async patterns. Covers Vitest, kernel tests, and API tests.'
status: active
created: '2026-03-09'
updated: '2026-12-29'
related:
  - docs/policy/formal-verification-policy.md
  - docs/policy/react-testing-policy.md
  - docs/policy/revisions-policy.md
  - docs/research/cloud-backup-admission-blueprint.md
  - docs/research/branded-ids-blueprint.md
  - docs/policy/typescript-policy.md
  - docs/policy/geospec-policy.md
  - docs/research/typescript-overloads.md
  - docs/research/mesh-continuity-test-semantics.md
  - docs/research/ci-flake-quarantine-blueprint.md
  - docs/research/ci-flake-strategy-reset-blueprint.md
  - docs/research/ci-decomposition-blueprint.md
---

# Testing Policy

Internal reference for writing high-quality tests across the Tau monorepo. Distilled from patterns observed in `packages/runtime`, `apps/ui`, and `apps/api`.

**See also:** [React Testing Policy](react-testing-policy.md) for hook and component testing patterns specific to `apps/ui`.

**Proofs come first.** New or changed logic is formally verified, not unit tested: the [formal verification policy](formal-verification-policy.md#what-is-proved) says which tool fits and which checks remain tests. This policy governs those, and the tests that already exist.

## Rationale

Tests that assert implementation details become brittle when refactoring and provide false confidence. Asserting observable behavior ensures tests verify what consumers and collaborators actually care about. Consistent patterns for error assertions, resource cleanup, and mock factories reduce bugs and improve maintainability across the monorepo.

## 1. Assert Observable Behavior, Not Implementation

Every assertion must verify something a consumer or collaborator can observe. A test that only checks "does not throw" without verifying the resulting state is incomplete.

```typescript
// INCORRECT: asserts nothing meaningful
it('should close ports on dispose', () => {
  const handle = createBridgePort(fs);
  expect(() => handle.dispose()).not.toThrow(); // proves nothing
});

// CORRECT: asserts the observable effect of closing ports
it('should close both ports on dispose, preventing further communication', async () => {
  vi.useFakeTimers();
  try {
    const handler = vi.fn().mockResolvedValue('ok');
    const handle = createBridgePort({ ping: handler });
    const proxy = createBridgeProxy<{ ping(): Promise<string> }>(handle.port);

    expect(await proxy.ping()).toBe('ok');
    expect(handler).toHaveBeenCalledOnce();

    handle.dispose();

    const pendingCall = proxy.ping();
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(pendingCall).rejects.toThrow('timed out');
    expect(handler).toHaveBeenCalledOnce(); // server never received the call
  } finally {
    vi.useRealTimers();
  }
});
```

**Rule of thumb:** If you remove the function under test and the test still passes, the test is broken.

## 2. Test Naming

Use `it('should <verb> <outcome> [when <condition>]')` for consistency.

```typescript
// CORRECT
it('should reject pending calls when disposed');
it('should skip fetch for recently failed packages');
it('should preserve error name across the bridge');

// INCORRECT: imperative without "should" (unclear what's being asserted), or vague
it('renders single-key code object');
it('works correctly');
it('handles errors');
```

Nest `describe` blocks by feature or scenario:

```typescript
describe('ModuleManager', () => {
  describe('cache hit / miss', () => { ... });
  describe('retry backoff', () => { ... });
  describe('CDN fallback', () => { ... });
});
```

## 3. Error Assertions

Always assert both the error message and the error type when testing error propagation. Use `rejects.toThrow` for async rejections. Use `expect.fail('reason')` after a call that should throw, so the test fails with a clear message if the exception is not raised.

```typescript
// CORRECT: asserts message and type
try {
  await call('fail', []);
  expect.fail('should have thrown');
} catch (error) {
  expect((error as Error).message).toBe('type mismatch');
  expect((error as Error).name).toBe('TypeError');
}

// CORRECT: async rejection
await expect(proxy.readFile('/missing.txt')).rejects.toThrow('ENOENT');

// INCORRECT: catches everything without inspecting
try {
  await riskyCall();
} catch {
  // test passes but we don't know what was thrown
}
```

## 4. Resource Cleanup

Always clean up resources (timers, workers, ports, mocks) in `afterEach` or `finally` blocks. Never rely on the happy path reaching a manual cleanup call. Cleanup does not make sharing safe: no test depends on what another left behind (§ 16.7).

```typescript
// INCORRECT: cleanup only runs if the test passes
it('should timeout', async () => {
  vi.useFakeTimers();
  // ... if an assertion fails here, real timers are never restored
  vi.useRealTimers();
});

// CORRECT: finally guarantees cleanup
it('should timeout', async () => {
  vi.useFakeTimers();
  try {
    // ... test logic
  } finally {
    vi.useRealTimers();
  }
});
```

For shared resources (workers, servers, connections), use `afterEach`:

```typescript
let activeCleanup: (() => void) | undefined;

afterEach(() => {
  activeCleanup?.();
  activeCleanup = undefined;
});
```

### 4.1 Returning Multiple Disposables From a Test Helper

When a helper produces several owning handles that the caller needs to use together (e.g. an explorer iteration that yields a face, an edge, a triangulation, and a location), do NOT bundle them with a `cleanup: () => void` callback returned alongside the handles. The pattern is fragile: any intermediate handle bound by `using` inside the helper is disposed at helper return, leaving the outer-scope bindings the caller is expected to use as references to disposed objects (use-after-dispose on the consumer side). The disposer-idempotency guard from the unified RBV work only covers `val::object` envelopes, not raw embind handles.

Use `DisposableStack.move()` to transfer ownership of every accumulated handle from the helper's local stack to a caller-owned stack returned to the test:

```typescript
function getFirstTriangulatedEdge(shape: TopoDS_Shape): DisposableStack & {
  edge: TopoDS_Edge;
  triangulation: Poly_Triangulation;
  location: TopLoc_Location;
} {
  using outer = new DisposableStack();
  const explorer = outer.use(new oc.TopExp_Explorer(shape, oc.TopAbs_ShapeEnum.TopAbs_FACE));
  while (explorer.More()) {
    using iterStack = new DisposableStack();
    const face = iterStack.use(oc.TopoDS.Face(explorer.Current()));
    const triangulation = iterStack.use(BRep_Tool.Triangulation(face, location));
    if (!triangulation.IsNull()) {
      // Transfer ownership to a stack the caller receives: `using` here no longer disposes the moved handles
      const moved = iterStack.move();
      return Object.assign(moved, { edge, triangulation, location });
    }
    explorer.Next();
  }
  throw new Error('no triangulated edge found');
}

// Caller drives lifecycle directly via `using`:
it('does the thing', () => {
  using bundle = getFirstTriangulatedEdge(shape);
  expect(bundle.edge).toBeDefined();
}); // bundle.dispose() runs all the moved disposers in LIFO order
```

Canonical reference: [`smoke-brep-tool-overloads.test.ts:28-103`](https://github.com/taucad/opencascade.js/blob/main/tests/smoke/smoke-brep-tool-overloads.test.ts); prior art for adopting an RBV container via `stack.use(...)`: [`smoke-output-params-disposal.test.ts`](https://github.com/taucad/opencascade.js/blob/main/tests/smoke/smoke-output-params-disposal.test.ts) (around line 122).

## 5. Type-Safe Mocks with `mock<T>()`

Use `mock<T>()` from `vitest-mock-extended` where the package already depends on it to create typed test doubles. Never use `as unknown as T` to cast partial objects to full types. A dedicated testing package may instead expose an explicit, Vitest-backed object literal when doing so removes `vitest-mock-extended` from the production package's dependency surface; keep the one necessary interface assertion inside that shared factory.

**Why**: `as unknown as` bypasses the compiler entirely: when the real type changes, tests using it still compile and pass with stale shapes, hiding regressions. `mock<T>()` returns a deep Proxy that satisfies the full interface, auto-stubbing methods with `vi.fn()` and properties with `undefined`, while allowing overrides.

```typescript
import { mock, mockDeep } from 'vitest-mock-extended';

// CORRECT: typed mock with overrides
const client = mock<RuntimeClient>({ terminate: vi.fn() });
const options = mock<RuntimeClientOptions>();
const ref = mock<ProjectContext['fileManagerRef']>({ send: vi.fn() });

// CORRECT: `mockDeep<T>()` for deeply nested mocks (NestJS services, complex interfaces)
const mockResult = mockDeep<StreamTextResult>();

// INCORRECT: bypasses type system
const client = {} as unknown as RuntimeClient;
```

For domain objects with sensible defaults, use shared factory functions:

```typescript
import { createMockFileSystem } from '@taucad/runtime-testing';

const filesystem = createMockFileSystem();
filesystem.mocks.exists.mockResolvedValue(true);
```

**Limitation**: `mock<T>()` returns a Proxy. Objects that must be serialized (`JSON.stringify`, `postMessage`, `structuredClone`) cannot use `mock<T>()`. In those cases, use a plain object with a single `as T` assertion. See `docs/research/typescript-overloads.md` for why overloaded function types are incompatible with `vi.fn()` mapped types.

## 6. Async Patterns

Prefer `await expect(promise).rejects.toThrow()` over try/catch for simple rejection tests. Use try/catch only when inspecting multiple error properties. Both forms are the examples in § 3.

For fake timers with async operations, start the call without awaiting it, advance with `await vi.advanceTimersByTimeAsync(...)`, then await the assertion on the pending promise, and restore real timers in `finally`. The § 1 example shows the whole sequence.

A config whose code under test imports `node:timers` or `node:timers/promises` sets `fakeTimers: { fakeNodeBuiltins: true }`, so `vi.useFakeTimers()` also fakes those imports (Vitest 6's planned default). Without it, a named import such as `import { setTimeout } from 'node:timers/promises'` keeps real time under fake timers and the test waits on the clock. It is set in the Node configs of `agent-host`, `revisions`, `host`, `cli`, `desktop`, `api-database`, `api-git-core` and `api-git-mirror`.

## 7. Immutability and Side-Effect Checks

When a function must not mutate its inputs, verify the original values are unchanged after the call. Verify that outputs are new references.

```typescript
it('should not mutate the original array', async () => {
  const original = [{ id: 1, name: 'test' }];
  const originalCopy = structuredClone(original);

  const result = transform(original);

  expect(original).toEqual(originalCopy); // input unchanged
  expect(result).not.toBe(original); // new reference
});
```

## 8. Avoid Console Output in Tests

Do not leave `console.log` or `console.error` in test files. If diagnostic output is needed during development, remove it before committing, or turn it into an assertion: `expect(entries).toHaveLength(fileCount)` instead of logging `entries.length`.

## 9. Structure Assertions Over Existence Assertions

When testing structured data (objects, arrays, geometry), assert the shape and specific values, not just that the result exists or has length > 0.

```typescript
// INCORRECT: only checks existence
expect(result.data.length).toBeGreaterThan(0);

// CORRECT: checks structure
expect(result.data[0]).toEqual(
  expect.objectContaining({
    type: 'mesh',
    vertices: expect.any(Float32Array),
  }),
);
```

## 10. Test File Organization

| Convention        | Pattern                                             |
| ----------------- | --------------------------------------------------- |
| Placement         | `*.test.ts` co-located next to the source file      |
| Imports           | `import { describe, it, expect, vi } from 'vitest'` |
| Top `describe`    | Module or unit under test                           |
| Nested `describe` | Feature, scenario, or behavior group                |
| Section comments  | Use `// ===` separators for large test files        |
| Shared helpers    | Place in `testing/` directory with explicit exports |

## 11. No Type Assertions for Mocks

Never use `as unknown as T` to create mock objects or cast return values. The reason and the CORRECT and INCORRECT forms are in § 5.

| Scenario                    | Pattern                                  | Notes                                          |
| --------------------------- | ---------------------------------------- | ---------------------------------------------- |
| Partial interface stub      | `mock<ServiceType>({ method: vi.fn() })` | Auto-stubs missing members                     |
| Empty configuration         | `mock<ConfigType>()`                     | All properties default to `undefined`          |
| Deep nested mock            | `mockDeep<ComplexType>()`                | Recursively mocks nested objects               |
| Serialized data             | `{ field: 'value' } as DataType`         | Single assertion for plain data                |
| Intentionally invalid input | `'bad' as unknown as ValidType`          | Error-path tests only; requires oxlint-disable |

Fixtures use well-formed ids: `exampleId(schema, seed)` from `@taucad/ids/testing`, which gives one id per seed for any kind, or an owner's mint ([TypeScript policy § 14](typescript-policy.md)). A test never casts a string to an id kind, not even for an invalid input: an invalid id is a string passed to the schema or the boundary that parses it. Never use a placeholder such as `'p1'` where a kind is expected. Enforced by `tau-lint/id-declaration` (its cast clause covers tests).

## 12. Geometry-Test Surface

The agent-facing geometry-test surface is GeoSpec: Vitest-style `*.geospec.ts` / `*.geospec.js` files executed by `test_model` through the browser-connected Tau runner or the standalone GeoSpec CLI. Agent-facing checks must remain semantically non-overlapping and produce spatially useful diagnostics.

1. **Non-overlap rule.** Every agent-facing check must answer a question no existing check can. `boundingBox` answers size/position; `connectedComponents` answers spatial-chunk count; `watertight` answers per-geometry-unit closed-manifold; measurement checks answer physical scalar/center properties; BRep feature checks require exact feature evidence. Adding a new check requires demonstrating, in writing in the proposal, that no existing check (with reasonable parameter tuning) can answer the new question.
2. **Closed-manifold evidence does not prove a Boolean fuse.** Assert `watertight` per geometry unit (e.g. `lib/<part>.ts`) to test surface closure, not a single material-connected solid or successful Boolean welding. Multiple disjoint solids and separated nested boundaries can be closed. `connectedComponents` retains its spatial-material/contact proposition; an AABB cluster count is not sufficient proof either. Retain a failing regression and an explicit unsupported qualification when the required connectivity evidence is unavailable; never substitute surface closure or weaken the proposition.
3. **Strict topology, not slicer acceptance.** A mesh is `watertight` only when every spatially welded mesh edge has exactly two incident triangles (`irregularEdges === 0`). `openBoundaryEdges` identify holes; `nonManifoldEdges` identify over-adjacent/coincident surfaces. Slicers may still repair or print non-manifold meshes, but that belongs in a separately named printable/slicer-tolerant check, not `watertight`.
4. **Geometry evidence only.** Mesh checks must operate purely on geometry files/bytes such as GLB/glTF. No kernel `extras`, no per-kernel metadata propagation, no scene-level cooperation. BRep/topology checks must consume explicit BRep/STEP evidence and return typed unsupported diagnostics when that evidence is unavailable. Future kernels emit valid geometry evidence and the checks work; if a check needs more than the evidence tells it, redesign the algorithm (see [`mesh-continuity-test-semantics.md`](../research/mesh-continuity-test-semantics.md) for the AABB-clustering rewrite of `connectedComponents`).
5. **AABB is broad-phase only for relationships.** Axis-aligned bounding boxes may prune candidates, assert explicit envelopes, and enrich diagnostics, but they must not decide production contact, clearance, containment, mate, shaft/bore, fastener, port, or manufacturability relationships. Return an unsupported-evidence diagnostic when relationship-grade evidence is unavailable.
6. **Adversarial false-positive fixtures are mandatory.** Every new geometric matcher must include a fixture where the tempting broad-phase or approximate shortcut would pass while the real relationship fails, such as overlapping AABBs with separated mating faces or aligned envelopes with misaligned analytic axes. Relationship matcher tests must assert the diagnostic evidence type, not only pass/fail status.
7. **Keep kernel-author assertions out of production packages.** Raw mesh-count / vertex-count assertions remain available to kernel authors via `expectMeshCount` / `expectVertexCount` in `@taucad/runtime-testing` alongside runtime harnesses and mocks. Production packages expose no testing subpath. The kernel-author and agent-facing surfaces intentionally do not share a vocabulary; do not mirror low-level helpers into the agent surface.

## 13. Cross-Layer Contract Changes

A change that crosses a public operation, plugin authoring contract, worker RPC, cache identity, generated artifact, or durable migration is not covered by one unit-test layer. Its plan must name and run the applicable gates:

- runtime unit tests for normalization, capability composition, route selection, participant identity, and failure behavior;
- `.test-d.ts` positive and negative tests for exact public inference;
- first-party provider/kernel conformance tests for every migrated implementation;
- integration tests across middleware/transcoder routes and cache hits/misses;
- failure-injection and restart tests for durable or cross-store migrations;
- deterministic generator checks for checked-in artifacts;
- browser/renderer tests when the result depends on workers, WebGPU, codecs, or pixels.

Omitting a layer requires an explicit reason tied to the change's observable boundary. `bytes.length > 0` is insufficient when semantic, round-trip, byte-equality, or pixel evidence is available.

### 13.1 Record writers, the provenance reader and the hook

A change to a revision record writer (`revision-headers.ts`, `git-objects.ts`, an actor resolver), to `@taucad/revisions/provenance`, or to the Hosted Remote's `pre-receive` hook runs the provenance golden corpus and its equivalence checks in the same change (cloud backup admission blueprint D10; [revisions policy](revisions-policy.md) rule 21): `revisions`' `corpus.test.ts` (G1, P1, P5) and `writers.test.ts` (G2), and `api-git-core`'s `version-skew/provenance-corpus.test.ts` (P8, every corpus object through the installed hook). A writer change re-pins with `node packages/revisions/scripts/pin-writer-corpus.ts`; a changed answer bumps `provenanceRules`. Neither a re-pin nor a bump may drop a release production still serves.

## 14. Re-Home Provider Coverage Before Deleting Its Owner

Replacing an execution plane, provider adapter, or transport deletes the tests that lived there. Before that deletion lands, inventory the checks that protect opaque provider replay metadata — signatures, continuation tokens, cache handles, any value the provider requires back byte-exactly — and name their successor in the new plane. A generic codec that compiles against the new plane does not prove it carries a provider-specific field the old adapter handled deliberately.

Credentialed provider coverage and deterministic simulated coverage are separate claims. Completion evidence states which one it has. A simulated fixture proves the field survives Tau's own boundaries; only a credentialed run against the provider proves the provider accepts the replay.

## 15. Preserve Meaningful Regression Evidence

For a non-trivial behavior fix, establish the smallest failing semantic check before its correction. Preserve applicable existing regression tests; remove tests only when their behavior is deliberately retired, not to hide a failure. Tests for a non-shipping feature are deleted or completed with that feature rather than permanently skipped. A reversible prose-only change does not need a new test.

Never skip, disable or delete a test, or remove its assertions, to get green. A failing gating test stops gating only through a § 16.3 quarantine entry, and a quarantined test still runs and reports.

Run the affected project typecheck for TypeScript changes. Verify changed UI behavior visually and changed runtime behavior through execution before claiming success; report unavailable checks as unverified. For an exact cross-pipeline byte contract, make the parity regression fail before changing the pipeline. Converter round trips compare the re-imported geometry to the declared reference model and investigate deviations instead of accepting format-specific drift.

Streaming tests assert provider-neutral state and lifecycle outcomes. Do not lock shared tests to one provider's usage counts or incidental preamble ordering. Public typing changes need positive consumer fixtures and negative `@ts-expect-error` cases whose unexpected acceptance fails the typecheck. Upstream regression tests use parsed/structural assertions instead of regexes over source text.

Byte-locked file snapshots stay formatter-exempt. A serializer is appropriate only if its representation remains stable at the configured formatter width. Geometry export checks verify the declared exact-byte contract or export/re-import/re-mesh semantics; non-empty output alone does not establish correctness.

Run coverage explicitly when validating coverage thresholds. A normal passing test target does not exercise them. Investigate denominator exclusions or generated-code distortion before changing a threshold, and keep dated measurements in evidence rather than permanent policy.

## 16. Root-Cause CI Failures Before Re-Running

A CI or merge-queue failure in a project the change affects, including a crash with no failing assertion, is never re-queued or re-run to green by hand. Root-cause it, fix it in that PR or a prerequisite PR, and show the before/after evidence. Re-queue only a failure in a project the diff does not affect, with evidence that it also fails without the change. The only retry is the recorded one of § 16.2; nothing else re-runs a test, a task, a job or a queue entry.

**A non-deterministic check does not gate.** The merge queue answers one question, "does this change break `main`", and only a check that answers it deterministically may eject a pull request. "No green by weakening" holds for every deterministic check of the gate. Moving a check that measures the runner (a wall-clock bound, a platform the default Linux runner does not provide) out of the gate corrects where it runs, not what it asserts. Every other check runs in a ring behind the gate, where a red result costs an alert, not a landing:

| Ring | Where                                                                                    | What runs                                                                                                       | A red result                                                                       |
| ---- | ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| 0    | The merge-queue gate (`ci.yml`, required)                                                | Lint, typecheck, build, Linux unit, API tests, the formal check and the end-to-end smoke set (`test:e2e:queue`) | Ejects the entry                                                                   |
| 1    | `main-e2e.yml` on every push to `main`, at the newest commit, never cancelled mid-flight | Probation rows (`test:e2e:shadow`), the wide journey set (`test:e2e:main`) and the Windows unit rows (§ 16.6)   | Fails the run and names the commit range since its last green run; never the queue |
| 2    | `e2e-nightly.yml`, scheduled daily, judged per suite by the nightly watchdog             | Red or slow suites under repair, the timing budgets, wall-clock assertions and the residue suites (§ 16.6)      | Reported per suite with its owner; alerts at 14 days red, fix-or-delete at 30      |

The rings, the demotion and broken rules of § 16.3 and the landing table of § 16.5 are the operator's rulings O1 to O4 of 2026-12-09 in the [CI flake strategy reset blueprint](../research/ci-flake-strategy-reset-blueprint.md#decisions-for-the-operator), which supersede the earlier rulings on probation in the queue, the dispatch-only nightly and the reviewer attestation. The flake thresholds are still the operator's bounds decision (O3 in the [CI flake quarantine blueprint](../research/ci-flake-quarantine-blueprint.md#decisions-for-the-operator)); the evidence behind them is that blueprint's [quarantine thresholds from history](../research/ci-flake-quarantine-blueprint.md#quarantine-thresholds-from-history-2026-11-25). The shared reporter (`@taucad/vitest-ci`) enforces § 16.2, with the run budget in the `Run affected tasks` gate; `validate-quarantine` and the flake ledger enforce § 16.3–16.4.

### 16.1 Definition of Green

A task is green when every gating test passed, at most on its second attempt; every second-attempt pass is recorded; and every failing test that does not gate is named in a valid `quarantine.json` entry on the tested commit. A test that fails every attempt on one task hash is a failure whatever its history, so a retry never turns a deterministic regression green. The merge queue stays `ALLGREEN`: each entry's own merge commit must be green. A missing or unreadable outcome file, an entry that matches no test, or an expired entry fails the task or the validator; none counts as a pass.

### 16.2 Recorded Retry

| Rule                       | Requirement                                                                                                                     |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| One attempt more           | CI gives every Vitest test one in-process retry, set by the shared helper; no suite sets a higher count                         |
| Recorded                   | A retried pass is written to the outcome record, the job summary and a warning annotation, and counts as a flake event          |
| Own changes earn no credit | A test in a file the entry's diff changes, or a new test, gets no retry credit: its retried pass fails the task                 |
| Budget                     | More than three retried passes in a task fail it; more than five in a run fail it                                               |
| Under verification         | A test whose fix is being verified (§ 16.5) has no retry                                                                        |
| Infrastructure steps       | Non-test steps (apt, downloads, browser install) retry up to three times with backoff, each retry recorded as a job-level event |
| No other retry             | No task-level or job-level automatic re-run, no automatic re-queue, and no manual re-queue of an affected project               |

A retried pass is debt, not a home: a test that keeps needing it is quarantined and fixed (§ 16.3). Changed and new test files run ten times with shuffled order on the pull request, capped at 5 minutes, and a failure there fails the pull request and is fixed under § 16.7. Do not knowingly land a new or changed test that flakes.

### 16.3 Quarantine

A flake is a pass and a failure of one test on the same inputs (one Nx task hash, or a retry inside one execution). A gating test is quarantined when it meets either rule:

| Rule     | Trigger                                                                                                                                                                                                                                                                                                                                                            |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Entry    | Its flake events meet the quarantine blueprint's entry rule (D3: two in its last 80 executions, or three in 230)                                                                                                                                                                                                                                                   |
| Ejection | It ejected two different pull requests from the merge queue within seven days, each a final failure (every attempt failed) followed by a pass on the same inputs (`same-hash`) or by the next run of the same pull request put back unchanged (`lineage`). It is quarantined at once, whatever its class: a "flaky regression" is quarantined like any other flake |

- **Where.** One `quarantine.json` at the root of the project that owns the test, on `main`. Quarantine state never lives in a repository variable, an issue label or an outside service.
- **Scope.** One test identity, optionally narrowed to a variant (browser, OS, target). Never a file, a suite or a project.
- **Entry.** Each entry names the test, owner, issue, class, quarantine date, expiry date and evidence, and a new entry records in `tracker` the repository that holds its issue; an entry without `tracker` keeps its issue on taucad/tau. The ledger job opens the entry's pull request. A pull request that changes only `quarantine.json` files selects no project (`setup-nx` moves the affected base to its head), so `validate-quarantine` alone decides it, and it lands through the merge queue without a human. Entry, release and expiry pull requests request no review. The nightly watchdog alerts on a `flake-quarantine/*`, `flake-release/*` or `flake-expiry/*` pull request open for more than two hours. Until an entry lands, § 16.2 carries the test.
- **Not a flake: broken.** A test whose first attempt failed in 20 consecutive executions fails; the recorded retry or a quarantine entry only hides it. The ledger refuses it as `broken`, stops counting it as a flake, and reports it in the entry job's summary and `INBOX.md` with a deadline seven days after it was first seen broken. Fix or delete it by the deadline; it is never quarantined as a flake. A clean first-attempt pass ends the state.
- **Not a flake: reported only.** A test whose title ends in `[wall-clock: reported only]` or `[model-bound: reported only]` cannot fail in the queue (§ 16.6), so the ledger refuses it as an entry (`reported-only`), and `validate-quarantine` resolves no name through a title template with no letter or digit outside its placeholders.
- **Effect.** The quarantined test runs in the same job as before; its failure is printed, annotated and recorded. Only the task's verdict ignores it.
- **Who edits it.** Only the ledger job adds, releases or expires entries; a fix never touches them (§ 16.5).
- **Owner issues.** The ledger job opens, updates and closes owner issues on the private tracker, `taucad/tau-brain`, and renders the inbox (quarantined tests, refusals that wait on a person, broken tests) as `INBOX.md` beside `ledger.json` on the `flake-ledger` branch. Flake bookkeeping does not belong on the public tracker; a product defect a test finds is filed there as the defect. Until the `tau-flake-bot` App can write issues on `taucad/tau-brain`, the ledger keeps opening them on taucad/tau and warns on each run.
- **Retraction.** A flake event recorded in error (a reporter defect, not a flake) is removed only by a `retractions` entry in `scripts/src/flake-ledger.json` naming the test, the event kinds, a cut-off time, the reason and the issue when one exists; the next ingestion drops it and notes the retraction in the ledger state. A retraction lands through the merge queue on a `flake-retraction/<issue>` branch that changes only `retractions`, after ordinary review (§ 16.5); the ledger job then closes the owner issue as retracted (`flake:retracted`). Nobody edits the `flake-ledger` branch by hand.
- **Owner issue without an entry.** The ledger job closes an owner issue that has no entry when its test meets the release bar of § 16.5, or when no counted flake event remains for the test. Nobody closes an owner issue by hand.

| Bound                    | Value                                                                      | When reached                                                                                                               |
| ------------------------ | -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Entries in the workspace | 20                                                                         | No new quarantine; the flake keeps gating behind the retry                                                                 |
| Entries per project      | 8                                                                          | The same, for that project                                                                                                 |
| Age                      | 14 days                                                                    | The entry is removed, the test gates again and the operator is paged: an entry that expired unfixed is human-only (§ 16.5) |
| Renewal                  | Once, by the operator, to 28 days in all: a renewal is human-only (§ 16.5) | A further renewal fails validation                                                                                         |
| Return after release     | A return within 30 days of release counts as the same entry                | Goes to the agent as a new first attempt; to the operator after two failed attempts                                        |

### 16.4 Never-Quarantine Set

Tests for money, data integrity, security boundaries and the formal models are never quarantined and always gate. `validate-quarantine` rejects an entry for them. A flake there gets an owner issue and keeps gating; the next hourly fixer run claims that issue ahead of every other issue. The nightly watchdog pages the operator only when the issue is still unclaimed two hours after it opened, or after its second failed attempt. A fix that changes product code in a money, data-integrity or security-boundary area of this set is human-only (§ 16.5): the agent opens the pull request with its proof, and it lands only on the operator's review. A test-only fix there, and any fix in the formal-model area, follows the landing table of § 16.5.

### 16.5 Fixing and Releasing a Flake

An agent claims the owner issue, then reproduces, classifies and fixes the flake through the normal merge queue. The fix states its mechanism, the reproducing variant with its failure count before the fix (`k` failures in `m` attempts), and the consecutive passes after it (`n`) with the bound they meet.

| Evidence     | Requirement                                                                                                                                                                                                 |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Source       | Only a `flake-repro.yml` report counts. A local or container run is never evidence                                                                                                                          |
| Valid report | Every requested variant has at least one counted attempt and no attempt is `missing`; a post-fix report is also not cut short. An invalid report proves nothing in either direction                         |
| Reproduced   | `k ≥ 1` failures in `m` counted attempts of one variant, before the fix                                                                                                                                     |
| Proof        | `n` consecutive passes of that variant at the fix's head commit, with no failure, where `n ≥ 100` and `(1 − k/m)ⁿ ≤ 0.01` (2 failures in 80 need `n ≥ 182`)                                                 |
| Unreproduced | At least 300 counted attempts across `repeat`, `suite` and `shuffle` with no failure before any change, and the same after it. The pull request states that its mechanism is an argument, not a measurement |

| Fix                                                                                                                                                                                   | Landing                                                           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Test-only, reproduced, with the before and after `flake-repro.yml` reports and a green `validate-flake-fix` (label `flake:test-only`)                                                 | The fixing session enables auto-merge; it lands through the queue |
| Touches product code or a test runner config, widens a tolerance (including a raised timeout), loosens a matcher, changes a snapshot, was not reproduced, or is a retraction (§ 16.3) | Ordinary pull-request review, as any change; never auto-merged    |
| A human-only case (below; label `flake:needs-operator`)                                                                                                                               | Waits for the operator: it never auto-merges                      |

One session claims, fixes and lands a flake fix; there is no reviewer session and no attestation workflow. `validate-flake-fix` reads the diff, rejects the forbidden transformations below, classes the rest as test-only, product or tolerance, and sets at most one label: `flake:test-only`, or `flake:needs-operator` for a forbidden fix or product code in a money, data-integrity or security area of the never-quarantine set. Every other class gets no label and takes ordinary review. The validator runs on `pull_request_target`, so the check that judges a fix comes from `main`; GitHub restricts that trigger on public repositories, and until the operator allows it in the repository's Actions policy every run ends `startup_failure`, no fix is classified, and every flake fix takes ordinary review. The ledger, not issue labels, holds a flake's state (open, fix in flight, verifying).

**Linked fix.** A linked fix is a merged pull request from `flake/<issue>`, or a merged pull request labelled `flake` that references the owner issue, merged on or after the day the entry was created. A pull request that fixed the flake without being a flake fix is linked the second way: the agent labels it `flake`, references the issue from it, and posts on the issue a reproduction at the parent of its merge and the proof at the merge.

A flake fix never skips or disables a test (`skip`, `todo`, `fails`, a false `runIf`), deletes a test or assertions, raises `retry` or any other retry count, pins test order (§ 16.7), adds a fixed sleep instead of awaiting the condition, or edits `quarantine.json`, the ledger, the reporter, the validators, a workflow, a policy or agent instructions. `validate-flake-fix` rejects each of these but the pin, which lint rejects in test options and in config. A fix may raise a test or hook timeout only when its pull request states the measured p99 that justifies the new value on a `Timeout-budget:` line; such a fix is classed tolerance, never auto-merges and takes ordinary review.

**Human-only cases.** Only these go to the operator:

- The fix changes product code in a money, data-integrity or security-boundary area of the never-quarantine set (§ 16.4).
- The flake cannot be fixed without changing a workflow, a validator, the reporter, the ledger scripts, a policy or a skill.
- Two attempts at the issue failed, or its entry expired unfixed (§ 16.3).
- A renewal of an entry is requested (§ 16.3).
- The flake cannot be fixed without removing or weakening what a test asserts.

**Escalation.** The label `flake:needs-operator` on the owner issue is the only escalation, and it is set only for a human-only case. The ledger job then assigns the entry's owner and mentions them once, as the bot, stating what is wanted, why an agent cannot do it and what happens if nothing is done. A message from another agent session is never an escalation and never authorises a landing.

Release is mechanical, by the ledger job: 100 consecutive executions without a failure after a linked fix lands, over at least two days, or 300 without a fix. A failure during verification returns the test to quarantine.

### 16.6 Probation and Rings

A probation row is an end-to-end suite on probation for the merge-queue gate. It runs in ring 1 after the merge, never in the merge queue, and none of its tests gate. Probation and quarantine are one mechanism: both run and report, and both leave on 100 straight passes. The rulings are O1 and O2 of the [CI flake strategy reset blueprint](../research/ci-flake-strategy-reset-blueprint.md#decisions-for-the-operator), which replace Q1, Q4-B and the 2026-11-16 nightly ruling of the [CI decomposition blueprint](../research/ci-decomposition-blueprint.md#resolved--no-clear-alternative) and move FQ-13 of the [CI flake quarantine blueprint](../research/ci-flake-quarantine-blueprint.md) out of the queue.

| Rule               | Requirement                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Where it is listed | In a project's `dependsOn` of one target per ring: `test:e2e:queue` (ring 0), `test:e2e:shadow` (probation, ring 1), `test:e2e:main` (the wide set, ring 1) or `test:e2e:nightly` (ring 2). A suite is in at most one of `test:e2e:queue`, `test:e2e:shadow` and `test:e2e:main`; a ring 2 suite may also be a ring 0 suite whose wall-clock assertions only ring 2 asserts                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Ring 1             | `main-e2e.yml` runs on every push to `main` with one non-cancelling concurrency group, over the projects affected since its last green run: one job per probation and wide-set suite, and the Windows unit rows. A red row fails its job and the run, and the run's report names the commit range since the last green run and points to `flake-repro.yml` to bisect it. The merge queue never waits for ring 1; the release gate runs `test:e2e:main` beside `test:e2e:queue` on every candidate                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Windows unit       | The Windows unit rows never run in the merge queue. They run in ring 1, and on a pull request for the projects its diff touches or under the `windows-unit` label                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Ring 2             | `e2e-nightly.yml` runs daily on a schedule and holds the red and slow suites under repair, the timing budgets (each spec runs three samples and its job is red only when most of them miss the budget; the median of each spec is reported against the last seven scheduled nightlies and flagged when more than 25 % slower, without failing) and the residue suites. Every suite has one owner issue in `.github/e2e-nightly-owners.json`. The nightly watchdog alerts when no scheduled run was created in 26 hours or the run's machinery failed, and daily once a suite has been red for 14 days                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Fix or delete      | A ring 2 suite red for 30 days is fixed, rewritten or deleted by decision, never left to run; the watchdog marks the decision overdue from day 30                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Wall-clock         | A wall-clock assertion reports in the queue and asserts in the nightly. A count gate on a time metric carries the `wall-clock` qualifier (a test enforces it); the queue reports it and `e2e-nightly.yml` asserts it with `TAU_FS_SCENARIO_WALL_CLOCK=assert`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Never gates        | No required check needs a probation row, and ring 1 and ring 2 outcomes upload as non-gating (`shadow-test-outcomes-*`, `test-outcomes-nightly-*`), so their retried passes do not count toward any run's § 16.2 budget                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Counted            | The flake ledger counts each probation row's consecutive passing runs in ring 1 (`shadowRows` in `ledger.json`) from the same outcome rows as every test. Any failure of the row resets the count to 0. A pass on the recorded retry counts as a pass and is reported beside the count                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Never quarantined  | Flake events from a probation or ring 2 row never count toward the § 16.3 entry rules, so such a row is never quarantined                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Promotion          | At 100 consecutive passing runs in ring 1, `shadow-row-promotion.yml` opens one pull request per `project.json`, on `shadow-promote/<project>`, that moves every suite of the project at the bar to `test:e2e:queue`. When the rows at the bar change while it is open, the workflow updates the branch and the pull request's description in place, and closes the pull request only when no row of the project is at the bar; a proposal a human closed unmerged is not proposed again until another row reaches the bar. A row is proposed only within ruling 4 of the CI decomposition global review: its p90 end offset is at most +14 min and its p90 job at most 12 min, as the flake ledger measures them from green merge-group runs and ring 1 runs (`timings` in `shadowRows`); a row over either bound stays on probation and is listed under "Held by ruling 4". The pull request is never auto-merged, because promotion changes the gate. A promoted row keeps its `metadata.lane`: the `test:e2e:queue` target carries the shadow target's lane, so desktop-e2e rows gate only when the `desktop` lane selects a project or the entry changes desktop-e2e (DC-27) |
| Chat logs          | A gating row validates the chat logs it captured (`formal:logs`), and fails when it captured none, unless its target is in `SUITES_WITHOUT_CHAT` (`ci.yml`, `release-gate.yml` and `e2e-nightly.yml` hold one list). A ring 1 row validates what it captured and says when it captured none. A ring 2 row (`test:e2e:nightly`) that captured none skips the validation with a notice; a whole nightly suite keeps the empty-capture rule. Before such a row is promoted, check that its specs open no chat and add its target to the list; a row that opens a chat and captured none has a broken capture hook, which is fixed instead                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Red tests          | A red test is never skipped, disabled or quarantined to keep its row green. Its file is held out of the row, keeps running where it ran before, and gets an owner issue. The target's `metadata.description` names every held-out file with that issue                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

The held-out files now: none. A held-out file is listed here with its project, its row and its owner issues.

A held-out file joins its row when its issue closes, or becomes a row of its own when joining would put the row over its time bound (chat-isolated-workspace, `test:e2e:browser-host-isolated-workspace`, #2969; the print dry run and sync-refusals, `test:e2e:print` and `test:e2e:sync-refusals`, #2754). A file over the bound on its own is split into rows by its top-level `describe` blocks, each row selecting its blocks with Vitest's `-t`; a red block is then held out as a file is, and becomes a row of its own when joining would put each row over the bound (two-client, `test:e2e:two-client-live` and `test:e2e:two-client-continue`, #2285; its "a project on the browser client" block, `test:e2e:two-client-browser`, #3068 and #3072). A file whose specs sit outside any `describe` gets one around them so a row can select them (browser-agent-host, `test:e2e:browser-agent-host-1` to `-3`, #2890 and #2297). The project's `metadata.description` is the source of truth, and this list follows it.

### 16.7 Order Independence

Make every test pass alone and in any order. Never let a test depend on state another test created, changed or left behind.

**Why**: An order dependence is a failure waiting for a different order; burn-in shuffles changed files (§ 16.2) to find it on the pull request, not on `main` later.

**Enforced by**: `tau-lint/no-pinned-test-order` (flags `shuffle: false` in Vitest test and suite options, and `sequence.shuffle: false` or `sequence.shuffle.tests: false` in Vitest config)

- **Shared fixtures are read-only.** Treat what `beforeAll` builds as read-only. Create whatever a test mutates (stores, refs, tags, remotes, files, module state, globals, timers) per test, in `beforeEach` or as a per-test copy of a template built once. Otherwise write only under names the test owns, and assert on those names or relative to the state the test found.
- **Never pin order.** `{ shuffle: false }` on `describe`, `it` or `test`, `sequence.shuffle: false` or `sequence.shuffle: { tests: false }` in a config, or a raised retry count never fixes an order dependence; each only switches off the check that reports it.
- **Fix it before merge.** Fix a shuffled burn-in failure at the fixture, in that pull request or a linked one, before merge. This includes a failure that predates the pull request and that its change only exposed.

Motivating case: `packages/revisions/src/revision-port.conformance.test.ts` built one store per adapter in `beforeAll` (the transport suite, one git http-backend remote), and its tests read and moved that store's tags, refs and checkouts. "The first version after Start is V2" held only because earlier tests ran first and cleaned up. Shuffled with no retry, 17 tests failed, on `main` too; nobody saw it until taucad/tau#2909 touched the file and burn-in selected it. The suites were then pinned with `{ shuffle: false }` to unblock that pull request, which hid the dependence. taucad/tau#2523 fixed the fixtures as below and the pins were removed.

CORRECT:

```typescript
// Reads store-wide state (every tag): runs on a store of its own
it('should list only the version it tagged', async () => {
  await onItsOwnStore(async ({ port, child }) => {
    const created = await port.tag({ name: 'Ready for print', revisionId: child });
    expect(await port.listTags()).toStrictEqual([created]);
  });
});

// Shares the beforeAll store: writes a name of its own, asserts on that name
it('should list a version it tagged', async () => {
  const created = await port.tag({ name: 'Lid of this row', revisionId: child });
  expect(await port.listTags()).toContainEqual(created);
});

// Every test mutates the remote: one per test
beforeEach(async () => {
  fixture = await startGitHttpBackend({ root });
});
```

INCORRECT:

```typescript
// Pinned so that earlier tests have tagged and cleaned up the shared store
describe('RevisionPort conformance', { shuffle: false }, () => {
  it('should number the first version after Start 2', async () => {
    const created = await port.tag({ name: 'Ready for print', revisionId: child });
    expect(created.number).toBe(2); // 3 when another test tagged first
  });
});
```

## 17. Local Test Loop

These Vitest 5.1 tools shorten the diagnosis of a red `nx test`, locally, in an agent session or in CI logs. They never replace the root-cause and evidence rules of § 16: a local run is never flake evidence (§ 16.5).

### 17.1 Rerun Only the Last Failures

After a red run, rerun only the tests that failed with `--last-failed`, then run the whole target once before you push.

```bash
pnpm nx test <project> --skip-nx-cache -- --last-failed
```

- **Where the list lives.** Vitest reads the failures from its results cache (`node_modules/.vite/vitest/<hash>/results.json` next to the config) and selects them by full test name; the other tests in those files are skipped. The cache belongs to the config's directory, so rerun the same project and config that failed.
- **Skip the Nx cache.** A green `--last-failed` run is cached by Nx, and an identical later call replays it instead of running Vitest. Pass `--skip-nx-cache` while you iterate.
- **A renamed test is not rerun.** The cache selects tests by full name, so a failing test renamed (or moved into another `describe`) since the red run no longer matches and is skipped, and the rerun can go green without it. After a rename, run the file or the whole target without `--last-failed`.
- **No failures recorded.** With no failure in the cache, Vitest prints `No failed tests found` and exits 1. That means the previous run was green, or ran another project or config; run the whole target.

### 17.2 Wait Timelines

`experimental.traceTimeline` makes a failing Node test print its `expect.poll`, `vi.waitFor` and `vi.waitUntil` steps with their start, duration and location under the error, so a timed-out wait shows which wait it was and how long it ran. Steps of passing tests are dropped. Browser Mode records its own steps with `browser.traceView`, so the option has no effect there.

It is enabled in the Node configs of `packages/agent-host` and `packages/revisions`. To enable it in another Node suite that waits heavily, add it to that config's `test` block:

```typescript
export default defineConfig({
  test: {
    experimental: { traceTimeline: true },
    reporters: testReporters('verbose'),
    retry: testRetry(),
  },
});
```

## Summary Checklist

Before merging a test:

- [ ] Every `it` block has at least one meaningful assertion on observable behavior
- [ ] Error tests assert message and/or error type
- [ ] Resources are cleaned up in `afterEach` or `finally`
- [ ] Fake timers are restored in `finally`
- [ ] No `console.log` statements
- [ ] Mock objects use `mock<T>()` from `vitest-mock-extended`, not `as unknown as`
- [ ] Ids are minted or parsed from `examplePrefixedId`, never cast to a kind (§ 11)
- [ ] Mock factories are shared, not duplicated per test file
- [ ] Test names follow `should <verb> <outcome>` pattern
- [ ] Structured data assertions check shape, not just existence
- [ ] A flaky test is fixed at its cause, not skipped, slept on or given more retries, and any longer timeout carries a measured `Timeout-budget:`
- [ ] A change to a record writer, the provenance reader or the hook runs the golden corpus, G2 and P8 (§ 13.1)
- [ ] A flake fix cites its `flake-repro.yml` reports and bound (§ 16.5); only a reproduced test-only fix auto-merges, anything else takes ordinary review, and a human-only case lands only on the operator's review
- [ ] The test passes alone and in any order: a shared `beforeAll` fixture is read-only or written only under names the test owns, and no order is pinned (§ 16.7)
